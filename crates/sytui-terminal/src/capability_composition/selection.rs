use crate::{
    CapabilityEvidenceSource, GraphicsCapabilityProfile, GraphicsEncoding,
    TerminalRouteCapabilities, TransferCapabilities, TransferMedia, TransferRoute,
};

use super::{
    evidence::{
        AnimationFrameCapabilityReason, KittyAnimationPhysicalCapture,
        KittyAnimationProfileIdentity,
    },
    merge::{CompositionCapabilities, CompositionFeature},
};

/// Complete capability context required before Kitty animation can be chosen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationCapabilityContext {
    generation: crate::ProbeGeneration,
    profile: KittyAnimationProfileIdentity,
    encoding: GraphicsCapabilityProfile,
    route: TerminalRouteCapabilities,
    transfer: TransferCapabilities,
    capture: Option<KittyAnimationPhysicalCapture>,
}

impl KittyAnimationCapabilityContext {
    /// Construct a complete generation-, route-, profile-, and capability-bound
    /// decision context.
    ///
    /// # Errors
    ///
    /// Returns a stable mismatch reason when any supplied capability or
    /// capture is not scoped to the full session and route generation.
    pub fn new(
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        encoding: GraphicsCapabilityProfile,
        route: TerminalRouteCapabilities,
        transfer: TransferCapabilities,
        capture: Option<KittyAnimationPhysicalCapture>,
    ) -> Result<Self, AnimationFrameCapabilityReason> {
        let session_generation = generation.session();
        if encoding.session_generation() != session_generation
            || route.session_generation() != session_generation
            || transfer.session_generation != session_generation
        {
            return Err(AnimationFrameCapabilityReason::GenerationMismatch);
        }
        if let Some(capture) = &capture {
            capture.validate_for(&generation, &profile)?;
        }
        Ok(Self { generation, profile, encoding, route, transfer, capture })
    }

    /// Return the complete session and route generation.
    #[must_use]
    pub const fn generation(&self) -> &crate::ProbeGeneration {
        &self.generation
    }

    /// Return the captured profile identity.
    #[must_use]
    pub fn profile(&self) -> &KittyAnimationProfileIdentity {
        &self.profile
    }

    /// Return the first proven in-band transfer bound usable by animation.
    ///
    /// Chunked transfer is preferred because Kitty requires animation-frame
    /// continuations to repeat `a=f`; direct transfer remains valid when only
    /// that medium was proven.
    #[must_use]
    pub fn animation_transfer_limits(&self) -> Option<crate::TransferLimits> {
        [TransferMedia::Chunked, TransferMedia::Direct]
            .into_iter()
            .map(|media| self.transfer.get(media))
            .find(|capability| capability.is_enabled())
            .map(|capability| capability.limits)
    }

    /// Return the route carrying the Kitty command stream.
    #[must_use]
    pub const fn transfer_route(&self) -> TransferRoute {
        self.transfer.route
    }
}

impl CompositionCapabilities {
    /// Return whether evidence explicitly proves one feature.
    ///
    /// `AnimationFrames` intentionally returns `false`; animation requires the
    /// complete typed Kitty context accepted by [`Self::animation_frame_decision`].
    #[must_use]
    pub const fn supports(&self, feature: CompositionFeature) -> bool {
        match feature {
            CompositionFeature::AnimationFrames => false,
            CompositionFeature::StaticMedia
            | CompositionFeature::StaticComposition
            | CompositionFeature::InteractivePlacement => {
                let evidence = self.evidence(feature);
                evidence.is_current(self.session_generation) && evidence.enables()
            }
        }
    }

    /// Decide whether the complete Kitty animation context may be used.
    ///
    /// No generic capability observation can bypass the typed physical capture
    /// boundary. A missing capture returns
    /// [`AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable`].
    ///
    /// # Errors
    ///
    /// Returns a stable reason when the context is stale, incomplete, or lacks
    /// the required physical animation capture.
    #[must_use = "inspect the animation capability decision before emitting output"]
    pub fn animation_frame_decision(
        &self,
        context: &KittyAnimationCapabilityContext,
    ) -> Result<(), AnimationFrameCapabilityReason> {
        let generation = self.session_generation;
        if context.generation.session() != generation
            || context.encoding.session_generation() != generation
            || context.route.session_generation() != generation
            || context.transfer.session_generation != generation
        {
            return Err(AnimationFrameCapabilityReason::GenerationMismatch);
        }
        if !self.supports(CompositionFeature::StaticMedia) {
            return Err(AnimationFrameCapabilityReason::StaticMediaUnavailable);
        }
        let profile_evidence = context.encoding.encoding(GraphicsEncoding::RawRgba);
        if !context.encoding.supports_encoding(GraphicsEncoding::RawRgba)
            || !animation_evidence_source_is_trusted(profile_evidence.source)
        {
            return Err(AnimationFrameCapabilityReason::ProfileUnavailable);
        }
        if !context.route.graphics.supports_kitty(generation)
            || !animation_evidence_source_is_trusted(context.route.graphics.images.source)
        {
            return Err(AnimationFrameCapabilityReason::RouteUnavailable);
        }
        // Direct and SSH routes both preserve the in-band Kitty command
        // stream.  Local-only media is rejected by `TransferCapability`, but
        // animation frames are deliberately direct/chunked payloads and can
        // be played by the terminal after the cache is populated.
        if !matches!(context.transfer.route, TransferRoute::Local | TransferRoute::Ssh) {
            return Err(AnimationFrameCapabilityReason::UnsupportedRoute);
        }
        if !animation_transfer_is_trusted(&context.transfer) {
            return Err(AnimationFrameCapabilityReason::TransferUnavailable);
        }
        let Some(capture) = &context.capture else {
            return Err(AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable);
        };
        capture.validate_for(&context.generation, &context.profile)?;
        Ok(())
    }
}

const fn animation_evidence_source_is_trusted(source: CapabilityEvidenceSource) -> bool {
    matches!(
        source,
        CapabilityEvidenceSource::Probe
            | CapabilityEvidenceSource::ProbeReply
            | CapabilityEvidenceSource::LiveBehavior
            | CapabilityEvidenceSource::Observation
            | CapabilityEvidenceSource::RouteObservation
            | CapabilityEvidenceSource::Capture
    )
}

fn animation_transfer_is_trusted(transfer: &TransferCapabilities) -> bool {
    animation_evidence_source_is_trusted(transfer.route_evidence.source)
        && [TransferMedia::Direct, TransferMedia::Chunked].into_iter().any(|media| {
            let capability = transfer.get(media);
            capability.is_enabled()
                && animation_evidence_source_is_trusted(capability.evidence.source)
        })
}
