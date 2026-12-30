//! Every line written to the scrollback stays there once, in order, whatever the footer does.

use std::fmt::Write as _;
use std::sync::atomic::AtomicBool;

use sytui_terminal::{TerminalIoError, TerminalSize};

use super::super::bytes::PaintedRow;
use super::screen::{Emulated, Screen};
use super::{SplitFooterSettings, answer, footer_of};
use crate::terminal::{NativeTerminal, NativeTerminalBackend};

mod cuts;
mod random;
mod refusals;
mod resizes;

const COLUMNS: u16 = 40;
const ROWS: u16 = 12;
/// Every footer row starts with this, and no written line does.
const FOOTER: char = '~';

struct Inline {
    terminal: NativeTerminal,
    screen: Screen,
    written: Vec<String>,
    /// Rows and columns of the last painted frame.
    painted: u16,
    columns: u16,
    /// The columns the app lays out for.
    width: u16,
    /// A footer placed at the foot scrolls the screen up by its own height, so whatever was empty
    /// there stays blank above it: after how many written lines that happened.
    placements: Vec<usize>,
    anchor_cursor: bool,
    /// Blank rows may stay between written lines.
    gaps: bool,
    /// The screen column, from one, a shown caret is on.
    caret_column: u16,
}

impl Inline {
    /// A shell that printed `shell` lines, and then a footer of three rows.
    fn new(anchor_cursor: bool, shell: u16, terminal: Emulated) -> Self {
        let settings = SplitFooterSettings { rows: 3, anchor_cursor, ..Default::default() };
        let mut inline = Self {
            terminal: footer_of(COLUMNS, ROWS, settings),
            screen: Screen::new(COLUMNS, ROWS),
            written: Vec::new(),
            painted: 0,
            columns: COLUMNS,
            width: COLUMNS,
            placements: Vec::new(),
            anchor_cursor,
            gaps: false,
            caret_column: 3,
        };
        inline.screen.terminal = terminal;
        let version = match terminal {
            Emulated::Ghostty => "ghostty 1.2.3",
            Emulated::Kitty => "kitty(0.51.1)",
            Emulated::WezTerm => "WezTerm 20240203-110809-5046fc22",
            Emulated::Tmux => "tmux 3.8a",
            Emulated::XtermJs => "xterm.js(5.6.0)",
            Emulated::Xterm => "XTerm(390)",
        };
        answer(&mut inline.terminal, version);
        inline.shell("shell", shell);
        inline.place(3);
        inline
    }

    /// The first frame, or the first after the terminal was something else's.
    fn place(&mut self, rows: u16) {
        if !self.anchor_cursor {
            self.placements.push(self.written.len());
        }
        self.paint(rows, None);
    }

    fn line(&mut self, name: &str) -> String {
        let line = format!("{name} {:03}", self.written.len());
        self.written.push(line.clone());
        line
    }

    /// Lines printed by something that owns the terminal at the moment.
    fn shell(&mut self, name: &str, count: u16) {
        for _ in 0..count {
            let line = self.line(name);
            self.screen.apply(format!("{line}\r\n").as_bytes());
        }
    }

    fn drain(&mut self) {
        let output = self.terminal.take_output(usize::MAX).expect("output");
        self.screen.apply(&output);
    }

    fn write(&mut self, count: u16) {
        let lines: Vec<String> = (0..count).map(|_| self.line("item")).collect();
        self.terminal.write_above(&lines, &AtomicBool::new(false)).expect("write above");
        self.drain();
    }

    /// Lay `lines` out again over themselves, clearing the scrollback when they left the screen.
    fn rewrite(&mut self, lines: &[String]) {
        self.terminal.rewrite_above(lines, lines, 0, &AtomicBool::new(false)).expect("rewrite");
        let output = self.terminal.take_output(usize::MAX).expect("output");
        self.screen.apply(&output);
        if output.windows(4).any(|bytes| bytes == b"\x1b[3J") {
            self.written = lines.to_vec();
            self.placements.clear();
        }
    }

    fn assert_footer_at_the_foot(&self) {
        let visible = self.screen.visible();
        assert!(visible.last().is_some_and(|line| line.starts_with(FOOTER)), "{visible:#?}");
    }

