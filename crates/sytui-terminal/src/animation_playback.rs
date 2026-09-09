//! Deterministic policy and lifecycle bridge for terminal animation playback.
//!
//! [`AnimationScheduler`](crate::AnimationScheduler) remains backend-neutral:
//! it emits frame requests and owns no terminal resources.  This module makes
//! the one terminal decision at that boundary, then delegates all Kitty bytes
//! and transactional resource publication to [`KittyAnimationLowerer`].

use core::fmt;

use sytui_engine::{MotionPolicy, StyleMotionKind, StyleRouteKind};

use crate::{
    AnimationFrameCapabilityReason, AnimationFrameRequest, CompositionCapabilities,
    KittyAnimationCapabilityContext, KittyAnimationError, KittyAnimationFrameInput,
    KittyAnimationFrameResult, KittyAnimationLowerer, KittyFrameEnvelope, KittyFrameResource,
    ProbeGeneration, TransferRoute,
};

/// The selected owner for animation progress and output.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum AnimationPlaybackMode {
    /// Let Kitty advance already-cached frames without client round trips.
    Terminal,
    /// Keep frame advancement with the backend-neutral scheduler.
    Client,
    /// Emit the final semantic frame without motion.
    Final,
    /// Emit only the complete cell representation.
    Cell,
    /// Do not emit a frame while the animation is not visible.
    Idle,
}

impl AnimationPlaybackMode {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::Client => "client",
            Self::Final => "final",
            Self::Cell => "cell",
            Self::Idle => "idle",
        }
    }

    /// Return whether the terminal owns playback for this decision.
    #[must_use]
    pub const fn is_terminal_controlled(self) -> bool {
        matches!(self, Self::Terminal)
    }

    /// Return whether this decision emits a cell-only representation.
    #[must_use]
    pub const fn is_cell_fallback(self) -> bool {
        matches!(self, Self::Cell | Self::Final)
    }

    /// Return whether this decision intentionally emits no output.
    #[must_use]
    pub const fn is_idle(self) -> bool {
        matches!(self, Self::Idle)
    }
}

impl fmt::Display for AnimationPlaybackMode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// The first deterministic predicate that selected a playback mode.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum AnimationPlaybackReason {
    /// Explicit caller request to keep the native-cell path.
    ForcedCell,
    /// The animation is not visible and therefore has no output work.
    Hidden,
    /// Motion was disabled by policy.
    MotionDisabled,
    /// Motion was reduced to the final semantic state.
    ReducedMotion,
    /// The requested frame did not fit the current resource/output budget.
    ResourceBudget,
    /// The route is not one that can preserve this Kitty animation stream.
    UnsupportedRoute,
    /// Route observations disagree or do not identify one current endpoint.
    ContradictoryRoute,
    /// A route is valid, but its frame cache is not complete yet.
    CacheNotReady,
    /// The complete typed Kitty proof is absent, stale, or unsupported.
    Capability(AnimationFrameCapabilityReason),
    /// A current local route uses scheduler-owned playback.
    LocalClientPlayback,
    /// A current remote route uses scheduler-owned playback until cached.
    RemoteClientPlayback,
    /// A current remote route uses terminal-owned playback after caching.
    RemoteTerminalPlayback,
    /// A constrained route avoids speculative animation output.
    ConstrainedRoute,
}

impl AnimationPlaybackReason {
    /// Return a stable top-level diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ForcedCell => "forced-cell",
            Self::Hidden => "hidden",
            Self::MotionDisabled => "motion-disabled",
            Self::ReducedMotion => "reduced-motion",
            Self::ResourceBudget => "resource-budget",
            Self::UnsupportedRoute => "unsupported-route",
            Self::ContradictoryRoute => "contradictory-route",
            Self::CacheNotReady => "cache-not-ready",
            Self::Capability(_) => "capability",
            Self::LocalClientPlayback => "local-client-playback",
            Self::RemoteClientPlayback => "remote-client-playback",
            Self::RemoteTerminalPlayback => "remote-terminal-playback",
            Self::ConstrainedRoute => "constrained-route",
        }
    }
}

impl fmt::Display for AnimationPlaybackReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Capability(reason) => write!(formatter, "capability:{}", reason.as_str()),
            reason => formatter.write_str(reason.as_str()),
        }
    }
}

