use crate::cross_plane_clip::CrossPlaneLogicalVisibility;
use crate::layout::{LayoutRect, LayoutViewport};

/// The largest placement list accepted by one pixel projection.
pub const MAX_PIXEL_GEOMETRY_PLACEMENTS: usize = crate::layout::MAX_LAYOUT_TOTAL_NODES;
/// Maximum permitted edge error for native text over pixel backgrounds.
pub const NATIVE_TEXT_ALIGNMENT_TOLERANCE_PIXELS: u32 = 1;
/// Maximum number of edge measurements retained by one alignment witness.
pub const MAX_NATIVE_TEXT_ALIGNMENT_EDGES: usize = 1_024;

/// A generation identity attached to one terminal geometry observation.
///
/// The terminal probe rotates the session and route generation on reconnect;
/// the explicit resize generation also lets a host reject a same-sized report
/// captured before the latest resize.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryGeneration {
    pub(super) session: u64,
    pub(super) route: String,
    pub(super) resize: u64,
}

/// A checked pair of device-pixel dimensions.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelDimensions {
    pub(super) width: u32,
    pub(super) height: u32,
}

/// Confidence attached to one terminal geometry evidence record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryConfidence {
    /// No trustworthy geometry evidence exists.
    Unknown,
    /// Dimensions were only declared by configuration.
    Declared,
    /// Dimensions were observed from the current terminal.
    Observed,
    /// Evidence was malformed or contradictory.
    Contradictory,
}

/// Provenance attached to one terminal geometry evidence record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryEvidenceSource {
    /// A bounded terminal probe reply.
    ProbeReply,
    /// A direct live terminal behavior observation.
    LiveBehavior,
    /// A generic trusted observation supplied by the terminal adapter.
    Observation,
    /// Configuration or terminal-name declaration, which cannot enable output.
    Configuration,
    /// No trustworthy source.
    Unknown,
}

/// One generation-scoped geometry evidence record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryEvidence {
    pub(super) dimensions: PixelDimensions,
    pub(super) confidence: PixelGeometryConfidence,
    pub(super) source: PixelGeometryEvidenceSource,
    pub(super) generation: PixelGeometryGeneration,
}

/// A complete, observed, generation-scoped terminal geometry witness.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryWitness {
    pub(super) viewport: LayoutViewport,
    pub(super) generation: PixelGeometryGeneration,
    pub(super) cell: PixelGeometryEvidence,
    pub(super) window: PixelGeometryEvidence,
}

/// A device-pixel rectangle. Coordinates may be negative when a cell layout
/// placement is translated by scrolling before its clipped rectangle is
/// applied.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelRect {
    /// Horizontal origin in device pixels.
    pub(super) x: i32,
    /// Vertical origin in device pixels.
    pub(super) y: i32,
    /// Width in device pixels.
    pub(super) width: u32,
    /// Height in device pixels.
    pub(super) height: u32,
}

/// One edge of a projected pixel box.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PixelEdgeSide {
    /// The left edge.
    Left,
    /// The top edge.
    Top,
    /// The right edge.
    Right,
    /// The bottom edge.
    Bottom,
}

/// Which authoritative projected box a capture edge belongs to.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PixelEdgeBox {
    /// The viewport bounds.
    Viewport,
    /// A placement's border box.
    Border,
    /// A placement's content box.
    Content,
    /// A placement's visible clipped box.
    Clipped,
}

/// An authoritative edge target in the projected geometry.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PixelEdgeTarget {
    /// One viewport edge.
    Viewport { side: PixelEdgeSide },
    /// One placement edge selected by source order and box kind.
    Placement {
        /// Source order in the authoritative layout result.
        source_order: usize,
        /// Box whose edge was captured.
        box_kind: PixelEdgeBox,
        /// Selected box edge.
        side: PixelEdgeSide,
    },
}

/// One measured edge emitted by a capture adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct PixelCaptureEdge {
    /// Authoritative projected edge being measured.
    pub target: PixelEdgeTarget,
    /// Captured device-pixel coordinate.
    pub measured: i32,
}

/// Provenance attached to an alignment capture.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelCaptureProvenance {
    /// A capture correlated with a live reference terminal route.
    ReferenceTerminal,
    /// A deterministic unit-test fixture; it cannot enable output.
    #[cfg(test)]
    Synthetic,
}

/// Canonical identity for one projected cell/pixel geometry result.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryIdentity {
    pub(super) layout_hash: u64,
    pub(super) viewport: LayoutViewport,
    pub(super) generation: PixelGeometryGeneration,
    pub(super) cell_dimensions: PixelDimensions,
    pub(super) window_pixels: PixelDimensions,
}

/// A capture correlated with one canonical projected geometry identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelAlignmentCapture {
    pub(super) identity: PixelGeometryIdentity,
    pub(super) capture_id: u64,
    pub(super) provenance: PixelCaptureProvenance,
    pub(super) edges: Vec<PixelCaptureEdge>,
}

