use super::{
    types::{
        MAX_PAINT_CLIPS, MAX_PAINT_DIMENSION, PAINT_TRANSFORM_IDENTITY, PaintError, PaintLimits,
    },
    validation::{admit_clip_entries, validate_point, validate_rect, validate_transform},
};

mod chain;
mod clip;
mod color;
pub use chain::*;
pub use clip::*;
pub use color::*;

/// A signed point in renderer-neutral coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintPoint {
    /// Horizontal coordinate.
    pub x: i32,
    /// Vertical coordinate.
    pub y: i32,
}

impl PaintPoint {
    /// Construct a point without applying admission limits.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }

    /// Validate this point against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either coordinate is outside the paint bound.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_point(self, MAX_PAINT_DIMENSION, "paint point")
    }
}

/// A non-empty signed rectangle in renderer-neutral coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct PaintRect {
    /// Horizontal origin.
    pub x: i32,
    /// Vertical origin.
    pub y: i32,
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

impl PaintRect {
    /// Construct a rectangle without applying admission limits.
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    /// Construct and validate against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the rectangle is empty or exceeds paint bounds.
    pub fn try_new(x: i32, y: i32, width: u32, height: u32) -> Result<Self, PaintError> {
        let rect = Self::new(x, y, width, height);
        rect.validate()?;
        Ok(rect)
    }

    /// Validate against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the rectangle is empty or exceeds paint bounds.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_rect(self, MAX_PAINT_DIMENSION, "paint rectangle")
    }
}

/// Metadata retained for later stacking resolution.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct StackingMetadata {
    /// Author-provided z-index.
    pub z_index: i32,
    /// Stable source order used to break equal z-indices.
    pub order: u64,
    /// Whether this node starts an isolated stacking context.
    pub context: bool,
}

impl StackingMetadata {
    /// Construct stacking metadata for a paint node.
    #[must_use]
    pub const fn new(z_index: i32, order: u64, context: bool) -> Self {
        Self { z_index, order, context }
    }

    /// Construct metadata for an isolated stacking context.
    #[must_use]
    pub const fn isolated(z_index: i32, order: u64) -> Self {
        Self::new(z_index, order, true)
    }

    /// Replace the signed z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Replace the stable source-order hint.
    #[must_use]
    pub const fn with_order(mut self, order: u64) -> Self {
        self.order = order;
        self
    }

    /// Alias for [`Self::with_order`].
    #[must_use]
    pub const fn with_source_order(self, order: u64) -> Self {
        self.with_order(order)
    }

    /// Replace the isolation flag.
    #[must_use]
    pub const fn with_isolation(mut self, isolated: bool) -> Self {
        self.context = isolated;
        self
    }

    /// Return whether the metadata starts an isolated context.
    #[must_use]
    pub const fn is_isolated(self) -> bool {
        self.context
    }

    /// Alias for [`Self::is_isolated`].
    #[must_use]
    pub const fn isolation(self) -> bool {
        self.is_isolated()
    }
}

/// Paint-prefixed spelling for `StackingMetadata`.
pub type PaintStacking = StackingMetadata;

/// The square each rounded corner of `bounds` occupies, with the radius the
/// rasterizer uses (clamped to half the shorter side).
pub(crate) fn corner_squares(
    bounds: PaintRect,
    radii: CornerRadii,
) -> impl Iterator<Item = PaintRect> {
    let limit = bounds.width.min(bounds.height).div_ceil(2);
    [
        (radii.top_left, false, false),
        (radii.top_right, true, false),
        (radii.bottom_right, true, true),
        (radii.bottom_left, false, true),
    ]
    .into_iter()
    .filter_map(move |(radius, at_right, at_bottom)| {
        let radius = radius.min(limit);
        if radius == 0 {
            return None;
        }
        let inset = |length: u32| i32::try_from(length - radius).ok();
        let x = if at_right { bounds.x.checked_add(inset(bounds.width)?)? } else { bounds.x };
        let y = if at_bottom { bounds.y.checked_add(inset(bounds.height)?)? } else { bounds.y };
        Some(PaintRect::new(x, y, radius, radius))
    })
}

/// Sub-pixel units per device pixel in the arc test: quarters keep the
/// half-pixel radius clamp exact and leave room for the slack.
const ARC_UNITS: i64 = 4;

