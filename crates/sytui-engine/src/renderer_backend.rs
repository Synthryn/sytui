//! Renderer-backend planning at the immutable engine boundary.
//!
//! This module intentionally stops before terminal protocols. It turns one
//! validated [`PaintIR`] and one current [`GraphicsFramePlan`] into an
//! inspectable cell-plus-graphics plan. Terminal ids and escape bytes belong
//! to the adapter that consumes the plan.

use std::fmt;

use crate::cell_lowering::{
    CellLoweredNode, CellLoweredOperation, CellLoweringError, CellLoweringErrorKind,
    CellOmissionReason,
};
use crate::custom_paint::CustomPaintCellFallback;
use crate::style_ir::CellOpacityFallback;
use crate::{
    CompositeClip, GraphicsBudget, GraphicsBudgetError, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, GraphicsFramePlanErrorKind, NativeTextPolicy, PaintColor, PaintIR,
    PaintNodeKind, PaintPoint, PaintRect, PaintResourceRef, PixelGeometry, PixelGeometryIdentity,
    StackingMetadata,
};

/// Maximum paint-node results retained by one backend plan.
pub const MAX_RENDERER_NODE_RESULTS: usize = crate::MAX_PAINT_NODES;
/// Maximum immutable resource requests retained by one backend plan.
pub const MAX_RENDERER_RESOURCE_REQUESTS: usize = crate::MAX_PAINT_RESOURCES;
/// Maximum placement commands retained by one backend plan.
pub const MAX_RENDERER_PLACEMENT_COMMANDS: usize = crate::MAX_GRAPHICS_FRAME_PLACEMENTS;
/// Maximum explicit fallback records retained by one backend plan.
pub const MAX_RENDERER_FALLBACKS: usize = MAX_RENDERER_NODE_RESULTS.saturating_add(1);

const RENDERER_ENCODED_FRAME_OVERHEAD: usize = 256;
const RENDERER_ENCODED_NODE_OVERHEAD: usize = 64;
const RENDERER_ENCODED_RESOURCE_OVERHEAD: usize = 128;
const RENDERER_ENCODED_PLACEMENT_OVERHEAD: usize = 128;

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
            Self::MissingGraphicsPlacement => "missing_graphics_placement",
        }
    }
}

/// Cell fallback classification retained in an inspectable cell artifact.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum CellFallbackReason {
    /// A custom node has no portable cell representation.
    CustomPaint,
    /// Image data has no native cell representation.
    Image,
    /// A blurred or spread shadow is omitted.
    BlurredShadow,
    /// A non-identity transform is omitted.
    Transform,
    /// A non-opaque group is omitted.
    Opacity,
    /// A clip has no visible intersection.
    EmptyClip,
    /// A protected native-text context owns the exact cell output.
    ProtectedNativeText,
}

impl CellFallbackReason {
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
        }
    }
}

/// Alpha treatment required by a cell operation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CellAlpha {
    /// The operation is opaque.
    Opaque,
    /// The operation must be preblended against the cell backdrop.
    Preblend(u8),
}

/// Cell operation retained in a backend plan.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CellOperation {
    /// Existing native cell content.
    NativeCell { resource: PaintResourceRef },
    /// Native text content and its policy.
    NativeText { resource: PaintResourceRef, policy: NativeTextPolicy },
    /// Solid or rounded cell paint.
    Solid { color: PaintColor, alpha: CellAlpha, radius: Option<u32> },
    /// First-stop gradient cell approximation.
    GradientSolid { color: PaintColor, alpha: CellAlpha },
    /// Hard-shadow cell approximation.
    HardShadow { offset: PaintPoint, color: PaintColor, alpha: CellAlpha },
    /// Typed custom paint cell fallback.
    CustomFallback { fallback: CustomPaintCellFallback },
    /// Rectangular or rounded structural clip.
    Clip { rounded: bool },
    /// Structural node with no additional cell operation.
    Structural,
    /// Explicitly omitted operation and reason.
    Omitted { reason: CellFallbackReason },
}

/// One canonical paint node represented in the cell artifact.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellNodeArtifact {
    source_order: usize,
    kind: PaintNodeKind,
    bounds: PaintRect,
    stacking: StackingMetadata,
    clip: Option<CompositeClip>,
    visible: bool,
    operation: CellOperation,
}

impl CellNodeArtifact {
    /// Return the canonical preorder source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the source node kind.
    #[must_use]
    pub const fn kind(&self) -> PaintNodeKind {
        self.kind
    }

    /// Return the unchanged source bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the source stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        self.stacking
    }

    /// Return the conservative cell clip, if one is inherited.
    #[must_use]
    pub const fn clip(&self) -> Option<CompositeClip> {
        self.clip
    }

    /// Return whether the node has visible cell geometry.
    #[must_use]
    pub const fn is_visible(&self) -> bool {
        self.visible
    }

    /// Return the explicit cell operation.
    #[must_use]
    pub const fn operation(&self) -> &CellOperation {
        &self.operation
    }
}

/// Complete cell artifact retained beside optional graphics output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellArtifact {
    nodes: Vec<CellNodeArtifact>,
    paint_order: Vec<usize>,
}

impl CellArtifact {
    /// Return nodes in canonical preorder.
    #[must_use]
    pub fn nodes(&self) -> &[CellNodeArtifact] {
        &self.nodes
    }

    /// Return canonical source orders in resolved cell paint order.
    #[must_use]
    pub fn paint_order(&self) -> &[usize] {
        &self.paint_order
    }

    /// Return whether no cell nodes were admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return whether the artifact contains no omitted cell operations.
    #[must_use]
    pub fn is_fully_represented(&self) -> bool {
        self.nodes.iter().all(|node| !matches!(node.operation(), CellOperation::Omitted { .. }))
    }

    /// Return all explicitly omitted cell nodes in source order.
    pub fn omissions(&self) -> impl Iterator<Item = &CellNodeArtifact> {
        self.nodes.iter().filter(|node| matches!(node.operation(), CellOperation::Omitted { .. }))
    }

    fn validate(&self) -> Result<(), RendererBackendError> {
        if self.nodes.len() > MAX_RENDERER_NODE_RESULTS
            || self.paint_order.len() != self.nodes.len()
        {
            return Err(RendererBackendError::limit(
                "cell artifact exceeds its node or paint-order bound",
            ));
        }
        for (index, node) in self.nodes.iter().enumerate() {
            if self.nodes[..index].iter().any(|current| current.source_order == node.source_order) {
                return Err(RendererBackendError::invalid(
                    "cell artifact source orders must be unique",
                ));
            }
            if !self.paint_order.contains(&node.source_order) {
                return Err(RendererBackendError::invalid(
                    "cell artifact paint order is missing a source order",
                ));
            }
        }
        if self
            .paint_order
            .iter()
            .any(|source_order| !self.nodes.iter().any(|node| node.source_order == *source_order))
        {
            return Err(RendererBackendError::invalid(
                "cell artifact paint order references an unknown source order",
            ));
        }
        Ok(())
    }
}

/// Resource class requested by one selected renderer artifact.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererResourceClass {
    /// A native cell or native text resource.
    Cell,
    /// An immutable RGBA graphics resource.
    Graphics,
}

/// Immutable resource request passed to a backend adapter.
///
/// The identity is an application/engine [`PaintResourceRef`]. Terminal image
/// ids are deliberately absent and are allocated only by the terminal owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererResourceRequest {
    resource: PaintResourceRef,
    class: RendererResourceClass,
    dimensions: Option<(u32, u32)>,
}

impl RendererResourceRequest {
    /// Return the renderer-neutral resource identity.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.resource
    }

    /// Return the artifact class requiring the resource.
    #[must_use]
    pub const fn class(self) -> RendererResourceClass {
        self.class
    }

    /// Return RGBA dimensions for graphics resources.
    #[must_use]
    pub const fn dimensions(self) -> Option<(u32, u32)> {
        self.dimensions
    }
}

/// Renderer-neutral placement command.
///
/// `id` is the stable application placement identity. No command contains a
/// terminal protocol id; the adapter maps these commands to its own ids.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererPlacementCommand {
    /// Display or replace one immutable placement.
    Place { placement: GraphicsFramePlacement },
    /// Retire one previously emitted application placement.
    Retire {
        /// Stable application placement identity.
        id: u64,
        /// Resource associated with the application placement.
        resource: PaintResourceRef,
        /// Canonical source-order tie breaker.
        source_order: usize,
    },
}

