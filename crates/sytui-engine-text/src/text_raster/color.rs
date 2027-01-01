//! Color glyphs: `COLR`/`CPAL` layer graphs and `sbix`/`CBDT` bitmaps.
//!
//! A color glyph keeps its own colors; the text color only contributes the
//! opacity. Rendering is deterministic for a bundled face and needs no system
//! service. Unsupported constructs degrade instead of failing: a sweep
//! gradient paints as its first stop, and a glyph with no color data at all
//! falls back to its monochrome outline.

use fontdb::{Database, FaceInfo, ID};
use skrifa::bitmap::{BitmapData, BitmapGlyph, BitmapStrikes, Origin};
use skrifa::font::Font;
use skrifa::font::glyph::color::{Brush, ColorStop, CompositeMode, Extend, PaintSink};
use skrifa::font::glyph::outline::{DrawMemory, DrawOptions, PathSink};
use skrifa::instance::Size;
use skrifa::raw::types::{BoundingBox, Matrix};
use skrifa::raw::{FontData, TableProvider};
use skrifa::{FontRef, GlyphId, Tag};
use sytui_engine_core::SaturatingFrom;
use tiny_skia::{
    BlendMode, Color, FillRule, FilterQuality, GradientStop, LinearGradient, Mask, Paint,
    PathBuilder, Pixmap, PixmapPaint, Point, RadialGradient, Shader, SpreadMode, Transform,
};

use super::fonts::LoadedFace;
use crate::image_decode::{ImageDecodeLimits, decode_image};

/// Largest color glyph edge in device pixels.
const MAX_EDGE: f32 = 2048.0;

/// Premultiplied RGBA image of one color glyph, positioned relative to the
/// integer pen position on the baseline (y grows downward).
pub(super) struct ColorBitmap {
    pub(super) left: i32,
    pub(super) top: i32,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) rgba: Vec<u8>,
}

/// The bitmaps of a color font. They are nearly all of its file (190 MB in the one of macOS), so
/// they stay there, and each is read when it is drawn.
pub(super) struct Pictures {
    db: Database,
    id: ID,
}

impl Pictures {
    /// The bitmaps of a face, and the rest of it as a font of its own; `None` when it
    /// has no bitmaps.
    pub(super) fn split(db: &Database, info: &FaceInfo) -> Option<(Self, Vec<u8>)> {
        let rest = db.with_face_data(info.id, without_pictures)??;
        let mut db = Database::new();
        let id = db.push_face_info(info.clone());
        Some((Self { db, id }, rest))
    }

    fn draw(&self, glyph: GlyphId, upem: f32, px: f32, phase: f32) -> Option<ColorBitmap> {
        self.db.with_face_data(self.id, |data, index| {
            let font = FontRef::from_index(data, index).ok()?;
            let strikes = BitmapStrikes::new(&font);
            let found = strikes.glyph_for_size(Size::new(px), shared_picture(&font, glyph))?;
            bitmap(&found, upem, px, phase)
        })?
    }
}

/// The face at `index` of a font file without its bitmap tables, if it has any.
fn without_pictures(data: &[u8], index: u32) -> Option<Vec<u8>> {
    const PICTURES: [&[u8; 4]; 3] = [b"sbix", b"CBDT", b"CBLC"];
    let font = FontRef::from_index(data, index).ok()?;
    let directory = font.table_directory();
    let records = directory.table_records();
    let is_picture = |tag: [u8; 4]| PICTURES.contains(&&tag);
    let kept: Vec<_> =
        records.iter().filter(|record| !is_picture(record.tag().to_be_bytes())).collect();
    if kept.len() == records.len() {
        return None;
    }
    // The header, a record for each table, then the tables, each on a multiple of four bytes.
    let mut out = directory.sfnt_version().to_be_bytes().to_vec();
    out.extend(u16::try_from(kept.len()).ok()?.to_be_bytes());
    out.extend([0; 6]);
    let mut offset = out.len() + 16 * kept.len();
    let mut tables = Vec::new();
    for record in kept {
        let table = font.table_data(record.tag())?;
        let table = table.as_bytes();
        out.extend(record.tag().to_be_bytes());
        out.extend(record.checksum().to_be_bytes());
        out.extend(u32::try_from(offset).ok()?.to_be_bytes());
        out.extend(u32::try_from(table.len()).ok()?.to_be_bytes());
        tables.extend_from_slice(table);
        tables.resize(tables.len().next_multiple_of(4), 0);
        offset += table.len().next_multiple_of(4);
    }
    out.extend(tables);
    Some(out)
}

