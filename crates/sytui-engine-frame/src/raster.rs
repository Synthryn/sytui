//! Antialiased raster painting of graphics-promoted paint groups, in device pixels.
//!
//! The canvas is premultiplied RGBA; [`RgbaSurface`], which the terminal uploads, is straight
//! alpha. Shadows rasterize a blur-radius halo before cropping, so offscreen geometry cannot
//! introduce a false blur boundary.

use sytui_engine_paint::{MAX_SHADOW_BLUR_RADIUS, shadow_extent};
use tiny_skia::{
    BlendMode, Color, FillRule, LinearGradient, Mask, Paint, PathBuilder, Pixmap, PixmapPaint,
    PixmapRef, Point, Rect, Shader, SpreadMode, Transform,
};

use crate::{
    CornerRadii, EngineError, FramePipelineError, GradientStop, PaintClip, PaintClipShape,
    PaintClipSpace, PaintColor, PaintNode, PaintPoint, PaintRect, PaintTransform, RgbaSurface,
};

mod image;
mod path;
mod resample;
mod shadow;
use shadow::{finish_shadow_mask, padded_shadow_mask};

#[cfg(test)]
mod tests;

#[cfg(test)]
mod path_tests;

/// One premultiplied raster target positioned in absolute device pixels.
#[derive(Debug)]
pub struct RasterCanvas {
    pixmap: Pixmap,
    bounds: PaintRect,
}

impl RasterCanvas {
    /// # Errors
    ///
    /// Returns [`FramePipelineError`] when the input or the current state is rejected.
    pub fn new(bounds: PaintRect) -> Result<Self, FramePipelineError> {
        let pixmap = Pixmap::new(bounds.width, bounds.height)
            .ok_or_else(|| raster_error("raster canvas dimensions are empty or too large"))?;
        Ok(Self { pixmap, bounds })
    }

    /// Paint one primitive node; non-primitive nodes paint nothing.
    ///
    /// # Errors
    ///
    /// Returns [`FramePipelineError`] when the input or the current state is rejected.
    pub fn draw(
        &mut self,
        node: &PaintNode,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        self.draw_with_outline(node, mask, false)
    }

    /// [`Self::draw`] for a node that `mask` already cuts along the node's own rounded
    /// outline. The mask alone antialiases that edge: drawing it rounded as well would square
    /// the coverage of every pixel on the arc.
    ///
    /// # Errors
    ///
    /// Returns [`FramePipelineError`] when the input or the current state is rejected.
    pub fn draw_in_own_outline(
        &mut self,
        node: &PaintNode,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        self.draw_with_outline(node, mask, true)
    }

