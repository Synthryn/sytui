use crate::{
    AnimationFrameCapabilityReason, AnimationFrameRequest, CompositionCapabilities,
    KittyAnimationCapabilityContext, KittyAnimationError, KittyAnimationFrameInput,
    KittyAnimationLowerer, KittyFrameEnvelope, KittyFrameResource, ProbeGeneration,
};

use super::{
    lifecycle::KittyAnimationPlaybackBridge,
    model::{
        AnimationPlaybackMode, AnimationPlaybackOptions, AnimationPlaybackReason,
        KittyAnimationPlaybackFrame,
    },
    timing::{AnimationPlaybackPolicy, decision},
};

impl KittyAnimationPlaybackBridge {
    /// Prepare one scheduler request without publishing bridge state.
    ///
    /// The returned bridge is committed only after the envelope is accepted by
    /// the terminal. Unsupported evidence goes through the lowerer's normal
    /// cell retirement path and never emits an animation command.
    ///
    /// # Errors
    ///
    /// Returns a bounded lowering, stale-handle, resource, or closed error.
    #[expect(
        clippy::too_many_arguments,
        reason = "the bridge binds the scheduler request, raster input, cells, and policy evidence"
    )]
    pub fn prepare(
        &self,
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
        options: AnimationPlaybackOptions,
    ) -> Result<(Self, KittyAnimationPlaybackFrame), KittyAnimationError> {
        let mut playback_decision =
            if context.is_some_and(|context| context.generation() != &self.generation) {
                decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::Capability(
                        AnimationFrameCapabilityReason::GenerationMismatch,
                    ),
                )
            } else {
                AnimationPlaybackPolicy::evaluate(capabilities, context, options.clone())
            };
        if playback_decision.is_idle() {
            return Ok((
                self.clone(),
                KittyAnimationPlaybackFrame::new(
                    KittyFrameEnvelope::new(Vec::new()),
                    playback_decision,
                    None,
                ),
            ));
        }
        if request.final_frame && playback_decision.is_terminal_controlled() {
            playback_decision = decision(
                AnimationPlaybackMode::Client,
                AnimationPlaybackReason::RemoteClientPlayback,
            );
        }
        let (lowerer, animation) = if playback_decision.is_cell_fallback() {
            self.lowerer.lower(capabilities, None, request, image, frame, cell_bytes)?
        } else if playback_decision.is_terminal_controlled() {
            let Some(cache) = options.cache.as_ref() else {
                return Err(KittyAnimationError::StaleCandidate);
            };
            match self.lowerer.lower_with_terminal_playback(
                capabilities,
                context,
                request,
                image,
                frame,
                cell_bytes,
                cache,
            ) {
                Ok(result) => result,
                Err(KittyAnimationError::StaleCandidate) => {
                    playback_decision = decision(
                        AnimationPlaybackMode::Client,
                        AnimationPlaybackReason::RemoteClientPlayback,
                    );
                    self.lowerer.lower(capabilities, context, request, image, frame, cell_bytes)?
                }
                Err(error) => return Err(error),
            }
        } else {
            self.lowerer.lower(capabilities, context, request, image, frame, cell_bytes)?
        };
        let envelope = animation.envelope().clone();
        Ok((
            Self { lowerer, generation: self.generation.clone() },
            KittyAnimationPlaybackFrame::new(envelope, playback_decision, Some(animation)),
        ))
    }

    /// Compatibility spelling for callers that name the operation explicitly.
    ///
    /// # Errors
    ///
    /// Propagates the errors returned by [`Self::prepare`].
    #[expect(
        clippy::too_many_arguments,
        reason = "compatibility forwarding keeps the complete lowering boundary explicit"
    )]
    pub fn prepare_frame(
        &self,
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
        options: AnimationPlaybackOptions,
    ) -> Result<(Self, KittyAnimationPlaybackFrame), KittyAnimationError> {
        self.prepare(capabilities, context, request, image, frame, cell_bytes, options)
    }

    /// Prepare cancellation and resource retirement.
    ///
    /// # Errors
    ///
    /// Returns a bounded cleanup or closed error from the Kitty lowerer.
    pub fn prepare_cancel(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(|lowerer| lowerer.prepare_cancel(cell_bytes))
    }

    /// Prepare unmount retirement.
    ///
    /// # Errors
    ///
    /// Returns a bounded cleanup or closed error from the Kitty lowerer.
    pub fn prepare_unmount(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(|lowerer| lowerer.prepare_unmount(cell_bytes))
    }

    /// Prepare close retirement.
    ///
    /// # Errors
    ///
    /// Returns a bounded cleanup error from the Kitty lowerer.
    pub fn prepare_close(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(|lowerer| lowerer.prepare_close(cell_bytes))
    }

    /// Prepare normal finish retirement.
    ///
    /// # Errors
    ///
    /// Returns a bounded cleanup or closed error from the Kitty lowerer.
    pub fn prepare_finish(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(|lowerer| lowerer.prepare_finish(cell_bytes))
    }

    /// Prepare cleanup after a candidate write failed or was cancelled.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleCandidate`] when the candidate is
    /// from another bridge generation, or a bounded cleanup error.
    pub fn prepare_cleanup_after_failure(
        &self,
        candidate: &Self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        if candidate.generation != self.generation {
            return Err(KittyAnimationError::StaleCandidate);
        }
        let (lowerer, envelope) =
            self.lowerer.prepare_cleanup_after_failure(&candidate.lowerer, cell_bytes)?;
        Ok((Self { lowerer, generation: self.generation.clone() }, envelope))
    }

    /// Prepare a route or session transition without addressing the old route.
    ///
    /// A changed route cannot safely receive deletes for image ids allocated by
    /// the previous route.  The lowerer therefore clears its ledgers and emits
    /// complete cells.  A same-route session advance uses the lowerer's normal
    /// generation-qualified delete/reset path.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleGeneration`] for an older endpoint,
    /// or a bounded reset/cleanup error.
    pub fn prepare_route_transition(
        &self,
        generation: ProbeGeneration,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        if generation.session() < self.generation.session() {
            return Err(KittyAnimationError::StaleGeneration);
        }
        if generation == self.generation {
            return Ok((self.clone(), KittyFrameEnvelope::new(Vec::new())));
        }
        if generation.route() == self.generation.route() {
            let (lowerer, envelope) =
                self.lowerer.prepare_reset(generation.session(), cell_bytes)?;
            return Ok((Self { lowerer, generation }, envelope));
        }
        let (lowerer, envelope) =
            self.lowerer.prepare_route_transition(generation.session(), cell_bytes)?;
        Ok((Self { lowerer, generation }, envelope))
    }

    /// Report a terminal-side animation error to the retained lowerer.
    ///
    /// # Errors
    ///
    /// Returns the lowerer's closed, unknown-image, or terminal error.
    pub fn report_terminal_error(
        &mut self,
        image_id: crate::KittyImageId,
        error: crate::KittyAnimationTerminalError,
    ) -> Result<(), KittyAnimationError> {
        self.lowerer.report_terminal_error(image_id, error)
    }

    fn prepare_retirement<F>(
        &self,
        prepare: F,
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError>
    where
        F: FnOnce(
            &KittyAnimationLowerer,
        )
            -> Result<(KittyAnimationLowerer, KittyFrameEnvelope), KittyAnimationError>,
    {
        let (lowerer, envelope) = prepare(&self.lowerer)?;
        Ok((Self { lowerer, generation: self.generation.clone() }, envelope))
    }
}
