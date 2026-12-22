//! Resolved visibility rectangle with its optional rounded coverage mask.

use super::{
    CellSpan, CrossPlaneClipMask, CrossPlaneClipResult, CrossPlaneLogicalVisibility,
    InteractionRect, PaintRect, cell_span_fits,
};

/// A resolved visibility rectangle plus its optional rounded coverage mask.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipVisibility {
    pub(super) visibility: CrossPlaneClipResult,
    pub(super) mask: Option<CrossPlaneClipMask>,
}

impl CrossPlaneClipVisibility {
    /// Return the canonical rectangular visibility.
    #[must_use]
    pub const fn visibility(&self) -> CrossPlaneClipResult {
        self.visibility
    }

    /// Return the optional exact rounded mask.
    #[must_use]
    pub const fn mask(&self) -> Option<&CrossPlaneClipMask> {
        self.mask.as_ref()
    }

    /// Return whether this visibility requires a rounded mask.
    #[must_use]
    pub const fn requires_mask(&self) -> bool {
        self.mask.is_some()
    }

    /// Return whether no exact visible pixels remain.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.visibility.visible.is_none()
            || self.mask.as_ref().is_some_and(CrossPlaneClipMask::is_empty)
    }

    /// Return the canonical outer visible bounds.
    #[must_use]
    pub const fn visible_bounds(&self) -> Option<PaintRect> {
        self.visibility.visible_bounds()
    }

    /// Return whether at least one exact pixel remains visible.
    #[must_use]
    pub fn is_visible(&self) -> bool {
        !self.is_empty()
    }

    /// Return the exact visibility as interaction-cell bounds when non-empty.
    #[must_use]
    pub fn hit_bounds(&self) -> Option<InteractionRect> {
        if self.is_empty() {
            None
        } else {
            self.visible_bounds().map(|rect| {
                InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
            })
        }
    }

    /// Return the outer bounds used for bounded raster allocation.
    #[must_use]
    pub fn raster_bounds(&self) -> Option<PaintRect> {
        if self.is_empty() { None } else { self.visibility.visible }
    }

    /// Return the typed logical visibility used by cell and hit lowerers.
    #[must_use]
    pub fn logical_visibility(&self) -> CrossPlaneLogicalVisibility {
        let logical = self.visibility.logical_visibility();
        if self.mask.as_ref().is_some_and(CrossPlaneClipMask::is_empty) {
            CrossPlaneLogicalVisibility::from_resolved_bound_with_shape(
                logical.source,
                logical.clip,
                None,
                logical.unbounded,
                logical.binding,
                logical.shape_hash,
                logical.shape_generation,
                logical.requires_mask,
            )
        } else {
            logical
        }
    }

    /// Return the admitted rounded-shape generation used for damage equality.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.visibility.shape_generation()
    }

    /// Return whether a complete grapheme span remains inside the exact mask.
    #[must_use]
    pub fn contains_cell_span_at(&self, span: &CellSpan, origin: (i32, i32)) -> bool {
        self.mask.as_ref().map_or_else(
            || {
                cell_span_fits(
                    self.visibility.visible,
                    span.row(),
                    span.column(),
                    span.width(),
                    origin,
                )
            },
            |mask| mask.contains_cell_span_at(span, origin),
        )
    }
}
