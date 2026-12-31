//! Glyph coverage atlas and RGBA text composition.

use std::collections::HashMap;
use std::sync::Arc;
use sytui_engine_core::SaturatingFrom;

use skrifa::GlyphId;
use skrifa::font::glyph::outline::{DrawMemory, DrawOptions, PathSink};
use tiny_skia::{FillRule, Paint, Path, PathBuilder, Pixmap, Stroke, Transform};

use super::color::color_glyph;
use super::fonts::{FaceKey, LoadedFace};
use super::shaping::ShapedText;

/// Horizontal subpixel phases per pixel.
const PHASES: u8 = 4;
/// Default atlas budget in coverage bytes.
const DEFAULT_BUDGET: usize = 4 << 20;
/// Largest device pixel size rasterized (guards allocation).
const MAX_DEVICE_SIZE: f32 = 1024.0;
/// Largest composed image edge in pixels.
const MAX_IMAGE_EDGE: i32 = 16_384;
/// Marks the atlas key of a braille pattern: no face has that many glyphs.
const BRAILLE_GLYPH: u32 = 1 << 31;
/// Blank pixels kept on each side of an outline's bitmap.
const OUTLINE_MARGIN: i32 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct GlyphKey {
    face: FaceKey,
    glyph: u32,
    /// Logical size in 1/64 px.
    size: u32,
    /// Device scale in 1/64.
    scale: u32,
    phase: u8,
}

/// Coverage of one glyph at one phase; `left`/`top` are relative to the
/// integer pen position on the baseline (y grows downward).
struct GlyphBitmap {
    left: i32,
    top: i32,
    width: u32,
    height: u32,
    /// One coverage byte per pixel, or premultiplied RGBA when `color`.
    pixels: Vec<u8>,
    /// A color glyph keeps its own colors; the text color only sets opacity.
    color: bool,
}

struct Entry {
    bitmap: Arc<GlyphBitmap>,
    used: u64,
}

/// How a cache was used since it was created.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CacheCounters {
    /// Lookups that found their entry.
    pub hits: u64,
    /// Lookups that had to build it.
    pub misses: u64,
    /// Entries dropped to stay within the bounds.
    pub evictions: u64,
}

/// Bounded cache of glyph coverage bitmaps keyed by
/// `(face, glyph, logical size, device scale, subpixel phase)`.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct GlyphAtlas {
    entries: HashMap<GlyphKey, Entry>,
    bytes: usize,
    budget: usize,
    tick: u64,
    counters: CacheCounters,
}

impl Default for GlyphAtlas {
    fn default() -> Self {
        Self::with_budget(DEFAULT_BUDGET)
    }
}

impl GlyphAtlas {
    /// Atlas that evicts least-recently-used glyphs above `budget` bytes.
    #[must_use]
    pub fn with_budget(budget: usize) -> Self {
        Self {
            entries: HashMap::new(),
            bytes: 0,
            budget,
            tick: 0,
            counters: CacheCounters::default(),
        }
    }

    /// Number of cached glyph bitmaps.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether the atlas holds no glyph.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Glyph outlines rasterized since creation (cache misses).
    #[must_use]
    pub fn rasterized(&self) -> u64 {
        self.counters.misses
    }

    /// How often a glyph was found, rasterized and dropped since creation.
    #[must_use]
    pub const fn counters(&self) -> CacheCounters {
        self.counters
    }

    fn get(&mut self, key: GlyphKey, draw: impl FnOnce() -> GlyphBitmap) -> Arc<GlyphBitmap> {
        self.tick += 1;
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.used = self.tick;
            self.counters.hits += 1;
            return Arc::clone(&entry.bitmap);
        }
        let bitmap = Arc::new(draw());
        self.counters.misses += 1;
        self.bytes += bitmap.pixels.len();
        self.entries.insert(key, Entry { bitmap: Arc::clone(&bitmap), used: self.tick });
        self.evict(key);
        bitmap
    }

    fn evict(&mut self, keep: GlyphKey) {
        while self.bytes > self.budget && self.entries.len() > 1 {
            let oldest = self
                .entries
                .iter()
                .filter(|(k, _)| **k != keep)
                .min_by_key(|(_, e)| e.used)
                .map(|(k, _)| *k);
            let Some(oldest) = oldest else { break };
            if let Some(entry) = self.entries.remove(&oldest) {
                self.bytes -= entry.bitmap.pixels.len();
                self.counters.evictions += 1;
            }
        }
    }
}

