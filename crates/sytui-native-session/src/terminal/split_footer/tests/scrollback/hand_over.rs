//! Rows that go from the footer to the lines above it: a reader has them at every moment.

use super::super::super::FooterChange;
use super::super::super::draw::after_clear;
use super::*;

const BEGIN: &str = "\x1b[?2026h";
const END: &str = "\x1b[?2026l";

/// What the screen shows between two synchronized updates of `bytes`.
fn moments(inline: &mut Inline, bytes: &[u8]) -> Vec<Vec<String>> {
    let bytes = String::from_utf8(bytes.to_vec()).expect("text");
    let mut shown = Vec::new();
    let mut open = false;
    for part in bytes.split_inclusive(['h', 'l']) {
        inline.screen.apply(part.as_bytes());
        if part.ends_with(BEGIN) {
            open = true;
        } else if part.ends_with(END) {
            open = false;
        }
        if !open {
            shown.push(inline.screen.text());
        }
    }
    shown.push(inline.screen.text());
    inline.answer_sizes();
    shown
}

fn frame(rows: &[&str]) -> String {
    let mut frame = format!("{BEGIN}\x1b[2J\x1b[H");
    for (row, text) in rows.iter().enumerate() {
        write!(frame, "\x1b[{};1H{text}", row + 1).expect("a string takes text");
    }
    frame + "\x1b[?25l" + END
}

const WITH_REPLY: [&str; 5] = ["reply one", "reply two", "", "~status", "~input"];
const WITHOUT: [&str; 2] = ["~status", "~input"];

/// A footer with a reply, at the foot of the screen or under the cursor.
fn with_reply(terminal: Emulated, anchor_cursor: bool) -> Inline {
    let mut inline = Inline::new(anchor_cursor, if anchor_cursor { 2 } else { 20 }, terminal);
    inline.set_rows(5);
    inline.paint_changes(&frame(&WITH_REPLY));
    inline.pass(200);
    inline.paint_changes(&frame(&WITH_REPLY));
    inline
}

#[test]
fn a_reply_is_on_the_screen_once_at_every_moment_of_its_way_out_of_the_footer() {
    let lines = ["reply one".to_owned(), "reply two".to_owned()];
    for terminal in
        [Emulated::Tmux, Emulated::WezTerm, Emulated::Ghostty, Emulated::Kitty, Emulated::Xterm]
    {
        for anchor_cursor in [false, true] {
            let case = format!("{terminal:?}, under the cursor: {anchor_cursor}");
            let mut inline = with_reply(terminal, anchor_cursor);
            assert!(after_clear(frame(&WITHOUT).as_bytes()).is_some());
            let change = FooterChange { rows: Some(2), lines: &lines };
            assert!(inline.terminal.draws_with(&change, COLUMNS), "{case}");
            let bytes = inline
                .terminal
                .changed_footer_frame(&change, frame(&WITHOUT).as_bytes())
                .expect("split footer");
            for shown in moments(&mut inline, &bytes) {
                for text in ["reply one", "reply two", "~status", "~input"] {
                    let times = shown.iter().filter(|row| row.as_str() == text).count();
                    assert_eq!(times, 1, "{case}: {text}: {shown:#?}");
                }
            }
            assert!(!inline.terminal.split_footer_needs_repaint(), "{case}");
        }
    }
}

#[test]
fn a_frame_waits_for_its_lines_and_no_longer_than_they_may_take() {
    let mut inline = with_reply(Emulated::Kitty, false);
    assert!(!inline.terminal.holds_frame(1, false), "nothing is printed from it");
    assert!(inline.terminal.holds_frame(2, true));
    assert!(inline.terminal.holds_frame(3, false), "a key was typed before they came");
    assert!(inline.terminal.holds_frame_after(Some(1)), "lines of an older frame");
    assert!(!inline.terminal.holds_frame_after(Some(2)));
    inline.terminal.runtime_kitty_clock.set_for_test(inline.terminal.runtime_now_ms() + 99);
    assert!(!inline.terminal.held_frame_is_due());
    // Painting a long reply takes its time.
    inline.terminal.wait_on_for_lines();
    inline.terminal.runtime_kitty_clock.set_for_test(inline.terminal.runtime_now_ms() + 99);
    assert!(!inline.terminal.held_frame_is_due());
    inline.terminal.wait_on_for_lines();
    inline.terminal.runtime_kitty_clock.set_for_test(inline.terminal.runtime_now_ms() + 1);
    assert!(inline.terminal.held_frame_is_due());
    assert!(!inline.terminal.holds_frame(4, false), "the next frame is drawn");
    assert!(inline.terminal.split_footer_needs_repaint(), "in full");
}

