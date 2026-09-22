use super::geometry::{
    edges_interaction, edges_layout, edges_paint, fingerprint_option_rect, fingerprint_rect,
    interaction_from_edges, intersect_edges, intersect_paint, layout_from_edges, paint_from_edges,
    scaled_ceil, scaled_floor,
};
use super::{
    CellSpan, ClipRect, CrossPlaneClipError, CrossPlaneDamage, CrossPlaneLogicalVisibility,
    InteractionRect, LayoutRect, PaintRect, cell_span_fits,
};

/// One source rectangle and its resolved outer cross-plane visibility.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipResult {
    pub(super) source: PaintRect,
    pub(super) clip: Option<PaintRect>,
    pub(super) visible: Option<PaintRect>,
    pub(super) unbounded: bool,
    pub(super) shape_hash: u64,
    pub(super) shape_generation: u64,
    pub(super) requires_mask: bool,
}

impl CrossPlaneClipResult {
    /// Return the un-clipped source bounds.
    #[must_use]
    pub const fn source_bounds(self) -> PaintRect {
        self.source
    }

    /// Return the un-clipped source bounds.
    #[must_use]
    pub const fn bounds(self) -> PaintRect {
        self.source_bounds()
    }

    /// Return the effective chain clip, if it has a non-empty intersection.
    #[must_use]
    pub const fn clip_bounds(self) -> Option<PaintRect> {
        self.clip
    }

    /// Return the one canonical visible rectangle.
    #[must_use]
    pub const fn visible_bounds(self) -> Option<PaintRect> {
        self.visible
    }

    /// Return the canonical visible rectangle using the common rect spelling.
    #[must_use]
    pub const fn visible_rect(self) -> Option<PaintRect> {
        self.visible_bounds()
    }

    /// Return this result as typed logical cell visibility.
    #[must_use]
    pub const fn logical_visibility(self) -> CrossPlaneLogicalVisibility {
        CrossPlaneLogicalVisibility {
            source: LayoutRect {
                x: self.source.x,
                y: self.source.y,
                width: self.source.width,
                height: self.source.height,
            },
            clip: match self.clip {
                Some(rect) => Some(LayoutRect {
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: rect.height,
                }),
                None => None,
            },
            visible: match self.visible {
                Some(rect) => Some(LayoutRect {
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: rect.height,
                }),
                None => None,
            },
            unbounded: self.unbounded,
            shape_hash: self.shape_hash,
            shape_generation: self.shape_generation,
            requires_mask: self.requires_mask,
            binding: None,
        }
    }

    /// Return the visible rectangle as a lower-layer wire value.
    #[must_use]
    pub fn wire_visible(self) -> Option<ClipRect> {
        self.is_rectangular()
            .then_some(self.visible)
            .flatten()
            .map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether at least one source point remains visible.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible.is_some() && !self.requires_mask
    }

