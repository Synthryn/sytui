//! Worker-side execution of input and resize work, with hit-test resolution.

use std::sync::{Arc, Condvar, Mutex};

use super::super::evidence::native_vector_graphics_evidence_is_current;
use super::super::semantic_observables::semantic_focusable_node;
use super::super::types::{InputTarget, PendingInput, SessionState, WorkerOperationKind};
use super::super::{focusable_node, native_input_dispatch, native_input_observation};
use super::dispatch::WakeNotifier;
use super::outcome::{publish_input_error, publish_input_event};
use super::pointer_shape::follow_pointer;
use super::runtime::WorkerRuntime;
use crate::session::types::lock_state;
use crate::{BindingError, BindingResult, TargetBinding};
use sytui_engine::{Engine, HitTestResult};
use sytui_protocol::{
    HostHandle, NodeGeneration, NodeId, PointerPhase, SemanticEvent as ProtocolSemanticEvent,
};
use sytui_terminal::{InputEvent, is_device_attributes};

/// Turn a pointer report from screen rows into rows of what is drawn. A report while that is
/// unknown lands off screen, so it hits nothing.
fn localize_pointer(rows_above: Option<u16>, pending: &mut PendingInput) {
    if let InputEvent::Mouse(mouse) = &mut pending.record.event {
        mouse.row = rows_above.map_or(u16::MAX, |above| mouse.row.saturating_sub(above));
    }
    if let Some(ProtocolSemanticEvent::Pointer { row, .. }) = pending.protocol_event.as_mut() {
        *row = rows_above.map_or(-1, |above| row.saturating_sub(i32::from(above)));
    }
}

