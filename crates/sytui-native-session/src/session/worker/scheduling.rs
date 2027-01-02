//! The worker loop: picks the next unit of work and executes terminal controls.

use crate::session::types::lock_state;
use std::collections::VecDeque;
use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use super::super::coordinator::frame_options;
#[cfg(test)]
use super::super::types::WorkerOperationKind;
#[cfg(test)]
use super::super::types::WorkerPanicPoint;
use super::super::types::{
    CommitContext, EngineRead, InFlightInputIdentity, InFlightWork, NativeTerminalControl,
    PendingWork, SessionState, SplitFooterOp,
};
use super::commit::execute_commit;
use super::cursor_wait::{CURSOR_WAIT_SLICE, CursorGate, gate_commit_on_cursor_proof};
use super::deferred_uploads::{DeferredUploads, execute_deferred_uploads};
use super::dispatch::WakeNotifier;
use super::footer_redraw::redraw_kept_footer;
use super::footer_wait::{asks_footer_size_first, gate_on_footer_size};
use super::hand_over::{change_footer, draw_held_frame};
use super::input::{
    execute_input, execute_resize, publish_terminal_observation, refresh_native_graphics_evidence,
    settle_pending_frame_after_deadline,
};
use super::outcome::{
    WorkerOutcome, fail_terminal_control, finish_control, publish_worker_outcome,
};
use super::pointer_shape::refresh_pointer_shape;
use super::runtime::WorkerRuntime;
use crate::terminal::{FooterChange, GraphicsRoute};
use crate::{BindingError, BindingResult};

pub(crate) fn worker_loop(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    mut runtime: WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    loop {
        let Some(work) = next_work(state, signal, notifier, &mut runtime, cancel) else {
            break;
        };
        let route = runtime.terminal.drawn_route();
        if !run_work(state, signal, notifier, &mut runtime, cancel, work) {
            break;
        }
        announce_route_change(route, state, notifier, &runtime);
    }
    runtime.terminal.discard_unsent_opening();
    // The terminal closes with the runtime, and leaves a kept footer as it stands.
    redraw_kept_footer(state, &mut runtime, false);
}