    /// Return whether no source point remains visible.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        !self.is_visible()
    }

    /// Return whether the source is visible without clipping.
    #[must_use]
    pub fn is_fully_visible(self) -> bool {
        match self.visible {
            Some(_) if self.requires_mask => false,
            Some(visible) => visible == self.source,
            None => false,
        }
    }

    /// Return whether the chain imposed no clipping restriction.
    #[must_use]
    pub const fn is_unbounded(self) -> bool {
        self.unbounded
    }

    /// Return the shape-aware fingerprint used by rounded damage handling.
    #[must_use]
    pub const fn shape_hash(self) -> u64 {
        self.shape_hash
    }

    /// Return the admitted rounded-shape generation used for damage equality.
    #[must_use]
    pub const fn shape_generation(self) -> u64 {
        self.shape_generation
    }

    /// Return whether exact rounded coverage is required for this result.
    #[must_use]
    pub const fn requires_mask(self) -> bool {
        self.requires_mask
    }

    /// Return whether the result is a rectangular fast-path visibility.
    #[must_use]
    pub const fn is_rectangular(self) -> bool {
        !self.requires_mask
    }

    /// Return the visible bounds used for rectangular raster allocation.
    ///
    /// Rounded results return `None`; use [`crate::CrossPlaneClipChain::resolve_with_mask`]
    /// for an exact raster token.
    #[must_use]
    pub const fn raster_bounds(self) -> Option<PaintRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible bounds used for a rectangular terminal placement.
    /// Rounded results return `None` until an exact token is supplied.
    #[must_use]
    pub const fn placement_bounds(self) -> Option<PaintRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible bounds used for a rectangular resource allocation.
    /// Rounded results return `None` until an exact token is supplied.
    #[must_use]
    pub const fn resource_bounds(self) -> Option<PaintRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible bounds in layout/cell coordinates for rectangular
    /// output. Rounded results return `None` until an exact token is supplied.
    #[must_use]
    pub const fn cell_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask {
            return None;
        }
        match self.visible {
            Some(rect) => {
                Some(LayoutRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height })
            }
            None => None,
        }
    }

    /// Return the visible bounds in interaction coordinates.
    #[must_use]
    pub fn hit_bounds(self) -> Option<InteractionRect> {
        if self.requires_mask { None } else { self.logical_visibility().hit_bounds() }
    }

    /// Intersect another `PaintIR` rectangle with the same canonical visibility.
    ///
    /// # Errors
    ///
    /// Returns an error when `rect` is malformed.
    pub fn clip_paint_rect(
        self,
        rect: PaintRect,
    ) -> Result<Option<PaintRect>, CrossPlaneClipError> {
        if self.requires_mask {
            return Ok(None);
        }
        if rect.width == 0 || rect.height == 0 {
            return Ok(None);
        }
        rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
        intersect_paint(rect, self.visible)
    }

    /// Intersect a layout rectangle with the canonical visibility.
    ///
    /// `None` means that the rectangle is empty, malformed, or fully clipped.
    #[must_use]
    pub fn clip_layout_rect(self, rect: LayoutRect) -> Option<LayoutRect> {
        if self.requires_mask {
            return None;
        }
        let visible = self.visible?;
        intersect_edges(edges_layout(rect)?, edges_paint(visible)?).and_then(layout_from_edges)
    }

    /// Intersect an interaction rectangle with the canonical visibility.
    ///
    /// `None` means that the rectangle is empty, malformed, or fully clipped.
    #[must_use]
    pub fn clip_interaction_rect(self, rect: InteractionRect) -> Option<InteractionRect> {
        if self.requires_mask {
            return None;
        }
        let visible = self.visible?;
        intersect_edges(edges_interaction(rect).ok()??, edges_paint(visible)?)
            .and_then(interaction_from_edges)
    }

    /// Return whether a complete grapheme span fits inside the visible cell
    /// rectangle. A span is admitted atomically; no continuation cell is ever
    /// left partially visible.
    #[must_use]
    pub fn contains_cell_span(self, span: &CellSpan) -> bool {
        self.contains_cell_span_at(span, (0, 0))
    }

    /// Return whether a complete grapheme span fits inside the visible cell
    /// rectangle after translating its frame by `(x, y)` cells.
    #[must_use]
    pub fn contains_cell_span_at(self, span: &CellSpan, origin: (i32, i32)) -> bool {
        if self.requires_mask {
            return false;
        }
        cell_span_fits(self.visible, span.row(), span.column(), span.width(), origin)
    }

    /// Return the source-space crop corresponding to the visible destination.
    ///
    /// Leading source edges use floor and trailing edges use ceil so a
    /// partially visible destination still retains every touched source pixel.
    /// `None` means no resource pixels or placement work is needed.
    ///
    /// # Errors
    ///
    /// Returns an error when `source` is malformed or checked mapping arithmetic
    /// overflows.
    pub fn source_crop(self, source: PaintRect) -> Result<Option<PaintRect>, CrossPlaneClipError> {
        if self.requires_mask {
            return Ok(None);
        }
        let Some(visible) = self.visible else { return Ok(None) };
        if source.width == 0 || source.height == 0 {
            return Ok(None);
        }
        source.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
        let destination = edges_paint(self.source)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane destination is empty"))?;
        let visible = edges_paint(visible)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane visibility is empty"))?;
        let source_edges = edges_paint(source)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane source crop is empty"))?;
        let destination_width = destination.2 - destination.0;
        let destination_height = destination.3 - destination.1;
        let source_left = source_edges
            .0
            .checked_add(scaled_floor(visible.0 - destination.0, destination_width, source.width)?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop left overflowed")
            })?;
        let source_top = source_edges
            .1
            .checked_add(scaled_floor(
                visible.1 - destination.1,
                destination_height,
                source.height,
            )?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop top overflowed")
            })?;
        let source_right = source_edges
            .0
            .checked_add(scaled_ceil(visible.2 - destination.0, destination_width, source.width)?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop right overflowed")
            })?;
        let source_bottom = source_edges
            .1
            .checked_add(scaled_ceil(visible.3 - destination.1, destination_height, source.height)?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop bottom overflowed")
            })?;
        let left = source_left.max(source_edges.0);
        let top = source_top.max(source_edges.1);
        let right = source_right.min(source_edges.2);
        let bottom = source_bottom.min(source_edges.3);
        if left >= right || top >= bottom {
            return Ok(None);
        }
        let result = paint_from_edges(left, top, right, bottom, "cross-plane source crop")?;
        Ok(Some(result))
    }

    /// Return a stable geometry fingerprint for deterministic cache keys.
    #[must_use]
    pub fn geometry_hash(self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_rect(&mut hash, self.source);
        fingerprint_option_rect(&mut hash, self.clip);
        fingerprint_option_rect(&mut hash, self.visible);
        hash ^= self.shape_hash;
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(self.requires_mask);
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(self.unbounded);
        hash.wrapping_mul(1_099_511_628_211)
    }

    /// Return a stable geometry fingerprint using the generic spelling.
    #[must_use]
    pub fn fingerprint(self) -> u64 {
        self.geometry_hash()
    }

    /// Compute damage needed to move from this visibility to `next`.
    ///
    /// The old and new visible bounds are unioned. Consequently a narrowed or
    /// removed clip includes the pixels that must be cleared from the old
    /// intersection.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new damage union cannot be represented
    /// safely.
    pub fn damage_to(self, next: Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        CrossPlaneDamage::between(self, next)
    }
}

/// Alias emphasizing that the clip result is the shared visible geometry.
pub type CrossPlaneVisibility = CrossPlaneClipResult;
/// Alias for callers that use the resolved-result spelling.
pub type ResolvedCrossPlaneClip = CrossPlaneClipResult;
