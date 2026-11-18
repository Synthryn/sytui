//! Terminal restoration: backends, deadlines and the mouse-mode restore status.

use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};

use sytui_terminal::{PhysicalTerminalPlatform, PlatformError, TerminalPlatform};

#[cfg(test)]
use super::io::RestorationHook;
use super::io::{InjectedTerminalPlatform, PhysicalSessionPlatform};
use crate::{BindingError, BindingResult};

enum NativeTerminalRestorationBackend {
    Physical(PhysicalTerminalPlatform),
    Injected(InjectedTerminalPlatform),
    Noop,
}

/// Native knowledge about whether the DEC mouse lease has been released.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NativeMouseModeRestoreStatus {
    /// The native terminal session completed and flushed its disable controls.
    ConfirmedRestored,
    /// A release or bounded recovery write failed, so terminal state is unknown.
    Unknown,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "the flags vary independently; an enum would add states that cannot occur"
)]
struct NativeTerminalRestorationState {
    backend: NativeTerminalRestorationBackend,
    session_platform: Option<PhysicalSessionPlatform>,
    restored: bool,
    in_progress: bool,
    result: Option<BindingResult<()>>,
    lease_released: bool,
    mouse_mode_restore_status: NativeMouseModeRestoreStatus,
    mouse_restore_required: bool,
    mouse_recovery_attempted: bool,
    mouse_disable_confirmed: bool,
}

#[expect(
    clippy::disallowed_methods,
    reason = "The terminal shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
fn restoration_deadline(timeout: Duration) -> Instant {
    Instant::now() + timeout
}

#[expect(
    clippy::disallowed_methods,
    reason = "The terminal shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
fn remaining_restoration_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

/// Terminal mode owner kept separate from the byte-writing worker and released
/// only after that worker is quiescent.
pub(crate) struct NativeTerminalRestorationOwner {
    state: Mutex<NativeTerminalRestorationState>,
    completion: Condvar,
    worker_quiesced: AtomicBool,
    #[cfg(test)]
    hook: Mutex<Option<Arc<RestorationHook>>>,
}