/// Inputs to the playback policy.  All fields are explicit so an omitted or
/// contradictory observation cannot accidentally enable terminal output.
#[expect(
    clippy::struct_excessive_bools,
    reason = "these independent booleans are explicit policy evidence, not one state enum"
)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationPlaybackOptions {
    /// Route carrying the Kitty byte stream.
    pub route: TransferRoute,
    /// Higher-level route policy used for bandwidth and remote classification.
    pub route_kind: StyleRouteKind,
    /// Host-selected motion policy.
    pub motion: MotionPolicy,
    /// Whether this motion is required for function or only decorative.
    pub motion_kind: StyleMotionKind,
    /// Whether the animated surface is currently visible.
    pub visible: bool,
    /// Explicitly retain the complete cell path.
    pub forced_cell: bool,
    /// Whether the caller's bounded resource/output admission passed.
    pub resource_budget_ok: bool,
    /// Whether all frames needed by terminal playback are already resident.
    pub frames_cached: bool,
}

impl Default for AnimationPlaybackOptions {
    fn default() -> Self {
        Self {
            route: TransferRoute::Unknown,
            route_kind: StyleRouteKind::Unknown,
            motion: MotionPolicy::Full,
            motion_kind: StyleMotionKind::Functional,
            visible: true,
            forced_cell: false,
            resource_budget_ok: true,
            frames_cached: false,
        }
    }
}

impl AnimationPlaybackOptions {
    /// Construct options for one route and motion kind.
    #[must_use]
    pub const fn new(route: TransferRoute, motion_kind: StyleMotionKind) -> Self {
        Self {
            route,
            route_kind: StyleRouteKind::Unknown,
            motion: MotionPolicy::Full,
            motion_kind,
            visible: true,
            forced_cell: false,
            resource_budget_ok: true,
            frames_cached: false,
        }
    }

    /// Set the higher-level route classification.
    #[must_use]
    pub const fn with_route_kind(mut self, route_kind: StyleRouteKind) -> Self {
        self.route_kind = route_kind;
        self
    }

    /// Set the host-selected motion policy.
    #[must_use]
    pub const fn with_motion(mut self, motion: MotionPolicy) -> Self {
        self.motion = motion;
        self
    }

    /// Mark this surface as hidden.
    #[must_use]
    pub const fn hidden(mut self) -> Self {
        self.visible = false;
        self
    }

    /// Require the complete native-cell representation.
    #[must_use]
    pub const fn force_cells(mut self) -> Self {
        self.forced_cell = true;
        self
    }

    /// Mark the resource/output budget as unavailable.
    #[must_use]
    pub const fn with_budget_failure(mut self) -> Self {
        self.resource_budget_ok = false;
        self
    }

    /// Mark all terminal-playback frames as resident.
    #[must_use]
    pub const fn with_cached_frames(mut self) -> Self {
        self.frames_cached = true;
        self
    }
}

/// A stable policy result suitable for tests and diagnostics.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationPlaybackDecision {
    /// Selected playback owner.
    pub mode: AnimationPlaybackMode,
    /// First predicate that selected the mode.
    pub reason: AnimationPlaybackReason,
}

impl AnimationPlaybackDecision {
    /// Return whether terminal-controlled playback was selected.
    #[must_use]
    pub const fn is_terminal_controlled(self) -> bool {
        self.mode.is_terminal_controlled()
    }

    /// Return whether this decision is a cell-compatible fallback.
    #[must_use]
    pub const fn is_cell_fallback(self) -> bool {
        self.mode.is_cell_fallback()
    }

    /// Return whether the frame is intentionally idle.
    #[must_use]
    pub const fn is_idle(self) -> bool {
        self.mode.is_idle()
    }
}

/// Select a playback owner without touching terminal state.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AnimationPlaybackPolicy;

