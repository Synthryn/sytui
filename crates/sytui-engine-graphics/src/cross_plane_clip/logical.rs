//! Outer visibility in logical cell coordinates and the binding that ties it to a placement.

use super::geometry::{fingerprint_layout_rect, fingerprint_option_layout_rect};
use super::{
    CellSpan, ClipRect, CrossPlaneClipError, CrossPlaneDamage, InteractionRect, LayoutPlacement,
    LayoutRect, LayoutResult, PaintRect, cell_span_fits,
};

/// One resolved outer visibility in logical cell coordinates.
///
/// Device-pixel bounds are intentionally not stored here. A current
/// [`PixelGeometryWitness`](crate::PixelGeometryWitness) and layout identity
/// must be supplied to the pixel adapter before a device rectangle is made.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct CrossPlaneVisibilityBinding {
    layout_geometry_hash: u64,
    placement_id: u64,
    placement_generation: u64,
    placement_source_order: usize,
}

impl CrossPlaneVisibilityBinding {
    pub(crate) const fn new(
        layout_geometry_hash: u64,
        placement_id: u64,
        placement_generation: u64,
        placement_source_order: usize,
    ) -> Self {
        Self { layout_geometry_hash, placement_id, placement_generation, placement_source_order }
    }

    /// Return the layout geometry identity.
    #[must_use]
    pub const fn layout_geometry_hash(self) -> u64 {
        self.layout_geometry_hash
    }

    /// Return the placement identity.
    #[must_use]
    pub const fn placement_id(self) -> u64 {
        self.placement_id
    }

    /// Return the generation of the placement the visibility was resolved for.
    #[must_use]
    pub const fn placement_generation(self) -> u64 {
        self.placement_generation
    }

    /// Return the placement traversal order.
    #[must_use]
    pub const fn placement_source_order(self) -> usize {
        self.placement_source_order
    }
}

/// Resolved logical visibility of a placement: its source box, clip and visible region.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneLogicalVisibility {
    pub(super) source: LayoutRect,
    pub(super) clip: Option<LayoutRect>,
    pub(super) visible: Option<LayoutRect>,
    pub(super) unbounded: bool,
    pub(super) shape_hash: u64,
    pub(super) shape_generation: u64,
    pub(super) requires_mask: bool,
    pub(super) binding: Option<CrossPlaneVisibilityBinding>,
}