    /// A complete frame of `rows` rows, with the caret on `caret` or hidden.
    fn paint(&mut self, rows: u16, caret: Option<u16>) {
        let bytes = self.frame(rows, caret);
        self.screen.apply(&bytes);
    }

    /// The bytes of a frame, not yet at the terminal.
    fn frame(&mut self, rows: u16, caret: Option<u16>) -> Vec<u8> {
        let mut frame = "\x1b[2J\x1b[H".to_owned();
        for row in 0..rows {
            write!(frame, "\x1b[{};1H{FOOTER}{}", row + 1, footer_row(row, rows, self.width))
                .expect("a string takes text");
        }
        match caret {
            Some(row) => write!(frame, "\x1b[{};{}H\x1b[?25h", row + 1, self.caret_column),
            None => write!(frame, "\x1b[?25l"),
        }
        .expect("a string takes text");
        self.painted = rows;
        self.columns = self.width;
        self.terminal.split_footer_frame(frame.as_bytes()).expect("split footer")
    }

    /// A frame of a footer drawn with pictures: no cell of it is written.
    fn paint_blank(&mut self, caret: Option<u16>) {
        let frame = caret.map_or("\x1b[2J\x1b[H\x1b[?25l".to_owned(), |row| {
            format!("\x1b[2J\x1b[H\x1b[{};{}H\x1b[?25h", row + 1, self.caret_column)
        });
        let bytes = self.terminal.split_footer_frame(frame.as_bytes()).expect("split footer");
        self.screen.apply(&bytes);
    }

    /// A frame of what changed, which says nothing about the caret.
    fn paint_changes(&mut self, frame: &str) {
        let bytes = self.terminal.split_footer_frame(frame.as_bytes()).expect("split footer");
        self.screen.apply(&bytes);
    }

    fn set_rows(&mut self, rows: u16) {
        self.terminal.set_footer_rows(rows, &AtomicBool::new(false)).expect("footer rows");
        self.drain();
    }

    /// The order of an app whose footer height follows its content: the new frame is committed,
    /// then the footer is sized for it, then it is painted in full.
    fn size(&mut self, rows: u16) {
        self.paint(rows, None);
        self.check();
        self.set_rows(rows);
        self.check();
        self.paint(rows, None);
        self.check();
        self.assert_one_footer();
    }

    /// The terminal changes size; the app has not heard of it yet.
    fn reshape(&mut self, columns: u16, rows: u16) {
        let NativeTerminalBackend::Injected { platform, .. } = &self.terminal.backend else {
            panic!("an injected terminal");
        };
        platform.set_size(TerminalSize::new(columns, rows)).expect("size");
        self.screen.resize(columns, rows);
    }

    fn resize(&mut self, columns: u16, rows: u16) {
        self.terminal.resize(columns, rows).expect("resize");
        self.screen.resize(columns, rows);
        self.width = columns;
        self.drain();
    }

    /// Every written line is there once, in order, with no blank line between two of them.
    fn check(&self) {
        if self.gaps {
            assert_eq!(names(&self.screen), self.written, "screen: {:#?}", self.screen.visible());
            return;
        }
        let mut kept: Vec<String> =
            self.screen.text().into_iter().filter(|line| !line.starts_with(FOOTER)).collect();
        for &after in &self.placements {
            let Some(last) = after.checked_sub(1).map(|index| &self.written[index]) else {
                continue;
            };
            if let Some(start) = kept.iter().position(|line| line == last) {
                while kept.get(start + 1).is_some_and(String::is_empty) {
                    kept.remove(start + 1);
                }
            }
        }
        let first = kept.iter().position(|line| !line.is_empty()).unwrap_or(kept.len());
        let end = kept.iter().rposition(|line| !line.is_empty()).map_or(first, |last| last + 1);
        assert_eq!(kept[first..end], self.written, "screen: {:#?}", self.screen.visible());
    }

