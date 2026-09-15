//! Bounded styled text runs and grapheme-safe terminal cell spans.
//!
//! This module is the boundary between text layout and the retained cell
//! renderer.  Input runs are segmented once when [`TextRunBuffer`] is built;
//! later layouts consume the materialized clusters instead of reparsing their
//! source strings.  A span owns one grapheme and its terminal-cell width, so
//! a wide grapheme can never be split at a style or cell boundary.

use std::{fmt, sync::Arc};

use crate::{UnicodeClusterKind, UnicodeProfile, style_ir::TextAlign};

/// Maximum number of runs admitted by one text buffer.
pub const MAX_TEXT_RUNS: usize = 65_536;
/// Maximum total source bytes admitted by one text buffer.
pub const MAX_TEXT_BUFFER_BYTES: usize = crate::MAX_UNICODE_INPUT_BYTES;
/// Maximum number of materialized terminal cells in one frame.
pub const MAX_TEXT_CELLS: usize = 1_000_000;
/// Maximum number of rows in one materialized frame.
pub const MAX_TEXT_ROWS: usize = MAX_TEXT_CELLS;

/// A renderer-owned style identity.
///
/// The engine does not expose protocol or terminal style records here.  A
/// host resolves its style table to a stable identity before constructing a
/// run, and every cell produced from that run retains the identity.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct TextStyle {
    id: u64,
}

impl TextStyle {
    /// Construct a style from a stable host-owned identity.
    pub const fn new(id: u64) -> Self {
        Self { id }
    }

    /// Return the stable style identity.
    pub const fn id(self) -> u64 {
        self.id
    }
}

/// A shaped input run before Unicode segmentation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextRun {
    text: Vec<u8>,
    style: TextStyle,
    selectable: bool,
    source: TextRunSource,
    source_owner: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum TextRunSource {
    SelfText { tracked: bool },
    Mapped { text: Vec<u8>, ranges: Vec<SourceMapRange> },
}

/// A display-text replacement and its authoritative source range.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct SourceMapRange {
    pub(crate) display_start: usize,
    pub(crate) display_end: usize,
    pub(crate) source_start: usize,
    pub(crate) source_end: usize,
}

impl TextRun {
    /// Construct a bounded run from UTF-8 or arbitrary bytes.
    ///
    /// Invalid UTF-8 is admitted and receives the same one-byte replacement
    /// policy as [`crate::segment_utf8`].
    ///
    /// # Errors
    ///
    /// Returns an error when `text` exceeds the retained input bound.
    pub fn new<T: AsRef<[u8]>>(text: T, style: TextStyle) -> Result<Self, TextRunError> {
        let text = text.as_ref();
        if text.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: text.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        Ok(Self {
            text: text.to_vec(),
            style,
            selectable: true,
            source: TextRunSource::SelfText { tracked: true },
            source_owner: None,
        })
    }

    pub(crate) fn new_untracked<T: AsRef<[u8]>>(
        text: T,
        style: TextStyle,
    ) -> Result<Self, TextRunError> {
        let text = text.as_ref();
        if text.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: text.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        Ok(Self {
            text: text.to_vec(),
            style,
            selectable: true,
            source: TextRunSource::SelfText { tracked: false },
            source_owner: None,
        })
    }

    pub(crate) fn new_with_source_map<T: AsRef<[u8]>, S: AsRef<[u8]>>(
        text: T,
        source: S,
        ranges: Vec<SourceMapRange>,
        style: TextStyle,
    ) -> Result<Self, TextRunError> {
        let text = text.as_ref();
        let source = source.as_ref();
        if text.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: text.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        if source.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: source.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        Ok(Self {
            text: text.to_vec(),
            style,
            selectable: true,
            source: TextRunSource::Mapped { text: source.to_vec(), ranges },
            source_owner: None,
        })
    }

    pub(crate) fn with_source_owner(mut self, owner: u64) -> Self {
        self.source_owner = Some(owner);
        self
    }

    /// Return the original run bytes.
    pub fn bytes(&self) -> &[u8] {
        &self.text
    }

    /// Return the original text when it is valid UTF-8.
    pub fn text(&self) -> Option<&str> {
        std::str::from_utf8(&self.text).ok()
    }

    /// Return the style identity retained by this run.
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return whether this run participates in renderer text selection.
    pub const fn selectable(&self) -> bool {
        self.selectable
    }

    /// Mark this run as selectable or selection-excluded.
    #[must_use]
    pub const fn with_selectable(mut self, selectable: bool) -> Self {
        self.selectable = selectable;
        self
    }

    pub(crate) fn source_bytes(&self) -> &[u8] {
        match &self.source {
            TextRunSource::SelfText { .. } => &self.text,
            TextRunSource::Mapped { text, .. } => text,
        }
    }

    pub(crate) fn append_cache_key(&self, payload: &mut Vec<u8>) {
        payload.push(u8::from(self.selectable));
        match self.source_owner {
            Some(owner) => {
                payload.push(1);
                payload.extend_from_slice(&owner.to_le_bytes());
            }
            None => payload.push(0),
        }
        match &self.source {
            TextRunSource::SelfText { tracked } => {
                payload.push(0);
                payload.push(u8::from(*tracked));
            }
            TextRunSource::Mapped { text, ranges } => {
                payload.push(1);
                payload.extend_from_slice(&(text.len() as u64).to_le_bytes());
                payload.extend_from_slice(text);
                payload.extend_from_slice(&(ranges.len() as u64).to_le_bytes());
                for range in ranges {
                    for value in [
                        range.display_start,
                        range.display_end,
                        range.source_start,
                        range.source_end,
                    ] {
                        payload.extend_from_slice(&(value as u64).to_le_bytes());
                    }
                }
            }
        }
    }

    fn source_utf16_length(&self) -> Result<usize, TextRunError> {
        match &self.source {
            TextRunSource::SelfText { .. } => {
                Ok(crate::unicode::decode_utf8(&self.text).text.encode_utf16().count())
            }
            TextRunSource::Mapped { text, .. } => {
                let source =
                    std::str::from_utf8(text).map_err(|_| TextRunError::InvalidSourceMap)?;
                Ok(source.encode_utf16().count())
            }
        }
    }

    fn source_tracked(&self) -> bool {
        match self.source {
            TextRunSource::SelfText { tracked } => tracked,
            TextRunSource::Mapped { .. } => true,
        }
    }

    pub(crate) fn source_map(&self) -> Option<&[SourceMapRange]> {
        match &self.source {
            TextRunSource::SelfText { .. } => None,
            TextRunSource::Mapped { ranges, .. } => Some(ranges),
        }
    }

    pub(crate) const fn source_owner(&self) -> Option<u64> {
        self.source_owner
    }
}

/// A source selection in concatenated run-byte offsets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextSelection {
    start: usize,
    end: usize,
}

impl TextSelection {
    /// Construct a non-empty, ordered source range.
    ///
    /// # Errors
    ///
    /// Returns an error when `start` is greater than `end`.
    pub const fn new(start: usize, end: usize) -> Result<Self, TextRunError> {
        if start > end {
            return Err(TextRunError::InvalidSelection { start, end });
        }
        Ok(Self { start, end })
    }

    /// Return the inclusive lower source offset.
    pub const fn start(self) -> usize {
        self.start
    }

    /// Return the exclusive upper source offset.
    pub const fn end(self) -> usize {
        self.end
    }

    fn intersects(self, start: usize, end: usize) -> bool {
        self.start < end && start < self.end
    }
}

/// Cursor shapes supported by the native cell model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CursorShape {
    /// A one-cell vertical bar.
    Bar,
    /// A full-cell block.
    Block,
    /// A one-cell underline.
    Underline,
}

/// A logical cursor in concatenated run-byte offsets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextCursor {
    offset: usize,
    shape: CursorShape,
    visible: bool,
}

impl TextCursor {
    /// Construct a cursor at a source boundary.
    pub const fn new(offset: usize, shape: CursorShape, visible: bool) -> Self {
        Self { offset, shape, visible }
    }

    /// Return the source offset requested by the host.
    pub const fn offset(self) -> usize {
        self.offset
    }

    /// Return the requested cursor shape.
    pub const fn shape(self) -> CursorShape {
        self.shape
    }

    /// Return whether the cursor should be painted.
    pub const fn visible(self) -> bool {
        self.visible
    }
}

/// Options applied while materializing a run buffer into terminal cells.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TextLayoutOptions {
    /// A source range that receives selection metadata.
    pub selection: Option<TextSelection>,
    /// Logical cursor metadata and source position.
    pub cursor: Option<TextCursor>,
}

/// Stable identity for one materialized grapheme.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GlyphId(u64);

impl GlyphId {
    /// Return the stable numeric identity.
    pub const fn value(self) -> u64 {
        self.0
    }

    pub(crate) fn restyled(self, style: TextStyle) -> Self {
        let mut hash = 0xcbf2_9ce4_8422_2325_u64;
        for value in [self.0, style.id()] {
            for byte in value.to_le_bytes() {
                hash ^= u64::from(byte);
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
        }
        Self(if hash == 0 { 1 } else { hash })
    }
}

/// The role occupied by one terminal cell.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CellRole {
    /// No grapheme occupies this cell.
    Empty,
    /// The first cell of a grapheme span.
    Head,
    /// A continuation cell belonging to a wide grapheme.
    Continuation { head_column: usize },
}