/// Publishes a drawing route that moved away from `before` and wakes the host, which repaints for
/// it or learns that a proof settled on cells. A proof can end at a deadline, with no input record
/// behind it to wake anyone.
fn announce_route_change(
    before: (GraphicsRoute, &'static str),
    state: &Arc<Mutex<SessionState>>,
    notifier: &WakeNotifier,
    runtime: &WorkerRuntime,
) {
    if runtime.terminal.drawn_route() == before {
        return;
    }
    publish_terminal_observation(state, runtime);
    #[expect(clippy::let_underscore_must_use, reason = "the observation stays readable")]
    let _ = notifier.dispatch_held();
}

/// The queue holds no work that may run until a graphics reply or its deadline arrives.
struct CursorWait;

/// Blocks until a unit of work is queued and marks it in flight; `None` ends the worker.
fn next_work(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) -> Option<PendingWork> {
    let mut guard = crate::lock::lock(state);
    guard.output_stopped = false;
    loop {
        if guard.disposed || guard.worker_failure.is_some() || cancel.load(Ordering::Acquire) {
            return None;
        }
        if !guard.engine_reads.is_empty() {
            let requests = std::mem::take(&mut guard.engine_reads);
            drop(guard);
            for request in requests {
                serve_engine_read(runtime, &request);
            }
            runtime.terminal.wait_on_for_lines();
            guard = crate::lock::lock(state);
            continue;
        }
        if guard.footer_answers_ended {
            runtime.terminal.end_footer_answers();
        }
        // Work that is held back or keeps coming would never leave the worker idle for this.
        if !runtime.terminal_released && runtime.terminal.footer_check_is_due() {
            drop(guard);
            runtime.terminal.check_due_footer_size();
            guard = crate::lock::lock(state);
            continue;
        }
        if !runtime.terminal_released
            && !guard.output_desynchronized
            && runtime.terminal.held_lines_are_due()
        {
            drop(guard);
            if runtime.terminal.print_held_lines() {
                runtime.deferred_uploads = DeferredUploads::redraw(runtime);
            }
            guard = crate::lock::lock(state);
            continue;
        }
        if !runtime.terminal_released
            && !guard.output_desynchronized
            && runtime.terminal.held_frame_is_due()
            && !prints_lines(&guard.work)
        {
            drop(guard);
            draw_held_frame(state, signal, notifier, runtime, cancel);
            guard = crate::lock::lock(state);
            continue;
        }
        if !runtime.terminal_released
            && !guard.output_desynchronized
            && asks_footer_size_first(&guard.work, &runtime.terminal)
        {
            drop(guard);
            runtime.terminal.ask_footer_size_first();
            guard = crate::lock::lock(state);
            continue;
        }
        match pick_work(&mut guard, runtime) {
            Ok(Some(work)) => {
                register_in_flight(&mut guard, &work);
                return Some(work);
            }
            Err(CursorWait) => {
                let Ok((next_guard, _)) = signal.wait_timeout(guard, CURSOR_WAIT_SLICE) else {
                    return None;
                };
                drop(next_guard);
                let route = runtime.terminal.drawn_route();
                if let Err(error) = runtime.terminal.poll_probe_deadlines() {
                    runtime.terminal.disable_graphics_probes_after(&error);
                }
                settle_pending_frame_after_deadline(state, runtime);
                announce_route_change(route, state, notifier, runtime);
                guard = crate::lock::lock(state);
            }
            Ok(None) => {
                guard = wait_for_idle_work(guard, state, signal, notifier, runtime, cancel)?;
            }
        }
    }
}

/// Whether the lines a frame waits for are in the queue.
fn prints_lines(work: &VecDeque<PendingWork>) -> bool {
    work.iter().any(|work| {
        matches!(
            work,
            PendingWork::TerminalControl {
                command: NativeTerminalControl::SplitFooter {
                    operation: SplitFooterOp::WriteAbove { hand_over: Some(_), .. },
                    ..
                },
                ..
            }
        )
    })
}

pub(in crate::session::worker) fn serve_engine_read(runtime: &WorkerRuntime, request: &EngineRead) {
    let engine = runtime.pending_engine.as_ref().unwrap_or(&runtime.engine);
    // The requester may have timed out; the reply has nowhere to go then.
    match request {
        EngineRead::DetachedPaint { handle, columns, reply } => {
            let result = committed_context(runtime, "paint").and_then(|context| {
                let mut options = frame_options(&runtime.terminal, *columns, context)?;
                options.columns = *columns;
                engine.paint_detached(*handle, &options).map_err(|error| {
                    BindingError::invalid_input(format!("native detached paint failed: {error}"))
                })
            });
            #[expect(clippy::let_underscore_must_use, reason = "a gone receiver owns no outcome")]
            let _ = reply.send(result);
        }
        EngineRead::ComputedStyle { handle, reply } => {
            let result = committed_context(runtime, "read styles").and_then(|_| {
                let values = engine.computed_values(*handle).map_err(|error| {
                    BindingError::invalid_input(format!("native style read failed: {error}"))
                })?;
                Ok(values.into_iter().map(Into::into).collect())
            });
            #[expect(clippy::let_underscore_must_use, reason = "a gone receiver owns no outcome")]
            let _ = reply.send(result);
        }
    }
}

fn committed_context<'a>(
    runtime: &'a WorkerRuntime,
    purpose: &str,
) -> BindingResult<&'a CommitContext> {
    runtime.detached_context.as_ref().ok_or_else(|| {
        BindingError::invalid_state(format!("no frame has been committed to {purpose} with"))
    })
}

fn pick_work(
    guard: &mut SessionState,
    runtime: &WorkerRuntime,
) -> Result<Option<PendingWork>, CursorWait> {
    // The terminal is lent out: only giving it back or releasing it again may run. Everything else
    // keeps its place in the queue.
    if runtime.terminal_released {
        let index = guard.work.iter().position(|work| {
            matches!(
                work,
                PendingWork::TerminalControl { command: NativeTerminalControl::Suspend { .. }, .. }
            )
        });
        return Ok(index.and_then(|index| guard.work.remove(index)));
    }
    let work = if guard.output_desynchronized {
        guard
            .work
            .iter()
            .position(|work| {
                matches!(
                    work,
                    PendingWork::Commit(pending)
                        if pending.recovery_for.is_some()
                )
            })
            .and_then(|index| guard.work.remove(index))
    } else {
        // Only the first commit waits for the startup answers, and only briefly; the gate ends
        // the wait when something else the host read is queued behind it.
        let wait_for_graphics = matches!(guard.work.front(), Some(PendingWork::Commit(_)))
            && runtime.terminal.holds_first_frame();
        let gate =
            match gate_commit_on_cursor_proof(&guard.work, &runtime.terminal, wait_for_graphics) {
                CursorGate::Run => gate_on_footer_size(&guard.work, &runtime.terminal),
                held => held,
            };
        match gate {
            CursorGate::Run => guard.work.pop_front(),
            CursorGate::Prefer(index) => guard.work.remove(index),
            CursorGate::Wait => return Err(CursorWait),
        }
    };
    Ok(work)
}

