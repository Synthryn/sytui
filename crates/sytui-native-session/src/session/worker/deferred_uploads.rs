//! Follow-up frames for graphics uploads the per-frame budget deferred.
//!
//! A commit uploads only as many image bytes as one frame admits. It paints the
//! deferred surfaces with cells, or leaves the earlier frame on the screen.
//! Nothing else wakes a static screen, so the worker goes on by itself until
//! every image is resident: it sends more of a frame that waits, and renders
//! the committed scene again otherwise. The follow-up is bounded, yields to any
//! queued work, waits for the host to drain the previous frame, and ends with
//! the session.
//!
//! Lines printed under an open menu clear its rows, and nothing in the app may change after that, so
//! the same frame draws the menu again.

use crate::session::types::lock_state;
use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool};
use std::time::{Duration, Instant};

use sytui_engine::{CommittedFrame, Engine, RichStyleBudget};

use super::super::types::{OutputRecord, PendingCommit, SessionState, ViewportSnapshot};
use super::super::{
    CommitContext, CommittedFrameError, DEFAULT_OUTPUT_BYTES, commit_frame_for, solve_layout,
    take_route, text_sizing_enabled,
};
use super::dispatch::WakeNotifier;
use super::input::{publish_terminal_observation, refresh_native_graphics_evidence};
use super::rich_budget::RichExecutionBudget;
use super::runtime::WorkerRuntime;
use crate::BindingError;
use crate::terminal::FooterChange;

/// Pause between follow-up frames: about one display frame.
const DEFERRED_UPLOAD_DELAY: Duration = Duration::from_millis(16);
/// Every follow-up sends at least 32 KiB of images while more is owed: enough for the most pixels
/// the terminal budget holds.
const MAX_DEFERRED_UPLOAD_FRAMES: u32 = 2048;

pub(crate) struct DeferredUploads {
    context: CommitContext,
    viewport: ViewportSnapshot,
    transaction: u64,
    frame: String,
    root_epoch: u64,
    cursor_requires_physical_proof: bool,
    deferred: usize,
    remaining: u32,
    due: Instant,
}

impl DeferredUploads {
    /// `deferred` tells how much the frame lacks for want of upload budget.
    #[expect(
        clippy::disallowed_methods,
        reason = "The deferred-upload follow-up needs a real monotonic deadline for the worker wait."
    )]
    pub(crate) fn after_commit(
        deferred: usize,
        pending: &PendingCommit,
        output_frame: &str,
        cursor_requires_physical_proof: bool,
    ) -> Option<Self> {
        (deferred > 0).then(|| {
            let mut context = pending.context.clone();
            context.full_frame = false;
            context.recovery_of_transaction = None;
            context.reveal_focus = false;
            context.scroll.commands.clear();
            Self {
                context,
                viewport: pending.viewport,
                transaction: pending.transaction,
                frame: output_frame.to_owned(),
                root_epoch: pending.context.root_epoch,
                cursor_requires_physical_proof,
                deferred,
                remaining: MAX_DEFERRED_UPLOAD_FRAMES,
                due: Instant::now() + DEFERRED_UPLOAD_DELAY,
            }
        })
    }

    /// The whole committed scene, at once: a print has cleared the rows it was drawn on.
    #[expect(
        clippy::disallowed_methods,
        reason = "The deferred-upload follow-up needs a real monotonic deadline for the worker wait."
    )]
    pub(crate) fn redraw(runtime: &WorkerRuntime) -> Option<Self> {
        let mut context = runtime.detached_context.clone()?;
        context.full_frame = true;
        context.recovery_of_transaction = None;
        context.reveal_focus = false;
        context.scroll.commands.clear();
        let transaction = runtime.committed_transaction;
        Some(Self {
            viewport: runtime.committed_viewport?,
            transaction,
            frame: context.frame.clone().unwrap_or_else(|| format!("native-{transaction}")),
            root_epoch: context.root_epoch,
            context,
            cursor_requires_physical_proof: false,
            deferred: usize::MAX,
            remaining: MAX_DEFERRED_UPLOAD_FRAMES,
            due: Instant::now(),
        })
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The deferred-upload follow-up needs a real monotonic deadline for the worker wait."
    )]
    pub(crate) fn wait(&self) -> Duration {
        self.due.saturating_duration_since(Instant::now())
    }

    /// What follows this frame, which left `deferred` visible surfaces on cells.
    pub(super) fn after(mut self, deferred: usize) -> Option<Self> {
        self.deferred = usize::MAX;
        self.next(Step::Wrote(deferred))
    }

    /// The output of a follow-up frame, queued as part of the commit that deferred the uploads.
    fn record(&self, bytes: Vec<u8>) -> OutputRecord {
        OutputRecord {
            transaction: self.transaction,
            frame: self.frame.clone(),
            root_epoch: self.root_epoch,
            bytes,
            offset: 0,
        }
    }
}

