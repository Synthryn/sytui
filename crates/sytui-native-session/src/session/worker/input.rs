//! Worker-side execution of input and resize work, with hit-test resolution.

use std::sync::{Arc, Condvar, Mutex};

use super::super::evidence::native_vector_graphics_evidence_is_current;
use super::super::semantic_observables::semantic_focusable_node;
use super::super::types::{
    AppliedCommit, InputTarget, PendingInput, SessionState, WorkerOperationKind,
};
use super::super::{focusable_node, native_input_dispatch, native_input_observation};
use super::dispatch::WakeNotifier;
use super::outcome::{finish_handed_on_input, publish_input_error, publish_input_event};
use super::pointer_shape::follow_pointer;
use super::runtime::WorkerRuntime;
use crate::session::types::lock_state;
use crate::{BindingError, BindingResult, TargetBindings};
use sytui_engine::{Engine, HitTestResult};
use sytui_protocol::{
    HostHandle, NodeGeneration, NodeId, PointerPhase, SemanticEvent as ProtocolSemanticEvent,
};
use sytui_terminal::{InputEvent, MouseAction, MouseButton, is_device_attributes};

/// Where a pointer on nothing is reported: no screen has the row, so no later hit test finds
/// anything there either.
pub(super) const OFF_SCREEN_ROW: u16 = u16::MAX;

/// Turn a pointer report from screen rows into rows of what is drawn. A row above that, or any
/// row while that is unknown, is on nothing. What was pressed on the view follows the pointer out
/// of it, so a held button and its release are reported at the edge the pointer left by.
pub(super) fn localize_pointer(rows_above: Option<u16>, pending: &mut PendingInput) {
    let InputEvent::Mouse(mouse) = &mut pending.record.event else { return };
    let drawn = rows_above.and_then(|above| mouse.row.checked_sub(above));
    pending.off_view = drawn.is_none();
    mouse.row = drawn.unwrap_or(match mouse.action {
        MouseAction::Release => 0,
        MouseAction::Motion if mouse.button != MouseButton::None => 0,
        _ => OFF_SCREEN_ROW,
    });
    if let Some(ProtocolSemanticEvent::Pointer { row, .. }) = pending.protocol_event.as_mut() {
        *row = mouse.row.into();
    }
}

/// Has the page painted again when an answer of the terminal shows that the last frame was written
/// in a way it does not take. Returns whether it asked.
fn repaint_after_late_answer(runtime: &mut WorkerRuntime, event: &InputEvent) -> bool {
    let late = matches!(event, InputEvent::Reply { .. })
        && !runtime.terminal.route_needs_repaint()
        && runtime
            .detached_context
            .as_ref()
            .is_some_and(|context| runtime.last_frame_needs_rewriting(context));
    if late {
        runtime.terminal.ask_for_repaint();
    }
    late
}

/// Keep the focused node in step with a focus report, and publish it with the last commit.
fn follow_terminal_focus(
    state: &Arc<Mutex<SessionState>>,
    runtime: &mut WorkerRuntime,
    focused: bool,
    target: Option<HostHandle>,
) {
    if !focused {
        runtime.focused_node = None;
    } else if target.is_some() {
        runtime.focused_node = target;
    }
    if let Some(applied) = crate::lock::lock(state).last_applied_commit.as_mut() {
        applied.observables.set_focus(runtime.focused_node);
    }
}

