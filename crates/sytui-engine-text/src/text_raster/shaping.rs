//! Shaping with fallback runs and source-cluster maps.

use std::ops::Range;
use std::sync::Arc;
use sytui_engine_core::SaturatingFrom;

use harfrust::{Buffer, Direction, Feature, ShapeOptions, ShaperFont, Tag};
use unicode_bidi::{BidiInfo, Level};
use unicode_segmentation::UnicodeSegmentation;

use super::fonts::{FaceKey, FontError, FontRequest, FontSystem, LoadedFace};
use super::installed::script_of;
use crate::SYTUI_TAB_SIZE;

/// Maximum source bytes shaped as one string.
pub(super) const MAX_SHAPED_BYTES: usize = 1 << 16;

/// OpenType feature setting such as `calt=0` or `liga=1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FontFeature {
    /// Four-byte OpenType tag.
    pub tag: [u8; 4],
    /// Feature value; 0 disables, 1 enables.
    pub value: u32,
}

/// Failure to shape a string.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum ShapeError {
    /// Font resolution failed.
    Font(FontError),
    /// Source exceeds `MAX_SHAPED_BYTES`.
    TooLong(usize),
    /// Size is not a finite positive number.
    InvalidSize,
    /// Text contains a line break; shape one line at a time.
    LineBreak,
    /// The shaper rejected a run.
    Shaper,
}

impl core::fmt::Display for ShapeError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::Font(error) => error.fmt(f),
            Self::TooLong(n) => write!(f, "text of {n} bytes exceeds {MAX_SHAPED_BYTES}"),
            Self::InvalidSize => f.write_str("font size must be finite and positive"),
            Self::LineBreak => f.write_str("text contains a line break"),
            Self::Shaper => f.write_str("shaper rejected the text run"),
        }
    }
}

impl std::error::Error for ShapeError {}

impl From<FontError> for ShapeError {
    fn from(error: FontError) -> Self {
        Self::Font(error)
    }
}

/// One positioned glyph in logical pixels, relative to the line origin and
/// baseline (y grows downward).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShapedGlyph {
    /// Index into the faces used by the shaped text.
    pub(super) face: usize,
    /// Glyph id in that face.
    pub glyph: u32,
    /// Pen x including the shaper offset.
    pub x: f32,
    /// Pen y including the shaper offset.
    pub y: f32,
    /// Index of the source cluster this glyph belongs to.
    pub cluster: usize,
}

#[derive(Clone, Debug)]
struct Cluster {
    bytes: Range<usize>,
    glyphs: Range<usize>,
    x0: f32,
    x1: f32,
    rtl: bool,
}

/// Pixel slot of one source grapheme.
#[derive(Clone, Debug)]
struct Slot {
    bytes: Range<usize>,
    lo: f32,
    hi: f32,
    rtl: bool,
}

impl Slot {
    fn leading(&self) -> f32 {
        if self.rtl { self.hi } else { self.lo }
    }
}

/// A search hit: source byte range plus the pixel spans it covers.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchMatch {
    /// Matched source byte range, on grapheme boundaries.
    pub bytes: Range<usize>,
    /// Merged horizontal spans `(x0, x1)` of the match, in logical pixels.
    pub spans: Vec<(f32, f32)>,
}

/// Shaped single-line text with source maps.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct ShapedText {
    source: String,
    size: f32,
    faces: Vec<Arc<LoadedFace>>,
    glyphs: Vec<ShapedGlyph>,
    clusters: Vec<Cluster>,
    /// Grapheme slots sorted by source byte offset.
    slots: Vec<Slot>,
    advance: f32,
    ascent: f32,
    descent: f32,
    /// Whether the line starts at its right edge.
    rtl: bool,
}

impl FontSystem {
    /// The size in logical pixels at which the request's primary glyph
    /// advance (measured on `0`) equals `advance`; for a monospace family
    /// that is the advance of every glyph, so a run lines up with cells
    /// `advance` wide.
    ///
    /// # Errors
    ///
    /// See [`ShapeError`]; also [`ShapeError::InvalidSize`] for a
    /// non-positive `advance` or a face without an advance for `0`.
    pub fn size_for_advance(
        &mut self,
        request: &FontRequest,
        advance: f32,
    ) -> Result<f32, ShapeError> {
        const PROBE_SIZE: f32 = 1000.0;
        if !advance.is_finite() || advance <= 0.0 {
            return Err(ShapeError::InvalidSize);
        }
        let unit = self.shape("0", request, PROBE_SIZE, &[])?.advance();
        if unit <= 0.0 {
            return Err(ShapeError::InvalidSize);
        }
        Ok(PROBE_SIZE * advance / unit)
    }

