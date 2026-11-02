//! Capability evidence and backend selection for renderer planning.

use std::fmt;

use crate::{PixelGeometry, PixelGeometryIdentity};

/// Capability state supplied by a terminal adapter.
///
/// An unknown state is deliberately different from an explicit rejection:
/// both disable the optional backend, but the distinction remains available
/// to diagnostics and deterministic fallback decisions.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererCapabilityState {
    /// The capability was proven for the supplied session generation.
    Supported,
    /// The capability was explicitly rejected for the supplied generation.
    Unsupported,
    /// No current proof is available.
    #[default]
    Unknown,
}

impl RendererCapabilityState {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Supported => "supported",
            Self::Unsupported => "unsupported",
            Self::Unknown => "unknown",
        }
    }

    /// Return whether this state proves support.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        matches!(self, Self::Supported)
    }

    /// Return whether no usable evidence is present.
    #[must_use]
    pub const fn is_unknown(self) -> bool {
        matches!(self, Self::Unknown)
    }
}

/// One generation-scoped renderer capability observation.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct RendererCapabilityEvidence {
    state: RendererCapabilityState,
    session_generation: u64,
}

impl RendererCapabilityEvidence {
    /// Construct evidence for one terminal session generation.
    #[must_use]
    pub const fn new(state: RendererCapabilityState, session_generation: u64) -> Self {
        Self { state, session_generation }
    }

    /// Construct unknown evidence for one generation.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        Self::new(RendererCapabilityState::Unknown, session_generation)
    }

    /// Construct supported evidence for one generation.
    #[must_use]
    pub const fn supported(session_generation: u64) -> Self {
        Self::new(RendererCapabilityState::Supported, session_generation)
    }

    /// Construct rejected evidence for one generation.
    #[must_use]
    pub const fn unsupported(session_generation: u64) -> Self {
        Self::new(RendererCapabilityState::Unsupported, session_generation)
    }

    /// Return the observed state.
    #[must_use]
    pub const fn state(self) -> RendererCapabilityState {
        self.state
    }

    /// Return the session generation owning this observation.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.session_generation
    }

    /// Return whether the observation belongs to `session_generation`.
    #[must_use]
    pub const fn is_current(self, session_generation: u64) -> bool {
        self.session_generation == session_generation
    }

    /// Return whether this observation can enable a backend for a generation.
    #[must_use]
    pub const fn enables_for(self, session_generation: u64) -> bool {
        self.is_current(session_generation) && self.state.is_supported()
    }
}

/// Independent static operations understood by the renderer-neutral Kitty
/// boundary.  A positive backend bit never infers any of these operations.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererCapabilityFeature {
    /// The backend accepts the RGBA resource format emitted by the engine.
    RgbaFormat,
    /// A bounded transfer can carry resource bytes to the route.
    Transfer,
    /// A resource identity can be transferred to the route.
    Resource,
    /// A resource can be placed on the route.
    Placement,
    /// Multiple ordered placements can coexist in one frame.
    StaticComposition,
    /// A source crop can be represented.
    Crop,
    /// A sub-cell destination offset can be represented.
    Offset,
    /// Signed placement z-order can be represented.
    ZOrder,
    /// Graphics can coexist with the retained native text layer.
    TextCoexistence,
    /// Placement/resource cleanup is supported.
    Cleanup,
}

impl RendererCapabilityFeature {
    /// Every feature in stable declaration order.
    pub const ALL: [Self; 10] = [
        Self::RgbaFormat,
        Self::Transfer,
        Self::Resource,
        Self::Placement,
        Self::StaticComposition,
        Self::Crop,
        Self::Offset,
        Self::ZOrder,
        Self::TextCoexistence,
        Self::Cleanup,
    ];

