use core::fmt;

use sytui_engine::{MotionPolicy, StyleMotionKind, StyleRouteKind};

use crate::{
    AnimationFrameCapabilityReason, AnimationLoop, GraphicsContentHash, KittyAnimationFrameResult,
    KittyFrameEnvelope, KittyFrameResource, ProbeGeneration, TransferRoute,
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
    /// The cache loop semantics cannot be represented by Kitty's normal loop.
    LoopIncompatible,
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
            Self::LoopIncompatible => "loop-incompatible",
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

/// Evidence that a complete animation cache is bound to one current request.
///
/// Terminal-controlled playback is only eligible when the cache belongs to
/// the exact scheduler handle, full probe generation, image generation,
/// expected frame count, and loop mode that will be rendered.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnimationPlaybackCacheEvidence {
    handle: crate::AnimationHandle,
    generation: ProbeGeneration,
    image_id: u64,
    image_generation: u64,
    image_width: u32,
    image_height: u32,
    image_hash: Option<GraphicsContentHash>,
    expected_frame_count: u32,
    loop_mode: AnimationLoop,
}

impl AnimationPlaybackCacheEvidence {
    /// Construct cache evidence for one complete animation request.
    #[must_use]
    pub const fn new(
        handle: crate::AnimationHandle,
        generation: ProbeGeneration,
        image_id: u64,
        image_generation: u64,
        expected_frame_count: u32,
        loop_mode: AnimationLoop,
    ) -> Self {
        Self {
            handle,
            generation,
            image_id,
            image_generation,
            image_width: 0,
            image_height: 0,
            image_hash: None,
            expected_frame_count,
            loop_mode,
        }
    }

    /// Construct cache evidence bound to the complete immutable image input.
    #[must_use]
    pub fn for_image(
        handle: crate::AnimationHandle,
        generation: ProbeGeneration,
        image: &KittyFrameResource,
        expected_frame_count: u32,
        loop_mode: AnimationLoop,
    ) -> Self {
        Self {
            handle,
            generation,
            image_id: image.id,
            image_generation: image.generation,
            image_width: image.width,
            image_height: image.height,
            image_hash: Some(GraphicsContentHash::from_bytes(&image.rgba)),
            expected_frame_count,
            loop_mode,
        }
    }

    /// Return the scheduler handle bound to this cache.
    #[must_use]
    pub const fn handle(&self) -> crate::AnimationHandle {
        self.handle
    }

    /// Return the complete session/route generation bound to this cache.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the application image identity.
    #[must_use]
    pub const fn image_id(&self) -> u64 {
        self.image_id
    }

    /// Return the application image generation.
    #[must_use]
    pub const fn image_generation(&self) -> u64 {
        self.image_generation
    }

    /// Return the bound image dimensions, when complete image evidence exists.
    #[must_use]
    pub const fn image_dimensions(&self) -> Option<(u32, u32)> {
        match self.image_hash {
            Some(_) => Some((self.image_width, self.image_height)),
            None => None,
        }
    }

    /// Return the bound complete-image digest, when present.
    #[must_use]
    pub const fn image_hash(&self) -> Option<GraphicsContentHash> {
        self.image_hash
    }

    /// Return the expected complete frame count.
    #[must_use]
    pub const fn expected_frame_count(&self) -> u32 {
        self.expected_frame_count
    }

    /// Return the loop mode proven by the cache.
    #[must_use]
    pub const fn loop_mode(&self) -> AnimationLoop {
        self.loop_mode
    }
}

/// Compatibility spelling for cache evidence at the animation boundary.
pub type AnimationCacheEvidence = AnimationPlaybackCacheEvidence;

/// Inputs to the playback policy.  All fields are explicit so an omitted or
/// contradictory observation cannot accidentally enable terminal output.
#[derive(Clone, Debug, Eq, PartialEq)]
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
    /// Explicit cache evidence bound to the current scheduler/image request.
    pub cache: Option<AnimationPlaybackCacheEvidence>,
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
            cache: None,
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
            cache: None,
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

    /// Attach explicit cache evidence for terminal playback.
    #[must_use]
    pub fn with_cache_evidence(mut self, cache: AnimationPlaybackCacheEvidence) -> Self {
        self.cache = Some(cache);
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

/// Result of preparing one scheduler request for terminal output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationPlaybackFrame {
    envelope: KittyFrameEnvelope,
    decision: AnimationPlaybackDecision,
    animation: Option<KittyAnimationFrameResult>,
}

impl KittyAnimationPlaybackFrame {
    pub(super) fn new(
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