/// Path sink scaling font units to pixels with y flipped and an x phase.
struct Sink(PathBuilder, f32, f32);

impl Sink {
    fn p(&self, x: f32, y: f32) -> (f32, f32) {
        (x * self.1 + self.2, -y * self.1)
    }
}

impl PathSink for Sink {
    fn move_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.p(x, y);
        self.0.move_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.p(x, y);
        self.0.line_to(x, y);
    }
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        let (a, b) = self.p(cx0, cy0);
        let (x, y) = self.p(x, y);
        self.0.quad_to(a, b, x, y);
    }
    #[expect(
        clippy::many_single_char_names,
        reason = "path control points and color channels use the conventional parallel short names"
    )]
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        let (a, b) = self.p(cx0, cy0);
        let (c, d) = self.p(cx1, cy1);
        let (x, y) = self.p(x, y);
        self.0.cubic_to(a, b, c, d, x, y);
    }
    fn close(&mut self) {
        self.0.close();
    }
}

fn empty_bitmap() -> GlyphBitmap {
    GlyphBitmap { left: 0, top: 0, width: 0, height: 0, pixels: Vec::new(), color: false }
}

fn raster_glyph(face: &LoadedFace, glyph: u32, px: f32, phase: f32) -> GlyphBitmap {
    let Ok(id) = u16::try_from(glyph).map(GlyphId::from) else { return empty_bitmap() };
    if let Some(color) = color_glyph(face, id, px, phase) {
        return GlyphBitmap {
            left: color.left,
            top: color.top,
            width: color.width,
            height: color.height,
            pixels: color.rgba,
            color: true,
        };
    }
    let outlines = face.font.outline_glyphs();
    let Some(outline) = outlines.get(id) else { return empty_bitmap() };
    let scale = px / face.units_per_em;
    let mut sink = Sink(PathBuilder::new(), scale, phase);
    if outline.draw(&DrawOptions::new(), DrawMemory::Scratch, &mut sink).is_err() {
        return empty_bitmap();
    }
    let line = if face.drawn_bold { bold_line(px) } else { 0.0 };
    sink.0.finish().map_or_else(empty_bitmap, |path| fill_outline(&path, line))
}

/// The width of the line that makes a glyph of `px` pixels bold, as Skia thickens one: a 24th of
/// a small size and a 32nd of a large one.
fn bold_line(px: f32) -> f32 {
    let large = ((px - 9.0) / 27.0).clamp(0.0, 1.0);
    px * (large / 32.0 + (1.0 - large) / 24.0)
}

/// The coverage of a filled path with a `line` along its edge, in the pixels around it.
fn fill_outline(path: &Path, line: f32) -> GlyphBitmap {
    let b = path.bounds();
    let Some(b) = b.outset(line / 2.0, line / 2.0) else { return empty_bitmap() };
    let left = i32::saturating_from(b.left().floor()) - OUTLINE_MARGIN;
    let top = i32::saturating_from(b.top().floor()) - OUTLINE_MARGIN;
    let right = i32::saturating_from(b.right().ceil()) + OUTLINE_MARGIN;
    let bottom = i32::saturating_from(b.bottom().ceil()) + OUTLINE_MARGIN;
    let (Ok(width), Ok(height)) = (u32::try_from(right - left), u32::try_from(bottom - top)) else {
        return empty_bitmap();
    };
    let Some(mut pixmap) = Pixmap::new(width, height) else { return empty_bitmap() };
    let mut paint = Paint::default();
    paint.set_color_rgba8(255, 255, 255, 255);
    paint.anti_alias = true;
    let place =
        Transform::from_translate(-(f32::saturating_from(left)), -(f32::saturating_from(top)));
    pixmap.fill_path(path, &paint, FillRule::Winding, place, None);
    if line > 0.0 {
        let stroke = Stroke { width: line, ..Stroke::default() };
        pixmap.stroke_path(path, &paint, &stroke, place, None);
    }
    let pixels = pixmap.data().as_chunks::<4>().0.iter().map(|px| px[3]).collect();
    GlyphBitmap { left, top, width, height, pixels, color: false }
}

