//! Foundation types of the session: host route witness, vector graphics evidence and worker timeouts.

use super::super::{
    Arc, BindingError, BindingResult, Condvar, DEFAULT_OUTPUT_BYTES, Duration, Instant,
    MAX_EVENT_BYTES, MAX_PENDING_COMMITS, Mutex,
};
#[cfg(feature = "napi")]
use super::super::{Status, ThreadsafeFunction};
#[cfg(test)]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// Host-selected route identity bound to one native graphics proof.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeHostRouteWitness {
    /// Host-selected route name.
    pub route: String,
    /// Host-owned generation for the selected route.
    pub route_generation: String,
    /// Host-owned epoch for the selected route binding.
    pub epoch: String,
}

/// Positive Kitty media and compositing proof tied to an exact host witness.
/// Absence means unknown; native code currently has no correlated negative
/// proof to publish through this surface.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeVectorGraphicsEvidence {
    /// Exact route name supplied by the host witness.
    pub route: String,
    /// Exact host route generation supplied by the host witness.
    pub route_generation: String,
    /// Exact host epoch supplied by the host witness.
    pub epoch: String,
    /// Rust probe session generation that produced the positive proof.
    pub native_session_generation: String,
    /// Rust probe route generation that produced the positive proof.
    pub native_route_generation: String,
    /// Native terminal resize generation that produced the positive proof.
    pub resize_generation: String,
}

pub(crate) const WORKER_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const WORKER_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(100);
/// Added to the shutdown bound and the no-progress window for the restoration thread: its
/// control writes may take a while on a terminal whose reader is slow, and restoration must not
/// be declared missed before they have had their whole bound.
pub(crate) const RESTORE_WRITE_ALLOWANCE: Duration = Duration::from_millis(500);

#[cfg(test)]
thread_local! {
    static SHUTDOWN_TIMEOUT_OVERRIDE: std::cell::Cell<Option<Duration>> =
        const { std::cell::Cell::new(None) };
}

/// Runs `body` with the calling thread's worker shutdown bound replaced.
///
/// Tests that dispose a healthy session on a loaded machine use this so a
/// descheduled worker is not mistaken for a hung one; tests that expect the
/// production bound to expire keep the default.
#[cfg(test)]
pub(crate) fn with_shutdown_timeout<T>(timeout: Duration, body: impl FnOnce() -> T) -> T {
    let previous = SHUTDOWN_TIMEOUT_OVERRIDE.with(|slot| slot.replace(Some(timeout)));
    let result = body();
    SHUTDOWN_TIMEOUT_OVERRIDE.with(|slot| slot.set(previous));
    result
}

pub(crate) fn worker_shutdown_timeout() -> Duration {
    #[cfg(test)]
    if let Some(timeout) = SHUTDOWN_TIMEOUT_OVERRIDE.with(std::cell::Cell::get) {
        return timeout;
    }
    WORKER_SHUTDOWN_TIMEOUT
}
pub(crate) const COMPLETION_WAIT_TIMEOUT: Duration = Duration::from_secs(5);

#[expect(
    clippy::disallowed_methods,
    reason = "The synchronous wait needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn completion_deadline(timeout: Duration) -> Instant {
    Instant::now() + timeout
}

#[expect(
    clippy::disallowed_methods,
    reason = "The synchronous wait needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn remaining_completion_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

#[expect(
    clippy::disallowed_methods,
    reason = "The worker shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn shutdown_deadline() -> Instant {
    // The worker restores the terminal modes before it ends, and that waits for a slow terminal.
    Instant::now()
        + worker_shutdown_timeout()
        + Duration::from_millis(crate::config::write_retry_deadline_ms())
}

#[expect(
    clippy::disallowed_methods,
    reason = "The worker shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn remaining_shutdown_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