    /// No screen row holds a footer row other than the current footer's. On a terminal that gives
    /// lines back no line at all does, unless the rewrap made the footer taller than the screen.
    fn assert_no_stale_footer(&self, overflowed: bool) {
        self.assert_one_footer();
        if self.screen.terminal == Emulated::Kitty && !overflowed {
            let all = self.screen.text();
            let rows = all.iter().filter(|line| line.starts_with(FOOTER)).count();
            let height = self.terminal.footer_region().expect("split footer").0.min(self.painted);
            assert_eq!(rows, usize::from(height), "all lines: {all:#?}");
        }
    }

    /// The screen shows the rows of the last frame, once, as far as the screen holds them.
    fn assert_one_footer(&self) {
        let visible = self.screen.visible();
        let shown: Vec<&str> =
            visible.iter().filter_map(|line| line.strip_prefix(FOOTER)).collect();
        let height = self.terminal.footer_region().expect("split footer").0.min(self.painted);
        let expected: Vec<String> =
            (0..height).map(|row| footer_row(row, self.painted, self.columns)).collect();
        assert_eq!(shown, expected, "screen: {visible:#?}");
    }
}

/// The names of the written lines on the screen and in its scrollback. A line can follow a wrapped
/// row of an old footer, so they are found wherever they are.
fn names(screen: &Screen) -> Vec<String> {
    let mut text = screen.text().join("\n");
    for name in ["shell", "item", "after"] {
        text = text.replace(name, &format!("\n{name}"));
    }
    let starts =
        |line: &&str| ["shell ", "item ", "after "].iter().any(|name| line.starts_with(name));
    text.lines()
        .filter(starts)
        .map(|line| line[..line.len().min(line.find(' ').unwrap_or(0) + 4)].to_owned())
        .collect()
}

/// A footer row as wide as the screen, its first column left to the marker.
fn footer_row(row: u16, rows: u16, columns: u16) -> String {
    let mut text = format!("row {row} of {rows} ");
    while text.len() + 1 < usize::from(columns) {
        text.push('-');
    }
    text
}

/// Where the cursor is when the app starts: on the first, a middle and the last row.
const STARTS: [u16; 3] = [0, 5, 30];
const ANCHORS: [bool; 2] = [false, true];

/// The terminals known to wrap every row, so that no footer row has to be left behind.
const TERMINALS: [Emulated; 4] =
    [Emulated::Ghostty, Emulated::Kitty, Emulated::WezTerm, Emulated::Tmux];

fn each(test: impl Fn(&mut Inline)) {
    for terminal in TERMINALS {
        for anchor_cursor in ANCHORS {
            for shell in STARTS {
                eprintln!("{terminal:?}, anchor_cursor {anchor_cursor}, {shell} shell lines");
                test(&mut Inline::new(anchor_cursor, shell, terminal));
            }
        }
    }
}

#[test]
fn a_caret_in_the_first_column_keeps_every_line_through_a_change_of_width() {
    each(|inline| {
        inline.caret_column = 1;
        inline.write(6);
        for columns in [30, 20, COLUMNS] {
            for row in [0, 2] {
                inline.paint(3, Some(row));
                inline.resize(columns, ROWS);
                inline.paint(3, Some(row));
                inline.check();
            }
        }
    });
}

#[test]
fn a_shorter_screen_leaves_no_footer_row_above_the_footer() {
    for caret in [None, Some(0), Some(1)] {
        each(|inline| {
            inline.write(12);
            inline.paint(3, caret);
            inline.resize(COLUMNS, ROWS - 4);
            inline.paint(3, caret);
            inline.check();
            // A terminal that is not known to leave the cursor behind may keep a footer row.
            if caret.is_none() || inline.screen.terminal == Emulated::Kitty {
                inline.assert_one_footer();
            }
        });
    }
}

#[test]
fn a_shorter_screen_keeps_every_line_above_a_footer_of_pictures() {
    for caret in [None, Some(0), Some(1), Some(2)] {
        each(|inline| {
            inline.write(12);
            inline.paint_blank(caret);
            for rows in [ROWS - 4, ROWS, ROWS - 1] {
                inline.resize(COLUMNS, rows);
                inline.write(1);
                inline.paint_blank(caret);
                // Under a caret that Kitty left behind, a blank row of the footer may stay.
                let mut kept = inline.screen.text();
                kept.retain(|line| !line.trim().is_empty());
                assert_eq!(kept, inline.written);
            }
        });
    }
}

