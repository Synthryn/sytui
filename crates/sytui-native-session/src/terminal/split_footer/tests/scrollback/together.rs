//! Lines that go out together with the frame made for them, in tmux with a tall footer.

use sytui_terminal::{InputParser, TerminalInputEvent};

use super::super::super::bytes;
use super::super::text;
use super::random::{Numbers, decorated};
use super::*;

const TALL: u16 = 9;

/// A chat whose reply takes most of the screen, with all answers in.
fn chat(terminal: Emulated) -> Inline {
    let mut inline = Inline::new(false, 30, terminal);
    inline.write(6);
    inline.set_rows(TALL);
    inline.paint(TALL, Some(1));
    inline.paint(TALL, Some(1));
    inline.pass(100);
    inline
}

/// What is written for a frame that shows `text` on each row, with the caret on the second.
fn made(inline: &mut Inline, text: &str) -> Vec<u8> {
    let mut frame = "\x1b[?2026h\x1b[2J\x1b[H".to_owned();
    for row in 1..=TALL {
        write!(frame, "\x1b[{row};1H{FOOTER}{text} {row}").expect("text");
    }
    frame.push_str("\x1b[2;3H\x1b[?25h\x1b[?2026l");
    inline.terminal.frame_cells_or_wait(frame.as_bytes()).expect("split footer")
}

fn printed(inline: &mut Inline, lines: &[String]) -> Vec<u8> {
    inline.terminal.write_above(lines, &AtomicBool::new(false)).expect("write above");
    inline.terminal.take_output(usize::MAX).expect("output")
}

fn typed(bytes: &[u8]) -> TerminalInputEvent {
    InputParser::new().feed(bytes, 1).events.remove(0)
}

#[test]
fn a_frame_goes_out_in_one_write_with_the_lines_printed_after_it() {
    let mut inline = chat(Emulated::Tmux);
    for turn in 0..3 {
        assert_eq!(made(&mut inline, "older"), b"");
        assert_eq!(made(&mut inline, &format!("shown {turn}")), b"", "it takes the place of that");
        let lines = [inline.line("item"), inline.line("item")];
        let output = text(printed(&mut inline, &lines));
        assert_eq!(output.matches("\x1b[?2026h").count(), 1, "{output:?}");
        inline.screen.apply(output.as_bytes());
        let rows: Vec<String> =
            (1..=TALL).map(|row| format!("{FOOTER}shown {turn} {row}")).collect();
        assert_eq!(inline.screen.visible()[usize::from(ROWS - TALL)..], rows);
        assert_eq!(inline.screen.cursor(), (usize::from(ROWS - TALL) + 1, 2));
        assert!(!inline.terminal.split_footer_needs_repaint(), "no second frame is asked for");
        inline.pass(20);
        assert_eq!(names(&inline.screen), inline.written);
    }
}

/// The rows of the footer shown or left that have `text`.
fn rows_with(inline: &Inline, text: &str) -> usize {
    inline.screen.text().iter().filter(|row| row.contains(text)).count()
}

/// What is written `ms` later.
fn written_after(inline: &mut Inline, ms: u64) -> String {
    inline.terminal.pass_time_for_test(ms);
    text(inline.terminal.take_output(usize::MAX).expect("output"))
}

/// Whether a frame asks for the size at both ends. Without, it has a probe behind it at most.
fn asks(frame: &str) -> bool {
    frame.starts_with("\x1b[18t") && frame.ends_with("\x1b[18t")
}

#[test]
fn a_frame_without_lines_goes_out_in_time() {
    let mut inline = chat(Emulated::Tmux);
    for turn in 0..3 {
        assert_eq!(made(&mut inline, "first"), b"");
        assert_eq!(written_after(&mut inline, 5), "");
        assert_eq!(made(&mut inline, &format!("second {turn}")), b"");
        // Three more: a newer frame waits no longer than the one before it would have.
        let output = written_after(&mut inline, 3);
        assert!(asks(&output), "it asks: {output:?}");
        let rows = output.split_once(FOOTER).map(|(_, rows)| rows);
        assert!(rows.is_some_and(|rows| !rows.contains('\n')), "it scrolls nothing: {output:?}");
        inline.read(output.as_bytes());
        assert_eq!(rows_with(&inline, &format!("second {turn}")), usize::from(TALL));
        assert_eq!(inline.terminal.footer_check_due_ms(), None);
    }
    // The app was too busy to look, and another frame comes first.
    assert_eq!(made(&mut inline, "third"), b"");
    let later = inline.terminal.runtime_now_ms() + 9;
    inline.terminal.runtime_kitty_clock.set_for_test(later);
    let output = text(made(&mut inline, "fourth"));
    assert!(asks(&output), "it asks: {output:?}");
}

