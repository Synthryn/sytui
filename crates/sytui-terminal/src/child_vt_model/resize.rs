// Cursor and row arithmetic runs on child-controlled counts: no unchecked operators here.
#![deny(clippy::arithmetic_side_effects)]

//! A new size for both screens of the child VT model.

use std::sync::Arc;

use super::{
    ChildVtCell, ChildVtModel, ChildVtModelError, ChildVtScreen,
    cells::Cells,
    reflow::reflow,
    state::{cell_index, normalize_row, row_range},
    validation::checked_dimensions,
};

impl ChildVtScreen {
    /// The primary screen and its history at the new size, with the lines wrapped again.
    ///
    /// Rows go at the top, into the history, until the cursor fits, and the text below it as far as
    /// the cursor stays on the screen. When a wider screen joins rows above a cursor on the last
    /// row, rows come back from the history, so it stays there. The history of `self` is taken.
    ///
    /// `redrawn` when the console keeps this screen itself: see [`ChildVtModel::resize_redrawn`].
    fn rewrapped(&mut self, columns: usize, rows: usize, autowrap: bool, redrawn: bool) -> Self {
        let history = self.scrollback.len();
        let place = |row: usize, right: usize| (history.saturating_add(row), right);
        // Text that waits to wrap goes on after the cell under the cursor.
        let cursor_right = self.cursor_column.saturating_add(usize::from(self.wrap_pending));
        let cursor = place(self.cursor_row, cursor_right);
        let saved = self.saved_cursor.as_ref().map_or(cursor, |at| place(at.row, at.column));
        let places = [place(0, 0), cursor, saved];
        let screen = self.cells.chunks(self.columns);
        let (mut lines, [first, cursor, saved]) = if columns == self.columns {
            let mut lines = Arc::unwrap_or_clone(std::mem::take(&mut self.scrollback));
            lines.extend(screen.map(<[ChildVtCell]>::to_vec));
            (lines, places)
        } else if redrawn {
            let kept = self.scrollback.iter().map(Vec::as_slice);
            let (mut lines, []) = reflow(kept, columns, []);
            let places = places.map(|(row, right)| (row.saturating_sub(history), right));
            let (screen, places) = reflow(screen, columns, places);
            let kept = lines.len();
            lines.extend(screen);
            (lines, places.map(|(row, right)| (row.saturating_add(kept), right)))
        } else {
            reflow(self.scrollback.iter().map(Vec::as_slice).chain(screen), columns, places)
        };

        let last_row = rows.saturating_sub(1);
        let mut top = first.0;
        if !redrawn && columns > self.columns && self.cursor_row.saturating_add(1) == self.rows {
            top = top.min(cursor.0.saturating_sub(self.cursor_row));
        }
        let has_text = |row: &Vec<ChildVtCell>| row.iter().any(|cell| !cell.is_empty());
        let end = lines.iter().rposition(has_text).unwrap_or_default();
        top = top.max(cursor.0.max(end).saturating_sub(last_row).min(cursor.0));

        let mut next = Self::new(columns, rows);
        next.style = self.style;
        let mut cells = lines.drain(top..).take(rows).flatten().collect::<Vec<_>>();
        cells.resize(columns.saturating_mul(rows), ChildVtCell::empty());
        next.cells = Cells::new(cells);
        next.scrollback = Arc::new(lines);
        let count = |rows: usize| u64::try_from(rows).unwrap_or(u64::MAX);
        next.scrolled_off =
            self.scrolled_off.saturating_add(count(top)).saturating_sub(count(first.0));

        let last_column = columns.saturating_sub(1);
        next.cursor_row = cursor.0.saturating_sub(top);
        next.cursor_column = cursor.1.min(last_column);
        next.wrap_pending = autowrap
            && cursor.1 == columns
            && next.cell(next.cursor_row, last_column).is_some_and(|cell| !cell.is_empty());
        next.saved_cursor = self.saved_cursor.clone().map(|mut at| {
            at.row = saved.0.saturating_sub(top).min(last_row);
            at.column = saved.1.min(last_column);
            at
        });
        next
    }

    /// The alternate screen at the new size: its top-left contents. Its programs draw it again.
    fn cropped(&self, columns: usize, rows: usize) -> Self {
        let mut next = Self::new(columns, rows);
        next.style = self.style;
        next.cursor_row = self.cursor_row.min(rows.saturating_sub(1));
        next.cursor_column = self.cursor_column.min(columns.saturating_sub(1));
        next.wrap_pending = self.wrap_pending && next.cursor_column.saturating_add(1) == columns;
        // A wider screen has room for the text that was waiting to wrap.
        if self.wrap_pending && columns > self.columns {
            next.cursor_column = self.columns;
        }
        next.saved_cursor = self.saved_cursor.clone().map(|mut saved| {
            saved.row = saved.row.min(rows.saturating_sub(1));
            saved.column = saved.column.min(columns.saturating_sub(1));
            saved
        });
        let kept = self.columns.min(columns);
        for row in 0..self.rows.min(rows) {
            let source = cell_index(row, self.columns, 0);
            let target = cell_index(row, columns, 0);
            next.cells[target..target.saturating_add(kept)]
                .clone_from_slice(&self.cells[source..source.saturating_add(kept)]);
            normalize_row(&mut next.cells[row_range(row, columns)]);
        }
        next
    }
}

impl ChildVtModel {
    /// Resize both isolated screens. The lines of the primary screen and its history wrap at the
    /// new width, and a shorter one keeps the rows around the cursor and sends those above to the
    /// history. The alternate screen is cut or padded.
    ///
    /// At the byte limit the oldest history goes.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested dimensions exceed the configured
    /// dimension or cell bounds.
    pub fn resize(&mut self, columns: usize, rows: usize) -> Result<(), ChildVtModelError> {
        self.resize_screens(columns, rows, false)
    }

    /// [`Self::resize`] for a console that keeps the screen itself and sends it again afterwards.
    ///
    /// It knows nothing of the history: a line that starts there goes on in the first row of its
    /// screen. Joined, the redraw would overwrite the start of the line, so the history keeps it.
    pub(crate) fn resize_redrawn(
        &mut self,
        columns: usize,
        rows: usize,
    ) -> Result<(), ChildVtModelError> {
        self.resize_screens(columns, rows, true)
    }

    fn resize_screens(
        &mut self,
        columns: usize,
        rows: usize,
        redrawn: bool,
    ) -> Result<(), ChildVtModelError> {
        checked_dimensions(columns, rows, self.limits)?;
        let mut primary = self.primary.rewrapped(columns, rows, self.autowrap(), redrawn);
        let mut alternate = self.alternate.cropped(columns, rows);
        let keep = self.scrollback_rows(columns, rows);
        for screen in [&mut primary, &mut alternate] {
            let scrollback = Arc::make_mut(&mut screen.scrollback);
            let excess = scrollback.len().saturating_sub(keep);
            scrollback.drain(..excess);
        }
        self.primary = primary;
        self.alternate = alternate;
        self.tabs.resize(columns);
        self.recount();
        if self.retained_bytes > self.limits.max_bytes {
            self.shed_bytes(self.limits.max_bytes);
        }
        Ok(())
    }
}
