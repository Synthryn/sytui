//! Allocation-free solid raster primitives for bounded RGBA surfaces.
//!
//! Geometry is expressed in integer device pixels using [`PaintRect`]. The
//! half-open rectangle edges are clipped to the destination before any pixel
//! work, so an offscreen or overflowing paint command is harmless.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "the isolated POC is consumed by later raster lowering tickets")
)]

use crate::{LayoutInsets, PaintColor, PaintRect, RGBA_BYTES_PER_PIXEL, RgbaSurface};

/// Paint one solid rectangle with source-over alpha compositing.
///
/// The rectangle uses half-open edges (`x..x + width`, `y..y + height`) in
/// device pixels. Coordinates outside the surface are clipped. Empty bounds
/// and a zero-alpha color leave the surface unchanged.
pub(crate) fn fill_rect(surface: &mut RgbaSurface, bounds: PaintRect, color: PaintColor) {
    let Some(clip) = clip_rect(surface, bounds) else { return };
    paint_clipped(surface, clip, color);
}

/// Paint only the already resolved cross-plane raster visibility.
pub(crate) fn fill_rect_with_visibility(
    surface: &mut RgbaSurface,
    visibility: crate::CrossPlaneClipResult,
    color: PaintColor,
) {
    if let Some(bounds) = visibility.raster_bounds() {
        fill_rect(surface, bounds, color);
    }
}

/// Paint a solid rectangle through an exact rounded-aware visibility token.
pub(crate) fn fill_rect_with_clip_visibility(
    surface: &mut RgbaSurface,
    visibility: &crate::CrossPlaneClipVisibility,
    color: PaintColor,
) -> Result<(), crate::CrossPlaneClipError> {
    let Some(bounds) = visibility.raster_bounds() else { return Ok(()) };
    fill_rect(surface, bounds, color);
    if let Some(mask) = visibility.mask() {
        mask.apply_to(surface)?;
    }
    Ok(())
}

/// Per-corner radii for [`fill_rounded_rect`]. Negative values are accepted at
/// this small raster boundary and normalize to zero; this keeps malformed
/// style input from becoming a panic or an out-of-bounds write.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct CornerRadii {
    /// Radius at the top-left corner.
    pub top_left: i64,
    /// Radius at the top-right corner.
    pub top_right: i64,
    /// Radius at the bottom-right corner.
    pub bottom_right: i64,
    /// Radius at the bottom-left corner.
    pub bottom_left: i64,
}

impl CornerRadii {
    /// Construct four corner radii in clockwise order.
    #[must_use]
    pub(crate) fn new<TL, TR, BR, BL>(
        top_left: TL,
        top_right: TR,
        bottom_right: BR,
        bottom_left: BL,
    ) -> Self
    where
        TL: Into<i64>,
        TR: Into<i64>,
        BR: Into<i64>,
        BL: Into<i64>,
    {
        Self {
            top_left: top_left.into(),
            top_right: top_right.into(),
            bottom_right: bottom_right.into(),
            bottom_left: bottom_left.into(),
        }
    }

    /// Construct one radius shared by all corners.
    #[must_use]
    pub(crate) fn uniform<R>(radius: R) -> Self
    where
        R: Into<i64> + Copy,
    {
        Self::new(radius, radius, radius, radius)
    }
}

impl From<i32> for CornerRadii {
    fn from(radius: i32) -> Self {
        Self::uniform(radius)
    }
}

impl From<u32> for CornerRadii {
    fn from(radius: u32) -> Self {
        Self::uniform(radius)
    }
}

impl From<[i32; 4]> for CornerRadii {
    fn from([top_left, top_right, bottom_right, bottom_left]: [i32; 4]) -> Self {
        Self::new(top_left, top_right, bottom_right, bottom_left)
    }
}

impl From<[u32; 4]> for CornerRadii {
    fn from([top_left, top_right, bottom_right, bottom_left]: [u32; 4]) -> Self {
        Self::new(top_left, top_right, bottom_right, bottom_left)
    }
}

