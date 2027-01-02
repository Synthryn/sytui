//! An app that lays its written lines out again at each new width it hears of, in a terminal whose height
//! changed in between without a word.

use super::*;

#[derive(Clone, Copy, Debug)]
enum Step {
    /// The app hears of this size.
    Told(u16, u16),
    /// The screen has this height, and the app does not hear of it.
    Untold(u16),
    /// A line with so many more characters than its name.
    Print(usize),
    /// The footer has another height.
    Footer(u16),
    /// A complete frame, with the caret in this row and column or hidden.
    Frame(Option<(u16, u16)>),
    /// The last lines are laid out again, as many as this.
    Rebuild(usize),
}
use Step::{Footer, Frame, Print, Rebuild, Told, Untold};

/// Takes `steps` in `terminal`, with the footer right below the lines if `anchored`, and returns each printed line with how often it is there.
fn run(terminal: Emulated, anchored: bool, steps: &[Step]) -> Vec<(String, usize)> {
    let mut inline = Inline::new(anchored, 0, terminal);
    inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
    let mut lines: Vec<String> = Vec::new();
    for &step in steps {
        match step {
            Told(columns, rows) => inline.resize(columns, rows),
            Untold(rows) => {
                let (columns, _) = inline.screen.size();
                inline.screen.resize(columns, rows);
            }
            Print(more) => {
                let line = format!("item {:03} {}", lines.len(), "x".repeat(more));
                let print = std::slice::from_ref(&line);
                inline.ask_first();
                inline.terminal.write_above(print, &AtomicBool::new(false)).expect("print");
                inline.drain();
                lines.push(line);
            }
            Footer(rows) => inline.set_rows(rows),
            Frame(caret) => {
                let caret = caret.map_or("\x1b[?25l".to_owned(), |(row, column)| {
                    format!("\x1b[{};{}H\x1b[?25h", row + 1, column + 1)
                });
                inline.paint_changes(&format!("\x1b[2J\x1b[H{caret}"));
            }
            Rebuild(count) => {
                let replaced = lines[lines.len() - count..].to_vec();
                inline.rewrite(&replaced);
            }
        }
    }
    let shown = inline.screen.text().join("\n");
    lines.into_iter().map(|line| (line.clone(), shown.matches(&line[..8]).count())).collect()
}

fn leaves_each_line_once(terminal: Emulated, anchored: bool, forms: &[&[Step]]) {
    for steps in forms {
        let lines = run(terminal, anchored, steps);
        assert!(lines.iter().all(|(_, count)| *count == 1), "{terminal:?} {steps:?}: {lines:#?}");
    }
}

/// Kitty gives no lines back when it gets taller. Its footer then has blank rows below it, and the cursor
/// shows where it is.
#[test]
fn a_kitty_that_got_taller_without_a_word_keeps_each_line_once() {
    leaves_each_line_once(
        Emulated::Kitty,
        false,
        &[
            &[
                Print(0),
                Untold(13),
                Frame(Some((1, 0))),
                Frame(None),
                Told(39, 12),
                Frame(None),
                Rebuild(1),
            ],
            &[
                Print(0),
                Untold(13),
                Frame(Some((0, 0))),
                Frame(None),
                Told(39, 12),
                Frame(None),
                Rebuild(1),
            ],
            &[
                Print(0),
                Told(19, 9),
                Frame(None),
                Rebuild(1),
                Untold(12),
                Frame(Some((0, 6))),
                Frame(None),
                Told(40, 12),
                Frame(None),
                Rebuild(1),
            ],
        ],
    );
}

/// Kitty moves the footer up when it gets shorter and leaves the cursor on its screen row, which is a lower
/// one of the footer then.
#[test]
fn a_kitty_that_got_shorter_without_a_word_keeps_each_line_once() {
    leaves_each_line_once(
        Emulated::Kitty,
        false,
        &[
            &[Untold(13), Frame(Some((1, 0))), Print(0), Told(41, 12), Frame(None), Rebuild(1)],
            &[
                Told(44, 12),
                Frame(None),
                Rebuild(0),
                Frame(Some((0, 0))),
                Untold(13),
                Print(0),
                Told(45, 12),
                Frame(None),
                Rebuild(1),
            ],
            &[
                Print(0),
                Told(37, 13),
                Frame(None),
                Rebuild(1),
                Frame(Some((0, 0))),
                Untold(12),
                Frame(None),
                Told(40, 12),
                Frame(None),
                Rebuild(1),
            ],
        ],
    );
}