/// How one follow-up attempt ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    /// The session is gone or the frame cannot ever be sent: the follow-up ends.
    End,
    /// The host has not drained the previous frame, or uploads are held: look again later.
    Wait,
    /// A transient condition wrote nothing: try again a frame later, bounded.
    Retry,
    /// A frame went out that lacks this much of its images.
    Wrote(usize),
}

impl DeferredUploads {
    #[expect(
        clippy::disallowed_methods,
        reason = "The deferred-upload follow-up needs a real monotonic deadline for the worker wait."
    )]
    fn next(mut self, step: Step) -> Option<Self> {
        match step {
            Step::Wait => {}
            Step::Retry if self.remaining > 1 => self.remaining -= 1,
            // Stop when a frame admitted nothing new: what remains cannot fit this terminal.
            Step::Wrote(left) if left > 0 && left < self.deferred && self.remaining > 1 => {
                self.context.full_frame = false;
                self.deferred = left;
                self.remaining -= 1;
            }
            Step::Wrote(_) | Step::End | Step::Retry => return None,
        }
        self.due = Instant::now() + DEFERRED_UPLOAD_DELAY;
        Some(self)
    }
}

/// A frame that fails before writing is retried, since the cells on screen stay correct. A
/// failed write leaves the terminal uncertain and fails the session.
pub(crate) fn execute_deferred_uploads(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    let Some(deferred) = runtime.deferred_uploads.take() else { return };
    let step = follow_up_frame(state, signal, notifier, runtime, cancel, &deferred);
    runtime.deferred_uploads = deferred.next(step);
}

fn follow_up_frame(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &Arc<AtomicBool>,
    deferred: &DeferredUploads,
) -> Step {
    if runtime.terminal.is_holding_frame() {
        return Step::Wait;
    }
    match draw_committed_scene(state, signal, notifier, runtime, cancel, deferred, None) {
        Ok(left) => Step::Wrote(left),
        Err(Undrawn::Waits) => Step::Wait,
        Err(Undrawn::Later) => Step::Retry,
        Err(Undrawn::Never) => Step::End,
        Err(Undrawn::Output(error)) => {
            fail_closed(state, signal, notifier, error);
            Step::End
        }
    }
}

/// Why the committed scene was not drawn.
pub(super) enum Undrawn {
    /// The host has not drained the previous frame, or uploads are held.
    Waits,
    /// A transient condition wrote nothing.
    Later,
    /// The session is gone or the frame cannot ever be sent.
    Never,
    /// The write failed.
    Output(BindingError),
}

/// Whether the committed scene can be drawn now, `columns` wide.
fn admit_frame(
    state: &Mutex<SessionState>,
    runtime: &mut WorkerRuntime,
    columns: u16,
    change: Option<&FooterChange<'_>>,
) -> Result<(), Undrawn> {
    if runtime.pending_engine.is_some() || runtime.terminal.needs_positioned_repaint() {
        return Err(Undrawn::Later);
    }
    let maximum_output = {
        let guard = crate::lock::lock(state);
        if guard.output_desynchronized || guard.disposed {
            return Err(Undrawn::Never);
        }
        // A held terminal admits no upload, so a frame now would only look like no progress.
        if !guard.output.is_empty()
            || runtime.terminal.graphics_uploads_held()
            || runtime.terminal.footer_holds_operation()
        {
            return Err(Undrawn::Waits);
        }
        guard.maximum_output
    };
    if !terminal_output_fits_session(runtime.terminal.maximum_output().ok(), maximum_output) {
        return Err(Undrawn::Never);
    }
    if let Some(change) = change {
        if !runtime.terminal.draws_with(change, columns) {
            return Err(Undrawn::Later);
        }
        runtime.terminal.place_pictures_again();
    }
    Ok(())
}