#[test]
fn output_a_screen_reads_after_it_became_shorter_keeps_every_line() {
    // tmux drops rows of the footer below a caret then, and what comes late misses its place.
    for terminal in [Emulated::Ghostty, Emulated::WezTerm] {
        for caret in [None, Some(0), Some(1), Some(2)] {
            print_on_a_screen_that_became_shorter(terminal, caret).check();
        }
    }
    for caret in [None, Some(2)] {
        print_on_a_screen_that_became_shorter(Emulated::Kitty, caret).check();
    }
    // Kitty moves the footer up from under a caret above its last row: rows of it stay.
    for caret in [Some(0), Some(1)] {
        let inline = print_on_a_screen_that_became_shorter(Emulated::Kitty, caret);
        assert_eq!(names(&inline.screen), inline.written);
    }
}

fn print_on_a_screen_that_became_shorter(terminal: Emulated, caret: Option<u16>) -> Inline {
    let mut inline = Inline::new(false, 30, terminal);
    inline.write(6);
    inline.paint_blank(caret);
    let lines = [inline.line("item"), inline.line("item")];
    inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect("write above");
    let on_the_way = inline.terminal.take_output(usize::MAX).expect("output");
    inline.screen.resize(COLUMNS, 8);
    inline.screen.apply(&on_the_way);
    inline.terminal.resize(COLUMNS, 8).expect("resize");
    inline.write(1);
    inline.paint_blank(caret);
    inline
}

/// tmux tells of a resize a quarter of a second late, and the footer of a long reply is drawn many
/// times until then.
#[test]
fn a_footer_drawn_on_a_shorter_screen_than_told_leaves_no_copy_in_the_scrollback() {
    for terminal in [Emulated::Tmux, Emulated::Xterm] {
        for caret in [None, Some(8), Some(6)] {
            let mut inline = Inline::new(false, 30, terminal);
            inline.write(6);
            inline.set_rows(10);
            inline.paint(10, caret);
            for rows in [6, 20, 8, ROWS] {
                inline.screen.resize(COLUMNS, rows);
                for _ in 0..5 {
                    inline.paint(10, caret);
                    inline.paint_changes("\x1b[2;1H~changed\x1b[6;1H~changed");
                }
            }
            inline.terminal.resize(COLUMNS, ROWS).expect("resize");
            inline.paint(10, caret);
            let all = inline.screen.text();
            let rows = all.iter().filter(|line| line.starts_with(FOOTER)).count();
            assert_eq!(rows, 10, "{terminal:?}, caret {caret:?}: {all:#?}");
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?}, caret {caret:?}");
        }
    }
}

#[test]
fn a_footer_as_tall_as_every_screen_leaves_no_copy_when_the_height_changes() {
    for caret in [None, Some(8), Some(6)] {
        let mut inline = Inline::new(false, 30, Emulated::Tmux);
        inline.write(6);
        inline.set_rows(10);
        inline.paint(10, caret);
        for rows in [6, 20, 8, 5, ROWS] {
            inline.screen.resize(COLUMNS, rows);
            inline.paint(10, caret);
            inline.terminal.resize(COLUMNS, rows).expect("resize");
            let shown = rows.min(10);
            inline.paint(shown, caret.map(|row| row.min(shown - 1)));
            inline.paint(shown, None);
        }
        let all = inline.screen.text();
        let rows = all.iter().filter(|line| line.starts_with(FOOTER)).count();
        assert_eq!(rows, 10, "caret {caret:?}: {all:#?}");
        assert_eq!(names(&inline.screen), inline.written, "caret {caret:?}");
    }
}

#[test]
fn heights_the_app_hears_of_too_late_lose_no_line() {
    each(|inline| {
        inline.write(10);
        inline.paint(3, None);
        for rows in [24, 40, 20, 30] {
            inline.screen.resize(COLUMNS, rows);
            inline.write(4);
        }
        inline.terminal.resize(COLUMNS, 30).expect("resize");
        inline.drain();
        inline.paint(3, None);
        assert_eq!(names(&inline.screen), inline.written);
    });
}