/// Lines and keys would wait for the answers. A single late one can be the app's own delay.
#[test]
fn a_frame_without_lines_asks_nothing_of_a_tmux_that_answers_slowly() {
    let mut inline = chat(Emulated::Tmux);
    for (answered_after, turns, asked) in [(60, 1, true), (60, 6, false), (5, 1, true)] {
        let mut output = String::new();
        for _ in 0..turns {
            inline.pass(100);
            let probed = inline.frame(TALL, Some(1));
            assert!(probed.ends_with(b"\x1b[18t"));
            inline.terminal.pass_time_for_test(answered_after);
            inline.read(&probed);
            assert_eq!(made(&mut inline, "alone"), b"");
            output = written_after(&mut inline, 8);
            assert!(output.contains("alone"));
            inline.terminal.pass_time_for_test(answered_after);
            inline.read(output.as_bytes());
        }
        assert_eq!(asks(&output), asked, "{answered_after} ms, {turns} times");
    }
}

/// Each frame that goes down with line feeds would leave the rows the pane has no room for once more.
#[test]
fn frames_leave_no_row_in_a_pane_that_got_shorter_before_the_app_heard_of_it() {
    for rows in [8, 5, 3] {
        let mut inline = chat(Emulated::Tmux);
        inline.commit(TALL, None);
        inline.look_again();
        inline.screen.resize(COLUMNS, rows);
        for _ in 0..12 {
            inline.commit(TALL, None);
        }
        inline.look_again();
        assert_eq!(rows_with(&inline, "~"), usize::from(TALL), "{rows} rows");
        inline.resize(COLUMNS, rows);
        inline.paint(rows, None);
        assert_eq!(names(&inline.screen), inline.written, "{rows} rows");
    }
}

#[test]
fn a_frame_waits_for_no_lines_after_a_key_at_the_end_and_outside_tmux() {
    for key in [b"a".as_slice(), b"\x1b[A", b"\x1b[200~text\x1b[201~"] {
        let mut inline = chat(Emulated::Tmux);
        inline.terminal.note_typing(&typed(key).event);
        assert_ne!(made(&mut inline, "typed"), b"", "{key:?}");
        assert_eq!(made(&mut inline, "later"), b"", "{key:?}");
    }
    let mut inline = chat(Emulated::Tmux);
    inline.terminal.end_footer_answers();
    assert_ne!(made(&mut inline, "closing"), b"");
    let mut inline = chat(Emulated::Ghostty);
    assert_ne!(made(&mut inline, "another terminal"), b"");
}

/// The app can close before a frame that waits has gone out.
#[test]
fn a_frame_that_waits_is_drawn_when_the_app_closes() {
    let mut inline = chat(Emulated::Tmux);
    assert!(!inline.terminal.kept_footer_needs_redraw(false));
    assert_eq!(made(&mut inline, "last"), b"");
    assert!(inline.terminal.kept_footer_needs_redraw(false));
}

/// Nothing asks for the size around such a write, so it has to hold by itself.
#[test]
fn a_pane_that_changes_while_it_reads_lines_and_footer_keeps_every_line() {
    for seed in 0..3_000 {
        let mut numbers = Numbers(seed);
        let mut inline = chat(Emulated::Tmux);
        let mut steps = vec![format!("seed {seed}")];
        for turn in 0..numbers.between(1, 5) {
            let first = made(&mut inline, &format!("turn {turn}"));
            inline.screen.apply(&first);
            let lines: Vec<String> = (0..numbers.between(1, 4))
                .map(|_| {
                    let name = inline.line("item");
                    let rest = usize::from(numbers.between(0, 90)).saturating_sub(30);
                    decorated(&format!("{name} {}", "x".repeat(rest)), rest)
                })
                .collect();
            let bytes = printed(&mut inline, &lines);
            let mut starts = vec![0];
            while starts[starts.len() - 1] < bytes.len() {
                let start = starts[starts.len() - 1];
                starts.push(start + bytes::token_length(&bytes[start..]));
            }
            let last = u16::try_from(starts.len() - 1).expect("a short write");
            let (head, tail) = bytes.split_at(starts[usize::from(numbers.between(0, last))]);
            inline.screen.apply(head);
            let wide = if numbers.between(0, 1) == 0 { COLUMNS } else { numbers.between(12, 60) };
            let high = numbers.between(3, 20);
            steps.push(format!("{wide}x{high} between {head:?} and {tail:?}"));
            inline.screen.resize(wide, high);
            inline.screen.apply(tail);
            inline.screen.answers.clear();
            assert_eq!(names(&inline.screen), inline.written, "{steps:#?}");
        }
        let (columns, rows) = (numbers.between(12, 60), numbers.between(3, 20));
        inline.resize(columns, rows);
        inline.write(2);
        assert_eq!(names(&inline.screen), inline.written, "{steps:#?} {columns}x{rows}");
    }
}