    fn draw_with_outline(
        &mut self,
        node: &PaintNode,
        mask: Option<&Mask>,
        outline_masked: bool,
    ) -> Result<(), FramePipelineError> {
        match node {
            PaintNode::Rect(rect) => {
                self.fill_shape(rect.bounds, CornerRadii::default(), 0, rect.fill, mask, false)
            }
            PaintNode::RoundedRect(rect) => self.fill_shape(
                rect.bounds,
                rect.radii,
                rect.stroke,
                rect.fill,
                mask,
                outline_masked,
            ),
            PaintNode::Gradient(gradient) => self.fill_gradient(gradient, mask),
            PaintNode::Path(path) => self.draw_path(path, mask),
            PaintNode::Image(image) => self.draw_image(image, mask),
            PaintNode::Shadow(shadow) => self.draw_shadow(shadow, mask, outline_masked),
            PaintNode::Custom(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Clip(_)
            | PaintNode::ClipChain(_)
            | PaintNode::Transform(_)
            | PaintNode::OpacityGroup(_) => Ok(()),
        }
    }

    /// Composite rasterized text with its top-left corner at absolute device
    /// pixel (`x`, `y`), restricted by the optional scope `mask`.
    pub fn draw_text(&mut self, text: &crate::RasterText, x: i32, y: i32, mask: Option<&Mask>) {
        let (left, top) = (x.saturating_sub(self.bounds.x), y.saturating_sub(self.bounds.y));
        if mask.is_none() && self.copy_onto_empty(text, left, top) {
            return;
        }
        let Some(image) = PixmapRef::from_bytes(&text.rgba, text.width, text.height) else {
            return;
        };
        let paint = PixmapPaint {
            opacity: 1.0,
            blend_mode: BlendMode::SourceOver,
            quality: tiny_skia::FilterQuality::Nearest,
        };
        self.pixmap.draw_pixmap(left, top, image, &paint, Transform::identity(), mask);
    }

    /// Place `text` with its corner at (`left`, `top`) of the canvas by copying its rows, when
    /// the canvas holds nothing under the part of it that shows: source-over onto transparent
    /// pixels is exactly the source, and most text lands on a fresh canvas. `false` leaves the
    /// canvas as it was for the blending path.
    fn copy_onto_empty(&mut self, text: &crate::RasterText, left: i32, top: i32) -> bool {
        self.try_copy_onto_empty(text, i64::from(left), i64::from(top)).unwrap_or(false)
    }

    fn try_copy_onto_empty(
        &mut self,
        text: &crate::RasterText,
        left: i64,
        top: i64,
    ) -> Option<bool> {
        let (width, height) =
            (usize::try_from(text.width).ok()?, usize::try_from(text.height).ok()?);
        if text.rgba.len() != width.checked_mul(height)?.checked_mul(4)? {
            return None;
        }
        let stride = usize::try_from(self.pixmap.width()).ok()?;
        let rows = usize::try_from(self.pixmap.height()).ok()?;
        let visible = |start: i64, length: usize, limit: usize| -> Option<(usize, usize)> {
            let end = start.checked_add(i64::try_from(length).ok()?)?;
            let limit = i64::try_from(limit).ok()?;
            Some((
                usize::try_from(start.clamp(0, limit)).ok()?,
                usize::try_from(end.clamp(0, limit)).ok()?,
            ))
        };
        let (first_column, last_column) = visible(left, width, stride)?;
        let (first_row, last_row) = visible(top, height, rows)?;
        if first_column >= last_column || first_row >= last_row {
            return Some(true);
        }
        // Where the visible part starts inside the text image.
        let skipped_columns =
            usize::try_from(i64::try_from(first_column).ok()?.checked_sub(left)?).ok()?;
        let skipped_rows =
            usize::try_from(i64::try_from(first_row).ok()?.checked_sub(top)?).ok()?;
        let span = (last_column - first_column) * 4;
        let under_at = |row: usize| (row * stride + first_column) * 4;
        let from_at = |row: usize| ((row - first_row + skipped_rows) * width + skipped_columns) * 4;
        let data = self.pixmap.data_mut();
        for row in first_row..last_row {
            text.rgba.get(from_at(row)..from_at(row) + span)?;
            if !data.get(under_at(row)..under_at(row) + span)?.iter().all(|byte| *byte == 0) {
                return Some(false);
            }
        }
        for row in first_row..last_row {
            data.get_mut(under_at(row)..under_at(row) + span)?
                .copy_from_slice(text.rgba.get(from_at(row)..from_at(row) + span)?);
        }
        Some(true)
    }

    /// Composite another canvas with the same bounds using one group opacity.
    pub fn composite(&mut self, layer: &Self, opacity: u8) {
        self.blend(layer, opacity, BlendMode::SourceOver);
    }

    /// Composite another canvas with the same bounds over the paint this one already holds,
    /// keeping this canvas's coverage: the layer shows only where there is paint under it.
    pub fn composite_inside(&mut self, layer: &Self, opacity: u8) {
        self.blend(layer, opacity, BlendMode::SourceAtop);
    }

    fn blend(&mut self, layer: &Self, opacity: u8, blend_mode: BlendMode) {
        let paint = PixmapPaint {
            opacity: f32::from(opacity) / 255.0,
            blend_mode,
            quality: tiny_skia::FilterQuality::Nearest,
        };
        self.pixmap.draw_pixmap(0, 0, layer.pixmap.as_ref(), &paint, Transform::identity(), None);
    }

    /// Make every pixel inside `bounds` transparent.
    ///
    /// # Errors
    ///
    /// Returns [`FramePipelineError`] when the input or the current state is rejected.
    pub fn clear(&mut self, bounds: PaintRect) -> Result<(), FramePipelineError> {
        let local = self.local(bounds)?;
        let paint = Paint { blend_mode: BlendMode::Clear, anti_alias: false, ..Paint::default() };
        if let Some(rect) = Rect::from_xywh(local.0, local.1, local.2, local.3) {
            self.pixmap.fill_rect(rect, &paint, Transform::identity(), None);
        }
        Ok(())
    }

    /// Keep only pixels covered by `mask`, scaling partial coverage.
    pub fn apply_mask(&mut self, mask: &Mask) {
        self.pixmap.apply_mask(mask);
    }

    /// Multiply every pixel by one opacity.
    pub fn scale_opacity(&mut self, opacity: u8) {
        if opacity == u8::MAX {
            return;
        }
        for byte in self.pixmap.data_mut() {
            *byte = multiply(*byte, opacity);
        }
    }

    /// Convert to straight-alpha RGBA, or `None` when nothing is visible.
    ///
    /// # Errors
    ///
    /// Returns [`FramePipelineError`] when the input or the current state is rejected.
    pub fn into_surface(self) -> Result<Option<RgbaSurface>, FramePipelineError> {
        if self.pixmap.data().as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 0) {
            return Ok(None);
        }
        let mut surface = RgbaSurface::with_origin(
            self.bounds.width,
            self.bounds.height,
            self.bounds.x,
            self.bounds.y,
        )
        .map_err(|error| raster_error(error.to_string()))?;
        // The surface starts transparent, and an opaque pixel is its own straight-alpha form:
        // only the translucent edges need the division.
        for (target, source) in
            surface.data_mut().as_chunks_mut::<4>().0.iter_mut().zip(self.pixmap.pixels().iter())
        {
            match source.alpha() {
                0 => {}
                u8::MAX => target.copy_from_slice(&[
                    source.red(),
                    source.green(),
                    source.blue(),
                    source.alpha(),
                ]),
                _ => {
                    let color = source.demultiply();
                    target.copy_from_slice(&[
                        color.red(),
                        color.green(),
                        color.blue(),
                        color.alpha(),
                    ]);
                }
            }
        }
        Ok(Some(surface))
    }