/// A generation-, layout-, and capture-scoped alignment witness.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelAlignmentEvidence {
    pub(super) identity: PixelGeometryIdentity,
    pub(super) capture_id: u64,
    pub(super) provenance: PixelCaptureProvenance,
    pub(super) max_error_pixels: u32,
    pub(super) edge_count: usize,
}

/// The same box represented in authoritative logical cells and device pixels.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelBounds {
    /// The layout box supplied by the native cell solver.
    pub(super) logical: LayoutRect,
    /// The checked projection of the logical box into device pixels.
    pub(super) device: PixelRect,
}

/// A generation-checked device projection of one logical cross-plane clip.
///
/// Logical visibility is retained separately from device pixels. The
/// projection is valid only for the layout placement and observed terminal
/// generation recorded here.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelClipVisibility {
    pub(super) placement_id: u64,
    pub(super) placement_generation: u64,
    pub(super) placement_source_order: usize,
    pub(super) layout_geometry_hash: u64,
    pub(super) generation: PixelGeometryGeneration,
    pub(super) logical: CrossPlaneLogicalVisibility,
    pub(super) visible: Option<PixelBounds>,
}

/// One layout placement with both logical and device geometry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelPlacement {
    /// Stable placement identity.
    pub(super) id: u64,
    /// Generation paired with the placement identity.
    pub(super) generation: u64,
    /// Owning placement identity, when present.
    pub(super) owner_id: Option<u64>,
    /// Border-box geometry.
    pub(super) rect: PixelBounds,
    /// Content-box geometry.
    pub(super) content_rect: PixelBounds,
    /// Visible clipped geometry, when the placement intersects the viewport.
    pub(super) clipped_rect: Option<PixelBounds>,
    /// Clip inherited from the viewport and ancestor overflow.
    pub(super) inherited_clip: Option<PixelBounds>,
    /// Full scrollable content extent in cells.
    pub(super) scroll_extent: crate::LayoutSize,
    /// Effective scroll offset in cells.
    pub(super) scroll_offset: crate::LayoutScroll,
    /// Whether the placement contains at least one visible cell.
    pub(super) visible: bool,
    /// Whether this placement came from the explicit overlay list.
    pub(super) is_overlay: bool,
    /// Overlay paint ordering value.
    pub(super) z_index: i32,
    /// Stable traversal order.
    pub(super) source_order: usize,
}

/// One complete pixel projection for an admitted cell layout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometry {
    /// Viewport represented by the layout solve.
    pub(super) viewport: LayoutViewport,
    /// Logical viewport and its device-pixel bounds.
    pub(super) bounds: PixelBounds,
    /// Current observed terminal geometry witness.
    pub(super) witness: PixelGeometryWitness,
    /// Geometry hash of the source layout solve.
    pub(super) source_geometry_hash: u64,
    /// Placements in the same preorder/source order as the layout result.
    pub(super) placements: Vec<PixelPlacement>,
}

/// Classification for projection failures that cannot safely produce output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryErrorKind {
    /// The terminal evidence is missing, declaration-only, mixed, or stale.
    InvalidWitness,
    /// The layout viewport or a logical edge is malformed.
    InvalidLayout,
    /// A projected edge or extent cannot be represented in the device model.
    ArithmeticOverflow,
    /// The layout produced more placements than the projection bound allows.
    LimitExceeded,
    /// Native-text/background alignment is missing, stale, or outside tolerance.
    InvalidAlignment,
}

/// Error returned when checked pixel projection cannot complete.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryError {
    pub(super) kind: PixelGeometryErrorKind,
    pub(super) message: String,
}

impl PixelGeometryEvidence {
    /// Construct an evidence record after validating its dimensions.
    #[must_use]
    pub const fn new(
        dimensions: PixelDimensions,
        confidence: PixelGeometryConfidence,
        source: PixelGeometryEvidenceSource,
        generation: PixelGeometryGeneration,
    ) -> Self {
        Self { dimensions, confidence, source, generation }
    }

    /// Construct observed evidence for the supplied generation.
    #[must_use]
    pub fn observed(dimensions: PixelDimensions, generation: PixelGeometryGeneration) -> Self {
        Self::new(
            dimensions,
            PixelGeometryConfidence::Observed,
            PixelGeometryEvidenceSource::ProbeReply,
            generation,
        )
    }

    /// Return the checked dimensions.
    #[must_use]
    pub const fn dimensions(&self) -> PixelDimensions {
        self.dimensions
    }

    /// Return the evidence confidence.
    #[must_use]
    pub const fn confidence(&self) -> PixelGeometryConfidence {
        self.confidence
    }

    /// Return the evidence provenance.
    #[must_use]
    pub const fn source(&self) -> PixelGeometryEvidenceSource {
        self.source
    }

    /// Return the owning terminal generation.
    #[must_use]
    pub fn generation(&self) -> &PixelGeometryGeneration {
        &self.generation
    }
}

impl PixelEdgeTarget {
    /// Construct a viewport edge target.
    #[must_use]
    pub const fn viewport(side: PixelEdgeSide) -> Self {
        Self::Viewport { side }
    }