impl AnimationPlaybackPolicy {
    /// Construct the fixed policy table.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Select a policy after validating the complete Kitty capability proof.
    #[must_use]
    pub fn evaluate(
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        options: AnimationPlaybackOptions,
    ) -> AnimationPlaybackDecision {
        if options.forced_cell {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ForcedCell);
        }
        if !options.visible {
            return decision(AnimationPlaybackMode::Idle, AnimationPlaybackReason::Hidden);
        }
        match options.motion {
            MotionPolicy::Disabled => {
                return decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::MotionDisabled,
                );
            }
            MotionPolicy::Reduced => {
                return decision(
                    AnimationPlaybackMode::Final,
                    AnimationPlaybackReason::ReducedMotion,
                );
            }
            MotionPolicy::Full => {}
        }
        if !options.resource_budget_ok {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ResourceBudget);
        }
        let route_is_remote =
            matches!(options.route, TransferRoute::Ssh) || options.route_kind.is_remote();
        let route_is_constrained = options.route_kind == StyleRouteKind::BandwidthConstrained;
        if route_kind_contradicts(options.route, options.route_kind) {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ContradictoryRoute,
            );
        }
        if !matches!(options.route, TransferRoute::Local | TransferRoute::Ssh) {
            let reason =
                if matches!(options.route, TransferRoute::Unknown | TransferRoute::Contradictory) {
                    AnimationPlaybackReason::ContradictoryRoute
                } else {
                    AnimationPlaybackReason::UnsupportedRoute
                };
            return decision(AnimationPlaybackMode::Cell, reason);
        }
        let Some(context) = context else {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::Capability(
                    AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable,
                ),
            );
        };
        if context.transfer_route() != options.route {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ContradictoryRoute,
            );
        }
        if let Err(reason) = capabilities.animation_frame_decision(context) {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::Capability(reason),
            );
        }
        if route_is_constrained && !options.frames_cached {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ConstrainedRoute,
            );
        }
        if route_is_remote {
            if options.frames_cached {
                decision(
                    AnimationPlaybackMode::Terminal,
                    AnimationPlaybackReason::RemoteTerminalPlayback,
                )
            } else {
                decision(
                    AnimationPlaybackMode::Client,
                    AnimationPlaybackReason::RemoteClientPlayback,
                )
            }
        } else {
            decision(AnimationPlaybackMode::Client, AnimationPlaybackReason::LocalClientPlayback)
        }
    }

    /// Select a policy from a precomputed capability result.
    ///
    /// This small pure seam is useful for policy-table tests and for hosts
    /// that already evaluated the profile before entering the render loop.
    #[must_use]
    pub fn from_capability(
        capability: Result<(), AnimationFrameCapabilityReason>,
        options: AnimationPlaybackOptions,
    ) -> AnimationPlaybackDecision {
        if options.forced_cell {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ForcedCell);
        }
        if !options.visible {
            return decision(AnimationPlaybackMode::Idle, AnimationPlaybackReason::Hidden);
        }
        match options.motion {
            MotionPolicy::Disabled => {
                return decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::MotionDisabled,
                );
            }
            MotionPolicy::Reduced => {
                return decision(
                    AnimationPlaybackMode::Final,
                    AnimationPlaybackReason::ReducedMotion,
                );
            }
            MotionPolicy::Full => {}
        }
        if !options.resource_budget_ok {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ResourceBudget);
        }
        if route_kind_contradicts(options.route, options.route_kind) {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ContradictoryRoute,
            );
        }
        if !matches!(options.route, TransferRoute::Local | TransferRoute::Ssh) {
            let reason =
                if matches!(options.route, TransferRoute::Unknown | TransferRoute::Contradictory) {
                    AnimationPlaybackReason::ContradictoryRoute
                } else {
                    AnimationPlaybackReason::UnsupportedRoute
                };
            return decision(AnimationPlaybackMode::Cell, reason);
        }
        let Err(reason) = capability else {
            let remote = options.route == TransferRoute::Ssh || options.route_kind.is_remote();
            if options.route_kind == StyleRouteKind::BandwidthConstrained && !options.frames_cached
            {
                return decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::ConstrainedRoute,
                );
            }
            return if remote && options.frames_cached {
                decision(
                    AnimationPlaybackMode::Terminal,
                    AnimationPlaybackReason::RemoteTerminalPlayback,
                )
            } else if remote {
                decision(
                    AnimationPlaybackMode::Client,
                    AnimationPlaybackReason::RemoteClientPlayback,
                )
            } else {
                decision(
                    AnimationPlaybackMode::Client,
                    AnimationPlaybackReason::LocalClientPlayback,
                )
            };
        };
        decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::Capability(reason))
    }
}

const fn decision(
    mode: AnimationPlaybackMode,
    reason: AnimationPlaybackReason,
) -> AnimationPlaybackDecision {
    AnimationPlaybackDecision { mode, reason }
}

const fn route_kind_contradicts(route: TransferRoute, route_kind: StyleRouteKind) -> bool {
    match route_kind {
        StyleRouteKind::Unknown | StyleRouteKind::BandwidthConstrained => false,
        StyleRouteKind::Local => !matches!(route, TransferRoute::Local),
        StyleRouteKind::Ssh => !matches!(route, TransferRoute::Ssh),
        StyleRouteKind::Remote
        | StyleRouteKind::Mosh
        | StyleRouteKind::Tmux
        | StyleRouteKind::Zellij
        | StyleRouteKind::Conpty
        | StyleRouteKind::Nested => matches!(route, TransferRoute::Local),
    }
}

