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

use sytui_engine_paint::BorderLineStyle;

mod image;
mod path;
mod resample;
mod shadow;
mod strokes;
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
        match node {
            PaintNode::Rect(rect) => {
                self.fill_shape(rect.bounds, CornerRadii::default(), 0, rect.fill, mask)
            }
            PaintNode::RoundedRect(rect) => match rect.line_style {
                BorderLineStyle::Solid | BorderLineStyle::Heavy => match rect.side_widths {
                    Some(widths) => self.fill_uneven_ring(rect, widths, mask),
                    None => self.fill_shape(rect.bounds, rect.radii, rect.stroke, rect.fill, mask),
                },
                BorderLineStyle::Dashed | BorderLineStyle::Dotted | BorderLineStyle::Double => {
                    self.draw_line_style(rect, mask)
                }
            },
            PaintNode::Gradient(gradient) => self.fill_gradient(gradient, mask),
            PaintNode::Path(path) => self.draw_path(path, mask),
            PaintNode::Image(image) => self.draw_image(image, mask),
            PaintNode::Shadow(shadow) => self.draw_shadow(shadow, mask),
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
    ) -> Result<(), FramePipelineError> {
        if color.alpha == 0 {
            return Ok(());
        }
        let local = self.local(bounds)?;
        let mut paint = Paint::default();
        paint.set_color(sk_color(color));
        paint.anti_alias = true;
        if stroke == 0 && radii.is_zero() {
            if let Some(rect) = Rect::from_xywh(local.0, local.1, local.2, local.3) {
                self.pixmap.fill_rect(rect, &paint, Transform::identity(), mask);
            }
            return Ok(());
        }
        let (path, rule) = if stroke == 0 {
            (rounded_rect_path(local, corner_coords(radii)), FillRule::Winding)
        } else {
            (rounded_ring_path(local, corner_coords(radii), coord(stroke)), FillRule::EvenOdd)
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
            crate::GradientShape::Radial => radial_gradient_shader(
                local,
                (local.2 / core::f32::consts::SQRT_2, local.3 / core::f32::consts::SQRT_2),
                &gradient.stops,
            ),
            crate::GradientShape::Ellipse { radius_x, radius_y } => {
                radial_gradient_shader(local, (coord(radius_x), coord(radius_y)), &gradient.stops)
            }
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

    fn draw_shadow(
        &mut self,
        shadow: &crate::Shadow,
        clip: Option<&Mask>,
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
            return self.draw_inset_shadow(shadow, (x, y, width, height), clip);
        }
        let padding = coord(shadow_extent(shadow.blur_radius));
        let shape = (
            x + padding + coord(shadow.offset.x) - spread,
            y + padding + coord(shadow.offset.y) - spread,
            width + 2.0 * spread,
            height + 2.0 * spread,
        );
        // CSS grows only rounded corners with the spread.
        let radii = grown_corners(corner_coords(shadow.radii), spread);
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
        if let Some(path) = rounded_rect_path(hole, inset_corners(radii, [spread; 4])) {
            coverage.fill_path(&path, FillRule::Winding, true, Transform::identity());
        }
        for value in coverage.data_mut() {
            *value = u8::MAX - *value;
        }
        let mut coverage = finish_shadow_mask(coverage, self.bounds, shadow.blur_radius)?;
        let Some(shape) = rounded_rect_path((x, y, width, height), radii) else { return Ok(()) };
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

/// Corner radii as raster coordinates: `(x, y)` of each, clockwise from the top-left.
type Corners = [(f32, f32); 4];

fn corner_coords(radii: CornerRadii) -> Corners {
    radii.to_array().map(|corner| (coord(corner.x), coord(corner.y)))
}

/// The radii of the edge `[top, right, bottom, left]` inside the one `radii` curve.
fn inset_corners(
    [top_left, top_right, bottom_right, bottom_left]: Corners,
    [top, right, bottom, left]: [f32; 4],
) -> Corners {
    let inset =
        |(x, y): (f32, f32), across: f32, down: f32| ((x - across).max(0.0), (y - down).max(0.0));
    [
        inset(top_left, left, top),
        inset(top_right, right, top),
        inset(bottom_right, right, bottom),
        inset(bottom_left, left, bottom),
    ]
}

/// The radii of the edge `by` pixels outside the one `radii` curve; a square corner stays square.
fn grown_corners(radii: Corners, by: f32) -> Corners {
    radii.map(|(x, y)| {
        if x <= 0.0 || y <= 0.0 { (0.0, 0.0) } else { ((x + by).max(0.0), (y + by).max(0.0)) }
    })
}

fn rounded_rect_path(rect: (f32, f32, f32, f32), radii: Corners) -> Option<tiny_skia::Path> {
    let mut builder = PathBuilder::new();
    push_rounded_rect(&mut builder, rect, radii)?;
    builder.finish()
}

/// A ring `stroke` pixels wide inside `rect`, filled with the even-odd rule.
fn rounded_ring_path(
    (x, y, width, height): (f32, f32, f32, f32),
    radii: Corners,
    stroke: f32,
) -> Option<tiny_skia::Path> {
    let mut builder = PathBuilder::new();
    push_rounded_rect(&mut builder, (x, y, width, height), radii)?;
    let inner = (x + stroke, y + stroke, width - 2.0 * stroke, height - 2.0 * stroke);
    if inner.2 > 0.0 && inner.3 > 0.0 {
        push_rounded_rect(&mut builder, inner, inset_corners(radii, [stroke; 4]))?;
    }
    builder.finish()
}

/// Control-point factor of the cubic quarter-circle approximation.
const K: f32 = 0.552_284_8;

fn push_rounded_rect(
    builder: &mut PathBuilder,
    rect: (f32, f32, f32, f32),
    radii: Corners,
) -> Option<()> {
    let (width, height) = (rect.2, rect.3);
    let [top_left, top_right, bottom_right, bottom_left] = radii;
    // As CSS does, shrink every radius by one factor until neighbours fit on their side: a
    // spread or a gap can leave a box smaller than its corners.
    let factor = [
        (width, top_left.0 + top_right.0),
        (height, top_right.1 + bottom_right.1),
        (width, bottom_right.0 + bottom_left.0),
        (height, bottom_left.1 + top_left.1),
    ]
    .into_iter()
    .filter(|(_, sum)| *sum > 0.0)
    .fold(1.0_f32, |factor, (side, sum)| factor.min(side.max(0.0) / sum));
    push_elliptic_rect(builder, rect, radii.map(|(x, y)| (x * factor, y * factor)))
}

/// A rectangle whose corners are quarter ellipses of the `(x, y)` radii, clockwise from the
/// top left.
fn push_elliptic_rect(
    builder: &mut PathBuilder,
    (x, y, width, height): (f32, f32, f32, f32),
    radii: [(f32, f32); 4],
) -> Option<()> {
    let rect = Rect::from_xywh(x, y, width, height)?;
    let [top_left, top_right, bottom_right, bottom_left] =
        radii.map(
            |(across, down)| {
                if across <= 0.0 || down <= 0.0 { (0.0, 0.0) } else { (across, down) }
            },
        );
    if [top_left, top_right, bottom_right, bottom_left].iter().all(|corner| corner.0 <= 0.0) {
        builder.push_rect(rect);
        return Some(());
    }
    // A zero radius degenerates to a square corner.
    let (left, top, right, bottom) = (x, y, x + width, y + height);
    builder.move_to(left + top_left.0, top);
    builder.line_to(right - top_right.0, top);
    let (a, b) = top_right;
    builder.cubic_to(right - a + a * K, top, right, top + b - b * K, right, top + b);
    let (a, b) = bottom_right;
    builder.line_to(right, bottom - b);
    builder.cubic_to(right, bottom - b + b * K, right - a + a * K, bottom, right - a, bottom);
    let (a, b) = bottom_left;
    builder.line_to(left + a, bottom);
    builder.cubic_to(left + a - a * K, bottom, left, bottom - b + b * K, left, bottom - b);
    let (a, b) = top_left;
    builder.line_to(left, top + b);
    builder.cubic_to(left, top + b - b * K, left + a - a * K, top, left + a, top);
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

/// A radial gradient centred on a box: a unit circle scaled to `radii`. CSS
/// `ellipse farthest-corner` has radii `width / sqrt 2` and `height / sqrt 2`.
fn radial_gradient_shader(
    (x, y, width, height): (f32, f32, f32, f32),
    (radius_x, radius_y): (f32, f32),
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
            Transform::from_row(radius_x, 0.0, 0.0, radius_y, x + width / 2.0, y + height / 2.0),
        ),
    }
}

/// The three box passes browsers approximate the CSS Gaussian with (SVG `feGaussianBlur`), as
/// samples taken before and after each pixel. The Gaussian's standard deviation is half the blur
/// radius (CSS Backgrounds 3, "Shadow Blurring").
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "bounded small numbers"
)]
fn blur_passes(blur_radius: u32) -> [(usize, usize); 3] {
    let deviation = f64::from(blur_radius) / 2.0;
    let size = (deviation * 3.0 * core::f64::consts::TAU.sqrt() / 4.0 + 0.5) as usize;
    let half = size / 2;
    if size >= 2 && size.is_multiple_of(2) {
        // An even box has no centre pixel: one leans back, one forward, and a third is one wider.
        [(half, half - 1), (half - 1, half), (half, half)]
    } else {
        [(half, half); 3]
    }
}