/// What the terminal side makes of a record. Returns whether that changed what the host draws for.
fn take_in_at_terminal(
    state: &Arc<Mutex<SessionState>>,
    runtime: &mut WorkerRuntime,
    pending: &PendingInput,
) -> bool {
    let route = runtime.terminal.drawn_route();
    let color_depth = runtime.terminal.capabilities().color_depth;
    if let Err(error) =
        runtime.terminal.observe_probe_record_arrived(&pending.record, pending.arrived_at_ms)
    {
        runtime.terminal.disable_graphics_probes_after(&error);
    }
    // A keyboard reply or a mouse mode change decides how long a bare `ESC` may stand for Escape.
    if let Ok(mut guard) = lock_state(state) {
        guard.input_parser.set_keys_disambiguated(runtime.terminal.keys_disambiguated());
        guard.input_parser.set_mouse_pixels(runtime.terminal.mouse_pixels());
    }
    runtime.terminal.note_typing(&pending.record.event);
    let settled = runtime.terminal.settle_pending_frame();
    let rewrites = repaint_after_late_answer(runtime, &pending.record.event);
    // The device-attributes reply closes the identity questions, whose answers the host reads even
    // when the route stays as it was.
    if settled
        || rewrites
        || runtime.terminal.drawn_route() != route
        || runtime.terminal.capabilities().color_depth != color_depth
        || is_device_attributes(&pending.record)
    {
        publish_terminal_observation(state, runtime);
    }
    refresh_native_graphics_evidence(state, runtime);
    settled || rewrites
}

pub(crate) fn execute_input(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    mut pending: PendingInput,
) {
    let settled = take_in_at_terminal(state, runtime, &pending);
    let native_focus_target = pending.protocol_event.as_ref().and_then(|event| match event {
        ProtocolSemanticEvent::Focus { target, .. } => *target,
        _ => None,
    });
    localize_pointer(runtime.terminal.top_row(), &mut pending);
    if pending.handed_on {
        follow_pointer(runtime, &pending);
        if let Some(ProtocolSemanticEvent::Focus { focused, .. }) = pending.protocol_event.as_ref()
        {
            follow_terminal_focus(state, runtime, *focused, native_focus_target);
        }
        finish_handed_on_input(state, signal, pending.resident_bytes);
        if settled {
            wake_host(notifier);
        }
        return;
    }
    let offset = pending.cell_offset();
    if !pending.off_view
        && let Some(event) = pending.protocol_event.as_mut()
    {
        match resolve_input_target(
            &runtime.engine,
            event,
            offset,
            &pending.context.target_bindings,
            runtime.focused_node,
        ) {
            Ok(target) => pending.target = target,
            Err(error) => {
                publish_input_error(
                    state,
                    signal,
                    notifier,
                    error,
                    pending.resident_bytes,
                    WorkerOperationKind::Input,
                );
                return;
            }
        }
    }
    pending.hit_test = match pending.protocol_event.as_ref().filter(|_| !pending.off_view) {
        Some(event) => match resolve_hit_test(&runtime.engine, event, offset) {
            Ok(hit_test) => with_press_selectability(state, event, hit_test),
            Err(error) => {
                publish_input_error(
                    state,
                    signal,
                    notifier,
                    error,
                    pending.resident_bytes,
                    WorkerOperationKind::Input,
                );
                return;
            }
        },
        None => None,
    };
    follow_pointer(runtime, &pending);
    if let Some(ProtocolSemanticEvent::Focus { focused, .. }) = pending.protocol_event.as_ref() {
        follow_terminal_focus(state, runtime, *focused, native_focus_target);
    }
    let dispatch = match native_input_dispatch(state, &runtime.input_dispatcher, &pending) {
        Ok(dispatch) => dispatch,
        Err(error) => {
            publish_input_error(
                state,
                signal,
                notifier,
                error,
                pending.resident_bytes,
                WorkerOperationKind::Input,
            );
            return;
        }
    };
    if let Some(dispatch) = dispatch
        && let Some((input, events)) =
            native_input_observation(&runtime.input_dispatcher, &pending, &dispatch)
    {
        let mut guard = crate::lock::lock(state);
        guard.last_input_observation = Some(input);
        guard.last_event_observations = events;
    }
    publish_input_event(state, signal, notifier, pending, WorkerOperationKind::Input);
}

