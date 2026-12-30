//! Retained screen: cells hold glyph ids and styles, glyph text is stored once.

use std::{
    collections::{HashMap, HashSet},
    fmt,
    ops::{Deref, DerefMut},
    sync::Arc,
};

use crate::{CellRole, CellSpan, GlyphId, TextFrame, TextStyle};

mod cell;
mod sent;
mod visual;
mod words;
pub use cell::*;
pub(crate) use sent::SentCells;
pub use words::WordCells;

/// Maximum number of terminal cells in one screen.
pub const MAX_SCREEN_CELLS: usize = crate::MAX_TEXT_CELLS;
/// Maximum columns accepted by one screen.
pub const MAX_SCREEN_COLUMNS: usize = crate::MAX_LINE_COLUMNS;
/// Maximum rows accepted by one screen.
pub const MAX_SCREEN_ROWS: usize = crate::MAX_TEXT_ROWS;
/// Maximum distinct glyphs retained by one screen.
pub const MAX_SCREEN_GLYPHS: usize = MAX_SCREEN_CELLS;
/// Maximum UTF-8 bytes retained by one screen's glyph table.
pub const MAX_SCREEN_GLYPH_BYTES: usize = crate::MAX_TEXT_BUFFER_BYTES;
/// A conservative resident-memory bound for one screen allocation.
pub const MAX_SCREEN_MEMORY_BYTES: usize =
    MAX_SCREEN_CELLS.saturating_mul(size_of::<ScreenCell>()).saturating_add(MAX_SCREEN_GLYPH_BYTES);

/// A point in the composed terminal screen, expressed in cell coordinates.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct ScreenPoint {
    row: usize,
    column: usize,
}

impl ScreenPoint {
    /// Construct a screen point from a row and column.
    #[must_use]
    pub const fn new(row: usize, column: usize) -> Self {
        Self { row, column }
    }

    /// Return the row coordinate.
    #[must_use]
    pub const fn row(self) -> usize {
        self.row
    }

    /// Return the column coordinate.
    #[must_use]
    pub const fn column(self) -> usize {
        self.column
    }
}

/// One inclusive grapheme-safe selection in composed screen coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScreenSelection {
    anchor: ScreenPoint,
    extent: ScreenPoint,
    columns: (usize, usize),
}

impl ScreenSelection {
    /// Construct a selection from its stable anchor and moving extent.
    #[must_use]
    pub const fn new(anchor: ScreenPoint, extent: ScreenPoint) -> Self {
        Self { anchor, extent, columns: (0, usize::MAX) }
    }

    /// Take only columns `left` to `right` of each row, for a selection inside one box.
    #[must_use]
    pub const fn with_columns(mut self, left: usize, right: usize) -> Self {
        self.columns = (left, right);
        self
    }

    /// Return the inclusive ordered start point.
    #[must_use]
    pub const fn start(self) -> ScreenPoint {
        if self.anchor.row < self.extent.row
            || (self.anchor.row == self.extent.row && self.anchor.column <= self.extent.column)
        {
            self.anchor
        } else {
            self.extent
        }
    }

    /// Return the inclusive ordered end point.
    #[must_use]
    pub const fn end(self) -> ScreenPoint {
        if self.anchor.row < self.extent.row
            || (self.anchor.row == self.extent.row && self.anchor.column <= self.extent.column)
        {
            self.extent
        } else {
            self.anchor
        }
    }

    /// Return whether a cell coordinate lies in this selection.
    #[must_use]
    pub const fn contains(self, row: usize, column: usize) -> bool {
        let start = self.start();
        let end = self.end();
        column >= self.columns.0
            && column <= self.columns.1
            && (row > start.row || (row == start.row && column >= start.column))
            && (row < end.row || (row == end.row && column <= end.column))
    }
}

/// A reusable, bounds-safe terminal screen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScreenBuffer {
    columns: usize,
    rows: usize,
    storage: Shared<ScreenStorage>,
    glyph_bytes: usize,
}

