//! Wake handling and worker orchestration for the coordinator.

use crate::session::types::lock_state;
use std::time::Duration;

#[cfg(feature = "standalone")]
use super::super::CompletedCommit;
use super::super::types::{
    COMPLETION_WAIT_TIMEOUT, RESTORE_WRITE_ALLOWANCE, completion_deadline,
    remaining_completion_time,
};
use super::super::{
    Arc, BindingError, BindingResult, NativeReadyPublicationClock, NativeSession,
    NativeWorkerCompletionReceipt, Ordering, WakeHandler, WakeHandlerInner, WakeNotifier,
    worker_shutdown_timeout,
};

impl NativeSession {
    pub(in crate::session) fn dispatch_wake_locked(&self) -> BindingResult<()> {
        WakeNotifier {
            handler: Arc::clone(&self.wake_handler),
            dispatch: Arc::clone(&self.wake_dispatch),
            #[cfg(test)]
            hook: self.wake_dispatch_hook.clone(),
        }
        .dispatch_held()
    }

    /// Arm the standalone helper's worker-publication clock and return the
    /// shared same-domain clock used for admission and observation intervals.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "standalone")]
    pub fn enable_ready_publication_probe_handle(
        &self,
    ) -> BindingResult<NativeReadyPublicationClock> {
        let mut state = lock_state(&self.state)?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.worker_completion_probe_enabled = true;
        drop(state);
        let mut clock = self.ready_publication_clock.lock().map_err(|_| {
            BindingError::internal("native readiness publication clock lock is poisoned")
        })?;
        if clock.is_none() {
            *clock = Some(NativeReadyPublicationClock::new());
        }
        clock
            .as_ref()
            .cloned()
            .ok_or_else(|| BindingError::internal("native readiness publication clock is missing"))
    }

    /// Return a completed commit's worker publication timestamp without
    /// draining the event. This is a standalone-helper-only observation seam.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "standalone")]
    pub fn ready_publication_timestamp_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<u64>> {
        let state = lock_state(&self.state)?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if let Ok(transaction) = transaction.parse::<u64>()
            && let Some(timestamp) = state
                .worker_completion_receipts
                .get(&transaction)
                .filter(|state| state.ready_signaled)
                .and_then(|state| state.ready_publication_micros)
        {
            return Ok(Some(timestamp));
        }
        Ok(state.completed.iter().find_map(|completion| match completion {
            CompletedCommit::Event { event, .. } if event.transaction == transaction => {
                event.ready_publication_micros
            }
            CompletedCommit::Event { .. } | CompletedCommit::Error(_) => None,
        }))
    }

    /// Arm opt-in completion-phase receipts for commits admitted after this
    /// call. Arming never delays or reorders commit events; commits that
    /// completed earlier have no receipt.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed, its worker is
    /// unavailable, or a diagnostic lock is poisoned.
    pub fn enable_completion_receipts_handle(&self) -> BindingResult<()> {
        let state = lock_state(&self.state)?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        drop(state);
        let mut clock = self.ready_publication_clock.lock().map_err(|_| {
            BindingError::internal("native completion receipt clock lock is poisoned")
        })?;
        if clock.is_none() {
            *clock = Some(NativeReadyPublicationClock::new());
        }
        Ok(())
    }

    /// Return the retained phase receipt for one completed commit transaction.
    ///
    /// The receipt stays readable after its event is drained. `None` means no
    /// receipt is retained for the transaction: it completed before receipts
    /// were armed, failed, or was evicted by the per-session bound. A receipt
    /// whose worker publication is still finishing is awaited for at most the
    /// session completion timeout.
    ///
    /// # Errors
    ///
    /// Returns a binding error when receipts were never armed, the transaction
    /// is malformed, the session is disposed, or session state cannot be read.
    pub fn completion_receipt_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<NativeWorkerCompletionReceipt>> {
        let transaction = transaction.parse::<u64>().map_err(|cause| {
            BindingError::invalid_input("native completion transaction is invalid")
                .with_source(&cause)
        })?;
        let armed = self
            .ready_publication_clock
            .lock()
            .map_err(|_| {
                BindingError::internal("native completion receipt clock lock is poisoned")
            })?
            .is_some();
        if !armed {
            return Err(BindingError::invalid_state("native completion receipts are not enabled"));
        }
        let deadline = completion_deadline(COMPLETION_WAIT_TIMEOUT);
        let mut state = lock_state(&self.state)?;
        loop {
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            match state.worker_completion_receipts.get(&transaction) {
                None => return Ok(None),
                Some(retained) if retained.ready_signaled => return Ok(Some(retained.receipt)),
                Some(_) => {}
            }
            let remaining = remaining_completion_time(deadline);
            if remaining.is_zero() {
                return Err(BindingError::invalid_state(
                    "native completion receipt was not published before the deadline",
                ));
            }
            state = self
                .worker
                .signal
                .wait_timeout(state, remaining)
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?
                .0;
        }
    }

    /// Return the fixed worker-phase receipt for a completed standalone
    /// commit without draining its event.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "standalone")]
    pub fn worker_completion_receipt_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<NativeWorkerCompletionReceipt>> {
        let state = lock_state(&self.state)?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let transaction = transaction.parse::<u64>().map_err(|cause| {
            BindingError::invalid_input("native completion transaction is invalid")
                .with_source(&cause)
        })?;
        Ok(state
            .worker_completion_receipts
            .get(&transaction)
            .filter(|state| state.ready_signaled)
            .map(|state| state.receipt))
    }

    /// Whether the terminal took the rows of the write above a split footer that was given `ticket`.
    /// A disposed session still answers.
    #[must_use]
    pub fn wrote_above_handle(&self, ticket: u32) -> bool {
        crate::lock::lock(&self.state).written_above.contains(ticket)
    }