pub(in crate::session::worker) fn register_in_flight(guard: &mut SessionState, work: &PendingWork) {
    guard.in_flight_work = Some(match work {
        PendingWork::Commit(pending) => InFlightWork::Commit {
            transaction: pending.transaction,
            resident_bytes: pending.resident_bytes,
            published: false,
        },
        PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => InFlightWork::Input {
            identity: InFlightInputIdentity::from_pending(pending),
            waiting: (!pending.handed_on).then(|| Box::new(pending.clone())),
            published: pending.handed_on,
            retain_pending: false,
        },
        PendingWork::HostRouteBinding { resident_bytes, .. } => {
            InFlightWork::HostRouteBinding { resident_bytes: *resident_bytes }
        }
        PendingWork::TerminalControl { completion, resident_bytes, .. } => {
            InFlightWork::TerminalControl {
                completion: completion.clone(),
                resident_bytes: *resident_bytes,
            }
        }
    });
    guard.in_flight = guard.in_flight.saturating_add(1);
    match work {
        PendingWork::Commit(_) => {
            guard.in_flight_commits = guard.in_flight_commits.saturating_add(1);
        }
        PendingWork::Input(_) | PendingWork::Resize { .. } => {
            guard.in_flight_input = guard.in_flight_input.saturating_add(1);
        }
        PendingWork::HostRouteBinding { .. } | PendingWork::TerminalControl { .. } => {}
    }
}

/// How long until the next reply poll and the next deferred upload. A lent terminal has neither,
/// so the worker sleeps until it is notified.
pub(super) fn timed_duties(runtime: &WorkerRuntime) -> (Option<Duration>, Option<Duration>) {
    if runtime.terminal_released {
        return (None, None);
    }
    (
        runtime.terminal.next_runtime_kitty_reply_deadline(),
        runtime.deferred_uploads.as_ref().map(DeferredUploads::wait),
    )
}

/// Waits on the nearest timed duty (reply poll, deferred upload) or for a
/// notification, running the duty that came due; `None` ends the worker.
fn wait_for_idle_work<'a>(
    guard: std::sync::MutexGuard<'a, SessionState>,
    state: &'a Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) -> Option<std::sync::MutexGuard<'a, SessionState>> {
    let (reply_deadline, deferred_wait) = timed_duties(runtime);
    let Some(wait) = reply_deadline.into_iter().chain(deferred_wait).min() else {
        return signal.wait(guard).ok();
    };
    let asked_at_ms = runtime.terminal.runtime_now_ms();
    let Ok((next_guard, wait_result)) = signal.wait_timeout(guard, wait) else {
        return None;
    };
    runtime.terminal.note_worker_wake(asked_at_ms, wait);
    if !wait_result.timed_out() {
        return Some(next_guard);
    }
    drop(next_guard);
    if reply_deadline == Some(wait) {
        let route = runtime.terminal.drawn_route();
        if let Err(error) = runtime.terminal.poll_runtime_kitty_replies_now() {
            publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
            return None;
        }
        refresh_native_graphics_evidence(state, runtime);
        settle_pending_frame_after_deadline(state, runtime);
        announce_route_change(route, state, notifier, runtime);
    }
    if deferred_wait == Some(wait) {
        execute_deferred_uploads(state, signal, notifier, runtime, cancel);
    }
    Some(crate::lock::lock(state))
}