    /// Shapes one line of `text` at `size` logical pixels.
    ///
    /// Each grapheme uses the first face in the request's fallback chain that
    /// covers all of its scalars, then a system face when enabled, then the
    /// primary face (`.notdef`).  Cluster values passed to the shaper are
    /// source byte offsets, so every output glyph maps back to the source.
    ///
    /// # Errors
    ///
    /// See [`ShapeError`].
    pub fn shape(
        &mut self,
        text: &str,
        request: &FontRequest,
        size: f32,
        features: &[FontFeature],
    ) -> Result<ShapedText, ShapeError> {
        if !size.is_finite() || size <= 0.0 {
            return Err(ShapeError::InvalidSize);
        }
        if text.len() > MAX_SHAPED_BYTES {
            return Err(ShapeError::TooLong(text.len()));
        }
        if text.chars().any(|c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')) {
            return Err(ShapeError::LineBreak);
        }
        self.set_optical_size(size);
        let chain = self.chain(request)?;
        let tabular = request.tabular_figures.then(|| Feature::new(Tag::new(b"tnum"), 1, ..));
        let features: Vec<Feature> = tabular
            .into_iter()
            .chain(features.iter().map(|f| Feature::new(Tag::new(&f.tag), f.value, ..)))
            .collect();
        let mut out = ShapedText {
            source: text.to_owned(),
            size,
            faces: Vec::new(),
            glyphs: Vec::new(),
            clusters: Vec::new(),
            slots: Vec::new(),
            advance: 0.0,
            ascent: chain.first().map_or(0.0, |f| f.ascent_em() * size),
            descent: chain.first().map_or(0.0, |f| f.descent_em() * size),
            rtl: request.rtl,
        };
        // UAX #9: resolve embedding levels, then lay the level runs out in
        // visual order. Each run is shaped in its own direction; faces split a
        // run in logical order, which an odd level then mirrors.
        // The line has the direction of its element, whatever letter it starts with.
        let base = if request.rtl { Level::rtl() } else { Level::ltr() };
        let bidi = BidiInfo::new(text, Some(base));
        // One of only right-to-left words also begins at their right.
        out.rtl |= !text.is_empty() && bidi.levels.iter().all(Level::is_rtl);
        for paragraph in &bidi.paragraphs {
            let (levels, level_runs) = bidi.visual_runs(paragraph, paragraph.range.clone());
            for run in level_runs {
                let rtl = levels[run.start].is_rtl();
                let mut pieces = self.face_runs(text, run, &chain, request);
                if rtl {
                    pieces.reverse();
                }
                for (face, range) in pieces {
                    out.push_run(text, &face, range, size, &features, rtl)?;
                }
            }
        }
        out.finish_slots();
        Ok(out)
    }

    /// Splits `range` into maximal runs that share one fallback face, in
    /// logical order.
    fn face_runs(
        &mut self,
        text: &str,
        range: Range<usize>,
        chain: &[Arc<LoadedFace>],
        request: &FontRequest,
    ) -> Vec<(Arc<LoadedFace>, Range<usize>)> {
        let mut runs: Vec<(Arc<LoadedFace>, Range<usize>)> = Vec::new();
        for (offset, grapheme) in text[range.clone()].grapheme_indices(true) {
            let start = range.start + offset;
            let before = runs.last().map(|(face, _)| face);
            let face = self.face_for(grapheme, chain, request, before);
            match runs.last_mut() {
                Some((last, run)) if last.key == face.key => run.end = start + grapheme.len(),
                _ => runs.push((face, start..start + grapheme.len())),
            }
        }
        runs
    }

    fn face_for(
        &mut self,
        grapheme: &str,
        chain: &[Arc<LoadedFace>],
        request: &FontRequest,
        before: Option<&Arc<LoadedFace>>,
    ) -> Arc<LoadedFace> {
        // Braille is drawn as dots, not from a font: the requested face only gives its cell.
        if braille_dots(grapheme).is_some() {
            return Arc::clone(&chain[0]);
        }
        // Neither needs a glyph, so neither may start the search through the installed fonts.
        let probe: Vec<char> =
            grapheme.chars().filter(|c| !c.is_control() && !is_default_ignorable(*c)).collect();
        let emoji = prefers_emoji(grapheme);
        // The bundled emoji have no glyphs for joined ones: a family would be its members in a row.
        if emoji
            && grapheme.contains('\u{200D}')
            && let Some(face) = self.system_face_for(&probe, request, true)
        {
            return face;
        }
        if emoji
            && let Some(face) =
                self.emoji_face(chain).filter(|f| probe.iter().all(|c| f.covers(*c)))
        {
            return face;
        }
        if let Some(face) = chain.iter().find(|face| probe.iter().all(|c| face.covers(*c))) {
            return Arc::clone(face);
        }
        // Punctuation that several scripts share looks like the word it ends.
        if let Some(face) = before.filter(|face| probe.iter().all(|c| face.covers(*c)))
            && script_of(&probe).is_none()
        {
            return Arc::clone(face);
        }
        // The whole cluster from one face, so that marks stack; else what its first letter has.
        let found = self.system_cluster_face(&probe, emoji, request).or_else(|| {
            self.system_cluster_face(probe.get(..1).unwrap_or_default(), emoji, request)
        });
        found.unwrap_or_else(|| Arc::clone(&chain[0]))
    }