pub(crate) const DEFAULT_EVENT_LIMIT: usize = MAX_PENDING_COMMITS as usize;
/// Bounds per-record overhead independently of encoded output bytes.
pub(crate) const MAX_PENDING_OUTPUT_RECORDS: usize = MAX_PENDING_COMMITS as usize;
/// Most completion-phase receipts the opt-in diagnostic keeps per session.
pub(crate) const MAX_COMPLETION_RECEIPTS: usize = 256;
/// Maximum resident payload retained by admitted, not-yet-settled work.
///
/// Completed commit payloads use the terminal output budget separately. Keep
/// pending work on the same bounded native-memory scale without changing the
/// protocol's count limits.
pub(crate) const DEFAULT_PENDING_WORK_BYTES: usize = DEFAULT_OUTPUT_BYTES;
/// Hard ceiling on everything one session keeps resident for pending commits:
/// queued payloads plus presented, discarded and in-flight engine clones.
///
/// A lone logical commit may exceed the queue bound, but still has to fit here
/// beside its engine clone: about 5,000 list rows (~20,000 nodes at ~1 KiB of
/// queued payload) need ~22 MiB queued plus clones, hence 16x the queue bound.
pub(crate) const DEFAULT_RESIDENT_WORK_BYTES: usize = 16 * DEFAULT_PENDING_WORK_BYTES;
/// Resident bound for one completed frame event (applied frame plus interaction geometry).
///
/// Geometry grows with the retained node count, so a 5,000-row list completes with ~14 MiB
/// although its terminal output stays within `DEFAULT_OUTPUT_BYTES`.
pub(crate) const DEFAULT_COMPLETED_EVENT_BYTES: usize = 16 * DEFAULT_OUTPUT_BYTES;
/// Maximum owned text retained by one native authority snapshot.
pub(crate) const MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES: usize = DEFAULT_OUTPUT_BYTES;
pub(crate) const MAX_TARGET_BINDINGS: usize = 65_536;
pub(crate) const MAX_NATIVE_TEST_HIT_MASK_BYTES: usize = MAX_EVENT_BYTES as usize;
#[expect(
    clippy::cast_possible_truncation,
    reason = "const context cannot call the saturating conversion; MAX_LAYOUT_NODES is far below u32::MAX"
)]
pub(crate) const NATIVE_ENGINE_MAX_RECORDS: u32 = sytui_engine::MAX_LAYOUT_NODES as u32;
pub(crate) const MAX_CAPABILITY_EVIDENCE: usize = 256;
pub(crate) const MAX_CAPABILITY_FIELD_BYTES: usize = 128;
pub(crate) const MAX_PROFILE_NAME_BYTES: usize = 128;

#[cfg_attr(
    any(target_os = "macos", target_os = "linux"),
    expect(clippy::unnecessary_wraps, reason = "other platforms refuse the lease")
)]
pub(crate) fn ensure_native_mouse_mode_platform_supported() -> BindingResult<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Err(BindingError::unsupported(
            "native mouse mode leases require a supported physical macOS or Linux terminal",
        ))
    }
}

