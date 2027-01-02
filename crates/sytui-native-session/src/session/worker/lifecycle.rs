//! Worker thread lifecycle: spawn, startup failure, panic handling and shutdown.

use crate::session::types::lock_state;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use super::super::NativeTerminalRestorationOwner;
#[cfg(test)]
use super::super::OutputDelayHook;
use super::super::types::{
    SessionState, WORKER_STARTUP_TIMEOUT, remaining_shutdown_time, shutdown_deadline,
};
use super::super::{JoinHandle, sync_channel};
use super::clocks::NativeReadyPublicationClock;
use super::dispatch::WakeNotifier;
use super::outcome::{WorkerOutcome, publish_worker_outcome, publish_worker_panic};
use super::runtime::WorkerRuntime;
use super::scheduling::worker_loop;
use super::stopped::output_watch;
use crate::messages::INCOMPLETE_DISPOSAL;
use crate::terminal::{NativeTerminal, NativeTerminalMode};
use crate::{BindingError, BindingResult};
use sytui_terminal::InputParser;

const WORKER_PANIC_MESSAGE: &str = "native session worker panicked";
const WORKER_SPAWN_FAILURE_MESSAGE: &str = "native session worker could not start";
pub(crate) const WORKER_STARTUP_TIMEOUT_MESSAGE: &str =
    "the native session did not start within 5 seconds; try again when the machine is less busy";

pub(crate) struct WorkerHandle {
    pub(crate) state: Arc<Mutex<SessionState>>,
    pub(crate) signal: Arc<Condvar>,
    pub(crate) cancel: Arc<AtomicBool>,
    dispatch: Arc<Mutex<()>>,
    pub(crate) restoration_owner: Arc<NativeTerminalRestorationOwner>,
    pub(crate) finished: Arc<(Mutex<bool>, Condvar)>,
    pub(crate) join: Mutex<Option<JoinHandle<()>>>,
}

fn fail_startup(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    startup_sender: &std::sync::mpsc::SyncSender<
        BindingResult<Arc<NativeTerminalRestorationOwner>>,
    >,
    finished: &Arc<(Mutex<bool>, Condvar)>,
    error: BindingError,
) {
    publish_worker_outcome(
        state,
        signal,
        notifier,
        WorkerOutcome::Startup { error: error.clone() },
    );
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the receiver may already be gone; its side owns the outcome"
    )]
    let _ = startup_sender.send(Err(error));
    mark_worker_finished(finished);
}

fn publish_spawn_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    finished: &Arc<(Mutex<bool>, Condvar)>,
) {
    let error = BindingError::internal(WORKER_SPAWN_FAILURE_MESSAGE);
    publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
    mark_worker_finished(finished);
}