    /// Fill a (rounded) rectangle, or only its inner ring when `stroke` is nonzero.
    fn fill_shape(
        &mut self,
        bounds: PaintRect,
        radii: CornerRadii,
        stroke: u32,
        color: PaintColor,
        mask: Option<&Mask>,
        outline_masked: bool,
    ) -> Result<(), FramePipelineError> {
        if color.alpha == 0 {
            return Ok(());
        }
        let local = self.local(bounds)?;
        let mut paint = Paint::default();
        paint.set_color(sk_color(color));
        paint.anti_alias = true;
        let radii = corner_coords(radii);
        if stroke != 0 && outline_masked && radii != [0.0; 4] {
            return self.draw_ring_in_outline(local, radii, coord(stroke), color, mask);
        }
        let outer = if outline_masked { [0.0; 4] } else { radii };
        if stroke == 0 && outer == [0.0; 4] {
            if let Some(rect) = Rect::from_xywh(local.0, local.1, local.2, local.3) {
                self.pixmap.fill_rect(rect, &paint, Transform::identity(), mask);
            }
            return Ok(());
        }
        let (path, rule) = if stroke == 0 {
            (rounded_rect_path(local, outer), FillRule::Winding)
        } else {
            (rounded_ring_path(local, radii, coord(stroke)), FillRule::EvenOdd)
        };
        let Some(path) = path else { return Ok(()) };
        self.pixmap.fill_path(&path, &paint, rule, Transform::identity(), mask);
        Ok(())
    }

    fn fill_gradient(
        &mut self,
        gradient: &crate::Gradient,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        let local = self.local(gradient.bounds)?;
        let Some(rect) = Rect::from_xywh(local.0, local.1, local.2, local.3) else {
            return Ok(());
        };
        let conic;
        let shader = match gradient.shape {
            crate::GradientShape::Radial => radial_gradient_shader(local, &gradient.stops),
            crate::GradientShape::Conic { from } => {
                conic = conic_pixmap(local, from, &gradient.stops);
                conic.as_ref().map(|pixmap| {
                    tiny_skia::Pattern::new(
                        pixmap.as_ref(),
                        SpreadMode::Pad,
                        tiny_skia::FilterQuality::Nearest,
                        1.0,
                        Transform::from_translate(local.0, local.1),
                    )
                })
            }
            crate::GradientShape::Line => gradient_shader(
                self.point(gradient.start),
                self.point(gradient.end),
                &gradient.stops,
            ),
        };
        let Some(shader) = shader else { return Ok(()) };
        let paint = Paint { shader, anti_alias: true, ..Paint::default() };
        self.pixmap.fill_rect(rect, &paint, Transform::identity(), mask);
        Ok(())
    }

