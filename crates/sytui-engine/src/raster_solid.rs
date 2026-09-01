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
    let left = i64::from(bounds.x);
    let top = i64::from(bounds.y);
    let right = left + i64::from(bounds.width);
    let bottom = top + i64::from(bounds.height);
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
    let left = i64::from(bounds.x).max(0);
    let top = i64::from(bounds.y).max(0);
    let right = (i64::from(bounds.x) + i64::from(bounds.width)).min(i64::from(surface.width()));
    let bottom = (i64::from(bounds.y) + i64::from(bounds.height)).min(i64::from(surface.height()));
    if left >= right || top >= bottom {
        return None;
    }
    Some(ClippedRect {
        left: u32::try_from(left).ok()?,
        top: u32::try_from(top).ok()?,
        right: u32::try_from(right).ok()?,
        bottom: u32::try_from(bottom).ok()?,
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

fn blend_pixel(destination: &mut [u8], source: PaintColor) {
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
