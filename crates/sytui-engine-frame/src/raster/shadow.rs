use super::{FramePipelineError, Mask, PaintRect, blur_mask, raster_error};

/// Blur reads beyond the destination: clipping the source first darkens cropped
/// outer shadows and invents edges in inset shadows.
pub(super) fn padded_shadow_mask(
    bounds: PaintRect,
    padding: u32,
) -> Result<Mask, FramePipelineError> {
    let dimensions = || raster_error("shadow mask dimensions overflowed");
    let padding = padding.checked_mul(2).ok_or_else(dimensions)?;
    let width = bounds.width.checked_add(padding).ok_or_else(dimensions)?;
    let height = bounds.height.checked_add(padding).ok_or_else(dimensions)?;
    Mask::new(width, height).ok_or_else(dimensions)
}

pub(super) fn finish_shadow_mask(
    mut mask: Mask,
    bounds: PaintRect,
    blur_radius: u32,
) -> Result<Mask, FramePipelineError> {
    if blur_radius == 0 {
        return Ok(mask);
    }
    blur_mask(&mut mask, blur_radius);
    let stride = mask.width() as usize;
    let padding = sytui_engine_paint::shadow_extent(blur_radius) as usize;
    let width = bounds.width as usize;
    let height = bounds.height as usize;
    // Compact in place: no second full-size allocation for the cropped mask.
    let mut pixels = mask.take();
    for row in 0..height {
        let start = (row + padding) * stride + padding;
        pixels.copy_within(start..start + width, row * width);
    }
    pixels.truncate(width * height);
    let size = tiny_skia::IntSize::from_wh(bounds.width, bounds.height)
        .ok_or_else(|| raster_error("shadow mask dimensions are invalid"))?;
    Mask::from_vec(pixels, size).ok_or_else(|| raster_error("shadow mask dimensions are invalid"))
}