/// A wider Kitty puts a line that reached over the top of the screen into the scrollback as a whole, and the
/// rows a smaller footer left blank were no room for one.
#[test]
fn a_line_a_wider_kitty_joined_in_the_scrollback_is_there_once() {
    leaves_each_line_once(
        Emulated::Kitty,
        false,
        &[
            &[
                Print(36),
                Told(22, 10),
                Frame(None),
                Rebuild(1),
                Footer(8),
                Footer(1),
                Told(40, 12),
                Frame(None),
                Rebuild(1),
            ],
            &[
                Told(24, 9),
                Frame(None),
                Rebuild(0),
                Print(16),
                Print(16),
                Print(0),
                Print(16),
                Told(24, 12),
                Frame(None),
                Told(40, 12),
                Frame(None),
                Rebuild(4),
            ],
            &[Print(32), Print(0), Print(0), Footer(9), Told(39, 12), Frame(None), Rebuild(1)],
        ],
    );
}

/// `WezTerm` has rows of the scrollback above the footer when it gets taller. A print that went to the foot
/// of the screen would leave as many blank ones under the lines, which nobody has counted.
#[test]
fn a_print_in_a_wezterm_that_got_taller_without_a_word_stays_by_the_footer() {
    leaves_each_line_once(
        Emulated::WezTerm,
        false,
        &[
            &[Footer(1), Untold(16), Print(0), Told(41, 12), Frame(None), Rebuild(1)],
            &[
                Told(47, 12),
                Frame(None),
                Rebuild(0),
                Untold(14),
                Print(0),
                Told(40, 12),
                Frame(None),
                Rebuild(1),
            ],
        ],
    );
}

/// Blank rows above the footer leave a screen that gets too short for them, and are back when it is taller
/// again. They are between the lines and the footer then.
#[test]
fn blank_rows_a_shorter_wezterm_hid_are_no_lines() {
    leaves_each_line_once(
        Emulated::WezTerm,
        false,
        &[
            &[Print(0), Told(39, 12), Frame(None), Told(40, 5), Print(0), Told(40, 12), Rebuild(2)],
            &[
                Print(0),
                Told(41, 8),
                Frame(None),
                Rebuild(1),
                Told(21, 19),
                Frame(None),
                Rebuild(1),
                Told(21, 12),
                Frame(None),
                Told(40, 13),
                Frame(None),
                Rebuild(1),
            ],
        ],
    );
}

/// The rows a narrower `WezTerm` has wrapped the footer to are free once it is drawn anew. A line printed in
/// that same write stands above them, so that the next ones take them.
#[test]
fn a_print_that_finds_wezterm_narrower_leaves_no_blank_rows_above_its_line() {
    // Without a caret, and with one in an empty field, which `WezTerm` moves up.
    for (columns, caret) in [(30, None), (25, None), (30, Some(2)), (25, Some(2))] {
        let mut inline = Inline::new(false, 0, Emulated::WezTerm);
        inline.caret_column = 1;
        inline.write(2);
        inline.paint(3, caret);
        for at in [columns, COLUMNS, columns] {
            inline.resize(at, ROWS);
            inline.write(1);
            inline.paint(3, caret);
            inline.write(4);
            inline.paint(3, caret);
            inline.check();
            inline.assert_no_stale_footer(false);
        }
    }
}

/// The free rows are still known when the terminal gets wider before the next line.
#[test]
fn a_print_that_finds_wezterm_wider_takes_the_rows_a_frame_has_freed() {
    for (columns, caret) in [(30, None), (25, None), (30, Some(2)), (25, Some(2))] {
        let mut inline = Inline::new(false, 0, Emulated::WezTerm);
        inline.caret_column = 1;
        inline.write(30);
        inline.paint(3, caret);
        for _ in 0..3 {
            inline.resize(columns, ROWS);
            inline.paint(3, caret);
            inline.resize(COLUMNS, ROWS);
            inline.write(4);
            inline.paint(3, caret);
            inline.check();
            inline.assert_no_stale_footer(false);
        }
    }
}