/// One materialized terminal cell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextCell {
    text: Option<String>,
    glyph: Option<GlyphId>,
    style: TextStyle,
    role: CellRole,
    selected: bool,
    selectable: bool,
    cursor: bool,
}

impl TextCell {
    /// Return the display text for a head cell. Continuation and empty cells
    /// have no independent text.
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }

    /// Return the grapheme identity, shared by head and continuation cells.
    pub const fn glyph_id(&self) -> Option<GlyphId> {
        self.glyph
    }

    /// Return the style retained by this cell.
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return the cell role.
    pub const fn role(&self) -> CellRole {
        self.role
    }

    /// Return whether this cell intersects the active selection.
    pub const fn selected(&self) -> bool {
        self.selected
    }

    /// Return whether this cell participates in renderer text selection.
    pub const fn selectable(&self) -> bool {
        self.selectable
    }

    /// Return whether this cell carries the logical cursor marker.
    pub const fn cursor(&self) -> bool {
        self.cursor
    }
}

/// One grapheme span in a materialized terminal frame.
#[expect(
    clippy::struct_excessive_bools,
    reason = "Text spans retain independent cursor, source-selection, renderer-selection, and selectability metadata."
)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellSpan {
    row: usize,
    column: usize,
    width: usize,
    text: Arc<str>,
    source_start: usize,
    source_end: usize,
    source_utf16_start: usize,
    source_utf16_end: usize,
    source_tracked: bool,
    source_owner: Option<u64>,
    glyph: GlyphId,
    style: TextStyle,
    selected: bool,
    selectable: bool,
    cursor: bool,
}

impl CellSpan {
    /// Return the row containing this span's head cell.
    pub const fn row(&self) -> usize {
        self.row
    }

    /// Return the head-cell column.
    pub const fn column(&self) -> usize {
        self.column
    }

    /// Return the number of terminal cells occupied by this grapheme.
    pub const fn width(&self) -> usize {
        self.width
    }

    /// Return display-ready grapheme text.
    pub fn text(&self) -> &str {
        &self.text
    }

    pub(crate) const fn text_storage(&self) -> &Arc<str> {
        &self.text
    }

    /// Return the concatenated source-byte range represented by this span.
    pub const fn source_range(&self) -> (usize, usize) {
        (self.source_start, self.source_end)
    }

    /// Return the concatenated UTF-16 source range represented by this span.
    pub const fn source_utf16_range(&self) -> (usize, usize) {
        (self.source_utf16_start, self.source_utf16_end)
    }

    /// Return whether this span has an authored source range.
    pub const fn source_tracked(&self) -> bool {
        self.source_tracked
    }

    /// Return the retained node identity that painted this span, if known.
    pub const fn source_owner(&self) -> Option<u64> {
        self.source_owner
    }

    /// Return the stable grapheme identity.
    pub const fn glyph_id(&self) -> GlyphId {
        self.glyph
    }

    /// Return the retained style.
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return whether this span intersects the active selection.
    pub const fn selected(&self) -> bool {
        self.selected
    }

    /// Return whether this grapheme participates in renderer text selection.
    pub const fn selectable(&self) -> bool {
        self.selectable
    }

    /// Return whether this span carries the logical cursor marker.
    pub const fn cursor(&self) -> bool {
        self.cursor
    }

    /// Return one cell projection without reparsing the grapheme.
    pub fn cell_at(&self, offset: usize) -> Option<TextCell> {
        if offset >= self.width {
            return None;
        }
        Some(TextCell {
            text: (offset == 0).then(|| self.text.to_string()),
            glyph: Some(self.glyph),
            style: self.style,
            role: (if offset == 0 {
                CellRole::Head
            } else {
                CellRole::Continuation { head_column: self.column }
            }),
            selected: self.selected,
            selectable: self.selectable,
            cursor: self.cursor,
        })
    }
}

/// A bounds-safe, reusable cell grid for span writes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellGrid {
    columns: usize,
    rows: usize,
    cells: Vec<TextCell>,
}

impl CellGrid {
    /// Create an empty grid.
    ///
    /// # Errors
    ///
    /// Returns an error when the dimensions are invalid or exceed grid bounds.
    pub fn new(columns: usize, rows: usize) -> Result<Self, TextRunError> {
        validate_dimensions(columns, rows)?;
        let count = columns.checked_mul(rows).ok_or(TextRunError::CellLimitExceeded {
            actual: usize::MAX,
            maximum: MAX_TEXT_CELLS,
        })?;
        if count > MAX_TEXT_CELLS {
            return Err(TextRunError::CellLimitExceeded { actual: count, maximum: MAX_TEXT_CELLS });
        }
        let empty = TextCell {
            text: None,
            glyph: None,
            style: TextStyle::default(),
            role: CellRole::Empty,
            selected: false,
            selectable: false,
            cursor: false,
        };
        Ok(Self { columns, rows, cells: vec![empty; count] })
    }

    /// Return the grid width.
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the grid height.
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return one cell by row and column.
    pub fn cell(&self, row: usize, column: usize) -> Option<&TextCell> {
        if row >= self.rows || column >= self.columns {
            return None;
        }
        self.cells.get(row * self.columns + column)
    }

    /// Return all cells in row-major order.
    pub fn cells(&self) -> &[TextCell] {
        &self.cells
    }

    /// Return an estimate of resident storage, including vector capacities
    /// and strings retained by head cells.
    pub fn memory_bytes(&self) -> usize {
        self.cells
            .capacity()
            .saturating_mul(std::mem::size_of::<TextCell>())
            .saturating_add(
                self.cells
                    .iter()
                    .filter_map(|cell| cell.text.as_ref())
                    .map(String::capacity)
                    .fold(0, usize::saturating_add),
            )
            .saturating_add(std::mem::size_of::<Self>())
    }

    /// Write a span, clearing any previous head or continuation it touches.
    ///
    /// Clearing the complete previous grapheme before writing prevents a
    /// narrow overwrite from leaving a stale wide continuation cell behind.
    ///
    /// # Errors
    ///
    /// Returns an error when the span is outside the grid or is otherwise invalid.
    pub fn write_span(&mut self, span: &CellSpan) -> Result<(), TextRunError> {
        if span.row >= self.rows
            || span.column >= self.columns
            || span.width == 0
            || span.width > self.columns - span.column
        {
            return Err(TextRunError::InvalidSpan {
                row: span.row,
                column: span.column,
                width: span.width,
            });
        }
        for column in span.column..span.column + span.width {
            self.clear_glyph_at(span.row, column);
        }
        for offset in 0..span.width {
            let index = span.row * self.columns + span.column + offset;
            self.cells[index] = span.cell_at(offset).ok_or(TextRunError::InvalidSpan {
                row: span.row,
                column: span.column,
                width: span.width,
            })?;
        }
        Ok(())
    }

    fn clear_glyph_at(&mut self, row: usize, column: usize) {
        let index = row * self.columns + column;
        let head_column = match self.cells[index].role {
            CellRole::Head => column,
            CellRole::Continuation { head_column } => head_column,
            CellRole::Empty => return,
        };
        let glyph = self.cells[index].glyph;
        self.cells[row * self.columns + head_column] = empty_cell();
        let mut cursor = head_column.saturating_add(1);
        while cursor < self.columns {
            let index = row * self.columns + cursor;
            let is_continuation = self.cells[index].glyph == glyph
                && matches!(
                    self.cells[index].role,
                    CellRole::Continuation { head_column: owner } if owner == head_column
                );
            if !is_continuation {
                break;
            }
            self.cells[index] = empty_cell();
            cursor = cursor.saturating_add(1);
        }
    }
}

/// A materialized frame produced from one run buffer.
///
/// Cloning a frame shares its immutable span and cell-grid storage, so a
/// positioned surface can reuse a frame without duplicating its text payload.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextFrame {
    columns: usize,
    rows: usize,
    spans: Arc<Vec<CellSpan>>,
    grid: Arc<CellGrid>,
    cursor: Option<CursorLocation>,
}

impl TextFrame {
    /// Return the frame width.
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the frame height.
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return spans in deterministic source/layout order.
    pub fn spans(&self) -> &[CellSpan] {
        self.spans.as_slice()
    }

    /// Return row-major cells. Strings are only stored on head cells.
    pub fn cells(&self) -> &[TextCell] {
        self.grid.cells()
    }

    /// Return the materialized cursor location, if requested.
    pub const fn cursor(&self) -> Option<CursorLocation> {
        self.cursor
    }

    /// Return an estimate of resident storage, including vector capacities
    /// and strings retained by spans and cells.
    pub fn memory_bytes(&self) -> usize {
        self.spans
            .capacity()
            .saturating_mul(std::mem::size_of::<CellSpan>())
            .saturating_add(
                self.spans.iter().map(|span| span.text.len()).fold(0, usize::saturating_add),
            )
            .saturating_add(self.grid.memory_bytes())
            .saturating_add(std::mem::size_of::<usize>().saturating_mul(4))
            .saturating_add(std::mem::size_of::<Self>())
    }
}