pub(crate) fn execute_resize(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingInput,
    (columns, rows): (u16, u16),
    unchanged: bool,
) {
    // The coordinator kept the input generation for an unchanged size, so the terminal keeps
    // its probes and trusted evidence too.
    if !unchanged && let Err(error) = runtime.terminal.resize(columns, rows) {
        publish_input_error(
            state,
            signal,
            notifier,
            error,
            pending.resident_bytes,
            WorkerOperationKind::Resize,
        );
        return;
    }
    // The terminal may have clipped or reflowed its screen; a frame at another size that was never
    // drawn leaves the baseline at this size, so the next frame must not diff against it.
    if !unchanged {
        runtime.reset_frame_baselines();
    }
    runtime.frame_columns = columns;
    runtime.frame_rows = rows;
    publish_terminal_observation(state, runtime);
    refresh_native_graphics_evidence(state, runtime);
    if pending.handed_on {
        finish_handed_on_input(state, signal, pending.resident_bytes);
        wake_host(notifier);
        return;
    }
    publish_input_event(state, signal, notifier, pending, WorkerOperationKind::Resize);
}

/// The host was told of the input before the terminal took it in: what that changed is news.
fn wake_host(notifier: &WakeNotifier) {
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    #[expect(clippy::let_underscore_must_use, reason = "the observation stays readable")]
    let _ = notifier.dispatch_held();
}

pub(crate) fn publish_terminal_observation(
    state: &Arc<Mutex<SessionState>>,
    runtime: &WorkerRuntime,
) {
    let observation = runtime.terminal.observation();
    // Only after pictures are up does a letter no bundled font has cost a frame; reading the
    // installed fonts then leaves the first picture as quick as before.
    if !observation.headless
        && !observation.pictures_pending
        && observation.painted_backend.as_deref() == Some("kitty")
    {
        sytui_engine::prepare_installed_fonts(crate::config::locale);
    }
    let mut guard = crate::lock::lock(state);
    if !guard.disposed {
        guard.terminal_observation = Some(observation);
    }
}

/// A startup probe that expired without a reply settles a pending frame too.
pub(crate) fn settle_pending_frame_after_deadline(
    state: &Arc<Mutex<SessionState>>,
    runtime: &mut WorkerRuntime,
) {
    if runtime.terminal.settle_pending_frame() {
        publish_terminal_observation(state, runtime);
    }
}

pub(crate) fn refresh_native_graphics_evidence(
    state: &Arc<Mutex<SessionState>>,
    runtime: &WorkerRuntime,
) {
    let native_evidence = runtime.terminal.vector_graphics_evidence();
    let mut guard = crate::lock::lock(state);
    let current = native_evidence
        .filter(|evidence| native_vector_graphics_evidence_is_current(&guard, evidence));
    guard.native_graphics_evidence = current;
    guard.startup_probes_in_flight = runtime.terminal.startup_probe_in_flight();
    guard.pointer_rows_above = runtime.terminal.top_row();
    guard.motion_hold = runtime.terminal.motion_hold();
}

pub(crate) fn resolve_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    offset: (u8, u8),
    target_bindings: &TargetBindings,
    focused_node: Option<HostHandle>,
) -> BindingResult<Option<InputTarget>> {
    if let ProtocolSemanticEvent::Key { target, token, .. } = event {
        let Some(focused) = focused_node.filter(|handle| focusable_node(engine, *handle)) else {
            *target = None;
            *token = None;
            return Ok(None);
        };
        let public_target = if target_bindings.is_empty() {
            focused
        } else {
            bound_target_handle(focused, target_bindings)?
        };
        *target = Some(public_target);
        *token =
            engine.node_ref(focused).ok().and_then(sytui_engine::NodeSnapshotRef::callback_token);
        return Ok(Some(InputTarget {
            session: public_target.session().get(),
            node: public_target.node().get(),
            generation: public_target.generation().get(),
        }));
    }
    if let ProtocolSemanticEvent::Focus { target, focused, .. } = event {
        let Some(native_target) = *target else { return Ok(None) };
        if engine.node_ref(native_target).is_err() {
            return Err(BindingError::invalid_input("focus target is stale"));
        }
        if *focused && !semantic_focusable_node(engine, native_target) {
            return Err(BindingError::invalid_input("focus target is ineligible"));
        }
        let public_target = if target_bindings.is_empty() {
            native_target
        } else {
            bound_target_handle(native_target, target_bindings)?
        };
        *target = Some(public_target);
        return Ok(Some(InputTarget {
            session: public_target.session().get(),
            node: public_target.node().get(),
            generation: public_target.generation().get(),
        }));
    }
    point_at(event, target_bindings, |pointer, column, row| {
        hit_shown_at(engine, pointer, (column, row), offset)
    })
    .map(|(target, _)| target)
}