/// Renders `glyph` from the face's color tables at `px` device pixels per em
/// with a horizontal subpixel `phase`, or `None` when the glyph has none.
pub(super) fn color_glyph(
    face: &LoadedFace,
    glyph: GlyphId,
    px: f32,
    phase: f32,
) -> Option<ColorBitmap> {
    layered(&face.font, glyph, px, phase).or_else(|| {
        face.pictures.as_ref().and_then(|own| own.draw(glyph, face.units_per_em, px, phase))
    })
}

fn layered(font: &Font, glyph: GlyphId, px: f32, phase: f32) -> Option<ColorBitmap> {
    let colors = font.color_glyphs();
    let color_glyph = colors.get(glyph)?;
    let extents = color_glyph.extents().ok()?;
    let upem = f32::from(font.metrics().units_per_em);
    let scale = px / upem;
    let left = i32::saturating_from((extents.x_bearing * scale + phase).floor()) - 1;
    let top = i32::saturating_from((-extents.y_bearing * scale).floor()) - 1;
    let right =
        i32::saturating_from(((extents.x_bearing + extents.width) * scale + phase).ceil()) + 1;
    let bottom = i32::saturating_from(((-extents.y_bearing + extents.height) * scale).ceil()) + 1;
    let (width, height) = (u32::try_from(right - left).ok()?, u32::try_from(bottom - top).ok()?);
    if width == 0
        || height == 0
        || f32::saturating_from(width) > MAX_EDGE
        || f32::saturating_from(height) > MAX_EDGE
    {
        return None;
    }
    let palette = font.palettes().get(0);
    let mut open = Mask::new(width, height)?;
    open.data_mut().fill(255);
    let mut painter = Painter {
        outlines: font.outline_glyphs(),
        palette: palette.as_ref().map_or(&[][..], |palette| palette.colors()),
        base: Transform::from_row(
            scale,
            0.0,
            0.0,
            -scale,
            phase - f32::saturating_from(left),
            -(f32::saturating_from(top)),
        ),
        transforms: vec![Transform::identity()],
        open,
        clips: Vec::new(),
        layers: vec![(Pixmap::new(width, height)?, BlendMode::SourceOver)],
        size: (width, height),
    };
    color_glyph.paint(&mut painter).ok()?;
    let (pixmap, _) = painter.layers.into_iter().next()?;
    Some(ColorBitmap { left, top, width, height, rgba: pixmap.take() })
}

/// Records COLR paint operations into tiny-skia layers.
struct Painter<'a> {
    outlines: skrifa::font::glyph::outline::OutlineGlyphs<'a>,
    palette: &'a [skrifa::font::glyph::color::Color],
    /// Font units (y up) to pixmap pixels.
    base: Transform,
    /// Transforms pushed by the paint graph, innermost last.
    transforms: Vec<Transform>,
    /// A mask that lets every pixel through: the clip outside any clip.
    open: Mask,
    /// Intersected clip masks, innermost last.
    clips: Vec<Mask>,
    /// Compositing layers; each pops onto the one below with its mode.
    layers: Vec<(Pixmap, BlendMode)>,
    size: (u32, u32),
}