#[test]
fn frames_are_drawn_at_once_while_lines_do_not_keep_up_with_them() {
    let mut inline = with_reply(Emulated::Tmux, false);
    assert!(inline.terminal.holds_frame(2, true));
    assert!(inline.terminal.holds_frame_after(Some(1)), "lines of an older frame");
    assert!(inline.terminal.holds_frame(3, true));
    assert!(!inline.terminal.holds_frame_after(Some(2)), "and of another");
    inline.terminal.stop_holding_frames();
    assert!(!inline.terminal.holds_frame(4, true));
    assert!(!inline.terminal.holds_frame_after(Some(3)));
    assert!(!inline.terminal.holds_frame(5, true), "4 is not printed yet");
    assert!(!inline.terminal.holds_frame_after(Some(5)));
    assert!(inline.terminal.holds_frame(6, true), "they have caught up");
}

/// tmux was asked on the rows of the frame too. A print after it has none of these questions.
#[test]
fn a_print_after_a_lost_answer_waits_for_no_more_than_it_asked() {
    for drawn_with_lines in [false, true] {
        let mut inline = with_reply(Emulated::Tmux, false);
        inline.terminal.split_footer.as_mut().expect("footer").check.note_move();
        let bytes = if drawn_with_lines {
            let lines = [inline.line("item")];
            let change = FooterChange { rows: Some(4), lines: &lines };
            inline.terminal.changed_footer_frame(&change, frame(&WITH_REPLY[1..]).as_bytes())
        } else {
            inline.terminal.split_footer_frame(frame(&WITH_REPLY).as_bytes())
        };
        inline.screen.apply(&bytes.expect("split footer"));
        // A footer that is put in a new place, as with lines above it, asks at both ends only.
        let asked = inline.screen.answers.len();
        assert!(if drawn_with_lines { asked == 2 } else { asked > 2 }, "asked {asked}");
        inline.screen.answers.remove(1);
        inline.answer_sizes();
        assert!(inline.terminal.footer_holds_operation(), "one is missing: {drawn_with_lines}");
        inline.pass(2_100);
        inline.write(1);
        assert!(!inline.terminal.footer_holds_operation(), "all came: {drawn_with_lines}");
        assert_eq!(names(&inline.screen), inline.written, "{drawn_with_lines}");
    }
}

/// A menu keeps a copy of the footer under it, from when its rows were still waiting for their lines.
#[test]
fn a_frame_that_waited_when_a_menu_opened_does_not_wait_again_under_it() {
    for terminal in [Emulated::Tmux, Emulated::WezTerm, Emulated::Ghostty] {
        for drawn_with_lines in [false, true] {
            let case = format!("{terminal:?}, in one write: {drawn_with_lines}");
            let mut inline = Inline::new(false, 1, terminal);
            if terminal == Emulated::Tmux {
                crate::terminal::split_footer::tests::answer_alternate_screen(&mut inline.terminal);
            }
            inline.write(10);
            assert!(inline.terminal.holds_frame(2, true), "{case}");
            inline.terminal.note_held_rows(Some(3));
            if drawn_with_lines {
                let lines = [inline.line("item")];
                let change = FooterChange { rows: Some(9), lines: &lines };
                let bytes = inline
                    .terminal
                    .changed_footer_frame(&change, frame(&WITHOUT).as_bytes())
                    .expect("split footer");
                inline.read(&bytes);
            } else {
                inline.set_rows(9);
                inline.terminal.stop_holding_frames();
            }
            assert!(inline.screen.shows_alternate(), "{case}");
            inline.pass(200);
            inline.write(1);
            inline.pass(2_000);
            inline.terminal.print_held_lines();
            inline.drain();
            assert!(!inline.terminal.is_holding_frame(), "{case}");
        }
    }
}

/// tmux may give the pane another height while it reads such a frame, as with any other. A print would hold up
/// the next ones and the keys.
#[test]
fn a_frame_drawn_with_another_height_asks_tmux_unless_it_has_lines_or_shows_what_was_typed() {
    let lines = ["item".to_owned()];
    let cases: [(&[String], bool, bool); 3] =
        [(&[], false, true), (&[], true, false), (&lines, false, false)];
    for (lines, typed, asks) in cases {
        let mut inline = with_reply(Emulated::Tmux, false);
        inline.pass(200);
        assert!(!inline.terminal.split_footer.as_ref().expect("footer").asks(), "nothing in doubt");
        if typed {
            for record in sytui_terminal::InputParser::new().feed(b"k", 1).events {
                inline.terminal.note_typing(&record.event);
            }
        }
        // It is as tall as the screen shows it: nothing moves.
        let change = FooterChange { rows: Some(5), lines };
        let bytes = inline
            .terminal
            .changed_footer_frame(&change, frame(&WITH_REPLY).as_bytes())
            .expect("split footer");
        inline.read(&bytes);
        let case = format!("typed: {typed}, {} lines", lines.len());
        let questions = bytes.windows(5).filter(|piece| piece == b"\x1b[18t").count();
        // One at its end is a probe that nothing waits for.
        assert_eq!(questions > 1, asks, "{case}, {questions} questions");
    }
}