    /// Return the bounded diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RgbaFormat => "rgba-format",
            Self::Transfer => "transfer",
            Self::Resource => "resource",
            Self::Placement => "placement",
            Self::StaticComposition => "static-composition",
            Self::Crop => "crop",
            Self::Offset => "offset",
            Self::ZOrder => "z-order",
            Self::TextCoexistence => "text-coexistence",
            Self::Cleanup => "cleanup",
        }
    }

    const fn index(self) -> usize {
        match self {
            Self::RgbaFormat => 0,
            Self::Transfer => 1,
            Self::Resource => 2,
            Self::Placement => 3,
            Self::StaticComposition => 4,
            Self::Crop => 5,
            Self::Offset => 6,
            Self::ZOrder => 7,
            Self::TextCoexistence => 8,
            Self::Cleanup => 9,
        }
    }
}

/// Generation-scoped renderer capability vector for static graphics.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererCapabilityVector {
    features: [RendererCapabilityEvidence; RendererCapabilityFeature::ALL.len()],
}

impl RendererCapabilityVector {
    /// Construct an all-unknown vector for one session generation.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = RendererCapabilityEvidence::unknown(session_generation);
        Self { features: [unknown; RendererCapabilityFeature::ALL.len()] }
    }

    /// Construct an explicit all-supported static fixture for internal adapters.
    #[must_use]
    pub(crate) const fn supported(session_generation: u64) -> Self {
        let supported = RendererCapabilityEvidence::supported(session_generation);
        Self { features: [supported; RendererCapabilityFeature::ALL.len()] }
    }

    /// Return evidence for one independent feature.
    #[must_use]
    pub const fn evidence(self, feature: RendererCapabilityFeature) -> RendererCapabilityEvidence {
        self.features[feature.index()]
    }

    /// Return whether one feature is proven for the owning generation.
    #[must_use]
    pub const fn supports(
        self,
        feature: RendererCapabilityFeature,
        session_generation: u64,
    ) -> bool {
        self.evidence(feature).enables_for(session_generation)
    }

    /// Return a copy with one feature's evidence replaced.
    #[must_use]
    pub const fn with(
        mut self,
        feature: RendererCapabilityFeature,
        evidence: RendererCapabilityEvidence,
    ) -> Self {
        self.features[feature.index()] = evidence;
        self
    }

    /// Return whether the complete base static placement path is proven.
    #[must_use]
    pub const fn supports_base(self, session_generation: u64) -> bool {
        self.supports(RendererCapabilityFeature::RgbaFormat, session_generation)
            && self.supports(RendererCapabilityFeature::Transfer, session_generation)
            && self.supports(RendererCapabilityFeature::Resource, session_generation)
            && self.supports(RendererCapabilityFeature::Placement, session_generation)
    }
}

/// Renderer capabilities relevant to this engine-side backend boundary.
///
/// Cell output is always available. Kitty and media output require positive,
/// generation-matched evidence supplied by the terminal/session owner. This
/// small value is intentionally convertible from the richer terminal ledger
/// without making the engine depend on terminal protocol types.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererCapabilities {
    session_generation: u64,
    kitty: RendererCapabilityEvidence,
    kitty_profile: RendererCapabilityVector,
    media: RendererCapabilityEvidence,
    geometry: Option<PixelGeometryIdentity>,
}

impl RendererCapabilities {
    /// Construct capabilities with optional backends unknown.
    #[must_use]
    pub const fn new(session_generation: u64) -> Self {
        Self {
            session_generation,
            kitty: RendererCapabilityEvidence::unknown(session_generation),
            kitty_profile: RendererCapabilityVector::unknown(session_generation),
            media: RendererCapabilityEvidence::unknown(session_generation),
            geometry: None,
        }
    }

    /// Construct cell-only capabilities for one session generation.
    #[must_use]
    pub const fn cell_only(session_generation: u64) -> Self {
        Self::new(session_generation)
    }