impl RendererPlacementCommand {
    /// Return the stable application placement identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        match self {
            Self::Place { placement } => placement.id(),
            Self::Retire { id, .. } => id,
        }
    }

    /// Return the referenced resource, if this command carries one.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        match self {
            Self::Place { placement } => placement.resource(),
            Self::Retire { resource, .. } => resource,
        }
    }

    /// Return whether the command emits visible placement output.
    #[must_use]
    pub const fn is_place(self) -> bool {
        matches!(self, Self::Place { .. })
    }
}

/// Outcome for one canonical paint node under the selected backend.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererNodeOutcome {
    /// The node remains on the cell artifact.
    Cell,
    /// The node is represented by a selected graphics artifact.
    Graphics,
    /// The requested node lowering was reduced to another artifact.
    Fallback {
        /// Safe artifact owning the output.
        target: RendererBackendKind,
        /// Stable reduction reason.
        reason: RendererFallbackReason,
    },
    /// No artifact can represent the requested node under this selection.
    Unsupported { reason: RendererUnsupportedReason },
}

/// Inspectable lowering result for one canonical paint node.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererNodeResult {
    source_order: usize,
    kind: PaintNodeKind,
    outcome: RendererNodeOutcome,
}

impl RendererNodeResult {
    /// Return the canonical preorder source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the source node kind.
    #[must_use]
    pub const fn kind(self) -> PaintNodeKind {
        self.kind
    }

    /// Return the selected artifact outcome.
    #[must_use]
    pub const fn outcome(self) -> RendererNodeOutcome {
        self.outcome
    }
}

/// Explicit backend or node fallback record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererFallback {
    source_order: Option<usize>,
    node_kind: Option<PaintNodeKind>,
    from: RendererBackendKind,
    target: RendererBackendKind,
    reason: RendererFallbackReason,
}

impl RendererFallback {
    /// Return the affected source order, or `None` for a whole-frame fallback.
    #[must_use]
    pub const fn source_order(self) -> Option<usize> {
        self.source_order
    }

    /// Return the affected node kind, if this is a node fallback.
    #[must_use]
    pub const fn node_kind(self) -> Option<PaintNodeKind> {
        self.node_kind
    }

    /// Return the artifact that could not be used.
    #[must_use]
    pub const fn from(self) -> RendererBackendKind {
        self.from
    }

    /// Return the safe artifact selected instead.
    #[must_use]
    pub const fn target(self) -> RendererBackendKind {
        self.target
    }

    /// Return the stable fallback reason.
    #[must_use]
    pub const fn reason(self) -> RendererFallbackReason {
        self.reason
    }
}

/// Input borrowed immutably while one backend plan is built.
#[derive(Clone, Copy, Debug)]
pub struct RendererInput<'a> {
    paint: &'a PaintIR,
    graphics: &'a GraphicsFramePlan,
    capabilities: &'a RendererCapabilities,
}

impl<'a> RendererInput<'a> {
    /// Construct one immutable backend input view.
    #[must_use]
    pub const fn new(
        paint: &'a PaintIR,
        graphics: &'a GraphicsFramePlan,
        capabilities: &'a RendererCapabilities,
    ) -> Self {
        Self { paint, graphics, capabilities }
    }

    /// Return the canonical paint IR.
    #[must_use]
    pub const fn paint(self) -> &'a PaintIR {
        self.paint
    }

    /// Return the retained renderer-neutral graphics plan.
    #[must_use]
    pub const fn graphics(self) -> &'a GraphicsFramePlan {
        self.graphics
    }

    /// Return current capability evidence.
    #[must_use]
    pub const fn capabilities(self) -> &'a RendererCapabilities {
        self.capabilities
    }
}

/// Complete immutable cell-plus-graphics backend plan for one frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererBackendPlan {
    revision: u64,
    paint_identity: u64,
    budget: GraphicsBudget,
    geometry: Option<PixelGeometryIdentity>,
    cell_only_fallback: Option<GraphicsFramePlanError>,
    selection: RendererSelection,
    cell: CellArtifact,
    resource_requests: Vec<RendererResourceRequest>,
    placement_commands: Vec<RendererPlacementCommand>,
    node_results: Vec<RendererNodeResult>,
    fallbacks: Vec<RendererFallback>,
}

impl RendererBackendPlan {
    pub(crate) const fn paint_identity(&self) -> u64 {
        self.paint_identity
    }

    /// Return the engine revision retained by the graphics input.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the graphics budget admitted with this plan.
    #[must_use]
    pub const fn budget(&self) -> GraphicsBudget {
        self.budget
    }

    /// Return the full session/route/resize and pixel geometry identity used
    /// to admit this plan.
    #[must_use]
    pub fn geometry_identity(&self) -> Option<&PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    /// Return the structured graphics admission fallback, if one was retained.
    #[must_use]
    pub const fn fallback_error(&self) -> Option<&GraphicsFramePlanError> {
        self.cell_only_fallback.as_ref()
    }

    /// Return whether this plan intentionally carries a cell-only fallback.
    #[must_use]
    pub const fn is_cell_only_fallback(&self) -> bool {
        self.cell_only_fallback.is_some()
    }

    /// Return whether the adapter must retire any graphics state before
    /// publishing the cell artifact.
    #[must_use]
    pub const fn requires_graphics_cleanup(&self) -> bool {
        matches!(self.selected_backend(), RendererBackendKind::Cell)
            && (self.is_cell_only_fallback() || self.selection.is_fallback())
    }

    /// Compatibility spelling for [`Self::requires_graphics_cleanup`].
    #[must_use]
    pub const fn needs_graphics_cleanup(&self) -> bool {
        self.requires_graphics_cleanup()
    }

    /// Return backend selection and any frame-level fallback.
    #[must_use]
    pub const fn selection(&self) -> RendererSelection {
        self.selection
    }

    /// Return the originally requested backend.
    #[must_use]
    pub const fn requested_backend(&self) -> RendererBackendKind {
        self.selection.requested()
    }

    /// Return the backend selected for this frame.
    #[must_use]
    pub const fn selected_backend(&self) -> RendererBackendKind {
        self.selection.selected()
    }

    /// Return whether the requested backend was reduced.
    #[must_use]
    pub const fn is_fallback(&self) -> bool {
        self.selection.is_fallback()
    }

    /// Return the complete cell artifact retained for this frame.
    #[must_use]
    pub const fn cell(&self) -> &CellArtifact {
        &self.cell
    }

    /// Return immutable resource requests in canonical source order.
    #[must_use]
    pub fn resource_requests(&self) -> &[RendererResourceRequest] {
        &self.resource_requests
    }

    /// Return placement commands in canonical source order.
    #[must_use]
    pub fn placement_commands(&self) -> &[RendererPlacementCommand] {
        &self.placement_commands
    }

    /// Return one result for every canonical paint node.
    #[must_use]
    pub fn node_results(&self) -> &[RendererNodeResult] {
        &self.node_results
    }

    /// Return explicit frame and node fallback records.
    #[must_use]
    pub fn fallbacks(&self) -> &[RendererFallback] {
        &self.fallbacks
    }

    /// Look up one node result by canonical source order.
    #[must_use]
    pub fn node_result(&self, source_order: usize) -> Option<RendererNodeResult> {
        self.node_results.iter().find(|node| node.source_order == source_order).copied()
    }

    /// Validate the plan without mutating its source scene.
    ///
    /// # Errors
    ///
    /// Returns an error when collection bounds or immutable identities are
    /// inconsistent.
    pub fn validate(&self) -> Result<(), RendererBackendError> {
        self.budget.validate().map_err(RendererBackendError::budget)?;
        self.cell.validate()?;
        if self.selected_backend().requires_capability() && self.geometry.is_none() {
            return Err(RendererBackendError::stale(
                "optional renderer plan is missing its geometry identity",
            ));
        }
        if let Some(error) = &self.cell_only_fallback {
            if error.kind() != GraphicsFramePlanErrorKind::LimitExceeded
                || self.selected_backend() != RendererBackendKind::Cell
                || self.placement_commands.iter().any(|command| command.is_place())
                || self
                    .resource_requests
                    .iter()
                    .any(|request| request.class() == RendererResourceClass::Graphics)
            {
                return Err(RendererBackendError::invalid(
                    "cell-only renderer fallback contains graphics output",
                ));
            }
        }
        if self.resource_requests.len() > MAX_RENDERER_RESOURCE_REQUESTS
            || self.placement_commands.len() > MAX_RENDERER_PLACEMENT_COMMANDS
            || self.node_results.len() > MAX_RENDERER_NODE_RESULTS
            || self.fallbacks.len() > MAX_RENDERER_FALLBACKS
        {
            return Err(RendererBackendError::limit(
                "renderer backend plan exceeds a bounded collection limit",
            ));
        }
        for (index, request) in self.resource_requests.iter().enumerate() {
            if self.resource_requests[..index].iter().any(|current| current == request) {
                return Err(RendererBackendError::invalid(
                    "renderer resource requests must be unique",
                ));
            }
        }
        for (index, node) in self.node_results.iter().enumerate() {
            if self.node_results[..index]
                .iter()
                .any(|current| current.source_order == node.source_order)
            {
                return Err(RendererBackendError::invalid(
                    "renderer node source orders must be unique",
                ));
            }
        }
        for command in &self.placement_commands {
            if command.id() == 0 {
                return Err(RendererBackendError::invalid(
                    "renderer placement ids must be non-zero",
                ));
            }
            if command.is_place()
                && !self.resource_requests.iter().any(|request| {
                    request.resource() == command.resource()
                        && request.class() == RendererResourceClass::Graphics
                })
            {
                return Err(RendererBackendError::stale(
                    "renderer placement has no graphics resource request",
                ));
            }
        }
        let graphics_resources = self
            .resource_requests
            .iter()
            .filter(|request| request.class() == RendererResourceClass::Graphics)
            .count();
        self.budget.check_resources(graphics_resources).map_err(RendererBackendError::budget)?;
        self.budget
            .check_placements(self.placement_commands.len())
            .map_err(RendererBackendError::budget)?;
        Ok(())
    }

