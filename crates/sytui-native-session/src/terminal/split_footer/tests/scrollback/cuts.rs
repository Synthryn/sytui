//! A write the terminal took only part of, at every byte it can end after: closing the app then
//! leaves the screen as it would be if the terminal had taken all of it.

use super::*;
use crate::terminal::split_footer::cut::{leave_lost, rest_of};
use sytui_terminal::CutOutput;

const TERMINALS: [Emulated; 6] = [
    Emulated::Ghostty,
    Emulated::Kitty,
    Emulated::WezTerm,
    Emulated::Tmux,
    Emulated::XtermJs,
    Emulated::Xterm,
];

/// One write of the app, which may fail.
type Write = fn(&mut Inline);

const WRITES: [(&str, Write); 8] = [
    ("print", |inline| print(inline, 2)),
    ("print over the footer", |inline| print(inline, 10)),
    ("shorter footer", |inline| resize_footer(inline, 2)),
    ("taller footer", |inline| resize_footer(inline, 7)),
    ("menu", |inline| resize_footer(inline, 10)),
    ("frame", |inline| {
        let _cut =
            inline.send_frame("\x1b[2J\x1b[H\x1b[44m~a\x1b[2;1H~b\x1b[4;1H~d\x1b[2;2H\x1b[?25h");
    }),
    ("change", |inline| {
        let _cut = inline.send_frame("\x1b[3;1H\x1b[1m~c c\x1b[?25l");
    }),
    ("cleared scrollback", |inline| {
        let lines = ["item new".to_owned(), "item newer".to_owned()];
        let _cut = inline.terminal.replace_scrollback(&lines, &AtomicBool::new(false));
    }),
];

fn print(inline: &mut Inline, lines: usize) {
    let lines: Vec<String> =
        (0..lines).map(|line| format!("\x1b[1;31mitem\x1b[0m {line}")).collect();
    let _cut = inline.terminal.write_above(&lines, &AtomicBool::new(false));
}

fn resize_footer(inline: &mut Inline, rows: u16) {
    let _cut = inline.terminal.set_footer_rows(rows, &AtomicBool::new(false));
}

/// An app with a footer of four rows on a page with a colour, under some printed lines.
fn app(terminal: Emulated, anchor_cursor: bool, clear_on_exit: bool, lines: u16) -> Inline {
    let mut inline = Inline::new(anchor_cursor, 1, terminal);
    if terminal == Emulated::Tmux {
        answer_alternate_screen(&mut inline.terminal);
    }
    let footer = inline.terminal.split_footer.as_mut().expect("footer");
    footer.settings.clear_on_exit = clear_on_exit;
    inline.write(lines);
    inline.set_rows(4);
    inline.paint_changes(
        "\x1b[2J\x1b[H\x1b[44m~1\x1b[2;1H~2\x1b[3;1H~3\x1b[4;1H~4\x1b[2;2H\x1b[?25h",
    );
    inline
}

/// The lines on the screen after the app was closed and the shell went on. A character cut in two
/// leaves a mark in its cell.
fn closed(inline: &mut Inline) -> Vec<String> {
    inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
    inline.drain();
    inline.screen.apply(b"$ prompt\r\n");
    let unmarked = |line: String| line.replace('\u{fffd}', " ").trim_end().to_owned();
    inline.screen.text().into_iter().map(unmarked).collect()
}

/// The bytes of `write`, and the screen after the app was closed behind it.
fn whole(mut inline: Inline, write: Write) -> (usize, Vec<String>) {
    write(&mut inline);
    let output = inline.terminal.take_output(usize::MAX).expect("output");
    inline.screen.apply(&output);
    (output.len(), closed(&mut inline))
}

fn everywhere(test: impl Fn(&str, &dyn Fn() -> Inline, bool, Write)) {
    for terminal in TERMINALS {
        for anchor_cursor in ANCHORS {
            for clear in [false, true] {
                for lines in [1, 9] {
                    for (name, write) in WRITES {
                        let case =
                            format!("{name}, {terminal:?}, {anchor_cursor}, {clear}, {lines}");
                        test(&case, &|| app(terminal, anchor_cursor, clear, lines), clear, write);
                    }
                }
            }
        }
    }
}

#[test]
fn closing_leaves_the_prompt_below_a_kept_footer_and_no_row_of_a_cleared_one() {
    everywhere(|case, app, clear, write| {
        let (_, screen) = whole(app(), write);
        let of_footer =
            |lines: &[String]| lines.iter().filter(|line| line.contains(FOOTER)).count();
        let prompt = screen.iter().position(|line| line == "$ prompt").expect("prompt");
        assert_eq!(of_footer(&screen[prompt..]), 0, "{case}: {screen:#?}");
        let most = if clear { 0 } else { 4 };
        assert!(of_footer(&screen) <= most, "{case}: {screen:#?}");
    });
}

#[test]
fn closing_after_a_write_cut_anywhere_is_as_after_the_whole_write() {
    everywhere(|case, app, _, write| {
        let (length, expected) = whole(app(), write);
        for taken in 1..length {
            let mut inline = app();
            inline.stall_after(Some(taken));
            write(&mut inline);
            inline.accept();
            inline.drain();
            assert_eq!(closed(&mut inline), expected, "{case}, {taken} of {length} taken");
        }
    });
}

/// The terminal stops again while it is given the rest, and refuses what closes a cut sequence.
#[test]
fn closing_after_several_cut_writes_is_as_after_the_whole_write() {
    everywhere(|case, app, _, write| {
        let (length, expected) = whole(app(), write);
        for taken in (1..length).step_by(7) {
            let mut inline = app();
            inline.stall_after(Some(taken));
            inline.stall_after(None);
            write(&mut inline);
            inline.accept();
            for more in [5, 1, 11] {
                inline.stall_after(Some(more));
                let _cut = inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false));
                inline.accept();
            }
            inline.drain();
            assert_eq!(closed(&mut inline), expected, "{case}, {taken} of {length} taken");
        }
    });
}