/// A cursor's resolved frame location.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CursorLocation {
    row: usize,
    column: usize,
    shape: CursorShape,
    visible: bool,
}

impl CursorLocation {
    /// Return the cursor row.
    pub const fn row(self) -> usize {
        self.row
    }

    /// Return the cursor column.
    pub const fn column(self) -> usize {
        self.column
    }

    /// Return the cursor shape.
    pub const fn shape(self) -> CursorShape {
        self.shape
    }

    /// Return whether the cursor should be painted.
    pub const fn visible(self) -> bool {
        self.visible
    }

    pub(crate) const fn translated(self, row: usize, column: usize) -> Self {
        Self { row, column, shape: self.shape, visible: self.visible }
    }
}

/// A materialized run buffer. Its clusters are reusable across frame paints.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextRunBuffer {
    profile: UnicodeProfile,
    runs: Vec<TextRun>,
    atoms: Vec<TextAtom>,
    source_length: usize,
}

impl TextRunBuffer {
    /// Segment and materialize runs exactly once.
    ///
    /// # Errors
    ///
    /// Returns an error when the profile, runs, or retained text bounds are invalid.
    pub fn new(runs: &[TextRun], profile: UnicodeProfile) -> Result<Self, TextRunError> {
        crate::unicode::validate_unicode_profile(profile)
            .map_err(|_| TextRunError::InvalidProfile)?;
        if runs.len() > MAX_TEXT_RUNS {
            return Err(TextRunError::RunLimitExceeded {
                actual: runs.len(),
                maximum: MAX_TEXT_RUNS,
            });
        }
        let source_length = runs.iter().try_fold(0usize, |total, run| {
            total.checked_add(run.source_bytes().len()).ok_or(TextRunError::InputTooLarge {
                actual: usize::MAX,
                maximum: MAX_TEXT_BUFFER_BYTES,
            })
        })?;
        if source_length > MAX_TEXT_BUFFER_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: source_length,
                maximum: MAX_TEXT_BUFFER_BYTES,
            });
        }
        let source_utf16_length = runs.iter().try_fold(0usize, |total, run| {
            total.checked_add(run.source_utf16_length()?).ok_or(TextRunError::InputTooLarge {
                actual: usize::MAX,
                maximum: MAX_TEXT_BUFFER_BYTES,
            })
        })?;

        let display_length = runs.iter().try_fold(0usize, |total, run| {
            total.checked_add(run.text.len()).ok_or(TextRunError::InputTooLarge {
                actual: usize::MAX,
                maximum: MAX_TEXT_BUFFER_BYTES,
            })
        })?;
        if display_length > MAX_TEXT_BUFFER_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: display_length,
                maximum: MAX_TEXT_BUFFER_BYTES,
            });
        }
        let mut source = String::with_capacity(display_length);
        let mut source_units = Vec::with_capacity(source_length);
        let mut style_ranges = Vec::with_capacity(runs.len());
        let mut source_offset = 0usize;
        let mut source_utf16_offset = 0usize;
        for (run_index, run) in runs.iter().enumerate() {
            let run_end = source_offset.saturating_add(run.source_bytes().len());
            let normalized_offset = source.len();
            let decoded = crate::unicode::decode_utf8(run.bytes());
            source.push_str(&decoded.text);
            source_units.extend(source_units_for_run(
                run,
                &decoded,
                normalized_offset,
                source_offset,
                source_utf16_offset,
            )?);
            if source_offset < run_end {
                style_ranges.push(TextStyleRange {
                    start: source_offset,
                    end: run_end,
                    style: run.style,
                    run_index,
                    source_tracked: run.source_tracked(),
                    selectable: run.selectable(),
                });
            }
            source_offset = run_end;
            source_utf16_offset = source_utf16_offset.saturating_add(run.source_utf16_length()?);
        }
        debug_assert_eq!(source_utf16_offset, source_utf16_length);

        let segmented = crate::segment_utf8(source.as_bytes(), profile);
        let atoms = materialize_atoms(&segmented, &source_units, &style_ranges, profile);
        Ok(Self { profile, runs: runs.to_vec(), atoms, source_length })
    }

    /// Return the selected Unicode profile.
    pub const fn profile(&self) -> UnicodeProfile {
        self.profile
    }

    /// Return the original immutable runs.
    pub fn runs(&self) -> &[TextRun] {
        &self.runs
    }

    /// Return concatenated source length in bytes.
    pub const fn source_length(&self) -> usize {
        self.source_length
    }

    pub(crate) fn cache_weight(&self) -> usize {
        let mut weight = std::mem::size_of::<Self>();
        weight = weight
            .saturating_add(self.runs.capacity().saturating_mul(std::mem::size_of::<TextRun>()));
        weight = weight
            .saturating_add(self.atoms.capacity().saturating_mul(std::mem::size_of::<TextAtom>()));
        for run in &self.runs {
            weight = weight.saturating_add(run.text.capacity());
            if let Some(ranges) = run.source_map() {
                weight = weight.saturating_add(run.source_bytes().len());
                weight = weight.saturating_add(
                    ranges.len().saturating_mul(std::mem::size_of::<SourceMapRange>()),
                );
            }
        }
        for atom in &self.atoms {
            weight = weight.saturating_add(atom.text.capacity());
        }
        weight
    }

    /// Materialize spans and cells for a bounded viewport without reparsing.
    ///
    /// # Errors
    ///
    /// Returns an error when the viewport, cursor, or materialized spans exceed bounds.
    pub fn layout(
        &self,
        columns: usize,
        options: TextLayoutOptions,
    ) -> Result<TextFrame, TextRunError> {
        self.layout_inner(columns, options, None, TextAlign::Start)
    }

    /// Materialize runs with bounded inline text alignment.
    pub(crate) fn layout_with_alignment(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        alignment: TextAlign,
    ) -> Result<TextFrame, TextRunError> {
        self.layout_inner(columns, options, None, alignment)
    }

    /// Materialize an input's explicit logical line and grapheme viewport.
    ///
    /// The host supplies the first visual line and grapheme column. Wrapped
    /// input rows are sliced from the ordinary cell layout, so selection and
    /// cursor source mapping remain native and grapheme-safe.
    pub(crate) fn layout_with_input_viewport(
        &self,
        columns: usize,
        rows: usize,
        top_line: usize,
        left_column: usize,
        wrap: bool,
        options: TextLayoutOptions,
    ) -> Result<TextFrame, TextRunError> {
        validate_layout_options(columns, options, self.source_length)?;
        validate_dimensions(columns, rows)?;
        if wrap {
            let row_limit = top_line.saturating_add(rows).min(MAX_TEXT_ROWS);
            let laid_out = self.layout_with_row_limit(columns, options, row_limit.max(rows))?;
            let top_line = top_line.min(laid_out.rows().saturating_sub(rows));
            let visible_end = top_line.saturating_add(rows);
            let spans: Vec<CellSpan> = laid_out
                .spans
                .iter()
                .filter(|span| span.row >= top_line && span.row < visible_end)
                .map(|span| {
                    let mut translated = span.clone();
                    translated.row -= top_line;
                    translated
                })
                .collect();
            let mut grid = CellGrid::new(columns, rows)?;
            for span in &spans {
                grid.write_span(span)?;
            }
            let cursor = laid_out.cursor.and_then(|cursor| {
                (cursor.row >= top_line && cursor.row < visible_end)
                    .then(|| cursor.translated(cursor.row - top_line, cursor.column))
            });
            return Ok(TextFrame {
                columns,
                rows,
                spans: Arc::new(spans),
                grid: Arc::new(grid),
                cursor,
            });
        }
        let line_count = self
            .atoms
            .iter()
            .filter(|atom| atom.kind == UnicodeClusterKind::HardBreak)
            .count()
            .saturating_add(1);
        let top_line = top_line.min(line_count.saturating_sub(rows));
        let visible_end = top_line.saturating_add(rows);
        let cursor_line =
            options.cursor.map(|cursor| input_cursor_line(&self.atoms, cursor.offset));
        let mut state = InputLayoutState::new(
            top_line,
            visible_end,
            left_column,
            columns,
            cursor_line,
            options,
        );

        for atom in &self.atoms {
            if !state.append(atom, self.profile)? {
                break;
            }
        }

        let (spans, cursor_location) = state.finish(self.source_length);

        let mut grid = CellGrid::new(columns, rows)?;
        for span in &spans {
            grid.write_span(span)?;
        }
        Ok(TextFrame {
            columns,
            rows,
            spans: Arc::new(spans),
            grid: Arc::new(grid),
            cursor: cursor_location,
        })
    }

    /// Materialize runs while retaining only the rows needed by a bounded
    /// positioned surface.
    ///
    /// The native compositor clips positioned surfaces after materialization.
    /// Limiting rows here prevents an overflowing source from allocating its
    /// entire wrapped height when only a small overlay window can be visible.
    pub(crate) fn layout_with_row_limit(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        max_rows: usize,
    ) -> Result<TextFrame, TextRunError> {
        if max_rows == 0 || max_rows > MAX_TEXT_ROWS {
            return Err(TextRunError::InvalidDimensions { columns, rows: max_rows });
        }
        self.layout_inner(columns, options, Some(max_rows), TextAlign::Start)
    }

    /// Materialize aligned runs while retaining only a bounded row prefix.
    pub(crate) fn layout_with_row_limit_and_alignment(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        max_rows: usize,
        alignment: TextAlign,
    ) -> Result<TextFrame, TextRunError> {
        if max_rows == 0 || max_rows > MAX_TEXT_ROWS {
            return Err(TextRunError::InvalidDimensions { columns, rows: max_rows });
        }
        self.layout_inner(columns, options, Some(max_rows), alignment)
    }

    fn layout_inner(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        row_limit: Option<usize>,
        alignment: TextAlign,
    ) -> Result<TextFrame, TextRunError> {
        validate_layout_options(columns, options, self.source_length)?;
        let mut state = LayoutState::default();
        for atom in &self.atoms {
            if !state.append(atom, columns, self.profile, options, row_limit)? {
                break;
            }
        }
        if state.cursor_location.is_none() {
            state.cursor_location =
                cursor_after_atoms(options.cursor, &self.atoms, state.row, state.column);
        }
        let mut spans = state.spans;
        align_spans(&mut spans, &mut state.cursor_location, columns, alignment);
        let rows = state.row.saturating_add(1);
        let rows = row_limit.map_or(rows, |limit| rows.min(limit));
        validate_dimensions(columns, rows)?;
        let mut grid = CellGrid::new(columns, rows)?;
        for span in &spans {
            grid.write_span(span)?;
        }
        Ok(TextFrame {
            columns,
            rows,
            spans: Arc::new(spans),
            grid: Arc::new(grid),
            cursor: state.cursor_location,
        })
    }
}

