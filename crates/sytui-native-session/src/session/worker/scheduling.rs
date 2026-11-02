use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, Ordering},
};

#[cfg(test)]
use super::super::types::WorkerPanicPoint;
use super::super::types::{
    InFlightInputIdentity, InFlightWork, NativeTerminalControl, PendingWork, SessionState,
    WorkerOperationKind,
};
use super::commit::execute_commit;
use super::dispatch::WakeNotifier;
use super::input::{
    execute_input, execute_resize, publish_terminal_observation, refresh_native_graphics_evidence,
};
use super::outcome::{
    WorkerOutcome, fail_terminal_control_held, finish_host_route_binding, finish_terminal_control,
    publish_input_worker_failure, publish_worker_outcome,
};
use super::runtime::WorkerRuntime;
use crate::{BindingError, BindingResult};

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
                    guard.in_flight_work = Some(match &work {
                        PendingWork::Commit(pending) => InFlightWork::Commit {
                            transaction: pending.transaction,
                            resident_bytes: pending.resident_bytes,
                            published: false,
                        },
                        PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                            InFlightWork::Input {
                                identity: InFlightInputIdentity::from_pending(pending),
                                published: false,
                                retain_pending: false,
                            }
                        }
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
                        PendingWork::HostRouteBinding { .. }
                        | PendingWork::TerminalControl { .. } => {}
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
                        refresh_native_graphics_evidence(state, &runtime);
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

        let operation_kind = match &work {
            PendingWork::Commit(_) => WorkerOperationKind::Commit,
            PendingWork::Input(_) => WorkerOperationKind::Input,
            PendingWork::Resize { .. } => WorkerOperationKind::Resize,
            PendingWork::HostRouteBinding { .. } => WorkerOperationKind::HostRouteBinding,
            PendingWork::TerminalControl { command, .. } => control_kind(command),
        };
        if let PendingWork::TerminalControl { command, completion, resident_bytes } = &work {
            execute_terminal_control(
                state,
                signal,
                notifier,
                &mut runtime,
                cancel,
                command,
                completion,
                *resident_bytes,
            );
            continue;
        }
        let pixel_authority_epoch = match &work {
            PendingWork::Commit(pending) => pending.pixel_authority_epoch,
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                pending.pixel_authority_epoch
            }
            PendingWork::HostRouteBinding { pixel_authority_epoch, .. } => *pixel_authority_epoch,
            PendingWork::TerminalControl { .. } => continue,
        };
        let route_binding_bytes = match &work {
            PendingWork::HostRouteBinding { resident_bytes, .. } => Some(*resident_bytes),
            _ => None,
        };
        #[cfg(test)]
        notifier.pause_worker_before_execution(operation_kind);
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
                        operation_kind,
                    );
                }
                PendingWork::HostRouteBinding { .. } => {
                    if let Ok(mut guard) = state.lock() {
                        if let Some(resident_bytes) = route_binding_bytes {
                            finish_host_route_binding(&mut guard, resident_bytes);
                        }
                        guard.in_flight_work = None;
                    }
                    publish_worker_outcome(
                        state,
                        signal,
                        notifier,
                        WorkerOutcome::Startup { error },
                    );
                }
                PendingWork::TerminalControl { completion, resident_bytes, .. } => {
                    let error = BindingError::internal(
                        "native mouse mode command entered the pixel authority path",
                    );
                    if let Ok(mut guard) = state.lock() {
                        finish_terminal_control(&mut guard, resident_bytes);
                        guard.in_flight_work = None;
                        guard.worker_failure = Some(error.clone());
                    }
                    let _ = completion.send(Err(error));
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
            PendingWork::HostRouteBinding { witness, generation, .. } => {
                #[cfg(test)]
                notifier.panic_worker_at(operation_kind, WorkerPanicPoint::BeforePublication);
                if let Err(error) = runtime.terminal.bind_host_route_witness(witness, &generation) {
                    if let Ok(mut guard) = state.lock() {
                        if let Some(resident_bytes) = route_binding_bytes {
                            finish_host_route_binding(&mut guard, resident_bytes);
                        }
                        guard.in_flight_work = None;
                    }
                    publish_worker_outcome(
                        state,
                        signal,
                        notifier,
                        WorkerOutcome::Startup { error },
                    );
                    return;
                }
                publish_terminal_observation(state, &runtime);
            }
            PendingWork::TerminalControl { completion, resident_bytes, .. } => {
                let error = BindingError::internal(
                    "native mouse mode command entered the pixel authority path",
                );
                if let Ok(mut guard) = state.lock() {
                    finish_terminal_control(&mut guard, resident_bytes);
                    guard.in_flight_work = None;
                    guard.worker_failure = Some(error.clone());
                }
                let _ = completion.send(Err(error));
                continue;
            }
        }
        refresh_native_graphics_evidence(state, &runtime);
        if route_binding_bytes.is_some() {
            #[cfg(test)]
            notifier.panic_worker_at(operation_kind, WorkerPanicPoint::AfterPublication);
            if let Ok(mut guard) = state.lock() {
                if let Some(resident_bytes) = route_binding_bytes {
                    finish_host_route_binding(&mut guard, resident_bytes);
                }
                guard.in_flight_work = None;
            }
            signal.notify_all();
        }
        if let Err(error) = runtime.refresh_pixel_surface_authority(pixel_authority_epoch) {
            publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
            return;
        }
    }
}

