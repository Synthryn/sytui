//! Terminal cells, spans, grids and frames that text runs materialize into.

use std::sync::Arc;

use super::{CursorShape, GlyphId, TextStyle};
use crate::text_runs::{
    MAX_TEXT_CELLS,
    validation::{TextRunError, validate_dimensions},
};

/// The role occupied by one terminal cell.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CellRole {
    /// No grapheme occupies this cell.
    Empty,
    /// The first cell of a grapheme span.
    Head,
    /// A continuation cell belonging to a wide grapheme.
    Continuation {
        /// Column of the head cell this cell continues.
        head_column: usize,
    },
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
    #[must_use]
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }

    /// Return the grapheme identity, shared by head and continuation cells.
    #[must_use]
    pub const fn glyph_id(&self) -> Option<GlyphId> {
        self.glyph
    }

    /// Return the style retained by this cell.
    #[must_use]
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return the cell role.
    #[must_use]
    pub const fn role(&self) -> CellRole {
        self.role
    }

    /// Return whether this cell intersects the active selection.
    #[must_use]
    pub const fn selected(&self) -> bool {
        self.selected
    }

    /// Return whether this cell participates in renderer text selection.
    #[must_use]
    pub const fn selectable(&self) -> bool {
        self.selectable
    }

    /// Return whether this cell carries the logical cursor marker.
    #[must_use]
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
    pub(in crate::text_runs) row: usize,
    pub(in crate::text_runs) column: usize,
    pub(in crate::text_runs) width: usize,
    pub(in crate::text_runs) rows: u8,
    pub(in crate::text_runs) text: Arc<str>,
    pub(in crate::text_runs) source_start: usize,
    pub(in crate::text_runs) source_end: usize,
    pub(in crate::text_runs) source_utf16_start: usize,
    pub(in crate::text_runs) source_utf16_end: usize,
    pub(in crate::text_runs) source_tracked: bool,
    pub(in crate::text_runs) source_owner: Option<u64>,
    pub(in crate::text_runs) glyph: GlyphId,
    pub(in crate::text_runs) style: TextStyle,
    pub(in crate::text_runs) selected: bool,
    pub(in crate::text_runs) selectable: bool,
    pub(in crate::text_runs) cursor: bool,
}

impl CellSpan {
    /// Return the row containing this span's head cell.
    #[must_use]
    pub const fn row(&self) -> usize {
        self.row
    }

    /// Return the head-cell column.
    #[must_use]
    pub const fn column(&self) -> usize {
        self.column
    }

    /// Return the number of terminal cells occupied by this grapheme.
    #[must_use]
    pub const fn width(&self) -> usize {
        self.width
    }

    /// Return the number of rows the drawn grapheme covers, from the row that holds it down.
    #[must_use]
    pub const fn rows(&self) -> u8 {
        self.rows
    }

    /// Return display-ready grapheme text.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Return the shared storage backing the grapheme text.
    #[must_use]
    pub const fn text_storage(&self) -> &Arc<str> {
        &self.text
    }

    /// Return the concatenated source-byte range represented by this span.
    #[must_use]
    pub const fn source_range(&self) -> (usize, usize) {
        (self.source_start, self.source_end)
    }

    /// Return the concatenated UTF-16 source range represented by this span.
    #[must_use]
    pub const fn source_utf16_range(&self) -> (usize, usize) {
        (self.source_utf16_start, self.source_utf16_end)
    }

    /// Return whether this span has an authored source range.
    #[must_use]
    pub const fn source_tracked(&self) -> bool {
        self.source_tracked
    }

    /// Return the retained node identity that painted this span, if known.
    #[must_use]
    pub const fn source_owner(&self) -> Option<u64> {
        self.source_owner
    }

    /// Return the stable grapheme identity.
    #[must_use]
    pub const fn glyph_id(&self) -> GlyphId {
        self.glyph
    }

    /// Return the retained style.
    #[must_use]
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return whether this span intersects the active selection.
    #[must_use]
    pub const fn selected(&self) -> bool {
        self.selected
    }

    /// Return whether this grapheme participates in renderer text selection.
    #[must_use]
    pub const fn selectable(&self) -> bool {
        self.selectable
    }

    /// Return whether this span carries the logical cursor marker.
    #[must_use]
    pub const fn cursor(&self) -> bool {
        self.cursor
    }

    /// Return one cell projection without reparsing the grapheme.
    #[must_use]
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
        Ok(Self { columns, rows, cells: vec![empty_cell(); count] })
    }

    /// Return the grid width.
    #[must_use]
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the grid height.
    #[must_use]
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return one cell by row and column.
    #[must_use]
    pub fn cell(&self, row: usize, column: usize) -> Option<&TextCell> {
        if row >= self.rows || column >= self.columns {
            return None;
        }
        self.cells.get(row * self.columns + column)
    }

    /// Return all cells in row-major order.
    #[must_use]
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
    pub(in crate::text_runs) columns: usize,
    pub(in crate::text_runs) rows: usize,
    pub(in crate::text_runs) spans: Arc<Vec<CellSpan>>,
    pub(in crate::text_runs) grid: Arc<CellGrid>,
    pub(in crate::text_runs) cursor: Option<CursorLocation>,
}

impl TextFrame {
    /// Return the frame width.
    #[must_use]
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the frame height.
    #[must_use]
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return spans in deterministic source/layout order.
    #[must_use]
    pub fn spans(&self) -> &[CellSpan] {
        self.spans.as_slice()
    }

    /// Return row-major cells. Strings are only stored on head cells.
    #[must_use]
    pub fn cells(&self) -> &[TextCell] {
        self.grid.cells()
    }

    /// Return the materialized cursor location, if requested.
    #[must_use]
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
    pub(in crate::text_runs) row: usize,
    pub(in crate::text_runs) column: usize,
    pub(in crate::text_runs) offset: usize,
    pub(in crate::text_runs) shape: CursorShape,
    pub(in crate::text_runs) visible: bool,
    pub(in crate::text_runs) color: Option<[u8; 3]>,
}

impl CursorLocation {
    /// Return the cursor row.
    #[must_use]
    pub const fn row(self) -> usize {
        self.row
    }

    /// Return the cursor column.
    #[must_use]
    pub const fn column(self) -> usize {
        self.column
    }

    /// Return the source byte the cursor stands before.
    #[must_use]
    pub const fn offset(self) -> usize {
        self.offset
    }

    /// Return the cursor shape.
    #[must_use]
    pub const fn shape(self) -> CursorShape {
        self.shape
    }

    /// Return whether the cursor should be painted.
    #[must_use]
    pub const fn visible(self) -> bool {
        self.visible
    }

    /// Return the caret colour (`caret-color`) as RGB, if one was requested.
    #[must_use]
    pub const fn color(self) -> Option<[u8; 3]> {
        self.color
    }

    /// Return the cursor moved to a new row and column.
    #[must_use]
    pub const fn translated(self, row: usize, column: usize) -> Self {
        Self { row, column, ..self }
    }

    /// Return the cursor where it is, not painted.
    #[must_use]
    pub const fn hidden(self) -> Self {
        Self { visible: false, ..self }
    }

    /// Return the cursor with `color` where it has no colour of its own.
    #[must_use]
    pub const fn or_color(self, color: Option<[u8; 3]>) -> Self {
        Self { color: if self.color.is_some() { self.color } else { color }, ..self }
    }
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