/// Draw the committed scene as `drawn` says, in one write with `change` if that is given, or send more of a
/// frame that waits for its pictures. Returns how much it still lacks of them.
pub(super) fn draw_committed_scene(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &AtomicBool,
    drawn: &DeferredUploads,
    change: Option<&FooterChange<'_>>,
) -> Result<usize, Undrawn> {
    admit_frame(state, runtime, drawn.viewport.columns, change)?;
    // No frame waits above a footer, so there is none where that changes.
    if change.is_none()
        && let Some(written) = runtime.terminal.continue_waiting_frame(
            DEFAULT_OUTPUT_BYTES,
            cancel,
            drawn.cursor_requires_physical_proof,
        )
    {
        let output = written_output(state, runtime, written)?;
        publish_output(state, signal, notifier, drawn, output, |_| ());
        return Ok(runtime.terminal.owed_uploads(0));
    }
    let mut rich_budget = RichExecutionBudget::new(state, 0);
    let Ok(mut candidate) = runtime.engine.try_fork_rich_for_commit(&mut rich_budget) else {
        return Err(Undrawn::Later);
    };
    let composed = compose_committed_scene(
        &mut candidate,
        runtime,
        &drawn.context,
        drawn.viewport,
        &mut rich_budget,
    )
    .and_then(|frame| {
        let guard = lock_state(state).ok()?;
        Some((frame, rich_budget.prepare_candidate(&guard, &candidate).ok()?))
    });
    // The screen shows pictures that such a frame would take away.
    if runtime.terminal.composed_without_pictures().is_some() {
        runtime.engine.reclaim_layout(candidate);
        return Err(Undrawn::Never);
    }
    let Some((frame, retained)) = composed else {
        runtime.engine.reclaim_layout(candidate);
        return Err(Undrawn::Later);
    };
    // The verdict this frame was composed under: surfaces still on cells need another frame.
    let composed_deferred = runtime.terminal.deferred_upload_count(frame.graphics());
    let written = match change {
        Some(change) => {
            runtime.terminal.write_frame_with_change(&frame, change, DEFAULT_OUTPUT_BYTES, cancel)
        }
        None => runtime.terminal.write_committed_graphics_frame_checked(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            Some(frame.screen()),
            DEFAULT_OUTPUT_BYTES,
            cancel,
            drawn.cursor_requires_physical_proof,
        ),
    };
    let output = match written_output(state, runtime, written) {
        Ok(output) => output,
        Err(undrawn) => {
            runtime.engine.reclaim_layout(candidate);
            return Err(undrawn);
        }
    };
    let replaced = publish_output(state, signal, notifier, drawn, output, |guard| {
        guard.last_frame_revision = Some(frame.revision());
        #[cfg(test)]
        {
            guard.last_graphics = Some(frame.graphics().clone());
        }
        rich_budget.retain_candidate(guard, runtime, candidate, retained, false)
    });
    drop(replaced);
    Ok(runtime.terminal.owed_uploads(composed_deferred))
}

/// The bytes of a write for the host, or why there are none.
fn written_output(
    state: &Arc<Mutex<SessionState>>,
    runtime: &mut WorkerRuntime,
    written: Result<sytui_terminal::WriteReceipt, CommittedFrameError>,
) -> Result<Vec<u8>, Undrawn> {
    refresh_native_graphics_evidence(state, runtime);
    publish_terminal_observation(state, runtime);
    match written {
        Ok(_) => runtime.terminal.take_output(usize::MAX).map_err(Undrawn::Output),
        Err(CommittedFrameError::Preparation(_)) => Err(Undrawn::Later),
        Err(CommittedFrameError::Output(error) | CommittedFrameError::Written(_, error)) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the outcome is asserted separately; this only drains pending state"
            )]
            let _ = runtime.terminal.take_output(usize::MAX);
            Err(Undrawn::Output(if error.is_output_cut() {
                BindingError::output_fenced(error.message())
            } else {
                error
            }))
        }
    }
}

/// Queue `output` and note in the session what came with it, unless that is gone. It is written either
/// way. Gives back what `note` replaced, to be freed after the session is released.
fn publish_output<Replaced>(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    drawn: &DeferredUploads,
    output: Vec<u8>,
    note: impl FnOnce(&mut SessionState) -> Replaced,
) -> Option<Replaced> {
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    let mut guard = crate::lock::lock(state);
    if guard.disposed {
        return None;
    }
    if !output.is_empty() {
        guard.output.push_back(drawn.record(output));
    }
    let replaced = note(&mut guard);
    drop(guard);
    signal.notify_all();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort wake notification after the outcome is already recorded"
    )]
    let _ = notifier.dispatch_held();
    Some(replaced)
}