    /// Construct the accepted Kitty-only capability profile.
    #[must_use]
    pub const fn kitty_only(session_generation: u64) -> Self {
        Self::new(session_generation)
            .with_kitty(RendererCapabilityEvidence::supported(session_generation))
    }

    /// Construct Kitty-only capabilities bound to one projected geometry.
    #[must_use]
    pub fn for_geometry(geometry: &PixelGeometry) -> Self {
        Self::new(geometry.identity().generation().session())
            .with_geometry_identity(geometry.identity())
    }

    /// Attach Kitty evidence without changing the owning generation.
    #[must_use]
    pub const fn with_kitty(mut self, evidence: RendererCapabilityEvidence) -> Self {
        self.kitty = evidence;
        self
    }

    /// Attach the independent static Kitty feature vector.
    #[must_use]
    pub const fn with_kitty_profile(mut self, profile: RendererCapabilityVector) -> Self {
        self.kitty_profile = profile;
        self
    }

    /// Attach media evidence without changing the owning generation.
    #[must_use]
    pub const fn with_media(mut self, evidence: RendererCapabilityEvidence) -> Self {
        self.media = evidence;
        self
    }

    /// Bind optional backend evidence to the complete projected geometry.
    #[must_use]
    pub fn with_geometry_identity(mut self, identity: PixelGeometryIdentity) -> Self {
        self.geometry = Some(identity);
        self
    }

    /// Return the complete geometry identity paired with capability evidence.
    #[must_use]
    pub fn geometry_identity(&self) -> Option<&PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    /// Return the session generation for all current evidence.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return Kitty evidence.
    #[must_use]
    pub const fn kitty(&self) -> RendererCapabilityEvidence {
        self.kitty
    }

    /// Return the independent static Kitty feature vector.
    #[must_use]
    pub const fn kitty_profile(&self) -> RendererCapabilityVector {
        self.kitty_profile
    }

    /// Return media evidence.
    #[must_use]
    pub const fn media(&self) -> RendererCapabilityEvidence {
        self.media
    }

    /// Return evidence for an optional backend.
    #[must_use]
    pub const fn evidence(
        &self,
        backend: RendererBackendKind,
    ) -> Option<RendererCapabilityEvidence> {
        match backend {
            RendererBackendKind::Cell => None,
            RendererBackendKind::KittyGraphics => Some(self.kitty),
            RendererBackendKind::Media => Some(self.media),
        }
    }

    /// Return whether this backend is enabled by current positive evidence.
    #[must_use]
    pub const fn supports(&self, backend: RendererBackendKind) -> bool {
        match backend {
            RendererBackendKind::Cell => true,
            RendererBackendKind::KittyGraphics => self.kitty.enables_for(self.session_generation),
            RendererBackendKind::Media => self.media.enables_for(self.session_generation),
        }
    }
}

/// Backend artifact selected by the engine-side lowering interface.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererBackendKind {
    /// Native cell operations and cell resources.
    Cell,
    /// The accepted Kitty Graphics Protocol lowering boundary.
    KittyGraphics,
    /// A reduced static-media lowering boundary.
    Media,
}

impl RendererBackendKind {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cell => "cell",
            Self::KittyGraphics => "kitty",
            Self::Media => "media",
        }
    }

    /// Return whether this backend requires optional capability evidence.
    #[must_use]
    pub const fn requires_capability(self) -> bool {
        !matches!(self, Self::Cell)
    }
}

impl fmt::Display for RendererBackendKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Result of selecting a requested backend against current evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererSelection {
    /// The requested backend is enabled and retained.
    Native(RendererBackendKind),
    /// The requested backend was reduced to cell output.
    Fallback {
        /// Backend originally requested by the caller.
        requested: RendererBackendKind,
        /// Safe backend selected by the engine.
        selected: RendererBackendKind,
        /// Stable reason for the reduction.
        reason: RendererFallbackReason,
    },
}