fn run_started_worker(
    mut runtime: WorkerRuntime,
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    cancel: &Arc<AtomicBool>,
    startup_sender: &std::sync::mpsc::SyncSender<
        BindingResult<Arc<NativeTerminalRestorationOwner>>,
    >,
    finished: &Arc<(Mutex<bool>, Condvar)>,
) {
    {
        let mut guard = crate::lock::lock(state);
        guard.terminal_observation = Some(runtime.terminal.observation());
        guard.startup_probes_in_flight = runtime.terminal.startup_probe_in_flight();
        guard.pointer_rows_above = runtime.terminal.top_row();
    }
    if let Err(error) = initialize_physical_input_parser(state, &runtime.terminal) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = runtime.terminal.close();
        fail_startup(state, signal, notifier, startup_sender, finished, error);
        return;
    }
    let restoration_owner = runtime.terminal.restoration_owner();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the receiver may already be gone; its side owns the outcome"
    )]
    let _ = startup_sender.send(Ok(Arc::clone(&restoration_owner)));
    runtime.terminal.finish_opening(output_watch(state, signal, notifier));
    supervise_worker_loop(state, signal, notifier, runtime, cancel);
    mark_worker_finished(finished);
    restoration_owner.release_after_worker_quiesced();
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
        ready_publication_clock: Arc<Mutex<Option<NativeReadyPublicationClock>>>,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
        #[cfg(test)] fail_spawn: bool,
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
        let worker = move || {
            let runtime = WorkerRuntime::new(
                terminal_mode,
                ready_publication_clock,
                &worker_cancel,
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
                Ok(runtime) => run_started_worker(
                    runtime,
                    &worker_state,
                    &worker_signal,
                    &worker_notifier,
                    &worker_cancel,
                    &startup_sender,
                    &worker_finished_signal,
                ),
                Err(error) => {
                    fail_startup(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        &startup_sender,
                        &worker_finished_signal,
                        error,
                    );
                }
            }
        };
        let spawn_result = spawn_worker(
            worker,
            #[cfg(test)]
            fail_spawn,
        );
        let (join, restoration_owner) = if let Ok(join) = spawn_result {
            (
                Some(join),
                receive_worker_startup(
                    &startup_receiver,
                    &state,
                    &signal,
                    notifier,
                    &cancel,
                    WORKER_STARTUP_TIMEOUT,
                ),
            )
        } else {
            publish_spawn_failure(&state, &signal, notifier, &worker_finished);
            (None, NativeTerminalRestorationOwner::noop())
        };
        Self {
            state,
            signal,
            cancel,
            dispatch: Arc::clone(&notifier.dispatch),
            restoration_owner,
            finished: worker_finished,
            join: Mutex::new(join),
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
                #[expect(clippy::let_underscore_must_use, reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure")]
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

    /// Ends the worker and waits for it, for `wait` or else the whole shutdown time.
    pub(crate) fn stop_and_join(&self, wait: Option<Duration>) -> BindingResult<()> {
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let deadline = shutdown_deadline(wait);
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
                return Err(BindingError::internal(INCOMPLETE_DISPOSAL));
            }
            let (next_finished, wait_result) =
                self.finished.1.wait_timeout(finished, remaining).map_err(|_| {
                    BindingError::internal("native session worker completion lock is poisoned")
                })?;
            finished = next_finished;
            if wait_result.timed_out() && !*finished {
                return Err(BindingError::internal(INCOMPLETE_DISPOSAL));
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

/// The stack of the thread that lays out and draws. Both go down the tree by recursion: a level takes
/// about 6 KiB in a release build and up to 24 KiB in a debug build, so the deepest tree the protocol
/// admits needs 1.6 MiB and 6.3 MiB. Only what is used takes memory.
const SESSION_STACK_BYTES: usize = 16 * 1024 * 1024;

fn spawn_worker(
    worker: impl FnOnce() + Send + 'static,
    #[cfg(test)] fail_spawn: bool,
) -> std::io::Result<JoinHandle<()>> {
    #[cfg(test)]
    if fail_spawn {
        return Err(std::io::Error::other("injected native worker thread spawn failure"));
    }
    std::thread::Builder::new()
        .name(String::from("sytui-session"))
        .stack_size(SESSION_STACK_BYTES)
        .spawn(worker)
}

fn receive_worker_startup(
    startup_receiver: &std::sync::mpsc::Receiver<
        BindingResult<Arc<NativeTerminalRestorationOwner>>,
    >,
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    cancel: &Arc<AtomicBool>,
    timeout: Duration,
) -> Arc<NativeTerminalRestorationOwner> {
    match startup_receiver.recv_timeout(timeout) {
        Ok(Ok(restoration_owner)) => restoration_owner,
        Ok(Err(_)) => NativeTerminalRestorationOwner::noop(),
        Err(failure) => {
            cancel.store(true, Ordering::Release);
            signal.notify_all();
            let error = BindingError::internal(match failure {
                RecvTimeoutError::Timeout => WORKER_STARTUP_TIMEOUT_MESSAGE,
                RecvTimeoutError::Disconnected => "native session worker startup handshake failed",
            });
            publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
            NativeTerminalRestorationOwner::noop()
        }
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
    // worker_loop consumes the runtime, including presented/discarded engines.
    // Only still-queued payloads can remain after normal return or unwind.
    let mut guard = state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.rich_presented_bytes = 0;
    guard.rich_discarded_bytes = 0;
    guard.rich_execution_bytes = 0;
    match super::super::types::queued_rich_bytes(&guard.work) {
        Ok(bytes) => guard.rich_queued_bytes = bytes,
        Err(error) => {
            guard.worker_failure.get_or_insert(error);
        }
    }
}

pub(crate) fn initialize_physical_input_parser(
    state: &Arc<Mutex<SessionState>>,
    terminal: &NativeTerminal,
) -> BindingResult<()> {
    let Some(generation) = terminal.physical_probe_generation() else {
        return Ok(());
    };
    let mut parser = InputParser::with_generation(generation.session(), generation.route())
        .map_err(|error| {
            BindingError::invalid_state(format!("native physical input generation failed: {error}"))
        })?;
    let mut guard = lock_state(state)?;
    parser
        .set_standalone_escape_timeout_ms(guard.input_parser.limits().standalone_escape_timeout_ms)
        .map_err(|cause| {
            BindingError::internal("native input timeout configuration is invalid")
                .with_source(&cause)
        })?;
    parser.disown_waiting_replies(terminal.input_before_questions());
    guard.input_parser = parser;
    Ok(())
}

pub(crate) fn mark_worker_finished(finished: &Arc<(Mutex<bool>, Condvar)>) {
    let mut done = crate::lock::lock(&finished.0);
    *done = true;
    finished.1.notify_all();
}

impl Drop for WorkerHandle {
    fn drop(&mut self) {
        let dispatch_guard =
            self.dispatch.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        {
            let mut state = crate::lock::lock(&self.state);
            state.disposed = true;
            if let Err(error) = state.clear_queued_work() {
                state.worker_failure.get_or_insert(error);
            }
            state.completed_input.clear();
            state.pending_work_bytes = 0;
            state.last_applied_commit = None;
            state.retained_observable_text_bytes = 0;
            state.clear_completed();
        }
        drop(dispatch_guard);
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let worker_quiesced = self.try_join_finished().unwrap_or(false);
        if worker_quiesced {
            self.restoration_owner.release_after_worker_quiesced();
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.request_restoration();
        }
    }
}

#[cfg(test)]
pub(crate) struct RenderDelayHook {
    pub(crate) armed: AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl RenderDelayHook {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: AtomicBool::new(true),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_startup_timeout_is_published_with_its_own_message() {
        let state = Arc::new(Mutex::new(SessionState::with_event_limit(2)));
        let notifier = WakeNotifier {
            handler: Arc::new(Mutex::new(None)),
            dispatch: Arc::new(Mutex::new(())),
            hook: None,
        };
        let (_sender, receiver) = std::sync::mpsc::sync_channel(1);

        receive_worker_startup(
            &receiver,
            &state,
            &Arc::new(Condvar::new()),
            &notifier,
            &Arc::new(AtomicBool::new(false)),
            Duration::ZERO,
        );

        assert_eq!(
            state.lock().expect("session state lock").ensure_worker_available(),
            Err(BindingError::internal(WORKER_STARTUP_TIMEOUT_MESSAGE)),
        );
    }

    #[test]
    fn a_worker_that_never_started_reports_why_instead_of_no_observation() {
        let error = BindingError::internal(WORKER_STARTUP_TIMEOUT_MESSAGE);
        let session =
            crate::session::NativeSession::with_event_limit_and_startup_error(2, error.clone());

        assert_eq!(session.terminal_observation_handle().err(), Some(error));
    }

    #[test]
    fn worker_spawn_failure_is_published_as_a_binding_error() {
        let state = Arc::new(Mutex::new(SessionState::with_event_limit(2)));
        let notifier = WakeNotifier {
            handler: Arc::new(Mutex::new(None)),
            dispatch: Arc::new(Mutex::new(())),
            hook: None,
        };
        let handle = WorkerHandle::start(
            Arc::clone(&state),
            &notifier,
            NativeTerminalMode::Headless,
            Arc::new(Mutex::new(None)),
            None,
            None,
            None,
            None,
            None,
            false,
            true,
        );

        assert_eq!(
            state.lock().expect("session state lock").ensure_worker_available(),
            Err(BindingError::internal(WORKER_SPAWN_FAILURE_MESSAGE)),
        );
        assert!(handle.try_join_finished().expect("failed spawn has no worker"));
    }
}
