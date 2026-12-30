//! The fonts, shaped-line memo and proportional measure one engine keeps for its whole life.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use sytui_engine_core::SaturatingFrom;
use sytui_engine_text::RowShape;

use super::LOGICAL_CELL_HEIGHT;
use crate::{
    CacheCounters, FontRequest, FontSystem, GlyphAtlas, InlineFragment, PixelDimensions,
    ShapeError, ShapedText,
};
use crate::{LayoutUnits, LineMeasure, TextMeasure};

/// Loaded on first use so engines that never promote text pay nothing.
#[derive(Default)]
pub(crate) struct TextFonts {
    system: Option<FontSystem>,
    atlas: GlyphAtlas,
    /// Shaped lines by style key and text: layout, frames and drawing ask for the same lines
    /// on every solve and frame.
    lines: HashMap<u64, HashMap<Box<str>, Rc<ShapedLine>>>,
    cached_lines: usize,
    line_counters: CacheCounters,
}

/// Entries one engine remembers before starting over.
const LINE_MEMO_ENTRIES: usize = 8_192;

/// The face and glyph height one proportional line is shaped at.
#[derive(Clone, Debug)]
pub(crate) struct LineStyle {
    request: FontRequest,
    /// Glyph height in cell heights.
    glyph: f32,
    key: u64,
}

impl LineStyle {
    pub(crate) fn new(request: FontRequest, glyph: f32) -> Self {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        format!("{request:?}|{glyph}").hash(&mut hasher);
        Self { request, glyph, key: hasher.finish() }
    }

    /// The style of the phrases among `parts` that run against the direction of their text.
    pub(crate) fn turned(&self, parts: Option<&[InlineFragment]>) -> Option<Self> {
        parts.is_some_and(|parts| parts.iter().any(|part| part.turned)).then(|| {
            let rtl = !self.request.rtl;
            Self::new(FontRequest { rtl, ..self.request.clone() }, self.glyph)
        })
    }

    pub(super) const fn request(&self) -> &FontRequest {
        &self.request
    }
}

/// One line shaped at the size that fits its glyph height to the cell.
pub(crate) struct ShapedLine {
    pub(super) fitted: f32,
    pub(super) shaped: ShapedText,
}

impl TextFonts {
    /// The counters of the shaped-line memo and of the glyph atlas.
    pub(crate) fn cache_counters(&self) -> (CacheCounters, CacheCounters) {
        (self.line_counters, self.atlas.counters())
    }

    pub(super) fn parts(&mut self) -> (&mut FontSystem, &mut GlyphAtlas) {
        (self.system.get_or_insert_with(open_fonts), &mut self.atlas)
    }

    /// `text` as one shaped line in `style`.
    pub(super) fn line(
        &mut self,
        text: &str,
        style: &LineStyle,
    ) -> Result<Rc<ShapedLine>, ShapeError> {
        if let Some(line) = self.lines.get(&style.key).and_then(|lines| lines.get(text)) {
            self.line_counters.hits += 1;
            return Ok(Rc::clone(line));
        }
        self.line_counters.misses += 1;
        let system = self.system.get_or_insert_with(open_fonts);
        let fitted = fitted_size(system, &style.request, LOGICAL_CELL_HEIGHT * style.glyph)?;
        let shaped = system.shape(text, &style.request, fitted, &[])?;
        let line = Rc::new(ShapedLine { fitted, shaped });
        if self.cached_lines >= LINE_MEMO_ENTRIES {
            self.line_counters.evictions += self.cached_lines as u64;
            self.lines.clear();
            self.cached_lines = 0;
        }
        self.lines.entry(style.key).or_default().insert(Box::from(text), Rc::clone(&line));
        self.cached_lines += 1;
        Ok(line)
    }

    /// Width of `text` on one line, in cells and fractions of a cell of `cell` device pixels.
    pub(crate) fn advance_cells(
        &mut self,
        text: &str,
        style: &LineStyle,
        cell: PixelDimensions,
    ) -> Result<f32, ShapeError> {
        let advance = self.line(text, style)?.shaped.advance();
        Ok(advance * cells_per_advance(cell))
    }

    /// How wide the widest line of `text` is on the pixel route, in `units`: the advance
    /// [`TextRaster::draw`] shapes it at, rounded up to a whole one.
    pub(crate) fn display_width(
        &mut self,
        text: &str,
        style: &LineStyle,
        cell: PixelDimensions,
        units: LayoutUnits,
    ) -> Result<u32, ShapeError> {
        let mut widest = 0.0_f32;
        for line in text.split('\n') {
            widest = widest.max(self.advance_cells(line, style, cell)?);
        }
        let widest = widest * f32::saturating_from(units.columns);
        // A hair of slack keeps an exact multiple of a cell from rounding up a whole extra cell.
        Ok(u32::saturating_from((widest - 1e-3).ceil().max(1.0)))
    }

    /// Where the ascending byte `offsets` of `text` lie on the line, in cells; `None`
    /// where an offset is not a grapheme boundary of the shaped line.
    pub(crate) fn boundary_cells(
        &mut self,
        text: &str,
        offsets: &[usize],
        style: &LineStyle,
        cell: PixelDimensions,
    ) -> Option<RowShape> {
        let line = self.line(text, style).ok()?;
        let scale = cells_per_advance(cell);
        let shaped = &line.shaped;
        let carets = offsets
            .iter()
            .map(|offset| shaped.caret_x(*offset).map(|x| x * scale))
            .collect::<Option<_>>()?;
        let starts = if shaped.has_right_to_left() { offsets.split_last()?.1 } else { &[] };
        let edges = starts
            .iter()
            .map(|offset| shaped.grapheme_edges(*offset).map(|(lo, hi)| (lo * scale, hi * scale)))
            .collect::<Option<_>>()?;
        Some(RowShape { carets, edges })
    }
}