    /// The app is closing: what is still to be written above a split footer goes out without the
    /// answers of the terminal it waits for.
    pub fn end_footer_answers_handle(&self) {
        crate::lock::lock(&self.state).footer_answers_ended = true;
        self.worker.signal.notify_all();
    }

    /// Return the native terminal's current evidence about mouse-mode cleanup.
    #[must_use]
    pub fn mouse_mode_restore_status_handle(
        &self,
    ) -> crate::terminal::NativeMouseModeRestoreStatus {
        self.worker.restoration_owner.mouse_mode_restore_status()
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn dispose_handle(&self) -> BindingResult<()> {
        self.dispose_gate.run(|| self.dispose_once(None))
    }

    /// [`Self::dispose_handle`] that gives up after about `wait`, for a caller that tries again.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` like [`Self::dispose_handle`]; the shutdown goes on behind an
    /// incomplete one.
    pub fn dispose_within_handle(&self, wait: Duration) -> BindingResult<()> {
        self.dispose_gate.run(|| self.dispose_once(Some(wait)))
    }

    fn dispose_once(&self, wait: Option<Duration>) -> BindingResult<()> {
        {
            let _dispatch = self.wake_dispatch.lock().map_err(|_| {
                BindingError::internal("native session wake dispatch lock is poisoned")
            })?;
            let mut state = lock_state(&self.state)?;
            if !state.disposed {
                state.dispose()?;
            }
            self.worker.notify();
        };
        #[cfg(feature = "napi")]
        {
            let mut owner = self
                .motion_owner
                .lock()
                .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
            if let Some(owner) = owner.as_mut() {
                owner.close();
            }
        }

        // A cancellation flag cannot preempt an in-flight physical write. Join
        // the worker before restoring modes so no stale bytes can follow it.
        let restored = self.worker.stop_and_join(wait).and_then(|()| {
            self.worker.restoration_owner.release_after_worker_quiesced();
            self.worker.request_restoration()?;
            self.worker.restoration_owner.wait_for_restore(wait.unwrap_or_else(|| {
                worker_shutdown_timeout()
                    + RESTORE_WRITE_ALLOWANCE
                    + Duration::from_millis(crate::config::write_retry_deadline_ms())
            }))
        });
        // A console that holds a write (a selection, the held scroll bar) must not keep raw mode and
        // the changed code page as well. Elsewhere raw mode stays for the next try: the terminal's
        // late answers would be echoed. After a short wait the terminal may still be in use.
        #[cfg(windows)]
        if wait.is_none()
            && restored.is_err()
            && let Err(failure) = sytui_terminal::restore_console()
        {
            tracing::warn!(%failure, "console modes could not be restored");
        }
        restored?;

        let wake_handler = {
            let mut handler_slot = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler_slot.take()
        };
        if let Some(wake_handler) = wake_handler {
            match release_wake_handler(wake_handler) {
                Ok(()) => {}
                Err(WakeHandlerReleaseError::StillReferenced { error, handler }) => {
                    let mut handler_slot = self.wake_handler.lock().map_err(|_| {
                        BindingError::internal("native session wake lock is poisoned")
                    })?;
                    *handler_slot = Some(handler);
                    return Err(error);
                }
            }
        }
        self.wake_count.store(0, Ordering::Release);
        self.wake_cleanup_complete.store(true, Ordering::Release);
        self.worker.restoration_owner.confirm_mouse_restore_after_platform_restore();
        if self.worker.restoration_owner.mouse_restore_unresolved() {
            Err(BindingError::invalid_state("native mouse mode restoration is unknown"))
        } else {
            Ok(())
        }
    }
}

pub(in crate::session) enum WakeHandlerReleaseError {
    StillReferenced { error: BindingError, handler: WakeHandler },
}

pub(in crate::session) fn release_wake_handler(
    wake_handler: WakeHandler,
) -> Result<(), WakeHandlerReleaseError> {
    let inner = Arc::try_unwrap(wake_handler).map_err(|handler| {
        WakeHandlerReleaseError::StillReferenced {
            error: BindingError::internal("native session wake handler is still in use"),
            handler,
        }
    })?;
    match inner {
        #[cfg(feature = "napi")]
        // Abort can strand Bun's event-loop reference when a wake is queued.
        // Normal release drains admitted wakes before finalizing the callback.
        WakeHandlerInner::Native(wake_handler) => {
            drop(wake_handler);
            Ok(())
        }
        #[cfg(not(feature = "napi"))]
        WakeHandlerInner::Standalone => Ok(()),
        #[cfg(test)]
        WakeHandlerInner::Test(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::NativeSession;
    use crate::terminal::NativeMouseModeRestoreStatus;

    #[test]
    fn mouse_restore_status_is_explicit_and_survives_disposal() {
        let session = NativeSession::with_event_limit(2);

        assert_eq!(
            session.mouse_mode_restore_status_handle(),
            NativeMouseModeRestoreStatus::Unknown,
        );
        session.dispose_handle().expect("headless session disposes");
        assert_eq!(
            session.mouse_mode_restore_status_handle(),
            NativeMouseModeRestoreStatus::ConfirmedRestored,
        );
    }

    #[test]
    fn disposal_reports_a_retained_unknown_mouse_restore_status() {
        let session = NativeSession::with_event_limit(2);
        session.worker.restoration_owner.begin_mouse_mode_acquire();
        session.worker.restoration_owner.record_mouse_recovery_attempt();

        let error = session
            .dispose_handle()
            .expect_err("unknown mouse state must not be reported as restored");

        assert_eq!(error.message(), "native mouse mode restoration is unknown");
        assert_eq!(
            session.mouse_mode_restore_status_handle(),
            NativeMouseModeRestoreStatus::Unknown,
        );
    }
}
