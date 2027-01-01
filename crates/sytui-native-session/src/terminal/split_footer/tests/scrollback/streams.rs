//! A reply that streams into a tall footer while the pane changes its height and tmux has not told yet.

use std::collections::{HashSet, VecDeque};

use super::random::Numbers;
use super::*;

/// Ms from one frame to the next, and those tmux takes to tell of a change.
const FRAME_MS: u64 = 25;
const TOLD_AFTER: usize = 10;

struct Stream {
    inline: Inline,
    height: u16,
    /// The rows the last frame showed, and every row any frame has.
    shown: Vec<String>,
    drawn: HashSet<String>,
    /// Frames an answer takes, `None` when none comes, and those on their way.
    lag: Option<usize>,
    answers: VecDeque<(usize, String)>,
    frame: usize,
    steps: Vec<String>,
    /// The row and the column of the text cursor, from one, if the app shows one.
    caret: Option<(u16, u16)>,
    /// Cells of a rule in each row, before what changes.
    rule: usize,
}

impl Stream {
    fn new(terminal: Emulated, height: u16, lag: Option<usize>, caret: Option<(u16, u16)>) -> Self {
        let mut inline = Inline::new(false, 30, terminal);
        inline.write(6);
        inline.set_rows(height);
        let mut stream = Self {
            inline,
            height,
            shown: Vec::new(),
            drawn: (0..3).map(|row| format!("{FOOTER}{}", footer_row(row, 3, COLUMNS))).collect(),
            lag,
            answers: VecDeque::new(),
            frame: 0,
            steps: vec![format!("{height} rows, answers after {lag:?} frames, caret {caret:?}")],
            caret,
            rule: 0,
        };
        for _ in 0..8 {
            stream.next();
        }
        stream
    }

    /// Takes what the app has written, and its answers to the way back.
    fn read(&mut self, bytes: &[u8]) {
        self.inline.screen.apply(bytes);
        let output = self.inline.terminal.take_output(usize::MAX).expect("output");
        self.inline.screen.apply(&output);
        for answer in std::mem::take(&mut self.inline.screen.answers) {
            if let Some(lag) = self.lag {
                self.answers.push_back((self.frame + lag, answer));
            }
        }
    }

    /// One frame and the line printed with it later.
    fn next(&mut self) {
        self.frame += 1;
        self.inline.terminal.pass_time_for_test(FRAME_MS);
        while let Some((_, answer)) = self.answers.pop_front_if(|(due, _)| *due <= self.frame) {
            for record in sytui_terminal::InputParser::new().feed(answer.as_bytes(), 1).events {
                self.inline.terminal.take_footer_size(&record);
            }
            self.read(b"");
        }
        self.inline.terminal.check_due_footer_size();
        self.read(b"");
        if !self.inline.terminal.footer_holds_frame() {
            self.draw();
        }
        if !self.inline.terminal.footer_holds_operation() {
            let line = self.inline.line("item");
            let cancel = AtomicBool::new(false);
            self.inline.terminal.write_above(&[line], &cancel).expect("write above");
            self.read(b"");
        }
        self.check();
    }

    /// Draws the rows as the engine does: all where their place may have changed, else the cells that differ.
    fn draw(&mut self) {
        let rule = "-".repeat(self.rule);
        let rows: Vec<String> = (0..self.height)
            .map(|row| {
                let mut text = format!("{FOOTER}reply {row} {rule}at {}", self.frame);
                text.truncate(usize::from(self.inline.width));
                text
            })
            .collect();
        let terminal = &self.inline.terminal;
        let whole = self.shown.len() != rows.len()
            || terminal.split_footer_needs_repaint()
            || terminal.footer_rows_may_have_moved();
        let mut frame = if whole { "\x1b[2J\x1b[H".to_owned() } else { String::new() };
        for (row, text) in rows.iter().enumerate() {
            let old = if whole { "" } else { self.shown[row].as_str() };
            for (column, character) in text.char_indices() {
                if !old[column.min(old.len())..].starts_with(character) {
                    write!(frame, "\x1b[{};{}H{character}", row + 1, column + 1).expect("text");
                }
            }
        }
        match self.caret {
            Some((row, column)) => {
                write!(frame, "\x1b[{row};{column}H\x1b[?25h").expect("text");
            }
            None => frame.push_str("\x1b[?25l"),
        }
        self.drawn.extend(rows.iter().cloned());
        self.shown = rows;
        let bytes = self.inline.terminal.frame_cells_or_wait(frame.as_bytes()).expect("footer");
        self.read(&bytes);
    }