/// The committed scene drawn again by `candidate`, or `None` when it cannot be drawn now.
pub(super) fn compose_committed_scene(
    candidate: &mut Engine,
    runtime: &WorkerRuntime,
    context: &CommitContext,
    viewport: ViewportSnapshot,
    rich_budget: &mut dyn RichStyleBudget,
) -> Option<CommittedFrame> {
    take_route(candidate, &runtime.terminal);
    candidate.set_text_sizing(runtime.terminal.draws_scaled_text() && text_sizing_enabled(context));
    let layout = solve_layout(candidate, viewport, context).ok()?;
    let (frame, _) = commit_frame_for(
        candidate,
        &runtime.terminal,
        viewport.columns,
        context,
        &layout,
        rich_budget,
    )
    .ok()?;
    Some(frame)
}

/// Writing records uploads in the terminal model, so a frame the session cannot queue would
/// leave the model ahead of the screen. Only write when the terminal's cap fits the queue.
fn terminal_output_fits_session(terminal_limit: Option<usize>, session_limit: usize) -> bool {
    terminal_limit.is_some_and(|limit| limit <= session_limit)
}

fn fail_closed(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
) {
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    {
        let mut guard = crate::lock::lock(state);
        if !guard.disposed {
            guard.worker_failure.get_or_insert(error);
        }
    }
    signal.notify_all();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort wake notification after the outcome is already recorded"
    )]
    let _ = notifier.dispatch_held();
}