    /// A ring whose outer edge is also cut by a mask along the same outline. Its coverage
    /// is divided by the outline's, so that the cut leaves exactly the ring's: a pixel that a
    /// thin ring's inner edge crosses as well loses only what lies inside that edge.
    fn draw_ring_in_outline(
        &mut self,
        local: (f32, f32, f32, f32),
        radii: [f32; 4],
        stroke: f32,
        color: PaintColor,
        clip: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        let (Some(ring), Some(outline)) =
            (rounded_ring_path(local, radii, stroke), rounded_rect_path(local, radii))
        else {
            return Ok(());
        };
        let mut coverage = padded_shadow_mask(self.bounds, 0)?;
        coverage.fill_path(&ring, FillRule::EvenOdd, true, Transform::identity());
        let mut outer = padded_shadow_mask(self.bounds, 0)?;
        outer.fill_path(&outline, FillRule::Winding, true, Transform::identity());
        for (value, outer) in coverage.data_mut().iter_mut().zip(outer.data()) {
            if let Some(share) = (u16::from(*value) * 255).checked_div(u16::from(*outer)) {
                *value = u8::try_from(share).unwrap_or(u8::MAX);
            }
        }
        self.paint_coverage(coverage, color, clip);
        Ok(())
    }

    fn draw_shadow(
        &mut self,
        shadow: &crate::Shadow,
        clip: Option<&Mask>,
        outline_masked: bool,
    ) -> Result<(), FramePipelineError> {
        if shadow.color.alpha == 0 {
            return Ok(());
        }
        if shadow.blur_radius > MAX_SHADOW_BLUR_RADIUS {
            return Err(raster_error(format!(
                "shadow blur radius {} exceeds maximum {MAX_SHADOW_BLUR_RADIUS}",
                shadow.blur_radius
            )));
        }
        let spread = coord(shadow.spread);
        let (x, y, width, height) = self.local(shadow.bounds)?;
        if shadow.inset {
            return self.draw_inset_shadow(shadow, (x, y, width, height), clip, outline_masked);
        }
        let padding = coord(shadow_extent(shadow.blur_radius));
        let shape = (
            x + padding + coord(shadow.offset.x) - spread,
            y + padding + coord(shadow.offset.y) - spread,
            width + 2.0 * spread,
            height + 2.0 * spread,
        );
        // CSS grows only rounded corners with the spread.
        let radii = corner_coords(shadow.radii)
            .map(|radius| if radius == 0.0 { 0.0 } else { (radius + spread).max(0.0) });
        let Some(path) = rounded_rect_path(shape, radii) else { return Ok(()) };
        let mut coverage = padded_shadow_mask(self.bounds, shadow_extent(shadow.blur_radius))?;
        coverage.fill_path(&path, FillRule::Winding, true, Transform::identity());
        let mut coverage = finish_shadow_mask(coverage, self.bounds, shadow.blur_radius)?;
        // CSS paints an outer shadow only outside the border box, so a ring on a box with no
        // fill stays an outline instead of tinting the whole interior.
        let Some(source) = rounded_rect_path((x, y, width, height), corner_coords(shadow.radii))
        else {
            return Ok(());
        };
        let mut inside = padded_shadow_mask(self.bounds, 0)?;
        inside.fill_path(&source, FillRule::Winding, true, Transform::identity());
        for (value, inside) in coverage.data_mut().iter_mut().zip(inside.data()) {
            *value = multiply(*value, u8::MAX - *inside);
        }
        self.paint_coverage(coverage, shadow.color, clip);
        Ok(())
    }