impl ScreenBuffer {
    /// Allocate an empty screen with bounded dimensions.
    ///
    /// # Errors
    ///
    /// Returns an error when the dimensions are zero or exceed screen bounds.
    pub fn new(columns: usize, rows: usize) -> Result<Self, ScreenBufferError> {
        let cell_count = checked_dimensions(columns, rows)?;
        let storage = ScreenStorage {
            cells: vec![ScreenCell::empty(); cell_count],
            glyphs: Vec::new(),
            glyph_indexes: HashMap::new(),
            free_glyph_indexes: Vec::new(),
        };
        Ok(Self { columns, rows, storage: Shared::new(storage), glyph_bytes: 0 })
    }

    /// Construct an empty screen sized to a materialized text frame.
    ///
    /// # Errors
    ///
    /// Returns an error when the frame dimensions or spans are invalid.
    pub fn from_frame(frame: &TextFrame) -> Result<Self, ScreenBufferError> {
        let mut screen = Self::new(frame.columns(), frame.rows())?;
        screen.write_frame(frame)?;
        Ok(screen)
    }

    /// Return the screen width in cells.
    #[must_use]
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the screen height in cells.
    #[must_use]
    pub const fn rows(&self) -> usize {
        self.rows
    }

    pub(crate) fn shares_storage_with(&self, other: &Self) -> bool {
        self.columns == other.columns
            && self.rows == other.rows
            && self.glyph_bytes == other.glyph_bytes
            && self.storage.shares(&other.storage)
    }

    /// The screen a terminal shows after moving the rows of `shift`: the rows left behind are
    /// blank. Only for comparing with the next frame; glyph reference counts stay as they were.
    #[must_use]
    pub(crate) fn scrolled(&self, shift: crate::scroll::ScrollShift) -> Self {
        let mut shown = self.clone();
        let columns = self.columns;
        for row in shift.top..shift.bottom {
            let source = row
                .checked_add_signed(shift.lines)
                .filter(|source| (shift.top..shift.bottom).contains(source));
            let block = |row: usize| row * columns + shift.left..row * columns + shift.right;
            let target = &mut shown.storage.cells[block(row)];
            match source {
                Some(source) => target.copy_from_slice(&self.storage.cells[block(source)]),
                None => target.fill(ScreenCell::empty()),
            }
        }
        shown
    }

    /// Return the number of cells in the screen.
    #[must_use]
    pub fn cell_count(&self) -> usize {
        self.storage.cells.len()
    }

    /// Return all cells in row-major order.
    #[must_use]
    pub fn cells(&self) -> &[ScreenCell] {
        &self.storage.cells
    }

    /// Return one cell by row and column.
    #[must_use]
    pub fn cell(&self, row: usize, column: usize) -> Option<ScreenCell> {
        self.index(row, column).and_then(|index| self.storage.cells.get(index).copied())
    }

    /// The row holding the text drawn over a cell. Tall text has cells only in its first row, so
    /// the blank cells below belong to it; any other cell belongs to its own row.
    #[must_use]
    pub fn text_row(&self, row: usize, column: usize) -> usize {
        (0..=row)
            .rev()
            .take(usize::from(u8::MAX))
            .find_map(|above| {
                let cell = self.cell(above, column)?;
                (cell.role != CellRole::Empty).then_some((above, usize::from(cell.rows)))
            })
            .filter(|(above, rows)| above + rows > row)
            .map_or(row, |(above, _)| above)
    }

    /// Resolve a retained glyph identity.
    pub fn glyph(&self, id: GlyphId) -> Option<&ScreenGlyph> {
        let index = self.storage.glyph_indexes.get(&id).copied()?;
        self.storage.glyphs.get(index).and_then(Option::as_ref)
    }

    /// Resolve the display text for a cell's glyph.
    #[must_use]
    pub fn cell_text(&self, cell: ScreenCell) -> Option<&str> {
        cell.glyph.and_then(|id| self.glyph(id).map(ScreenGlyph::text))
    }