#[test]
fn the_caret_stays_in_its_field_while_lines_are_written_above() {
    each(|inline| {
        for row in [0, 1, 2] {
            inline.write(4);
            inline.paint(3, Some(row));
            inline.paint_changes("");
            inline.write(2);
            inline.paint_changes(&format!("\x1b[3;1H{FOOTER}"));
            let (at, column) = inline.screen.cursor();
            assert_eq!(column + 1, usize::from(inline.caret_column));
            let shown = &inline.screen.visible()[at];
            assert!(shown.starts_with(&format!("{FOOTER}row {row} ")), "on {shown:?}");
        }
    });
}

#[test]
fn output_and_a_change_of_width_before_the_next_frame_keep_every_line() {
    each(|inline| {
        inline.write(6);
        inline.paint(3, Some(1));
        inline.write(1);
        inline.resize(30, ROWS);
        inline.paint(3, None);
        inline.check();
        inline.set_rows(5);
        inline.resize(20, ROWS);
        inline.paint(5, None);
        inline.check();
    });
}

#[test]
fn growing_and_shrinking_keeps_every_line() {
    each(|inline| {
        inline.write(1);
        inline.size(10);
        inline.size(3);
        inline.write(1);
        inline.check();
    });
}

#[test]
fn a_footer_as_tall_as_the_screen_or_taller_keeps_every_line() {
    for height in [ROWS - 1, ROWS, ROWS + 9] {
        each(|inline| {
            inline.write(6);
            inline.size(height);
            inline.write(2);
            inline.paint(height, None);
            inline.check();
            inline.size(3);
            inline.write(1);
            inline.check();
        });
    }
}

#[test]
fn a_footer_of_one_row_grows_without_covering_a_line() {
    each(|inline| {
        inline.size(1);
        inline.write(2);
        inline.size(8);
        inline.write(2);
        inline.check();
    });
}

#[test]
fn several_growths_and_items_in_one_frame_keep_every_line() {
    each(|inline| {
        inline.write(2);
        inline.paint(12, None);
        inline.set_rows(6);
        inline.write(3);
        inline.set_rows(12);
        inline.write(14);
        inline.set_rows(2);
        inline.set_rows(9);
        inline.write(1);
        inline.paint(9, None);
        inline.check();
        inline.assert_one_footer();
    });
}

#[test]
fn output_written_while_the_footer_grows_keeps_every_line() {
    each(|inline| {
        inline.write(3);
        inline.paint(10, None);
        inline.write(2);
        inline.set_rows(10);
        inline.write(2);
        inline.paint(10, None);
        inline.check();
        inline.assert_one_footer();
    });
}

const SIZES: [(u16, u16); 5] = [(30, ROWS), (15, ROWS), (60, ROWS), (COLUMNS, 9), (COLUMNS, 20)];

/// Rows of the footer left behind show up as footer rows beside the current ones.
#[test]
fn resizing_a_tall_footer_keeps_every_line() {
    for (columns, rows) in SIZES {
        for caret in [None, Some(5)] {
            eprintln!("to {columns}x{rows}, caret {caret:?}");
            // Eight full-width rows rewrapped narrower: two or three screen rows each.
            let overflowed = 8 * COLUMNS.div_ceil(columns) > rows;
            let overflowed_back = 8 * columns.div_ceil(COLUMNS) > ROWS;
            each(|inline| {
                // How many rows below a caret tmux dropped is not known, so the blank ones may be
                // more than are taken up again. Kitty adds blank ones where it gets taller.
                inline.gaps = match inline.screen.terminal {
                    Emulated::Tmux => caret.is_some(),
                    Emulated::Kitty => rows != ROWS,
                    _ => false,
                };
                inline.write(6);
                inline.size(8);
                inline.paint(8, caret);
                inline.resize(columns, rows);
                inline.paint(8, caret);
                inline.check();
                // Kitty leaves a mid-footer caret behind on a shorter screen. Where a footer
                // that started under the cursor stands is not known, so nothing above the row
                // the cursor is on can be erased for it, and a footer row may stay.
                let left = inline.screen.terminal == Emulated::Kitty
                    && caret.is_some()
                    && inline.anchor_cursor
                    && rows != ROWS;
                if !left {
                    inline.assert_no_stale_footer(overflowed);
                }
                inline.resize(COLUMNS, ROWS);
                inline.paint(8, caret);
                inline.check();
                if left || overflowed || overflowed_back {
                    // A row left behind stays, and widening brings the terminal's own copies of
                    // footer rows back on screen.
                    inline.set_rows(3);
                    inline.paint(3, None);
                } else {
                    inline.assert_no_stale_footer(false);
                    inline.write(1);
                    inline.size(3);
                }
                inline.write(14);
                inline.check();
            });
        }
    }
}