struct InputLayoutState {
    top_line: usize,
    visible_end: usize,
    left_column: usize,
    columns: usize,
    cursor_line: Option<usize>,
    options: TextLayoutOptions,
    current_line: usize,
    logical_column: usize,
    column: usize,
    cell_count: usize,
    spans: Vec<CellSpan>,
    cursor_location: Option<CursorLocation>,
    skip_line: bool,
}

impl InputLayoutState {
    fn new(
        top_line: usize,
        visible_end: usize,
        left_column: usize,
        columns: usize,
        cursor_line: Option<usize>,
        options: TextLayoutOptions,
    ) -> Self {
        Self {
            top_line,
            visible_end,
            left_column,
            columns,
            cursor_line,
            options,
            current_line: 0,
            logical_column: 0,
            column: 0,
            cell_count: 0,
            spans: Vec::new(),
            cursor_location: None,
            skip_line: false,
        }
    }

    fn append(&mut self, atom: &TextAtom, profile: UnicodeProfile) -> Result<bool, TextRunError> {
        if self.current_line >= self.visible_end {
            return Ok(false);
        }
        if atom.kind == UnicodeClusterKind::HardBreak {
            self.append_hard_break(atom);
            return Ok(true);
        }
        if self.skip_line {
            return Ok(true);
        }
        if self.current_line < self.top_line {
            self.logical_column = self.logical_column.saturating_add(1);
            return Ok(true);
        }
        if self.current_line >= self.visible_end {
            return Ok(false);
        }
        if self.logical_column < self.left_column {
            self.logical_column = self.logical_column.saturating_add(1);
            return Ok(true);
        }
        self.record_cursor_before(atom);
        self.append_atom(atom, profile)
    }

    fn append_hard_break(&mut self, atom: &TextAtom) {
        if self.current_line >= self.top_line
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|cursor| cursor.offset >= atom.source_start)
            && self.logical_column >= self.left_column
            && self.column < self.columns
        {
            self.cursor_location = self.cursor_location.or_else(|| self.cursor_at(self.column));
        }
        self.current_line = self.current_line.saturating_add(1);
        self.logical_column = 0;
        self.column = 0;
        self.skip_line = false;
    }

    fn record_cursor_before(&mut self, atom: &TextAtom) {
        if self.cursor_location.is_none()
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|cursor| cursor.offset <= atom.source_start)
            && self.column < self.columns
        {
            self.cursor_location = self.cursor_at(self.column);
        }
    }

    fn append_atom(
        &mut self,
        atom: &TextAtom,
        profile: UnicodeProfile,
    ) -> Result<bool, TextRunError> {
        let width = atom_width(atom, self.column, profile);
        if width > self.columns.saturating_sub(self.column) {
            self.skip_line = true;
            return Ok(true);
        }
        let text = atom_text(atom, width);
        let selected = self
            .options
            .selection
            .is_some_and(|selection| selection.intersects(atom.source_start, atom.source_end));
        let cursor = self.options.cursor.is_some_and(|requested| {
            requested.visible
                && requested.offset >= atom.source_start
                && requested.offset < atom.source_end
        });
        self.cell_count = self.cell_count.saturating_add(width);
        if self.cell_count > MAX_TEXT_CELLS {
            return Err(TextRunError::CellLimitExceeded {
                actual: self.cell_count,
                maximum: MAX_TEXT_CELLS,
            });
        }
        self.spans.push(CellSpan {
            row: self.current_line - self.top_line,
            column: self.column,
            width,
            text: Arc::from(text),
            source_start: atom.source_start,
            source_end: atom.source_end,
            source_utf16_start: atom.source_utf16_start,
            source_utf16_end: atom.source_utf16_end,
            source_tracked: atom.source_tracked,
            source_owner: atom.source_owner,
            glyph: atom.glyph,
            style: atom.style,
            selected,
            selectable: atom.selectable,
            cursor,
        });
        if self.cursor_location.is_none()
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|requested| {
                requested.offset > atom.source_start && requested.offset < atom.source_end
            })
        {
            self.cursor_location = self.cursor_at(self.column);
        }
        self.column = self.column.saturating_add(width);
        self.logical_column = self.logical_column.saturating_add(1);
        Ok(true)
    }

    fn cursor_at(&self, column: usize) -> Option<CursorLocation> {
        self.options.cursor.map(|cursor| CursorLocation {
            row: self.current_line - self.top_line,
            column,
            shape: cursor.shape,
            visible: cursor.visible,
        })
    }

    fn finish(mut self, source_length: usize) -> (Vec<CellSpan>, Option<CursorLocation>) {
        if self.current_line < self.visible_end
            && self.current_line >= self.top_line
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|cursor| cursor.offset >= source_length)
            && self.logical_column >= self.left_column
            && self.column < self.columns
        {
            self.cursor_location = self.cursor_location.or_else(|| self.cursor_at(self.column));
        }
        (self.spans, self.cursor_location)
    }
}

#[derive(Default)]
struct LayoutState {
    row: usize,
    column: usize,
    cell_count: usize,
    spans: Vec<CellSpan>,
    cursor_location: Option<CursorLocation>,
}

fn align_spans(
    spans: &mut [CellSpan],
    cursor: &mut Option<CursorLocation>,
    columns: usize,
    alignment: TextAlign,
) {
    if alignment == TextAlign::Start || spans.is_empty() {
        return;
    }
    let rows = spans.iter().map(|span| span.row).max().unwrap_or(0).saturating_add(1);
    let mut widths = vec![0_usize; rows];
    for span in spans.iter() {
        let end = span.column.saturating_add(span.width);
        widths[span.row] = widths[span.row].max(end);
    }
    for span in spans.iter_mut() {
        let free = columns.saturating_sub(widths[span.row]);
        let offset = match alignment {
            TextAlign::Center => free / 2,
            TextAlign::End => free,
            TextAlign::Start => 0,
        };
        span.column = span.column.saturating_add(offset);
    }
    if let Some(cursor) = cursor {
        let free = columns.saturating_sub(widths.get(cursor.row).copied().unwrap_or(0));
        let offset = match alignment {
            TextAlign::Center => free / 2,
            TextAlign::End => free,
            TextAlign::Start => 0,
        };
        cursor.column = cursor.column.saturating_add(offset);
    }
}