    /// Resolve the glyph occupying one screen coordinate.
    #[must_use]
    pub fn glyph_at(&self, row: usize, column: usize) -> Option<&ScreenGlyph> {
        let cell = self.cell(row, column)?;
        cell.glyph.and_then(|id| self.glyph(id))
    }

    /// Return display text for one screen coordinate.
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.glyph_at(row, column).map(ScreenGlyph::text)
    }

    /// Apply one renderer-wide selection without reparsing retained text.
    ///
    /// A hit on any cell of a wide grapheme selects all of it. Source selections
    /// (an input's own selection) stay selected.
    pub fn apply_selection(&mut self, selection: Option<ScreenSelection>) {
        for cell in &mut self.storage.cells {
            cell.selected = cell.source_selected;
            cell.renderer_selected = false;
        }
        let Some(selection) = selection else { return };
        // Glyph ids are shared by equal graphemes, so select by screen position.
        let mut selected_heads = HashSet::new();
        for row in 0..self.rows {
            for column in 0..self.columns {
                if !selection.contains(row, column) {
                    continue;
                }
                let Some(cell) = self.cell(row, column) else { continue };
                if !cell.selectable {
                    continue;
                }
                if cell.glyph.is_some() {
                    let head_column = match cell.role {
                        CellRole::Head => column,
                        CellRole::Continuation { head_column } => head_column,
                        CellRole::Empty => continue,
                    };
                    selected_heads.insert((row, head_column));
                }
            }
        }
        for (row, head_column) in selected_heads {
            let mut column = head_column;
            while column < self.columns {
                let Some(index) = self.index(row, column) else { break };
                let cell = self.storage.cells[index];
                let belongs_to_head = match cell.role {
                    CellRole::Head => column == head_column,
                    CellRole::Continuation { head_column: owner } => owner == head_column,
                    CellRole::Empty => false,
                };
                if !belongs_to_head {
                    break;
                }
                if cell.selectable {
                    self.storage.cells[index].renderer_selected = true;
                    self.storage.cells[index].selected = true;
                }
                column = column.saturating_add(1);
            }
        }
    }

    /// Return the selected text, one line per row, trimmed on the right only.
    #[must_use]
    pub fn copy_selection(&self, selection: ScreenSelection) -> String {
        let start = selection.start();
        let end = selection.end();
        let start_row = start.row.min(self.rows.saturating_sub(1));
        let end_row = end.row.min(self.rows.saturating_sub(1));
        let mut output = String::new();
        for row in start_row..=end_row {
            let left =
                if row == start.row { start.column.min(self.columns.saturating_sub(1)) } else { 0 };
            let right = if row == end.row {
                end.column.min(self.columns.saturating_sub(1))
            } else {
                self.columns.saturating_sub(1)
            };
            let mut line = String::new();
            let mut cursor = left;
            for column in 0..self.columns {
                let Some(cell) = self.cell(row, column) else { continue };
                if !cell.renderer_selected || !cell.selectable || cell.role != CellRole::Head {
                    continue;
                }
                let Some(glyph) = cell.glyph.and_then(|id| self.glyph(id)) else { continue };
                if column.saturating_add(glyph.width()) <= left || column > right {
                    continue;
                }
                if column > cursor {
                    line.push_str(&" ".repeat(column - cursor));
                }
                line.push_str(glyph.text());
                cursor = cursor.max(column.saturating_add(glyph.width()));
            }
            let trimmed = line.trim_end_matches(' ');
            if row > start_row {
                output.push('\n');
            }
            output.push_str(trimmed);
        }
        output
    }

    /// Return the number of live distinct glyphs.
    #[must_use]
    pub fn glyph_count(&self) -> usize {
        self.storage.glyph_indexes.len()
    }

    /// Return an estimate of resident storage, including vector capacities.
    #[must_use]
    pub fn memory_bytes(&self) -> usize {
        self.storage
            .cells
            .capacity()
            .saturating_mul(size_of::<ScreenCell>())
            .saturating_add(
                self.storage.glyphs.capacity().saturating_mul(size_of::<Option<ScreenGlyph>>()),
            )
            .saturating_add(
                self.storage.glyph_indexes.capacity().saturating_mul(size_of::<(GlyphId, usize)>()),
            )
            .saturating_add(
                self.storage.free_glyph_indexes.capacity().saturating_mul(size_of::<usize>()),
            )
            .saturating_add(self.glyph_bytes)
    }

    /// Resize the screen and discard all previous cells and glyphs.
    ///
    /// # Errors
    ///
    /// Returns an error when the dimensions are zero or exceed screen bounds.
    pub fn resize(&mut self, columns: usize, rows: usize) -> Result<(), ScreenBufferError> {
        let cell_count = checked_dimensions(columns, rows)?;
        self.columns = columns;
        self.rows = rows;
        self.storage.cells.clear();
        self.storage.cells.resize(cell_count, ScreenCell::empty());
        self.clear_glyphs();
        Ok(())
    }

    /// Clear all cells while retaining allocations for reuse.
    pub fn clear(&mut self) {
        for cell in &mut self.storage.cells {
            *cell = ScreenCell::empty();
        }
        self.clear_glyphs();
    }

    /// Clear the complete grapheme occupying one cell. Its cells keep their background.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested cell is outside the screen.
    pub fn clear_cell(&mut self, row: usize, column: usize) -> Result<(), ScreenBufferError> {
        let index = self.checked_index(row, column)?;
        self.clear_index(index);
        Ok(())
    }

    /// Write one materialized text span into the screen.
    ///
    /// # Errors
    ///
    /// Returns an error when the span is outside the screen or has conflicting glyph data.
    pub fn write_span(&mut self, span: &CellSpan) -> Result<(), ScreenBufferError> {
        self.write_span_at(span, span.row(), span.column())
    }

    /// Write one span at a translated destination without cloning its text.
    ///
    pub(crate) fn write_span_at(
        &mut self,
        span: &CellSpan,
        row: usize,
        column: usize,
    ) -> Result<(), ScreenBufferError> {
        self.write_span_at_with_style(span, row, column, span.style())
    }

    pub(crate) fn composite_span_at(
        &mut self,
        span: &CellSpan,
        row: usize,
        column: usize,
        (inverse_hidden, concealed, fill_hidden): (bool, bool, bool),
        fade: Option<crate::compositor::Fade>,
        veils: &[crate::compositor::Veil],
    ) -> Result<(), ScreenBufferError> {
        let underlay = self.cell(row, column).map_or_else(TextStyle::default, ScreenCell::style);
        let own = if inverse_hidden {
            crate::render::without_inverse(span.style())
        } else {
            span.style()
        };
        let own = fade.map_or(own, |fade| {
            crate::render::fade_compact_style(
                own,
                fade.backdrop,
                fade.alpha,
                fade.depth,
                fade.foreground,
                fade.background,
            )
        });
        let own = if concealed { crate::render::concealed(own) } else { own };
        let own = if fill_hidden { crate::render::without_background(own) } else { own };
        let own = veils.iter().filter(|veil| veil.covers(row, column)).fold(own, |own, veil| {
            let foreground = veil.defaults.foreground;
            if veil.background {
                crate::render::fade_compact_style(
                    own, veil.color, veil.alpha, veil.depth, foreground, true,
                )
            } else {
                crate::render::veil_compact_style(
                    own, veil.color, veil.alpha, veil.depth, foreground,
                )
            }
        });
        let style = crate::render::inherit_compact_background(own, underlay);
        // A concealed glyph is written as blanks, so each of its cells can keep the color under
        // it: a wide one that starts in a box's corner cell must not carry that cell's color on.
        let under: Vec<TextStyle> = if concealed {
            (column.saturating_add(1)..column.saturating_add(span.width()))
                .map(|next| self.cell(row, next).map_or_else(TextStyle::default, ScreenCell::style))
                .collect()
        } else {
            Vec::new()
        };
        self.write_span_at_with_style(span, row, column, style)?;
        for (next, underlay) in (column.saturating_add(1)..).zip(under) {
            if let Some(index) = self.index(row, next) {
                self.storage.cells[index].style =
                    crate::render::inherit_compact_background(own, underlay);
            }
        }
        Ok(())
    }

    fn write_span_at_with_style(
        &mut self,
        span: &CellSpan,
        row: usize,
        column: usize,
        style: TextStyle,
    ) -> Result<(), ScreenBufferError> {
        self.validate_span(row, column, span.width())?;
        let glyph_input = ScreenGlyphInput::from_span_with_style(span, style);
        self.validate_glyph(&glyph_input)?;
        self.clear_span(row, column, span.width());
        let glyph_index = self.ensure_glyph(&glyph_input);
        for offset in 0..span.width() {
            let index = self
                .index(row, column.saturating_add(offset))
                .ok_or(ScreenBufferError::InvalidSpan { row, column, width: span.width() })?;
            let role = if offset == 0 {
                CellRole::Head
            } else {
                CellRole::Continuation { head_column: column }
            };
            self.storage.cells[index] = ScreenCell {
                glyph: Some(glyph_input.id),
                style,
                role,
                selected: span.selected(),
                source_selected: span.selected(),
                renderer_selected: false,
                selectable: glyph_input.selectable,
                cursor: span.cursor(),
                rows: span.rows(),
            };
            if let Some(glyph) = self.storage.glyphs.get_mut(glyph_index).and_then(Option::as_mut) {
                glyph.references = glyph.references.saturating_add(1);
            }
        }
        Ok(())
    }

    /// Give a cell without a background `background`, keeping its glyph.
    pub(crate) fn fill_missing_background_at(
        &mut self,
        row: usize,
        column: usize,
        background: TextStyle,
    ) -> Result<(), ScreenBufferError> {
        let index = self.checked_index(row, column)?;
        let style = self.storage.cells[index].style;
        self.set_style_at(row, column, crate::render::inherit_compact_background(style, background))
    }

    /// Restyle a cell, keeping its glyph.
    pub(crate) fn set_style_at(
        &mut self,
        row: usize,
        column: usize,
        style: TextStyle,
    ) -> Result<(), ScreenBufferError> {
        let index = self.checked_index(row, column)?;
        let cell = &mut self.storage.cells[index];
        if style == cell.style {
            return Ok(());
        }
        cell.style = style;
        if let Some(id) = cell.glyph
            && let Some(slot) = self.storage.glyph_indexes.get(&id).copied()
            && let Some(glyph) = self.storage.glyphs.get_mut(slot).and_then(Option::as_mut)
        {
            glyph.style = style;
        }
        Ok(())
    }

    pub(crate) fn write_empty_style_at(
        &mut self,
        row: usize,
        column: usize,
        style: TextStyle,
    ) -> Result<(), ScreenBufferError> {
        let index = self.checked_index(row, column)?;
        self.clear_index(index);
        self.storage.cells[index] = ScreenCell { style, ..ScreenCell::empty() };
        Ok(())
    }

    /// Write every span in a frame after checking all frame bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when frame dimensions, spans, or glyph metadata are invalid.
    pub fn write_frame(&mut self, frame: &TextFrame) -> Result<(), ScreenBufferError> {
        if self.columns != frame.columns() || self.rows != frame.rows() {
            return Err(ScreenBufferError::FrameDimensions {
                columns: frame.columns(),
                rows: frame.rows(),
            });
        }
        let mut incoming: HashMap<GlyphId, usize> =
            HashMap::with_capacity(frame.spans().len().min(MAX_SCREEN_GLYPHS));
        let mut new_glyphs = 0usize;
        let mut new_glyph_bytes = 0usize;
        for (span_index, span) in frame.spans().iter().enumerate() {
            self.validate_span(span.row(), span.column(), span.width())?;
            let glyph_input = ScreenGlyphInput::from_span(span);
            if let Some(previous) = incoming.get(&glyph_input.id).copied() {
                let previous = &frame.spans()[previous];
                if previous.text() != span.text()
                    || previous.width() != span.width()
                    || previous.style() != span.style()
                    || previous.source_range() != span.source_range()
                    || previous.source_utf16_range() != span.source_utf16_range()
                    || previous.source_tracked() != span.source_tracked()
                    || previous.source_owner() != span.source_owner()
                    || previous.selectable() != span.selectable()
                {
                    return Err(ScreenBufferError::GlyphConflict { id: span.glyph_id() });
                }
            } else {
                incoming.insert(glyph_input.id, span_index);
                if self.storage.glyph_indexes.contains_key(&glyph_input.id) {
                    self.validate_glyph(&glyph_input)?;
                } else {
                    new_glyphs = new_glyphs.saturating_add(1);
                    new_glyph_bytes = new_glyph_bytes.saturating_add(span.text().len());
                    if self.storage.glyph_indexes.len().saturating_add(new_glyphs)
                        > MAX_SCREEN_GLYPHS
                    {
                        return Err(ScreenBufferError::GlyphLimitExceeded {
                            actual: self.storage.glyph_indexes.len().saturating_add(new_glyphs),
                            maximum: MAX_SCREEN_GLYPHS,
                        });
                    }
                    if self.glyph_bytes.saturating_add(new_glyph_bytes) > MAX_SCREEN_GLYPH_BYTES {
                        return Err(ScreenBufferError::GlyphBytesExceeded {
                            actual: self.glyph_bytes.saturating_add(new_glyph_bytes),
                            maximum: MAX_SCREEN_GLYPH_BYTES,
                        });
                    }
                }
            }
        }
        for span in frame.spans() {
            self.write_span(span)?;
        }
        Ok(())
    }

    fn validate_span(
        &self,
        row: usize,
        column: usize,
        width: usize,
    ) -> Result<(), ScreenBufferError> {
        if width == 0 || row >= self.rows || column >= self.columns || width > self.columns - column
        {
            return Err(ScreenBufferError::InvalidSpan { row, column, width });
        }
        Ok(())
    }

    fn validate_glyph(&self, input: &ScreenGlyphInput<'_>) -> Result<(), ScreenBufferError> {
        if let Some(index) = self.storage.glyph_indexes.get(&input.id).copied() {
            let Some(glyph) = self.storage.glyphs.get(index).and_then(Option::as_ref) else {
                return Err(ScreenBufferError::MissingGlyph { id: input.id });
            };
            let text_conflicts =
                !Arc::ptr_eq(&glyph.text, input.storage) && glyph.text() != input.text;
            if text_conflicts
                || glyph.width() != input.width
                || glyph.style() != input.style
                || glyph.source_range() != input.source_range
                || glyph.source_utf16_range() != input.source_utf16_range
                || glyph.source_tracked() != input.source_tracked
                || glyph.source_owner() != input.source_owner
                || glyph.selectable() != input.selectable
            {
                return Err(ScreenBufferError::GlyphConflict { id: input.id });
            }
            return Ok(());
        }
        let actual = self.glyph_bytes.saturating_add(input.text.len());
        if actual > MAX_SCREEN_GLYPH_BYTES {
            return Err(ScreenBufferError::GlyphBytesExceeded {
                actual,
                maximum: MAX_SCREEN_GLYPH_BYTES,
            });
        }
        let actual_glyphs = self.storage.glyph_indexes.len().saturating_add(1);
        if actual_glyphs > MAX_SCREEN_GLYPHS {
            return Err(ScreenBufferError::GlyphLimitExceeded {
                actual: actual_glyphs,
                maximum: MAX_SCREEN_GLYPHS,
            });
        }
        Ok(())
    }

    fn ensure_glyph(&mut self, input: &ScreenGlyphInput<'_>) -> usize {
        if let Some(index) = self.storage.glyph_indexes.get(&input.id).copied() {
            return index;
        }
        let glyph = ScreenGlyph {
            id: input.id,
            text: Arc::clone(input.storage),
            width: input.width,
            style: input.style,
            source_start: input.source_range.0,
            source_end: input.source_range.1,
            source_utf16_start: input.source_utf16_range.0,
            source_utf16_end: input.source_utf16_range.1,
            source_tracked: input.source_tracked,
            source_owner: input.source_owner,
            selectable: input.selectable,
            references: 0,
        };
        let index = if let Some(index) = self.storage.free_glyph_indexes.pop() {
            self.storage.glyphs[index] = Some(glyph);
            index
        } else {
            let index = self.storage.glyphs.len();
            self.storage.glyphs.push(Some(glyph));
            index
        };
        self.storage.glyph_indexes.insert(input.id, index);
        self.glyph_bytes = self.glyph_bytes.saturating_add(input.text.len());
        index
    }

    fn clear_span(&mut self, row: usize, column: usize, width: usize) {
        for offset in 0..width {
            if let Some(index) = self.index(row, column.saturating_add(offset)) {
                self.clear_index(index);
            }
        }
    }

    fn clear_index(&mut self, index: usize) {
        let old = self.storage.cells[index];
        let Some(id) = old.glyph else {
            return;
        };
        let Some(glyph_index) = self.storage.glyph_indexes.get(&id).copied() else {
            self.storage.cells[index] = ScreenCell::empty();
            return;
        };
        let row = index / self.columns;
        let column = index % self.columns;
        let head_column = match old.role {
            CellRole::Head | CellRole::Empty => column,
            CellRole::Continuation { head_column } => head_column,
        };
        let mut removed = 0usize;
        let mut cursor = head_column;
        while cursor < self.columns {
            let candidate_index = row * self.columns + cursor;
            let candidate = self.storage.cells[candidate_index];
            let belongs_to_span = candidate.glyph == Some(id)
                && (cursor == head_column && matches!(candidate.role, CellRole::Head)
                    || matches!(candidate.role, CellRole::Continuation { head_column: owner } if owner == head_column));
            if !belongs_to_span {
                break;
            }
            self.storage.cells[candidate_index] = candidate.without_glyph();
            removed = removed.saturating_add(1);
            cursor = cursor.saturating_add(1);
        }
        if removed == 0 {
            self.storage.cells[index] = old.without_glyph();
            removed = 1;
        }
        let mut release = false;
        if let Some(glyph) = self.storage.glyphs.get_mut(glyph_index).and_then(Option::as_mut) {
            glyph.references = glyph.references.saturating_sub(removed);
            release = glyph.references == 0;
        }
        if release {
            if let Some(glyph) = self.storage.glyphs[glyph_index].take() {
                self.glyph_bytes = self.glyph_bytes.saturating_sub(glyph.text.len());
            }
            self.storage.glyph_indexes.remove(&id);
            self.storage.free_glyph_indexes.push(glyph_index);
        }
    }

    fn clear_glyphs(&mut self) {
        self.storage.glyphs.clear();
        self.storage.glyph_indexes.clear();
        self.storage.free_glyph_indexes.clear();
        self.glyph_bytes = 0;
    }

    fn index(&self, row: usize, column: usize) -> Option<usize> {
        (row < self.rows && column < self.columns).then_some(row * self.columns + column)
    }

    fn checked_index(&self, row: usize, column: usize) -> Result<usize, ScreenBufferError> {
        self.index(row, column).ok_or(ScreenBufferError::InvalidSpan { row, column, width: 1 })
    }
}

fn checked_dimensions(columns: usize, rows: usize) -> Result<usize, ScreenBufferError> {
    if columns == 0 || rows == 0 || columns > MAX_SCREEN_COLUMNS || rows > MAX_SCREEN_ROWS {
        return Err(ScreenBufferError::InvalidDimensions { columns, rows });
    }
    let count = columns.checked_mul(rows).ok_or(ScreenBufferError::CellLimitExceeded {
        actual: usize::MAX,
        maximum: MAX_SCREEN_CELLS,
    })?;
    if count > MAX_SCREEN_CELLS {
        return Err(ScreenBufferError::CellLimitExceeded {
            actual: count,
            maximum: MAX_SCREEN_CELLS,
        });
    }
    Ok(count)
}
