//! Binary pixel-center containment for rounded clip masks.
//!
//! Cell visibility and hit regions use whole-pixel decisions; antialiased
//! raster coverage lives in the raster painter.

use crate::PaintRect;

/// Elliptical radii `(x, y)` of each corner, clockwise from the top-left.
pub(super) type ScaledCornerRadii = [(u64, u64); 4];

/// Test one pixel center against a rounded rectangle whose corners may each
/// have their own elliptical radii (after an axis-aligned scale transform).
///
/// This is shared with cross-plane clip masks so rounded clipping and rounded
/// fills use the same binary pixel convention. The supplied rectangle is in
/// absolute coordinates and the pixel coordinate is its absolute top-left
/// corner.
pub(super) fn rounded_rect_contains_scaled(
    bounds: PaintRect,
    radii: ScaledCornerRadii,
    x: i64,
    y: i64,
) -> bool {
    let Some(local_x) = x.checked_sub(i64::from(bounds.x)) else { return false };
    let Some(local_y) = y.checked_sub(i64::from(bounds.y)) else { return false };
    let width = u64::from(bounds.width);
    let height = u64::from(bounds.height);
    if local_x < 0 || local_y < 0 || local_x >= i64::from(bounds.width) {
        return false;
    }
    if local_y >= i64::from(bounds.height) {
        return false;
    }
    // Twice the pixel center keeps the test exact without floating point and
    // avoids boundary seams between the four corner branches.
    let center_x = i128::from(local_x) * 2 + 1;
    let center_y = i128::from(local_y) * 2 + 1;
    let width_center = i128::from(width) * 2;
    let height_center = i128::from(height) * 2;
    let doubled = |(radius_x, radius_y): (u64, u64)| {
        (i128::from(radius_x.min(width / 2)) * 2, i128::from(radius_y.min(height / 2)) * 2)
    };
    let [top_left, top_right, bottom_right, bottom_left] = radii.map(doubled);
    let corners = [
        (top_left, center_x < top_left.0, center_y < top_left.1, top_left.0, top_left.1),
        (
            top_right,
            center_x >= width_center - top_right.0,
            center_y < top_right.1,
            width_center - top_right.0,
            top_right.1,
        ),
        (
            bottom_right,
            center_x >= width_center - bottom_right.0,
            center_y >= height_center - bottom_right.1,
            width_center - bottom_right.0,
            height_center - bottom_right.1,
        ),
        (
            bottom_left,
            center_x < bottom_left.0,
            center_y >= height_center - bottom_left.1,
            bottom_left.0,
            height_center - bottom_left.1,
        ),
    ];
    corners.into_iter().all(|((radius_x, radius_y), in_x, in_y, corner_x, corner_y)| {
        radius_x == 0
            || radius_y == 0
            || !(in_x && in_y)
            || in_corner_ellipse(center_x, center_y, corner_x, corner_y, radius_x, radius_y)
    })
}

fn in_corner_ellipse(
    pixel_x: i128,
    pixel_y: i128,
    corner_x: i128,
    corner_y: i128,
    radius_x: i128,
    radius_y: i128,
) -> bool {
    let dx = pixel_x - corner_x;
    let dy = pixel_y - corner_y;
    dx * dx * radius_y * radius_y + dy * dy * radius_x * radius_x
        <= radius_x * radius_x * radius_y * radius_y
}
