//! Outer visibility in logical cell coordinates and the binding that ties it to a placement.

use super::{CellSpan, InteractionRect, LayoutRect, PaintRect, cell_span_fits};

/// The layout and placement a logical visibility was resolved for.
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

    /// Return whether a complete grapheme span fits after a frame translation.
    #[must_use]
    pub fn contains_cell_span_at(self, span: &CellSpan, origin: (i32, i32)) -> bool {
        self.contains_cell_at(span.row(), span.column(), span.width(), origin)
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
}