/// Blur as a browser does, with three box passes in each direction.
fn blur_mask(mask: &mut Mask, blur_radius: u32) {
    let width = mask.width() as usize;
    let height = mask.height() as usize;
    let mut line = vec![0_u8; width.max(height)];
    let mut scratch = vec![0_u8; width.max(height)];
    for (before, after) in blur_passes(blur_radius) {
        if before + after == 0 {
            continue;
        }
        let data = mask.data_mut();
        for row in data.chunks_exact_mut(width) {
            box_blur_line(row, before, after, &mut scratch[..width]);
        }
        for column in 0..width {
            let column_line = &mut line[..height];
            for (row, value) in column_line.iter_mut().enumerate() {
                *value = data[row * width + column];
            }
            box_blur_line(column_line, before, after, &mut scratch[..height]);
            for (row, value) in column_line.iter().enumerate() {
                data[row * width + column] = *value;
            }
        }
    }
}

/// One box-filter pass over `before` samples, the pixel and `after` samples, treating samples
/// outside the line as clear.
fn box_blur_line(line: &mut [u8], before: usize, after: usize, scratch: &mut [u8]) {
    let length = line.len();
    let window = before + after + 1;
    let half = window / 2;
    let mut sum: usize = line.iter().take(after + 1).map(|value| usize::from(*value)).sum();
    for index in 0..length {
        scratch[index] = u8::try_from((sum + half) / window).unwrap_or(u8::MAX);
        if let Some(entering) = line.get(index + after + 1) {
            sum += usize::from(*entering);
        }
        if index >= before {
            sum -= usize::from(line[index - before]);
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