/// A braille pattern as round dots on the 2 by 4 grid of its cell, `width` wide and from the
/// face's ascent to its descent: no bundled face has these glyphs.
fn raster_braille(face: &LoadedFace, dots: u8, width: f32, px: f32, phase: f32) -> GlyphBitmap {
    let scale = px / face.units_per_em;
    let (ascent, descent) = (face.ascent * scale, face.descent * scale);
    let (column, row) = (width / 2.0, (ascent + descent) / 4.0);
    let radius = column.min(row) * 0.32;
    let mut path = PathBuilder::new();
    // Column and row of bit 0 upwards.
    let places = [(0u8, 0u8), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2), (0, 3), (1, 3)].into_iter();
    for (bit, (x, y)) in places.enumerate() {
        if dots & (1 << bit) != 0 {
            path.push_circle(
                phase + column * (f32::from(x) + 0.5),
                row * (f32::from(y) + 0.5) - ascent,
                radius,
            );
        }
    }
    path.finish().map_or_else(empty_bitmap, |path| fill_outline(&path, 0.0))
}

/// Premultiplied RGBA text image positioned relative to the line origin
/// (left edge of the first advance, alphabetic baseline).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RasterText {
    /// X of the image's left edge relative to the origin, device pixels.
    pub origin_x: i32,
    /// Y of the image's top edge relative to the baseline, device pixels
    /// (negative above the baseline).
    pub origin_y: i32,
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Row-major premultiplied RGBA8.
    pub rgba: Vec<u8>,
}

/// Rasterizes shaped text with a straight-alpha RGBA `color`.
///
/// `scale` is the device-pixels-per-logical-pixel factor.  The image covers
/// the union of the layout box (advance by ascent+descent) and all glyph ink,
/// so overshoot and italic overhang are never clipped.  Returns `None` when
/// the scale is invalid or the image would exceed the size limits.
pub fn rasterize(
    atlas: &mut GlyphAtlas,
    text: &ShapedText,
    color: [u8; 4],
    scale: f32,
) -> Option<RasterText> {
    let placed = place(atlas, text, scale)?;
    let line = (
        0,
        i32::saturating_from((-text.ascent() * scale).floor()),
        i32::saturating_from((text.advance() * scale).ceil()),
        i32::saturating_from((text.descent() * scale).ceil()),
    );
    let bounds = placed.iter().fold(line, |bounds, (gx, gy, bitmap)| {
        (
            bounds.0.min(*gx),
            bounds.1.min(*gy),
            bounds.2.max(gx + i32::saturating_from(bitmap.width)),
            bounds.3.max(gy + i32::saturating_from(bitmap.height)),
        )
    });
    let (w, h) = (bounds.2 - bounds.0, bounds.3 - bounds.1);
    if w <= 0 || h <= 0 || w > MAX_IMAGE_EDGE || h > MAX_IMAGE_EDGE {
        return None;
    }
    let (width, height) = (u32::try_from(w).ok()?, u32::try_from(h).ok()?);
    let mut rgba = vec![0u8; width as usize * height as usize * 4];
    for (gx, gy, bitmap) in &placed {
        blend(&mut rgba, width, (gx - bounds.0, gy - bounds.1), bitmap, color);
    }
    Some(RasterText { origin_x: bounds.0, origin_y: bounds.1, width, height, rgba })
}

/// The device pixels the glyphs of a line touch, relative to its origin as in [`RasterText`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InkBounds {
    /// First column with ink.
    pub left: i32,
    /// First row with ink (negative above the baseline).
    pub top: i32,
    /// The column after the last one with ink.
    pub right: i32,
    /// The row after the last one with ink.
    pub bottom: i32,
}

