use super::{
    FramePipelineError, Mask, Paint, PaintRect, Pixmap, RasterCanvas, Rect, SpreadMode, Transform,
    coord, raster_error, resample,
};
use sytui_engine_core::SaturatingFrom;

impl RasterCanvas {
    pub(super) fn draw_image(
        &mut self,
        image: &crate::Image,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        let Some(decoded) = &image.decoded else {
            return Ok(());
        };
        let crop = image.source.unwrap_or(PaintRect::new(0, 0, decoded.width, decoded.height));
        if crop.width == 0 || crop.height == 0 {
            return Ok(());
        }
        let (x, y, width, height) = self.local(image.bounds)?;
        // A crop shown at another size is filtered with Lanczos-3 (nearest neighbour when
        // pixelated) into exactly its device pixels, then placed 1:1; a crop at its own size needs no filter.
        let resampled = if (crop.width, crop.height) == (image.bounds.width, image.bounds.height) {
            None
        } else {
            let to_usize = |value: u32| usize::try_from(value).ok();
            let source = resample::Source {
                rgba: &decoded.rgba,
                width: to_usize(decoded.width).unwrap_or(0),
                height: to_usize(decoded.height).unwrap_or(0),
                crop: (
                    usize::try_from(crop.x).unwrap_or(usize::MAX),
                    usize::try_from(crop.y).unwrap_or(usize::MAX),
                    to_usize(crop.width).unwrap_or(0),
                    to_usize(crop.height).unwrap_or(0),
                ),
            };
            let scale = if image.pixelated { resample::nearest } else { resample::resample };
            scale(
                &source,
                to_usize(image.bounds.width).unwrap_or(0),
                to_usize(image.bounds.height).unwrap_or(0),
            )
        };
        let (pixels, transform) = if let Some(pixels) = resampled {
            (pixels, Transform::from_translate(x, y))
        } else {
            let mut pixels = Pixmap::new(decoded.width, decoded.height)
                .ok_or_else(|| raster_error("image pixmap allocation failed"))?;
            for (target, rgba) in
                pixels.pixels_mut().iter_mut().zip(decoded.rgba.as_chunks::<4>().0)
            {
                *target =
                    tiny_skia::ColorU8::from_rgba(rgba[0], rgba[1], rgba[2], rgba[3]).premultiply();
            }
            let sx = width / coord(crop.width);
            let sy = height / coord(crop.height);
            let transform = Transform::from_row(
                sx,
                0.0,
                0.0,
                sy,
                x - coord(u32::saturating_from(crop.x)) * sx,
                y - coord(u32::saturating_from(crop.y)) * sy,
            );
            (pixels, transform)
        };
        let shader = tiny_skia::Pattern::new(
            pixels.as_ref(),
            SpreadMode::Pad,
            tiny_skia::FilterQuality::Bilinear,
            f32::from(image.opacity) / 255.0,
            transform,
        );
        let paint = Paint { shader, anti_alias: true, ..Paint::default() };
        if let Some(rect) = Rect::from_xywh(x, y, width, height) {
            self.pixmap.fill_rect(rect, &paint, Transform::identity(), mask);
        }
        Ok(())
    }
}
