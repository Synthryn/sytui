//! Result of resolving a source rectangle against a clip chain.

use super::geometry::{
    edges_paint, fingerprint_option_rect, fingerprint_rect, paint_from_edges, scaled_ceil,
    scaled_floor,
};
use super::{
    CellSpan, CrossPlaneClipError, CrossPlaneDamage, CrossPlaneLogicalVisibility, InteractionRect,
    LayoutRect, PaintRect, cell_span_fits,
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
    /// Return the one canonical visible rectangle.
    #[must_use]
    pub const fn visible_bounds(self) -> Option<PaintRect> {
        self.visible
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

    /// Return whether the whole grapheme span fits inside the visible rectangle.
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
    /// Leading edges floor and trailing edges ceil, keeping every touched source
    /// pixel. `None` means nothing is visible.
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

    /// Compute damage needed to move from this visibility to `next`.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new damage union cannot be represented
    /// safely.
    pub fn damage_to(self, next: Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        CrossPlaneDamage::between(self, next)
    }
}