const fn control_kind(command: &NativeTerminalControl) -> WorkerOperationKind {
    match command {
        NativeTerminalControl::MouseModeLease(_) => WorkerOperationKind::MouseModeLease,
        NativeTerminalControl::ClipboardWrite { .. } => WorkerOperationKind::ClipboardWrite,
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
    // Admissions, route changes, and disposal take this same lock before state.
    // A mouse lease keeps it through write+flush so its generation check is
    // atomic with output. A clipboard write may be large: it releases the lock
    // so disposal can cancel it instead of waiting for a slow terminal to drain.
    let mut dispatch = Some(notifier.dispatch.lock());
    let mut result = match dispatch.as_ref() {
        Some(Ok(_)) => validate_terminal_control_generation(state, command),
        _ => Err(BindingError::internal("native session wake dispatch lock is poisoned")),
    };
    if matches!(command, NativeTerminalControl::ClipboardWrite { .. }) {
        drop(dispatch.take());
    }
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
                NativeTerminalControl::ClipboardWrite { payload, .. } => {
                    runtime.terminal.write_control_sequence(payload, cancel)
                }
            };
            match written {
                Ok(()) => Ok(()),
                // A clipboard write that left no partial output fails alone;
                // the terminal and later frames are unaffected.
                Err(error)
                    if matches!(command, NativeTerminalControl::ClipboardWrite { .. })
                        && !error.is_output_fenced() =>
                {
                    Err(error)
                }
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
        fail_terminal_control_held(state, notifier, &error, resident_bytes);
        Err(error)
    } else {
        match state.lock() {
            Ok(mut guard) => {
                if guard.disposed {
                    result = Err(BindingError::invalid_state("native session is already disposed"));
                } else if let Some(error) = guard.worker_failure.clone() {
                    result = Err(error);
                }
                finish_terminal_control(&mut guard, resident_bytes);
                guard.in_flight_work = None;
                result
            }
            Err(_) => Err(BindingError::internal("native session state lock is poisoned")),
        }
    };
    signal.notify_all();
    let _ = completion.send(result);
}

fn validate_terminal_control_generation(
    state: &Arc<Mutex<SessionState>>,
    command: &NativeTerminalControl,
) -> BindingResult<()> {
    let generation = command.generation();
    let guard = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
    if guard.disposed {
        return Err(BindingError::invalid_state("native session is already disposed"));
    }
    guard.ensure_worker_available()?;
    guard.ensure_output_synchronized()?;
    if generation.session() != guard.input_parser.session_generation()
        || generation.route() != guard.input_parser.route_generation()
    {
        return Err(BindingError::invalid_state("native terminal control generation is stale"));
    }
    if matches!(command, NativeTerminalControl::MouseModeLease(_)) {
        super::super::types::ensure_native_mouse_mode_platform_supported()?;
    }
    Ok(())
}
