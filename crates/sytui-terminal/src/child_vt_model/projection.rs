use std::sync::Arc;

use crate::{ChildVtMode, ChildVtStyle};

use super::{
    ChildVtCell, ChildVtCellFrame, ChildVtCellRole, ChildVtCursorState, ChildVtModel,
    ChildVtModelError, ChildVtModelLimits, ChildVtScreen, ChildVtScreenKind, ChildVtStyleId,
    state::normalize_row,
};

impl ChildVtScreen {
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

    /// Return the number of resident cells in this visible screen.
    #[must_use]
    pub fn cell_count(&self) -> usize {
        self.cells.len()
    }

    /// Return cells in row-major order.
    #[must_use]
    pub fn cells(&self) -> &[ChildVtCell] {
        self.cells.as_slice()
    }

    /// Return one cell by zero-based row and column.
    #[must_use]
    pub fn cell(&self, row: usize, column: usize) -> Option<&ChildVtCell> {
        self.index(row, column).and_then(|index| self.cells.get(index))
    }

    /// Return display text at one screen coordinate.
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.cell(row, column).and_then(ChildVtCell::text)
    }

    /// Return one row of cells by zero-based row.
    #[must_use]
    pub fn row(&self, row: usize) -> Option<&[ChildVtCell]> {
        if row >= self.rows {
            return None;
        }
        let start = row * self.columns;
        self.cells.get(start..start + self.columns)
    }

    /// Return occupied display text for one row.
    pub fn line_text(&self, row: usize) -> Option<String> {
        Some(self.row(row)?.iter().filter_map(ChildVtCell::text).collect())
    }

    /// Return all occupied display rows joined with newline characters.
    #[must_use]
    pub fn text(&self) -> String {
        (0..self.rows)
            .map(|row| self.line_text(row).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Return the screen's scrolled-off rows from oldest to newest.
    #[must_use]
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        self.scrollback.as_slice()
    }

    /// Return the number of retained scrolled-off rows.
    #[must_use]
    pub fn scrollback_len(&self) -> usize {
        self.scrollback.len()
    }

    /// Return this screen's cursor location without visibility.
    #[must_use]
    pub const fn cursor_position(&self) -> (usize, usize) {
        (self.cursor_row, self.cursor_column)
    }

    /// Return this screen's interned current style.
    #[must_use]
    pub const fn current_style_id(&self) -> ChildVtStyleId {
        self.style
    }
}

impl ChildVtCellFrame {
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

    /// Return row-major frame cells.
    #[must_use]
    pub fn cells(&self) -> &[ChildVtCell] {
        self.cells.as_slice()
    }

    /// Return one frame cell.
    #[must_use]
    pub fn cell(&self, row: usize, column: usize) -> Option<&ChildVtCell> {
        (row < self.rows && column < self.columns)
            .then_some(row * self.columns + column)
            .and_then(|index| self.cells.get(index))
    }

