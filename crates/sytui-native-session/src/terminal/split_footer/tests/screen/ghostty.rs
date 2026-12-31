//! What Ghostty 1.4.0 does with its lines at a new size: the steps of its `PageList.resize`.

use super::{Emulated, Line, Screen};

/// The cursor's cell and the saved one, by the line from the first of the scrollback and the column.
type Pins = [Option<(usize, usize)>; 2];

impl Screen {
    /// A wider screen joins its rows before it gets another height, a narrower one wraps them after.
    /// Without autowrap it cuts them all, those in the scrollback too.
    pub(super) fn resize_as_ghostty(&mut self, columns: usize, rows: usize) {
        let (row, height) = (self.row, self.lines.len());
        let pending = self.column == self.columns;
        let last = self.columns - 1;
        let cell = |(row, column): (usize, usize)| (self.history.len() + row, column.min(last));
        let mut pins = [Some(cell((row, self.column))), self.saved.map(cell)];
        let at_the_foot = row + 1 == height;
        if !self.autowrap {
            for line in self.history.iter_mut().chain(&mut self.lines) {
                line.cells.truncate(columns);
            }
            for (_, column) in pins.iter_mut().flatten() {
                *column = (*column).min(columns - 1);
            }
            self.change_height(rows, &pins, at_the_foot);
        } else if columns > self.columns {
            self.rewrap(columns, &mut pins, height - row - 1);
            self.change_height(rows, &pins, at_the_foot);
        } else {
            self.change_height(rows, &pins, at_the_foot);
            if columns < self.columns {
                self.rewrap(columns, &mut pins, rows.saturating_sub(row + 1));
            }
        }
        // A cursor whose line left the screen goes to its first cell.
        let [cursor, saved] = pins.map(|pin| {
            pin.map(|(row, column)| Some((row.checked_sub(self.history.len())?, column)))
        });
        let on_screen = cursor.flatten();
        (self.row, self.column) = on_screen.unwrap_or_default();
        self.saved = saved.map(Option::unwrap_or_default);
        self.columns = columns;
        if pending && on_screen.is_some() {
            self.column += 1;
        }
    }

    /// A shorter screen drops the blank rows at its foot before it scrolls, up to the cursor or the
    /// saved one. A taller one takes lines back from the scrollback with the cursor on its last row, and
    /// gets blank rows at its foot otherwise.
    fn change_height(&mut self, rows: usize, pins: &Pins, at_the_foot: bool) {
        while self.lines.len() > rows
            && self.lines.last().is_some_and(|line| line.is_blank(Emulated::Ghostty))
        {
            let last = self.history.len() + self.lines.len() - 1;
            if pins.iter().flatten().any(|&(row, _)| row == last) {
                break;
            }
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

    /// Wrap every line at `columns`, blank rows at the end left out, and move `pins` with their cells. At
    /// least `below` rows stay below the cursor, but for those that the lines on the screen up to it take
    /// more than before.
    fn rewrap(&mut self, columns: usize, pins: &mut Pins, below: usize) {
        let height = self.lines.len();
        let continued = |lines: &[Line], first: usize, last: usize| {
            (first.max(1)..=last).filter(|&row| lines[row - 1].wrapped).count()
        };
        let cursor = pins[0].expect("a cursor");
        let first = self.history.len();
        let mut old: Vec<Line> = self.history.drain(..).chain(self.lines.drain(..)).collect();
        let before = if cursor.0 < first { 0 } else { continued(&old, first, cursor.0) };
        if let Some(last) = old.last_mut() {
            last.wrapped = false;
        }
        let (mut new, mut blank) = (Vec::new(), 0);
        let mut logical = Vec::new();
        let was = *pins;
        // Where in the logical line each of them is, until that is wrapped.
        let mut at = [None; 2];
        for (index, mut line) in old.into_iter().enumerate() {
            for (pin, cell) in was.iter().enumerate() {
                let Some((_, column)) = cell.filter(|&(row, _)| row == index) else { continue };
                // The saved one stays on the row where it is past the text.
                let column = if pin == 0 || column < line.cells.len() || line.wrapped {
                    column
                } else {
                    column.min(columns - 1 - logical.len() % columns)
                };
                at[pin] = Some(logical.len() + column);
                line.cells.resize(line.cells.len().max(column + 1), None);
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
            for (pin, at) in pins.iter_mut().zip(&mut at) {
                if let Some(at) = at.take() {
                    *pin = Some((new.len() + at / columns, at % columns));
                }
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
        let found = pins[0].expect("a cursor");
        if found.0 >= first {
            let more = continued(&new, first, found.0).saturating_sub(before);
            let wanted = below.saturating_sub(more);
            let there = new.len() - found.0 - 1;
            new.resize(new.len() + wanted.saturating_sub(there), Line::default());
        }
        self.lines = new.split_off(new.len() - height);
        self.history = new;
    }
}
