//! Binary pixel-center containment for rounded clip masks.
//!
//! Cell visibility and hit regions use whole-pixel decisions; antialiased
//! raster coverage lives in the raster painter.

use crate::PaintRect;

#[derive(Clone, Copy)]
struct NormalizedRadii {
    top_left: u64,
    top_right: u64,
    bottom_right: u64,
    bottom_left: u64,
}

fn rounded_rect_contains(
    local_x: i64,
    local_y: i64,
    width: i64,
    height: i64,
    radii: NormalizedRadii,
) -> bool {
    if local_x < 0 || local_y < 0 || local_x >= width || local_y >= height {
        return false;
    }

    // Twice the pixel center keeps the circle test exact without floating
    // point and avoids boundary seams between the four corner branches.
    let center_x = 2 * local_x + 1;
    let center_y = 2 * local_y + 1;
    let width = u64::try_from(width).unwrap_or(0);
    let height = u64::try_from(height).unwrap_or(0);
    let width_center = 2 * width;
    let height_center = 2 * height;

    if center_x < i64::try_from(2 * radii.top_left).unwrap_or(i64::MAX)
        && center_y < i64::try_from(2 * radii.top_left).unwrap_or(i64::MAX)
        && !in_corner_circle(center_x, center_y, radii.top_left, radii.top_left, radii.top_left)
    {
        return false;
    }
    if center_x >= i64::try_from(width_center - 2 * radii.top_right).unwrap_or(i64::MIN)
        && center_y < i64::try_from(2 * radii.top_right).unwrap_or(i64::MAX)
        && !in_corner_circle(
            center_x,
            center_y,
            width - radii.top_right,
            radii.top_right,
            radii.top_right,
        )
    {
        return false;
    }
    if center_x >= i64::try_from(width_center - 2 * radii.bottom_right).unwrap_or(i64::MIN)
        && center_y >= i64::try_from(height_center - 2 * radii.bottom_right).unwrap_or(i64::MIN)
        && !in_corner_circle(
            center_x,
            center_y,
            width - radii.bottom_right,
            height - radii.bottom_right,
            radii.bottom_right,
        )
    {
        return false;
    }
    if center_x < i64::try_from(2 * radii.bottom_left).unwrap_or(i64::MAX)
        && center_y >= i64::try_from(height_center - 2 * radii.bottom_left).unwrap_or(i64::MIN)
        && !in_corner_circle(
            center_x,
            center_y,
            radii.bottom_left,
            height - radii.bottom_left,
            radii.bottom_left,
        )
    {
        return false;
    }
    true
}

/// Test one pixel center against a uniformly rounded rectangle whose x/y
/// radii may differ after an axis-aligned scale transform.
///
/// This is shared with cross-plane clip masks so rounded clipping and rounded
/// fills use the same binary pixel convention. The supplied rectangle is in
/// absolute coordinates and the pixel coordinate is its absolute top-left
/// corner.
pub(super) fn rounded_rect_contains_uniform_scaled(
    bounds: PaintRect,
    radius_x: u64,
    radius_y: u64,
    x: i64,
    y: i64,
) -> bool {
    let Some(local_x) = x.checked_sub(i64::from(bounds.x)) else { return false };
    let Some(local_y) = y.checked_sub(i64::from(bounds.y)) else { return false };
    let width = i64::from(bounds.width);
    let height = i64::from(bounds.height);
    if local_x < 0 || local_y < 0 || local_x >= width || local_y >= height {
        return false;
    }
    let width = u64::try_from(width).unwrap_or(0);
    let height = u64::try_from(height).unwrap_or(0);
    let radius_x = radius_x.min(width / 2);
    let radius_y = radius_y.min(height / 2);
    if radius_x == 0 || radius_y == 0 {
        return true;
    }
    if radius_x == radius_y {
        let radius = radius_x;
        return rounded_rect_contains(
            local_x,
            local_y,
            i64::try_from(width).unwrap_or(i64::MAX),
            i64::try_from(height).unwrap_or(i64::MAX),
            NormalizedRadii {
                top_left: radius,
                top_right: radius,
                bottom_right: radius,
                bottom_left: radius,
            },
        );
    }

    let center_x = i128::from(local_x) * 2 + 1;
    let center_y = i128::from(local_y) * 2 + 1;
    let width_center = i128::from(width) * 2;
    let height_center = i128::from(height) * 2;
    let radius_x = i128::from(radius_x) * 2;
    let radius_y = i128::from(radius_y) * 2;

    if center_x < radius_x
        && center_y < radius_y
        && !in_corner_ellipse(center_x, center_y, radius_x, radius_y, radius_x, radius_y)
    {
        return false;
    }
    if center_x >= width_center - radius_x
        && center_y < radius_y
        && !in_corner_ellipse(
            center_x,
            center_y,
            width_center - radius_x,
            radius_y,
            radius_x,
            radius_y,
        )
    {
        return false;
    }
    if center_x >= width_center - radius_x
        && center_y >= height_center - radius_y
        && !in_corner_ellipse(
            center_x,
            center_y,
            width_center - radius_x,
            height_center - radius_y,
            radius_x,
            radius_y,
        )
    {
        return false;
    }
    if center_x < radius_x
        && center_y >= height_center - radius_y
        && !in_corner_ellipse(
            center_x,
            center_y,
            radius_x,
            height_center - radius_y,
            radius_x,
            radius_y,
        )
    {
        return false;
    }
    true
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

fn in_corner_circle(pixel_x: i64, pixel_y: i64, corner_x: u64, corner_y: u64, radius: u64) -> bool {
    let radius = i128::from(radius) * 2;
    let dx = i128::from(pixel_x) - i128::from(corner_x) * 2;
    let dy = i128::from(pixel_y) - i128::from(corner_y) * 2;
    dx * dx + dy * dy <= radius * radius
}