impl LayoutState {
    fn append(
        &mut self,
        atom: &TextAtom,
        columns: usize,
        profile: UnicodeProfile,
        options: TextLayoutOptions,
        row_limit: Option<usize>,
    ) -> Result<bool, TextRunError> {
        if let Some(max_rows) = row_limit {
            if self.row >= max_rows {
                return Ok(false);
            }
            if atom.kind == UnicodeClusterKind::HardBreak {
                if self.row.saturating_add(1) >= max_rows {
                    return Ok(false);
                }
            } else {
                let width = atom_width(atom, self.column, profile);
                if width <= columns
                    && self.column.saturating_add(width) > columns
                    && self.row.saturating_add(1) >= max_rows
                {
                    return Ok(false);
                }
            }
        }
        if self.cursor_location.is_none() {
            self.cursor_location = cursor_before_atom(options.cursor, atom, self.row, self.column);
        }
        if atom.kind == UnicodeClusterKind::HardBreak {
            if self.cursor_location.is_none() {
                if let Some(requested) = options.cursor {
                    if requested.offset < atom.source_end {
                        self.cursor_location = Some(CursorLocation {
                            row: self.row,
                            column: self.column,
                            shape: requested.shape,
                            visible: requested.visible,
                        });
                    }
                }
            }
            self.row = self.row.saturating_add(1);
            self.column = 0;
            return Ok(true);
        }
        let width = atom_width(atom, self.column, profile);
        let (text, width) = self.place_atom(atom, width, columns, profile);
        if self.cell_count.saturating_add(width) > MAX_TEXT_CELLS {
            return Err(TextRunError::CellLimitExceeded {
                actual: self.cell_count.saturating_add(width),
                maximum: MAX_TEXT_CELLS,
            });
        }
        let selected = options
            .selection
            .is_some_and(|selection| selection.intersects(atom.source_start, atom.source_end));
        let cursor = options.cursor.is_some_and(|requested| {
            requested.visible
                && requested.offset >= atom.source_start
                && requested.offset < atom.source_end
        });
        self.spans.push(CellSpan {
            row: self.row,
            column: self.column,
            width,
            text: Arc::from(text),
            source_start: atom.source_start,
            source_end: atom.source_end,
            source_utf16_start: atom.source_utf16_start,
            source_utf16_end: atom.source_utf16_end,
            source_tracked: atom.source_tracked,
            source_owner: atom.source_owner,
            glyph: atom.glyph,
            style: atom.style,
            selected,
            selectable: atom.selectable,
            cursor,
        });
        if self.cursor_location.is_none() {
            if let Some(requested) = options.cursor {
                if requested.offset > atom.source_start && requested.offset < atom.source_end {
                    self.cursor_location = Some(CursorLocation {
                        row: self.row,
                        column: self.column,
                        shape: requested.shape,
                        visible: requested.visible,
                    });
                }
            }
        }
        self.column = self.column.saturating_add(width);
        self.cell_count = self.cell_count.saturating_add(width);
        Ok(true)
    }

    fn place_atom(
        &mut self,
        atom: &TextAtom,
        width: usize,
        columns: usize,
        profile: UnicodeProfile,
    ) -> (String, usize) {
        if width > columns {
            return (String::from('\u{fffd}'), 1);
        }
        if self.column.saturating_add(width) > columns {
            self.row = self.row.saturating_add(1);
            self.column = 0;
            let width = atom_width(atom, self.column, profile);
            if width > columns {
                return (String::from('\u{fffd}'), 1);
            }
            return (atom_text(atom, width), width);
        }
        (atom_text(atom, width), width)
    }
}

fn validate_layout_options(
    columns: usize,
    options: TextLayoutOptions,
    source_length: usize,
) -> Result<(), TextRunError> {
    if columns == 0 || columns > crate::MAX_LINE_COLUMNS {
        return Err(TextRunError::InvalidColumns {
            actual: columns,
            maximum: crate::MAX_LINE_COLUMNS,
        });
    }
    if let Some(selection) = options.selection {
        if selection.end > source_length {
            return Err(TextRunError::InvalidSelection {
                start: selection.start,
                end: selection.end,
            });
        }
    }
    if let Some(cursor) = options.cursor {
        if cursor.offset > source_length {
            return Err(TextRunError::InvalidCursor {
                actual: cursor.offset,
                maximum: source_length,
            });
        }
    }
    Ok(())
}

/// Materialize runs directly for callers that do not need to retain a buffer.
///
/// # Errors
///
/// Returns an error when the profile, runs, viewport, or layout options exceed bounds.
pub fn materialize_text_runs(
    runs: &[TextRun],
    columns: usize,
    profile: UnicodeProfile,
    options: TextLayoutOptions,
) -> Result<TextFrame, TextRunError> {
    TextRunBuffer::new(runs, profile)?.layout(columns, options)
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct TextAtom {
    text: String,
    source_start: usize,
    source_end: usize,
    source_utf16_start: usize,
    source_utf16_end: usize,
    source_tracked: bool,
    source_owner: Option<u64>,
    width: usize,
    kind: UnicodeClusterKind,
    style: TextStyle,
    selectable: bool,
    glyph: GlyphId,
}

#[derive(Clone, Copy, Debug)]
struct TextStyleRange {
    start: usize,
    end: usize,
    style: TextStyle,
    run_index: usize,
    source_tracked: bool,
    selectable: bool,
}

#[derive(Clone, Copy, Debug)]
struct SourceUnit {
    normalized_end: usize,
    source_start: usize,
    source_end: usize,
    source_utf16_start: usize,
    source_utf16_end: usize,
    replacement: bool,
    source_owner: Option<u64>,
}

struct SourceUnitContext<'a> {
    decoded: &'a crate::unicode::DecodedText,
    display: &'a [u8],
    source: &'a [u8],
    source_text: &'a str,
    source_utf16_boundaries: &'a [usize],
    normalized_offset: usize,
    source_offset: usize,
    source_utf16_offset: usize,
    source_owner: Option<u64>,
}

fn source_units_for_run(
    run: &TextRun,
    decoded: &crate::unicode::DecodedText,
    normalized_offset: usize,
    source_offset: usize,
    source_utf16_offset: usize,
) -> Result<Vec<SourceUnit>, TextRunError> {
    let Some(ranges) = run.source_map() else {
        return source_units_for_decoded_run(
            decoded,
            normalized_offset,
            source_offset,
            source_utf16_offset,
            run.source_owner(),
        );
    };
    let source = run.source_bytes();
    let source_text = std::str::from_utf8(source).map_err(|_| TextRunError::InvalidSourceMap)?;
    let source_utf16_boundaries = source_utf16_boundaries(source_text);
    let display = decoded.text.as_bytes();
    let context = SourceUnitContext {
        decoded,
        display,
        source,
        source_text,
        source_utf16_boundaries: &source_utf16_boundaries,
        normalized_offset,
        source_offset,
        source_utf16_offset,
        source_owner: run.source_owner(),
    };
    source_units_for_mapped_run(&context, ranges)
}

fn source_units_for_decoded_run(
    decoded: &crate::unicode::DecodedText,
    normalized_offset: usize,
    source_offset: usize,
    source_utf16_offset: usize,
    source_owner: Option<u64>,
) -> Result<Vec<SourceUnit>, TextRunError> {
    let mut source_utf16_cursor = 0usize;
    let mut units = Vec::with_capacity(decoded.units.len());
    for unit in &decoded.units {
        let character = decoded
            .text
            .get(unit.normalized_start..unit.normalized_end)
            .ok_or(TextRunError::InvalidSourceMap)?;
        let character_utf16_length = character.encode_utf16().count();
        let source_utf16_start = source_utf16_cursor;
        source_utf16_cursor = source_utf16_cursor.checked_add(character_utf16_length).ok_or(
            TextRunError::InputTooLarge { actual: usize::MAX, maximum: MAX_TEXT_BUFFER_BYTES },
        )?;
        units.push(SourceUnit {
            normalized_end: normalized_offset.saturating_add(unit.normalized_end),
            source_start: source_offset.saturating_add(unit.source_start),
            source_end: source_offset.saturating_add(unit.source_end),
            source_utf16_start: source_utf16_offset.saturating_add(source_utf16_start),
            source_utf16_end: source_utf16_offset.saturating_add(source_utf16_cursor),
            replacement: unit.replacement,
            source_owner,
        });
    }
    Ok(units)
}

fn source_units_for_mapped_run(
    context: &SourceUnitContext<'_>,
    ranges: &[SourceMapRange],
) -> Result<Vec<SourceUnit>, TextRunError> {
    let mut units = Vec::with_capacity(context.decoded.units.len());
    let mut decoded_unit_cursor = 0_usize;
    let mut display_cursor = 0_usize;
    let mut source_cursor = 0_usize;
    for range in ranges {
        if range.display_start < display_cursor
            || range.display_end <= range.display_start
            || range.display_end > context.display.len()
            || range.source_start < source_cursor
            || range.source_end <= range.source_start
            || range.source_end > context.source.len()
            || !context.decoded.text.is_char_boundary(range.display_start)
            || !context.decoded.text.is_char_boundary(range.display_end)
            || !context.source_text.is_char_boundary(range.source_start)
            || !context.source_text.is_char_boundary(range.source_end)
        {
            return Err(TextRunError::InvalidSourceMap);
        }
        append_identity_units(
            &mut units,
            context,
            &mut decoded_unit_cursor,
            display_cursor,
            range.display_start,
            source_cursor,
            range.source_start,
        )?;
        let mapped_start = decoded_unit_cursor;
        let source_utf16_start = *context
            .source_utf16_boundaries
            .get(range.source_start)
            .ok_or(TextRunError::InvalidSourceMap)?;
        let source_utf16_end = *context
            .source_utf16_boundaries
            .get(range.source_end)
            .ok_or(TextRunError::InvalidSourceMap)?;
        while let Some(unit) = context.decoded.units.get(decoded_unit_cursor) {
            if unit.normalized_start < range.display_start {
                return Err(TextRunError::InvalidSourceMap);
            }
            if unit.normalized_start >= range.display_end {
                break;
            }
            if unit.normalized_end > range.display_end {
                return Err(TextRunError::InvalidSourceMap);
            }
            if unit.normalized_start != range.display_start && decoded_unit_cursor == mapped_start {
                return Err(TextRunError::InvalidSourceMap);
            }
            units.push(SourceUnit {
                normalized_end: context.normalized_offset.saturating_add(unit.normalized_end),
                source_start: context.source_offset.saturating_add(range.source_start),
                source_end: context.source_offset.saturating_add(range.source_end),
                source_utf16_start: context.source_utf16_offset.saturating_add(source_utf16_start),
                source_utf16_end: context.source_utf16_offset.saturating_add(source_utf16_end),
                replacement: unit.replacement,
                source_owner: context.source_owner,
            });
            decoded_unit_cursor += 1;
        }
        if decoded_unit_cursor == mapped_start {
            return Err(TextRunError::InvalidSourceMap);
        }
        display_cursor = range.display_end;
        source_cursor = range.source_end;
    }
    append_identity_units(
        &mut units,
        context,
        &mut decoded_unit_cursor,
        display_cursor,
        context.display.len(),
        source_cursor,
        context.source.len(),
    )?;
    if display_cursor > context.display.len() || source_cursor > context.source.len() {
        return Err(TextRunError::InvalidSourceMap);
    }
    if context.display.len().saturating_sub(display_cursor)
        != context.source.len().saturating_sub(source_cursor)
    {
        return Err(TextRunError::InvalidSourceMap);
    }
    Ok(units)
}