    /// An installed face with every one of `probe`; an emoji prefers one with color glyphs.
    fn system_cluster_face(
        &mut self,
        probe: &[char],
        emoji: bool,
        request: &FontRequest,
    ) -> Option<Arc<LoadedFace>> {
        if probe.is_empty() {
            return None;
        }
        let color = emoji.then(|| self.system_face_for(probe, request, true)).flatten();
        color.or_else(|| self.system_face_for(probe, request, false))
    }
}

/// Whether `grapheme` asks for emoji presentation: an explicit U+FE0F, or a
/// pictograph that is emoji by default.
fn prefers_emoji(grapheme: &str) -> bool {
    grapheme.contains('\u{FE0F}') || grapheme.chars().any(is_emoji)
}

/// Whether `c` is an emoji without a selector (the `Emoji_Presentation` set) or half a flag.
pub(super) fn is_emoji(c: char) -> bool {
    matches!(c,
        '\u{1F1E6}'..='\u{1F1FF}' | '\u{1F300}'..='\u{1F64F}' | '\u{1F680}'..='\u{1F6FF}' | '\u{1F900}'..='\u{1FAFF}'
        | '\u{231A}' | '\u{231B}' | '\u{23E9}'..='\u{23EC}' | '\u{23F0}' | '\u{23F3}'
        | '\u{25FD}' | '\u{25FE}' | '\u{2614}' | '\u{2615}' | '\u{2648}'..='\u{2653}'
        | '\u{267F}' | '\u{2693}' | '\u{26A1}' | '\u{26AA}' | '\u{26AB}' | '\u{26BD}'
        | '\u{26BE}' | '\u{26C4}' | '\u{26C5}' | '\u{26CE}' | '\u{26D4}' | '\u{26EA}'
        | '\u{26F2}' | '\u{26F3}' | '\u{26F5}' | '\u{26FA}' | '\u{26FD}' | '\u{2705}'
        | '\u{270A}' | '\u{270B}' | '\u{2728}' | '\u{274C}' | '\u{274E}' | '\u{2753}'..='\u{2755}'
        | '\u{2757}' | '\u{2795}'..='\u{2797}' | '\u{27B0}' | '\u{27BF}' | '\u{2B1B}'
        | '\u{2B1C}' | '\u{2B50}' | '\u{2B55}')
}

/// The raised dots of a grapheme that is one braille pattern, as Unicode numbers them: bit 0 to 2
/// the left column from the top, 3 to 5 the right one, 6 and 7 the fourth row.
fn braille_dots(grapheme: &str) -> Option<u8> {
    let mut chars = grapheme.chars();
    let first = u32::from(chars.next()?);
    if chars.next().is_some() {
        return None;
    }
    u8::try_from(first.checked_sub(0x2800)?).ok()
}

pub(super) fn is_default_ignorable(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FE00}'..='\u{FE0F}' | '\u{FEFF}' | '\u{AD}' | '\u{61C}' | '\u{E0000}'..='\u{E007F}' | '\u{E0100}'..='\u{E01EF}')
}