#[cfg(test)]
pub(crate) static PHYSICAL_TERMINAL_TEST_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum DisposalPhase {
    Open,
    Closing { attempt: u64, owner: std::thread::ThreadId },
    Closed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum WorkerOperationKind {
    Commit,
    Input,
    Resize,
    #[cfg(test)]
    HostRouteBinding,
    MouseModeLease,
    #[cfg(test)]
    SequenceWrite,
    #[cfg(test)]
    Suspend,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum WorkerPanicPoint {
    BeforePublication,
    AfterPublication,
    DuringWake,
}

#[cfg(test)]
pub(crate) struct WorkerPanicHook {
    pub(crate) operation: WorkerOperationKind,
    pub(crate) point: WorkerPanicPoint,
    armed: AtomicBool,
    pause_armed: AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl WorkerPanicHook {
    pub(crate) fn new(operation: WorkerOperationKind, point: WorkerPanicPoint) -> Arc<Self> {
        Arc::new(Self {
            operation,
            point,
            armed: AtomicBool::new(true),
            pause_armed: AtomicBool::new(true),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
        })
    }

    pub(crate) fn pause_before_execution(&self, operation: WorkerOperationKind) {
        if operation == self.operation && self.pause_armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }

    pub(crate) fn panic_at(&self, operation: WorkerOperationKind, point: WorkerPanicPoint) {
        if operation == self.operation
            && point == self.point
            && self.armed.swap(false, Ordering::AcqRel)
        {
            std::panic::panic_any("injected native worker publication panic");
        }
    }
}

#[derive(Debug)]
pub(crate) struct DisposalState {
    pub(crate) phase: DisposalPhase,
    pub(crate) next_attempt: u64,
    pub(crate) last_outcome: Option<(u64, BindingResult<()>)>,
    pub(crate) waiters: usize,
}

#[derive(Debug)]
pub(crate) struct DisposalGate {
    pub(crate) state: Mutex<DisposalState>,
    pub(crate) changed: Condvar,
}

impl Default for DisposalGate {
    fn default() -> Self {
        Self {
            state: Mutex::new(DisposalState {
                phase: DisposalPhase::Open,
                next_attempt: 0,
                last_outcome: None,
                waiters: 0,
            }),
            changed: Condvar::new(),
        }
    }
}

impl DisposalGate {
    /// Hold the admission gate while a synchronous operation mutates session-owned state.
    ///
    /// The guard serializes the operation with the transition from `Open` to `Closing`.
    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(crate) fn lock_open(&self) -> BindingResult<std::sync::MutexGuard<'_, DisposalState>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session disposal lock is poisoned"))?;
        if !matches!(state.phase, DisposalPhase::Open) {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(crate) fn run<F>(&self, cleanup: F) -> BindingResult<()>
    where
        F: FnOnce() -> BindingResult<()>,
    {
        let owner = std::thread::current().id();
        let mut waiting_for = None;
        let attempt = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session disposal lock is poisoned"))?;
            loop {
                match state.phase {
                    DisposalPhase::Closed => return Ok(()),
                    DisposalPhase::Open => {
                        if state.waiters != 0
                            && let Some((completed, outcome)) = state.last_outcome.as_ref()
                            && *completed == state.next_attempt
                        {
                            return outcome.clone();
                        }
                        let attempt = state.next_attempt.checked_add(1).ok_or_else(|| {
                            BindingError::internal("native session disposal attempt was exhausted")
                        })?;
                        state.next_attempt = attempt;
                        state.phase = DisposalPhase::Closing { attempt, owner };
                        break attempt;
                    }
                    DisposalPhase::Closing { attempt, owner: active_owner } => {
                        if active_owner == owner {
                            return Ok(());
                        }
                        if waiting_for.is_none() {
                            state.waiters = state.waiters.saturating_add(1);
                            waiting_for = Some(attempt);
                        }
                        state = self.changed.wait(state).map_err(|_| {
                            BindingError::internal("native session disposal lock is poisoned")
                        })?;
                        if let Some((completed, outcome)) = state.last_outcome.as_ref()
                            && *completed == attempt
                        {
                            let outcome = outcome.clone();
                            state.waiters = state.waiters.saturating_sub(1);
                            return outcome;
                        }
                    }
                }
            }
        };

        let outcome = cleanup();
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session disposal lock is poisoned"))?;
        state.last_outcome = Some((attempt, outcome.clone()));
        state.phase = if outcome.is_ok() { DisposalPhase::Closed } else { DisposalPhase::Open };
        self.changed.notify_all();
        outcome
    }
}

#[cfg(test)]
mod disposal_gate_tests {
    use std::sync::Arc;

    use super::DisposalGate;

    #[test]
    fn reentrant_disposal_is_a_noop_for_the_active_owner() {
        let gate = Arc::new(DisposalGate::default());
        let nested = Arc::clone(&gate);
        let result = gate.run(|| {
            assert_eq!(nested.run(|| Ok(())), Ok(()));
            Ok(())
        });

        assert_eq!(result, Ok(()));
    }
}

pub(crate) fn output_recovery_error() -> BindingError {
    BindingError::invalid_state(
        "native terminal output is desynchronized; submit a full-frame recovery commit",
    )
}

pub(crate) enum WakeHandlerInner {
    #[cfg(feature = "napi")]
    Native(ThreadsafeFunction<(), (), (), Status>),
    #[cfg(not(feature = "napi"))]
    #[expect(dead_code, reason = "The standalone boundary never installs a host wake handler.")]
    Standalone,
    #[cfg(test)]
    Test(Arc<AtomicU64>),
}

pub(crate) type WakeHandler = Arc<WakeHandlerInner>;

#[cfg(test)]
pub(crate) struct WakeDispatchHook {
    pub(crate) armed: AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
    #[cfg(test)]
    pub(crate) worker_panic: Option<Arc<WorkerPanicHook>>,
}

#[cfg(test)]
impl WakeDispatchHook {
    pub(crate) fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }

    #[cfg(test)]
    pub(crate) fn pause_worker_before_execution(&self, operation: WorkerOperationKind) {
        if let Some(hook) = self.worker_panic.as_ref() {
            hook.pause_before_execution(operation);
        }
    }

    #[cfg(test)]
    pub(crate) fn panic_worker_at(&self, operation: WorkerOperationKind, point: WorkerPanicPoint) {
        if let Some(hook) = self.worker_panic.as_ref() {
            hook.panic_at(operation, point);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SemanticEvent {
    pub(crate) transaction: u64,
    pub(crate) node_count: usize,
}
