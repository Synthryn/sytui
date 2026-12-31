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

#[test]
fn a_frame_without_lines_goes_out_in_time() {
    let mut inline = chat(Emulated::Tmux);
    assert_eq!(made(&mut inline, "first"), b"");
    inline.pass(5);
    assert_eq!(made(&mut inline, "second"), b"");
    assert!(inline.screen.visible().iter().all(|row| !row.contains("second")));
    // Three more: a newer frame waits no longer than the one before it would have.
    inline.pass(3);
    assert!(inline.screen.visible().contains(&format!("{FOOTER}second 1")));
    assert_eq!(inline.terminal.footer_check_due_ms(), None);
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