    /// Paint an inset shadow: the box minus its offset, spread-shrunk hole,
    /// blurred, and kept inside the box's own rounded shape.
    fn draw_inset_shadow(
        &mut self,
        shadow: &crate::Shadow,
        (x, y, width, height): (f32, f32, f32, f32),
        clip: Option<&Mask>,
        outline_masked: bool,
    ) -> Result<(), FramePipelineError> {
        let spread = coord(shadow.spread);
        let radii = corner_coords(shadow.radii);
        let padding = coord(shadow_extent(shadow.blur_radius));
        let mut coverage = padded_shadow_mask(self.bounds, shadow_extent(shadow.blur_radius))?;
        let hole = (
            x + padding + coord(shadow.offset.x) + spread,
            y + padding + coord(shadow.offset.y) + spread,
            width - 2.0 * spread,
            height - 2.0 * spread,
        );
        if let Some(path) = rounded_rect_path(hole, radii.map(|radius| (radius - spread).max(0.0)))
        {
            coverage.fill_path(&path, FillRule::Winding, true, Transform::identity());
        }
        for value in coverage.data_mut() {
            *value = u8::MAX - *value;
        }
        let mut coverage = finish_shadow_mask(coverage, self.bounds, shadow.blur_radius)?;
        let Some(shape) =
            rounded_rect_path((x, y, width, height), if outline_masked { [0.0; 4] } else { radii })
        else {
            return Ok(());
        };
        let mut inside = padded_shadow_mask(self.bounds, 0)?;
        inside.fill_path(&shape, FillRule::Winding, true, Transform::identity());
        for (value, inside) in coverage.data_mut().iter_mut().zip(inside.data()) {
            *value = multiply(*value, *inside);
        }
        self.paint_coverage(coverage, shadow.color, clip);
        Ok(())
    }

    fn paint_coverage(&mut self, mut coverage: Mask, color: PaintColor, clip: Option<&Mask>) {
        if let Some(clip) = clip {
            for (value, clip) in coverage.data_mut().iter_mut().zip(clip.data()) {
                *value = multiply(*value, *clip);
            }
        }
        let Some(rect) =
            Rect::from_xywh(0.0, 0.0, coord(self.bounds.width), coord(self.bounds.height))
        else {
            return;
        };
        let mut paint = Paint::default();
        paint.set_color(sk_color(color));
        self.pixmap.fill_rect(rect, &paint, Transform::identity(), Some(&coverage));
    }

    fn local(&self, rect: PaintRect) -> Result<(f32, f32, f32, f32), FramePipelineError> {
        let x = i64::from(rect.x) - i64::from(self.bounds.x);
        let y = i64::from(rect.y) - i64::from(self.bounds.y);
        let x = i32::try_from(x).map_err(|_| raster_error("raster geometry overflowed"))?;
        let y = i32::try_from(y).map_err(|_| raster_error("raster geometry overflowed"))?;
        Ok((coord(x), coord(y), coord(rect.width), coord(rect.height)))
    }

    fn point(&self, point: PaintPoint) -> Point {
        Point::from_xy(
            coord(i64::from(point.x) - i64::from(self.bounds.x)),
            coord(i64::from(point.y) - i64::from(self.bounds.y)),
        )
    }
}

/// Device-pixel bounds touched by a shadow after offset, spread and blur.
///
/// # Errors
///
/// Returns [`FramePipelineError`] when the input or the current state is rejected.
pub fn shadow_effect_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: i32,
) -> Result<PaintRect, FramePipelineError> {
    if bounds.width == 0 || bounds.height == 0 {
        return Err(raster_error("shadow bounds must be non-empty"));
    }
    if blur_radius > MAX_SHADOW_BLUR_RADIUS {
        return Err(raster_error(format!(
            "shadow blur radius {blur_radius} exceeds maximum {MAX_SHADOW_BLUR_RADIUS}"
        )));
    }
    let expansion = i64::from(spread) + i64::from(shadow_extent(blur_radius));
    let left = i64::from(bounds.x) + i64::from(offset.x) - expansion;
    let top = i64::from(bounds.y) + i64::from(offset.y) - expansion;
    let width = (i64::from(bounds.width) + 2 * expansion).max(1);
    let height = (i64::from(bounds.height) + 2 * expansion).max(1);
    let overflow = || raster_error("shadow geometry arithmetic overflowed");
    Ok(PaintRect::new(
        i32::try_from(left).map_err(|_| overflow())?,
        i32::try_from(top).map_err(|_| overflow())?,
        u32::try_from(width).map_err(|_| overflow())?,
        u32::try_from(height).map_err(|_| overflow())?,
    ))
}

