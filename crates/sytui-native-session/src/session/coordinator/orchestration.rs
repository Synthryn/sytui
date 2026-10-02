use super::super::{
    Arc, BindingError, BindingResult, NativeSession, Ordering, WORKER_SHUTDOWN_TIMEOUT,
    WakeHandler, WakeHandlerInner, WakeNotifier,
};
#[cfg(feature = "standalone")]
use super::super::{CompletedCommit, NativeReadyPublicationClock, NativeWorkerCompletionReceipt};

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
    #[cfg(feature = "standalone")]
    pub fn enable_ready_publication_probe_handle(
        &self,
    ) -> BindingResult<NativeReadyPublicationClock> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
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
    #[cfg(feature = "standalone")]
    pub fn ready_publication_timestamp_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<u64>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        #[cfg(feature = "standalone")]
        if let Ok(transaction) = transaction.parse::<u64>() {
            if let Some(timestamp) = state
                .worker_completion_receipts
                .get(&transaction)
                .filter(|state| state.ready_signaled)
                .and_then(|state| state.ready_publication_micros)
            {
                return Ok(Some(timestamp));
            }
        }
        Ok(state.completed.iter().find_map(|completion| match completion {
            CompletedCommit::Event { event, .. } if event.transaction == transaction => {
                event.ready_publication_micros
            }
            CompletedCommit::Event { .. } | CompletedCommit::Error(_) => None,
        }))
    }

    /// Return the fixed worker-phase receipt for a completed standalone
    /// commit without draining its event.
    #[cfg(feature = "standalone")]
    pub fn worker_completion_receipt_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<NativeWorkerCompletionReceipt>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let transaction = transaction
            .parse::<u64>()
            .map_err(|_| BindingError::invalid_input("native completion transaction is invalid"))?;
        Ok(state
            .worker_completion_receipts
            .get(&transaction)
            .filter(|state| state.ready_signaled)
            .map(|state| state.receipt))
    }

    /// Return the native terminal's current evidence about mouse-mode cleanup.
    #[must_use]
    pub fn mouse_mode_restore_status_handle(
        &self,
    ) -> crate::terminal::NativeMouseModeRestoreStatus {
        self.worker.restoration_owner.mouse_mode_restore_status()
    }

    pub fn dispose_handle(&self) -> BindingResult<()> {
        self.dispose_gate.run(|| self.dispose_once())
    }

    fn dispose_once(&self) -> BindingResult<()> {
        {
            let _dispatch = self.wake_dispatch.lock().map_err(|_| {
                BindingError::internal("native session wake dispatch lock is poisoned")
            })?;
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if !state.disposed {
                state.dispose()?;
            }
            self.worker.notify();
        }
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
        self.worker.stop_and_join()?;
        self.worker.restoration_owner.release_after_worker_quiesced();
        self.worker.request_restoration()?;
        self.worker.restoration_owner.wait_for_restore(WORKER_SHUTDOWN_TIMEOUT)?;

        let wake_handler = {
            let mut handler_slot = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler_slot.take()
        };
        if let Some(wake_handler) = wake_handler {
            match abort_wake_handler(wake_handler) {
                Ok(()) => {}
                Err(WakeHandlerAbortError::StillReferenced { error, handler }) => {
                    let mut handler_slot = self.wake_handler.lock().map_err(|_| {
                        BindingError::internal("native session wake lock is poisoned")
                    })?;
                    *handler_slot = Some(handler);
                    return Err(error);
                }
                #[cfg(feature = "napi")]
                Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
            }
        }
        self.wake_count.store(0, Ordering::Release);
        self.pixel_surfaces.clear()?;
        self.wake_cleanup_complete.store(true, Ordering::Release);
        self.worker.restoration_owner.confirm_mouse_restore_after_platform_restore();
        if self.worker.restoration_owner.mouse_restore_unresolved() {
            Err(BindingError::invalid_state("native mouse mode restoration is unknown"))
        } else {
            Ok(())
        }
    }
}

pub(in crate::session) enum WakeHandlerAbortError {
    StillReferenced {
        error: BindingError,
        handler: WakeHandler,
    },
    #[cfg(feature = "napi")]
    Failed(BindingError),
}

#[cfg_attr(
    feature = "napi",
    expect(
        deprecated,
        reason = "The pinned Node-API crate exposes abort through this deprecated compatibility method."
    )
)]
pub(in crate::session) fn abort_wake_handler(
    wake_handler: WakeHandler,
) -> Result<(), WakeHandlerAbortError> {
    let inner = Arc::try_unwrap(wake_handler).map_err(|handler| {
        WakeHandlerAbortError::StillReferenced {
            error: BindingError::internal("native session wake handler is still in use"),
            handler,
        }
    })?;
    match inner {
        #[cfg(feature = "napi")]
        WakeHandlerInner::Native(wake_handler) => wake_handler.abort().map_err(|error| {
            WakeHandlerAbortError::Failed(BindingError::internal(format!(
                "failed to abort native wake handler: {error}"
            )))
        }),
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