/// The same for rows a print has freed, whether the footer is drawn again before the next line or not, and
/// also where the app hears of the next size before the answers about that print.
#[test]
fn a_print_that_finds_wezterm_wider_takes_the_rows_a_print_has_freed() {
    for (columns, caret) in [(30, None), (25, None), (30, Some(2)), (25, Some(2))] {
        for (drawn, late) in [(false, false), (true, false), (false, true), (true, true)] {
            let mut inline = Inline::new(false, 0, Emulated::WezTerm);
            inline.paint(3, caret);
            for _ in 0..3 {
                inline.resize(columns, ROWS);
                if late {
                    let line = inline.line("item");
                    inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("print");
                    let output = inline.terminal.take_output(usize::MAX).expect("output");
                    inline.screen.apply(&output);
                    inline.screen.resize(COLUMNS, ROWS);
                    inline.terminal.resize(COLUMNS, ROWS).expect("resize");
                    inline.width = COLUMNS;
                    inline.answer_sizes();
                } else {
                    inline.write(1);
                    inline.resize(COLUMNS, ROWS);
                }
                if drawn {
                    inline.paint(3, caret);
                }
                inline.write(4);
                inline.paint(3, caret);
                inline.check();
                inline.assert_no_stale_footer(false);
            }
        }
    }
}

/// An app that lays its lines out again does so too with the text cursor in an empty field, which `WezTerm`
/// moves up at each new width.
#[test]
fn lines_are_laid_out_again_in_wezterm_with_a_caret_in_an_empty_field() {
    for before in [3, 30] {
        for columns in [30, 25] {
            let mut inline = Inline::new(false, 0, Emulated::WezTerm);
            inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
            inline.caret_column = 1;
            inline.write(before);
            inline.paint(3, Some(2));
            for at in [columns, COLUMNS] {
                inline.resize(at, ROWS);
                let old = inline.written.clone();
                let new: Vec<String> =
                    old.iter().map(|line| format!("{} at {at}", &line[..8])).collect();
                let cancel = AtomicBool::new(false);
                inline.terminal.rewrite_above(&old, &new, 0, &cancel).expect("rewrite");
                inline.drain();
                inline.paint(3, Some(2));
                inline.written = new;
                let text = inline.screen.text();
                let shown: Vec<_> = text.iter().filter(|line| line.starts_with("item")).collect();
                assert_eq!(shown, inline.written.iter().collect::<Vec<_>>(), "{before} {at}");
                inline.assert_one_footer();
            }
        }
    }
}

/// The same in a narrower Ghostty, for one line and for more than the free rows take.
#[test]
fn a_print_that_finds_ghostty_narrower_leaves_no_blank_rows_above_its_lines() {
    for columns in [30, 25] {
        for caret in [None, Some(2)] {
            for count in [1, 3, 8] {
                let mut inline = Inline::new(false, 0, Emulated::Ghostty);
                inline.write(30);
                inline.paint(3, caret);
                for at in [columns, COLUMNS, columns] {
                    inline.resize(at, ROWS);
                    inline.write(count);
                    inline.paint(3, caret);
                    inline.write(4);
                    inline.paint(3, caret);
                    inline.check();
                    inline.assert_no_stale_footer(false);
                }
            }
        }
    }
}

/// A Ghostty that gets taller takes its scrollback back, and has blank rows below where that is not enough. The
/// first lines printed on it come right below the older ones, and those after them take the blank rows.
#[test]
fn a_print_that_finds_ghostty_taller_leaves_no_blank_rows_above_its_lines() {
    for count in [1, 3, 9] {
        let mut inline = Inline::new(false, 0, Emulated::Ghostty);
        inline.set_rows(6);
        inline.paint(6, None);
        inline.resize(COLUMNS, 6);
        inline.paint(6, None);
        inline.write(1);
        inline.paint(6, None);
        inline.resize(COLUMNS, 24);
        inline.write(count);
        inline.paint(6, None);
        inline.write(9);
        inline.paint(6, None);
        inline.check();
        inline.assert_one_footer();
    }
}

