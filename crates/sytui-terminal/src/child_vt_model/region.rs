//! Scroll region, line and character edits of the child VT model.

use crate::{ChildVtEdit, ChildVtModel};

use super::{
    ChildVtCell, ChildVtCellRole,
    cells::blank,
    state::{cell_index, normalize_row},
    validation::as_usize,
};

impl ChildVtModel {
    /// Says whether the text of `row` goes on in the next one.
    pub(super) fn set_row_wraps(&mut self, row: usize, wraps: bool) {
        let screen = self.active_mut();
        let last = cell_index(row, screen.columns, screen.columns.saturating_sub(1));
        screen.cells[last].set_wraps(wraps);
    }

    pub(super) fn apply_edit(&mut self, edit: ChildVtEdit) {
        let screen = self.active_screen();
        let (row, column) = screen.cursor_position();
        let in_region = (screen.scroll_top..=screen.scroll_bottom).contains(&row);
        match edit {
            ChildVtEdit::ScrollUp(amount) => {
                self.keep_history(as_usize(amount));
                self.shift_region_rows(true, as_usize(amount));
            }
            ChildVtEdit::ScrollDown(amount) => self.shift_region_rows(false, as_usize(amount)),
            ChildVtEdit::InsertLines(amount) if in_region => {
                self.shift_rows(row, false, as_usize(amount));
                self.active_mut().cursor_column = 0;
            }
            ChildVtEdit::DeleteLines(amount) if in_region => {
                self.shift_rows(row, true, as_usize(amount));
                self.active_mut().cursor_column = 0;
            }
            ChildVtEdit::InsertCharacters(amount) => {
                let style = self.active_screen().style;
                self.insert_cells(row, column, as_usize(amount), style);
            }
            ChildVtEdit::DeleteCharacters(amount) => {
                self.delete_cells(row, column, as_usize(amount));
            }
            ChildVtEdit::InsertLines(_) | ChildVtEdit::DeleteLines(_) => {}
        }
        self.active_mut().wrap_pending = false;
    }

    /// Sets the region to the one-based rows `top..=bottom`; an empty or inverted request is ignored.
    pub(super) fn set_scroll_region(&mut self, top: u32, bottom: u32) {
        let rows = self.rows();
        let bottom = if bottom == 0 { rows } else { as_usize(bottom).min(rows) };
        let top = as_usize(top).max(1);
        if top >= bottom {
            return;
        }
        let screen = self.active_mut();
        screen.scroll_top = top - 1;
        screen.scroll_bottom = bottom - 1;
        self.home_cursor();
    }

    pub(super) fn shift_region_rows(&mut self, up: bool, amount: usize) {
        let top = self.active_screen().scroll_top;
        self.shift_rows(top, up, amount);
    }

    /// Shifts rows `from..=scroll_bottom` by `amount`, blanking what enters; `from` is inside the region.
    fn shift_rows(&mut self, from: usize, up: bool, amount: usize) {
        let columns = self.columns();
        let style = self.active_screen().style;
        let screen = self.active_mut();
        let height = screen.scroll_bottom + 1 - from;
        let amount = amount.min(height);
        if amount == 0 {
            return;
        }
        let to = screen.scroll_bottom + 1;
        if up {
            screen.cells.scroll_up(columns, from, to, amount, style);
        } else {
            let cells = &mut screen.cells[from * columns..to * columns];
            let moved = amount * columns;
            cells.rotate_right(moved);
            blank(&mut cells[..moved], style);
        }
    }

    fn delete_cells(&mut self, row: usize, column: usize, amount: usize) {
        let columns = self.columns();
        let style = self.active_screen().style;
        let amount = amount.min(columns - column);
        self.clear_span_range(row, column, column + amount, style);
        self.set_row_wraps(row, false);
        let screen = self.active_mut();
        let line = &mut screen.cells[row * columns..(row + 1) * columns];
        line[column..].rotate_left(amount);
        line[columns - amount..].fill(ChildVtCell::blank(style));
        // A wide grapheme that moved keeps its head and continuations in step.
        for head in 0..columns {
            if let ChildVtCellRole::Head { width } = line[head].role() {
                for offset in 1..width.min(columns - head) {
                    line[head + offset]
                        .set_role(ChildVtCellRole::Continuation { head_column: head });
                }
            }
        }
        normalize_row(line);
    }
}