/// What `hit_at` finds under a pointer report; nothing for any other event.
pub(super) fn point_at(
    event: &mut ProtocolSemanticEvent,
    target_bindings: &TargetBindings,
    hit_at: impl FnOnce(u64, i64, i64) -> sytui_engine::EngineResult<Option<HitTestResult>>,
) -> BindingResult<(Option<InputTarget>, Option<HitTestResult>)> {
    let ProtocolSemanticEvent::Pointer { target, pointer, column, row, .. } = event else {
        return Ok((None, None));
    };
    let hit = hit_at(pointer.get(), (*column).into(), (*row).into()).map_err(|error| {
        BindingError::invalid_input(format!("pointer targeting failed: {error}"))
    })?;
    let public_target =
        hit.as_ref().map(|hit| bound_target_handle(hit.target(), target_bindings)).transpose()?;
    *target = public_target;
    let input_target = public_target.map(|target| InputTarget {
        session: target.session().get(),
        node: target.node().get(),
        generation: target.generation().get(),
    });
    Ok((input_target, hit))
}

/// What the pointer is on: the hit test of the text shown at `column`, whose place in the layout
/// is another one where right-to-left text was sent turned. The hit names the column asked for.
pub(super) fn hit_shown_at(
    engine: &Engine,
    pointer: u64,
    (column, row): (i64, i64),
    offset: (u8, u8),
) -> sytui_engine::EngineResult<Option<HitTestResult>> {
    let text_column = engine.text_column(column, row);
    let hit = engine.resolve_pointer_hit_within(pointer, text_column, row, offset)?;
    Ok(hit.map(|hit| hit.shown_at(column)))
}

/// A press may start a selection only on selectable text. The committed screen answers that
/// without the host reading the whole frame; an input racing a commit keeps the permissive default.
fn with_press_selectability(
    state: &Arc<Mutex<SessionState>>,
    event: &ProtocolSemanticEvent,
    hit_test: Option<HitTestResult>,
) -> Option<HitTestResult> {
    let hit = hit_test?;
    Some(press_selectability(crate::lock::lock(state).last_applied_commit.as_ref(), event, hit))
}

pub(super) fn press_selectability(
    applied: Option<&AppliedCommit>,
    event: &ProtocolSemanticEvent,
    hit: HitTestResult,
) -> HitTestResult {
    if !matches!(event, ProtocolSemanticEvent::Pointer { phase: PointerPhase::Press, .. }) {
        return hit;
    }
    let Some(applied) = applied else { return hit };
    let selectable = match (u32::try_from(hit.text_column()), u32::try_from(hit.cell_row())) {
        (Ok(column), Ok(row)) => applied.applied.native_frame.selectable_at(column, row),
        _ => false,
    };
    hit.with_selectable_text(selectable)
}

pub(crate) fn resolve_hit_test(
    engine: &Engine,
    event: &ProtocolSemanticEvent,
    offset: (u8, u8),
) -> BindingResult<Option<HitTestResult>> {
    match event {
        ProtocolSemanticEvent::Pointer { pointer, column, row, .. } => {
            hit_shown_at(engine, pointer.get(), ((*column).into(), (*row).into()), offset).map_err(
                |error| {
                    BindingError::invalid_input(format!("pointer receipt query failed: {error}"))
                },
            )
        }
        _ => Ok(None),
    }
}

