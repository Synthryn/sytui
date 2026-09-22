use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, Ordering},
};

use super::super::NativeTerminalRestorationOwner;
#[cfg(test)]
use super::super::OutputDelayHook;
use super::super::types::{
    SessionState, WORKER_STARTUP_TIMEOUT, remaining_shutdown_time, shutdown_deadline,
};
use super::super::{JoinHandle, sync_channel};
#[cfg(feature = "standalone")]
use super::clocks::NativeReadyPublicationClock;
use super::dispatch::WakeNotifier;
use super::outcome::{WorkerOutcome, publish_worker_outcome, publish_worker_panic};
use super::runtime::WorkerRuntime;
use super::scheduling::worker_loop;
use crate::pixel_surface::PixelSurfaceLedger;
use crate::terminal::{NativeTerminal, NativeTerminalMode};
use crate::{BindingError, BindingResult};
use sytui_terminal::InputParser;

const WORKER_PANIC_MESSAGE: &str = "native session worker panicked";

pub(crate) struct WorkerHandle {
    pub(crate) state: Arc<Mutex<SessionState>>,
    pub(crate) signal: Arc<Condvar>,
    pub(crate) cancel: Arc<AtomicBool>,
    pub(crate) restoration_owner: Arc<NativeTerminalRestorationOwner>,
    pub(crate) finished: Arc<(Mutex<bool>, Condvar)>,
    pub(crate) join: Mutex<Option<JoinHandle<()>>>,
}

impl WorkerHandle {
    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The worker boundary carries terminal mode and test-only lifecycle hooks."
        )
    )]
    pub(crate) fn start(
        state: Arc<Mutex<SessionState>>,
        notifier: &WakeNotifier,
        terminal_mode: NativeTerminalMode,
        pixel_surfaces: PixelSurfaceLedger,
        #[cfg(feature = "standalone")] ready_publication_clock: Arc<
            Mutex<Option<NativeReadyPublicationClock>>,
        >,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> Self {
        let signal = Arc::new(Condvar::new());
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_state = Arc::clone(&state);
        let worker_signal = Arc::clone(&signal);
        let worker_cancel = Arc::clone(&cancel);
        let worker_notifier = notifier.clone();
        let worker_finished = Arc::new((Mutex::new(false), Condvar::new()));
        let worker_finished_signal = Arc::clone(&worker_finished);
        let (startup_sender, startup_receiver) = sync_channel(1);
        let join = std::thread::spawn(move || {
            let runtime = WorkerRuntime::new(
                terminal_mode,
                pixel_surfaces,
                #[cfg(feature = "standalone")]
                ready_publication_clock,
                #[cfg(test)]
                render_delay_hook,
                #[cfg(test)]
                output_failure_hook,
                #[cfg(test)]
                output_delay_hook.as_ref(),
                #[cfg(test)]
                restoration_hook,
                #[cfg(test)]
                startup_error,
                #[cfg(test)]
                trusted_graphics,
            );
            match runtime {
                Ok(mut runtime) => {
                    if let Ok(mut guard) = worker_state.lock() {
                        guard.terminal_observation = Some(runtime.terminal.observation());
                    }
                    if let Err(error) =
                        initialize_physical_input_parser(&worker_state, &runtime.terminal)
                    {
                        let _ = runtime.terminal.close();
                        publish_worker_outcome(
                            &worker_state,
                            &worker_signal,
                            &worker_notifier,
                            WorkerOutcome::Startup { error: error.clone() },
                        );
                        let _ = startup_sender.send(Err(error));
                        mark_worker_finished(&worker_finished_signal);
                        return;
                    }
                    let restoration_owner = runtime.terminal.restoration_owner();
                    let _ = startup_sender.send(Ok(Arc::clone(&restoration_owner)));
                    supervise_worker_loop(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        runtime,
                        &worker_cancel,
                    );
                    mark_worker_finished(&worker_finished_signal);
                    restoration_owner.release_after_worker_quiesced();
                }
                Err(error) => {
                    publish_worker_outcome(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        WorkerOutcome::Startup { error: error.clone() },
                    );
                    let _ = startup_sender.send(Err(error));
                    mark_worker_finished(&worker_finished_signal);
                }
            }
        });
        let restoration_owner = match startup_receiver.recv_timeout(WORKER_STARTUP_TIMEOUT) {
            Ok(Ok(restoration_owner)) => restoration_owner,
            Ok(Err(_)) => NativeTerminalRestorationOwner::noop(),
            Err(_) => {
                cancel.store(true, Ordering::Release);
                signal.notify_all();
                let error =
                    BindingError::internal("native session worker startup handshake failed");
                publish_worker_outcome(&state, &signal, notifier, WorkerOutcome::Startup { error });
                NativeTerminalRestorationOwner::noop()
            }
        };
        Self {
            state,
            signal,
            cancel,
            restoration_owner,
            finished: worker_finished,
            join: Mutex::new(Some(join)),
        }
    }

    pub(crate) fn notify(&self) {
        self.signal.notify_one();
    }

    pub(crate) fn request_restoration(&self) -> BindingResult<()> {
        if !self.restoration_owner.begin_restore()? {
            return Ok(());
        }
        let owner = Arc::clone(&self.restoration_owner);
        let result = std::thread::Builder::new()
            .name(String::from("sytui-native-terminal-restore"))
            .spawn(move || {
                let _ = owner.restore();
            });
        if result.is_err() {
            let error =
                BindingError::internal("native terminal restoration worker could not start");
            self.restoration_owner.cancel_restore(error.clone());
            return Err(error);
        }
        Ok(())
    }

    /// Request worker cancellation and wait for terminal IO to quiesce.
    pub(crate) fn stop_and_join(&self) -> BindingResult<()> {
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let deadline = shutdown_deadline();
        let mut finished = self.finished.0.lock().map_err(|_| {
            BindingError::internal("native session worker completion lock is poisoned")
        })?;
        while !*finished {
            let join_finished = self
                .join
                .lock()
                .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?
                .as_ref()
                .is_none_or(std::thread::JoinHandle::is_finished);
            if join_finished {
                *finished = true;
                break;
            }
            let remaining = remaining_shutdown_time(deadline);
            if remaining.is_zero() {
                return Err(BindingError::internal(
                    "native session worker did not quiesce before the shutdown deadline",
                ));
            }
            let (next_finished, wait_result) =
                self.finished.1.wait_timeout(finished, remaining).map_err(|_| {
                    BindingError::internal("native session worker completion lock is poisoned")
                })?;
            finished = next_finished;
            if wait_result.timed_out() && !*finished {
                return Err(BindingError::internal(
                    "native session worker did not quiesce before the shutdown deadline",
                ));
            }
        }
        drop(finished);
        let join = self
            .join
            .lock()
            .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?
            .take();
        let Some(join) = join else { return Ok(()) };
        if join.thread().id() == std::thread::current().id() {
            return Err(BindingError::internal("native session worker cannot join itself"));
        }
        join.join().map_err(|_| BindingError::internal(WORKER_PANIC_MESSAGE))
    }

    pub(crate) fn try_join_finished(&self) -> BindingResult<bool> {
        let mut join_slot = self
            .join
            .lock()
            .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?;
        let Some(join) = join_slot.as_ref() else { return Ok(true) };
        if !join.is_finished() {
            return Ok(false);
        }
        if join.thread().id() == std::thread::current().id() {
            return Err(BindingError::internal("native session worker cannot join itself"));
        }
        let join = join_slot
            .take()
            .ok_or_else(|| BindingError::internal("native session worker handle changed"))?;
        drop(join_slot);
        join.join().map_err(|_| BindingError::internal(WORKER_PANIC_MESSAGE))?;
        Ok(true)
    }
}