impl RendererSelection {
    /// Return the requested backend.
    #[must_use]
    pub const fn requested(self) -> RendererBackendKind {
        match self {
            Self::Native(backend) => backend,
            Self::Fallback { requested, .. } => requested,
        }
    }

    /// Return the selected backend.
    #[must_use]
    pub const fn selected(self) -> RendererBackendKind {
        match self {
            Self::Native(backend) => backend,
            Self::Fallback { selected, .. } => selected,
        }
    }

    /// Return the fallback reason, if selection was reduced.
    #[must_use]
    pub const fn fallback_reason(self) -> Option<RendererFallbackReason> {
        match self {
            Self::Native(_) => None,
            Self::Fallback { reason, .. } => Some(reason),
        }
    }

    /// Return whether selection was reduced from the requested backend.
    #[must_use]
    pub const fn is_fallback(self) -> bool {
        matches!(self, Self::Fallback { .. })
    }
}

/// Stable reasons for backend or node fallback.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererFallbackReason {
    /// Optional capability evidence was not supplied.
    CapabilityUnknown,
    /// Optional capability evidence explicitly rejected the backend.
    CapabilityUnsupported,
    /// Evidence belongs to another session generation.
    StaleCapability,
    /// The graphics planner retained a structured cell-only fallback.
    GraphicsPlanFallback,
    /// No projected geometry identity was supplied for the optional backend.
    MissingGeometry,
    /// The session generation differs from the graphics geometry.
    StaleSession,
    /// The route generation differs from the graphics geometry.
    StaleRoute,
    /// The resize generation differs from the graphics geometry.
    StaleResize,
    /// Layout or pixel dimensions differ from the graphics geometry.
    StaleGeometry,
    /// The node's cell representation is intentionally approximate.
    CellApproximation,
    /// The node is an image without a graphics placement.
    MissingGraphicsPlacement,
    /// Promotion analysis explicitly retained the cell fallback.
    PromotionFallback,
}

impl RendererFallbackReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CapabilityUnknown => "capability_unknown",
            Self::CapabilityUnsupported => "capability_unsupported",
            Self::StaleCapability => "stale_capability",
            Self::GraphicsPlanFallback => "graphics_plan_fallback",
            Self::MissingGeometry => "missing_geometry",
            Self::StaleSession => "stale_session",
            Self::StaleRoute => "stale_route",
            Self::StaleResize => "stale_resize",
            Self::StaleGeometry => "stale_geometry",
            Self::CellApproximation => "cell_approximation",
            Self::MissingGraphicsPlacement => "missing_graphics_placement",
            Self::PromotionFallback => "promotion_fallback",
        }
    }
}

/// Explicit reasons why one paint node has no selected-backend artifact.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererUnsupportedReason {
    /// A custom node has no portable cell representation and its optional
    /// capability is not available to this engine plan.
    CustomPaint,
    /// The node's image cannot be represented by cells alone.
    Image,
    /// A blurred or spread shadow cannot be represented by cells exactly.
    BlurredShadow,
    /// A transform cannot be represented by native cells.
    Transform,
    /// A non-opaque group cannot be represented by native cells exactly.
    Opacity,
    /// The node is fully clipped away.
    EmptyClip,
    /// Native text remains protected from an incompatible graphics subset.
    ProtectedNativeText,
    /// A rounded border ring; cells draw borders with box-drawing glyphs.
    RoundedStroke,
    /// Graphics metadata did not provide a placement for this node.
    MissingGraphicsPlacement,
}

impl RendererUnsupportedReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CustomPaint => "custom_paint",
            Self::Image => "image",
            Self::BlurredShadow => "blurred_shadow",
            Self::Transform => "transform",
            Self::Opacity => "opacity",
            Self::EmptyClip => "empty_clip",
            Self::ProtectedNativeText => "protected_native_text",
            Self::RoundedStroke => "rounded_stroke",
            Self::MissingGraphicsPlacement => "missing_graphics_placement",
        }
    }
}