impl ShapedText {
    fn push_run(
        &mut self,
        text: &str,
        face: &Arc<LoadedFace>,
        range: Range<usize>,
        size: f32,
        features: &[Feature],
        rtl: bool,
    ) -> Result<(), ShapeError> {
        let mut buffer = Buffer::new();
        for (offset, ch) in text[range.clone()].char_indices() {
            // A tab is shaped as a space and widened to the next tab stop below.
            buffer.push(
                u32::from(if ch == '\t' { ' ' } else { ch }),
                u32::try_from(range.start + offset).map_err(|_| ShapeError::Shaper)?,
            );
        }
        buffer.guess_segment_properties();
        buffer.set_direction(if rtl { Direction::RightToLeft } else { Direction::LeftToRight });
        let shaper_font = ShaperFont::new(&face.font);
        harfrust::shape(&shaper_font, &mut buffer, ShapeOptions::new().features(features))
            .map_err(|_| ShapeError::Shaper)?;
        let face_index = self.face_index(face);
        let k = size / face.units_per_em;
        let infos = buffer.glyph_infos();
        let positions = buffer.glyph_positions();
        let mut values: Vec<usize> = infos.iter().map(|i| i.cluster as usize).collect();
        values.sort_unstable();
        values.dedup();
        let mut pen = self.advance;
        let mut run_clusters: Vec<Cluster> = Vec::new();
        for (info, pos) in infos.iter().zip(positions) {
            let start = info.cluster as usize;
            let glyph_index = self.glyphs.len();
            if run_clusters.last().is_none_or(|c| c.bytes.start != start) {
                let end = values
                    .get(values.partition_point(|v| *v <= start))
                    .copied()
                    .unwrap_or(range.end);
                run_clusters.push(Cluster {
                    bytes: start..end,
                    glyphs: glyph_index..glyph_index,
                    x0: pen,
                    x1: pen,
                    rtl,
                });
            }
            let cluster_index = self.clusters.len() + run_clusters.len() - 1;
            self.glyphs.push(ShapedGlyph {
                face: face_index,
                glyph: info.glyph_id,
                x: pen + f32::saturating_from(pos.x_offset) * k,
                y: -(f32::saturating_from(pos.y_offset)) * k,
                cluster: cluster_index,
            });
            let mut step = f32::saturating_from(pos.x_advance) * k;
            if text.as_bytes().get(start) == Some(&b'\t') {
                let tab_stop = step * f32::saturating_from(SYTUI_TAB_SIZE);
                if tab_stop > 0.0 {
                    let rest = tab_stop - pen.rem_euclid(tab_stop);
                    // A pen that float error left just short of a stop goes on to the next one.
                    step = if rest < step / 2.0 { rest + tab_stop } else { rest };
                }
            }
            pen += step;
            if let Some(cluster) = run_clusters.last_mut() {
                cluster.glyphs.end = glyph_index + 1;
                cluster.x1 = pen;
            }
        }
        self.advance = pen;
        self.clusters.extend(run_clusters);
        Ok(())
    }

    fn face_index(&mut self, face: &Arc<LoadedFace>) -> usize {
        let key: FaceKey = face.key;
        self.faces.iter().position(|f| f.key == key).unwrap_or_else(|| {
            self.faces.push(Arc::clone(face));
            self.faces.len() - 1
        })
    }

    fn finish_slots(&mut self) {
        let mut slots: Vec<Slot> = Vec::new();
        for cluster in &self.clusters {
            let slice = &self.source[cluster.bytes.clone()];
            let graphemes: Vec<(usize, &str)> = slice.grapheme_indices(true).collect();
            let n = f32::saturating_from(graphemes.len().max(1));
            let width = cluster.x1 - cluster.x0;
            for (i, (offset, grapheme)) in graphemes.iter().enumerate() {
                let (a, b) =
                    (width * f32::saturating_from(i) / n, width * f32::saturating_from(i + 1) / n);
                let (lo, hi) = if cluster.rtl {
                    (cluster.x1 - b, cluster.x1 - a)
                } else {
                    (cluster.x0 + a, cluster.x0 + b)
                };
                let start = cluster.bytes.start + offset;
                slots.push(Slot { bytes: start..start + grapheme.len(), lo, hi, rtl: cluster.rtl });
            }
        }
        slots.sort_by_key(|s| s.bytes.start);
        self.slots = slots;
    }

    /// Source string this text was shaped from.
    #[must_use]
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Logical font size in pixels.
    #[must_use]
    pub fn size(&self) -> f32 {
        self.size
    }

    /// Total advance in logical pixels.
    #[must_use]
    pub fn advance(&self) -> f32 {
        self.advance
    }

    /// Ascent above the baseline of the requested face: a fallback face never moves the line.
    #[must_use]
    pub fn ascent(&self) -> f32 {
        self.ascent
    }

    /// Descent below the baseline of the requested face.
    #[must_use]
    pub fn descent(&self) -> f32 {
        self.descent
    }

    /// Positioned glyphs in visual run order.
    #[must_use]
    pub fn glyphs(&self) -> &[ShapedGlyph] {
        &self.glyphs
    }

    /// Source byte range of the cluster that produced `glyph`.
    #[must_use]
    pub fn cluster_bytes(&self, glyph: &ShapedGlyph) -> Range<usize> {
        self.clusters[glyph.cluster].bytes.clone()
    }