impl Painter<'_> {
    /// Font units to pixels with every pushed transform applied.
    fn current(&self) -> Transform {
        self.transforms.iter().fold(self.base, |acc, t| acc.pre_concat(*t))
    }

    fn color(&self, index: u16, alpha: f32) -> Color {
        let [r, g, b, a] = if index == 0xFFFF {
            [0, 0, 0, 255]
        } else {
            self.palette
                .get(usize::from(index))
                .map_or([0, 0, 0, 255], |c| [c.red, c.green, c.blue, c.alpha])
        };
        Color::from_rgba8(
            r,
            g,
            b,
            u8::saturating_from((f32::from(a) * alpha.clamp(0.0, 1.0)).round()),
        )
    }

    fn stops(&self, stops: &[ColorStop]) -> Vec<GradientStop> {
        stops
            .iter()
            .map(|stop| GradientStop::new(stop.offset, self.color(stop.palette_index, stop.alpha)))
            .collect()
    }

    fn shader(&self, brush: &Brush<'_>) -> Option<Shader<'static>> {
        let transform = self.current();
        let spread = |extend: &Extend| match extend {
            Extend::Repeat => SpreadMode::Repeat,
            Extend::Reflect => SpreadMode::Reflect,
            _ => SpreadMode::Pad,
        };
        let point = |p: &skrifa::raw::types::Point<f32>| Point::from_xy(p.x, p.y);
        match brush {
            Brush::Solid { palette_index, alpha } => {
                Some(Shader::SolidColor(self.color(*palette_index, *alpha)))
            }
            Brush::LinearGradient { p0, p1, color_stops, extend } => LinearGradient::new(
                point(p0),
                point(p1),
                self.stops(color_stops),
                spread(extend),
                transform,
            ),
            Brush::RadialGradient { c0, r0, c1, r1, color_stops, extend } => RadialGradient::new(
                point(c0),
                (*r0).max(0.0),
                point(c1),
                (*r1).max(0.0),
                self.stops(color_stops),
                spread(extend),
                transform,
            ),
            Brush::SweepGradient { color_stops, .. } => {
                let first = color_stops.first()?;
                Some(Shader::SolidColor(self.color(first.palette_index, first.alpha)))
            }
        }
    }
}

/// Glyph outline in font units, y up, as a tiny-skia path.
struct Outline(PathBuilder);

impl PathSink for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, y);
    }
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        self.0.quad_to(cx0, cy0, x, y);
    }
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        self.0.cubic_to(cx0, cy0, cx1, cy1, x, y);
    }
    fn close(&mut self) {
        self.0.close();
    }
}

fn transform_of(matrix: &Matrix<f32>) -> Transform {
    Transform::from_row(matrix.xx, matrix.yx, matrix.xy, matrix.yy, matrix.dx, matrix.dy)
}

impl PaintSink for Painter<'_> {
    fn push_transform(&mut self, transform: Matrix<f32>) {
        self.transforms.push(transform_of(&transform));
    }

    fn pop_transform(&mut self) {
        if self.transforms.len() > 1 {
            self.transforms.pop();
        }
    }

    fn push_clip_glyph(&mut self, glyph: GlyphId) {
        let mut mask = self.clips.last().unwrap_or(&self.open).clone();
        let mut outline = Outline(PathBuilder::new());
        let path = self
            .outlines
            .get(glyph)
            .filter(|outline_glyph| {
                outline_glyph.draw(&DrawOptions::new(), DrawMemory::Scratch, &mut outline).is_ok()
            })
            .and_then(|_| outline.0.finish());
        match path {
            Some(path) => mask.intersect_path(&path, FillRule::Winding, true, self.current()),
            // A clip with no outline paints nothing.
            None => mask.clear(),
        }
        self.clips.push(mask);
    }

    fn push_clip_box(&mut self, clip_box: BoundingBox<f32>) {
        let mut mask = self.clips.last().unwrap_or(&self.open).clone();
        let rect = tiny_skia::Rect::from_ltrb(
            clip_box.x_min,
            clip_box.y_min,
            clip_box.x_max,
            clip_box.y_max,
        );
        match rect.map(PathBuilder::from_rect) {
            Some(path) => mask.intersect_path(&path, FillRule::Winding, true, self.current()),
            None => mask.clear(),
        }
        self.clips.push(mask);
    }

    fn pop_clip(&mut self) {
        self.clips.pop();
    }

    fn fill(&mut self, brush: Brush<'_>) {
        let Some(shader) = self.shader(&brush) else { return };
        let Some(rect) = tiny_skia::Rect::from_xywh(
            0.0,
            0.0,
            f32::saturating_from(self.size.0),
            f32::saturating_from(self.size.1),
        ) else {
            return;
        };
        let paint = Paint { shader, anti_alias: true, ..Paint::default() };
        if let Some((layer, _)) = self.layers.last_mut() {
            layer.fill_rect(rect, &paint, Transform::identity(), self.clips.last());
        }
    }

    fn push_layer(&mut self, composite_mode: CompositeMode) {
        if let Some(layer) = Pixmap::new(self.size.0, self.size.1) {
            self.layers.push((layer, blend_mode(composite_mode)));
        }
    }

    fn pop_layer(&mut self) {
        if self.layers.len() < 2 {
            return;
        }
        let Some((top, mode)) = self.layers.pop() else { return };
        let paint = PixmapPaint { blend_mode: mode, ..PixmapPaint::default() };
        if let Some((below, _)) = self.layers.last_mut() {
            below.draw_pixmap(0, 0, top.as_ref(), &paint, Transform::identity(), None);
        }
    }
}

