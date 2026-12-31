//! What Ghostty 1.4.0 does with its lines at a new size: the steps of its `PageList.resize`.

use super::{Emulated, Line, Screen};

impl Screen {
    /// A wider screen joins its rows before it gets another height, a narrower one wraps them after.
    pub(super) fn resize_as_ghostty(&mut self, columns: usize, rows: usize) {
        let (row, height) = (self.row, self.lines.len());
        let pending = self.column == self.columns;
        let mut cell = (self.history.len() + row, self.column.min(self.columns - 1));
        if columns > self.columns {
            cell = self.rewrap(columns, cell, height - row - 1);
            self.change_height(rows, cell.0, row + 1 == height);
        } else {
            self.change_height(rows, cell.0, row + 1 == height);
            if columns < self.columns {
                cell = self.rewrap(columns, cell, rows.saturating_sub(row + 1));
            }
        }
        // A cursor whose line left the screen goes to its first cell.
        let on_screen = cell.0.checked_sub(self.history.len());
        (self.row, self.column) = on_screen.map_or((0, 0), |row| (row, cell.1));
        self.columns = columns;
        if pending && on_screen.is_some() {
            self.column += 1;
        }
    }

    /// A shorter screen drops the blank rows at its foot below the cursor before it scrolls. A taller
    /// one takes lines back from the scrollback with the cursor on its last row, and gets blank rows
    /// at its foot otherwise.
    fn change_height(&mut self, rows: usize, cursor: usize, at_the_foot: bool) {
        while self.lines.len() > rows
            && self.history.len() + self.lines.len() > cursor + 1
            && self.lines.last().is_some_and(|line| line.is_blank(Emulated::Ghostty))
        {
            self.lines.pop();
        }
        let scrolled = self.lines.len().saturating_sub(rows);
        self.history.extend(self.lines.drain(..scrolled));
        if at_the_foot {
            let back = self.history.len().saturating_sub(rows - self.lines.len());
            self.lines.splice(..0, self.history.drain(back..));
        }
        self.lines.resize(rows, Line::default());
    }

    /// Wrap every line at `columns`, blank rows at the end left out, and give the new place of the
    /// cell `cursor`. At least `below` rows stay below it, but for those that the lines on the screen
    /// up to it take more than before.
    fn rewrap(&mut self, columns: usize, cursor: (usize, usize), below: usize) -> (usize, usize) {
        let height = self.lines.len();
        let continued = |lines: &[Line], first: usize, last: usize| {
            (first.max(1)..=last).filter(|&row| lines[row - 1].wrapped).count()
        };
        let first = self.history.len();
        let mut old: Vec<Line> = self.history.drain(..).chain(self.lines.drain(..)).collect();
        let before = continued(&old, first, cursor.0);
        if let Some(last) = old.last_mut() {
            last.wrapped = false;
        }
        let (mut new, mut blank) = (Vec::new(), 0);
        let (mut logical, mut at, mut found) = (Vec::new(), None, cursor);
        for (index, mut line) in old.into_iter().enumerate() {
            if index == cursor.0 {
                at = Some(logical.len() + cursor.1);
                line.cells.resize(line.cells.len().max(cursor.1 + 1), None);
            }
            if line.wrapped {
                line.cells.resize(self.columns, None);
                logical.append(&mut line.cells);
                continue;
            }
            logical.append(&mut line.cells);
            if logical.is_empty() {
                blank += 1;
                continue;
            }
            new.resize(new.len() + std::mem::take(&mut blank), Line::default());
            if let Some(at) = at.take() {
                found = (new.len() + at / columns, at % columns);
            }
            let pieces = logical.len().div_ceil(columns);
            new.extend(
                logical.chunks(columns).enumerate().map(|(piece, cells)| Line {
                    cells: cells.to_vec(),
                    wrapped: piece + 1 < pieces,
                }),
            );
            logical.clear();
        }
        new.resize(new.len().max(height), Line::default());
        let first = new.len() - height;
        if found.0 >= first {
            let more = continued(&new, first, found.0).saturating_sub(before);
            let wanted = below.saturating_sub(more);
            let there = new.len() - found.0 - 1;
            new.resize(new.len() + wanted.saturating_sub(there), Line::default());
        }
        self.lines = new.split_off(new.len() - height);
        self.history = new;
        found
    }
}
