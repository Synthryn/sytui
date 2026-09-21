use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, Ordering},
};

use super::super::types::{PendingWork, SessionState};
use super::commit::execute_commit;
use super::dispatch::WakeNotifier;
use super::input::{execute_input, execute_resize};
use super::outcome::{WorkerOutcome, publish_input_worker_failure, publish_worker_outcome};
use super::runtime::WorkerRuntime;

#[expect(
    clippy::too_many_lines,
    reason = "Worker scheduling keeps authority, queue selection, and execution ordering together."
)]
pub(crate) fn worker_loop(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    mut runtime: WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    loop {
        let work = {
            let Ok(mut guard) = state.lock() else { return };
            loop {
                if guard.disposed
                    || guard.worker_failure.is_some()
                    || cancel.load(Ordering::Acquire)
                {
                    return;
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
                    guard.work.pop_front()
                };
                if let Some(work) = work {
                    guard.in_flight = guard.in_flight.saturating_add(1);
                    match work {
                        PendingWork::Commit(_) => {
                            guard.in_flight_commits = guard.in_flight_commits.saturating_add(1);
                        }
                        PendingWork::Input(_) | PendingWork::Resize { .. } => {
                            guard.in_flight_input = guard.in_flight_input.saturating_add(1);
                        }
                    }
                    break work;
                }
                if let Some(deadline) = runtime.terminal.next_runtime_kitty_reply_deadline() {
                    let Ok((next_guard, wait_result)) = signal.wait_timeout(guard, deadline) else {
                        return;
                    };
                    guard = next_guard;
                    if wait_result.timed_out() {
                        drop(guard);
                        let timeout_epoch = match runtime.pixel_surfaces.invalidate_authority(1) {
                            Ok(epoch) => epoch,
                            Err(error) => {
                                publish_worker_outcome(
                                    state,
                                    signal,
                                    notifier,
                                    WorkerOutcome::Startup { error },
                                );
                                return;
                            }
                        };
                        if let Err(error) = runtime.terminal.poll_runtime_kitty_replies_now() {
                            publish_worker_outcome(
                                state,
                                signal,
                                notifier,
                                WorkerOutcome::Startup { error },
                            );
                            return;
                        }
                        if let Err(error) = runtime.refresh_pixel_surface_authority(timeout_epoch) {
                            publish_worker_outcome(
                                state,
                                signal,
                                notifier,
                                WorkerOutcome::Startup { error },
                            );
                            return;
                        }
                        guard = match state.lock() {
                            Ok(guard) => guard,
                            Err(_) => return,
                        };
                    }
                } else {
                    guard = match signal.wait(guard) {
                        Ok(guard) => guard,
                        Err(_) => return,
                    };
                }
            }
        };

        let pixel_authority_epoch = match &work {
            PendingWork::Commit(pending) => pending.pixel_authority_epoch,
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                pending.pixel_authority_epoch
            }
        };
        if let Err(error) = runtime.pixel_surfaces.clear_authority() {
            match work {
                PendingWork::Commit(pending) => publish_worker_outcome(
                    state,
                    signal,
                    notifier,
                    WorkerOutcome::StartupCommit {
                        error,
                        transaction: pending.transaction,
                        full_frame: pending.context.full_frame,
                        resident_bytes: pending.resident_bytes,
                    },
                ),
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    publish_input_worker_failure(
                        state,
                        signal,
                        notifier,
                        error,
                        pending.resident_bytes,
                    );
                }
            }
            return;
        }

        match work {
            PendingWork::Commit(pending) => {
                execute_commit(state, signal, notifier, &mut runtime, pending, cancel);
            }
            PendingWork::Input(pending) => {
                execute_input(state, signal, notifier, &mut runtime, pending);
            }
            PendingWork::Resize { pending, columns, rows } => {
                execute_resize(state, signal, notifier, &mut runtime, pending, columns, rows);
            }
        }
        if let Err(error) = runtime.refresh_pixel_surface_authority(pixel_authority_epoch) {
            publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
            return;
        }
    }
}
