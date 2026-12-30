//! An emulated terminal: a screen with scrollback that rewraps on a resize, as far as footer
//! bytes need it.

#[derive(Clone, Default)]
struct Line {
    cells: Vec<Option<char>>,
    /// The next line continues this one.
    wrapped: bool,
}

impl Line {
    fn text(&self) -> String {
        self.cells.iter().map(|cell| cell.unwrap_or(' ')).collect()
    }

    fn is_blank(&self) -> bool {
        self.cells.iter().all(Option::is_none)
    }
}

pub(super) struct Screen {
    columns: usize,
    history: Vec<Line>,
    lines: Vec<Line>,
    row: usize,
    /// `columns` while a wrap is pending.
    column: usize,
    /// DEC private mode 7: off, what runs past the last column overwrites it.
    autowrap: bool,
    /// As `WezTerm` does, a change of width moves a cursor in the first column one row up.
    pub(super) lifts_first_column: bool,
}

impl Screen {
    pub(super) fn new(columns: u16, rows: u16) -> Self {
        Self {
            columns: usize::from(columns),
            history: Vec::new(),
            lines: vec![Line::default(); usize::from(rows)],
            row: 0,
            column: 0,
            autowrap: true,
            lifts_first_column: false,
        }
    }

    /// Lines as written: wrapped rows joined, trailing blanks dropped.
    pub(super) fn text(&self) -> Vec<String> {
        joined(self.history.iter().chain(&self.lines))
    }

    /// Rows that have scrolled off the screen.
    pub(super) fn scrolled(&self) -> usize {
        self.history.len()
    }

    pub(super) fn visible(&self) -> Vec<String> {
        joined(self.lines.iter())
    }

    pub(super) fn apply(&mut self, bytes: &[u8]) {
        let text = std::str::from_utf8(bytes).expect("terminal bytes are text");
        let mut characters = text.chars();
        while let Some(character) = characters.next() {
            match character {
                '\x1b' => match characters.next() {
                    Some('[') => {
                        let mut parameters = String::new();
                        for next in characters.by_ref() {
                            if ('@'..='~').contains(&next) {
                                self.control(&parameters, next);
                                break;
                            }
                            parameters.push(next);
                        }
                    }
                    // A command string ends at BEL or `ESC \`.
                    Some(']' | '_' | 'P' | '^') => {
                        let end = characters.find(|next| matches!(next, '\x07' | '\x1b'));
                        if end == Some('\x1b') {
                            characters.next();
                        }
                    }
                    _ => {}
                },
                '\r' => self.column = 0,
                '\n' => self.line_feed(),
                control if control.is_control() => {}
                printed => self.print(printed),
            }
        }
    }

    fn print(&mut self, character: char) {
        if self.column >= self.columns && !self.autowrap {
            self.column = self.columns - 1;
        }
        if self.column >= self.columns {
            self.lines[self.row].wrapped = true;
            self.column = 0;
            self.line_feed();
        }
        let cells = &mut self.lines[self.row].cells;
        if cells.len() <= self.column {
            cells.resize(self.column + 1, None);
        }
        cells[self.column] = Some(character);
        self.column += 1;
    }

    fn line_feed(&mut self) {
        if self.row + 1 == self.lines.len() {
            self.history.push(self.lines.remove(0));
            self.lines.push(Line::default());
        } else {
            self.row += 1;
        }
    }