fn supervise_worker_loop(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    let loop_result = catch_unwind(AssertUnwindSafe(|| {
        worker_loop(state, signal, notifier, runtime, cancel);
    }));
    if loop_result.is_err() {
        // Recover worker-owned poisoned locks to publish terminal failure.
        state.clear_poison();
        notifier.dispatch.clear_poison();
        publish_worker_panic(state, signal, notifier, BindingError::internal(WORKER_PANIC_MESSAGE));
    }
}

pub(crate) fn initialize_physical_input_parser(
    state: &Arc<Mutex<SessionState>>,
    terminal: &NativeTerminal,
) -> BindingResult<()> {
    let Some(generation) = terminal.physical_probe_generation() else {
        return Ok(());
    };
    let parser = InputParser::with_generation(generation.session(), generation.route()).map_err(
        |error| {
            BindingError::invalid_state(format!("native physical input generation failed: {error}"))
        },
    )?;
    let mut guard = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
    guard.input_parser = parser;
    Ok(())
}

pub(crate) fn mark_worker_finished(finished: &Arc<(Mutex<bool>, Condvar)>) {
    if let Ok(mut done) = finished.0.lock() {
        *done = true;
        finished.1.notify_all();
    }
}

impl Drop for WorkerHandle {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.disposed = true;
            state.work.clear();
            state.completed_input.clear();
            state.pending_work_bytes = 0;
            state.last_applied_commit = None;
            state.clear_completed();
        }
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let worker_quiesced = self.try_join_finished().unwrap_or(false);
        if worker_quiesced {
            self.restoration_owner.release_after_worker_quiesced();
            let _ = self.request_restoration();
        }
    }
}

#[cfg(test)]
pub(crate) struct RenderDelayHook {
    pub(crate) armed: AtomicBool,
    pub(crate) panic_after_release: AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl RenderDelayHook {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: AtomicBool::new(true),
            panic_after_release: AtomicBool::new(false),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
        })
    }

    pub(crate) fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(test)]
pub(crate) struct OutputFailureHook {
    pub(crate) armed: AtomicBool,
}
