//! Pixel geometry model: witness, evidence and rectangles.

use crate::{LayoutRect, LayoutViewport, PixelDimensions};

/// The largest placement list accepted by one pixel projection.
pub const MAX_PIXEL_GEOMETRY_PLACEMENTS: usize = crate::MAX_LAYOUT_TOTAL_NODES;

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
    pub(super) x: i32,
    pub(super) y: i32,
    pub(super) width: u32,
    pub(super) height: u32,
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

/// The same box represented in authoritative logical cells and device pixels.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelBounds {
    pub(super) logical: LayoutRect,
    pub(super) device: PixelRect,
}

/// One layout placement with both logical and device geometry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelPlacement {
    pub(super) id: u64,
    pub(super) generation: u64,
    pub(super) owner_id: Option<u64>,
    pub(super) rect: PixelBounds,
    pub(super) content_rect: PixelBounds,
    pub(super) clipped_rect: Option<PixelBounds>,
    pub(super) inherited_clip: Option<PixelBounds>,
    pub(super) scroll_extent: crate::LayoutSize,
    pub(super) scroll_offset: crate::LayoutScroll,
    pub(super) visible: bool,
    pub(super) is_overlay: bool,
    pub(super) z_index: i32,
    pub(super) source_order: usize,
}

/// The pixel projection of what is in view of an admitted cell layout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometry {
    pub(super) viewport: LayoutViewport,
    pub(super) bounds: PixelBounds,
    pub(super) witness: PixelGeometryWitness,
    pub(super) source_geometry_hash: u64,
    pub(super) placements: std::sync::Arc<Vec<PixelPlacement>>,
}

/// Classification for projection failures that cannot safely produce output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum PixelGeometryErrorKind {
    /// The terminal evidence is missing, declaration-only, mixed, or stale.
    InvalidWitness,
    /// The layout viewport or a logical edge is malformed.
    InvalidLayout,
    /// A projected edge or extent cannot be represented in the device model.
    ArithmeticOverflow,
    /// The layout produced more placements than the projection bound allows.
    LimitExceeded,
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

    /// Return the clip inherited from the viewport and ancestor overflow.
    #[must_use]
    pub const fn inherited_clip(&self) -> Option<PixelBounds> {
        self.inherited_clip
    }

    /// Return visible clipped geometry, if any.
    #[must_use]
    pub const fn clipped_rect(&self) -> Option<PixelBounds> {
        self.clipped_rect
    }

    /// Return whether the placement is visible.
    #[must_use]
    pub const fn visible(&self) -> bool {
        self.visible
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

    /// Return the projected placements, those in view, in source order.
    #[must_use]
    pub fn placements(&self) -> &[PixelPlacement] {
        &self.placements
    }

    /// Return the projection of the placement at `source_order`; `None` when it is out of view.
    #[must_use]
    pub fn placement(&self, source_order: usize) -> Option<&PixelPlacement> {
        let found =
            self.placements.binary_search_by_key(&source_order, PixelPlacement::source_order);
        found.ok().map(|index| &self.placements[index])
    }
}