pub(crate) fn bound_target_handle(
    target: HostHandle,
    target_bindings: &TargetBindings,
) -> BindingResult<HostHandle> {
    let native_node = target.node().get();
    let Some(binding) = target_bindings.of_native(native_node) else {
        return Err(BindingError::invalid_input(format!(
            "pointer target native node {native_node} has no public target binding"
        )));
    };
    if binding.generation != target.generation().get() {
        return Err(BindingError::invalid_input(format!(
            "pointer target generation mismatch for native node {native_node}"
        )));
    }
    let node = NodeId::new(binding.public_node).map_err(|cause| {
        BindingError::invalid_input("public pointer target node is invalid").with_source(&cause)
    })?;
    let generation = NodeGeneration::new(binding.generation).map_err(|cause| {
        BindingError::invalid_input("public pointer target generation is invalid")
            .with_source(&cause)
    })?;
    Ok(HostHandle::new(target.session(), node, generation))
}

pub(crate) fn refresh_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    offset: (u8, u8),
    target_bindings: &TargetBindings,
    focused_node: Option<HostHandle>,
) -> BindingResult<Option<InputTarget>> {
    match event {
        ProtocolSemanticEvent::Pointer { target, .. }
        | ProtocolSemanticEvent::Key { target, .. } => {
            *target = None;
        }
        _ => {}
    }
    resolve_input_target(engine, event, offset, target_bindings, focused_node)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use super::*;
    use crate::TargetBinding;
    use crate::session::coordinator::{FrameEncoding, frame_options};
    use crate::session::types::{CommitContext, CompletedInput, ParsedTerminalModes};
    use crate::terminal::{NativeTerminal, NativeTerminalMode, SplitFooterSettings};
    use sytui_engine::{HitRegion, InteractionRect, LayoutViewport};
    use sytui_protocol::{
        BoundedText, EventSequence, MAX_TEXT_BYTES, Modifiers, Mutation, PointerButton, PointerId,
        SessionId, TransactionId,
    };

    const HEBREW: &str = "\u{5d0}\u{5d1}\u{5d2}";
    const XTERM: &[u8] = b"\x1bP>|XTerm(390)\x1b\\\x1b[?64;1;2c";
    const VTE: &[u8] = b"\x1bP>|VTE(7600)\x1b\\\x1b[?61;1;21;22c";

    /// A worker whose terminal shows a page of one line. Its node 2 is a link around the third
    /// letter.
    struct Shown {
        state: Arc<Mutex<SessionState>>,
        runtime: WorkerRuntime,
        context: CommitContext,
    }

    impl Shown {
        fn new(text: &str, answers: &[u8]) -> Self {
            let handle = |node| {
                HostHandle::new(
                    SessionId::new(1).expect("session"),
                    NodeId::new(node).expect("node"),
                    NodeGeneration::new(1).expect("generation"),
                )
            };
            let mut runtime = WorkerRuntime::new(
                NativeTerminalMode::Headless,
                Arc::new(Mutex::new(None)),
                &Arc::new(AtomicBool::new(false)),
                None,
                None,
                None,
                None,
                None,
                false,
            )
            .expect("runtime");
            runtime.terminal = NativeTerminal::owning_screen_for_test(answers);
            let batch = sytui_protocol::MutationBatch::new(
                sytui_protocol::CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateText {
                        handle: handle(2),
                        parent: handle(1),
                        text: BoundedText::try_from_str(text, MAX_TEXT_BYTES).expect("text"),
                    },
                    Mutation::Append { parent: handle(1), child: handle(2) },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch");
            runtime.engine.apply_batch(&batch).expect("applied");
            runtime.engine.layout(LayoutViewport { columns: 10, rows: 1 }).expect("layout");
            let area = |node, column, width| {
                let rect = InteractionRect { column, row: 0, width, height: 1 };
                HitRegion::new(handle(node), handle(node), rect)
            };
            let link = HitRegion { paint_order: 1, ..area(2, 2, 1) };
            runtime.engine.replace_hit_regions(&[area(1, 0, 10), link]).expect("regions");
            let context = CommitContext {
                modes: Some(ParsedTerminalModes { cursor: true, mouse: false }),
                target_bindings: Arc::new(
                    [1, 2]
                        .map(|node| TargetBinding {
                            public_node: node,
                            native_node: node,
                            generation: 1,
                        })
                        .into_iter()
                        .collect(),
                ),
                ..CommitContext::default()
            };
            let state = Arc::new(Mutex::new(SessionState::default()));
            let mut shown = Self { state, runtime, context };
            shown.paint();
            shown
        }

        /// Paints the page as a commit does.
        fn paint(&mut self) {
            let Self { runtime, context, .. } = self;
            let options = frame_options(&runtime.terminal, 10, context).expect("options");
            runtime.engine.commit_frame_with_options(options).expect("frame");
            runtime.encoded_as = Some(FrameEncoding::of(&runtime.terminal, context));
            runtime.detached_context = Some(context.clone());
            let route = runtime.terminal.graphics_route();
            runtime.terminal.note_painted_frame(route, true);
        }

        /// Handles `bytes` of the terminal as input; the last of its events as the host gets it.
        fn receive(&mut self, bytes: &[u8]) -> crate::NativeInputEvent {
            let generation = self.runtime.terminal.probe_generation();
            for mut record in sytui_terminal::InputParser::new().feed(bytes, 1).events {
                record.session_generation = generation.session();
                generation.route().clone_into(&mut record.route_generation);
                let protocol_event = match &record.event {
                    InputEvent::Mouse(mouse) => Some(ProtocolSemanticEvent::Pointer {
                        sequence: EventSequence::new(1).expect("sequence"),
                        target: None,
                        pointer: PointerId::new(1).expect("pointer"),
                        phase: match mouse.action {
                            MouseAction::Press => PointerPhase::Press,
                            _ => PointerPhase::Move,
                        },
                        button: PointerButton::Primary,
                        column: mouse.column.into(),
                        row: mouse.row.into(),
                        delta_column: 0,
                        delta_row: 0,
                        modifiers: Modifiers::new(0).expect("modifiers"),
                    }),
                    _ => None,
                };
                let pending = PendingInput {
                    protocol_event,
                    record,
                    arrived_at_ms: None,
                    input_offset: None,
                    sequence: 1,
                    target: None,
                    hit_test: None,
                    off_view: false,
                    handed_on: false,
                    admission_id: 1,
                    transaction: 1,
                    context: Arc::new(self.context.clone()),
                    context_bytes: 0,
                    resident_bytes: 0,
                };
                let notifier =
                    WakeNotifier { handler: Arc::default(), dispatch: Arc::default(), hook: None };
                execute_input(&self.state, &Arc::default(), &notifier, &mut self.runtime, pending);
            }
            let published = crate::lock::lock(&self.state).completed_input.pop_back();
            let Some(CompletedInput::Event(pending)) = published else { panic!("an event") };
            crate::session::input::native_input_event(&pending).expect("event")
        }

        /// The column a report of the first column has, that of the text there where it is another
        /// one, and the node hit.
        fn report(&mut self, bytes: &[u8]) -> (Option<u32>, Option<u32>, String) {
            let event = self.receive(bytes);
            let hit = event.hit_test.expect("a hit");
            assert_eq!(Some(hit.column), event.column, "the receipt is of the event");
            assert_eq!(event.target.expect("a target").node, hit.target.node);
            (event.column, event.text_column, hit.target.node)
        }
    }

    fn page(text_column: Option<u32>, node: &str) -> (Option<u32>, Option<u32>, String) {
        (Some(0), text_column, node.to_owned())
    }

    const CLICK: &[u8] = b"\x1b[<0;1;1M";
    const DRAG: &[u8] = b"\x1b[<32;1;1M";

    #[test]
    fn a_pointer_on_turned_text_keeps_its_place_and_names_the_letter_shown_there() {
        for report in [CLICK, DRAG] {
            assert_eq!(Shown::new(HEBREW, XTERM).report(report), page(Some(2), "2"));
            assert_eq!(Shown::new("abc", XTERM).report(report), page(None, "1"));
            assert_eq!(Shown::new(HEBREW, VTE).report(report), page(None, "1"));
        }
    }

    #[test]
    fn an_answer_after_the_frame_paints_it_again_and_turns_no_click_before_that() {
        let mut shown = Shown::new(HEBREW, b"");
        let generation =
            |shown: &Shown| shown.runtime.terminal.observation().graphics_reupload_generation;
        assert_eq!(generation(&shown), "0");
        shown.receive(XTERM);
        assert_eq!(generation(&shown), "1");
        let published = crate::lock::lock(&shown.state).terminal_observation.clone();
        assert_eq!(published.expect("observation").graphics_reupload_generation, "1");
        // The screen still shows what the first frame sent.
        assert_eq!(shown.report(CLICK), page(None, "1"));
        shown.paint();
        assert_eq!(shown.report(CLICK), page(Some(2), "2"));
        assert_eq!(generation(&shown), "1");

        let mut plain = Shown::new("abc", b"");
        plain.receive(XTERM);
        assert_eq!(generation(&plain), "0");
    }

    /// The rows a one-row footer at the foot of eight reports for `bytes`, with the node hit.
    fn in_footer(anchor_cursor: bool, bytes: &[u8]) -> (Option<u32>, Option<String>) {
        let mut shown = Shown::new("abc", b"");
        let mut terminal = NativeTerminal::new_injected(10, 8, 64 * 1024).expect("terminal");
        terminal.enable_split_footer(SplitFooterSettings {
            rows: 1,
            anchor_cursor,
            ..Default::default()
        });
        terminal.write_above(&["item".to_owned()], &AtomicBool::new(false)).expect("write above");
        shown.runtime.terminal = terminal;
        let event = shown.receive(bytes);
        let state = crate::lock::lock(&shown.state);
        assert!(state.completed_input.is_empty(), "no error was published beside the event");
        drop(state);
        assert_eq!(
            event.target.as_ref().map(|target| &target.node),
            event.hit_test.as_ref().map(|hit| &hit.target.node)
        );
        (event.row, event.hit_test.map(|hit| hit.target.node))
    }

    #[test]
    fn a_pointer_above_a_split_footer_is_on_nothing() {
        let off_screen = (Some(u32::from(u16::MAX)), None);
        // A press, a wheel step and a pointer passing by, on the first screen row and on the last
        // one above the footer.
        for report in ["\x1b[<0;1;1M", "\x1b[<0;1;7M", "\x1b[<64;1;1M", "\x1b[<35;1;7M"] {
            assert_eq!(in_footer(false, report.as_bytes()), off_screen, "{report:?}");
        }
        // A button held on the way up, and let go there: the pointer stays at the edge it left by.
        for report in ["\x1b[<32;1;1M", "\x1b[<32;1;7M", "\x1b[<0;1;1m"] {
            assert_eq!(in_footer(false, report.as_bytes()), (Some(0), None), "{report:?}");
        }
        // On the footer itself, and below the screen.
        let node = Some("1".to_owned());
        assert_eq!(in_footer(false, b"\x1b[<0;1;8M"), (Some(0), node));
        assert_eq!(in_footer(false, b"\x1b[<0;1;60000M").1, None);
        // A footer under the cursor whose screen row nobody knows yet.
        for report in ["\x1b[<0;1;1M", "\x1b[<0;1;8M", "\x1b[<35;1;3M"] {
            assert_eq!(in_footer(true, report.as_bytes()), off_screen, "{report:?}");
        }
    }
}