fn append_identity_units(
    units: &mut Vec<SourceUnit>,
    context: &SourceUnitContext<'_>,
    decoded_unit_cursor: &mut usize,
    display_start: usize,
    display_end: usize,
    source_start: usize,
    source_end: usize,
) -> Result<(), TextRunError> {
    if display_end < display_start
        || source_start > context.source.len()
        || source_end < source_start
        || source_end > context.source.len()
        || display_end.saturating_sub(display_start) != source_end.saturating_sub(source_start)
    {
        return Err(TextRunError::InvalidSourceMap);
    }
    let length = display_end.saturating_sub(display_start);
    if source_start.saturating_add(length) > context.source.len()
        || context.display.get(display_start..display_end)
            != context.source.get(source_start..source_end)
    {
        return Err(TextRunError::InvalidSourceMap);
    }
    while let Some(unit) = context.decoded.units.get(*decoded_unit_cursor) {
        if unit.normalized_start < display_start {
            return Err(TextRunError::InvalidSourceMap);
        }
        if unit.normalized_start >= display_end {
            break;
        }
        if unit.normalized_end > display_end {
            return Err(TextRunError::InvalidSourceMap);
        }
        let relative_start = unit.normalized_start - display_start;
        let relative_end = unit.normalized_end - display_start;
        let source_unit_start =
            source_start.checked_add(relative_start).ok_or(TextRunError::InvalidSourceMap)?;
        let source_unit_end =
            source_start.checked_add(relative_end).ok_or(TextRunError::InvalidSourceMap)?;
        let source_utf16_start = *context
            .source_utf16_boundaries
            .get(source_unit_start)
            .ok_or(TextRunError::InvalidSourceMap)?;
        let source_utf16_end = *context
            .source_utf16_boundaries
            .get(source_unit_end)
            .ok_or(TextRunError::InvalidSourceMap)?;
        units.push(SourceUnit {
            normalized_end: context.normalized_offset.saturating_add(unit.normalized_end),
            source_start: context.source_offset.saturating_add(source_unit_start),
            source_end: context.source_offset.saturating_add(source_unit_end),
            source_utf16_start: context.source_utf16_offset.saturating_add(source_utf16_start),
            source_utf16_end: context.source_utf16_offset.saturating_add(source_utf16_end),
            replacement: unit.replacement,
            source_owner: context.source_owner,
        });
        *decoded_unit_cursor += 1;
    }
    Ok(())
}

fn source_utf16_boundaries(source: &str) -> Vec<usize> {
    let mut boundaries = vec![0; source.len().saturating_add(1)];
    let mut utf16_offset = 0usize;
    for (start, character) in source.char_indices() {
        boundaries[start] = utf16_offset;
        utf16_offset = utf16_offset.saturating_add(character.len_utf16());
        boundaries[start.saturating_add(character.len_utf8())] = utf16_offset;
    }
    boundaries
}

fn materialize_atoms(
    segmented: &crate::UnicodeText,
    source_units: &[SourceUnit],
    style_ranges: &[TextStyleRange],
    profile: UnicodeProfile,
) -> Vec<TextAtom> {
    let mut atoms = Vec::with_capacity(segmented.clusters().len());
    let mut style_index = 0usize;
    let mut source_unit_index = 0usize;
    for cluster in segmented.clusters() {
        while source_units
            .get(source_unit_index)
            .is_some_and(|unit| unit.normalized_end <= cluster.source_start)
        {
            source_unit_index = source_unit_index.saturating_add(1);
        }
        let cluster_unit_start = source_unit_index;
        while source_units
            .get(source_unit_index)
            .is_some_and(|unit| unit.normalized_end <= cluster.source_end)
        {
            source_unit_index = source_unit_index.saturating_add(1);
        }
        let Some(first_unit) = source_units.get(cluster_unit_start) else {
            debug_assert!(false, "every segmented cluster must map to source units");
            continue;
        };
        let Some(last_unit) = source_units.get(source_unit_index.saturating_sub(1)) else {
            debug_assert!(false, "every segmented cluster must map to source units");
            continue;
        };
        let source_start = first_unit.source_start;
        let source_end = last_unit.source_end;
        let source_utf16_start = first_unit.source_utf16_start;
        let source_utf16_end = last_unit.source_utf16_end;
        let source_owner = source_units[cluster_unit_start..source_unit_index]
            .first()
            .map(|unit| unit.source_owner)
            .filter(|owner| {
                source_units[cluster_unit_start..source_unit_index]
                    .iter()
                    .all(|unit| unit.source_owner == *owner)
            })
            .flatten();
        let replacement =
            source_units[cluster_unit_start..source_unit_index].iter().any(|unit| unit.replacement);
        while style_ranges.get(style_index).is_some_and(|range| source_start >= range.end) {
            style_index = style_index.saturating_add(1);
        }
        let Some(style_range) = style_ranges.get(style_index) else {
            debug_assert!(false, "every segmented cluster must belong to a style run");
            continue;
        };
        if source_start < style_range.start || source_start >= style_range.end {
            debug_assert!(false, "segmented cluster must start inside a style run");
            continue;
        }
        atoms.push(TextAtom {
            text: if cluster.kind == UnicodeClusterKind::HardBreak {
                String::new()
            } else {
                cluster.text.clone()
            },
            source_start,
            source_end,
            source_utf16_start,
            source_utf16_end,
            source_tracked: style_range.source_tracked,
            source_owner,
            width: if cluster.kind == UnicodeClusterKind::HardBreak {
                0
            } else {
                cluster.width.max(1)
            },
            kind: if replacement { UnicodeClusterKind::Replacement } else { cluster.kind },
            style: style_range.style,
            selectable: style_range.selectable,
            glyph: GlyphId::new(
                profile,
                &GlyphIdentityInput {
                    style: style_range.style,
                    run_index: style_range.run_index,
                    source_range: (source_start, source_end),
                    source_utf16_range: (source_utf16_start, source_utf16_end),
                    source_tracked: style_range.source_tracked,
                    source_owner,
                    text: &cluster.text,
                },
            ),
        });
    }
    atoms
}

struct GlyphIdentityInput<'a> {
    style: TextStyle,
    run_index: usize,
    source_range: (usize, usize),
    source_utf16_range: (usize, usize),
    source_tracked: bool,
    source_owner: Option<u64>,
    text: &'a str,
}