fn blend_mode(mode: CompositeMode) -> BlendMode {
    match mode {
        CompositeMode::Clear => BlendMode::Clear,
        CompositeMode::Src => BlendMode::Source,
        CompositeMode::Dest => BlendMode::Destination,
        CompositeMode::DestOver => BlendMode::DestinationOver,
        CompositeMode::SrcIn => BlendMode::SourceIn,
        CompositeMode::DestIn => BlendMode::DestinationIn,
        CompositeMode::SrcOut => BlendMode::SourceOut,
        CompositeMode::DestOut => BlendMode::DestinationOut,
        CompositeMode::SrcAtop => BlendMode::SourceAtop,
        CompositeMode::DestAtop => BlendMode::DestinationAtop,
        CompositeMode::Xor => BlendMode::Xor,
        CompositeMode::Plus => BlendMode::Plus,
        CompositeMode::Screen => BlendMode::Screen,
        CompositeMode::Overlay => BlendMode::Overlay,
        CompositeMode::Darken => BlendMode::Darken,
        CompositeMode::Lighten => BlendMode::Lighten,
        CompositeMode::ColorDodge => BlendMode::ColorDodge,
        CompositeMode::ColorBurn => BlendMode::ColorBurn,
        CompositeMode::HardLight => BlendMode::HardLight,
        CompositeMode::SoftLight => BlendMode::SoftLight,
        CompositeMode::Difference => BlendMode::Difference,
        CompositeMode::Exclusion => BlendMode::Exclusion,
        CompositeMode::Multiply => BlendMode::Multiply,
        CompositeMode::HslHue => BlendMode::Hue,
        CompositeMode::HslSaturation => BlendMode::Saturation,
        CompositeMode::HslColor => BlendMode::Color,
        CompositeMode::HslLuminosity => BlendMode::Luminosity,
        _ => BlendMode::SourceOver,
    }
}

/// The glyph whose `sbix` picture `glyph` shows: its own, or the one a `dupe` entry names.
fn shared_picture(font: &FontRef<'_>, glyph: GlyphId) -> GlyphId {
    let named = || {
        let strike = font.sbix().ok()?.strikes().get(0).ok()?;
        let entry = strike.glyph_data(glyph).ok()??;
        (entry.graphic_type() == Tag::new(b"dupe"))
            .then(|| FontData::new(entry.data()).read_at::<u16>(0).ok())?
    };
    named().map_or(glyph, GlyphId::from)
}