    /// The pane is `rows` high, and the app hears of it after a while.
    fn change_height(&mut self, rows: u16) {
        self.steps.push(format!("{rows} rows at frame {}", self.frame));
        self.inline.screen.resize(COLUMNS, rows);
        for _ in 0..TOLD_AFTER {
            self.next();
        }
        self.inline.terminal.resize(COLUMNS, rows).expect("resize");
        self.read(b"");
    }

    /// Whether `row` is one the app has drawn. `WezTerm` wraps those: a piece of one is as good there.
    fn is_drawn(&self, row: &str) -> bool {
        self.drawn.contains(row)
            || (self.inline.screen.terminal == Emulated::WezTerm
                && self.drawn.iter().any(|drawn| drawn.contains(row)))
    }

    /// The window is `columns` wide, and the app hears of it a frame later.
    fn change_width(&mut self, columns: u16) {
        self.steps.push(format!("{columns} columns at frame {}", self.frame));
        self.inline.screen.resize(columns, ROWS);
        self.next();
        self.inline.terminal.resize(columns, ROWS).expect("resize");
        self.inline.width = columns;
        self.read(b"");
    }

    /// Every line is there, and every other row is one the app has drawn, whole.
    fn check(&self) {
        let text = self.inline.screen.text();
        let mixed: Vec<&String> = text
            .iter()
            .filter(|row| !row.is_empty())
            .filter(|row| !self.is_drawn(row) && !self.inline.written.contains(row))
            .collect();
        assert!(mixed.is_empty(), "{:#?}: {mixed:#?} in {text:#?}", self.steps);
        assert_eq!(names(&self.inline.screen), self.inline.written, "{:#?}", self.steps);
    }
}

/// A cell written into a row that has moved would leave text there that the app never showed.
#[test]
fn a_pane_of_another_height_than_told_shows_no_mixed_row() {
    for lag in [Some(0), Some(3), None] {
        for seed in 0..60 {
            let mut numbers = Numbers(seed);
            let height = numbers.between(2, 11);
            let row = Some(numbers.between(0, height)).filter(|&row| row < height);
            let caret = row.map(|row| (row + 1, 3));
            let mut stream = Stream::new(Emulated::Tmux, height, lag, caret);
            for _ in 0..4 {
                stream.change_height(numbers.between(4, 20));
                for _ in 0..numbers.between(0, 6) {
                    stream.next();
                }
            }
        }
    }
}

/// `WezTerm` moves a text cursor in an empty field up a row at each new width, and the app draws on until
/// it hears of that.
#[test]
fn a_wezterm_of_another_width_than_told_shows_no_mixed_row() {
    for lag in [Some(0), Some(3), None] {
        for seed in 0..60 {
            let mut numbers = Numbers(seed);
            let mut stream = Stream::new(Emulated::WezTerm, 3, lag, Some((3, 1)));
            stream.rule = 20;
            for _ in 0..4 {
                stream.change_width(numbers.between(20, 60));
                for _ in 0..numbers.between(0, 6) {
                    stream.next();
                }
            }
        }
    }
}

/// Each line and frame move the rows the pane has no room for into the scrollback once, as a program does
/// that clears its rows, prints and draws them again. Blank rows count as well.
#[test]
fn a_reply_that_streams_while_the_pane_is_too_short_leaves_its_rows_once_for_each_frame() {
    for height in [6, 9, 11] {
        for rows in [3, 5] {
            for caret in [None, Some((1, 3)), Some((3, 3))] {
                let mut stream = Stream::new(Emulated::Tmux, height, None, caret);
                stream.change_height(rows);
                let text = stream.inline.screen.text();
                let last = text.iter().rposition(|row| row.starts_with("item")).expect("a line");
                let first = text.iter().position(|row| row.starts_with("item")).expect("a line");
                let left = text[first..last].iter().filter(|row| !row.starts_with("item")).count();
                let no_room = usize::from(height - rows);
                assert!(left <= no_room * TOLD_AFTER, "{:?}: {left} in {text:#?}", stream.steps);
            }
        }
    }
}