impl GlyphId {
    fn new(profile: UnicodeProfile, input: &GlyphIdentityInput<'_>) -> Self {
        let mut hash = 0xcbf2_9ce4_8422_2325_u64;
        for byte in profile.id.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        for value in [
            input.style.id(),
            input.run_index as u64,
            input.source_range.0 as u64,
            input.source_range.1 as u64,
            input.source_utf16_range.0 as u64,
            input.source_utf16_range.1 as u64,
            u64::from(input.source_tracked),
        ] {
            for byte in value.to_le_bytes() {
                hash ^= u64::from(byte);
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
        }
        match input.source_owner {
            Some(owner) => {
                hash ^= 1;
                hash = hash.wrapping_mul(0x0100_0000_01b3);
                for byte in owner.to_le_bytes() {
                    hash ^= u64::from(byte);
                    hash = hash.wrapping_mul(0x0100_0000_01b3);
                }
            }
            None => {
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
        }
        for byte in input.text.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        Self(if hash == 0 { 1 } else { hash })
    }
}

fn atom_width(atom: &TextAtom, column: usize, profile: UnicodeProfile) -> usize {
    if atom.kind == UnicodeClusterKind::Tab {
        let size = profile.tab_size.max(1);
        size - column % size
    } else {
        atom.width.max(1)
    }
}

fn atom_text(atom: &TextAtom, width: usize) -> String {
    if atom.kind == UnicodeClusterKind::Tab { " ".repeat(width) } else { atom.text.clone() }
}

fn cursor_before_atom(
    cursor: Option<TextCursor>,
    atom: &TextAtom,
    row: usize,
    column: usize,
) -> Option<CursorLocation> {
    let requested = cursor?;
    (requested.offset <= atom.source_start).then_some(CursorLocation {
        row,
        column,
        shape: requested.shape,
        visible: requested.visible,
    })
}

fn cursor_after_atoms(
    cursor: Option<TextCursor>,
    atoms: &[TextAtom],
    row: usize,
    column: usize,
) -> Option<CursorLocation> {
    let requested = cursor?;
    if requested.offset == atoms.last().map_or(0, |atom| atom.source_end) {
        Some(CursorLocation { row, column, shape: requested.shape, visible: requested.visible })
    } else {
        None
    }
}

fn input_cursor_line(atoms: &[TextAtom], offset: usize) -> usize {
    let mut line = 0_usize;
    for atom in atoms {
        if atom.kind == UnicodeClusterKind::HardBreak {
            if offset < atom.source_end {
                return line;
            }
            line = line.saturating_add(1);
        }
    }
    line
}

fn validate_dimensions(columns: usize, rows: usize) -> Result<(), TextRunError> {
    if columns == 0 || columns > crate::MAX_LINE_COLUMNS || rows == 0 || rows > MAX_TEXT_ROWS {
        return Err(TextRunError::InvalidDimensions { columns, rows });
    }
    Ok(())
}

fn empty_cell() -> TextCell {
    TextCell {
        text: None,
        glyph: None,
        style: TextStyle::default(),
        role: CellRole::Empty,
        selected: false,
        selectable: false,
        cursor: false,
    }
}

/// Errors returned by bounded text-run and cell-span operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TextRunError {
    /// The supplied profile is not one of the canonical engine profiles.
    InvalidProfile,
    /// Aggregate source bytes exceeded the run-buffer bound.
    InputTooLarge { actual: usize, maximum: usize },
    /// Too many runs were supplied.
    RunLimitExceeded { actual: usize, maximum: usize },
    /// Too many output cells were requested.
    CellLimitExceeded { actual: usize, maximum: usize },
    /// Invalid viewport dimensions.
    InvalidColumns { actual: usize, maximum: usize },
    /// Invalid grid or frame dimensions.
    InvalidDimensions { columns: usize, rows: usize },
    /// An ordered selection range was invalid.
    InvalidSelection { start: usize, end: usize },
    /// A cursor exceeded the concatenated source length.
    InvalidCursor { actual: usize, maximum: usize },
    /// A display run did not provide an ordered source mapping.
    InvalidSourceMap,
    /// A span did not fit the destination grid.
    InvalidSpan { row: usize, column: usize, width: usize },
}

impl fmt::Display for TextRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidProfile => {
                formatter.write_str("text runs require a canonical Unicode profile")
            }
            Self::InputTooLarge { actual, maximum } => {
                write!(formatter, "text runs exceed {maximum} bytes (got {actual})")
            }
            Self::RunLimitExceeded { actual, maximum } => {
                write!(formatter, "text runs exceed {maximum} runs (got {actual})")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(formatter, "text runs exceed {maximum} cells (got {actual})")
            }
            Self::InvalidColumns { actual, maximum } => {
                write!(formatter, "text columns must be in 1..={maximum}, got {actual}")
            }
            Self::InvalidDimensions { columns, rows } => {
                write!(formatter, "invalid text grid dimensions {columns}x{rows}")
            }
            Self::InvalidSelection { start, end } => {
                write!(formatter, "invalid text selection {start}..{end}")
            }
            Self::InvalidCursor { actual, maximum } => {
                write!(formatter, "text cursor offset {actual} exceeds {maximum}")
            }
            Self::InvalidSourceMap => formatter.write_str("text run source mapping is invalid"),
            Self::InvalidSpan { row, column, width } => {
                write!(formatter, "text span at ({row},{column}) has invalid width {width}")
            }
        }
    }
}