#[cfg(test)]
pub(in crate::session::worker) mod tests {
    use super::super::scheduling::timed_duties;
    use super::*;
    use crate::TestValueExt;
    use crate::terminal::{NativeTerminal, NativeTerminalMode};
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation,
        MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    #[expect(
        clippy::disallowed_methods,
        reason = "The test fixture needs a real Instant to build a due follow-up."
    )]
    fn owed(remaining: u32, deferred: usize) -> DeferredUploads {
        DeferredUploads {
            context: CommitContext::default(),
            viewport: ViewportSnapshot { columns: 1, rows: 1 },
            transaction: 1,
            frame: String::new(),
            root_epoch: 1,
            cursor_requires_physical_proof: false,
            deferred,
            remaining,
            due: Instant::now(),
        }
    }

    #[test]
    fn a_lent_terminal_has_no_timed_duty_and_gets_the_follow_up_back() {
        let clock = Arc::new(Mutex::new(None));
        let mut runtime = WorkerRuntime::new(
            NativeTerminalMode::Headless,
            clock,
            &Arc::new(AtomicBool::new(false)),
            None,
            None,
            None,
            None,
            None,
            false,
        )
        .assert_value("headless runtime");
        runtime.deferred_uploads = Some(owed(3, 2));

        runtime.terminal_released = true;
        assert_eq!(timed_duties(&runtime), (None, None));
        runtime.terminal_released = false;
        assert!(timed_duties(&runtime).1.is_some());
    }

    #[test]
    fn a_terminal_cap_above_the_session_limit_ends_the_follow_up() {
        assert!(terminal_output_fits_session(Some(DEFAULT_OUTPUT_BYTES), DEFAULT_OUTPUT_BYTES));
        assert!(terminal_output_fits_session(Some(1), 2));
        assert!(!terminal_output_fits_session(Some(3), 2));
        assert!(!terminal_output_fits_session(None, 2), "an unknown cap is not trusted");
    }

    #[test]
    fn transient_early_exits_rearm_the_follow_up_within_its_bound() {
        let retried = owed(3, 2).next(Step::Retry).expect("a transient exit re-arms");
        assert_eq!(retried.remaining, 2);
        assert_eq!(retried.deferred, 2, "a retry admitted nothing");
        let waiting =
            owed(1, 2).next(Step::Wait).expect("an undrained frame never spends the bound");
        assert_eq!(waiting.remaining, 1);
        assert!(owed(1, 2).next(Step::Retry).is_none(), "retries are bounded");
    }

    /// Two translucent 128x64 cell panels: one upload frame of 4 MiB holds only one of them.
    fn two_large_panels() -> MutationBatch {
        let handle = |node: u64| {
            HostHandle::new(
                SessionId::new(1).assert_value("session"),
                NodeId::new(node).assert_value("node"),
                NodeGeneration::new(1).assert_value("generation"),
            )
        };
        let text = |value: &str| {
            BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("bounded text")
        };
        let style = |node: u64, name: &str, value: PropertyValue| Mutation::SetStyle {
            handle: handle(node),
            name: text(name),
            value,
        };
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "direction", PropertyValue::Text(text("column"))),
            style(1, "width", PropertyValue::Integer(128)),
            style(1, "height", PropertyValue::Integer(128)),
        ];
        for (node, color) in [(10, "#0000ffcc"), (11, "#00ff00cc")] {
            operations.extend([
                Mutation::CreateView { handle: handle(node), parent: handle(1) },
                style(node, "width", PropertyValue::Integer(128)),
                style(node, "height", PropertyValue::Integer(64)),
                style(node, "radius", PropertyValue::Integer(8)),
                style(node, "background", PropertyValue::Text(text(color))),
                Mutation::Append { parent: handle(1), child: handle(node) },
            ]);
        }
        operations.push(Mutation::Commit { transaction: TransactionId::new(1).assert_value("id") });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).assert_value("batch")
    }

    pub(in crate::session::worker) const PANELS_VIEWPORT: ViewportSnapshot =
        ViewportSnapshot { columns: 128, rows: 128 };

    /// A session whose scene is two panels, of which one frame uploads only the first.
    pub(in crate::session::worker) fn two_panel_session()
    -> (WorkerRuntime, Arc<Mutex<SessionState>>, CommitContext) {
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
        .assert_value("headless runtime");
        runtime.terminal =
            NativeTerminal::new_injected(128, 128, DEFAULT_OUTPUT_BYTES).assert_value("terminal");
        runtime
            .terminal
            .install_trusted_graphics_for_test(7, "kitty", 128, 128, 8, 16, 1024, 2048)
            .assert_value("graphics evidence");
        runtime.engine.apply_batch(&two_large_panels()).assert_value("scene");
        let context = CommitContext {
            color_depth: Some(sytui_engine::AnsiColorDepth::TrueColor),
            ..CommitContext::default()
        };
        (runtime, Arc::new(Mutex::new(SessionState::default())), context)
    }

    /// The committed scene as the next commit would draw it.
    pub(in crate::session::worker) fn draw_panels(
        runtime: &mut WorkerRuntime,
        state: &Arc<Mutex<SessionState>>,
        context: &CommitContext,
    ) -> CommittedFrame {
        let mut budget = RichExecutionBudget::new(state, 0);
        let mut drawn = runtime.engine.try_fork_rich_for_commit(&mut budget).assert_value("fork");
        compose_committed_scene(&mut drawn, runtime, context, PANELS_VIEWPORT, &mut budget)
            .assert_value("frame")
    }

    pub(in crate::session::worker) fn host_sees_pending_pictures(
        state: &Arc<Mutex<SessionState>>,
    ) -> bool {
        crate::lock::lock(state)
            .terminal_observation
            .as_ref()
            .assert_value("observation")
            .pictures_pending
    }

    #[test]
    fn the_follow_up_that_lands_the_last_picture_publishes_that_none_is_pending() {
        let (mut runtime, state, context) = two_panel_session();
        let signal = Arc::new(Condvar::new());
        let notifier =
            WakeNotifier { handler: Arc::default(), dispatch: Arc::default(), hook: None };
        let cancel = Arc::new(AtomicBool::new(false));

        // What a commit leaves behind: a written frame, its observation and the owed follow-up.
        let frame = draw_panels(&mut runtime, &state, &context);
        let mut follow_up = owed(MAX_DEFERRED_UPLOAD_FRAMES, 0);
        follow_up.context = context;
        follow_up.viewport = PANELS_VIEWPORT;
        follow_up.deferred = runtime.terminal.deferred_upload_count(frame.graphics());
        assert_eq!(follow_up.deferred, 1, "the second panel waits for a later frame");
        runtime
            .terminal
            .write_committed_graphics_frame(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                DEFAULT_OUTPUT_BYTES,
                &cancel,
            )
            .assert_value("written");
        runtime.terminal.take_output(usize::MAX).assert_value("drained");
        publish_terminal_observation(&state, &runtime);
        assert!(host_sees_pending_pictures(&state));
        runtime.deferred_uploads = Some(follow_up);

        execute_deferred_uploads(&state, &signal, &notifier, &mut runtime, &cancel);

        assert!(runtime.deferred_uploads.is_none(), "nothing is owed any more");
        assert!(
            !host_sees_pending_pictures(&state),
            "the host still waits for pictures the screen already shows"
        );
    }

    #[test]
    fn a_frame_ends_the_follow_up_once_nothing_is_owed_or_nothing_progressed() {
        assert!(owed(5, 2).next(Step::End).is_none());
        assert!(owed(5, 2).next(Step::Wrote(0)).is_none(), "every surface is resident");
        assert!(owed(5, 2).next(Step::Wrote(2)).is_none(), "no progress: the rest cannot fit");
        let progressed = owed(5, 2).next(Step::Wrote(1)).expect("progress continues");
        assert_eq!((progressed.deferred, progressed.remaining), (1, 4));
    }
}