    /// Return a conservative upper bound for one protocol encoding.
    ///
    /// The estimate includes worst-case base64 expansion for every requested
    /// RGBA resource plus bounded command metadata. It intentionally errs high
    /// so a protocol adapter cannot begin an encoding that the admitted budget
    /// cannot retain.
    ///
    /// # Errors
    ///
    /// Returns an error when checked size arithmetic overflows.
    pub fn conservative_encoded_size(&self) -> Result<usize, RendererBackendError> {
        conservative_encoded_size(self)
    }

    /// Preflight the conservative encoded-size bound against this plan's
    /// admitted graphics budget.
    ///
    /// # Errors
    ///
    /// Returns a structured encoding error before an adapter allocates or
    /// frames bytes when the conservative bound exceeds the budget.
    pub fn preflight_encoded_size(&self) -> Result<usize, RendererEncodingError> {
        self.validate().map_err(RendererEncodingError::from)?;
        let estimate = self
            .conservative_encoded_size()
            .map_err(|error| RendererEncodingError::invalid_plan(error.to_string()))?;
        self.budget.check_encoded_bytes(estimate).map_err(RendererEncodingError::budget)?;
        Ok(estimate)
    }

    /// Verify actual adapter output against the selected backend and budget.
    ///
    /// # Errors
    ///
    /// Returns an error when the adapter returned bytes for another backend or
    /// exceeded this plan's admitted encoded-byte limit.
    pub fn verify_encoded_frame(
        &self,
        frame: &RendererEncodedFrame,
    ) -> Result<(), RendererEncodingError> {
        if frame.backend() != self.selected_backend() {
            return Err(RendererEncodingError::output_mismatch(
                self.selected_backend(),
                frame.backend(),
            ));
        }
        self.budget.check_encoded_bytes(frame.len()).map_err(RendererEncodingError::budget)
    }

    /// Encode this plan through a protocol-owned byte encoder.
    ///
    /// The engine defines only this neutral handoff. Concrete terminal escape
    /// sequences and terminal ids remain owned by the adapter.
    ///
    /// # Errors
    ///
    /// Returns the encoder's validation or protocol-boundary error.
    pub fn encode<E: RendererByteEncoder>(
        &self,
        encoder: &E,
    ) -> Result<RendererEncodedFrame, RendererEncodingError> {
        self.validate().map_err(RendererEncodingError::from)?;
        let upper_bound = encoder.conservative_encoded_size(self)?;
        self.budget.check_encoded_bytes(upper_bound).map_err(RendererEncodingError::budget)?;
        let frame = encoder.encode(self)?;
        self.verify_encoded_frame(&frame)?;
        Ok(frame)
    }
}

/// Classification for immutable backend planning failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererBackendErrorKind {
    /// Input paint or plan data is malformed.
    InvalidInput,
    /// A bounded collection cannot retain the requested output.
    LimitExceeded,
    /// An input identity or generation is stale.
    StaleInput,
    /// Existing cell lowering rejected the canonical paint.
    CellLowering,
}

/// Error returned before a backend plan can be published.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererBackendError {
    kind: RendererBackendErrorKind,
    message: String,
    budget: Option<crate::GraphicsBudgetLimit>,
    budget_error: Option<GraphicsBudgetError>,
}

impl RendererBackendError {
    fn invalid(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::InvalidInput,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::LimitExceeded,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    fn stale(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::StaleInput,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    fn cell_lowering(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::CellLowering,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    fn budget(error: GraphicsBudgetError) -> Self {
        Self {
            kind: RendererBackendErrorKind::LimitExceeded,
            message: error.to_string(),
            budget: error.limit(),
            budget_error: Some(error),
        }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> RendererBackendErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Return the exact graphics budget that rejected the value, if any.
    #[must_use]
    pub const fn budget_limit(&self) -> Option<crate::GraphicsBudgetLimit> {
        self.budget
    }

    /// Return the original structured graphics budget failure, if any.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        self.budget_error
    }
}

impl fmt::Display for RendererBackendError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RendererBackendError {}

impl From<GraphicsBudgetError> for RendererBackendError {
    fn from(error: GraphicsBudgetError) -> Self {
        Self::budget(error)
    }
}

impl From<GraphicsFramePlanError> for RendererBackendError {
    fn from(error: GraphicsFramePlanError) -> Self {
        if let Some(budget) = error.budget_error() {
            return Self::budget(budget);
        }
        match error.kind() {
            GraphicsFramePlanErrorKind::InvalidInput
            | GraphicsFramePlanErrorKind::ArithmeticOverflow => Self::invalid(error.message()),
            GraphicsFramePlanErrorKind::LimitExceeded => Self::limit(error.message()),
            GraphicsFramePlanErrorKind::StaleIdentity => Self::stale(error.message()),
        }
    }
}

/// Byte encoding failure classification kept independent from planning.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererEncodingErrorKind {
    /// The supplied plan is inconsistent.
    InvalidPlan,
    /// The encoder cannot represent the selected backend.
    UnsupportedBackend,
    /// Encoded output exceeded the admitted graphics budget.
    BudgetExceeded,
    /// The encoder returned output for a different selected backend.
    OutputMismatch,
}

/// Error returned by a protocol-owned renderer byte encoder.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererEncodingError {
    kind: RendererEncodingErrorKind,
    message: String,
    budget: Option<crate::GraphicsBudgetLimit>,
    budget_error: Option<GraphicsBudgetError>,
}

impl RendererEncodingError {
    /// Construct an invalid-plan error for a protocol adapter.
    #[must_use]
    pub fn invalid_plan(message: impl Into<String>) -> Self {
        Self {
            kind: RendererEncodingErrorKind::InvalidPlan,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    /// Construct an unsupported-backend error for a protocol adapter.
    #[must_use]
    pub fn unsupported_backend(backend: RendererBackendKind) -> Self {
        Self {
            kind: RendererEncodingErrorKind::UnsupportedBackend,
            message: format!("renderer backend {backend} is unsupported by this encoder"),
            budget: None,
            budget_error: None,
        }
    }

    /// Construct a budget error while retaining its exact limit category.
    #[must_use]
    pub fn budget(error: GraphicsBudgetError) -> Self {
        Self {
            kind: RendererEncodingErrorKind::BudgetExceeded,
            message: error.to_string(),
            budget: error.limit(),
            budget_error: Some(error),
        }
    }

    /// Construct an output/backend mismatch error.
    #[must_use]
    pub fn output_mismatch(expected: RendererBackendKind, actual: RendererBackendKind) -> Self {
        Self {
            kind: RendererEncodingErrorKind::OutputMismatch,
            message: format!(
                "renderer encoder returned {actual} output for selected {expected} backend"
            ),
            budget: None,
            budget_error: None,
        }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> RendererEncodingErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Return the exact graphics budget that rejected the output, if any.
    #[must_use]
    pub const fn budget_limit(&self) -> Option<crate::GraphicsBudgetLimit> {
        self.budget
    }

    /// Return the original structured graphics budget failure, if any.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        self.budget_error
    }
}

impl fmt::Display for RendererEncodingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RendererEncodingError {}

impl From<RendererBackendError> for RendererEncodingError {
    fn from(error: RendererBackendError) -> Self {
        if let Some(budget) = error.budget_error() {
            return Self::budget(budget);
        }
        Self::invalid_plan(error.message())
    }
}

impl From<GraphicsFramePlanError> for RendererEncodingError {
    fn from(error: GraphicsFramePlanError) -> Self {
        if let Some(budget) = error.budget_error() {
            return Self::budget(budget);
        }
        Self::invalid_plan(error.message())
    }
}

/// Encoded bytes returned by a protocol-owned adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererEncodedFrame {
    backend: RendererBackendKind,
    bytes: Vec<u8>,
}

impl RendererEncodedFrame {
    /// Construct and validate an encoded frame from borrowed bytes.
    ///
    /// # Errors
    ///
    /// Returns a budget error when the output exceeds `budget` or the budget
    /// itself is invalid.
    pub fn try_new(
        backend: RendererBackendKind,
        bytes: impl AsRef<[u8]>,
        budget: GraphicsBudget,
    ) -> Result<Self, RendererEncodingError> {
        let bytes = bytes.as_ref();
        budget.validate().map_err(RendererEncodingError::budget)?;
        budget.check_encoded_bytes(bytes.len()).map_err(RendererEncodingError::budget)?;
        Ok(Self { backend, bytes: bytes.to_vec() })
    }

