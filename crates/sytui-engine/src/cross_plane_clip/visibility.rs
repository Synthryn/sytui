use super::{
    CellSpan, ClipRect, CrossPlaneClipError, CrossPlaneClipMask, CrossPlaneClipResult,
    CrossPlaneDamage, CrossPlaneLogicalVisibility, InteractionRect, LayoutRect, PaintRect,
    cell_span_fits,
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

    /// Return the canonical rectangular visibility.
    #[must_use]
    pub const fn result(&self) -> CrossPlaneClipResult {
        self.visibility()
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

    /// Return the canonical visible bounds using the rectangle spelling.
    #[must_use]
    pub const fn visible_rect(&self) -> Option<PaintRect> {
        self.visible_bounds()
    }

    /// Return whether at least one exact pixel remains visible.
    #[must_use]
    pub fn is_visible(&self) -> bool {
        !self.is_empty()
    }

    /// Return whether the source is visible without any effective clipping.
    #[must_use]
    pub fn is_fully_visible(&self) -> bool {
        !self.requires_mask() && self.visibility.is_fully_visible()
    }

    /// Return the source bounds before clipping.
    #[must_use]
    pub const fn source_bounds(&self) -> PaintRect {
        self.visibility.source_bounds()
    }

    /// Return the effective outer clip bounds.
    #[must_use]
    pub const fn clip_bounds(&self) -> Option<PaintRect> {
        self.visibility.clip_bounds()
    }

    /// Return the visible logical cell bounds when exact output remains.
    #[must_use]
    pub fn cell_bounds(&self) -> Option<LayoutRect> {
        if self.is_empty() {
            None
        } else {
            self.visible_bounds().map(|rect| LayoutRect {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            })
        }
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

    /// Return the exact non-empty visibility as a lower-layer rectangle.
    #[must_use]
    pub fn wire_visible(&self) -> Option<ClipRect> {
        if self.is_empty() {
            None
        } else {
            self.visible_bounds().map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
        }
    }

    /// Return the outer bounds used for bounded raster allocation.
    #[must_use]
    pub fn raster_bounds(&self) -> Option<PaintRect> {
        if self.is_empty() { None } else { self.visibility.visible }
    }

    /// Return the source-space crop for this exact visibility token.
    ///
    /// The crop uses the exact token's outer bounds; the mask is applied after
    /// rasterization so rounded corner pixels remain available to the raster
    /// lowerer.
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry or checked crop arithmetic is
    /// invalid.
    pub fn source_crop(&self, source: PaintRect) -> Result<Option<PaintRect>, CrossPlaneClipError> {
        if self.is_empty() {
            return Ok(None);
        }
        let mut visibility = self.visibility;
        visibility.requires_mask = false;
        visibility.source_crop(source)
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

    /// Return the shape-aware visibility fingerprint.
    #[must_use]
    pub const fn shape_hash(&self) -> u64 {
        self.visibility.shape_hash()
    }

    /// Return the admitted rounded-shape generation used for damage equality.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.visibility.shape_generation()
    }

    /// Return a stable geometry fingerprint for this visibility.
    #[must_use]
    pub fn geometry_hash(&self) -> u64 {
        self.visibility.geometry_hash()
    }

    /// Return a stable geometry fingerprint using the generic spelling.
    #[must_use]
    pub fn fingerprint(&self) -> u64 {
        self.geometry_hash()
    }

    /// Return damage between this and another rounded visibility resolution.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new outer bounds cannot be unioned safely.
    pub fn damage_to(&self, next: &Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        self.visibility.damage_to(next.visibility)
    }

    /// Return whether one absolute pixel is retained by the exact visibility.
    #[must_use]
    pub fn contains_at(&self, x: i32, y: i32) -> bool {
        self.mask.as_ref().map_or_else(
            || {
                self.visibility.visible_bounds().is_some_and(|bounds| {
                    x >= bounds.x
                        && y >= bounds.y
                        && x < bounds
                            .x
                            .saturating_add(i32::try_from(bounds.width).unwrap_or(i32::MAX))
                        && y < bounds
                            .y
                            .saturating_add(i32::try_from(bounds.height).unwrap_or(i32::MAX))
                })
            },
            |mask| mask.contains_at(x, y),
        )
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

    /// Consume the resolution into its rectangular result and optional mask.
    #[must_use]
    pub fn into_parts(self) -> (CrossPlaneClipResult, Option<CrossPlaneClipMask>) {
        (self.visibility, self.mask)
    }
}

/// Alias emphasizing that rounded clipping is the only mask-producing path.
pub type RoundedClipMask = CrossPlaneClipMask;
/// Alias for callers that use the resolved rounded-visibility spelling.
pub type RoundedClipVisibility = CrossPlaneClipVisibility;