    fn control(&mut self, parameters: &str, last: char) {
        if parameters == "?7" {
            self.autowrap = last == 'h';
        }
        if parameters.starts_with(['?', '>', '=']) || parameters.ends_with(' ') {
            return;
        }
        let mut values = parameters.split(';').map(|value| value.parse::<usize>().unwrap_or(0));
        let first = values.next().unwrap_or(0);
        let count = first.max(1);
        let (bottom, right) = (self.lines.len() - 1, self.columns - 1);
        // A cursor movement ends a pending wrap.
        if last != 'm' {
            self.column = self.column.min(right);
        }
        match last {
            'A' => self.row = self.row.saturating_sub(count),
            'B' => self.row = (self.row + count).min(bottom),
            'C' => self.column = (self.column + count).min(right),
            'G' => self.column = (count - 1).min(right),
            'H' => {
                self.row = (count - 1).min(bottom);
                self.column = (values.next().unwrap_or(1).max(1) - 1).min(right);
            }
            'J' if first == 0 => {
                self.lines[self.row].cells.truncate(self.column);
                self.lines[self.row].wrapped = false;
                self.lines[self.row + 1..].fill(Line::default());
            }
            'J' if first == 2 => self.lines.fill(Line::default()),
            'J' if first == 3 => self.history.clear(),
            'K' if first == 2 => self.lines[self.row] = Line::default(),
            'L' => {
                for _ in 0..count.min(self.lines.len() - self.row) {
                    self.lines.pop();
                    self.lines.insert(self.row, Line::default());
                }
            }
            'M' => {
                for _ in 0..count.min(self.lines.len() - self.row) {
                    self.lines.remove(self.row);
                    self.lines.push(Line::default());
                }
            }
            // Kitty's `CSI count + T`: scroll down, taking lines back from the scrollback.
            'T' if parameters.ends_with('+') => {
                let count = parameters.trim_end_matches('+').parse().expect("a count");
                for _ in 0..count {
                    self.lines.pop();
                    self.lines.insert(0, self.history.pop().unwrap_or_default());
                }
            }
            'm' => {}
            other => panic!("unexpected control {parameters}{other}"),
        }
    }

    /// Rewrap everything at the new width. The cursor stays on its character, blank lines under
    /// it go first when the screen gets shorter, and a taller screen takes lines back from the
    /// scrollback.
    pub(super) fn resize(&mut self, columns: u16, rows: u16) {
        let (columns, rows) = (usize::from(columns), usize::from(rows));
        let lifted = self.lifts_first_column && self.column == 0 && columns != self.columns;
        let cursor = self.history.len() + self.row;
        let mut old: Vec<Line> = self.history.drain(..).chain(self.lines.drain(..)).collect();
        while old.len() > cursor + 1 && old.last().is_some_and(Line::is_blank) {
            old.pop();
        }
        let mut new: Vec<Line> = Vec::new();
        let (mut logical, mut at) = (Vec::new(), None);
        for (index, mut line) in old.into_iter().enumerate() {
            if index == cursor {
                at = Some(logical.len() + self.column.min(self.columns - 1));
            }
            if line.wrapped {
                line.cells.resize(self.columns, None);
                logical.append(&mut line.cells);
                continue;
            }
            logical.append(&mut line.cells);
            let start = new.len();
            let length = logical.len().max(at.map_or(0, |at| at + 1));
            let count = length.div_ceil(columns).max(1);
            for piece in 0..count {
                let end = ((piece + 1) * columns).min(logical.len());
                let cells = logical.get(piece * columns..end).unwrap_or_default().to_vec();
                new.push(Line { cells, wrapped: piece + 1 < count });
            }
            if let Some(at) = at.take() {
                self.row = start + at / columns;
                self.column = at % columns;
            }
            logical.clear();
        }
        // The end of the content stays on screen; a cursor whose line left it stops at the top.
        let first = new.len().saturating_sub(rows);
        self.history = new.drain(..first).collect();
        new.resize(rows, Line::default());
        self.lines = new;
        self.row = self.row.saturating_sub(first);
        self.columns = columns;
        if lifted && self.row > 0 {
            self.row -= 1;
            self.column = columns;
        }
    }
}

fn joined<'a>(lines: impl Iterator<Item = &'a Line>) -> Vec<String> {
    let mut result = Vec::new();
    let mut logical = String::new();
    for line in lines {
        logical.push_str(&line.text());
        if !line.wrapped {
            result.push(logical.trim_end().to_owned());
            logical.clear();
        }
    }
    result
}