/// Build an antialiased coverage mask for clip shapes in device pixels.
///
/// Every entry intersects. Returns `Ok(None)` for an empty clip list and an
/// error for shapes this painter cannot represent exactly.
///
/// # Errors
///
/// Returns [`FramePipelineError`] when the input or the current state is rejected.
pub fn clip_mask<'a>(
    bounds: PaintRect,
    clips: impl IntoIterator<Item = RasterClipShape<'a>>,
) -> Result<Option<Mask>, FramePipelineError> {
    let mut mask: Option<Mask> = None;
    for clip in clips {
        let (rect, radii) = match clip {
            RasterClipShape::Rect(rect) => (rect, CornerRadii::default()),
            RasterClipShape::Paint(clip) => {
                if clip.transform() != PaintTransform::identity()
                    || clip.space() == PaintClipSpace::Parent
                {
                    return Err(raster_error("transformed clips cannot be rasterized"));
                }
                match clip.shape() {
                    PaintClipShape::Rect(rect) => (rect, CornerRadii::default()),
                    PaintClipShape::RoundedRect { bounds, radii } => (bounds, radii),
                    PaintClipShape::Empty => {
                        return Ok(Some(
                            Mask::new(bounds.width, bounds.height)
                                .ok_or_else(|| raster_error("clip mask dimensions are invalid"))?,
                        ));
                    }
                }
            }
        };
        let local = (
            coord(i64::from(rect.x) - i64::from(bounds.x)),
            coord(i64::from(rect.y) - i64::from(bounds.y)),
            coord(rect.width),
            coord(rect.height),
        );
        let Some(path) = rounded_rect_path(local, corner_coords(radii)) else {
            return Ok(Some(
                Mask::new(bounds.width, bounds.height)
                    .ok_or_else(|| raster_error("clip mask dimensions are invalid"))?,
            ));
        };
        if let Some(mask) = mask.as_mut() {
            mask.intersect_path(&path, FillRule::Winding, true, Transform::identity());
        } else {
            let mut created = Mask::new(bounds.width, bounds.height)
                .ok_or_else(|| raster_error("clip mask dimensions are invalid"))?;
            created.fill_path(&path, FillRule::Winding, true, Transform::identity());
            mask = Some(created);
        }
    }
    Ok(mask)
}

/// One clip contributing to a raster coverage mask.
#[derive(Clone, Copy, Debug)]
pub enum RasterClipShape<'a> {
    /// A rectangular clip.
    Rect(PaintRect),
    /// A paint clip that may be rounded.
    Paint(&'a PaintClip),
}

/// Corner radii as raster coordinates, clockwise from the top-left.
fn corner_coords(radii: CornerRadii) -> [f32; 4] {
    radii.to_array().map(coord)
}

fn rounded_rect_path(rect: (f32, f32, f32, f32), radii: [f32; 4]) -> Option<tiny_skia::Path> {
    let mut builder = PathBuilder::new();
    push_rounded_rect(&mut builder, rect, radii)?;
    builder.finish()
}

/// A ring `stroke` pixels wide inside `rect`, filled with the even-odd rule.
fn rounded_ring_path(
    (x, y, width, height): (f32, f32, f32, f32),
    radii: [f32; 4],
    stroke: f32,
) -> Option<tiny_skia::Path> {
    let mut builder = PathBuilder::new();
    push_rounded_rect(&mut builder, (x, y, width, height), radii)?;
    let inner = (x + stroke, y + stroke, width - 2.0 * stroke, height - 2.0 * stroke);
    if inner.2 > 0.0 && inner.3 > 0.0 {
        push_rounded_rect(&mut builder, inner, radii.map(|radius| (radius - stroke).max(0.0)))?;
    }
    builder.finish()
}

/// Control-point factor of the cubic quarter-circle approximation.
const K: f32 = 0.552_284_8;

