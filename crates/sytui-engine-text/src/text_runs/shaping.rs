//! Run buffers and the layout that shapes text runs into cells.

mod input;

use std::sync::Arc;

use super::TextAlign;
use crate::{UnicodeClusterKind, UnicodeProfile};

use super::{
    MAX_TEXT_BUFFER_BYTES, MAX_TEXT_CELLS, MAX_TEXT_ROWS, MAX_TEXT_RUNS,
    measurement::{atom_text, atom_width},
    model::{
        CellGrid, CellSpan, CursorLocation, TextCursor, TextFrame, TextLayoutOptions, TextRun,
    },
    segmentation::{TextAtom, TextStyleRange, materialize_atoms, source_units_for_run},
    validation::{TextRunError, validate_dimensions, validate_layout_options},
};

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

    /// Return the original immutable runs.
    #[must_use]
    pub fn runs(&self) -> &[TextRun] {
        &self.runs
    }

    /// Return concatenated source length in bytes.
    #[must_use]
    pub const fn source_length(&self) -> usize {
        self.source_length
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
        self.layout_inner(columns, options, None, TextAlign::Start, false)
    }

    /// Materialize runs with bounded inline text alignment.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when the viewport, cursor, or materialized spans exceed bounds.
    pub fn layout_with_alignment(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        alignment: TextAlign,
    ) -> Result<TextFrame, TextRunError> {
        self.layout_inner(columns, options, None, alignment, false)
    }

    /// Materialize an input's explicit logical line and grapheme viewport.
    ///
    /// The host supplies the first visual line and grapheme column. Wrapped
    /// input rows are sliced from the ordinary cell layout, so selection and
    /// cursor source mapping remain grapheme-safe. [`InputWrap::Word`] moves a
    /// word that would straddle the row end to the next row; a word wider than
    /// a row still breaks by cell.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when the viewport or options exceed their bounds.
    pub fn layout_with_input_viewport(
        &self,
        (columns, rows): (usize, usize),
        top_line: usize,
        left_column: usize,
        wrap: InputWrap,
        options: TextLayoutOptions,
        alignment: TextAlign,
    ) -> Result<TextFrame, TextRunError> {
        validate_layout_options(columns, options, self.source_length)?;
        validate_dimensions(columns, rows)?;
        if wrap != InputWrap::Off {
            let row_limit = top_line.saturating_add(rows).min(MAX_TEXT_ROWS);
            let laid_out = self.layout_inner(
                columns,
                options,
                Some(row_limit.max(rows)),
                alignment,
                wrap == InputWrap::Word,
            )?;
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
            options.cursor.map(|cursor| input::input_cursor_line(&self.atoms, cursor.offset));
        let mut state = input::InputLayoutState::new(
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
        let (mut spans, mut cursor_location) = state.finish(self.source_length);
        align_spans(&mut spans, &mut cursor_location, columns, alignment);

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
    /// The compositor clips positioned surfaces after materialization; limiting rows here
    /// keeps an overflowing source from allocating its whole wrapped height.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when the viewport, options or `max_rows` exceed their bounds.
    pub fn layout_with_row_limit(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        max_rows: usize,
    ) -> Result<TextFrame, TextRunError> {
        if max_rows == 0 || max_rows > MAX_TEXT_ROWS {
            return Err(TextRunError::InvalidDimensions { columns, rows: max_rows });
        }
        self.layout_inner(columns, options, Some(max_rows), TextAlign::Start, false)
    }

    /// Materialize aligned runs while retaining only a bounded row prefix.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when the viewport, options or `max_rows` exceed their bounds.
    pub fn layout_with_row_limit_and_alignment(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        max_rows: usize,
        alignment: TextAlign,
    ) -> Result<TextFrame, TextRunError> {
        if max_rows == 0 || max_rows > MAX_TEXT_ROWS {
            return Err(TextRunError::InvalidDimensions { columns, rows: max_rows });
        }
        self.layout_inner(columns, options, Some(max_rows), alignment, false)
    }

    fn layout_inner(
        &self,
        columns: usize,
        options: TextLayoutOptions,
        row_limit: Option<usize>,
        alignment: TextAlign,
        word_wrap: bool,
    ) -> Result<TextFrame, TextRunError> {
        // A line wider than a grid can be is cut at the widest one.
        let columns = columns.min(crate::MAX_LINE_COLUMNS);
        validate_layout_options(columns, options, self.source_length)?;
        // Rows past the cell budget are cut off: oversized text must not fail the frame.
        let most = (MAX_TEXT_CELLS / columns.max(1)).clamp(1, MAX_TEXT_ROWS);
        let row_limit = Some(row_limit.map_or(most, |limit| limit.min(most)));
        let mut state = LayoutState::default();
        for (index, atom) in self.atoms.iter().enumerate() {
            if word_wrap {
                if !state.wrap_before_word(&self.atoms, index, (columns, row_limit), options.cursor)
                {
                    break;
                }
                if state.hangs(atom, columns, self.profile) {
                    state.hang(atom, options.cursor);
                    continue;
                }
            }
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

#[derive(Default)]
struct LayoutState {
    row: usize,
    column: usize,
    cell_count: usize,
    spans: Vec<CellSpan>,
    cursor_location: Option<CursorLocation>,
    /// Blanks hang past the end of the row, so nothing more goes on it.
    hanging: bool,
}

fn align_spans(
    spans: &mut [CellSpan],
    cursor: &mut Option<CursorLocation>,
    columns: usize,
    alignment: TextAlign,
) {
    if alignment == TextAlign::Start {
        return;
    }
    let rows = spans.iter().map(|span| span.row).max().unwrap_or(0).saturating_add(1);
    let mut widths = vec![0_usize; rows];
    for span in spans.iter() {
        let end = span.column.saturating_add(span.width);
        widths[span.row] = widths[span.row].max(end);
    }
    for span in spans.iter_mut() {
        let offset = alignment.offset(columns, widths[span.row]);
        span.column = span.column.saturating_add(offset);
    }
    if let Some(cursor) = cursor {
        let used = widths.get(cursor.row).copied().unwrap_or(0);
        cursor.column = cursor.column.saturating_add(alignment.offset(columns, used));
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
                // An atom wider than the box is drawn as a one-cell stand-in.
                let width = atom_width(atom, self.column, profile);
                let width = if width > columns { 1 } else { width };
                if self.column.saturating_add(width) > columns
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
            if self.cursor_location.is_none()
                && let Some(requested) = options.cursor
                && requested.offset < atom.source_end
            {
                self.cursor_location = Some(requested.located(self.row, self.column));
            }
            self.start_row();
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
            rows: 1,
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
            && let Some(requested) = options.cursor
            && (requested.offset > atom.source_start
                || (requested.starts_row && requested.offset == atom.source_start))
            && requested.offset < atom.source_end
        {
            self.cursor_location = Some(requested.located(self.row, self.column));
        }
        self.column = self.column.saturating_add(width);
        self.cell_count = self.cell_count.saturating_add(width);
        Ok(true)
    }

    /// Starts a new row ahead of a word that would straddle the row end but fits a
    /// whole row, and ahead of any word after blanks that hang. A caret at the start of the word
    /// stays at the end of the row before, unless it starts its row. False once the row limit is
    /// reached.
    fn wrap_before_word(
        &mut self,
        atoms: &[TextAtom],
        index: usize,
        (columns, row_limit): (usize, Option<usize>),
        cursor: Option<TextCursor>,
    ) -> bool {
        if self.column == 0
            || !is_word_atom(&atoms[index])
            || (index > 0 && is_word_atom(&atoms[index - 1]))
        {
            return true;
        }
        if !self.hanging && self.has_room_for_word(&atoms[index..], columns) {
            return true;
        }
        if self.cursor_location.is_none() {
            self.cursor_location = cursor_before_atom(cursor, &atoms[index], self.row, self.column);
        }
        if row_limit.is_some_and(|max_rows| self.row.saturating_add(1) >= max_rows) {
            return false;
        }
        self.start_row();
        true
    }

    /// Whether the word at the start of `atoms` stays on this row: it fits, or it is wider than a
    /// row and breaks by cell.
    fn has_room_for_word(&self, atoms: &[TextAtom], columns: usize) -> bool {
        let mut width = 0_usize;
        for atom in atoms.iter().take_while(|atom| is_word_atom(atom)) {
            let cells = atom.width.max(1);
            width = width.saturating_add(if cells > columns { 1 } else { cells });
        }
        self.column.saturating_add(width) <= columns || width > columns
    }

    fn start_row(&mut self) {
        self.row = self.row.saturating_add(1);
        self.column = 0;
        self.hanging = false;
    }

    /// Whether `atom` is a blank past the end of the row. As in a browser it stays on that row,
    /// where it has no cell, and the next word starts the row below.
    fn hangs(&self, atom: &TextAtom, columns: usize, profile: UnicodeProfile) -> bool {
        if atom.kind == UnicodeClusterKind::HardBreak || is_word_atom(atom) {
            return false;
        }
        let width = atom_width(atom, self.column, profile);
        let width = if width > columns { 1 } else { width };
        self.hanging || self.column.saturating_add(width) > columns
    }

    fn hang(&mut self, atom: &TextAtom, cursor: Option<TextCursor>) {
        self.hanging = true;
        if self.cursor_location.is_none() {
            self.cursor_location = cursor
                .filter(|cursor| cursor.offset < atom.source_end)
                .map(|cursor| cursor.located(self.row, self.column));
        }
    }

    fn place_atom(
        &mut self,
        atom: &TextAtom,
        width: usize,
        columns: usize,
        profile: UnicodeProfile,
    ) -> (String, usize) {
        if width > columns {
            // The stand-in is one cell wide and wraps like any other cell.
            if self.column >= columns {
                self.row = self.row.saturating_add(1);
                self.column = 0;
            }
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

/// How an input's text soft-wraps at the row end.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputWrap {
    /// Logical lines scroll horizontally.
    Off,
    /// Lines wrap at the cell where they overflow.
    Char,
    /// Lines wrap before a word that would straddle the row end.
    Word,
}

/// Whether an atom belongs to a word: visible text, not a space, tab or break.
fn is_word_atom(atom: &TextAtom) -> bool {
    atom.kind == UnicodeClusterKind::Text && !atom.text.chars().all(char::is_whitespace)
}

fn cursor_before_atom(
    cursor: Option<TextCursor>,
    atom: &TextAtom,
    row: usize,
    column: usize,
) -> Option<CursorLocation> {
    let requested = cursor?;
    // A cursor that starts its row waits until its atom is placed, which may wrap it.
    let waits = requested.starts_row
        && requested.offset == atom.source_start
        && atom.kind != UnicodeClusterKind::HardBreak;
    (requested.offset <= atom.source_start && !waits).then(|| requested.located(row, column))
}

fn cursor_after_atoms(
    cursor: Option<TextCursor>,
    atoms: &[TextAtom],
    row: usize,
    column: usize,
) -> Option<CursorLocation> {
    let requested = cursor?;
    (requested.offset == atoms.last().map_or(0, |atom| atom.source_end))
        .then(|| requested.located(row, column))
}