    /// Construct a placement edge target.
    #[must_use]
    pub const fn placement(
        source_order: usize,
        box_kind: PixelEdgeBox,
        side: PixelEdgeSide,
    ) -> Self {
        Self::Placement { source_order, box_kind, side }
    }
}

impl PixelCaptureEdge {
    /// Construct one capture edge.
    #[must_use]
    pub const fn new(target: PixelEdgeTarget, measured: i32) -> Self {
        Self { target, measured }
    }
}

impl PixelGeometryIdentity {
    /// Return the source layout geometry hash.
    #[must_use]
    pub const fn layout_hash(&self) -> u64 {
        self.layout_hash
    }

    /// Return the authoritative layout viewport.
    #[must_use]
    pub const fn viewport(&self) -> LayoutViewport {
        self.viewport
    }

    /// Return the full session, route, and resize generation.
    #[must_use]
    pub const fn generation(&self) -> &PixelGeometryGeneration {
        &self.generation
    }

    /// Return observed cell dimensions.
    #[must_use]
    pub const fn cell_dimensions(&self) -> PixelDimensions {
        self.cell_dimensions
    }

    /// Return observed window dimensions.
    #[must_use]
    pub const fn window_pixels(&self) -> PixelDimensions {
        self.window_pixels
    }
}

impl PixelRect {
    /// Return the horizontal origin in device pixels.
    #[must_use]
    pub const fn x(self) -> i32 {
        self.x
    }

    /// Return the vertical origin in device pixels.
    #[must_use]
    pub const fn y(self) -> i32 {
        self.y
    }

    /// Return the width in device pixels.
    #[must_use]
    pub const fn width(self) -> u32 {
        self.width
    }

    /// Return the height in device pixels.
    #[must_use]
    pub const fn height(self) -> u32 {
        self.height
    }
}

impl PixelBounds {
    /// Return the authoritative logical layout box.
    #[must_use]
    pub const fn logical(self) -> LayoutRect {
        self.logical
    }

    /// Return the checked device-pixel box.
    #[must_use]
    pub const fn device(self) -> PixelRect {
        self.device
    }
}

impl PixelPlacement {
    /// Return the stable placement identity.
    #[must_use]
    pub const fn id(&self) -> u64 {
        self.id
    }

    /// Return the placement generation.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return the owning placement identity.
    #[must_use]
    pub const fn owner_id(&self) -> Option<u64> {
        self.owner_id
    }

    /// Return border-box geometry.
    #[must_use]
    pub const fn rect(&self) -> PixelBounds {
        self.rect
    }

    /// Return content-box geometry.
    #[must_use]
    pub const fn content_rect(&self) -> PixelBounds {
        self.content_rect
    }

    /// Return visible clipped geometry, if any.
    #[must_use]
    pub const fn clipped_rect(&self) -> Option<PixelBounds> {
        self.clipped_rect
    }

    /// Return the clip inherited from the viewport and ancestor overflow.
    #[must_use]
    pub const fn inherited_clip(&self) -> Option<PixelBounds> {
        self.inherited_clip
    }

    /// Return the full scrollable content extent in cells.
    #[must_use]
    pub const fn scroll_extent(&self) -> crate::LayoutSize {
        self.scroll_extent
    }

    /// Return the effective scroll offset in cells.
    #[must_use]
    pub const fn scroll_offset(&self) -> crate::LayoutScroll {
        self.scroll_offset
    }

    /// Return whether the placement is visible.
    #[must_use]
    pub const fn visible(&self) -> bool {
        self.visible
    }

    /// Return whether this placement came from the explicit overlay list.
    #[must_use]
    pub const fn is_overlay(&self) -> bool {
        self.is_overlay
    }

    /// Return the overlay z-index.
    #[must_use]
    pub const fn z_index(&self) -> i32 {
        self.z_index
    }

    /// Return the stable source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }
}

impl PixelGeometry {
    /// Return the source layout viewport.
    #[must_use]
    pub const fn viewport(&self) -> LayoutViewport {
        self.viewport
    }

    /// Return the logical and device bounds of the source viewport.
    #[must_use]
    pub const fn bounds(&self) -> PixelBounds {
        self.bounds
    }

    /// Return the device-pixel bounds of the current viewport.
    #[must_use]
    pub const fn device_bounds(&self) -> PixelRect {
        self.bounds.device
    }

    /// Return the generation-scoped observed geometry witness.
    #[must_use]
    pub const fn witness(&self) -> &PixelGeometryWitness {
        &self.witness
    }

    /// Return the source layout geometry hash.
    #[must_use]
    pub const fn source_geometry_hash(&self) -> u64 {
        self.source_geometry_hash
    }

    /// Return the canonical identity of this projected geometry.
    #[must_use]
    pub fn identity(&self) -> PixelGeometryIdentity {
        PixelGeometryIdentity {
            layout_hash: self.source_geometry_hash,
            viewport: self.viewport,
            generation: self.witness.generation.clone(),
            cell_dimensions: self.witness.cell_dimensions(),
            window_pixels: self.witness.window_pixels(),
        }
    }

    /// Return projected placements in source order.
    #[must_use]
    pub fn placements(&self) -> &[PixelPlacement] {
        &self.placements
    }
}