/// Renders the picture of a glyph, scaled from its strike.
fn bitmap(glyph: &BitmapGlyph<'_>, upem: f32, px: f32, phase: f32) -> Option<ColorBitmap> {
    let source = match glyph.data {
        BitmapData::Png(data) => decode_png(data)?,
        BitmapData::Bgra(bgra) => {
            let mut rgba = Vec::with_capacity(bgra.len());
            for pixel in bgra.as_chunks::<4>().0 {
                rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
            }
            Pixmap::from_vec(rgba, tiny_skia::IntSize::from_wh(glyph.width, glyph.height)?)?
        }
        // A mask is a monochrome bitmap, not a color glyph.
        BitmapData::Mask(_) => return None,
    };
    let (columns, rows) = (f32::saturating_from(glyph.width), f32::saturating_from(glyph.height));
    // The strike gives the place of the top or the bottom edge above the baseline.
    let above = match glyph.placement_origin {
        Origin::TopLeft => glyph.inner_bearing_y,
        Origin::BottomLeft => glyph.inner_bearing_y + rows,
    };
    let (to_px, scale_x, scale_y) = (px / upem, px / glyph.ppem_x, px / glyph.ppem_y);
    let x = glyph.bearing_x * to_px + glyph.inner_bearing_x * scale_x + phase;
    let y = -(glyph.bearing_y * to_px + above * scale_y);
    let (w, h) = (columns * scale_x, rows * scale_y);
    if !(w >= 1.0 && h >= 1.0 && w <= MAX_EDGE && h <= MAX_EDGE) {
        return None;
    }
    let left = i32::saturating_from(x.floor());
    let top = i32::saturating_from(y.floor());
    let width = i32::saturating_from((x + w).ceil()) - left;
    let height = i32::saturating_from((y + h).ceil()) - top;
    let mut target = Pixmap::new(u32::try_from(width).ok()?, u32::try_from(height).ok()?)?;
    let source = prefilter(source, w, h);
    let paint = PixmapPaint { quality: FilterQuality::Bilinear, ..PixmapPaint::default() };
    let transform = Transform::from_row(
        w / f32::saturating_from(source.width()),
        0.0,
        0.0,
        h / f32::saturating_from(source.height()),
        x - f32::saturating_from(left),
        y - f32::saturating_from(top),
    );
    target.draw_pixmap(0, 0, source.as_ref(), &paint, transform, None);
    Some(ColorBitmap {
        left,
        top,
        width: target.width(),
        height: target.height(),
        rgba: target.take(),
    })
}

/// Box-averages `source` by an integer factor while it is more than twice the
/// target size, so the final bilinear pass does not alias.
fn prefilter(mut source: Pixmap, target_w: f32, target_h: f32) -> Pixmap {
    loop {
        let (w, h) = (source.width(), source.height());
        if (f32::saturating_from(w)) < target_w * 2.0
            || (f32::saturating_from(h)) < target_h * 2.0
            || w < 2
            || h < 2
        {
            return source;
        }
        let (nw, nh) = (w / 2, h / 2);
        let Some(mut next) = Pixmap::new(nw, nh) else { return source };
        let data = source.data();
        let out = next.data_mut();
        for y in 0..nh as usize {
            for x in 0..nw as usize {
                for channel in 0..4 {
                    let at = |dx: usize, dy: usize| {
                        u32::from(data[((2 * y + dy) * w as usize + 2 * x + dx) * 4 + channel])
                    };
                    let sum = at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1);
                    out[(y * nw as usize + x) * 4 + channel] = u8::saturating_from((sum + 2) / 4);
                }
            }
        }
        source = next;
    }
}

/// Decodes an embedded PNG into a premultiplied pixmap.
fn decode_png(data: &[u8]) -> Option<Pixmap> {
    let image = decode_image(data, ImageDecodeLimits::default()).ok()?;
    let mut rgba = image.rgba;
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = u8::saturating_from((u32::from(*channel) * alpha + 127) / 255);
        }
    }
    Pixmap::from_vec(rgba, tiny_skia::IntSize::from_wh(image.width, image.height)?)
}