fn push_rounded_rect(
    builder: &mut PathBuilder,
    (x, y, width, height): (f32, f32, f32, f32),
    radii: [f32; 4],
) -> Option<()> {
    let rect = Rect::from_xywh(x, y, width, height)?;
    let [top_left, top_right, bottom_right, bottom_left] =
        radii.map(|radius| radius.min(width / 2.0).min(height / 2.0).max(0.0));
    if top_left <= 0.0 && top_right <= 0.0 && bottom_right <= 0.0 && bottom_left <= 0.0 {
        builder.push_rect(rect);
        return Some(());
    }
    // A zero radius degenerates to a square corner.
    let (left, top, right, bottom) = (x, y, x + width, y + height);
    builder.move_to(left + top_left, top);
    builder.line_to(right - top_right, top);
    let k = top_right * K;
    builder.cubic_to(
        right - top_right + k,
        top,
        right,
        top + top_right - k,
        right,
        top + top_right,
    );
    builder.line_to(right, bottom - bottom_right);
    let k = bottom_right * K;
    builder.cubic_to(
        right,
        bottom - bottom_right + k,
        right - bottom_right + k,
        bottom,
        right - bottom_right,
        bottom,
    );
    builder.line_to(left + bottom_left, bottom);
    let k = bottom_left * K;
    builder.cubic_to(
        left + bottom_left - k,
        bottom,
        left,
        bottom - bottom_left + k,
        left,
        bottom - bottom_left,
    );
    builder.line_to(left, top + top_left);
    let k = top_left * K;
    builder.cubic_to(left, top + top_left - k, left + top_left - k, top, left + top_left, top);
    builder.close();
    Some(())
}

/// A conic gradient has no tiny-skia shader: sample it per pixel into a pixmap the size of the
/// box (stops interpolate in non-premultiplied sRGB, as the cell route does).
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::many_single_char_names,
    reason = "pixel extents are bounded by the admitted rectangle; channels are clamped to bytes; r/g/b/a/x/y are the usual pixel names"
)]
fn conic_pixmap(
    (_, _, width, height): (f32, f32, f32, f32),
    from: u16,
    stops: &[GradientStop],
) -> Option<tiny_skia::Pixmap> {
    let (w, h) = (width.ceil() as u32, height.ceil() as u32);
    let mut pixmap = tiny_skia::Pixmap::new(w, h)?;
    let position = |stop: &GradientStop| f64::from(stop.position) / 10_000.0;
    let at = |t: f64| -> [f64; 4] {
        let channels = |c: PaintColor| [c.red, c.green, c.blue, c.alpha].map(f64::from);
        let Some(first) = stops.first() else { return [0.0; 4] };
        if t <= position(first) {
            return channels(first.color);
        }
        for pair in stops.windows(2) {
            if t <= position(&pair[1]) {
                let span = position(&pair[1]) - position(&pair[0]);
                let k = if span <= 0.0 { 1.0 } else { (t - position(&pair[0])) / span };
                let (a, b) = (channels(pair[0].color), channels(pair[1].color));
                return [0, 1, 2, 3].map(|i| a[i] + (b[i] - a[i]) * k);
            }
        }
        stops.last().map_or([0.0; 4], |last| channels(last.color))
    };
    for y in 0..h {
        for x in 0..w {
            let dx = f64::from(x) + 0.5 - f64::from(width) / 2.0;
            let dy = f64::from(y) + 0.5 - f64::from(height) / 2.0;
            let turn = (dx.atan2(-dy).to_degrees() - f64::from(from)).rem_euclid(360.0) / 360.0;
            let [r, g, b, a] = at(turn).map(|c| c.round().clamp(0.0, 255.0) as u8);
            let alpha = u16::from(a);
            let premul = |c: u8| ((u16::from(c) * alpha + 127) / 255) as u8;
            if let Some(pixel) =
                tiny_skia::PremultipliedColorU8::from_rgba(premul(r), premul(g), premul(b), a)
            {
                pixmap.pixels_mut()[(y * w + x) as usize] = pixel;
            }
        }
    }
    Some(pixmap)
}

fn gradient_stops(stops: &[GradientStop]) -> Vec<tiny_skia::GradientStop> {
    stops
        .iter()
        .map(|stop| {
            tiny_skia::GradientStop::new(f32::from(stop.position) / 10_000.0, sk_color(stop.color))
        })
        .collect()
}