impl NativeTerminalRestorationOwner {
    pub(super) fn physical(
        platform: PhysicalTerminalPlatform,
        session_platform: PhysicalSessionPlatform,
    ) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(NativeTerminalRestorationState {
                backend: NativeTerminalRestorationBackend::Physical(platform),
                session_platform: Some(session_platform),
                restored: false,
                in_progress: false,
                result: None,
                lease_released: false,
                mouse_mode_restore_status: NativeMouseModeRestoreStatus::Unknown,
                mouse_restore_required: false,
                mouse_recovery_attempted: false,
                mouse_disable_confirmed: false,
            }),
            completion: Condvar::new(),
            worker_quiesced: AtomicBool::new(false),
            #[cfg(test)]
            hook: Mutex::new(None),
        })
    }

    pub(super) fn injected(platform: InjectedTerminalPlatform) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(NativeTerminalRestorationState {
                backend: NativeTerminalRestorationBackend::Injected(platform),
                session_platform: None,
                restored: false,
                in_progress: false,
                result: None,
                lease_released: true,
                mouse_mode_restore_status: NativeMouseModeRestoreStatus::Unknown,
                mouse_restore_required: false,
                mouse_recovery_attempted: false,
                mouse_disable_confirmed: false,
            }),
            completion: Condvar::new(),
            worker_quiesced: AtomicBool::new(false),
            #[cfg(test)]
            hook: Mutex::new(None),
        })
    }

    pub(crate) fn noop() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(NativeTerminalRestorationState {
                backend: NativeTerminalRestorationBackend::Noop,
                session_platform: None,
                restored: true,
                in_progress: false,
                result: Some(Ok(())),
                lease_released: true,
                mouse_mode_restore_status: NativeMouseModeRestoreStatus::Unknown,
                mouse_restore_required: false,
                mouse_recovery_attempted: false,
                mouse_disable_confirmed: false,
            }),
            completion: Condvar::new(),
            worker_quiesced: AtomicBool::new(true),
            #[cfg(test)]
            hook: Mutex::new(None),
        })
    }

    #[cfg(test)]
    pub(crate) fn set_hook(&self, hook: Arc<RestorationHook>) {
        {
            let mut slot = crate::lock::lock(&self.hook);
            *slot = Some(hook);
        }
    }

    pub(crate) fn record_mouse_mode_restore_status(&self, status: NativeMouseModeRestoreStatus) {
        {
            let mut state = crate::lock::lock(&self.state);
            state.mouse_mode_restore_status = status;
            if status == NativeMouseModeRestoreStatus::ConfirmedRestored {
                state.mouse_restore_required = false;
                state.mouse_recovery_attempted = false;
                state.mouse_disable_confirmed = true;
            }
        }
    }

    pub(crate) fn begin_mouse_mode_acquire(&self) {
        {
            let mut state = crate::lock::lock(&self.state);
            state.mouse_mode_restore_status = NativeMouseModeRestoreStatus::Unknown;
            state.mouse_restore_required = true;
            state.mouse_recovery_attempted = false;
            state.mouse_disable_confirmed = false;
        }
    }

    pub(crate) fn begin_mouse_mode_release(&self) {
        {
            let mut state = crate::lock::lock(&self.state);
            state.mouse_mode_restore_status = NativeMouseModeRestoreStatus::Unknown;
            state.mouse_restore_required = true;
            state.mouse_disable_confirmed = false;
        }
    }

    pub(crate) fn record_mouse_disable_success(&self) {
        {
            let mut state = crate::lock::lock(&self.state);
            state.mouse_disable_confirmed = true;
        }
    }

    pub(crate) fn record_mouse_recovery_attempt(&self) {
        {
            let mut state = crate::lock::lock(&self.state);
            state.mouse_recovery_attempted = true;
        }
    }

    pub(crate) fn mouse_mode_restore_status(&self) -> NativeMouseModeRestoreStatus {
        crate::lock::lock(&self.state).mouse_mode_restore_status
    }

    pub(crate) fn mouse_restore_failed(&self) -> bool {
        let state = crate::lock::lock(&self.state);
        state.mouse_restore_required
            && state.mouse_recovery_attempted
            && !state.mouse_disable_confirmed
            && state.mouse_mode_restore_status == NativeMouseModeRestoreStatus::Unknown
    }

    pub(crate) fn mouse_restore_unresolved(&self) -> bool {
        let state = crate::lock::lock(&self.state);
        state.mouse_restore_required
            && state.mouse_mode_restore_status == NativeMouseModeRestoreStatus::Unknown
    }

    pub(crate) fn confirm_mouse_restore_after_platform_restore(&self) {
        {
            let mut state = crate::lock::lock(&self.state);
            if state.mouse_restore_required && state.mouse_disable_confirmed {
                state.mouse_mode_restore_status = NativeMouseModeRestoreStatus::ConfirmedRestored;
                state.mouse_restore_required = false;
                state.mouse_recovery_attempted = false;
            }
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(crate) fn begin_restore(&self) -> BindingResult<bool> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal restoration lock is poisoned"))?;
        if state.restored {
            self.release_lease_if_ready(&mut state);
            return Ok(false);
        }
        if state.in_progress {
            return Ok(false);
        }
        state.in_progress = true;
        state.result = None;
        #[cfg(test)]
        {
            let hook = crate::lock::lock(&self.hook);
            if let Some(hook) = hook.as_ref() {
                hook.requested.store(true, Ordering::Release);
            }
        }
        Ok(true)
    }

    pub(crate) fn cancel_restore(&self, error: BindingError) {
        {
            let mut state = crate::lock::lock(&self.state);
            state.in_progress = false;
            state.result = Some(Err(error));
            self.completion.notify_all();
        }
    }

    pub(crate) fn release_after_worker_quiesced(&self) {
        self.worker_quiesced.store(true, Ordering::Release);
        // A held lock means restoration is running; it calls `release_lease_if_ready`
        // itself after setting `restored`, and reads the flag stored above. A poisoned
        // lock is recovered like every other access.
        match self.state.try_lock() {
            Ok(mut state) => {
                self.release_lease_if_ready(&mut state);
                self.completion.notify_all();
            }
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                self.release_lease_if_ready(&mut poisoned.into_inner());
                self.completion.notify_all();
            }
            Err(std::sync::TryLockError::WouldBlock) => {}
        }
    }

    fn release_lease_if_ready(&self, state: &mut NativeTerminalRestorationState) {
        if self.worker_quiesced.load(Ordering::Acquire) && state.restored && !state.lease_released {
            if let Some(session_platform) = state.session_platform.take() {
                session_platform.release();
            }
            state.lease_released = true;
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(crate) fn wait_for_restore(&self, timeout: Duration) -> BindingResult<()> {
        let deadline = restoration_deadline(timeout);
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal restoration lock is poisoned"))?;
        loop {
            self.release_lease_if_ready(&mut state);
            if state.restored && state.lease_released {
                return state.result.clone().unwrap_or(Ok(()));
            }
            if let Some(Err(error)) = state.result.as_ref() {
                return Err(error.clone());
            }
            if !state.in_progress {
                if state.restored
                    && !self.worker_quiesced.load(Ordering::Acquire)
                    && !state.lease_released
                {
                    let remaining = remaining_restoration_time(deadline);
                    if remaining.is_zero() {
                        return Err(BindingError::internal(
                            "native terminal lease was not released before the shutdown deadline",
                        ));
                    }
                    let (next_state, wait_result) =
                        self.completion.wait_timeout(state, remaining).map_err(|_| {
                            BindingError::internal("native terminal restoration lock is poisoned")
                        })?;
                    state = next_state;
                    if wait_result.timed_out() {
                        return Err(BindingError::internal(
                            "native terminal lease was not released before the shutdown deadline",
                        ));
                    }
                    continue;
                }
                return Err(BindingError::internal("native terminal restoration was not started"));
            }
            let remaining = remaining_restoration_time(deadline);
            if remaining.is_zero() {
                return Err(BindingError::internal(
                    "native terminal restoration did not complete before the shutdown deadline",
                ));
            }
            let (next_state, wait_result) =
                self.completion.wait_timeout(state, remaining).map_err(|_| {
                    BindingError::internal("native terminal restoration lock is poisoned")
                })?;
            state = next_state;
            if wait_result.timed_out() {
                return Err(BindingError::internal(
                    "native terminal restoration did not complete before the shutdown deadline",
                ));
            }
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(crate) fn restore(&self) -> BindingResult<()> {
        #[cfg(test)]
        {
            let hook = crate::lock::lock(&self.hook);
            if let Some(hook) = hook.as_ref() {
                hook.wait_if_armed();
            }
        }

        let mut backend = {
            let mut state = self.state.lock().map_err(|_| {
                BindingError::internal("native terminal restoration lock is poisoned")
            })?;
            if state.restored {
                self.release_lease_if_ready(&mut state);
                state.in_progress = false;
                state.result = Some(Ok(()));
                self.completion.notify_all();
                return Ok(());
            }
            std::mem::replace(&mut state.backend, NativeTerminalRestorationBackend::Noop)
        };
        // Do not hold the owner mutex across platform calls. A terminal write
        // can block, and disposal must still be able to observe a bounded
        // restoration timeout while that happens.
        let result = match &mut backend {
            NativeTerminalRestorationBackend::Physical(platform) => restore_platform(platform),
            NativeTerminalRestorationBackend::Injected(platform) => restore_platform(platform),
            NativeTerminalRestorationBackend::Noop => Ok(()),
        };
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal restoration lock is poisoned"))?;
        if result.is_ok() {
            state.restored = true;
            self.release_lease_if_ready(&mut state);
        } else {
            state.backend = backend;
        }
        state.in_progress = false;
        state.result = Some(result.clone());
        self.completion.notify_all();
        drop(state);
        if result.is_ok() {
            #[cfg(test)]
            {
                let hook = crate::lock::lock(&self.hook);
                if let Some(hook) = hook.as_ref() {
                    hook.completed.store(true, std::sync::atomic::Ordering::Release);
                }
            }
        }
        result
    }
}

fn restore_platform(platform: &mut dyn TerminalPlatform) -> BindingResult<()> {
    let alternate = platform.leave_alternate_screen();
    let raw_mode = platform.disable_raw_mode();
    let alternate_ok = alternate.is_ok() || alternate == Err(PlatformError::Unsupported);
    let raw_mode_ok = raw_mode.is_ok() || raw_mode == Err(PlatformError::Unsupported);
    if alternate_ok && raw_mode_ok {
        Ok(())
    } else {
        Err(BindingError::internal(
            "native terminal restoration owner could not restore terminal modes",
        ))
    }
}