/// Bundled faces, then installed fonts for graphemes none of them draws.
fn open_fonts() -> FontSystem {
    let mut system = FontSystem::new();
    system.load_system_fonts_on_demand();
    system
}

/// Cells per logical pixel of shaped advance on a device whose cells are `cell` pixels.
fn cells_per_advance(cell: PixelDimensions) -> f32 {
    f32::saturating_from(cell.height()) / LOGICAL_CELL_HEIGHT / f32::saturating_from(cell.width())
}

/// Proportional text's width: the shaped advance of a line in the engine's fonts.
#[derive(Debug)]
struct ShapedMeasure {
    fonts: Rc<RefCell<TextFonts>>,
    style: LineStyle,
    cell: PixelDimensions,
    /// What its widths are in.
    units: LayoutUnits,
}

impl LineMeasure for ShapedMeasure {
    fn advance(&self, text: &str) -> f32 {
        // A face the shaper refuses is also refused at paint, which then draws nothing.
        let cells = self
            .fonts
            .borrow_mut()
            .advance_cells(text, &self.style, self.cell)
            .unwrap_or_else(|_| f32::saturating_from(text.chars().count()));
        cells * f32::saturating_from(self.units.columns)
    }

    fn key(&self) -> u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (self.style.key, self.cell.width(), self.cell.height()).hash(&mut hasher);
        if !self.units.is_cell() {
            self.units.hash(&mut hasher);
        }
        hasher.finish()
    }

    fn slack(&self) -> f32 {
        if self.units.is_cell() { 1e-3 } else { LayoutUnits::SLACK }
    }
}

/// The fonts and device cell proportional text is laid out in.
#[derive(Clone, Debug)]
pub(crate) struct ProportionalText {
    pub(super) fonts: Rc<RefCell<TextFonts>>,
    cell: PixelDimensions,
    units: LayoutUnits,
    one_per_cell: bool,
    foreground_known: bool,
}

impl ProportionalText {
    pub(crate) fn new(
        fonts: Rc<RefCell<TextFonts>>,
        cell: PixelDimensions,
        foreground_known: bool,
    ) -> Self {
        Self { fonts, cell, units: LayoutUnits::CELL, one_per_cell: false, foreground_known }
    }

    /// The same fonts, measuring in the units the layout is solved in.
    pub(crate) fn in_units(self, units: LayoutUnits) -> Self {
        Self { units, ..self }
    }

    pub(crate) const fn units(&self) -> LayoutUnits {
        self.units
    }

    /// Whether the terminal reported its default foreground, which text without a color uses.
    pub(crate) const fn foreground_known(&self) -> bool {
        self.foreground_known
    }

    /// The same fonts, with lines still broken by shaped width but each laid out one grapheme per
    /// cell, as a terminal draws them: every letter shows, the line overflows its shaped width.
    pub(crate) fn one_per_cell(&self) -> Self {
        Self { one_per_cell: true, ..self.clone() }
    }

    pub(crate) const fn is_one_per_cell(&self) -> bool {
        self.one_per_cell
    }

    /// The measure layout and paint wrap, clip and size `style`'s text by.
    pub(crate) fn measure(&self, style: &LineStyle) -> TextMeasure {
        TextMeasure(Rc::new(ShapedMeasure {
            fonts: Rc::clone(&self.fonts),
            style: style.clone(),
            cell: self.cell,
            units: self.units,
        }))
    }

    pub(crate) fn display_width(&self, text: &str, style: &LineStyle) -> Result<u32, ShapeError> {
        self.fonts.borrow_mut().display_width(text, style, self.cell, self.units)
    }

    /// How wide `text` is on one line, in cells; nothing for a face the shaper refuses.
    pub(crate) fn advance_cells(&self, text: &str, style: &LineStyle) -> f32 {
        self.fonts.borrow_mut().advance_cells(text, style, self.cell).unwrap_or(0.0)
    }

    pub(crate) fn boundary_cells(
        &self,
        text: &str,
        offsets: &[usize],
        style: &LineStyle,
    ) -> Option<RowShape> {
        self.fonts.borrow_mut().boundary_cells(text, offsets, style, self.cell)
    }

    /// An identity for frames laid out here: they depend on the style and the cell.
    pub(crate) fn key(&self, style: &LineStyle) -> u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (style.key, self.cell.width(), self.cell.height()).hash(&mut hasher);
        if !self.units.is_cell() {
            self.units.hash(&mut hasher);
        }
        hasher.finish()
    }

    pub(crate) const fn cell(&self) -> PixelDimensions {
        self.cell
    }
}

/// The size at which a non-monospace face's line height fills `nominal`. Measured on a Latin
/// probe, so a fallback face taller than the requested one (CJK) does not shrink its whole line.
pub(super) fn fitted_size(
    system: &mut FontSystem,
    request: &FontRequest,
    nominal: f32,
) -> Result<f32, ShapeError> {
    let line = system.shape("x", request, nominal, &[])?;
    let line = line.ascent() + line.descent();
    Ok(if line > 0.0 { nominal * nominal / line } else { nominal })
}

impl fmt::Debug for TextFonts {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TextFonts")
            .field("loaded", &self.system.is_some())
            .field("glyphs", &self.atlas.len())
            .finish_non_exhaustive()
    }
}