fn gradient_shader(start: Point, end: Point, stops: &[GradientStop]) -> Option<Shader<'static>> {
    match stops {
        [] => None,
        [only] => Some(Shader::SolidColor(sk_color(only.color))),
        _ => LinearGradient::new(
            start,
            end,
            gradient_stops(stops),
            SpreadMode::Pad,
            Transform::identity(),
        ),
    }
}

/// CSS `radial-gradient(ellipse farthest-corner at center)` over a box: a unit
/// circle scaled to radii `width / sqrt 2` and `height / sqrt 2`.
fn radial_gradient_shader(
    (x, y, width, height): (f32, f32, f32, f32),
    stops: &[GradientStop],
) -> Option<Shader<'static>> {
    match stops {
        [] => None,
        [only] => Some(Shader::SolidColor(sk_color(only.color))),
        _ => tiny_skia::RadialGradient::new(
            Point::zero(),
            0.0,
            Point::zero(),
            1.0,
            gradient_stops(stops),
            SpreadMode::Pad,
            Transform::from_row(
                width / core::f32::consts::SQRT_2,
                0.0,
                0.0,
                height / core::f32::consts::SQRT_2,
                x + width / 2.0,
                y + height / 2.0,
            ),
        ),
    }
}

/// Radii of three box passes whose summed variance is that of the Gaussian CSS asks for: a
/// standard deviation of half the blur radius (CSS Backgrounds 3, "Shadow Blurring").
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "bounded small numbers"
)]
fn blur_radii(blur_radius: u32) -> [usize; 3] {
    // A box of radius r has variance r(r + 1) / 3, so the three r(r + 1) must sum to 3 (B / 2)^2.
    let target = 0.75 * f64::from(blur_radius) * f64::from(blur_radius);
    let low = ((0.25 + target / 3.0).sqrt() - 0.5).floor().max(0.0);
    let step = 2.0 * low + 2.0;
    let wide = ((target - 3.0 * low * (low + 1.0)) / step).round().clamp(0.0, 3.0) as usize;
    core::array::from_fn(|pass| low as usize + usize::from(pass < wide))
}

/// Approximate the CSS Gaussian blur with three box passes in each direction.
fn blur_mask(mask: &mut Mask, blur_radius: u32) {
    let width = mask.width() as usize;
    let height = mask.height() as usize;
    let mut line = vec![0_u8; width.max(height)];
    let mut scratch = vec![0_u8; width.max(height)];
    for radius in blur_radii(blur_radius) {
        if radius == 0 {
            continue;
        }
        let data = mask.data_mut();
        for row in data.chunks_exact_mut(width) {
            box_blur_line(row, radius, &mut scratch[..width]);
        }
        for column in 0..width {
            let column_line = &mut line[..height];
            for (row, value) in column_line.iter_mut().enumerate() {
                *value = data[row * width + column];
            }
            box_blur_line(column_line, radius, &mut scratch[..height]);
            for (row, value) in column_line.iter().enumerate() {
                data[row * width + column] = *value;
            }
        }
    }
}

/// One centered box-filter pass treating samples outside the line as clear.
fn box_blur_line(line: &mut [u8], radius: usize, scratch: &mut [u8]) {
    let length = line.len();
    let window = 2 * radius + 1;
    let half = window / 2;
    let mut sum: usize = line.iter().take(radius + 1).map(|value| usize::from(*value)).sum();
    for index in 0..length {
        scratch[index] = u8::try_from((sum + half) / window).unwrap_or(u8::MAX);
        if let Some(entering) = line.get(index + radius + 1) {
            sum += usize::from(*entering);
        }
        if index >= radius {
            sum -= usize::from(line[index - radius]);
        }
    }
    line.copy_from_slice(&scratch[..length]);
}

#[expect(
    clippy::cast_precision_loss,
    reason = "paint coordinates and lengths are bounded far inside f32's exact integer range"
)]
fn coord(value: impl Into<i64>) -> f32 {
    value.into() as f32
}

fn sk_color(color: PaintColor) -> Color {
    Color::from_rgba8(color.red, color.green, color.blue, color.alpha)
}

fn multiply(value: u8, factor: u8) -> u8 {
    u8::try_from((u16::from(value) * u16::from(factor) + 127) / 255).unwrap_or(u8::MAX)
}

fn raster_error(message: impl Into<String>) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(message.into()))
}