/// Turn the column of a pointer report into that of the text shown there, where right-to-left text
/// is sent in the order it is seen.
fn follow_shown_order(runtime: &WorkerRuntime, pending: &mut PendingInput) {
    let Some(screen) =
        runtime.engine.shown_screen().filter(|_| runtime.terminal.shows_text_as_written())
    else {
        return;
    };
    let shown = |row: usize, column: usize| screen.logical_column(row, column);
    if let InputEvent::Mouse(mouse) = &mut pending.record.event {
        let column = shown(usize::from(mouse.row), usize::from(mouse.column));
        mouse.column = u16::try_from(column).unwrap_or(mouse.column);
    }
    if let Some(ProtocolSemanticEvent::Pointer { column, row, .. }) =
        pending.protocol_event.as_mut()
        && let (Ok(from_left), Ok(from_top)) = (usize::try_from(*column), usize::try_from(*row))
    {
        *column = i32::try_from(shown(from_top, from_left)).unwrap_or(*column);
    }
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

pub(crate) fn execute_input(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    mut pending: PendingInput,
) {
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
    let settled = runtime.terminal.settle_pending_frame();
    // The device-attributes reply closes the identity questions, whose answers the host reads even
    // when the route stays as it was.
    if settled
        || runtime.terminal.drawn_route() != route
        || runtime.terminal.capabilities().color_depth != color_depth
        || is_device_attributes(&pending.record)
    {
        publish_terminal_observation(state, runtime);
    }
    refresh_native_graphics_evidence(state, runtime);
    let native_focus_target = pending.protocol_event.as_ref().and_then(|event| match event {
        ProtocolSemanticEvent::Focus { target, .. } => *target,
        _ => None,
    });
    localize_pointer(runtime.terminal.pointer_row_offset(), &mut pending);
    follow_shown_order(runtime, &mut pending);
    let offset = pending.cell_offset();
    if let Some(event) = pending.protocol_event.as_mut() {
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
    pending.hit_test = match pending.protocol_event.as_ref() {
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
    follow_pointer(runtime, pending.protocol_event.as_ref(), offset);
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
    publish_input_event(state, signal, notifier, pending, WorkerOperationKind::Resize);
}

pub(crate) fn publish_terminal_observation(
    state: &Arc<Mutex<SessionState>>,
    runtime: &WorkerRuntime,
) {
    let observation = runtime.terminal.observation();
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
    guard.motion_hold = runtime.terminal.motion_hold();
}

pub(crate) fn resolve_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    offset: (u8, u8),
    target_bindings: &[TargetBinding],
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
    if let ProtocolSemanticEvent::Pointer { target, pointer, column, row, .. } = event {
        let resolved = engine
            .resolve_pointer_hit_within(pointer.get(), i64::from(*column), i64::from(*row), offset)
            .map_err(|error| {
                BindingError::invalid_input(format!("pointer targeting failed: {error}"))
            })?
            .map(|hit| hit.target());
        let public_target =
            resolved.map(|target| bound_target_handle(target, target_bindings)).transpose()?;
        *target = public_target;
        return Ok(public_target.map(|target| InputTarget {
            session: target.session().get(),
            node: target.node().get(),
            generation: target.generation().get(),
        }));
    }
    Ok(None)
}

/// A press may start a selection only on selectable text. The committed screen answers that
/// without the host reading the whole frame; an input racing a commit keeps the permissive default.
fn with_press_selectability(
    state: &Arc<Mutex<SessionState>>,
    event: &ProtocolSemanticEvent,
    hit_test: Option<HitTestResult>,
) -> Option<HitTestResult> {
    let hit = hit_test?;
    if !matches!(event, ProtocolSemanticEvent::Pointer { phase: PointerPhase::Press, .. }) {
        return Some(hit);
    }
    let guard = crate::lock::lock(state);
    let Some(applied) = guard.last_applied_commit.as_ref() else { return Some(hit) };
    let selectable = match (u32::try_from(hit.column()), u32::try_from(hit.row())) {
        (Ok(column), Ok(row)) => applied.applied.native_frame.selectable_at(column, row),
        _ => false,
    };
    Some(hit.with_selectable_text(selectable))
}

pub(crate) fn resolve_hit_test(
    engine: &Engine,
    event: &ProtocolSemanticEvent,
    offset: (u8, u8),
) -> BindingResult<Option<HitTestResult>> {
    match event {
        ProtocolSemanticEvent::Pointer { pointer, column, row, .. } => engine
            .resolve_pointer_hit_within(pointer.get(), i64::from(*column), i64::from(*row), offset)
            .map_err(|error| {
                BindingError::invalid_input(format!("pointer receipt query failed: {error}"))
            }),
        _ => Ok(None),
    }
}

pub(crate) fn bound_target_handle(
    target: HostHandle,
    target_bindings: &[TargetBinding],
) -> BindingResult<HostHandle> {
    let native_node = target.node().get();
    let Some(binding) = target_bindings.iter().find(|binding| binding.native_node == native_node)
    else {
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
    target_bindings: &[TargetBinding],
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

    use sytui_engine::LayoutViewport;
    use sytui_protocol::{BoundedText, MAX_TEXT_BYTES, Mutation, SessionId, TransactionId};

    use super::*;
    use crate::terminal::{NativeTerminal, NativeTerminalMode};

    /// The column a click on the first column of `text` counts for, in a terminal that sent
    /// `answers`.
    fn clicked_column(text: &str, answers: &[u8]) -> u16 {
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
        runtime.engine.commit_frame(10).expect("frame");
        let click = sytui_terminal::InputParser::new().feed(b"\x1b[<0;1;1M", 1);
        let mut pending = PendingInput {
            protocol_event: None,
            record: click.events.into_iter().next().expect("click"),
            arrived_at_ms: None,
            input_offset: None,
            sequence: 1,
            target: None,
            hit_test: None,
            admission_id: 1,
            transaction: 1,
            context: Arc::default(),
            context_bytes: 0,
            resident_bytes: 0,
        };
        follow_shown_order(&runtime, &mut pending);
        let InputEvent::Mouse(mouse) = pending.record.event else { panic!("a mouse report") };
        mouse.column
    }

    #[test]
    fn a_click_on_text_sent_as_it_is_seen_is_on_the_letter_shown_there() {
        let xterm = b"\x1bP>|XTerm(390)\x1b\\\x1b[?64;1;2c";
        assert_eq!(clicked_column("\u{5d0}\u{5d1}\u{5d2}", xterm), 2);
        assert_eq!(clicked_column("abc", xterm), 0);
        let vte = b"\x1bP>|VTE(7600)\x1b\\\x1b[?61;1;21;22c";
        assert_eq!(clicked_column("\u{5d0}\u{5d1}\u{5d2}", vte), 0);
    }
}