impl std::error::Error for TextRunError {}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::{
        CellGrid, CellRole, CellSpan, CursorShape, TextCursor, TextLayoutOptions, TextRun,
        TextRunBuffer, TextSelection, TextStyle,
    };
    use crate::default_unicode_profile;

    fn run(value: &str, style: u64) -> TextRun {
        TextRun::new(value, TextStyle::new(style)).expect("bounded run")
    }

    #[test]
    fn style_boundaries_remain_distinct_materialized_spans() {
        let buffer = TextRunBuffer::new(&[run("a", 1), run("b", 2)], default_unicode_profile())
            .expect("buffer");
        let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");

        assert_eq!(frame.spans().len(), 2);
        assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
        assert_eq!(frame.spans()[1].style(), TextStyle::new(2));
        assert_ne!(frame.spans()[0].glyph_id(), frame.spans()[1].glyph_id());
        assert_eq!(frame.cells()[0].style(), TextStyle::new(1));
        assert_eq!(frame.cells()[1].style(), TextStyle::new(2));
    }

    #[test]
    fn graphemes_crossing_style_boundaries_stay_atomic() {
        let buffer = TextRunBuffer::new(&[run("👩‍", 1), run("🔬", 2)], default_unicode_profile())
            .expect("buffer");
        let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");

        assert_eq!(frame.spans().len(), 1);
        assert_eq!(frame.spans()[0].text(), "👩‍🔬");
        assert_eq!(frame.spans()[0].source_range(), (0, 11));
        assert_eq!(frame.spans()[0].source_utf16_range(), (0, 5));
        assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
        assert_eq!(buffer.runs()[1].style(), TextStyle::new(2));
    }

    #[test]
    fn combining_and_crlf_crossing_style_boundaries_keep_source_offsets() {
        let buffer = TextRunBuffer::new(
            &[run("e", 1), run("\u{301}", 2), run("\r", 3), run("\n", 4), run("b", 5)],
            default_unicode_profile(),
        )
        .expect("buffer");
        let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");

        assert_eq!(frame.rows(), 2);
        assert_eq!(frame.spans().len(), 2);
        assert_eq!(frame.spans()[0].text(), "e\u{301}");
        assert_eq!(frame.spans()[0].source_range(), (0, 3));
        assert_eq!(frame.spans()[0].source_utf16_range(), (0, 2));
        assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
        assert_eq!(frame.spans()[1].text(), "b");
        assert_eq!(frame.spans()[1].source_range(), (5, 6));
        assert_eq!(frame.spans()[1].source_utf16_range(), (4, 5));
        assert_eq!(frame.spans()[1].style(), TextStyle::new(5));
    }

    #[test]
    fn row_limited_layout_stops_before_an_unpaintable_row() {
        let buffer =
            TextRunBuffer::new(&[run("a\nb\nc", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer
            .layout_with_row_limit(4, TextLayoutOptions::default(), 2)
            .expect("bounded layout");

        assert_eq!(frame.rows(), 2);
        assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["a", "b"]);
    }

    #[test]
    fn wrapped_input_viewport_slices_visual_rows_with_native_cursor_mapping() {
        let buffer =
            TextRunBuffer::new(&[run("abcdef\nxy", 1)], default_unicode_profile()).expect("buffer");
        let options = TextLayoutOptions {
            selection: Some(TextSelection::new(3, 8).expect("selection")),
            cursor: Some(TextCursor::new(7, CursorShape::Bar, true)),
        };
        let frame = buffer
            .layout_with_input_viewport(3, 2, 1, 0, true, options)
            .expect("wrapped input layout");

        assert_eq!(frame.rows(), 2);
        assert_eq!(
            frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(),
            ["d", "e", "f", "x", "y"]
        );
        assert!(frame.spans().iter().any(CellSpan::selected));
        let cursor = frame.cursor().expect("visible cursor");
        assert_eq!(cursor.row(), 1);
        assert_eq!(cursor.column(), 0);

        let boundary = buffer
            .layout_with_input_viewport(
                3,
                2,
                0,
                0,
                true,
                TextLayoutOptions {
                    cursor: Some(TextCursor::new(3, CursorShape::Bar, true)),
                    ..TextLayoutOptions::default()
                },
            )
            .expect("wrapped boundary layout")
            .cursor()
            .expect("boundary cursor");
        assert_eq!(boundary.row(), 0);
        assert_eq!(boundary.column(), 3);
    }

    #[test]
    fn wrapped_input_viewport_matches_controller_tab_and_overflow_rows() {
        for (value, expected_rows) in [
            ("ab cd", ["ab c", "d"]),
            ("a\tb", ["a   ", "b"]),
            ("ab\tc", ["ab  ", "c"]),
            ("abc\td", ["abc ", "d"]),
        ] {
            let buffer =
                TextRunBuffer::new(&[run(value, 1)], default_unicode_profile()).expect("buffer");
            let frame = buffer
                .layout_with_input_viewport(4, 2, 0, 0, true, TextLayoutOptions::default())
                .expect("wrapped input layout");
            let rows = (0..2)
                .map(|row| {
                    frame
                        .spans()
                        .iter()
                        .filter(|span| span.row() == row)
                        .map(CellSpan::text)
                        .collect::<String>()
                })
                .collect::<Vec<_>>();
            assert_eq!(rows, expected_rows);
        }
    }

    #[test]
    fn input_viewport_continues_with_later_rows_after_over_width_line() {
        let buffer =
            TextRunBuffer::new(&[run("界a\nb", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer
            .layout_with_input_viewport(1, 2, 0, 0, false, TextLayoutOptions::default())
            .expect("input layout");

        assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["b"]);
        assert_eq!(frame.spans()[0].row(), 1);
    }

    #[test]
    fn input_viewport_scrolls_to_requested_logical_line() {
        let buffer =
            TextRunBuffer::new(&[run("a\nb\nc", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer
            .layout_with_input_viewport(1, 1, 1, 0, false, TextLayoutOptions::default())
            .expect("input layout");

        assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["b"]);
        assert_eq!(frame.spans()[0].row(), 0);
        assert_eq!(frame.spans()[0].source_range(), (2, 3));
    }

    #[test]
    fn input_viewport_clips_left_graphemes_without_changing_source_offsets() {
        let buffer =
            TextRunBuffer::new(&[run("abc", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer
            .layout_with_input_viewport(2, 1, 0, 1, false, TextLayoutOptions::default())
            .expect("input layout");

        assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["b", "c"]);
        assert_eq!(frame.spans()[0].column(), 0);
        assert_eq!(frame.spans()[0].source_range(), (1, 2));
        assert_eq!(frame.spans()[1].column(), 1);
        assert_eq!(frame.spans()[1].source_range(), (2, 3));
    }

    #[test]
    fn input_viewport_resolves_cursor_at_the_visible_source_boundary() {
        let buffer =
            TextRunBuffer::new(&[run("abc", 1)], default_unicode_profile()).expect("buffer");
        let options = TextLayoutOptions {
            cursor: Some(TextCursor::new(2, CursorShape::Underline, true)),
            ..TextLayoutOptions::default()
        };
        let frame =
            buffer.layout_with_input_viewport(2, 1, 0, 1, false, options).expect("input layout");

        let cursor = frame.cursor().expect("visible cursor");
        assert_eq!(cursor.row(), 0);
        assert_eq!(cursor.column(), 1);
        assert_eq!(cursor.shape(), CursorShape::Underline);
    }

    #[test]
    fn wide_spans_produce_shared_glyph_continuation_cells() {
        let buffer =
            TextRunBuffer::new(&[run("界", 3)], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");
        let span = &frame.spans()[0];

        assert_eq!(span.width(), 2);
        assert_eq!(frame.cells()[0].role(), CellRole::Head);
        assert_eq!(frame.cells()[1].role(), CellRole::Continuation { head_column: 0 });
        assert_eq!(frame.cells()[0].glyph_id(), frame.cells()[1].glyph_id());
    }

    #[test]
    fn wide_head_overwrite_clears_previous_continuation() {
        let buffer =
            TextRunBuffer::new(&[run("界", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");
        let mut grid = CellGrid::new(4, 1).expect("grid");
        grid.write_span(&frame.spans()[0]).expect("wide write");
        let overwrite = super::CellSpan {
            row: 0,
            column: 0,
            width: 1,
            text: Arc::from("x"),
            source_start: 0,
            source_end: 1,
            source_utf16_start: 0,
            source_utf16_end: 1,
            source_tracked: true,
            source_owner: None,
            glyph: frame.spans()[0].glyph_id(),
            style: TextStyle::new(2),
            selected: false,
            selectable: true,
            cursor: false,
        };
        grid.write_span(&overwrite).expect("narrow overwrite");

        assert_eq!(grid.cell(0, 0).expect("cell").role(), CellRole::Head);
        assert_eq!(grid.cell(0, 1).expect("cell").role(), CellRole::Empty);
    }

    #[test]
    fn wide_continuation_overwrite_clears_previous_head() {
        let buffer =
            TextRunBuffer::new(&[run("界", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");
        let mut grid = CellGrid::new(4, 1).expect("grid");
        grid.write_span(&frame.spans()[0]).expect("wide write");
        let overwrite = super::CellSpan {
            row: 0,
            column: 1,
            width: 1,
            text: Arc::from("x"),
            source_start: 1,
            source_end: 2,
            source_utf16_start: 1,
            source_utf16_end: 2,
            source_tracked: true,
            source_owner: None,
            glyph: frame.spans()[0].glyph_id(),
            style: TextStyle::new(2),
            selected: false,
            selectable: true,
            cursor: false,
        };
        grid.write_span(&overwrite).expect("narrow overwrite");

        assert_eq!(grid.cell(0, 0).expect("cell").role(), CellRole::Empty);
        assert_eq!(grid.cell(0, 1).expect("cell").role(), CellRole::Head);
    }

    #[test]
    fn selection_and_cursor_resolve_to_grapheme_cells() {
        let buffer =
            TextRunBuffer::new(&[run("a界b", 7)], default_unicode_profile()).expect("buffer");
        let options = TextLayoutOptions {
            selection: Some(TextSelection::new(1, 4).expect("selection")),
            cursor: Some(TextCursor::new(1, CursorShape::Bar, true)),
        };
        let frame = buffer.layout(8, options).expect("layout");

        assert_eq!(frame.spans()[1].source_range(), (1, 4));
        assert_eq!(frame.spans()[1].source_utf16_range(), (1, 2));
        assert!(frame.spans()[1].selected());
        assert!(frame.spans()[1].cursor());
        assert_eq!(frame.cursor().expect("cursor").column(), 1);
        assert_eq!(frame.cursor().expect("cursor").shape(), CursorShape::Bar);
    }

    #[test]
    fn wrapping_reuses_materialized_atoms_and_tabs_follow_layout_columns() {
        let buffer =
            TextRunBuffer::new(&[run("a\tb", 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");

        assert_eq!(
            frame.spans().iter().map(super::CellSpan::text).collect::<Vec<_>>(),
            ["a", "   ", "b"]
        );
        assert_eq!(frame.spans()[1].width(), 3);
        assert_eq!(frame.spans()[2].row(), 1);
    }

    #[test]
    fn mapped_display_ranges_retain_utf16_source_offsets() {
        let mapped = TextRun::new_with_source_map(
            "x",
            "界",
            vec![super::SourceMapRange {
                display_start: 0,
                display_end: 1,
                source_start: 0,
                source_end: 3,
            }],
            TextStyle::new(9),
        )
        .expect("mapped run");
        let buffer = TextRunBuffer::new(&[mapped], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");

        assert_eq!(frame.spans()[0].source_range(), (0, 3));
        assert_eq!(frame.spans()[0].source_utf16_range(), (0, 1));
    }

    #[test]
    fn alternating_mapped_ranges_preserve_offsets_at_scale() {
        const PAIRS: usize = 8_192;
        let mut display = Vec::with_capacity(PAIRS * 2);
        let mut source = Vec::with_capacity(PAIRS * 5);
        let mut ranges = Vec::with_capacity(PAIRS);
        for pair in 0..PAIRS {
            display.push(b'a');
            source.push(b'a');
            let display_start = pair * 4 + 1;
            let source_start = pair * 5 + 1;
            display.push(0xff);
            source.extend_from_slice("😀".as_bytes());
            ranges.push(super::SourceMapRange {
                display_start,
                display_end: display_start + 3,
                source_start,
                source_end: source_start + 4,
            });
        }
        let mapped = TextRun::new_with_source_map(display, source, ranges, TextStyle::new(10))
            .expect("mapped run");
        let buffer = TextRunBuffer::new(&[mapped], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(PAIRS * 4, TextLayoutOptions::default()).expect("layout");

        assert_eq!(frame.spans().len(), PAIRS * 2);
        for pair in 0..PAIRS {
            let source_start = pair * 5;
            let source_utf16_start = pair * 3;
            let identity = &frame.spans()[pair * 2];
            assert_eq!(identity.text(), "a");
            assert_eq!(identity.source_range(), (source_start, source_start + 1));
            assert_eq!(identity.source_utf16_range(), (source_utf16_start, source_utf16_start + 1));

            let replacement = &frame.spans()[pair * 2 + 1];
            assert_eq!(replacement.text(), "�");
            assert_eq!(replacement.source_range(), (source_start + 1, source_start + 5));
            assert_eq!(
                replacement.source_utf16_range(),
                (source_utf16_start + 1, source_utf16_start + 3)
            );
        }
    }

    #[test]
    fn concatenated_runs_accumulate_utf16_offsets_independently_of_utf8_width() {
        let buffer = TextRunBuffer::new(&[run("a", 1), run("👩", 2)], default_unicode_profile())
            .expect("buffer");
        let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");

        assert_eq!(frame.spans()[0].source_range(), (0, 1));
        assert_eq!(frame.spans()[0].source_utf16_range(), (0, 1));
        assert_eq!(frame.spans()[1].source_range(), (1, 5));
        assert_eq!(frame.spans()[1].source_utf16_range(), (1, 3));
    }

    #[test]
    fn glyph_identity_includes_source_metadata() {
        let tracked = TextRunBuffer::new(&[run("x", 1)], default_unicode_profile())
            .expect("tracked buffer")
            .layout(4, TextLayoutOptions::default())
            .expect("tracked layout");
        let untracked = TextRunBuffer::new(
            &[TextRun::new_untracked("x", TextStyle::new(1)).expect("untracked run")],
            default_unicode_profile(),
        )
        .expect("untracked buffer")
        .layout(4, TextLayoutOptions::default())
        .expect("untracked layout");

        assert_ne!(tracked.spans()[0].glyph_id(), untracked.spans()[0].glyph_id());
    }
}
