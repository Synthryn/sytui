//! An emulated terminal: a screen with scrollback that rewraps on a resize, as far as footer
//! bytes need it, and the Kitty pictures placed on it.

mod ghostty;
mod kitty;

use std::collections::BTreeMap;

use super::super::climb::Backspace;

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

    fn is_blank(&self, terminal: Emulated) -> bool {
        self.cells
            .iter()
            .all(|cell| cell.is_none() || (terminal == Emulated::WezTerm && *cell == Some(' ')))
    }
}

/// The terminal whose resize the screen follows. Each rewraps its lines at a new width, drops blank
/// lines below the cursor first where the screen gets smaller, and takes lines back from the
/// scrollback where it gets taller, as far as nothing else is said.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Emulated {
    /// The cursor stays on its cell, which counts as one of its line's (see `ghostty`).
    #[default]
    Ghostty,
    /// A shorter screen of the same width keeps the cursor on its screen row, as far as that row
    /// exists, whatever moves up under it, and drops the blank rows at its foot first, the cursor's
    /// own included. A taller one gets blank rows at its foot. A cursor past the text of its line
    /// stays on that line's last row.
    Kitty,
    /// Blanks at the end of a line are dropped before it is wrapped, a cursor past them comes to
    /// stand on what follows, and one that comes to the first column goes one row up.
    WezTerm,
    /// A shorter screen drops every line below the cursor first, blank or not. A cursor past the
    /// text of its line stays on that line's last row.
    Tmux,
    /// The line the cursor is on is cut and not wrapped.
    XtermJs,
    /// Lines are cut at a new width, and none is wrapped.
    Xterm,
}

impl Emulated {
    /// The name it gives.
    pub(crate) const fn version(self) -> &'static str {
        match self {
            Self::Ghostty => "ghostty 1.2.3",
            Self::Kitty => "kitty(0.51.1)",
            Self::WezTerm => "WezTerm 20240203-110809-5046fc22",
            Self::Tmux => "tmux 3.8a",
            Self::XtermJs => "xterm.js(5.6.0)",
            Self::Xterm => "XTerm(390)",
        }
    }
}

/// What the main screen held when the alternate one was shown.
#[derive(Clone)]
struct Main {
    columns: usize,
    lines: Vec<Line>,
    row: usize,
    column: usize,
    saved: Option<(usize, usize)>,
    pictures: BTreeMap<(u32, u32), isize>,
}