    /// Number of glyphs in the cluster that produced `glyph`.
    #[must_use]
    pub fn cluster_glyph_count(&self, glyph: &ShapedGlyph) -> usize {
        let range = &self.clusters[glyph.cluster].glyphs;
        range.end - range.start
    }

    /// The dots and the advance of the braille character `glyph` stands for, if it is one.
    pub(super) fn braille_cell(&self, glyph: &ShapedGlyph) -> Option<(u8, f32)> {
        let cluster = &self.clusters[glyph.cluster];
        braille_dots(&self.source[cluster.bytes.clone()])
            .map(|dots| (dots, cluster.x1 - cluster.x0))
    }

    pub(super) fn faces(&self) -> &[Arc<LoadedFace>] {
        &self.faces
    }

    /// X of the caret at source byte `byte`, if it is a grapheme boundary.
    ///
    /// The start and end of the line sit on the edges of the paragraph
    /// direction (right then left for RTL); every other boundary is the
    /// leading edge of the grapheme that starts there.
    #[must_use]
    pub fn caret_x(&self, byte: usize) -> Option<f32> {
        if self.slots.is_empty() {
            return (byte == 0 && self.source.is_empty()).then_some(0.0);
        }
        if byte == 0 {
            return Some(self.line_edge(true));
        }
        if byte == self.source.len() {
            return Some(self.line_edge(false));
        }
        let index = self.slots.binary_search_by_key(&byte, |s| s.bytes.start).ok()?;
        Some(self.slots[index].leading())
    }

    /// The left and right edge of the grapheme that starts at source byte `byte`.
    #[must_use]
    pub fn grapheme_edges(&self, byte: usize) -> Option<(f32, f32)> {
        let index = self.slots.binary_search_by_key(&byte, |slot| slot.bytes.start).ok()?;
        Some((self.slots[index].lo, self.slots[index].hi))
    }

    /// Whether any grapheme of the line reads from right to left.
    #[must_use]
    pub fn has_right_to_left(&self) -> bool {
        self.slots.iter().any(|slot| slot.rtl)
    }

    /// X of the logical start (`start`) or end of the line.
    fn line_edge(&self, start: bool) -> f32 {
        if start == self.rtl { self.advance } else { 0.0 }
    }

    /// Nearest grapheme boundary (source byte) to pixel `x`.
    #[must_use]
    pub fn byte_at_x(&self, x: f32) -> usize {
        let len = self.source.len();
        self.slots
            .iter()
            .map(|s| s.bytes.start)
            .chain(std::iter::once(len))
            .filter_map(|byte| self.caret_x(byte).map(|at| (byte, at)))
            .min_by(|a, b| (a.1 - x).abs().total_cmp(&(b.1 - x).abs()))
            .map_or(0, |c| c.0)
    }

    /// Pixel spans covered by the source range `bytes`, merged.
    ///
    /// Returns `None` when an end is not a grapheme boundary.
    #[must_use]
    pub fn spans_for(&self, bytes: Range<usize>) -> Option<Vec<(f32, f32)>> {
        self.caret_x(bytes.start)?;
        self.caret_x(bytes.end)?;
        let mut spans: Vec<(f32, f32)> = Vec::new();
        for slot in &self.slots {
            if slot.bytes.start < bytes.start || slot.bytes.end > bytes.end {
                continue;
            }
            match spans.last_mut() {
                Some(last) if (last.1 - slot.lo).abs() < 0.01 => last.1 = slot.hi,
                Some(last) if (last.0 - slot.hi).abs() < 0.01 => last.0 = slot.lo,
                _ => spans.push((slot.lo, slot.hi)),
            }
        }
        Some(spans)
    }

    /// Source text selected by dragging between pixels `x0` and `x1`.
    #[must_use]
    pub fn text_between(&self, x0: f32, x1: f32) -> &str {
        let (a, b) = (self.byte_at_x(x0), self.byte_at_x(x1));
        &self.source[a.min(b)..a.max(b)]
    }

    /// Non-overlapping occurrences of `needle` that start and end on grapheme
    /// boundaries, with their pixel spans.
    pub fn find(&self, needle: &str) -> Vec<SearchMatch> {
        let mut found = Vec::new();
        if needle.is_empty() {
            return found;
        }
        let mut from = 0;
        while let Some(rel) = self.source[from..].find(needle) {
            let start = from + rel;
            let end = start + needle.len();
            if let Some(spans) = self.spans_for(start..end) {
                found.push(SearchMatch { bytes: start..end, spans });
                from = end;
            } else {
                from = start + self.source[start..].chars().next().map_or(1, char::len_utf8);
            }
        }
        found
    }
}
