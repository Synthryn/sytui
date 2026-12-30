//! An emulated terminal: a screen with scrollback that rewraps on a resize, as far as footer
//! bytes need it, and the Kitty pictures placed on it.

use std::collections::BTreeMap;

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

/// Where a resize leaves the cursor.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum CursorOnResize {
    /// On its character.
    #[default]
    Follows,
    /// As Kitty does, a shorter screen of the same width keeps it on its screen row, as far as that
    /// row exists, whatever moves up under it, and drops the blank rows at its foot first, the
    /// cursor's own included.
    KeepsRow,
    /// As `WezTerm` does, a change of width moves it one row up from the first column.
    LiftsFirstColumn,
}

pub(crate) struct Screen {
    columns: usize,
    history: Vec<Line>,
    lines: Vec<Line>,
    row: usize,
    /// `columns` while a wrap is pending.
    column: usize,
    /// DEC private mode 7: off, what runs past the last column overwrites it.
    autowrap: bool,
    /// Text written now takes its cells and is not seen.
    concealed: bool,
    saved: (usize, usize),
    /// The screen row of each placement, by image and placement id. Kitty moves them with a line
    /// feed at the last row and not with inserted or deleted lines; one that scrolled off the
    /// screen has a negative row.
    pictures: BTreeMap<(u32, u32), isize>,
    pub(crate) cursor_on_resize: CursorOnResize,
}

impl Screen {
    pub(crate) fn new(columns: u16, rows: u16) -> Self {
        Self {
            columns: usize::from(columns),
            history: Vec::new(),
            lines: vec![Line::default(); usize::from(rows)],
            row: 0,
            column: 0,
            autowrap: true,
            concealed: false,
            saved: (0, 0),
            pictures: BTreeMap::new(),
            cursor_on_resize: CursorOnResize::Follows,
        }
    }

    /// Lines as written: wrapped rows joined, trailing blanks dropped.
    pub(crate) fn text(&self) -> Vec<String> {
        joined(self.history.iter().chain(&self.lines))
    }

    /// Rows that have scrolled off the screen.
    pub(crate) fn scrolled(&self) -> usize {
        self.history.len()
    }

    /// The row and column of the cursor, from zero.
    pub(crate) fn cursor(&self) -> (usize, usize) {
        (self.row, self.column)
    }

    pub(crate) fn visible(&self) -> Vec<String> {
        joined(self.lines.iter())
    }

    pub(crate) fn apply(&mut self, bytes: &[u8]) {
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
                    Some('_') => {
                        let command: String =
                            characters.by_ref().take_while(|&next| next != '\x1b').collect();
                        characters.next();
                        self.graphics(&command);
                    }
                    Some('7') => self.saved = (self.row, self.column),
                    Some('8') => (self.row, self.column) = self.saved,
                    // A command string ends at BEL or `ESC \`.
                    Some(']' | 'P' | '^') => {
                        let mut body = String::new();
                        let mut end = None;
                        for next in characters.by_ref() {
                            if matches!(next, '\x07' | '\x1b') {
                                end = Some(next);
                                break;
                            }
                            body.push(next);
                        }
                        if end == Some('\x1b') {
                            characters.next();
                        }
                        // A block of text sizing takes the cells its `w=` states.
                        if let Some((keys, words)) =
                            body.strip_prefix("66;w=").and_then(|rest| rest.split_once(';'))
                        {
                            let cells: usize = keys
                                .split(':')
                                .next()
                                .and_then(|width| width.parse().ok())
                                .expect("width");
                            for character in format!("{words:<cells$}").chars().take(cells) {
                                self.print(character);
                            }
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

    /// The screen rows that show pictures, from the top.
    pub(crate) fn picture_rows(&self) -> Vec<isize> {
        self.pictures.values().copied().collect()
    }

    fn graphics(&mut self, command: &str) {
        let keys = command.strip_prefix('G').expect("a Kitty command");
        let keys = keys.split(';').next().unwrap_or_default();
        let value =
            |name: &str| keys.split(',').find_map(|key| key.strip_prefix(name)?.strip_prefix('='));
        let number = |name| value(name).map(|text| text.parse::<u32>().expect("a number"));
        let id = (number("i").unwrap_or(0), number("p").unwrap_or(0));
        match value("a") {
            Some("p") => {
                let row = isize::try_from(self.row).expect("a screen row");
                self.pictures.insert(id, row);
            }
            Some("d") => {
                assert!(matches!(value("d"), Some("i" | "I")), "unexpected delete {keys}");
                self.pictures.retain(|&(image, placement), _| {
                    image != id.0 || (id.1 != 0 && placement != id.1)
                });
            }
            _ => {}
        }
    }

    fn attributes(&mut self, parameters: &str) {
        let mut codes = parameters.split(';');
        while let Some(code) = codes.next() {
            match code {
                "" | "0" | "28" => self.concealed = false,
                "8" => self.concealed = true,
                // A colour: `5;index` or `2;red;green;blue`.
                "38" | "48" | "58" => {
                    let count = if codes.next() == Some("2") { 3 } else { 1 };
                    codes.by_ref().take(count).for_each(drop);
                }
                _ => {}
            }
        }
    }

    fn scroll_pictures(&mut self, rows: isize) {
        for row in self.pictures.values_mut() {
            *row += rows;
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
        cells[self.column] = Some(if self.concealed { ' ' } else { character });
        self.column += 1;
    }

    fn line_feed(&mut self) {
        if self.row + 1 == self.lines.len() {
            self.history.push(self.lines.remove(0));
            self.lines.push(Line::default());
            self.scroll_pictures(-1);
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
            'J' if first == 2 => {
                self.lines.fill(Line::default());
                self.pictures.clear();
            }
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
                    self.scroll_pictures(1);
                }
            }
            'm' => self.attributes(parameters),
            // Questions the terminal answers.
            'n' => {}
            other => panic!("unexpected control {parameters}{other}"),
        }
    }

    /// Rewrap everything at the new width. The cursor stays on its character, blank lines under
    /// it go first when the screen gets shorter, and a taller screen takes lines back from the
    /// scrollback.
    pub(crate) fn resize(&mut self, columns: u16, rows: u16) {
        let (columns, rows) = (usize::from(columns), usize::from(rows));
        let lifted = self.cursor_on_resize == CursorOnResize::LiftsFirstColumn
            && self.column == 0
            && columns != self.columns;
        let kept = (self.cursor_on_resize == CursorOnResize::KeepsRow
            && columns == self.columns
            && rows < self.lines.len())
        .then(|| self.row.min(rows - 1));
        let cursor = self.history.len() + self.row;
        let mut old: Vec<Line> = self.history.drain(..).chain(self.lines.drain(..)).collect();
        let held = if kept.is_some() { 1 } else { cursor + 1 };
        while old.len() > held && old.last().is_some_and(Line::is_blank) {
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
        if let Some(row) = kept {
            self.row = row;
        }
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