/// The app goes on after a cut frame: the next one stands where it did, and no row of it twice.
#[test]
fn a_frame_after_cut_ones_draws_the_footer_in_its_place() {
    each(|inline| {
        inline.write(12);
        for taken in 1..50 {
            for _ in 0..2 {
                inline.stall_after(Some(taken));
                inline
                    .send_frame("\x1b[2J\x1b[H~one\x1b[2;1H~two\x1b[3;1H~three")
                    .expect_err("cut");
                inline.accept();
            }
            inline.drain();
            inline.paint(3, None);
            inline.check();
            inline.assert_no_stale_footer(false);
        }
    });
}

#[test]
fn what_is_owed_goes_on_where_the_terminal_stopped() {
    let rest = |bytes: &str, taken: usize| {
        let cut = CutOutput { bytes: bytes.as_bytes().to_vec(), taken };
        String::from_utf8(rest_of(&cut)).expect("text")
    };
    // The style that was reset is set again, as far as it still counted.
    assert_eq!(rest("\x1b[1m\x1b[0;4m\x1b[31mred", 16), "\x1b[0;4m\x1b[31med");
    assert_eq!(rest("\x1b[?7lab", 6), "\x1b[?7lb");
    // A sequence cut off does nothing, a link among them.
    assert_eq!(rest("\x1b[12;3Ha", 5), "\x1b[12;3Ha");
    assert_eq!(rest("a\x1b]8;;http://b\x1b\\c", 9), "\x1b]8;;http://b\x1b\\c");
    // Half a character shows as one mark, a wide one's other cell is filled.
    assert_eq!(rest("é!", 1), "!");
    assert_eq!(rest("界!", 2), " !");
    // Sized text shows what it has.
    assert_eq!(rest("\x1b]66;w=4;Head\x1b\\!", 12), "!");
    assert_eq!(rest("\x1b]66;w=4;Head\x1b\\!", 9), "\x1b]66;w=4;Head\x1b\\!");
    // The next frame places pictures; nothing is asked twice.
    assert_eq!(
        rest("a\x1b_Ga=p,i=1;\x07\x1b\\b\x1bPtmux;\x1b\x1b_G\x1b\x1b\\\x1b\\c\x1b[5n", 1),
        "bc"
    );
    assert_eq!(rest("\x1b[1ma", 5), "");
}

/// A terminal that keeps reading, but slowly, gets no more of a print than the exit has time for.
/// The shell goes on below what it has, and the exit still writes all that restores the terminal.
#[test]
fn closing_on_a_slow_terminal_ends_in_time_with_the_prompt_below_everything() {
    let slow_exit = |clear: bool, redrawn: bool| {
        let mut inline = app(Emulated::Kitty, false, clear, 9);
        inline.stall_after(Some(400));
        let lines: Vec<String> = (0..400).map(|line| format!("late {line}")).collect();
        inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect_err("cut");
        inline.accept();
        inline.drain();
        let clock = inline.terminal.runtime_kitty_clock.clone();
        let NativeTerminalBackend::Injected { io, .. } = &inline.terminal.backend else {
            panic!("an injected terminal");
        };
        io.read_slowly(16, clock.clone());
        let started = clock.now_ms();
        let frame = format!("\x1b[2J\x1b[H{FOOTER}1");
        let redraw = redrawn.then(|| {
            inline.terminal.redraw_split_footer(frame.as_bytes(), None, &AtomicBool::new(false))
        });
        inline.terminal.leave_split_footer(false, &AtomicBool::new(false)).expect("exit");
        let took = clock.now_ms() - started;
        inline.drain();
        inline.screen.apply(b"$ prompt\r\n");
        (redraw, took, inline.screen.text())
    };
    for (clear, redrawn) in [(true, false), (false, true), (false, false)] {
        let (redraw, took, screen) = slow_exit(clear, redrawn);
        assert_eq!(redraw.map(|redraw| redraw.is_err()), redrawn.then_some(true));
        assert!((500..700).contains(&took), "{clear}, {redrawn}: {took} ms");
        let last = screen.iter().rfind(|line| !line.trim_end().is_empty());
        assert_eq!(last.map(|line| line.trim_end()), Some("$ prompt"), "{screen:#?}");
        assert!(screen.iter().any(|line| line.starts_with("late 9")), "{screen:#?}");
        assert!(!screen.iter().any(|line| line.starts_with("late 399")), "{screen:#?}");
    }
}

/// A write cut between a resize and the app hearing of it does not carry an older rest over.
#[test]
fn an_older_rest_is_dropped_when_the_terminal_has_another_size_by_the_next_cut() {
    let mut inline = app(Emulated::Kitty, false, false, 9);
    inline.stall_after(Some(20));
    print(&mut inline, 5);
    inline.accept();
    inline.drain();
    let cut = CutOutput { bytes: b"\x1b[1mpicture".to_vec(), taken: 6 };
    let footer = inline.terminal.split_footer.as_mut().expect("footer");
    let owed = footer.rest.as_ref().map(|(size, _)| *size);
    assert_eq!(owed, Some((COLUMNS, ROWS)));
    footer.owe((COLUMNS - 10, ROWS), &cut);
    assert_eq!(footer.take_rest((COLUMNS - 10, ROWS)), b"");
    assert_eq!(footer.leave((COLUMNS - 10, ROWS), false), leave_lost());
}