/// Whether a `bounds` box rounded by `radii` contains `inner`, which lies
/// within `bounds`: a rounded clip then cuts `inner` exactly as its bounding
/// rectangle does. A crossing of up to a quarter pixel counts as inside: no
/// glyph inks the very corner of its cell.
pub(crate) fn arcs_clear_of(bounds: PaintRect, radii: CornerRadii, inner: PaintRect) -> bool {
    let scaled = |origin: i32, extent: u32| {
        let start = ARC_UNITS * i64::from(origin);
        (start, start + ARC_UNITS * i64::from(extent))
    };
    let ((left, right), (top, bottom)) =
        (scaled(bounds.x, bounds.width), scaled(bounds.y, bounds.height));
    let ((inner_left, inner_right), (inner_top, inner_bottom)) =
        (scaled(inner.x, inner.width), scaled(inner.y, inner.height));
    // The rasterizer clamps a radius to half the shorter side.
    let limit = ARC_UNITS / 2 * i64::from(bounds.width.min(bounds.height));
    // A convex shape contains a rectangle when it contains its corners, and
    // only the corner of `inner` nearest an arc can lie beyond it.
    [
        (radii.top_left, left, top, 1, 1, inner_left, inner_top),
        (radii.top_right, right, top, -1, 1, inner_right, inner_top),
        (radii.bottom_right, right, bottom, -1, -1, inner_right, inner_bottom),
        (radii.bottom_left, left, bottom, 1, -1, inner_left, inner_bottom),
    ]
    .into_iter()
    .all(|(radius, corner_x, corner_y, toward_x, toward_y, x, y)| {
        let radius = (ARC_UNITS * i64::from(radius)).min(limit);
        let (center_x, center_y) = (corner_x + toward_x * radius, corner_y + toward_y * radius);
        let (beyond_x, beyond_y) = ((center_x - x) * toward_x, (center_y - y) * toward_y);
        if beyond_x <= 0 || beyond_y <= 0 {
            return true;
        }
        let reach = radius + 1;
        beyond_x * beyond_x + beyond_y * beyond_y <= reach * reach
    })
}

#[cfg(test)]
mod arc_tests {
    use super::{CornerRadii, PaintRect, arcs_clear_of};

    const BOX: PaintRect = PaintRect::new(0, 0, 100, 40);

    #[test]
    fn a_rectangle_is_inside_until_its_nearest_corner_passes_the_arc() {
        let radii = CornerRadii::uniform(20);
        assert!(arcs_clear_of(BOX, radii, PaintRect::new(20, 0, 60, 40)), "between the arcs");
        assert!(arcs_clear_of(BOX, radii, PaintRect::new(6, 6, 10, 10)), "tucked under the arc");
        assert!(!arcs_clear_of(BOX, radii, PaintRect::new(2, 2, 10, 10)), "past the top-left arc");
        assert!(
            !arcs_clear_of(BOX, radii, PaintRect::new(88, 28, 10, 10)),
            "past the bottom-right arc"
        );
    }

    #[test]
    fn only_a_rounded_corner_can_cut() {
        let radii = CornerRadii { top_left: 20, top_right: 0, bottom_right: 0, bottom_left: 0 };
        assert!(arcs_clear_of(BOX, radii, PaintRect::new(90, 0, 10, 10)), "a square corner");
        assert!(!arcs_clear_of(BOX, radii, PaintRect::new(0, 0, 10, 10)), "the rounded one");
    }

    #[test]
    fn a_crossing_of_a_fraction_of_a_pixel_counts_as_inside() {
        // A 38-pixel-tall pill has 19-pixel arcs; a cell starting 18 pixels in
        // crosses the arc by a fraction of a pixel at its corner.
        let pill = PaintRect::new(0, 0, 180, 38);
        let radii = CornerRadii::uniform(19);
        assert!(arcs_clear_of(pill, radii, PaintRect::new(18, 0, 18, 38)));
        assert!(
            !arcs_clear_of(pill, radii, PaintRect::new(12, 0, 18, 38)),
            "where the arc is a pixel deep"
        );
        let hairline = CornerRadii::uniform(1);
        assert!(!arcs_clear_of(BOX, hairline, BOX), "a one-pixel radius still cuts the box corner");
    }
}
