//! What Kitty 0.51.1 does with its lines at a new size: the steps of its `screen_resize` and `rewrap`.

use super::{Line, Screen};

/// Where the lines go: to the scrollback, and from the first line of the screen on to that.
struct Rewrap {
    columns: usize,
    rows: usize,
    history: Vec<Line>,
    lines: Vec<Line>,
}

impl Rewrap {
    /// Start a row, which the one before is wrapped into or not. A full screen scrolls.
    fn next(&mut self, wrapped: bool, on_screen: bool) {
        let last = if self.lines.is_empty() { &mut self.history } else { &mut self.lines };
        if let Some(last) = last.last_mut() {
            last.wrapped = wrapped;
        }
        if self.lines.is_empty() && !on_screen {
            self.history.push(Line::default());
            return;
        }
        if self.lines.len() == self.rows {
            self.history.push(self.lines.remove(0));
        }
        self.lines.push(Line::default());
    }

    fn row(&mut self) -> &mut Vec<Option<char>> {
        let lines = if self.lines.is_empty() { &mut self.history } else { &mut self.lines };
        &mut lines.last_mut().expect("a row").cells
    }
}

impl Screen {
    /// The screen's first line stays its first, also where a wider one joins rows and has blank ones at its
    /// foot then. The cursor keeps the row its cell is copied to, whatever scrolls after that.
    pub(super) fn resize_as_kitty(&mut self, columns: usize, rows: usize) {
        if columns == self.columns && rows == self.lines.len() {
            return;
        }
        let blank = |line: &Line| line.cells.iter().all(Option::is_none);
        // A row with a blank first cell and the cursor on it is kept by a mark there.
        let marked = self.column == 0
            && self.lines[self.row].cells.first().is_none_or(Option::is_none)
            && (self.row == 0 || !self.lines[self.row - 1].wrapped);
        if marked {
            let cells = &mut self.lines[self.row].cells;
            cells.resize(cells.len().max(1), None);
            cells[0] = Some('<');
            self.column = 1;
        }
        let content = self.lines.iter().rposition(|line| !blank(line)).map_or(0, |last| last + 1);
        let scrolled = self.history.len();
        let mut to = Rewrap { columns, rows, history: Vec::new(), lines: Vec::new() };
        let old = std::mem::take(&mut self.history);
        let mut place = (self.row, self.column);
        let mut wrapped = false;
        for (index, mut line) in old.into_iter().chain(self.lines.drain(..content)).enumerate() {
            let on_screen = index >= scrolled;
            if !wrapped {
                to.next(false, on_screen);
            }
            wrapped = line.wrapped;
            let end = line.cells.iter().rposition(Option::is_some).map_or(0, |last| last + 1);
            line.cells.truncate(end);
            let here = on_screen && index - scrolled == self.row;
            let mut from = 0;
            while from < end {
                if to.row().len() >= to.columns {
                    to.next(true, on_screen);
                }
                let start = to.row().len();
                let count = (end - from).min(to.columns - start);
                to.row().extend_from_slice(&line.cells[from..from + count]);
                let past = self.column >= end;
                if here && from <= self.column && (self.column < from + count || past) {
                    let row = to.lines.len().saturating_sub(1);
                    place = (row, (start + self.column - from).min(columns));
                }
                from += count;
            }
        }
        let beyond = content > 0 && self.row >= content;
        let after = to.lines.len();
        self.history = to.history;
        self.lines = to.lines;
        self.lines.resize(rows, Line::default());
        self.columns = columns;
        (self.row, self.column) = (place.0.min(rows - 1), place.1.min(columns - 1));
        if beyond {
            self.row = after;
            if after >= rows {
                self.row = rows - 1;
                self.history.push(self.lines.remove(0));
                self.lines.push(Line::default());
            }
        }
        if marked {
            // The mark is before the cursor or at the start of its row. It stays where it is in neither.
            let mark = |cells: &[Option<char>], at: usize| cells.get(at) == Some(&Some('<'));
            let cells = &mut self.lines[self.row].cells;
            let before = self.column.saturating_sub(1);
            self.column = if mark(cells, before) { before } else { 0 };
            if mark(cells, self.column) {
                cells[self.column] = None;
            }
        }
    }
}