/// Where [`rasterize`] draws the glyphs of `text`, without composing them; `None` when it draws
/// none.
pub fn ink_bounds(atlas: &mut GlyphAtlas, text: &ShapedText, scale: f32) -> Option<InkBounds> {
    place(atlas, text, scale)?
        .iter()
        .map(|(gx, gy, bitmap)| {
            let margin = if bitmap.color { 0 } else { OUTLINE_MARGIN };
            InkBounds {
                left: gx + margin,
                top: gy + margin,
                right: gx + i32::saturating_from(bitmap.width) - margin,
                bottom: gy + i32::saturating_from(bitmap.height) - margin,
            }
        })
        .reduce(|all, glyph| InkBounds {
            left: all.left.min(glyph.left),
            top: all.top.min(glyph.top),
            right: all.right.max(glyph.right),
            bottom: all.bottom.max(glyph.bottom),
        })
}

/// The bitmap of each glyph of `text` that draws something, and its left and top edge relative to
/// the line origin; `None` for a scale that cannot be drawn.
fn place(
    atlas: &mut GlyphAtlas,
    text: &ShapedText,
    scale: f32,
) -> Option<Vec<(i32, i32, Arc<GlyphBitmap>)>> {
    let px = text.size() * scale;
    if !scale.is_finite() || scale <= 0.0 || px > MAX_DEVICE_SIZE {
        return None;
    }
    let quant = |v: f32| u32::saturating_from((v * 64.0).round());
    let mut placed = Vec::with_capacity(text.glyphs().len());
    for glyph in text.glyphs() {
        let braille = text.braille_cell(glyph);
        // A grapheme no face covers draws nothing rather than a missing-glyph box.
        if glyph.glyph == 0 && braille.is_none() {
            continue;
        }
        let face = text.faces().get(glyph.face)?;
        // Nudge by 1/1024 px so float error at a phase edge (7.9999 vs 8.0) never picks the previous phase.
        let x = glyph.x * scale + 1.0 / 1024.0;
        let ix = x.floor();
        let phase = (u8::saturating_from((x - ix) * f32::from(PHASES))).min(PHASES - 1);
        let key = GlyphKey {
            face: face.key,
            glyph: braille.map_or(glyph.glyph, |(dots, _)| BRAILLE_GLYPH | u32::from(dots)),
            size: quant(text.size()),
            scale: quant(scale),
            phase,
        };
        let offset = f32::from(phase) / f32::from(PHASES);
        let bitmap = atlas.get(key, || match braille {
            Some((dots, width)) => raster_braille(face, dots, width * scale, px, offset),
            None => raster_glyph(face, glyph.glyph, px, offset),
        });
        if bitmap.width == 0 {
            continue;
        }
        let gx = i32::saturating_from(ix) + bitmap.left;
        let gy = i32::saturating_from((glyph.y * scale).round()) + bitmap.top;
        placed.push((gx, gy, bitmap));
    }
    Some(placed)
}

fn div255(v: u32) -> u32 {
    (v + 127) / 255
}

#[expect(
    clippy::many_single_char_names,
    reason = "path control points and color channels use the conventional parallel short names"
)]
fn blend(dst: &mut [u8], width: u32, at: (i32, i32), glyph: &GlyphBitmap, color: [u8; 4]) {
    let [r, g, b, a] = color.map(u32::from);
    for row in 0..glyph.height as usize {
        for col in 0..glyph.width as usize {
            let index = row * glyph.width as usize + col;
            let src = if glyph.color {
                let px = &glyph.pixels[index * 4..index * 4 + 4];
                if px[3] == 0 {
                    continue;
                }
                // The glyph keeps its colors; the text alpha is its opacity.
                [0, 1, 2, 3].map(|channel| div255(u32::from(px[channel]) * a))
            } else {
                let coverage = u32::from(glyph.pixels[index]);
                if coverage == 0 {
                    continue;
                }
                let alpha = div255(coverage * a);
                [div255(r * alpha), div255(g * alpha), div255(b * alpha), alpha]
            };
            let x = usize::saturating_from(at.0) + col;
            let y = usize::saturating_from(at.1) + row;
            let offset = (y * width as usize + x) * 4;
            for (channel, s) in dst[offset..offset + 4].iter_mut().zip(src) {
                let d = u32::from(*channel);
                *channel = (s + div255(d * (255 - src[3]))).min(255) as u8;
            }
        }
    }
}
