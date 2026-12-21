//! Motion entry points of the session.

use super::super::NativeSession;
#[cfg(feature = "napi")]
use super::super::{BindingError, BindingResult};
#[cfg(feature = "napi")]
use super::super::{
    MotionHandle, MotionOwner, NativeMotionClock, NativeMotionCommitAcknowledgement,
    NativeMotionFrame, NativeMotionStart, NativeMotionStartRequest, motion_owner_error,
    motion_start_request, parse_motion_generation, parse_motion_identity, parse_motion_transaction,
    project_motion_commit, project_motion_frame, project_motion_start,
};

impl NativeSession {
    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn ensure_motion_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()
    }

    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn motion_owner_handle(
        &self,
    ) -> BindingResult<std::sync::MutexGuard<'_, Option<MotionOwner<NativeMotionClock>>>> {
        let mut owner = self
            .motion_owner
            .lock()
            .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
        if owner.is_none() {
            *owner = Some(
                MotionOwner::new(
                    NativeMotionClock::new(),
                    sytui_terminal::DEFAULT_MOTION_DEADLINE_ENTRIES,
                    1,
                )
                .map_err(motion_owner_error)?
                .with_frame_interval_ms(crate::terminal::motion_frame_interval_ms(
                    crate::config::is_present,
                )),
            );
        }
        Ok(owner)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn start_motion_handle(
        &self,
        request: &NativeMotionStartRequest,
    ) -> BindingResult<Option<NativeMotionStart>> {
        self.start_motion_handle_with(request, || {})
    }

    #[cfg(feature = "napi")]
    fn start_motion_handle_with<F>(
        &self,
        request: &NativeMotionStartRequest,
        before_admission: F,
    ) -> BindingResult<Option<NativeMotionStart>>
    where
        F: FnOnce(),
    {
        self.ensure_motion_available_handle()?;
        let request = motion_start_request(request)?;
        before_admission();
        // MotionOwner::start is synchronous and callback-free. Keep admission
        // locked until its state mutation completes so disposal cannot win
        // between the availability check and transition creation.
        let _admission = self.dispose_gate.lock_open()?;
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .start(request)
            .map_err(motion_owner_error)
            .and_then(|start| start.as_ref().map(project_motion_start).transpose())
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn poll_motion_handle(&self, maximum: u32) -> BindingResult<Vec<NativeMotionFrame>> {
        self.ensure_motion_available_handle()?;
        let maximum = usize::try_from(maximum).map_err(|_| {
            BindingError::invalid_input("native motion drain count is out of range")
        })?;
        if maximum == 0 {
            return Ok(Vec::new());
        }
        let mut owner = self.motion_owner_handle()?;
        let frames = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .poll_with_limit(maximum)
            .map_err(motion_owner_error)?;
        frames.into_iter().map(|frame| project_motion_frame(&frame)).collect()
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn next_motion_wake_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .next_wake_micros()
            .map(|value| value.to_string()))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn motion_wake_delay_micros_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        Ok(owner
            .next_wake_micros()
            .map(|deadline| deadline.saturating_sub(owner.now_micros()).to_string()))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn pending_motion_handle(&self) -> BindingResult<usize> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .len())
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn commit_motion_frame_handle(
        &self,
        identity: &str,
        generation: &str,
        sequence: &str,
        transaction: &str,
        accepted: bool,
    ) -> BindingResult<NativeMotionCommitAcknowledgement> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let sequence = parse_motion_transaction(sequence)?;
        let transaction = parse_motion_transaction(transaction)?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner
            .commit_frame(handle, sequence, transaction, accepted)
            .map(|result| project_motion_commit(result, transaction))
            .map_err(motion_owner_error)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn cancel_motion_handle(&self, identity: &str, generation: &str) -> BindingResult<bool> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner.cancel(handle).map_err(motion_owner_error)
    }
}

#[cfg(all(test, feature = "napi"))]
mod motion_disposal_tests {
    use std::sync::{Arc, Barrier};

    use super::NativeSession;
    use crate::{
        BindingErrorKind, NativeMotionProperty, NativeMotionStartRequest, NativeMotionTiming,
        NativeMotionTransitionTrack, NativeMotionValue,
    };

    fn request() -> NativeMotionStartRequest {
        let property = NativeMotionProperty {
            id: 140,
            name: String::from("opacity"),
            mode: String::from("interpolated"),
            value_kind: String::from("fixed-point"),
            invalidation: String::from("paint"),
        };
        let value = |raw: &str| NativeMotionValue {
            property: property.clone(),
            kind: String::from("fixed-point"),
            boolean: None,
            integer: None,
            raw: Some(raw.to_owned()),
            scale: Some(3),
            numerator: None,
            denominator: None,
            length: None,
            color: None,
            semantic_color: None,
            text: None,
            bytes: None,
            enumeration: None,
        };
        NativeMotionStartRequest {
            identity: String::from("2"),
            tracks: vec![NativeMotionTransitionTrack {
                property: property.clone(),
                from: value("0"),
                to: value("1000"),
            }],
            timing: NativeMotionTiming {
                duration_ms: 100,
                delay_ms: 0,
                easing: String::from("linear"),
                cubic_bezier: None,
                steps: None,
                repeat: Some(1),
                infinite: false,
                fill: String::from("none"),
                direction: String::from("normal"),
                play_state: String::from("running"),
            },
            policy: None,
        }
    }

    #[test]
    fn direct_rust_motion_start_that_loses_to_disposal_is_rejected() {
        let session = Arc::new(NativeSession::with_event_limit(2));
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let starting_session = Arc::clone(&session);
        let start_entered = Arc::clone(&entered);
        let start_release = Arc::clone(&release);
        let start = std::thread::spawn(move || {
            starting_session.start_motion_handle_with(&request(), move || {
                start_entered.wait();
                start_release.wait();
            })
        });

        entered.wait();
        let dispatch = session.wake_dispatch.lock().expect("wake dispatch lock");
        let disposing_session = Arc::clone(&session);
        let disposal = std::thread::spawn(move || disposing_session.dispose_handle());
        let disposal_won = crate::test_wait::wait_until(|| {
            matches!(
                session.dispose_gate.state.lock().expect("disposal gate lock").phase,
                crate::session::types::DisposalPhase::Closing { .. }
            )
        });
        assert!(disposal_won, "disposal must close admission before cleanup");
        release.wait();

        let error = start
            .join()
            .expect("direct Rust start thread does not panic")
            .expect_err("start after disposal must fail");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(error.message(), "native session is already disposed");
        drop(dispatch);
        disposal.join().expect("disposal thread does not panic").expect("disposal succeeds");
        assert!(session.motion_owner.lock().expect("motion owner lock").is_none());
        session.dispose_handle().expect("repeated disposal is a no-op");
    }

    #[test]
    fn disposal_cancels_admitted_motion_and_is_idempotent() {
        let session = NativeSession::with_event_limit(2);
        session
            .start_motion_handle(&request())
            .expect("Rust motion admission")
            .expect("transition is admitted");
        assert_eq!(
            session
                .motion_owner
                .lock()
                .expect("motion owner lock")
                .as_ref()
                .map(super::MotionOwner::len),
            Some(1)
        );

        session.dispose_handle().expect("disposal succeeds");

        assert_eq!(
            session
                .motion_owner
                .lock()
                .expect("motion owner lock")
                .as_ref()
                .map(super::MotionOwner::len),
            Some(0)
        );
        session.dispose_handle().expect("repeated disposal is a no-op");
    }
}