#[derive(Clone)]
pub(crate) struct Screen {
    columns: usize,
    history: Vec<Line>,
    lines: Vec<Line>,
    row: usize,
    /// `columns` while a wrap is pending.
    column: usize,
    /// DEC private mode 7: off, what runs past the last column overwrites it.
    autowrap: bool,
    /// Whether going left goes on at the end of the row before.
    reverse_wrap: bool,
    /// Text written now takes its cells and is not seen.
    concealed: bool,
    saved: Option<(usize, usize)>,
    /// The screen row of each placement, by image and placement id. Kitty moves them with a line
    /// feed at the last row and not with inserted or deleted lines; one that scrolled off the
    /// screen has a negative row.
    pictures: BTreeMap<(u32, u32), isize>,
    /// While the alternate screen is shown.
    main: Option<Main>,
    /// What it answers to the questions about its size and its cursor, in order.
    pub(crate) answers: Vec<String>,
    pub(crate) terminal: Emulated,
    /// Where one leads from the first column in Kitty.
    pub(in crate::terminal::split_footer) backspace: Backspace,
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
            reverse_wrap: false,
            concealed: false,
            saved: None,
            pictures: BTreeMap::new(),
            main: None,
            answers: Vec::new(),
            terminal: Emulated::Ghostty,
            backspace: Backspace::ToRowBefore,
        }
    }

    /// Lines of the main screen as written: wrapped rows joined, trailing blanks dropped.
    pub(crate) fn text(&self) -> Vec<String> {
        let mut screen = self.clone();
        screen.leave_alternate();
        joined(screen.history.iter().chain(&screen.lines))
    }

    pub(crate) fn shows_alternate(&self) -> bool {
        self.main.is_some()
    }

    /// As tmux does: entering it twice does nothing.
    fn enter_alternate(&mut self) {
        if self.main.is_none() {
            let lines = vec![Line::default(); self.lines.len()];
            self.main = Some(Main {
                columns: self.columns,
                lines: std::mem::replace(&mut self.lines, lines),
                row: self.row,
                column: self.column,
                saved: Some((self.row, self.column)),
                pictures: std::mem::take(&mut self.pictures),
            });
        }
    }

    /// The main screen comes back. In tmux it has its old size and is resized then.
    fn leave_alternate(&mut self) {
        let Some(main) = self.main.take() else { return };
        let size = [self.columns, self.lines.len()].map(|side| u16::try_from(side).expect("size"));
        (self.columns, self.lines) = (main.columns, main.lines);
        (self.row, self.column) = (main.row, main.column);
        if self.terminal != Emulated::Tmux {
            // Each screen has a saved cursor of its own, and the way to the other one saved this.
            self.saved = main.saved;
        }
        self.pictures = main.pictures;
        if (usize::from(size[0]), usize::from(size[1])) != (self.columns, self.lines.len()) {
            self.resize(size[0], size[1]);
        }
    }

    /// Trade the lines shown and their cursor for those of the other screen.
    const fn swap(&mut self, other: &mut Main) {
        std::mem::swap(&mut self.columns, &mut other.columns);
        std::mem::swap(&mut self.lines, &mut other.lines);
        std::mem::swap(&mut self.row, &mut other.row);
        std::mem::swap(&mut self.column, &mut other.column);
        std::mem::swap(&mut self.saved, &mut other.saved);
        std::mem::swap(&mut self.pictures, &mut other.pictures);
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

    pub(crate) fn size(&self) -> (u16, u16) {
        let side = |cells: usize| u16::try_from(cells).expect("a side of a screen");
        (side(self.columns), side(self.lines.len()))
    }

    pub(crate) fn apply(&mut self, bytes: &[u8]) {
        // What a stalled terminal took can end inside a character.
        let text = String::from_utf8_lossy(bytes);
        let mut characters = text.chars().peekable();
        // Kitty takes the byte that breaks a sequence off for a part of it.
        let kitty = self.terminal == Emulated::Kitty;
        while let Some(character) = characters.next() {
            match character {
                // A sequence cut short ends where the next one starts.
                '\x1b' => match characters.next_if(|&next| kitty || next != '\x1b') {
                    Some('[') => {
                        let mut parameters = String::new();
                        while let Some(next) = characters.next_if(|&next| kitty || next != '\x1b') {
                            if matches!(next, '\x18' | '\x1b') {
                                break;
                            }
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
                    Some('M') if self.row == 0 => {
                        self.lines.pop();
                        self.lines.insert(0, Line::default());
                        self.scroll_pictures(1);
                    }
                    Some('M') => self.row -= 1,
                    Some('E') => {
                        self.column = 0;
                        self.line_feed();
                    }
                    Some('7') => self.saved = Some((self.row, self.column)),
                    Some('8') => {
                        let (row, column) = self.saved.unwrap_or_default();
                        self.row = row.min(self.lines.len() - 1);
                        self.column = column.min(self.columns);
                    }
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
                        // A block of text sizing takes the cells its `w=` states, or those of its text, `s=`
                        // times as many.
                        if let Some((keys, words)) =
                            body.strip_prefix("66;").and_then(|rest| rest.split_once(';'))
                        {
                            let key = |name: &str| -> usize {
                                let value = keys.split(':').find_map(|key| key.strip_prefix(name));
                                value.map_or(0, |value| value.parse().expect("a number"))
                            };
                            let width = if key("w=") == 0 { words.len() } else { key("w=") };
                            let cells = width * key("s=").max(1);
                            for character in format!("{words:<cells$}").chars().take(cells) {
                                self.print(character);
                            }
                        }
                    }
                    _ => {}
                },
                '\x18' => {}
                '\r' => self.column = 0,
                // tmux goes back to the row that is wrapped into this one.
                '\x08' if self.column == 0 && self.terminal == Emulated::Tmux => {
                    if self.row > 0 && self.lines[self.row - 1].wrapped {
                        self.row -= 1;
                        self.column = self.columns - 1;
                    }
                }
                // Kitty goes back to any, or to none.
                '\x08' if self.column == 0 && self.terminal == Emulated::Kitty => {
                    if self.row > 0 && self.backspace == Backspace::ToRowBefore {
                        self.row -= 1;
                        self.column = self.columns - 1;
                    }
                }
                '\x08' if kitty => self.column -= 1,
                '\x08' => self.column = self.column.min(self.columns - 1).saturating_sub(1),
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

    /// Whether Kitty adds `character` to the cell before the cursor, also in a row wrapped into this one.
    fn joins_cell_before(&self, character: char) -> bool {
        let before = match self.column.checked_sub(1) {
            Some(column) => Some((self.row, column)),
            None => self
                .row
                .checked_sub(1)
                .filter(|&row| self.lines[row].wrapped)
                .zip(Some(self.columns - 1)),
        };
        let cell = before.and_then(|(row, column)| self.lines[row].cells.get(column));
        self.terminal == Emulated::Kitty && character == '\u{ff9e}' && matches!(cell, Some(Some(_)))
    }

    fn print(&mut self, character: char) {
        if self.joins_cell_before(character) {
            return;
        }
        if self.column >= self.columns && !self.autowrap {
            self.column = self.columns - 1;
        }
        if self.column >= self.columns {
            self.lines[self.row].wrapped = true;
            self.column = 0;
            self.line_feed();
        }
        if self.terminal == Emulated::Kitty && self.column + 1 == self.columns {
            // The wrap is kept in that cell.
            self.lines[self.row].wrapped = false;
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
            let first = self.lines.remove(0);
            if self.main.is_none() {
                self.history.push(first);
            }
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
        if parameters == "?45" {
            self.reverse_wrap = last == 'h';
        }
        match (parameters, last) {
            ("?1049", 'h') => self.enter_alternate(),
            ("?1049", 'l') => self.leave_alternate(),
            _ => {}
        }
        if parameters.starts_with(['?', '>', '=']) || parameters.ends_with(' ') {
            return;
        }
        let mut values = parameters.split(';').map(|value| value.parse::<usize>().unwrap_or(0));
        let first = values.next().unwrap_or(0);
        let count = first.max(1);
        let (bottom, right) = (self.lines.len() - 1, self.columns - 1);
        // A cursor movement ends a pending wrap. Kitty keeps it where it erases the rest of the row: nothing.
        if last != 'm' && !(last == 'K' && self.terminal == Emulated::Kitty) {
            self.column = self.column.min(right);
        }
        // tmux ends the wrap into a row that is erased from its first cell on.
        let erases = matches!(last, 'L' | 'M' | 'K') || (last == 'J' && first == 0);
        if erases
            && self.terminal == Emulated::Tmux
            && self.row > 0
            && (self.column == 0 || last != 'J')
        {
            self.lines[self.row - 1].wrapped = false;
        }
        match last {
            'A' => self.row = self.row.saturating_sub(count),
            'B' => self.row = (self.row + count).min(bottom),
            'C' => self.column = (self.column + count).min(right),
            'D' => (0..count).for_each(|_| self.go_left()),
            'G' => self.column = (count - 1).min(right),
            'H' => {
                self.row = (count - 1).min(bottom);
                self.column = (values.next().unwrap_or(1).max(1) - 1).min(right);
            }
            'J' if first == 0 => {
                if self.terminal == Emulated::Tmux
                    && self.main.is_none()
                    && (self.row, self.column) == (0, 0)
                {
                    let end = self.lines.iter().rposition(|line| !line.is_blank(self.terminal));
                    let shown = self.lines.iter().take(end.map_or(0, |last| last + 1));
                    self.history.extend(shown.cloned());
                }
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
            'K' if first == 0 => {
                self.lines[self.row].cells.truncate(self.column);
                self.lines[self.row].wrapped = false;
            }
            'L' => {
                for _ in 0..count.min(self.lines.len() - self.row) {
                    self.lines.pop();
                    self.lines.insert(self.row, Line::default());
                }
                self.end_moved_wraps();
            }
            'M' => {
                for _ in 0..count.min(self.lines.len() - self.row) {
                    self.lines.remove(self.row);
                    self.lines.push(Line::default());
                }
                self.end_moved_wraps();
            }
            'm' => self.attributes(parameters),
            // Ghostty says the size it has later on.
            't' if first == 18 && self.terminal != Emulated::Ghostty => {
                self.answers.push(format!("\x1b[8;{};{}t", self.lines.len(), self.columns));
            }
            'n' if first == 6 => {
                let column = self.column.min(self.columns - 1);
                self.answers.push(format!("\x1b[{};{}R", self.row + 1, column + 1));
            }
            // Questions the terminal answers.
            'n' => {}
            _ => self.kitty_control(parameters, count, last),
        }
    }

    /// What only Kitty gets.
    fn kitty_control(&mut self, parameters: &str, count: usize, last: char) {
        match last {
            'b' => {
                let cell = self.lines[self.row].cells[self.column - 1].expect("a character");
                (0..count).for_each(|_| self.print(cell));
            }
            'E' => (self.row, self.column) = ((self.row + count).min(self.lines.len() - 1), 0),
            // Kitty's `CSI count + T`: scroll down, taking lines back from the scrollback.
            'T' if parameters.ends_with('+') => {
                let count = parameters.trim_end_matches('+').parse().expect("a count");
                for _ in 0..count {
                    self.lines.pop();
                    self.lines.insert(0, self.history.pop().unwrap_or_default());
                    self.scroll_pictures(1);
                }
            }
            'S' => {
                for _ in 0..count {
                    self.history.push(self.lines.remove(0));
                    self.lines.push(Line::default());
                    self.scroll_pictures(-1);
                }
            }
            other => panic!("unexpected control {parameters}{other}"),
        }
    }

    /// Go one cell to the left. Where that goes on in the row before, Ghostty asks for a row that is
    /// wrapped into this one, and `WezTerm` goes on at the foot from the first row.
    fn go_left(&mut self) {
        if self.column > 0 {
            self.column -= 1;
            return;
        }
        let above = self.row.checked_sub(1);
        self.row = match (self.reverse_wrap, self.terminal) {
            (true, Emulated::Ghostty) if above.is_some_and(|row| self.lines[row].wrapped) => {
                self.row - 1
            }
            (true, Emulated::WezTerm) => above.unwrap_or(self.lines.len() - 1),
            _ => return,
        };
        self.column = self.columns - 1;
    }

    /// In Ghostty no row wraps into the next any more where inserted or deleted lines moved it. In tmux the
    /// one above them does not, also if it is in the scrollback.
    fn end_moved_wraps(&mut self) {
        if self.terminal == Emulated::Tmux {
            let above = self.row.checked_sub(1).and_then(|row| self.lines.get_mut(row));
            if let Some(above) = above.or(self.history.last_mut()) {
                above.wrapped = false;
            }
        }
        if self.terminal == Emulated::Ghostty {
            self.lines[self.row..].iter_mut().for_each(|line| line.wrapped = false);
        }
    }

    /// Fit the lines to the new size as [`Emulated`] says.
    pub(crate) fn resize(&mut self, columns: u16, rows: u16) {
        let size = (columns, rows);
        let (columns, rows) = (usize::from(columns), usize::from(rows));
        if let Some(mut main) = self.main.take() {
            if self.terminal != Emulated::Tmux {
                self.swap(&mut main);
                self.resize(size.0, size.1);
                self.swap(&mut main);
            }
            self.main = Some(main);
            self.lines.resize(rows, Line::default());
            self.lines.iter_mut().for_each(|line| line.cells.truncate(columns));
            self.columns = columns;
            (self.row, self.column) = (self.row.min(rows - 1), self.column.min(columns - 1));
            return;
        }
        if self.terminal == Emulated::Ghostty {
            return self.resize_as_ghostty(columns, rows);
        }
        if self.terminal == Emulated::Kitty {
            return self.resize_as_kitty(columns, rows);
        }
        let same_width = columns == self.columns;
        if self.terminal == Emulated::WezTerm && same_width && rows == self.lines.len() {
            return;
        }
        let scrolled = self.history.len();
        let cursor = scrolled + self.row;
        let height = self.lines.len();
        let mut old: Vec<Line> = self.history.drain(..).chain(self.lines.drain(..)).collect();
        if self.terminal == Emulated::Tmux {
            let below = old.len() - cursor - 1;
            old.truncate(old.len() - below.min(height.saturating_sub(rows)));
        } else {
            while old.len() > cursor + 1
                && old.last().is_some_and(|line| line.is_blank(self.terminal))
            {
                old.pop();
            }
        }
        if self.terminal == Emulated::Xterm {
            for line in &mut old {
                line.cells.truncate(columns);
                line.wrapped &= same_width;
            }
        }
        if let Some(last) = old.last_mut() {
            last.wrapped = false;
        }
        let mut new: Vec<Line> = Vec::new();
        let (mut logical, mut at) = (Vec::new(), None);
        for (index, mut line) in old.into_iter().enumerate() {
            if index == cursor {
                at = Some(logical.len() + self.column);
            }
            if line.wrapped {
                line.cells.resize(self.columns, None);
                logical.append(&mut line.cells);
                continue;
            }
            logical.append(&mut line.cells);
            self.wrap(&mut new, &mut logical, at.take(), columns);
            logical.clear();
        }
        // The end of the content stays on screen; a cursor whose line left it stops at the top.
        let first = new.len().saturating_sub(rows);
        self.history = new.drain(..first.min(new.len())).collect();
        new.resize(rows, Line::default());
        self.lines = new;
        self.row = self.row.saturating_sub(first).min(rows - 1);
        self.columns = columns;
    }

    /// Append one line to `new`, wrapped at `columns`, and move a cursor that is `at` a cell of it.
    fn wrap(
        &mut self,
        new: &mut Vec<Line>,
        logical: &mut Vec<Option<char>>,
        at: Option<usize>,
        columns: usize,
    ) {
        let start = new.len();
        if self.terminal == Emulated::WezTerm && logical.len() > columns {
            let end = logical.iter().rposition(|cell| !matches!(cell, None | Some(' ')));
            logical.truncate(end.map_or(0, |end| end + 1));
        }
        let mut count = logical.len().div_ceil(columns).max(1);
        match (self.terminal, at) {
            (_, None) => {}
            (Emulated::XtermJs, Some(at)) => {
                self.row = start + at / self.columns;
                self.column = (at % self.columns).min(columns - 1);
                for piece in logical.chunks(self.columns) {
                    let cells = piece[..piece.len().min(columns)].to_vec();
                    new.push(Line { cells, wrapped: false });
                }
                new.resize(new.len().max(self.row + 1), Line::default());
                return;
            }
            (Emulated::WezTerm, Some(at)) if columns != self.columns => {
                self.row = start + at / columns;
                if at % columns != 0 || self.row == 0 {
                    self.column = at % columns;
                } else {
                    self.row -= 1;
                    self.column = if columns < self.columns { self.column } else { columns };
                }
            }
            // At the same width it stays where it is, past the last column too.
            (Emulated::WezTerm, Some(at)) => self.row = start + (at - self.column) / columns,
            (Emulated::Tmux, Some(at)) if at >= logical.len() => {
                self.row = start + count - 1;
                self.column = at.min(columns - 1);
            }
            (_, Some(at)) => {
                count = count.max(at / columns + 1);
                self.row = start + at / columns;
                self.column = at % columns;
            }
        }
        for piece in 0..count {
            let end = ((piece + 1) * columns).min(logical.len());
            let cells = logical.get(piece * columns..end).unwrap_or_default().to_vec();
            new.push(Line { cells, wrapped: piece + 1 < count });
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