/// Without lines to take back the taller screen has blank rows, which are not to end up between the lines
/// when it gets short again.
#[test]
fn a_ghostty_that_is_short_again_after_a_print_has_no_blank_rows_in_its_scrollback() {
    for told in [false, true] {
        for count in [1, 3] {
            let mut inline = Inline::new(false, 0, Emulated::Ghostty);
            inline.grow(8);
            inline.resize(COLUMNS, 8);
            inline.paint(8, None);
            inline.resize(COLUMNS, 24);
            inline.write(count);
            inline.paint(8, None);
            if told {
                inline.resize(COLUMNS, 8);
            } else {
                inline.screen.resize(COLUMNS, 8);
            }
            inline.write(9);
            inline.resize(COLUMNS, 8);
            inline.paint(8, None);
            inline.check();
            inline.assert_one_footer();
        }
    }
}

/// Frames a screen reads that has become too short for the footer scroll none of its rows into the
/// scrollback: only those are there that the terminal put there itself.
#[test]
fn frames_on_a_screen_too_short_for_the_footer_leave_no_copies() {
    for terminal in [Emulated::WezTerm, Emulated::Kitty] {
        for caret in [None, Some(7)] {
            let mut inline = Inline::new(false, 0, terminal);
            inline.write(2);
            inline.grow(8);
            inline.paint(8, caret);
            inline.screen.resize(COLUMNS, 5);
            let before = inline.screen.text().len();
            for _ in 0..5 {
                let frame = inline.frame(8, caret);
                inline.read(&frame);
            }
            let text = inline.screen.text();
            assert_eq!(text.len(), before, "{terminal:?} {caret:?} {text:#?}");
        }
    }
}

/// A `WezTerm` too short for the rows it wrapped the footer to has the first of them in its scrollback, and the
/// row at the top of the screen goes on from there. A line printed there would be a part of that row.
#[test]
fn a_line_printed_below_a_wrapped_footer_in_the_scrollback_is_there_once() {
    leaves_each_line_once(
        Emulated::WezTerm,
        false,
        &[&[
            Told(13, 11),
            Frame(None),
            Rebuild(0),
            Print(19),
            Told(40, 12),
            Frame(None),
            Rebuild(1),
        ]],
    );
}

/// A wider `WezTerm` joins the lines above the footer too, which is further up then than the foot.
#[test]
fn a_footer_a_wider_wezterm_moved_up_is_not_at_the_foot() {
    leaves_each_line_once(
        Emulated::WezTerm,
        true,
        &[&[
            Print(28),
            Print(40),
            Told(12, 12),
            Frame(None),
            Rebuild(2),
            Told(40, 12),
            Frame(None),
            Rebuild(1),
            Frame(Some((0, 0))),
            Frame(None),
            Told(39, 12),
            Frame(None),
            Rebuild(1),
        ]],
    );
}

/// A Ghostty that gets taller and narrower at once leaves a line in its scrollback that the shorter screen had
/// no room for above the footer.
#[test]
fn a_line_a_shorter_ghostty_scrolled_off_is_there_once() {
    leaves_each_line_once(
        Emulated::Ghostty,
        true,
        &[&[
            Print(0),
            Print(0),
            Told(54, 12),
            Frame(None),
            Rebuild(2),
            Told(54, 4),
            Told(40, 12),
            Frame(None),
            Rebuild(2),
        ]],
    );
}

/// A narrower tmux pane scrolls a row away for each one a line wraps to, also where blank rows are left below
/// the footer. Lines that do not wrap are laid out again where they stand, and what the shell printed stays.
#[test]
fn a_line_a_narrower_tmux_scrolled_off_above_blank_rows_is_there_once() {
    leaves_each_line_once(
        Emulated::Tmux,
        true,
        &[&[Print(0), Print(30), Frame(None), Told(20, 12), Frame(None), Rebuild(2)]],
    );
    let mut inline = Inline::new(true, 2, Emulated::Tmux);
    inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = true;
    let lines = ["item 000".to_owned(), "item 001".to_owned()];
    inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect("print");
    inline.drain();
    inline.resize(20, 12);
    inline.paint_changes("\x1b[2J\x1b[H\x1b[?25l");
    inline.rewrite(&lines);
    let shown = inline.screen.text();
    let shown: Vec<&str> =
        shown.iter().map(String::as_str).filter(|line| !line.is_empty()).collect();
    assert_eq!(shown, ["shell 000", "shell 001", "item 000", "item 001"]);
}