/// Result of preparing one scheduler request for terminal output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationPlaybackFrame {
    envelope: KittyFrameEnvelope,
    decision: AnimationPlaybackDecision,
    animation: Option<KittyAnimationFrameResult>,
}

impl KittyAnimationPlaybackFrame {
    fn new(
        envelope: KittyFrameEnvelope,
        decision: AnimationPlaybackDecision,
        animation: Option<KittyAnimationFrameResult>,
    ) -> Self {
        Self { envelope, decision, animation }
    }

    /// Return the complete cell-plus-animation envelope.
    #[must_use]
    pub const fn envelope(&self) -> &KittyFrameEnvelope {
        &self.envelope
    }

    /// Return the deterministic policy decision.
    #[must_use]
    pub const fn decision(&self) -> AnimationPlaybackDecision {
        self.decision
    }

    /// Return the lowerer's result when a frame was prepared.
    #[must_use]
    pub const fn animation(&self) -> Option<&KittyAnimationFrameResult> {
        self.animation.as_ref()
    }

    /// Return whether Kitty animation bytes are present.
    #[must_use]
    pub fn is_animated(&self) -> bool {
        self.animation.as_ref().is_some_and(KittyAnimationFrameResult::is_animated)
    }

    /// Return whether this frame emits complete cells without animation.
    #[must_use]
    pub fn is_cell_fallback(&self) -> bool {
        self.decision.is_cell_fallback()
            || self.animation.as_ref().is_some_and(|result| !result.is_animated())
    }

    /// Return whether no bytes are emitted.
    #[must_use]
    pub fn is_idle(&self) -> bool {
        self.decision.is_idle() && self.envelope.is_empty()
    }
}

/// Transactional bridge between scheduler requests and Kitty lowering.
#[derive(Clone, Debug)]
pub struct KittyAnimationPlaybackBridge {
    lowerer: KittyAnimationLowerer,
    generation: ProbeGeneration,
}

impl KittyAnimationPlaybackBridge {
    /// Construct a bridge for one session with an unknown route label.
    #[must_use]
    pub fn new(session_generation: u64) -> Self {
        Self::for_generation(
            ProbeGeneration::new(session_generation, "unknown")
                .unwrap_or_else(|_| ProbeGeneration::default()),
        )
    }

    /// Construct a bridge for a complete session/route generation.
    #[must_use]
    pub fn for_generation(generation: ProbeGeneration) -> Self {
        Self { lowerer: KittyAnimationLowerer::new(generation.session()), generation }
    }

    /// Return the generation owning this bridge.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the lowerer owned by this bridge.
    #[must_use]
    pub const fn lowerer(&self) -> &KittyAnimationLowerer {
        &self.lowerer
    }

    /// Return the number of retained scheduler frame mappings.
    #[must_use]
    pub fn frame_count(&self) -> usize {
        self.lowerer.frame_count()
    }