/// Paint a solid rounded rectangle with binary pixel coverage.
///
/// The rectangle uses half-open edges and is clipped to the destination.
/// `radii` may be one signed radius, four signed radii in clockwise order, or
/// [`CornerRadii`]. Negative values become zero. Adjacent radii are scaled
/// together when they intersect, preserving their proportions without a
/// temporary mask or allocation.
pub(crate) fn fill_rounded_rect<R>(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    radii: R,
    color: PaintColor,
) where
    R: Into<CornerRadii>,
{
    let Some(clip) = clip_rect(surface, bounds) else { return };
    let Some(local_bounds) = surface.to_local_rect(bounds) else { return };
    let radii = normalize_radii(radii.into(), local_bounds.width, local_bounds.height);
    if radii.is_zero() {
        paint_clipped(surface, clip, color);
        return;
    }

    let left = i64::from(local_bounds.x);
    let top = i64::from(local_bounds.y);
    let width = i64::from(local_bounds.width);
    let height = i64::from(local_bounds.height);
    paint_clipped_if(surface, clip, color, |x, y| {
        rounded_rect_contains(x - left, y - top, width, height, radii)
    });
}

/// Paint a rounded rectangle through an exact rounded-aware visibility token.
pub(crate) fn fill_rounded_rect_with_clip_visibility<R>(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    radii: R,
    color: PaintColor,
    visibility: &crate::CrossPlaneClipVisibility,
) -> Result<(), crate::CrossPlaneClipError>
where
    R: Into<CornerRadii>,
{
    if visibility.raster_bounds().is_none() {
        return Ok(());
    }
    fill_rounded_rect(surface, bounds, radii, color);
    if let Some(mask) = visibility.mask() {
        mask.apply_to(surface)?;
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct NormalizedRadii {
    top_left: u64,
    top_right: u64,
    bottom_right: u64,
    bottom_left: u64,
}

impl NormalizedRadii {
    const fn is_zero(self) -> bool {
        self.top_left == 0 && self.top_right == 0 && self.bottom_right == 0 && self.bottom_left == 0
    }
}

fn normalize_radii(radii: CornerRadii, width: u32, height: u32) -> NormalizedRadii {
    let raw = [
        u64::try_from(radii.top_left.max(0)).unwrap_or(0),
        u64::try_from(radii.top_right.max(0)).unwrap_or(0),
        u64::try_from(radii.bottom_right.max(0)).unwrap_or(0),
        u64::try_from(radii.bottom_left.max(0)).unwrap_or(0),
    ];
    let mut scale_numerator = 1_u64;
    let mut scale_denominator = 1_u64;

    for (sum, limit) in [
        (raw[0] + raw[1], u64::from(width)),
        (raw[3] + raw[2], u64::from(width)),
        (raw[0] + raw[3], u64::from(height)),
        (raw[1] + raw[2], u64::from(height)),
    ] {
        if sum > limit
            && u128::from(limit) * u128::from(scale_denominator)
                < u128::from(scale_numerator) * u128::from(sum)
        {
            scale_numerator = limit;
            scale_denominator = sum;
        }
    }

    let scale = |radius| {
        u64::try_from(
            (u128::from(radius) * u128::from(scale_numerator)) / u128::from(scale_denominator),
        )
        .unwrap_or(u64::MAX)
    };
    NormalizedRadii {
        top_left: scale(raw[0]),
        top_right: scale(raw[1]),
        bottom_right: scale(raw[2]),
        bottom_left: scale(raw[3]),
    }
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
pub(crate) fn rounded_rect_contains_uniform_scaled(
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

/// Paint a uniform border around a rectangle.
///
/// A border is inset from the rectangle's outer edge. When its width exceeds
/// one dimension, the border covers that dimension without overflowing the
/// rectangle. The four edge regions are treated as a union, so a corner is
/// composited once rather than once per intersecting edge.
pub(crate) fn fill_border(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    width: u32,
    color: PaintColor,
) {
    fill_border_edges(
        surface,
        bounds,
        LayoutInsets { top: width, right: width, bottom: width, left: width },
        color,
    );
}

/// Paint a per-edge border around a rectangle.
///
/// `widths` is ordered as top, right, bottom, and left. Geometry is clipped
/// before iteration and no temporary mask or allocation is used.
pub(crate) fn fill_border_edges(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    widths: LayoutInsets,
    color: PaintColor,
) {
    if widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0 {
        return;
    }
    let Some(clip) = clip_rect(surface, bounds) else { return };
    let Some(local_bounds) = surface.to_local_rect(bounds) else { return };
    let left = i64::from(local_bounds.x);
    let top = i64::from(local_bounds.y);
    let right = left + i64::from(local_bounds.width);
    let bottom = top + i64::from(local_bounds.height);
    let border_left = i64::from(widths.left);
    let border_right = i64::from(widths.right);
    let border_top = i64::from(widths.top);
    let border_bottom = i64::from(widths.bottom);

    paint_clipped_if(surface, clip, color, |x, y| {
        let local_x = x - left;
        let local_y = y - top;
        local_x < border_left
            || local_x >= right - left - border_right
            || local_y < border_top
            || local_y >= bottom - top - border_bottom
    });
}

#[derive(Clone, Copy)]
struct ClippedRect {
    left: u32,
    top: u32,
    right: u32,
    bottom: u32,
}

fn clip_rect(surface: &RgbaSurface, bounds: PaintRect) -> Option<ClippedRect> {
    let destination = surface.absolute_bounds();
    let visible =
        crate::cross_plane_clip::intersect_paint_rects(bounds, destination).ok().flatten()?;
    let visible = surface.to_local_rect(visible)?;
    Some(ClippedRect {
        left: u32::try_from(visible.x).ok()?,
        top: u32::try_from(visible.y).ok()?,
        right: visible
            .x
            .checked_add(i32::try_from(visible.width).ok()?)
            .and_then(|value| u32::try_from(value).ok())?,
        bottom: visible
            .y
            .checked_add(i32::try_from(visible.height).ok()?)
            .and_then(|value| u32::try_from(value).ok())?,
    })
}

fn paint_clipped(surface: &mut RgbaSurface, clip: ClippedRect, color: PaintColor) {
    paint_clipped_if(surface, clip, color, |_, _| true);
}

fn paint_clipped_if<F>(
    surface: &mut RgbaSurface,
    clip: ClippedRect,
    color: PaintColor,
    mut should_paint: F,
) where
    F: FnMut(i64, i64) -> bool,
{
    if color.alpha == 0 {
        return;
    }
    let stride = surface.stride();
    let Some(pixel_width) = usize::try_from(clip.right - clip.left).ok() else { return };
    let Some(left) = usize::try_from(clip.left).ok() else { return };
    let data = surface.data_mut();
    for y in clip.top..clip.bottom {
        let row_start = usize::try_from(y).ok().and_then(|row| row.checked_mul(stride));
        let Some(row_start) = row_start else { return };
        let start = row_start.saturating_add(left * RGBA_BYTES_PER_PIXEL);
        let end = start.saturating_add(pixel_width * RGBA_BYTES_PER_PIXEL);
        let Some(row) = data.get_mut(start..end) else { return };
        for (column, pixel) in row.chunks_exact_mut(RGBA_BYTES_PER_PIXEL).enumerate() {
            let Ok(x) = i64::try_from(left.saturating_add(column)) else {
                return;
            };
            if should_paint(x, i64::from(y)) {
                blend_pixel(pixel, color);
            }
        }
    }
}

pub(crate) fn blend_pixel(destination: &mut [u8], source: PaintColor) {
    let source_alpha = u32::from(source.alpha);
    if source_alpha == u32::from(u8::MAX) {
        destination[..RGBA_BYTES_PER_PIXEL].copy_from_slice(&[
            source.red,
            source.green,
            source.blue,
            source.alpha,
        ]);
        return;
    }

    let destination_alpha = u32::from(destination[3]);
    let output_alpha_numerator =
        source_alpha * 255 + destination_alpha * (u32::from(u8::MAX) - source_alpha);
    let output_alpha = (output_alpha_numerator + 127) / 255;
    if output_alpha == 0 {
        return;
    }
    for (index, channel) in [source.red, source.green, source.blue].into_iter().enumerate() {
        let numerator = u32::from(channel) * source_alpha * 255
            + u32::from(destination[index])
                * destination_alpha
                * (u32::from(u8::MAX) - source_alpha);
        destination[index] =
            u8::try_from((numerator + output_alpha_numerator / 2) / output_alpha_numerator)
                .unwrap_or(u8::MAX);
    }
    destination[3] = u8::try_from(output_alpha).unwrap_or(u8::MAX);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RgbaSurfaceError;

    fn rgba(red: u8, green: u8, blue: u8, alpha: u8) -> PaintColor {
        PaintColor::rgba(red, green, blue, alpha)
    }

    #[test]
    fn fill_is_clipped_to_negative_and_overflowing_device_bounds() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(4, 3)?;
        fill_rect(&mut surface, PaintRect::new(-2, -1, u32::MAX, u32::MAX), rgba(1, 2, 3, 255));
        assert!(surface.data().chunks_exact(4).all(|pixel| pixel == [1, 2, 3, 255]));
        Ok(())
    }

    #[test]
    fn fill_uses_half_open_edges_and_degenerate_bounds_are_empty() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(4, 3)?;
        fill_rect(&mut surface, PaintRect::new(1, 1, 2, 1), rgba(8, 9, 10, 255));
        assert_eq!(surface.pixel(0, 1), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(1, 1), Some([8, 9, 10, 255]));
        assert_eq!(surface.pixel(2, 1), Some([8, 9, 10, 255]));
        assert_eq!(surface.pixel(3, 1), Some([0, 0, 0, 0]));
        fill_rect(&mut surface, PaintRect::new(0, 0, 0, 3), rgba(255, 0, 0, 255));
        assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
        Ok(())
    }

    #[test]
    fn resolved_visibility_bounds_solid_raster_work() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(4, 1)?;
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(1, 0, 2, 1)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(0, 0, 4, 1)).expect("visibility");
        fill_rect_with_visibility(&mut surface, visibility, rgba(8, 9, 10, 255));
        assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(1, 0), Some([8, 9, 10, 255]));
        assert_eq!(surface.pixel(2, 0), Some([8, 9, 10, 255]));
        assert_eq!(surface.pixel(3, 0), Some([0, 0, 0, 0]));
        Ok(())
    }

    #[test]
    fn rounded_visibility_requires_the_exact_mask_for_raster_output() -> Result<(), RgbaSurfaceError>
    {
        let chain = crate::CrossPlaneClipChain::from_paint_chain(
            crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(
                PaintRect::new(0, 0, 4, 4),
                2,
            ))
            .expect("rounded clip"),
        )
        .expect("cross-plane clip");
        let resolved =
            chain.resolve_with_mask(PaintRect::new(0, 0, 4, 4)).expect("rounded visibility");
        let color = rgba(8, 9, 10, 255);

        let mut legacy = RgbaSurface::new(4, 4)?;
        fill_rect_with_visibility(&mut legacy, resolved.visibility(), color);
        assert!(legacy.data().iter().all(|byte| *byte == 0));

        let mut exact = RgbaSurface::new(4, 4)?;
        fill_rect_with_clip_visibility(&mut exact, &resolved, color).expect("mask applies");
        assert_eq!(exact.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(exact.pixel(1, 1), Some([8, 9, 10, 255]));

        exact.clear();
        fill_rounded_rect_with_clip_visibility(
            &mut exact,
            PaintRect::new(0, 0, 4, 4),
            2_u32,
            color,
            &resolved,
        )
        .expect("rounded raster applies");
        assert_eq!(exact.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(exact.pixel(1, 1), Some([8, 9, 10, 255]));
        Ok(())
    }

    #[test]
    fn nonzero_visibility_origin_is_preserved_and_translated_once() {
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(3, 2, 2, 1)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(3, 2, 2, 1)).expect("visibility");
        let mut surface = RgbaSurface::from_cross_plane_visibility(
            visibility,
            crate::RgbaSurfaceLimits::default(),
        )
        .expect("allocation")
        .expect("visible surface");
        assert_eq!(surface.origin(), (3, 2));
        assert_eq!(surface.absolute_bounds(), PaintRect::new(3, 2, 2, 1));
        fill_rect_with_visibility(&mut surface, visibility, rgba(8, 9, 10, 255));
        assert_eq!(surface.pixel(0, 0), Some([8, 9, 10, 255]));
        assert_eq!(surface.pixel(1, 0), Some([8, 9, 10, 255]));
    }

    #[test]
    fn uniform_border_paints_each_edge_once() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(5, 4)?;
        fill_border(&mut surface, PaintRect::new(1, 1, 3, 2), 1, rgba(20, 30, 40, 255));
        for y in 0..4 {
            for x in 0..5 {
                let expected = if (1..4).contains(&x) && (1..3).contains(&y) {
                    [20, 30, 40, 255]
                } else {
                    [0, 0, 0, 0]
                };
                assert_eq!(surface.pixel(x, y), Some(expected), "pixel ({x},{y})");
            }
        }
        Ok(())
    }

    #[test]
    fn per_edge_widths_are_independent_and_clipped() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(5, 4)?;
        fill_border_edges(
            &mut surface,
            PaintRect::new(-1, 1, 5, 2),
            LayoutInsets { top: 1, right: 2, bottom: 1, left: 1 },
            rgba(50, 60, 70, 255),
        );
        assert_eq!(surface.pixel(0, 1), Some([50, 60, 70, 255]));
        assert_eq!(surface.pixel(1, 1), Some([50, 60, 70, 255]));
        assert_eq!(surface.pixel(2, 1), Some([50, 60, 70, 255]));
        assert_eq!(surface.pixel(2, 2), Some([50, 60, 70, 255]));
        assert_eq!(surface.pixel(3, 2), Some([50, 60, 70, 255]));
        Ok(())
    }

    #[test]
    fn transparent_and_semitransparent_colors_composite_deterministically()
    -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(2, 1)?;
        fill_rect(&mut surface, PaintRect::new(0, 0, 2, 1), rgba(255, 255, 255, 255));
        fill_rect(&mut surface, PaintRect::new(0, 0, 1, 1), rgba(255, 0, 0, 128));
        fill_rect(&mut surface, PaintRect::new(1, 0, 1, 1), rgba(1, 2, 3, 0));
        assert_eq!(surface.pixel(0, 0), Some([255, 127, 127, 255]));
        assert_eq!(surface.pixel(1, 0), Some([255, 255, 255, 255]));
        Ok(())
    }

    #[test]
    fn rounded_rect_has_symmetric_binary_corner_coverage() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(5, 5)?;
        fill_rounded_rect(&mut surface, PaintRect::new(0, 0, 5, 5), 2_u32, rgba(1, 2, 3, 255));
        for y in 0..5 {
            for x in 0..5 {
                let corner = (x == 0 || x == 4) && (y == 0 || y == 4);
                assert_eq!(surface.pixel(x, y).is_some_and(|pixel| pixel[3] != 0), !corner);
            }
        }
        Ok(())
    }

    #[test]
    fn per_corner_radii_clamp_negative_values_and_scale_intersections() {
        let normalized = normalize_radii(CornerRadii::new(-1, 9, 9, 9), 10, 8);
        assert_eq!(normalized.top_left, 0);
        assert_eq!(normalized.top_right, 4);
        assert_eq!(normalized.bottom_right, 4);
        assert_eq!(normalized.bottom_left, 4);
        assert!(normalized.top_right + normalized.bottom_right <= 8);
        assert!(normalized.top_left + normalized.top_right <= 10);
    }

    #[test]
    fn diagonal_corner_constraints_are_conjunctive() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(2, 2)?;
        fill_rounded_rect(
            &mut surface,
            PaintRect::new(0, 0, 2, 2),
            CornerRadii::new(2, 0, 2, 0),
            rgba(7, 8, 9, 255),
        );
        assert_eq!(surface.pixel(1, 1), Some([0, 0, 0, 0]));

        surface.fill([0, 0, 0, 0]);
        fill_rounded_rect(
            &mut surface,
            PaintRect::new(0, 0, 2, 2),
            CornerRadii::new(0, 2, 0, 2),
            rgba(7, 8, 9, 255),
        );
        assert_eq!(surface.pixel(0, 1), Some([0, 0, 0, 0]));
        Ok(())
    }

    fn expected_rounded_rect_contains(
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        radii: NormalizedRadii,
    ) -> bool {
        let center_x = i64::from(2 * x + 1);
        let center_y = i64::from(2 * y + 1);
        let width_center = u64::from(2 * width);
        let height_center = u64::from(2 * height);
        [
            (
                center_x < i64::try_from(2 * radii.top_left).unwrap_or(i64::MAX)
                    && center_y < i64::try_from(2 * radii.top_left).unwrap_or(i64::MAX),
                in_corner_circle(
                    center_x,
                    center_y,
                    radii.top_left,
                    radii.top_left,
                    radii.top_left,
                ),
            ),
            (
                center_x >= i64::try_from(width_center - 2 * radii.top_right).unwrap_or(i64::MIN)
                    && center_y < i64::try_from(2 * radii.top_right).unwrap_or(i64::MAX),
                in_corner_circle(
                    center_x,
                    center_y,
                    u64::from(width) - radii.top_right,
                    radii.top_right,
                    radii.top_right,
                ),
            ),
            (
                center_x
                    >= i64::try_from(width_center - 2 * radii.bottom_right).unwrap_or(i64::MIN)
                    && center_y
                        >= i64::try_from(height_center - 2 * radii.bottom_right)
                            .unwrap_or(i64::MIN),
                in_corner_circle(
                    center_x,
                    center_y,
                    u64::from(width) - radii.bottom_right,
                    u64::from(height) - radii.bottom_right,
                    radii.bottom_right,
                ),
            ),
            (
                center_x < i64::try_from(2 * radii.bottom_left).unwrap_or(i64::MAX)
                    && center_y
                        >= i64::try_from(height_center - 2 * radii.bottom_left).unwrap_or(i64::MIN),
                in_corner_circle(
                    center_x,
                    center_y,
                    radii.bottom_left,
                    u64::from(height) - radii.bottom_left,
                    radii.bottom_left,
                ),
            ),
        ]
        .into_iter()
        .filter(|(matches, _)| *matches)
        .all(|(_, inside)| inside)
    }

    #[test]
    fn rounded_rect_contains_matches_all_corner_constraints_for_small_geometry() {
        for width in 1_u32..=6 {
            for height in 1_u32..=6 {
                for top_left in 0_i32..=5 {
                    for top_right in 0_i32..=5 {
                        for bottom_right in 0_i32..=5 {
                            for bottom_left in 0_i32..=5 {
                                let radii = normalize_radii(
                                    CornerRadii::new(
                                        top_left,
                                        top_right,
                                        bottom_right,
                                        bottom_left,
                                    ),
                                    width,
                                    height,
                                );
                                for y in 0..height {
                                    for x in 0..width {
                                        assert_eq!(
                                            rounded_rect_contains(
                                                i64::from(x),
                                                i64::from(y),
                                                i64::from(width),
                                                i64::from(height),
                                                radii,
                                            ),
                                            expected_rounded_rect_contains(
                                                x, y, width, height, radii,
                                            ),
                                            "geometry {width}x{height}, radii {top_left},{top_right},{bottom_right},{bottom_left}, pixel {x},{y}",
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn full_u32_radius_is_retained_and_large_clipped_geometry_is_bounded()
    -> Result<(), RgbaSurfaceError> {
        let radii = CornerRadii::new(u32::MAX, 0, 0, 0);
        assert_eq!(radii.top_left, i64::from(u32::MAX));
        assert_eq!(normalize_radii(radii, u32::MAX, u32::MAX).top_left, u64::from(u32::MAX));

        let mut surface = RgbaSurface::new(2, 2)?;
        let capacity = surface.capacity();
        fill_rounded_rect(
            &mut surface,
            PaintRect::new(-2, -2, u32::MAX, u32::MAX),
            radii,
            rgba(4, 5, 6, 255),
        );
        assert_eq!(surface.capacity(), capacity);
        Ok(())
    }

    #[test]
    fn per_corner_radii_keep_unrounded_corners_filled() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(6, 4)?;
        fill_rounded_rect(
            &mut surface,
            PaintRect::new(0, 0, 6, 4),
            CornerRadii::new(2, 0, 0, 2),
            rgba(7, 8, 9, 255),
        );
        assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(5, 0), Some([7, 8, 9, 255]));
        assert_eq!(surface.pixel(0, 3), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(5, 3), Some([7, 8, 9, 255]));
        Ok(())
    }

    #[test]
    fn rounded_rect_is_clipped_and_zero_sized_geometry_is_empty() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(4, 3)?;
        fill_rounded_rect(
            &mut surface,
            PaintRect::new(-2, -1, 6, 4),
            CornerRadii::new(2, 3, 4, -5),
            rgba(4, 5, 6, 255),
        );
        assert_eq!(surface.pixel(0, 0), Some([4, 5, 6, 255]));
        assert_eq!(surface.pixel(2, 2), Some([4, 5, 6, 255]));

        let before = surface.clone();
        fill_rounded_rect(
            &mut surface,
            PaintRect::new(0, 0, 0, u32::MAX),
            u32::MAX,
            rgba(9, 8, 7, 255),
        );
        assert_eq!(surface, before);
        Ok(())
    }

    #[test]
    fn rounded_rect_preserves_source_over_alpha_and_surface_capacity()
    -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(2, 1)?;
        surface.fill([255, 255, 255, 255]);
        let capacity = surface.capacity();
        fill_rounded_rect(&mut surface, PaintRect::new(0, 0, 2, 1), 1_u32, rgba(255, 0, 0, 128));
        assert_eq!(surface.pixel(0, 0), Some([255, 127, 127, 255]));
        assert_eq!(surface.pixel(1, 0), Some([255, 127, 127, 255]));
        assert_eq!(surface.capacity(), capacity);
        Ok(())
    }

    #[test]
    fn huge_geometry_does_not_change_surface_capacity() -> Result<(), RgbaSurfaceError> {
        let mut surface = RgbaSurface::new(8, 8)?;
        let capacity = surface.capacity();
        fill_border_edges(
            &mut surface,
            PaintRect::new(i32::MAX, i32::MAX, u32::MAX, u32::MAX),
            LayoutInsets { top: u32::MAX, right: u32::MAX, bottom: u32::MAX, left: u32::MAX },
            rgba(1, 2, 3, 255),
        );
        assert_eq!(surface.capacity(), capacity);
        assert!(surface.data().iter().all(|byte| *byte == 0));
        Ok(())
    }
}