    /// Return display text at one frame coordinate.
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.cell(row, column).and_then(ChildVtCell::text)
    }

    /// Return display text for one frame row.
    pub fn line_text(&self, row: usize) -> Option<String> {
        if row >= self.rows {
            return None;
        }
        let start = row * self.columns;
        Some(self.cells[start..start + self.columns].iter().filter_map(ChildVtCell::text).collect())
    }

    /// Return all display rows joined with newline characters.
    #[must_use]
    pub fn text(&self) -> String {
        (0..self.rows)
            .map(|row| self.line_text(row).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Return the active cursor.
    #[must_use]
    pub const fn cursor(&self) -> ChildVtCursorState {
        self.cursor
    }

    /// Return whether this frame is from the alternate screen.
    #[must_use]
    pub const fn screen(&self) -> ChildVtScreenKind {
        self.screen
    }

    /// Return detached scrollback rows.
    #[must_use]
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        self.scrollback.as_slice()
    }

    /// Resolve an interned style identity.
    #[must_use]
    pub fn style(&self, id: ChildVtStyleId) -> Option<&ChildVtStyle> {
        self.styles.get(id.0)
    }

    /// Resolve the style at one frame coordinate.
    #[must_use]
    pub fn style_at(&self, row: usize, column: usize) -> Option<&ChildVtStyle> {
        let id = self.cell(row, column)?.style();
        self.style(id)
    }

    /// Return all styles in stable insertion order.
    #[must_use]
    pub fn styles(&self) -> &[ChildVtStyle] {
        self.styles.as_slice()
    }

    /// Copy one visible region without splitting a grapheme span.
    ///
    /// A head or continuation that would be clipped by the region is replaced
    /// with a blank cell. The returned frame owns an immutable snapshot and
    /// never exposes the child terminal's control bytes or mutable state.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidDimensions`] when the region is
    /// empty or outside this frame.
    pub fn copy_region(
        &self,
        column: usize,
        row: usize,
        width: usize,
        height: usize,
    ) -> Result<Self, ChildVtModelError> {
        let Some(right) = column.checked_add(width) else {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        };
        let Some(bottom) = row.checked_add(height) else {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        };
        if width == 0 || height == 0 || column >= self.columns || row >= self.rows {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        }
        if right > self.columns || bottom > self.rows {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        }

        let mut cells = Vec::with_capacity(width.saturating_mul(height));
        for source_row in row..bottom {
            for source_column in column..right {
                let source = &self.cells[source_row * self.columns + source_column];
                let copied = match source.role {
                    ChildVtCellRole::Empty => source.clone(),
                    ChildVtCellRole::Head { width: span_width }
                        if source_column
                            .checked_add(span_width)
                            .is_some_and(|span_end| span_end <= right) =>
                    {
                        source.clone()
                    }
                    ChildVtCellRole::Continuation { head_column }
                        if head_column >= column
                            && head_column < right
                            && matches!(
                                self.cells[source_row * self.columns + head_column].role,
                                ChildVtCellRole::Head { width: span_width }
                                    if head_column
                                        .checked_add(span_width)
                                        .is_some_and(|span_end| span_end <= right)
                            ) =>
                    {
                        let mut copied = source.clone();
                        copied.role =
                            ChildVtCellRole::Continuation { head_column: head_column - column };
                        copied
                    }
                    ChildVtCellRole::Head { .. } | ChildVtCellRole::Continuation { .. } => {
                        ChildVtCell::blank(source.style)
                    }
                };
                cells.push(copied);
            }
            let row_start = cells.len() - width;
            normalize_row(&mut cells[row_start..]);
        }

        let cursor = if self.cursor.row >= row
            && self.cursor.row < bottom
            && self.cursor.column >= column
            && self.cursor.column < right
        {
            ChildVtCursorState {
                row: self.cursor.row - row,
                column: self.cursor.column - column,
                visible: self.cursor.visible,
            }
        } else {
            ChildVtCursorState { row: 0, column: 0, visible: false }
        };
        Ok(Self {
            columns: width,
            rows: height,
            cells: Arc::new(cells),
            cursor,
            scrollback: Arc::new(Vec::new()),
            screen: self.screen,
            styles: Arc::clone(&self.styles),
        })
    }

    /// Alias for [`Self::copy_region`].
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidDimensions`] when the region is
    /// empty or outside this frame.
    pub fn region(
        &self,
        column: usize,
        row: usize,
        width: usize,
        height: usize,
    ) -> Result<Self, ChildVtModelError> {
        self.copy_region(column, row, width, height)
    }
}

impl ChildVtModel {
    /// Return the active model limits.
    #[must_use]
    pub const fn limits(&self) -> ChildVtModelLimits {
        self.limits
    }

    /// Return the active screen kind.
    #[must_use]
    pub const fn screen_kind(&self) -> ChildVtScreenKind {
        self.active
    }

    /// Return whether the alternate screen is active.
    #[must_use]
    pub const fn is_alternate_screen(&self) -> bool {
        matches!(self.active, ChildVtScreenKind::Alternate)
    }

    /// Return the active screen.
    #[must_use]
    pub const fn active_screen(&self) -> &ChildVtScreen {
        match self.active {
            ChildVtScreenKind::Primary => &self.primary,
            ChildVtScreenKind::Alternate => &self.alternate,
        }
    }

    /// Return the primary screen without switching to it.
    #[must_use]
    pub const fn primary_screen(&self) -> &ChildVtScreen {
        &self.primary
    }

    /// Return the alternate screen without switching to it.
    #[must_use]
    pub const fn alternate_screen(&self) -> &ChildVtScreen {
        &self.alternate
    }

    /// Alias for [`Self::active_screen`].
    #[must_use]
    pub const fn screen(&self) -> &ChildVtScreen {
        self.active_screen()
    }

    /// Return the active screen width.
    #[must_use]
    pub const fn columns(&self) -> usize {
        self.primary.columns
    }

    /// Return the active screen height.
    #[must_use]
    pub const fn rows(&self) -> usize {
        self.primary.rows
    }

    /// Return total retained cells across visible screens and scrollback.
    #[must_use]
    pub const fn retained_cell_count(&self) -> usize {
        self.retained_cells
    }

    /// Return total retained UTF-8 cell payload bytes.
    #[must_use]
    pub const fn retained_bytes(&self) -> usize {
        self.retained_bytes
    }

    /// Return active cells in row-major order.
    #[must_use]
    pub fn cells(&self) -> &[ChildVtCell] {
        self.active_screen().cells()
    }

    /// Return one active cell by zero-based coordinates.
    #[must_use]
    pub fn cell(&self, row: usize, column: usize) -> Option<&ChildVtCell> {
        self.active_screen().cell(row, column)
    }

    /// Return display text at one active coordinate.
    #[must_use]
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.active_screen().text_at(row, column)
    }

    /// Resolve the style at one active coordinate.
    #[must_use]
    pub fn style_at(&self, row: usize, column: usize) -> Option<&ChildVtStyle> {
        self.cell(row, column).and_then(|cell| self.style(cell.style()))
    }

    /// Return occupied active screen text.
    #[must_use]
    pub fn text(&self) -> String {
        self.active_screen().text()
    }

    /// Return active screen scrollback.
    #[must_use]
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        self.active_screen().scrollback()
    }

    /// Return the number of retained scrolled-off rows on the active screen.
    #[must_use]
    pub fn scrollback_len(&self) -> usize {
        self.active_screen().scrollback_len()
    }

    /// Return the model cursor.
    #[must_use]
    pub fn cursor(&self) -> ChildVtCursorState {
        let (row, column) = self.active_screen().cursor_position();
        ChildVtCursorState { row, column, visible: self.cursor_visible }
    }

    /// Return the currently selected style.
    #[must_use]
    pub fn current_style(&self) -> &ChildVtStyle {
        self.style(self.active_screen().current_style_id()).unwrap_or(&self.styles[0])
    }

    /// Return the currently selected style identity.
    #[must_use]
    pub const fn current_style_id(&self) -> ChildVtStyleId {
        self.active_screen().current_style_id()
    }

    /// Resolve an interned style identity.
    #[must_use]
    pub fn style(&self, id: ChildVtStyleId) -> Option<&ChildVtStyle> {
        self.styles.get(id.0)
    }

    /// Return all retained distinct styles in stable insertion order.
    #[must_use]
    pub fn styles(&self) -> &[ChildVtStyle] {
        self.styles.as_slice()
    }

    /// Return the number of retained distinct styles.
    #[must_use]
    pub fn style_count(&self) -> usize {
        self.styles.len()
    }

    /// Return a mode's current enabled state.
    #[must_use]
    pub fn mode(&self, private: bool, mode: u32) -> bool {
        self.modes
            .iter()
            .find(|entry| entry.private == private && entry.mode == mode)
            .is_some_and(|entry| entry.enabled)
    }

    /// Return all explicitly tracked modes.
    #[must_use]
    pub fn modes(&self) -> &[ChildVtMode] {
        &self.modes
    }

    /// Return a detached frame of the active screen.
    #[must_use]
    pub fn frame(&self) -> ChildVtCellFrame {
        let screen = self.active_screen();
        ChildVtCellFrame {
            columns: screen.columns,
            rows: screen.rows,
            cells: Arc::clone(&screen.cells),
            cursor: self.cursor(),
            scrollback: Arc::clone(&screen.scrollback),
            screen: self.active,
            styles: Arc::clone(&self.styles),
        }
    }
}