#[test]
fn a_frame_drawn_before_the_app_hears_of_a_new_size_leaves_no_footer_rows() {
    each(|inline| {
        inline.write(2);
        inline.size(8);
        inline.reshape(30, ROWS);
        inline.paint(8, None);
        inline.check();
        inline.resize(30, ROWS);
        inline.paint(8, None);
        inline.check();
        // Eight rows rewrapped to sixteen on twelve.
        inline.assert_no_stale_footer(true);
    });
}

#[test]
fn a_footer_that_still_fits_after_a_rewrap_leaves_no_row_behind() {
    each(|inline| {
        inline.write(6);
        inline.size(4);
        inline.reshape(30, ROWS);
        inline.paint(4, None);
        inline.resize(30, ROWS);
        inline.paint(4, None);
        inline.check();
        inline.assert_no_stale_footer(false);
        inline.resize(COLUMNS, ROWS);
        inline.paint(4, None);
        inline.check();
        inline.assert_no_stale_footer(false);
    });
}

#[test]
fn suspending_and_resuming_a_tall_footer_keeps_every_line() {
    for height in [8, ROWS] {
        each(|inline| {
            inline.write(4);
            inline.size(height);
            inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
            inline.drain();
            inline.shell("meanwhile", 3);
            inline.terminal.resume().expect("resume");
            inline.place(height);
            inline.check();
            inline.write(2);
            // The suspended footer's copy stays on screen.
            inline.set_rows(3);
            inline.paint(3, None);
            inline.check();
        });
    }
}

#[test]
fn leaving_a_tall_footer_keeps_every_line() {
    for height in [8, ROWS] {
        each(|inline| {
            inline.write(4);
            inline.size(height);
            inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
            inline.drain();
            inline.shell("after", 2);
            inline.check();
        });
    }
}

#[test]
fn leaving_after_a_shrink_puts_what_follows_right_after_the_written_lines() {
    for clear_on_exit in [false, true] {
        each(|inline| {
            inline.write(4);
            inline.size(8);
            inline.size(3);
            inline.terminal.split_footer.as_mut().expect("footer").settings.clear_on_exit =
                clear_on_exit;
            inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
            inline.drain();
            inline.shell("after", 2);
            inline.check();
        });
    }
}

/// Rows an app lays out again after a width change are not looked for above other output.
#[test]
fn a_rewrite_after_resuming_leaves_the_scrollback_alone() {
    each(|inline| {
        inline.write(2);
        let replaced = inline.written[inline.written.len() - 2..].to_vec();
        inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
        inline.drain();
        inline.shell("meanwhile", 2);
        inline.terminal.resume().expect("resume");
        inline.place(3);
        inline
            .terminal
            .rewrite_above(&replaced, &replaced, 0, &AtomicBool::new(false))
            .expect("rewrite");
        inline.drain();
        inline.paint(3, None);
        inline.check();
    });
}

/// An app in rebuild mode paints at the new width before it lays its written rows out again.
#[test]
fn a_rewrite_after_the_frame_at_a_new_width_leaves_every_line_once() {
    // Enough lines that some have left the screen, and few enough that all stay on it.
    for (count, to) in [(3, 20), (3, 60), (9, 20), (9, 60), (14, 20), (14, 60)] {
        each(|inline| {
            inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
            inline.write(count);
            for columns in [to, COLUMNS, to] {
                inline.resize(columns, ROWS);
                inline.paint(3, None);
                let replaced = inline.written[inline.written.len() - usize::from(count)..].to_vec();
                inline.rewrite(&replaced);
                inline.paint(3, None);
                inline.check();
                inline.assert_one_footer();
                if !inline.anchor_cursor {
                    inline.assert_footer_at_the_foot();
                }
            }
        });
    }
}

