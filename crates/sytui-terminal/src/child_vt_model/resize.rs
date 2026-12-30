// Cursor and row arithmetic runs on child-controlled counts: no unchecked operators here.
#![deny(clippy::arithmetic_side_effects)]

//! A new size for both screens of the child VT model.

use std::sync::Arc;

use super::{
    ChildVtCell, ChildVtModel, ChildVtModelError, ChildVtScreen,
    state::{cell_index, normalize_row, row_range},
    totals::screens_totals,
    validation::checked_dimensions,
};

impl ChildVtScreen {
    /// A copy with the new size. The primary screen loses rows at the top, into its history,
    /// until the cursor fits; the alternate screen keeps its top-left contents.
    fn resized(&self, columns: usize, rows: usize, primary: bool) -> Self {
        let mut next = Self::new(columns, rows);
        next.style = self.style;
        let shift =
            if primary { self.cursor_row.saturating_sub(rows.saturating_sub(1)) } else { 0 };
        next.cursor_row = self.cursor_row.saturating_sub(shift).min(rows.saturating_sub(1));
        next.cursor_column = self.cursor_column.min(columns.saturating_sub(1));
        next.wrap_pending = self.wrap_pending && next.cursor_column.saturating_add(1) == columns;
        // A wider screen has room for the text that was waiting to wrap.
        if self.wrap_pending && columns > self.columns {
            next.cursor_column = self.columns;
        }
        next.saved_cursor = self.saved_cursor.clone().map(|mut saved| {
            saved.row = saved.row.saturating_sub(shift).min(rows.saturating_sub(1));
            saved.column = saved.column.min(columns.saturating_sub(1));
            saved
        });
        for row in 0..self.rows.saturating_sub(shift).min(rows) {
            for column in 0..self.columns.min(columns) {
                let source =
                    &self.cells[cell_index(row.saturating_add(shift), self.columns, column)];
                Arc::make_mut(&mut next.cells)[cell_index(row, columns, column)] = source.clone();
            }
        }
        let shifted = self.cells.chunks(self.columns).take(shift);
        for row in self.scrollback.iter().map(Vec::as_slice).chain(shifted) {
            let mut resized = row.iter().take(columns).cloned().collect::<Vec<_>>();
            resized.resize(columns, ChildVtCell::empty());
            Arc::make_mut(&mut next.scrollback).push_back(resized);
        }
        next.normalize_all_rows();
        next
    }

    fn normalize_all_rows(&mut self) {
        let cells = Arc::make_mut(&mut self.cells);
        for row in 0..self.rows {
            normalize_row(&mut cells[row_range(row, self.columns)]);
        }
        for row in Arc::make_mut(&mut self.scrollback) {
            normalize_row(row);
        }
    }
}

impl ChildVtModel {
    /// Resize both isolated screens. Columns are cut or padded; a shorter primary screen keeps
    /// the rows around the cursor and sends those above to the history.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested dimensions exceed configured
    /// dimension, cell, or byte bounds.
    pub fn resize(&mut self, columns: usize, rows: usize) -> Result<(), ChildVtModelError> {
        checked_dimensions(columns, rows, self.limits)?;
        let mut primary = self.primary.resized(columns, rows, true);
        let mut alternate = self.alternate.resized(columns, rows, false);
        let keep = self.scrollback_rows(columns, rows);
        for screen in [&mut primary, &mut alternate] {
            let scrollback = Arc::make_mut(&mut screen.scrollback);
            let excess = scrollback.len().saturating_sub(keep);
            scrollback.drain(..excess);
        }
        let (retained_cells, retained_bytes) = screens_totals(&primary, &alternate);
        if retained_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: retained_cells,
                maximum: self.limits.max_cells,
            });
        }
        if retained_bytes > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual: retained_bytes,
                maximum: self.limits.max_bytes,
            });
        }
        self.primary = primary;
        self.alternate = alternate;
        self.tabs.resize(columns);
        self.retained_cells = retained_cells;
        self.retained_bytes = retained_bytes;
        Ok(())
    }
}