    /// Return whether terminal-owned graphics state is retained.
    #[must_use]
    pub fn has_state(&self) -> bool {
        self.lowerer.resource_count() != 0 || self.lowerer.residency_count() != 0
    }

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
        let decision = AnimationPlaybackPolicy::evaluate(capabilities, context, options);
        if decision.is_idle() {
            return Ok((
                self.clone(),
                KittyAnimationPlaybackFrame::new(
                    KittyFrameEnvelope::new(Vec::new()),
                    decision,
                    None,
                ),
            ));
        }
        let (lowerer, animation) = if decision.is_cell_fallback() {
            self.lowerer.lower(capabilities, None, request, image, frame, cell_bytes)?
        } else if decision.is_terminal_controlled() {
            self.lowerer.lower_with_terminal_playback(
                capabilities,
                context,
                request,
                image,
                frame,
                cell_bytes,
            )?
        } else {
            self.lowerer.lower(capabilities, context, request, image, frame, cell_bytes)?
        };
        let envelope = animation.envelope().clone();
        Ok((
            Self { lowerer, generation: self.generation.clone() },
            KittyAnimationPlaybackFrame::new(envelope, decision, Some(animation)),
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

    /// Publish a candidate after its envelope was successfully delivered.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleCandidate`] for a candidate prepared
    /// from an older bridge revision or generation.
    pub fn commit(&mut self, candidate: Self) -> Result<(), KittyAnimationError> {
        if candidate.generation != self.generation
            && candidate.lowerer.session_generation() < self.lowerer.session_generation()
        {
            return Err(KittyAnimationError::StaleCandidate);
        }
        if candidate.lowerer.revision == self.lowerer.revision {
            if candidate.generation == self.generation {
                return Ok(());
            }
            return Err(KittyAnimationError::StaleCandidate);
        }
        self.lowerer.commit(candidate.lowerer)?;
        self.generation = candidate.generation;
        Ok(())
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

/// Compatibility spelling for hosts that call the adapter a playback bridge.
pub type AnimationPlaybackBridge = KittyAnimationPlaybackBridge;

/// Compatibility spelling for the policy table.
pub type TerminalAnimationPolicy = AnimationPlaybackPolicy;

#[cfg(test)]
mod tests {
    #![expect(
        clippy::expect_used,
        clippy::panic,
        reason = "bounded animation policy fixtures fail immediately when malformed"
    )]

    use super::*;

    fn evidence() -> crate::CapabilityEvidenceRecord {
        crate::CapabilityEvidenceRecord::new(
            crate::CapabilityEvidence::Supported,
            crate::CapabilityEvidenceSource::ProbeReply,
            crate::CapabilityConfidence::Confirmed,
            7,
            1,
        )
    }

    fn capability_context(
        route_kind: TransferRoute,
    ) -> (CompositionCapabilities, KittyAnimationCapabilityContext) {
        let generation = ProbeGeneration::new(7, "kitty-reference")
            .unwrap_or_else(|_| panic!("bounded generation"));
        let capture = crate::KittyAnimationPhysicalCapture::from_transcript(include_bytes!(
            "../tests/fixtures/kitty-animation-physical.transcript"
        ))
        .unwrap_or_else(|_| panic!("physical capture"));
        let profile = crate::KittyAnimationProfileIdentity::new(capture.profile().as_str())
            .unwrap_or_else(|_| panic!("profile"));
        let mut route = crate::TerminalRouteCapabilities::unavailable_for(7);
        route.graphics.images = evidence();
        let transfer = crate::TransferCapabilities::from_observations(
            crate::TransferRouteEvidence::new(route_kind, evidence()),
            &[crate::TransferCapabilityObservation::new(
                crate::TransferMedia::Direct,
                evidence(),
                crate::TransferReplyExpectation::None,
                crate::TransferLimits::default_for(crate::TransferMedia::Direct),
            )],
        );
        let context = KittyAnimationCapabilityContext::new(
            generation,
            profile,
            crate::GraphicsCapabilityProfile::partial(7),
            route,
            transfer,
            Some(capture),
        )
        .unwrap_or_else(|_| panic!("capability context"));
        (CompositionCapabilities::media_only(7), context)
    }

    fn request(frame: u32, final_frame: bool) -> AnimationFrameRequest {
        let handle = crate::AnimationHandle::new_for_test(1, 1, 7)
            .unwrap_or_else(|| panic!("animation handle"));
        AnimationFrameRequest {
            handle,
            frame: crate::AnimationFrame::new(frame),
            time: crate::AnimationTime::from_micros(1),
            final_frame,
        }
    }

    fn image() -> KittyFrameResource {
        KittyFrameResource { id: 9, generation: 1, width: 4, height: 4, rgba: vec![0; 64] }
    }

    fn options(route: TransferRoute) -> AnimationPlaybackOptions {
        AnimationPlaybackOptions::new(route, StyleMotionKind::Functional)
    }

    #[test]
    fn policy_table_fails_closed_before_capability_lookup() {
        let unknown = CompositionCapabilities::unknown(7);
        let forced = AnimationPlaybackPolicy::evaluate(
            &unknown,
            None,
            options(TransferRoute::Local).force_cells(),
        );
        assert_eq!(forced.mode, AnimationPlaybackMode::Cell);
        assert_eq!(forced.reason, AnimationPlaybackReason::ForcedCell);

        let hidden = AnimationPlaybackPolicy::evaluate(
            &unknown,
            None,
            options(TransferRoute::Local).hidden(),
        );
        assert_eq!(
            hidden,
            AnimationPlaybackDecision {
                mode: AnimationPlaybackMode::Idle,
                reason: AnimationPlaybackReason::Hidden
            }
        );
    }

    #[test]
    fn reduced_motion_selects_final_without_terminal_output() {
        let decision = AnimationPlaybackPolicy::from_capability(
            Ok(()),
            options(TransferRoute::Local).with_motion(MotionPolicy::Reduced),
        );
        assert_eq!(decision.mode, AnimationPlaybackMode::Final);
        assert_eq!(decision.reason, AnimationPlaybackReason::ReducedMotion);
    }

    #[test]
    fn remote_cache_is_the_only_terminal_controlled_path() {
        let cached = AnimationPlaybackPolicy::from_capability(
            Ok(()),
            options(TransferRoute::Ssh).with_cached_frames(),
        );
        assert_eq!(cached.mode, AnimationPlaybackMode::Terminal);
        let uncached =
            AnimationPlaybackPolicy::from_capability(Ok(()), options(TransferRoute::Ssh));
        assert_eq!(uncached.mode, AnimationPlaybackMode::Client);
        let local = AnimationPlaybackPolicy::from_capability(
            Ok(()),
            options(TransferRoute::Local).with_cached_frames(),
        );
        assert_eq!(local.mode, AnimationPlaybackMode::Client);
    }

    #[test]
    fn stale_and_contradictory_routes_are_cell_only() {
        let stale = AnimationPlaybackPolicy::from_capability(
            Err(AnimationFrameCapabilityReason::GenerationMismatch),
            options(TransferRoute::Ssh).with_cached_frames(),
        );
        assert!(stale.is_cell_fallback());
        let contradictory =
            AnimationPlaybackPolicy::from_capability(Ok(()), options(TransferRoute::Contradictory));
        assert_eq!(contradictory.reason, AnimationPlaybackReason::ContradictoryRoute);
    }

    #[test]
    fn cached_ssh_uses_terminal_controlled_playback_and_commits_transactionally() {
        let (capabilities, context) = capability_context(TransferRoute::Ssh);
        let generation =
            ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
        let bridge = KittyAnimationPlaybackBridge::for_generation(generation);
        let (candidate, frame) = bridge
            .prepare(
                &capabilities,
                Some(&context),
                &request(0, false),
                &image(),
                &KittyAnimationFrameInput::full(vec![0; 64]),
                b"cells",
                options(TransferRoute::Ssh).with_cached_frames(),
            )
            .unwrap_or_else(|_| panic!("terminal playback"));
        assert!(frame.decision().is_terminal_controlled());
        assert!(frame.is_animated());
        assert!(frame.envelope().as_bytes().windows(4).any(|window| window == b"a=a,"));
        assert!(frame.envelope().as_bytes().windows(3).any(|window| window == b"s=3"));
        let mut published = bridge;
        published.commit(candidate).unwrap_or_else(|_| panic!("commit"));
        assert_eq!(published.lowerer().residency_count(), 1);
    }

    #[test]
    fn forced_cells_retire_published_animation_and_route_change_drops_old_ids() {
        let (capabilities, context) = capability_context(TransferRoute::Local);
        let generation =
            ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
        let bridge = KittyAnimationPlaybackBridge::for_generation(generation);
        let (bridge, _) = bridge
            .prepare(
                &capabilities,
                Some(&context),
                &request(0, false),
                &image(),
                &KittyAnimationFrameInput::full(vec![0; 64]),
                b"cells",
                options(TransferRoute::Local),
            )
            .unwrap_or_else(|_| panic!("initial animation"));
        let (forced, fallback) = bridge
            .prepare(
                &capabilities,
                Some(&context),
                &request(0, false),
                &image(),
                &KittyAnimationFrameInput::full(vec![0; 64]),
                b"final-cells",
                options(TransferRoute::Local).force_cells(),
            )
            .unwrap_or_else(|_| panic!("forced cells"));
        assert!(fallback.is_cell_fallback());
        assert!(fallback.envelope().has_graphics());
        let mut bridge = bridge;
        bridge.commit(forced).unwrap_or_else(|_| panic!("fallback commit"));
        assert!(!bridge.has_state());

        let (next, transition) = bridge
            .prepare_route_transition(
                ProbeGeneration::new(8, "other-route").unwrap_or_else(|_| panic!("route")),
                b"route-cells",
            )
            .unwrap_or_else(|_| panic!("route transition"));
        assert_eq!(transition.as_bytes(), b"route-cells");
        assert!(!transition.has_graphics());
        assert!(!next.has_state());
    }
}