    /// Construct and validate an encoded frame while taking ownership of its
    /// already-produced bytes.
    ///
    /// # Errors
    ///
    /// Returns a budget error when the output exceeds `budget` or the budget
    /// itself is invalid.
    pub fn try_from_vec(
        backend: RendererBackendKind,
        bytes: Vec<u8>,
        budget: GraphicsBudget,
    ) -> Result<Self, RendererEncodingError> {
        budget.validate().map_err(RendererEncodingError::budget)?;
        budget.check_encoded_bytes(bytes.len()).map_err(RendererEncodingError::budget)?;
        Ok(Self { backend, bytes })
    }

    /// Compatibility spelling for [`Self::try_new`].
    ///
    /// # Errors
    ///
    /// Returns a budget error when the output exceeds `budget`.
    pub fn try_from_bytes(
        backend: RendererBackendKind,
        bytes: &[u8],
        budget: GraphicsBudget,
    ) -> Result<Self, RendererEncodingError> {
        Self::try_new(backend, bytes, budget)
    }

    /// Return the backend represented by these bytes.
    #[must_use]
    pub const fn backend(&self) -> RendererBackendKind {
        self.backend
    }

    /// Return immutable encoded bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Return encoded byte length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether no bytes were emitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

/// Protocol-owned byte encoder boundary.
pub trait RendererByteEncoder {
    /// Return an encoder-owned conservative upper bound for this plan.
    ///
    /// The bound is checked against [`RendererBackendPlan::budget`] before
    /// [`Self::encode`] is called. A protocol adapter must include transfer,
    /// framing, and placement overhead in this value.
    ///
    /// # Errors
    ///
    /// Returns an error when the adapter cannot calculate a bounded estimate.
    fn conservative_encoded_size(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<usize, RendererEncodingError>;

    /// Encode one already validated neutral plan.
    ///
    /// # Errors
    ///
    /// Returns an error when the selected plan cannot be encoded by this
    /// protocol adapter.
    fn encode(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<RendererEncodedFrame, RendererEncodingError>;
}

/// Deterministic neutral encoder used by contract tests and inspectors.
///
/// This does not emit a terminal protocol. Its compact tagged bytes only
/// prove that planning and encoding are separate, repeatable stages.
#[derive(Clone, Copy, Debug, Default)]
pub struct DeterministicRendererEncoder;

impl RendererByteEncoder for DeterministicRendererEncoder {
    fn conservative_encoded_size(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<usize, RendererEncodingError> {
        plan.conservative_encoded_size()
            .map_err(|error| RendererEncodingError::invalid_plan(error.to_string()))
    }

    fn encode(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<RendererEncodedFrame, RendererEncodingError> {
        plan.preflight_encoded_size()?;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"sytui:");
        bytes.extend_from_slice(plan.selected_backend().as_str().as_bytes());
        bytes.extend_from_slice(b";nodes=");
        bytes.extend_from_slice(plan.node_results.len().to_string().as_bytes());
        bytes.extend_from_slice(b";resources=");
        bytes.extend_from_slice(plan.resource_requests.len().to_string().as_bytes());
        bytes.extend_from_slice(b";placements=");
        bytes.extend_from_slice(plan.placement_commands.len().to_string().as_bytes());
        for node in &plan.node_results {
            bytes.extend_from_slice(b";n:");
            bytes.extend_from_slice(node.source_order.to_string().as_bytes());
            bytes.push(b'=');
            bytes.extend_from_slice(paint_node_kind_code(node.kind).as_bytes());
        }
        RendererEncodedFrame::try_from_vec(plan.selected_backend(), bytes, plan.budget())
    }
}

/// Backend planning interface implemented by engine and test backends.
pub trait RendererBackend {
    /// Return the backend requested by this implementation.
    fn kind(&self) -> RendererBackendKind;

    /// Build one immutable cell-plus-graphics plan.
    ///
    /// # Errors
    ///
    /// Returns an error when the canonical paint or retained graphics input
    /// violates the bounded backend contract.
    fn plan(&self, input: &RendererInput<'_>) -> Result<RendererBackendPlan, RendererBackendError> {
        plan_renderer_backend(self.kind(), input)
    }
}

/// Native cell backend.
#[derive(Clone, Copy, Debug, Default)]
pub struct CellBackend;

impl RendererBackend for CellBackend {
    fn kind(&self) -> RendererBackendKind {
        RendererBackendKind::Cell
    }
}

/// Kitty Graphics Protocol backend boundary.
#[derive(Clone, Copy, Debug, Default)]
pub struct KittyGraphicsBackend;

impl RendererBackend for KittyGraphicsBackend {
    fn kind(&self) -> RendererBackendKind {
        RendererBackendKind::KittyGraphics
    }
}

/// Static media backend boundary.
#[derive(Clone, Copy, Debug, Default)]
pub struct MediaBackend;

impl RendererBackend for MediaBackend {
    fn kind(&self) -> RendererBackendKind {
        RendererBackendKind::Media
    }
}

/// Deterministic fake backend used to inspect the neutral contract.
#[derive(Clone, Copy, Debug)]
pub struct FakeRendererBackend {
    kind: RendererBackendKind,
}

impl FakeRendererBackend {
    /// Construct a fake backend for one of the bounded artifact kinds.
    #[must_use]
    pub const fn new(kind: RendererBackendKind) -> Self {
        Self { kind }
    }
}

impl RendererBackend for FakeRendererBackend {
    fn kind(&self) -> RendererBackendKind {
        self.kind
    }
}

/// Build one renderer-neutral backend plan.
///
/// Planning only borrows `PaintIR`, so a backend cannot mutate canonical scene
/// semantics. Cell output is always retained; optional graphics commands are
/// added only when current capability evidence and immutable graphics data
/// admit them.
///
/// # Errors
///
/// Returns an error when the canonical paint or retained graphics input is
/// invalid, stale, or exceeds the bounded backend contract.
#[expect(
    clippy::too_many_lines,
    reason = "One pass keeps cell, graphics, fallback, and budget decisions atomic."
)]
pub fn plan_renderer_backend(
    requested: RendererBackendKind,
    input: &RendererInput<'_>,
) -> Result<RendererBackendPlan, RendererBackendError> {
    validate_input(input)?;
    let cell = lower_cell_artifact(input.paint)?;
    let selection = input.graphics.fallback_error().map_or_else(
        || select_backend(requested, input.capabilities, input.graphics.geometry()),
        |_| {
            if requested == RendererBackendKind::Cell {
                RendererSelection::Native(RendererBackendKind::Cell)
            } else {
                RendererSelection::Fallback {
                    requested,
                    selected: RendererBackendKind::Cell,
                    reason: RendererFallbackReason::GraphicsPlanFallback,
                }
            }
        },
    );
    let mut node_results = cell
        .nodes()
        .iter()
        .map(|node| RendererNodeResult {
            source_order: node.source_order(),
            kind: node.kind(),
            outcome: match node.operation() {
                CellOperation::Omitted { reason } => {
                    RendererNodeOutcome::Unsupported { reason: unsupported_reason(*reason) }
                }
                CellOperation::NativeCell { .. }
                | CellOperation::NativeText { .. }
                | CellOperation::Solid { .. }
                | CellOperation::GradientSolid { .. }
                | CellOperation::HardShadow { .. }
                | CellOperation::CustomFallback { .. }
                | CellOperation::Clip { .. }
                | CellOperation::Structural => RendererNodeOutcome::Cell,
            },
        })
        .collect::<Vec<_>>();

    let mut resource_requests = Vec::new();
    for node in cell.nodes() {
        let resource = match node.operation() {
            CellOperation::NativeCell { resource } | CellOperation::NativeText { resource, .. } => {
                Some(*resource)
            }
            CellOperation::Solid { .. }
            | CellOperation::GradientSolid { .. }
            | CellOperation::HardShadow { .. }
            | CellOperation::CustomFallback { .. }
            | CellOperation::Clip { .. }
            | CellOperation::Structural
            | CellOperation::Omitted { .. } => None,
        };
        if let Some(resource) = resource {
            push_resource_request(
                &mut resource_requests,
                RendererResourceRequest {
                    resource,
                    class: RendererResourceClass::Cell,
                    dimensions: None,
                },
            )?;
        }
    }

    let mut placement_commands = Vec::new();
    let mut fallbacks = Vec::new();
    if let RendererSelection::Fallback { requested, selected, reason } = selection {
        fallbacks.push(RendererFallback {
            source_order: None,
            node_kind: None,
            from: requested,
            target: selected,
            reason,
        });
    }
    if requested != RendererBackendKind::Cell
        && input.graphics.is_cell_only_fallback()
        && !fallbacks.iter().any(|fallback| fallback.source_order().is_none())
    {
        fallbacks.push(RendererFallback {
            source_order: None,
            node_kind: None,
            from: requested,
            target: RendererBackendKind::Cell,
            reason: RendererFallbackReason::GraphicsPlanFallback,
        });
    }

    if selection.selected() != RendererBackendKind::Cell {
        lower_graphics(
            input,
            selection.selected(),
            &mut resource_requests,
            &mut placement_commands,
            &mut node_results,
            &mut fallbacks,
        )?;
    }

    if node_results.len() > MAX_RENDERER_NODE_RESULTS
        || resource_requests.len() > MAX_RENDERER_RESOURCE_REQUESTS
        || placement_commands.len() > MAX_RENDERER_PLACEMENT_COMMANDS
        || fallbacks.len() > MAX_RENDERER_FALLBACKS
    {
        return Err(RendererBackendError::limit(
            "renderer backend plan exceeds a bounded collection limit",
        ));
    }
    let plan = RendererBackendPlan {
        revision: input.graphics.revision(),
        paint_identity: paint_identity(input.paint),
        budget: input.graphics.budget(),
        geometry: input.graphics.geometry().cloned(),
        cell_only_fallback: input.graphics.fallback_error().cloned(),
        selection,
        cell,
        resource_requests,
        placement_commands,
        node_results,
        fallbacks,
    };
    plan.validate()?;
    Ok(plan)
}

pub(crate) fn paint_identity(paint: &PaintIR) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in paint.serialize_debug().bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn validate_input(input: &RendererInput<'_>) -> Result<(), RendererBackendError> {
    input.paint.validate().map_err(|error| RendererBackendError::invalid(error.to_string()))?;
    input.graphics.validate().map_err(RendererBackendError::from)?;
    if let Some(graphics_paint) = input.graphics.paint() {
        if graphics_paint != input.paint {
            return Err(RendererBackendError::stale(
                "graphics frame paint does not match backend input paint",
            ));
        }
    }
    Ok(())
}

fn select_backend(
    requested: RendererBackendKind,
    capabilities: &RendererCapabilities,
    graphics_identity: Option<&PixelGeometryIdentity>,
) -> RendererSelection {
    if !requested.requires_capability() {
        return RendererSelection::Native(requested);
    }
    if let Some(reason) = geometry_identity_failure(capabilities, graphics_identity) {
        return RendererSelection::Fallback {
            requested,
            selected: RendererBackendKind::Cell,
            reason,
        };
    }
    if capabilities.supports(requested) {
        if requested == RendererBackendKind::KittyGraphics {
            if let Some(reason) = kitty_profile_failure(capabilities) {
                return RendererSelection::Fallback {
                    requested,
                    selected: RendererBackendKind::Cell,
                    reason,
                };
            }
        }
        return RendererSelection::Native(requested);
    }
    let reason = match capabilities.evidence(requested) {
        Some(evidence) if !evidence.is_current(capabilities.session_generation()) => {
            RendererFallbackReason::StaleCapability
        }
        Some(evidence) if evidence.state().is_unknown() => {
            RendererFallbackReason::CapabilityUnknown
        }
        Some(_) | None => RendererFallbackReason::CapabilityUnsupported,
    };
    RendererSelection::Fallback { requested, selected: RendererBackendKind::Cell, reason }
}

fn kitty_profile_failure(capabilities: &RendererCapabilities) -> Option<RendererFallbackReason> {
    for feature in [
        RendererCapabilityFeature::RgbaFormat,
        RendererCapabilityFeature::Transfer,
        RendererCapabilityFeature::Resource,
        RendererCapabilityFeature::Placement,
    ] {
        let evidence = capabilities.kitty_profile().evidence(feature);
        if evidence.enables_for(capabilities.session_generation()) {
            continue;
        }
        return Some(if !evidence.is_current(capabilities.session_generation()) {
            RendererFallbackReason::StaleCapability
        } else if evidence.state().is_unknown() {
            RendererFallbackReason::CapabilityUnknown
        } else {
            RendererFallbackReason::CapabilityUnsupported
        });
    }
    None
}

fn geometry_identity_failure(
    capabilities: &RendererCapabilities,
    graphics: Option<&PixelGeometryIdentity>,
) -> Option<RendererFallbackReason> {
    let (Some(capability), Some(graphics)) = (capabilities.geometry_identity(), graphics) else {
        return Some(RendererFallbackReason::MissingGeometry);
    };
    let capability_generation = capability.generation();
    let graphics_generation = graphics.generation();
    if capability_generation.session() != capabilities.session_generation() {
        return Some(RendererFallbackReason::StaleSession);
    }
    if capability_generation.session() != graphics_generation.session() {
        return Some(RendererFallbackReason::StaleSession);
    }
    if capability_generation.route() != graphics_generation.route() {
        return Some(RendererFallbackReason::StaleRoute);
    }
    if capability_generation.resize() != graphics_generation.resize() {
        return Some(RendererFallbackReason::StaleResize);
    }
    (capability != graphics).then_some(RendererFallbackReason::StaleGeometry)
}

fn lower_cell_artifact(paint: &PaintIR) -> Result<CellArtifact, RendererBackendError> {
    let lowered =
        crate::cell_lowering::lower_paint(paint).map_err(|error| map_cell_error(&error))?;
    let nodes = lowered.nodes().iter().map(cell_node_artifact).collect::<Vec<_>>();
    let paint_order = lowered.ordered_nodes().map(CellLoweredNode::source_order).collect();
    let artifact = CellArtifact { nodes, paint_order };
    artifact.validate()?;
    Ok(artifact)
}

fn cell_node_artifact(node: &CellLoweredNode) -> CellNodeArtifact {
    let operation = match node.operation() {
        CellLoweredOperation::NativeCell { surface } => {
            CellOperation::NativeCell { resource: surface.resource }
        }
        CellLoweredOperation::NativeText { surface, text } => {
            CellOperation::NativeText { resource: surface.resource, policy: text.policy() }
        }
        CellLoweredOperation::Solid { color, opacity, radius } => {
            CellOperation::Solid { color: *color, alpha: cell_alpha(*opacity), radius: *radius }
        }
        CellLoweredOperation::GradientSolid { color, opacity } => {
            CellOperation::GradientSolid { color: *color, alpha: cell_alpha(*opacity) }
        }
        CellLoweredOperation::HardShadow { offset, color, opacity } => CellOperation::HardShadow {
            offset: *offset,
            color: *color,
            alpha: cell_alpha(*opacity),
        },
        CellLoweredOperation::CustomFallback { fallback } => {
            CellOperation::CustomFallback { fallback: fallback.clone() }
        }
        CellLoweredOperation::Clip { rounded } => CellOperation::Clip { rounded: *rounded },
        CellLoweredOperation::Structural => CellOperation::Structural,
        CellLoweredOperation::Omitted { reason } => {
            CellOperation::Omitted { reason: cell_fallback_reason(*reason) }
        }
    };
    CellNodeArtifact {
        source_order: node.source_order(),
        kind: node.kind(),
        bounds: node.bounds(),
        stacking: node.stacking(),
        clip: node.clip(),
        visible: node.visible(),
        operation,
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "One pass keeps feature-gated placement and cleanup decisions atomic."
)]
fn lower_graphics(
    input: &RendererInput<'_>,
    selected: RendererBackendKind,
    resource_requests: &mut Vec<RendererResourceRequest>,
    placement_commands: &mut Vec<RendererPlacementCommand>,
    node_results: &mut [RendererNodeResult],
    fallbacks: &mut Vec<RendererFallback>,
) -> Result<(), RendererBackendError> {
    let profile = if selected == RendererBackendKind::KittyGraphics {
        input.capabilities.kitty_profile()
    } else {
        RendererCapabilityVector::supported(input.capabilities.session_generation())
    };
    let session_generation = input.capabilities.session_generation();
    let visible_placements =
        input.graphics.placements().iter().filter(|placement| placement.is_visible()).count();
    let mut admitted_visible = 0_usize;
    for placement in input.graphics.placements() {
        let source_order = placement.source_order();
        let Some(node) = node_results.iter_mut().find(|node| node.source_order == source_order)
        else {
            continue;
        };
        let admitted = input.graphics.admits_placement_source_order(source_order);
        if !admitted {
            if profile.supports(RendererCapabilityFeature::Cleanup, session_generation) {
                placement_commands.push(RendererPlacementCommand::Retire {
                    id: placement.id(),
                    resource: placement.resource(),
                    source_order,
                });
            }
            if !matches!(node.outcome, RendererNodeOutcome::Unsupported { .. }) {
                node.outcome = RendererNodeOutcome::Fallback {
                    target: RendererBackendKind::Cell,
                    reason: RendererFallbackReason::PromotionFallback,
                };
                fallbacks.push(RendererFallback {
                    source_order: Some(source_order),
                    node_kind: Some(node.kind),
                    from: selected,
                    target: RendererBackendKind::Cell,
                    reason: RendererFallbackReason::PromotionFallback,
                });
            }
            continue;
        }
        if !placement.is_visible() {
            if profile.supports(RendererCapabilityFeature::Cleanup, session_generation) {
                placement_commands.push(RendererPlacementCommand::Retire {
                    id: placement.id(),
                    resource: placement.resource(),
                    source_order,
                });
            }
            continue;
        }
        let geometry = input.graphics.geometry();
        let offset_required = geometry.is_none_or(|identity| {
            let cell = identity.cell_dimensions();
            let destination = placement.visible_destination().unwrap_or(placement.destination());
            destination.x.rem_euclid(i32::try_from(cell.width()).unwrap_or(i32::MAX)) != 0
                || destination.y.rem_euclid(i32::try_from(cell.height()).unwrap_or(i32::MAX)) != 0
        });
        let feature_missing = (visible_placements > 1
            && admitted_visible > 0
            && !profile.supports(RendererCapabilityFeature::StaticComposition, session_generation))
            || !profile.supports(RendererCapabilityFeature::Cleanup, session_generation)
            || (placement
                .visible_destination()
                .is_some_and(|visible| visible != placement.destination())
                && !profile.supports(RendererCapabilityFeature::Crop, session_generation))
            || (offset_required
                && !profile.supports(RendererCapabilityFeature::Offset, session_generation))
            || (placement.z_index() != 0
                && !profile.supports(RendererCapabilityFeature::ZOrder, session_generation))
            || !profile.supports(RendererCapabilityFeature::TextCoexistence, session_generation);
        if feature_missing {
            node.outcome = RendererNodeOutcome::Fallback {
                target: RendererBackendKind::Cell,
                reason: RendererFallbackReason::PromotionFallback,
            };
            fallbacks.push(RendererFallback {
                source_order: Some(source_order),
                node_kind: Some(node.kind),
                from: selected,
                target: RendererBackendKind::Cell,
                reason: RendererFallbackReason::PromotionFallback,
            });
            continue;
        }
        let resource = input
            .graphics
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .ok_or_else(|| {
                RendererBackendError::stale(
                    "graphics placement resource disappeared during lowering",
                )
            })?;
        push_resource_request(
            resource_requests,
            RendererResourceRequest {
                resource: resource.resource(),
                class: RendererResourceClass::Graphics,
                dimensions: Some((resource.width(), resource.height())),
            },
        )?;
        placement_commands.push(RendererPlacementCommand::Place { placement: *placement });
        node.outcome = RendererNodeOutcome::Graphics;
        admitted_visible = admitted_visible.saturating_add(1);
    }
    Ok(())
}

fn push_resource_request(
    requests: &mut Vec<RendererResourceRequest>,
    request: RendererResourceRequest,
) -> Result<(), RendererBackendError> {
    if requests.iter().any(|current| *current == request) {
        return Ok(());
    }
    if requests.len() >= MAX_RENDERER_RESOURCE_REQUESTS {
        return Err(RendererBackendError::limit("renderer resource requests exceed their bound"));
    }
    requests.push(request);
    Ok(())
}

fn conservative_encoded_size(plan: &RendererBackendPlan) -> Result<usize, RendererBackendError> {
    if plan.selected_backend() == RendererBackendKind::Cell {
        return Ok(0);
    }
    let nodes =
        plan.node_results.len().checked_mul(RENDERER_ENCODED_NODE_OVERHEAD).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
    let resources =
        plan.resource_requests.len().checked_mul(RENDERER_ENCODED_RESOURCE_OVERHEAD).ok_or_else(
            || RendererBackendError::invalid("renderer encoded-size estimate overflowed"),
        )?;
    let placements =
        plan.placement_commands.len().checked_mul(RENDERER_ENCODED_PLACEMENT_OVERHEAD).ok_or_else(
            || RendererBackendError::invalid("renderer encoded-size estimate overflowed"),
        )?;
    let mut total = RENDERER_ENCODED_FRAME_OVERHEAD
        .checked_add(nodes)
        .and_then(|value| value.checked_add(resources))
        .and_then(|value| value.checked_add(placements))
        .ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
    for request in &plan.resource_requests {
        if request.class() != RendererResourceClass::Graphics {
            continue;
        }
        let (width, height) = request.dimensions().ok_or_else(|| {
            RendererBackendError::stale("graphics resource request is missing dimensions")
        })?;
        let pixels = usize::try_from(width)
            .ok()
            .and_then(|width| {
                usize::try_from(height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or_else(|| {
                RendererBackendError::invalid("renderer encoded-size estimate overflowed")
            })?;
        let raw = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
        let rounded = raw.checked_add(2).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
        let encoded = (rounded / 3).checked_mul(4).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
        total = total.checked_add(encoded).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
    }
    Ok(total)
}

fn map_cell_error(error: &CellLoweringError) -> RendererBackendError {
    let message = error.message().to_owned();
    match error.kind() {
        CellLoweringErrorKind::LimitExceeded => RendererBackendError::limit(message),
        CellLoweringErrorKind::InvalidInput
        | CellLoweringErrorKind::PaintOrder
        | CellLoweringErrorKind::MissingResource => RendererBackendError::cell_lowering(message),
    }
}

fn paint_node_kind_code(kind: PaintNodeKind) -> &'static str {
    match kind {
        PaintNodeKind::Custom => "custom",
        PaintNodeKind::NativeTextAnchor => "native_text",
        PaintNodeKind::CellSurface => "cell_surface",
        PaintNodeKind::Rect => "rect",
        PaintNodeKind::RoundedRect => "rounded_rect",
        PaintNodeKind::Gradient => "gradient",
        PaintNodeKind::Shadow => "shadow",
        PaintNodeKind::Image => "image",
        PaintNodeKind::Clip => "clip",
        PaintNodeKind::ClipChain => "clip_chain",
        PaintNodeKind::Transform => "transform",
        PaintNodeKind::OpacityGroup => "opacity_group",
    }
}

fn cell_alpha(opacity: CellOpacityFallback) -> CellAlpha {
    match opacity {
        CellOpacityFallback::Opaque => CellAlpha::Opaque,
        CellOpacityFallback::Preblend(value) => CellAlpha::Preblend(value),
    }
}

fn cell_fallback_reason(reason: CellOmissionReason) -> CellFallbackReason {
    match reason {
        CellOmissionReason::CustomPaint => CellFallbackReason::CustomPaint,
        CellOmissionReason::Image => CellFallbackReason::Image,
        CellOmissionReason::BlurredShadow => CellFallbackReason::BlurredShadow,
        CellOmissionReason::Transform => CellFallbackReason::Transform,
        CellOmissionReason::Opacity => CellFallbackReason::Opacity,
        CellOmissionReason::EmptyClip => CellFallbackReason::EmptyClip,
        CellOmissionReason::ProtectedNativeText => CellFallbackReason::ProtectedNativeText,
    }
}

fn unsupported_reason(reason: CellFallbackReason) -> RendererUnsupportedReason {
    match reason {
        CellFallbackReason::CustomPaint => RendererUnsupportedReason::CustomPaint,
        CellFallbackReason::Image => RendererUnsupportedReason::Image,
        CellFallbackReason::BlurredShadow => RendererUnsupportedReason::BlurredShadow,
        CellFallbackReason::Transform => RendererUnsupportedReason::Transform,
        CellFallbackReason::Opacity => RendererUnsupportedReason::Opacity,
        CellFallbackReason::EmptyClip => RendererUnsupportedReason::EmptyClip,
        CellFallbackReason::ProtectedNativeText => RendererUnsupportedReason::ProtectedNativeText,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        GraphicsFrameResource, LayoutResult, LayoutViewport, PaintNode, PixelDimensions,
        PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    };

    fn image_resource() -> Result<(PaintResourceRef, GraphicsFrameResource), RendererBackendError> {
        let reference = PaintResourceRef::image(1, 1)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let resource = GraphicsFrameResource::new(reference, 2, 2, [255; 16])?;
        Ok((reference, resource))
    }

    fn image_paint(reference: PaintResourceRef) -> Result<PaintIR, RendererBackendError> {
        PaintIR::from_nodes(vec![PaintNode::image(reference, PaintRect::new(0, 0, 2, 2))])
            .map_err(|error| RendererBackendError::invalid(error.to_string()))
    }

    fn geometry(
        session: u64,
        route: &str,
        resize: u64,
        columns: u16,
    ) -> Result<PixelGeometry, RendererBackendError> {
        let viewport = LayoutViewport { columns: columns.into(), rows: 5 };
        let layout =
            LayoutResult { viewport, placements: Vec::new(), active_conditions: Vec::new() };
        let generation = PixelGeometryGeneration::new(session, route, resize)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let cell = PixelDimensions::try_new(8, 16)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let window = PixelDimensions::try_new(u32::from(columns) * 8, 80)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let witness = PixelGeometryWitness::try_new(
            viewport,
            generation.clone(),
            PixelGeometryEvidence::observed(cell, generation.clone()),
            PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?
            .ok_or_else(|| RendererBackendError::invalid("geometry observation was unavailable"))
    }

    fn kitty_capabilities(geometry: &PixelGeometry) -> RendererCapabilities {
        let session = geometry.identity().generation().session();
        let evidence = RendererCapabilityEvidence::supported(session);
        let profile = RendererCapabilityFeature::ALL
            .into_iter()
            .fold(RendererCapabilityVector::unknown(session), |profile, feature| {
                profile.with(feature, evidence)
            });
        RendererCapabilities::new(session)
            .with_kitty(evidence)
            .with_kitty_profile(profile)
            .with_geometry_identity(geometry.identity())
    }

    #[test]
    fn unknown_kitty_evidence_is_an_explicit_cell_fallback() -> Result<(), RendererBackendError> {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let graphics = GraphicsFramePlan::for_geometry(&geometry);
        let capabilities =
            RendererCapabilities::cell_only(7).with_geometry_identity(geometry.identity());
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.requested_backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        assert_eq!(plan.fallbacks().len(), 1);
        assert!(matches!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Unsupported { reason: RendererUnsupportedReason::Image })
        ));
        Ok(())
    }

    #[test]
    fn kitty_profile_requires_independent_base_features() -> Result<(), RendererBackendError> {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let capabilities =
            kitty_capabilities(&geometry).with_kitty_profile(RendererCapabilityVector::unknown(7));
        let graphics = GraphicsFramePlan::for_geometry(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        assert!(plan.cell().validate().is_ok());
        Ok(())
    }

    #[test]
    fn kitty_profile_base_features_fail_closed_independently() -> Result<(), RendererBackendError> {
        let geometry = geometry(7, "kitty", 1, 10)?;
        for feature in [
            RendererCapabilityFeature::RgbaFormat,
            RendererCapabilityFeature::Transfer,
            RendererCapabilityFeature::Resource,
            RendererCapabilityFeature::Placement,
        ] {
            let profile = RendererCapabilityVector::supported(7)
                .with(feature, RendererCapabilityEvidence::unknown(7));
            let capabilities = kitty_capabilities(&geometry).with_kitty_profile(profile);
            let selection = selection_for_geometry(&geometry, &capabilities)?;
            assert_eq!(selection.selected(), RendererBackendKind::Cell, "{}", feature.as_str());
            assert_eq!(
                selection.fallback_reason(),
                Some(RendererFallbackReason::CapabilityUnknown),
                "{}",
                feature.as_str()
            );
        }

        let stale = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Transfer, RendererCapabilityEvidence::supported(6));
        let stale_selection = selection_for_geometry(
            &geometry,
            &kitty_capabilities(&geometry).with_kitty_profile(stale),
        )?;
        assert_eq!(
            stale_selection.fallback_reason(),
            Some(RendererFallbackReason::StaleCapability)
        );

        let unsupported = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Transfer, RendererCapabilityEvidence::unsupported(7));
        let unsupported_selection = selection_for_geometry(
            &geometry,
            &kitty_capabilities(&geometry).with_kitty_profile(unsupported),
        )?;
        assert_eq!(
            unsupported_selection.fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnsupported)
        );
        Ok(())
    }