/// Executes one unit of work; `false` ends the worker.
fn run_work(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &Arc<AtomicBool>,
    work: PendingWork,
) -> bool {
    #[cfg(test)]
    let operation_kind = match &work {
        PendingWork::Commit(_) => WorkerOperationKind::Commit,
        PendingWork::Input(_) => WorkerOperationKind::Input,
        PendingWork::Resize { .. } => WorkerOperationKind::Resize,
        PendingWork::HostRouteBinding { .. } => WorkerOperationKind::HostRouteBinding,
        PendingWork::TerminalControl { command, .. } => control_kind(command),
    };
    let route_binding_bytes = match &work {
        PendingWork::HostRouteBinding { resident_bytes, .. } => Some(*resident_bytes),
        _ => None,
    };
    // A terminal control pauses itself, after its generation check.
    #[cfg(test)]
    if !matches!(work, PendingWork::TerminalControl { .. }) {
        notifier.pause_worker_before_execution(operation_kind);
    }
    match work {
        PendingWork::Commit(pending) => {
            execute_commit(state, signal, notifier, runtime, pending, cancel);
        }
        PendingWork::Input(pending) => {
            execute_input(state, signal, notifier, runtime, pending);
        }
        PendingWork::Resize { pending, columns, rows, unchanged } => {
            runtime.deferred_uploads = None;
            execute_resize(state, signal, notifier, runtime, pending, (columns, rows), unchanged);
        }
        PendingWork::HostRouteBinding { witness, generation, .. } => {
            #[cfg(test)]
            notifier.panic_worker_at(operation_kind, WorkerPanicPoint::BeforePublication);
            if let Err(error) = runtime.terminal.bind_host_route_witness(witness, &generation) {
                finish_route_binding(state, route_binding_bytes);
                publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
                return false;
            }
            publish_terminal_observation(state, runtime);
        }
        PendingWork::TerminalControl { command, completion, resident_bytes } => {
            execute_terminal_control(
                state,
                signal,
                notifier,
                runtime,
                cancel,
                &command,
                &completion,
                resident_bytes,
            );
            return true;
        }
    }
    refresh_native_graphics_evidence(state, runtime);
    if route_binding_bytes.is_some() {
        #[cfg(test)]
        notifier.panic_worker_at(operation_kind, WorkerPanicPoint::AfterPublication);
        finish_route_binding(state, route_binding_bytes);
        signal.notify_all();
    }
    true
}

fn finish_route_binding(state: &Arc<Mutex<SessionState>>, route_binding_bytes: Option<usize>) {
    let mut guard = crate::lock::lock(state);
    if let Some(resident_bytes) = route_binding_bytes {
        finish_control(&mut guard, resident_bytes);
    }
    guard.in_flight_work = None;
}

#[cfg(test)]
const fn control_kind(command: &NativeTerminalControl) -> WorkerOperationKind {
    match command {
        NativeTerminalControl::MouseModeLease(_) => WorkerOperationKind::MouseModeLease,
        NativeTerminalControl::Suspend { .. } => WorkerOperationKind::Suspend,
        NativeTerminalControl::SequenceWrite { .. }
        | NativeTerminalControl::SplitFooter { .. }
        | NativeTerminalControl::ReplayModes { .. } => WorkerOperationKind::SequenceWrite,
    }
}

fn take_terminal_back(
    state: &Mutex<SessionState>,
    runtime: &mut WorkerRuntime,
) -> BindingResult<()> {
    runtime.terminal.resume()?;
    crate::lock::lock(state)
        .input_parser
        .disown_waiting_replies(runtime.terminal.input_before_questions());
    // The borrower drew over the screen: the next frame must be complete.
    runtime.reset_frame_baselines();
    refresh_pointer_shape(runtime);
    Ok(())
}