impl CrossPlaneLogicalVisibility {
    /// Create a visibility from an already-resolved bound with no clip shape.
    #[must_use]
    pub const fn from_resolved_bound(
        source: LayoutRect,
        clip: Option<LayoutRect>,
        visible: Option<LayoutRect>,
        unbounded: bool,
        binding: Option<CrossPlaneVisibilityBinding>,
    ) -> Self {
        Self::from_resolved_bound_with_shape(source, clip, visible, unbounded, binding, 0, 0, false)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "The internal visibility token fields are kept explicit at this construction boundary."
    )]
    pub(crate) const fn from_resolved_bound_with_shape(
        source: LayoutRect,
        clip: Option<LayoutRect>,
        visible: Option<LayoutRect>,
        unbounded: bool,
        binding: Option<CrossPlaneVisibilityBinding>,
        shape_hash: u64,
        shape_generation: u64,
        requires_mask: bool,
    ) -> Self {
        Self {
            source,
            clip,
            visible,
            unbounded,
            shape_hash,
            shape_generation,
            requires_mask,
            binding,
        }
    }

    /// Return the un-clipped logical source bounds.
    #[must_use]
    pub const fn source_bounds(self) -> LayoutRect {
        self.source
    }

    /// Return the effective logical clip, when one is present.
    #[must_use]
    pub const fn clip_bounds(self) -> Option<LayoutRect> {
        self.clip
    }

    /// Return the canonical logical visible rectangle.
    #[must_use]
    pub const fn visible_bounds(self) -> Option<LayoutRect> {
        self.visible
    }

    /// Return the canonical logical visible rectangle.
    #[must_use]
    pub const fn visible_rect(self) -> Option<LayoutRect> {
        self.visible_bounds()
    }

    /// Return whether any logical cell remains visible.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible.is_some() && !self.requires_mask
    }

    /// Return whether no logical cell remains visible.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        !self.is_visible()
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

    /// Return whether exact rounded coverage is required for this visibility.
    #[must_use]
    pub const fn requires_mask(self) -> bool {
        self.requires_mask
    }

    /// Return whether this visibility can use the rectangular fast path.
    #[must_use]
    pub const fn is_rectangular(self) -> bool {
        !self.requires_mask
    }

    /// Return whether every stored rectangle is well formed.
    #[must_use]
    pub fn is_valid(self) -> bool {
        let valid = |rect: LayoutRect| {
            if rect.width == 0 || rect.height == 0 {
                return false;
            }
            PaintRect::new(rect.x, rect.y, rect.width, rect.height).validate().is_ok()
        };
        valid(self.source) && self.clip.is_none_or(valid) && self.visible.is_none_or(valid)
    }

    /// Return whether the source is visible without clipping.
    #[must_use]
    pub fn is_fully_visible(self) -> bool {
        !self.requires_mask && self.visible == Some(self.source)
    }

    /// Return whether the clip chain is unbounded.
    #[must_use]
    pub const fn is_unbounded(self) -> bool {
        self.unbounded
    }

    /// Return the layout/placement identity captured at resolution time.
    #[must_use]
    pub const fn binding(self) -> Option<CrossPlaneVisibilityBinding> {
        self.binding
    }

    /// Return whether this visibility is bound to an admitted placement.
    #[must_use]
    pub const fn is_bound(self) -> bool {
        self.binding.is_some()
    }

    /// Require this visibility to belong to the supplied layout placement.
    ///
    /// # Errors
    ///
    /// Returns an error when the visibility was resolved without a binding or
    /// belongs to another layout/placement identity.
    pub fn require_binding(
        self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
    ) -> Result<(), CrossPlaneClipError> {
        if self.binding.is_none() {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility is not bound to a placement",
            ));
        }
        self.require_binding_with_hash(layout, placement, layout.geometry_hash())
    }

    pub(crate) fn require_binding_with_hash(
        self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
        layout_geometry_hash: u64,
    ) -> Result<(), CrossPlaneClipError> {
        let Some(binding) = self.binding else {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility is not bound to a placement",
            ));
        };
        if binding.layout_geometry_hash != layout_geometry_hash
            || binding.placement_id != placement.id
            || binding.placement_generation != placement.generation
            || binding.placement_source_order != placement.source_order
        {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility belongs to another layout placement",
            ));
        }
        if layout.placements.get(placement.source_order) != Some(placement) {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility placement is not in the current layout",
            ));
        }
        Ok(())
    }

    /// Return the visible logical bounds used by cell lowering.
    #[must_use]
    pub const fn cell_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds used by placement geometry.
    #[must_use]
    pub const fn placement_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds before device-pixel projection.
    #[must_use]
    pub const fn raster_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds used for resource planning.
    #[must_use]
    pub const fn resource_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds used by hit testing.
    #[must_use]
    pub fn hit_bounds(self) -> Option<InteractionRect> {
        if self.requires_mask {
            return None;
        }
        self.visible.map(|rect| {
            InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
        })
    }

    /// Return the visible logical bounds as a renderer-neutral rectangle.
    #[must_use]
    pub const fn raster_logical_bounds(self) -> Option<PaintRect> {
        if self.requires_mask {
            return None;
        }
        match self.visible {
            Some(rect) => Some(PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            None => None,
        }
    }

    /// Return the visible logical bounds as the lower-layer wire rectangle.
    #[must_use]
    pub fn wire_visible(self) -> Option<ClipRect> {
        self.is_rectangular()
            .then_some(self.visible)
            .flatten()
            .map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether a complete grapheme span fits inside the logical clip.
    #[must_use]
    pub fn contains_cell_span(self, span: &CellSpan) -> bool {
        self.contains_cell_span_at(span, (0, 0))
    }

    /// Return whether a complete grapheme span fits after a frame translation.
    #[must_use]
    pub fn contains_cell_span_at(self, span: &CellSpan, origin: (i32, i32)) -> bool {
        if self.requires_mask {
            return false;
        }
        cell_span_fits(
            self.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            span.row(),
            span.column(),
            span.width(),
            origin,
        )
    }

    /// Return whether a cell span at frame-relative coordinates fits inside
    /// the visible rectangle.
    #[must_use]
    pub fn contains_cell_at(
        self,
        row: usize,
        column: usize,
        width: usize,
        origin: (i32, i32),
    ) -> bool {
        if self.requires_mask {
            return false;
        }
        cell_span_fits(
            self.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            row,
            column,
            width,
            origin,
        )
    }

    /// Compute logical damage needed to move to `next`.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new region union cannot be represented.
    pub fn damage_to(self, next: Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        CrossPlaneDamage::between_logical(self, next)
    }

    /// Return a stable logical geometry fingerprint.
    #[must_use]
    pub fn geometry_hash(self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_layout_rect(&mut hash, self.source);
        fingerprint_option_layout_rect(&mut hash, self.clip);
        fingerprint_option_layout_rect(&mut hash, self.visible);
        hash ^= self.shape_hash;
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(self.requires_mask);
        hash = hash.wrapping_mul(1_099_511_628_211);
        if let Some(binding) = self.binding {
            hash ^= binding.layout_geometry_hash;
            hash = hash.wrapping_mul(1_099_511_628_211);
            hash ^= binding.placement_id;
            hash = hash.wrapping_mul(1_099_511_628_211);
            hash ^= binding.placement_generation;
            hash = hash.wrapping_mul(1_099_511_628_211);
            hash ^= u64::try_from(binding.placement_source_order).unwrap_or(u64::MAX);
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash ^= u64::from(self.unbounded);
        hash.wrapping_mul(1_099_511_628_211)
    }
}
