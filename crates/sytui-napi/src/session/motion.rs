use super::{
    BindingError, NativeCustomSurfaceRenderOutput, NativeCustomSurfaceRenderRequest,
    NativeMotionCommitAcknowledgement, NativeMotionFrame, NativeMotionStart,
    NativeMotionStartRequest, NativeSession, core, napi,
};

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Node-API methods own generated Buffer arguments at the host boundary."
)]
impl NativeSession {
    /// Admits one typed style transition and returns its initial frame.
    ///
    /// The returned frame is not active until its owning mutation batch is
    /// accepted by [`Self::commit_motion_frame`]. Reduced or disabled motion
    /// never leaves a deadline behind.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transition values, timing, or session
    /// owner cannot admit the request.
    #[napi(catch_unwind)]
    pub fn start_motion(
        &self,
        request: NativeMotionStartRequest,
    ) -> napi::Result<Option<NativeMotionStart>> {
        self.inner.start_motion_handle(&request).map_err(Into::into)
    }

    /// Drains due Rust-sampled transition frames.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or a sampled value
    /// violates its compiled property contract.
    #[napi(catch_unwind)]
    pub fn poll_motion(&self, maximum: u32) -> napi::Result<Vec<NativeMotionFrame>> {
        self.inner.poll_motion_handle(maximum).map_err(Into::into)
    }

    /// Returns the absolute monotonic deadline for the next motion frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or unavailable.
    #[napi(catch_unwind)]
    pub fn next_motion_wake(&self) -> napi::Result<Option<String>> {
        self.inner.next_motion_wake_handle().map_err(Into::into)
    }

    /// Returns the relative delay to the next motion frame deadline.
    #[napi(catch_unwind)]
    pub fn motion_wake_delay_micros(&self) -> napi::Result<Option<String>> {
        self.inner.motion_wake_delay_micros_handle().map_err(Into::into)
    }

    /// Whether the next animation frame should wait for a terminal behind a slow link.
    #[napi(catch_unwind)]
    pub fn motion_wake_held(&self) -> bool {
        self.inner.motion_wake_held_handle()
    }

    /// Test-only: advances the frozen engine motion clock by `millis`.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session state is unavailable.
    #[napi(catch_unwind)]
    pub fn test_advance_motion_clock(&self, millis: u32) -> napi::Result<()> {
        self.inner.test_advance_motion_clock_handle(millis).map_err(Into::into)
    }

    /// Returns the number of native transitions retained by this session.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or unavailable.
    #[napi(catch_unwind)]
    pub fn pending_motion(&self) -> napi::Result<u32> {
        self.inner
            .pending_motion_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|cause| {
                    BindingError::internal("native motion owner length exceeds Node-API range")
                        .with_source(&cause)
                })
            })
            .map_err(Into::into)
    }

    /// Settles the exact native commit carrying one sampled frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the frame or commit witness is malformed,
    /// stale, or belongs to another session.
    #[napi(catch_unwind)]
    pub fn commit_motion_frame(
        &self,
        identity: String,
        generation: String,
        sequence: String,
        transaction: String,
        accepted: bool,
    ) -> napi::Result<NativeMotionCommitAcknowledgement> {
        self.inner
            .commit_motion_frame_handle(&identity, &generation, &sequence, &transaction, accepted)
            .map_err(Into::into)
    }

    /// Cancels one transition issue and its pending native wake.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the frame identity or generation is
    /// malformed or stale.
    #[napi(catch_unwind)]
    pub fn cancel_motion(&self, identity: String, generation: String) -> napi::Result<bool> {
        self.inner.cancel_motion_handle(&identity, &generation).map_err(Into::into)
    }

    /// Measures, wraps, clips, and admits one custom surface through the
    /// native Unicode engine.
    ///
    /// The request contains semantic content only. The returned record is a
    /// native receipt and is intentionally separate from the public scene
    /// snapshot assembled by the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the request is malformed, over budget, or
    /// the session is closed.
    #[napi(catch_unwind)]
    pub fn render_custom_surface(
        &self,
        request: NativeCustomSurfaceRenderRequest,
    ) -> napi::Result<NativeCustomSurfaceRenderOutput> {
        let input = request.into_engine().map_err(napi::Error::from)?;
        self.inner.render_custom_surface_handle(input).map_err(napi::Error::from).and_then(
            |output| {
                core::custom_surface::native_custom_surface_output(output)
                    .map_err(napi::Error::from)
            },
        )
    }
}