    #[test]
    fn kitty_profile_does_not_infer_from_an_unknown_route_name() -> Result<(), RendererBackendError>
    {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "ghostty", 1, 10)?;
        let graphics = GraphicsFramePlan::for_geometry(&geometry);
        let capabilities =
            RendererCapabilities::cell_only(7).with_geometry_identity(geometry.identity());
        let plan =
            KittyGraphicsBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        Ok(())
    }

    #[test]
    fn missing_crop_only_drops_the_crop_dependent_placement() -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = PaintIR::from_nodes(vec![
            PaintNode::image(reference, PaintRect::new(0, 0, 2, 2)),
            PaintNode::image(reference, PaintRect::new(4, 0, 2, 2)),
        ])
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(
            GraphicsFramePlacement::new(9, reference, PaintRect::new(0, 0, 2, 2))
                .with_visible_destination(Some(PaintRect::new(1, 0, 1, 2)))
                .with_source_order(0),
        )?;
        graphics.push_placement(
            GraphicsFramePlacement::new(10, reference, PaintRect::new(4, 0, 2, 2))
                .with_source_order(1),
        )?;
        let profile = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Crop, RendererCapabilityEvidence::unknown(7));
        let capabilities = kitty_capabilities(&geometry).with_kitty_profile(profile);
        let plan =
            KittyGraphicsBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(plan.placement_commands().len(), 1);
        assert!(matches!(
            plan.placement_commands()[0],
            RendererPlacementCommand::Place { placement } if placement.source_order() == 1
        ));
        assert_eq!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Fallback {
                target: RendererBackendKind::Cell,
                reason: RendererFallbackReason::PromotionFallback,
            })
        );
        Ok(())
    }

    #[test]
    fn kitty_plan_contains_neutral_resource_and_place_commands() -> Result<(), RendererBackendError>
    {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = FakeRendererBackend::new(RendererBackendKind::KittyGraphics).plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(plan.resource_requests().len(), 1);
        assert_eq!(plan.resource_requests()[0].dimensions(), Some((2, 2)));
        assert!(matches!(
            plan.placement_commands(),
            [RendererPlacementCommand::Place { placement }] if placement.id() == 9
        ));
        assert_eq!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Graphics)
        );
        Ok(())
    }

    #[test]
    fn media_selection_requires_its_own_positive_evidence() -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let kitty_only = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &kitty_only);
        let kitty_only_plan = MediaBackend.plan(&input)?;
        assert_eq!(kitty_only_plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            kitty_only_plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        let unsupported_media =
            kitty_capabilities(&geometry).with_media(RendererCapabilityEvidence::unsupported(7));
        let unsupported_plan =
            MediaBackend.plan(&RendererInput::new(&paint, &graphics, &unsupported_media))?;
        assert_eq!(unsupported_plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            unsupported_plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnsupported)
        );
        let capabilities = RendererCapabilities::new(7)
            .with_media(RendererCapabilityEvidence::supported(7))
            .with_geometry_identity(geometry.identity());
        let plan = MediaBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Media);
        assert!(!plan.is_fallback());
        assert!(plan.placement_commands()[0].is_place());
        Ok(())
    }

    #[test]
    fn one_plan_keeps_cell_and_graphics_artifacts_together() -> Result<(), RendererBackendError> {
        let (image, resource) = image_resource()?;
        let cells = PaintResourceRef::cell_surface(2, 1)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let paint = PaintIR::from_nodes(vec![
            PaintNode::cell_surface(cells, PaintRect::new(0, 0, 2, 1)),
            PaintNode::image(image, PaintRect::new(3, 0, 2, 2)),
        ])
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(
            GraphicsFramePlacement::new(9, image, PaintRect::new(3, 0, 2, 2)).with_source_order(1),
        )?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.cell().nodes().len(), 2);
        assert_eq!(plan.resource_requests().len(), 2);
        assert_eq!(plan.resource_requests()[0].class(), RendererResourceClass::Cell);
        assert_eq!(plan.resource_requests()[1].class(), RendererResourceClass::Graphics);
        assert_eq!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Cell)
        );
        assert_eq!(
            plan.node_result(1).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Graphics)
        );
        Ok(())
    }

    #[test]
    fn deterministic_encoder_is_repeatable_and_scene_remains_unchanged()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let original = paint.serialize_debug();
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = FakeRendererBackend::new(RendererBackendKind::KittyGraphics).plan(&input)?;
        let encoder = DeterministicRendererEncoder;
        let first = plan
            .encode(&encoder)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let second = plan
            .encode(&encoder)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;

        assert_eq!(first, second);
        assert_eq!(first.backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(paint.serialize_debug(), original);
        Ok(())
    }

    #[test]
    fn stale_positive_evidence_falls_back_without_graphics_commands()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities =
            kitty_capabilities(&geometry).with_kitty(RendererCapabilityEvidence::supported(6));
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::StaleCapability)
        );
        assert!(plan.placement_commands().is_empty());
        Ok(())
    }

    fn selection_for_geometry(
        frame_geometry: &PixelGeometry,
        capabilities: &RendererCapabilities,
    ) -> Result<RendererSelection, RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let mut graphics = GraphicsFramePlan::for_geometry(frame_geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let input = RendererInput::new(&paint, &graphics, capabilities);
        Ok(KittyGraphicsBackend.plan(&input)?.selection())
    }

    #[test]
    fn optional_backends_require_a_matching_full_geometry_identity()
    -> Result<(), RendererBackendError> {
        let frame = geometry(7, "kitty", 1, 10)?;
        let same = kitty_capabilities(&frame);
        assert_eq!(
            selection_for_geometry(&frame, &same)?.selected(),
            RendererBackendKind::KittyGraphics
        );

        let stale_session = kitty_capabilities(&geometry(6, "kitty", 1, 10)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_session)?.fallback_reason(),
            Some(RendererFallbackReason::StaleSession)
        );
        let stale_route = kitty_capabilities(&geometry(7, "other", 1, 10)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_route)?.fallback_reason(),
            Some(RendererFallbackReason::StaleRoute)
        );
        let stale_resize = kitty_capabilities(&geometry(7, "kitty", 2, 10)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_resize)?.fallback_reason(),
            Some(RendererFallbackReason::StaleResize)
        );
        let stale_geometry = kitty_capabilities(&geometry(7, "kitty", 1, 11)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_geometry)?.fallback_reason(),
            Some(RendererFallbackReason::StaleGeometry)
        );
        Ok(())
    }

    #[test]
    fn missing_geometry_evidence_falls_back_even_with_positive_kitty_proof()
    -> Result<(), RendererBackendError> {
        let frame = geometry(7, "kitty", 1, 10)?;
        let graphics = GraphicsFramePlan::for_geometry(&frame);
        let capabilities = RendererCapabilities::kitty_only(7);
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let mut graphics = graphics;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let selection = KittyGraphicsBackend.plan(&input)?.selection();

        assert_eq!(selection.selected(), RendererBackendKind::Cell);
        assert_eq!(selection.fallback_reason(), Some(RendererFallbackReason::MissingGeometry));
        Ok(())
    }

    #[test]
    fn cell_only_budget_fallback_wins_over_matching_kitty_evidence()
    -> Result<(), RendererBackendError> {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget::default();
        let budget_error = match budget
            .check_encoded_bytes(budget.max_encoded_bytes.saturating_add(1))
        {
            Ok(()) => {
                return Err(RendererBackendError::invalid("encoded budget unexpectedly passed"));
            }
            Err(error) => error,
        };
        let graphics = GraphicsFramePlan::cell_fallback_with_budget(
            11,
            Some(&geometry),
            GraphicsFramePlanError::from(budget_error),
            budget,
        );
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert!(plan.is_cell_only_fallback());
        assert!(plan.requires_graphics_cleanup());
        let identity = geometry.identity();
        assert_eq!(plan.geometry_identity(), Some(&identity));
        assert_eq!(
            plan.fallback_error().and_then(GraphicsFramePlanError::budget_error),
            Some(budget_error)
        );
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::GraphicsPlanFallback)
        );
        assert!(plan.placement_commands().is_empty());
        Ok(())
    }

    #[test]
    fn conservative_encoded_size_is_checked_before_adapter_encoding()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget { max_encoded_bytes: 512, ..GraphicsBudget::default() };
        let mut graphics = GraphicsFramePlan::for_geometry_with_budget(&geometry, budget)?;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert!(plan.conservative_encoded_size()? > budget.max_encoded_bytes);
        let error = match plan.preflight_encoded_size() {
            Ok(_) => {
                return Err(RendererBackendError::invalid("encoded preflight unexpectedly passed"));
            }
            Err(error) => error,
        };
        assert_eq!(error.kind(), RendererEncodingErrorKind::BudgetExceeded);
        assert_eq!(error.budget_limit(), Some(crate::GraphicsBudgetLimit::EncodedBytes));

        let mismatch = RendererEncodedFrame::try_from_vec(
            RendererBackendKind::Cell,
            Vec::new(),
            GraphicsBudget::default(),
        )
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let error = match plan.verify_encoded_frame(&mismatch) {
            Ok(()) => {
                return Err(RendererBackendError::invalid("backend mismatch unexpectedly passed"));
            }
            Err(error) => error,
        };
        assert_eq!(error.kind(), RendererEncodingErrorKind::OutputMismatch);
        Ok(())
    }

    struct OversizedEncoder;

    impl RendererByteEncoder for OversizedEncoder {
        fn conservative_encoded_size(
            &self,
            _plan: &RendererBackendPlan,
        ) -> Result<usize, RendererEncodingError> {
            Ok(512)
        }

        fn encode(
            &self,
            plan: &RendererBackendPlan,
        ) -> Result<RendererEncodedFrame, RendererEncodingError> {
            RendererEncodedFrame::try_from_vec(
                plan.selected_backend(),
                vec![0; 2048],
                GraphicsBudget::default(),
            )
        }
    }

    #[test]
    fn actual_encoder_output_is_verified_against_the_admitted_budget()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget { max_encoded_bytes: 1024, ..GraphicsBudget::default() };
        let mut graphics = GraphicsFramePlan::for_geometry_with_budget(&geometry, budget)?;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;
        let error = match plan.encode(&OversizedEncoder) {
            Ok(_) => {
                return Err(RendererBackendError::invalid("oversized output unexpectedly passed"));
            }
            Err(error) => error,
        };

        assert_eq!(error.kind(), RendererEncodingErrorKind::BudgetExceeded);
        assert_eq!(error.budget_limit(), Some(crate::GraphicsBudgetLimit::EncodedBytes));
        Ok(())
    }

    struct OverBudgetBoundEncoder {
        called: std::cell::Cell<bool>,
    }

    impl RendererByteEncoder for OverBudgetBoundEncoder {
        fn conservative_encoded_size(
            &self,
            plan: &RendererBackendPlan,
        ) -> Result<usize, RendererEncodingError> {
            plan.budget()
                .max_encoded_bytes
                .checked_add(1)
                .ok_or_else(|| RendererEncodingError::invalid_plan("bound overflowed"))
        }

        fn encode(
            &self,
            _plan: &RendererBackendPlan,
        ) -> Result<RendererEncodedFrame, RendererEncodingError> {
            self.called.set(true);
            Err(RendererEncodingError::invalid_plan("encode should not be called"))
        }
    }

    #[test]
    fn encoder_upper_bound_rejects_before_encode_is_invoked() -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget { max_encoded_bytes: 1024, ..GraphicsBudget::default() };
        let mut graphics = GraphicsFramePlan::for_geometry_with_budget(&geometry, budget)?;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let plan =
            KittyGraphicsBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;
        let encoder = OverBudgetBoundEncoder { called: std::cell::Cell::new(false) };

        let error = match plan.encode(&encoder) {
            Ok(_) => {
                return Err(RendererBackendError::invalid("over-budget bound unexpectedly passed"));
            }
            Err(error) => error,
        };
        assert_eq!(error.kind(), RendererEncodingErrorKind::BudgetExceeded);
        assert!(!encoder.called.get());
        Ok(())
    }
}