fn write_split_footer(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    operation: &SplitFooterOp,
    cancel: &AtomicBool,
) -> BindingResult<()> {
    let terminal = &mut runtime.terminal;
    match operation {
        SplitFooterOp::SetRows(rows) => {
            let change = FooterChange { rows: Some(*rows), lines: &[] };
            change_footer(state, signal, notifier, runtime, cancel, change, None)
        }
        SplitFooterOp::WriteAbove { rows, ticket, hand_over } => {
            let menu = terminal.shows_drawn_overlay();
            let change =
                FooterChange { rows: hand_over.map(|frame| frame.footer_rows), lines: rows };
            let transaction = hand_over.map(|frame| frame.transaction);
            change_footer(state, signal, notifier, runtime, cancel, change, transaction)?;
            let cleared = menu && runtime.terminal.split_footer_needs_repaint();
            // Whatever becomes of the session now, the rows are on the terminal.
            if let Some(ticket) = ticket {
                crate::lock::lock(state).written_above.add(*ticket);
            }
            if cleared {
                runtime.deferred_uploads = DeferredUploads::redraw(runtime);
            }
            Ok(())
        }
        SplitFooterOp::RewriteAbove { replaced: Some(replaced), rows, kept } => {
            terminal.rewrite_above(replaced, rows, *kept, cancel)
        }
        SplitFooterOp::RewriteAbove { replaced: None, rows, .. } => {
            terminal.replace_scrollback(rows, cancel)
        }
        SplitFooterOp::ClearScrollback => terminal.clear_scrollback(cancel),
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "The serialized terminal control needs worker, cancellation, completion, and accounting context."
)]
fn execute_terminal_control(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &AtomicBool,
    command: &NativeTerminalControl,
    completion: &std::sync::mpsc::SyncSender<BindingResult<()>>,
    resident_bytes: usize,
) {
    // No lock is held over the write: the host takes the same ones to hand over input, a frame or
    // a new size and to dispose, and must not wait there for a terminal that stopped reading.
    let mut result = validate_terminal_control_generation(state, command);
    let is_sequence = matches!(
        command,
        NativeTerminalControl::SequenceWrite { .. }
            | NativeTerminalControl::SplitFooter { .. }
            | NativeTerminalControl::ReplayModes { .. }
    );
    #[cfg(test)]
    if result.is_ok() {
        notifier.pause_worker_before_execution(control_kind(command));
    }
    let mut terminal_write_error = None;
    if result.is_ok() {
        result = if cancel.load(Ordering::Acquire) {
            Err(BindingError::invalid_state(
                "native terminal control was cancelled during disposal",
            ))
        } else {
            let written = match command {
                NativeTerminalControl::MouseModeLease(lease) => {
                    runtime.terminal.set_mouse_mode_lease(lease.enabled())
                }
                // Releasing again would write to whoever holds the terminal now.
                NativeTerminalControl::Suspend { suspended: true, .. } => {
                    if std::mem::replace(&mut runtime.terminal_released, true) {
                        Ok(())
                    } else {
                        redraw_kept_footer(state, runtime, true);
                        runtime.terminal.suspend(cancel)
                    }
                }
                // A suspend that timed out was withdrawn: the terminal was never given back.
                NativeTerminalControl::Suspend { suspended: false, .. } => {
                    if std::mem::take(&mut runtime.terminal_released) {
                        take_terminal_back(state, runtime)
                    } else {
                        Ok(())
                    }
                }
                NativeTerminalControl::SequenceWrite { payload, .. } => {
                    runtime.terminal.write_control_sequence(payload, cancel)
                }
                NativeTerminalControl::ReplayModes { resized, .. } => {
                    runtime.terminal.replay_modes(*resized, cancel)
                }
                NativeTerminalControl::SplitFooter { operation, .. } => {
                    write_split_footer(state, signal, notifier, runtime, operation, cancel)
                }
            };
            match written {
                Ok(()) => Ok(()),
                // A clipboard write that left no partial output fails alone;
                // the terminal and later frames are unaffected.
                Err(error) if is_sequence && !error.is_output_fenced() => Err(error),
                Err(error) => {
                    terminal_write_error = Some(error.clone());
                    Err(error)
                }
            }
        };
    }
    if result.is_ok() && cancel.load(Ordering::Acquire) {
        result = Err(BindingError::invalid_state(
            "native terminal control was cancelled during disposal",
        ));
    }
    #[cfg(test)]
    notifier.panic_worker_at(control_kind(command), WorkerPanicPoint::BeforePublication);

    let result = if let Some(error) = terminal_write_error {
        fail_terminal_control(state, notifier, &error, resident_bytes);
        Err(error)
    } else {
        match state.lock() {
            Ok(mut guard) => {
                if guard.disposed {
                    result = Err(BindingError::invalid_state("native session is already disposed"));
                } else if let Some(error) = guard.worker_failure.clone() {
                    result = Err(error);
                }
                finish_control(&mut guard, resident_bytes);
                guard.in_flight_work = None;
                result
            }
            Err(_) => Err(BindingError::internal("native session state lock is poisoned")),
        }
    };
    signal.notify_all();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the receiver may already be gone; its side owns the outcome"
    )]
    let _ = completion.send(result);
}

fn validate_terminal_control_generation(
    state: &Arc<Mutex<SessionState>>,
    command: &NativeTerminalControl,
) -> BindingResult<()> {
    let generation = command.generation();
    let guard = lock_state(state)?;
    if guard.disposed {
        return Err(BindingError::invalid_state("native session is already disposed"));
    }
    guard.ensure_worker_available()?;
    guard.ensure_output_synchronized()?;
    // Suspend, resume and replay act on whatever modes the terminal holds when they run, and
    // the split footer lays rows out for the size the terminal has then, so a resize that moved
    // the generation while they waited does not make them wrong.
    let bound_to_generation = !matches!(
        command,
        NativeTerminalControl::Suspend { .. }
            | NativeTerminalControl::ReplayModes { .. }
            | NativeTerminalControl::SplitFooter { .. }
    );
    if bound_to_generation
        && (generation.session() != guard.input_parser.session_generation()
            || generation.route() != guard.input_parser.route_generation())
    {
        return Err(BindingError::stale_generation("native terminal control generation is stale"));
    }
    if matches!(command, NativeTerminalControl::MouseModeLease(_)) {
        super::super::types::ensure_native_mouse_mode_platform_supported()?;
    }
    Ok(())
}