/// Bytes written for the old width can reach a terminal that has already narrowed.
#[test]
fn a_frame_on_its_way_while_the_terminal_narrows_scrolls_nothing() {
    each(|inline| {
        inline.write(2);
        inline.size(8);
        let frame = inline.frame(8, None);
        inline.reshape(30, ROWS);
        let scrolled = inline.screen.scrolled();
        inline.screen.apply(&frame);
        assert_eq!(inline.screen.scrolled(), scrolled, "{:#?}", inline.screen.visible());
        inline.resize(30, ROWS);
        inline.paint(8, None);
        inline.check();
    });
}

/// Words hidden under pictures take the cells their `w=` states, text at twice the size those of
/// both, and a block that states none those of its text.
#[test]
fn a_footer_of_sized_text_keeps_every_line_when_the_terminal_narrows() {
    for (row, columns) in [
        ("~words ", 7),
        ("\x1b]66;w=7;~words\x1b\\", 7),
        ("\x1b]66;s=2:w=2;~w\x1b\\", 4),
        ("\x1b]66;s=1;~word\x1b\\", 5),
    ] {
        for shell in STARTS {
            let mut inline = Inline::new(false, shell, Emulated::Kitty);
            inline.write(4);
            let frame = format!("\x1b[2J\x1b[H\x1b[1;1H{row}\x1b[2;1H{row}\x1b[3;1H{row}\x1b[?25l");
            inline.paint_changes(&frame);
            let painted = &inline.terminal.split_footer.as_ref().expect("footer").painted;
            let widths: Vec<u16> = painted.iter().map(PaintedRow::written).collect();
            assert_eq!(widths, [columns; 3], "{row:?}");
            inline.check();
            inline.resize(30, ROWS);
            inline.paint(3, None);
            inline.check();
        }
    }
}

/// A field whose caret was a picture loses the focus: the frame hides the cursor once more, though
/// it was hidden all along. The footer then has no caret, and a resize finds the rows above it as
/// it does after a caret of the terminal.
#[test]
fn a_footer_whose_picture_caret_left_still_knows_the_rows_above_it() {
    let mut inline = Inline::new(false, 5, Emulated::Kitty);
    inline.write(3);
    inline.paint(3, None);
    inline.paint_changes("\x1b[?2026h\x1b[0m\x1b[1;3H\x1b[?2026l");
    assert!(inline.terminal.split_footer.as_ref().expect("footer").caret.is_some());
    inline.paint_changes("\x1b[?2026h\x1b[0m\x1b[?25l\x1b[0 q\x1b[?2026l");
    inline.resize(60, 8);
    inline.paint(3, None);
    let footer = inline.terminal.split_footer.as_ref().expect("footer");
    assert!(footer.caret.is_none());
    assert!(!matches!(footer.above, super::super::Above::Unknown), "{:?}", footer.above);
}

/// The first rows of the footer are blank, so its frame goes from the clear to a cursor address.
#[test]
fn a_footer_with_blank_first_rows_erases_no_written_line() {
    each(|inline| {
        inline.write(12);
        for rows in [4_u16, 10] {
            inline.set_rows(rows);
            let frame =
                format!("\x1b[2J\x1b[H\x1b[{rows};1H\x1b[0;39;48;2;47;47;53m{FOOTER}input\x1b[0m");
            inline.paint_changes(&frame);
            inline.write(1);
            inline.paint_changes(&frame);
            inline.check();
        }
    });
}

/// A child process that has the app's error stream writes a line while the caret is on the footer's
/// first row.
#[test]
fn the_footer_is_whole_again_once_the_row_another_program_wrote_over_is_drawn() {
    for terminal in [Emulated::Ghostty, Emulated::Kitty, Emulated::WezTerm] {
        let mut inline = Inline::new(false, 0, terminal);
        inline.write(12);
        inline.paint(3, Some(0));
        inline.screen.apply(b"warning\r\n");
        for row in [2, 0] {
            let text = footer_row(row, 3, COLUMNS);
            inline.paint_changes(&format!("\x1b[{};1H{FOOTER}{text}", row + 1));
        }
        inline.assert_one_footer();
        inline.check();
    }
}
