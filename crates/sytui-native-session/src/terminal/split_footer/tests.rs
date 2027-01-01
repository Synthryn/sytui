use std::sync::atomic::AtomicBool;

use sytui_terminal::TerminalSize;

use super::SplitFooterSettings;
use crate::terminal::{NativeTerminal, NativeTerminalBackend};

pub(crate) mod screen;
mod scrollback;

const ROWS: u16 = 3;

fn footer(settings: SplitFooterSettings) -> NativeTerminal {
    footer_of(10, 8, settings)
}

fn footer_of(columns: u16, rows: u16, settings: SplitFooterSettings) -> NativeTerminal {
    let mut terminal = NativeTerminal::new_injected(columns, rows, 64 * 1024).expect("terminal");
    terminal.enable_split_footer(settings);
    terminal
}

/// Give the terminal's answer to the version question.
pub(crate) fn answer(terminal: &mut NativeTerminal, version: &str) {
    let mut answer = format!("\x1bP>|{version}\x1b\\");
    if let Some(minor) = version.strip_prefix("kitty(0.").and_then(|rest| rest.split('.').next()) {
        answer = format!("{answer}\x1b[>1;4000;{minor}c");
    }
    for record in sytui_terminal::InputParser::new().feed(answer.as_bytes(), 1).events {
        assert!(terminal.identity.observe(&record), "a version answer");
    }
}

/// The app's terminal device has the size; the session has not heard of it yet.
pub(crate) fn tell_device(terminal: &NativeTerminal, columns: u16, rows: u16) {
    let NativeTerminalBackend::Injected { platform, .. } = &terminal.backend else {
        panic!("an injected terminal");
    };
    platform.set_size(TerminalSize::new(columns, rows)).expect("size");
}

/// What the end of the session writes for the footer and its pictures.
pub(crate) fn leave(terminal: &mut NativeTerminal) {
    let cancel = AtomicBool::new(false);
    terminal.retire_footer_graphics(&cancel);
    terminal.leave_split_footer(false, &cancel).expect("exit");
}

/// Ask tmux for its alternate screen, and give the answer of one that has it.
fn answer_alternate_screen(terminal: &mut NativeTerminal) {
    assert!(terminal.split_footer.as_mut().expect("footer").take_overlay_question());
    for (cursor, has) in [("\x1b[3;3R", false), ("\x1b[2;2R", true)] {
        let question = terminal.identity.ask_alternate_screen();
        assert!(question.ends_with(b"\x1b[?2026l"), "{question:?}");
        for record in sytui_terminal::InputParser::new().feed(cursor.as_bytes(), 1).events {
            assert!(terminal.identity.observe(&record), "a cursor answer");
        }
        assert_eq!(terminal.identity.has_alternate_screen(), has);
    }
}

fn text(output: Vec<u8>) -> String {
    String::from_utf8(output).expect("terminal bytes are text")
}

fn written(terminal: &mut NativeTerminal) -> String {
    text(terminal.take_output(usize::MAX).expect("output"))
}

fn first_write(terminal: &mut NativeTerminal) -> String {
    terminal.write_above(&["item".to_owned()], &AtomicBool::new(false)).expect("write above");
    written(terminal)
}

mod split_footer {
    use super::*;

    #[test]
    fn starting_scrolls_the_screen_up_without_erasing_it_or_setting_a_scroll_region() {
        let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
        let output = first_write(&mut terminal);

        assert!(output.contains("\x1b[9999B\n\n\n\x1b[2A"), "{output:?}");
        assert!(!output.contains("\x1b[2J") && !output.contains("\x1b[J"), "{output:?}");
        assert!(!output.contains('r'), "no scroll region: {output:?}");
    }

    #[test]
    fn a_footer_of_one_row_scrolls_one_line() {
        let mut terminal = footer(SplitFooterSettings { rows: 1, ..Default::default() });
        assert!(first_write(&mut terminal).contains("\x1b[9999B\n\r"));
    }

    #[test]
    fn a_footer_under_the_cursor_does_not_move_to_the_foot_of_the_screen() {
        let mut terminal =
            footer(SplitFooterSettings { rows: ROWS, anchor_cursor: true, ..Default::default() });
        assert!(!first_write(&mut terminal).contains("\x1b[9999B"));
        assert_eq!(terminal.top_row(), None, "its screen row is unknown");

        let rows = vec!["row".to_owned(); 5];
        terminal.write_above(&rows, &AtomicBool::new(false)).expect("write above");
        assert_eq!(terminal.top_row(), Some(5), "pushed to the foot");
    }

    /// A caret drawn as a picture has the cursor on its cell unseen: the frame ends in its address.
    #[test]
    fn the_unseen_cursor_rests_on_the_caret_of_the_footer() {
        let cursor_after = |caret: &str| {
            let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
            let mut shown = screen::Screen::new(10, 8);
            shown.apply(first_write(&mut terminal).as_bytes());
            for row in ["abc", "abcd"] {
                let frame = format!("\x1b[?2026h\x1b[1;1H{row}\x1b[0m{caret}\x1b[?2026l");
                shown.apply(&terminal.split_footer_frame(frame.as_bytes()).expect("footer"));
            }
            shown.cursor()
        };
        let shown = cursor_after("\x1b[2;4H\x1b[?25h");
        assert_eq!(cursor_after("\x1b[2;4H"), shown);
        assert_ne!(cursor_after("\x1b[?25l"), shown);
    }

    #[test]
    fn a_frame_in_which_nothing_changed_writes_nothing() {
        for version in ["tmux 3.8a", "ghostty 1.2.3"] {
            let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
            answer(&mut terminal, version);
            let first =
                terminal.split_footer_frame(b"\x1b[2J\x1b[H\x1b[1;1Hstatus").expect("frame");
            assert!(text(first).contains("status"));
            terminal.forget_footer_questions();
            assert_eq!(text(terminal.split_footer_frame(b"").expect("frame")), "", "{version}");
        }
    }

    #[test]
    fn exit_keeps_the_footer_by_default_and_erases_it_when_asked() {
        for (clear_on_exit, ending) in [(false, "\x1b[2B\r\n"), (true, "\x1b[J")] {
            let mut terminal =
                footer(SplitFooterSettings { rows: ROWS, clear_on_exit, ..Default::default() });
            first_write(&mut terminal);
            terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
            let output = written(&mut terminal);
            assert!(output.ends_with(ending), "{clear_on_exit}: {output:?}");
        }
    }

    #[test]
    fn clearing_scrollback_is_a_full_clear() {
        let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
        first_write(&mut terminal);
        terminal.clear_scrollback(&AtomicBool::new(false)).expect("clear");
        assert!(written(&mut terminal).contains("\x1b[2J\x1b[3J"));
    }

    #[test]
    fn rows_that_still_fit_are_laid_out_again_without_clearing_anything() {
        let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
        answer(&mut terminal, "tmux 3.8a");
        first_write(&mut terminal);
        // Twelve columns of output on ten: the old row now takes two screen rows.
        let old = vec!["\x1b[1mabcdefghijkl".to_owned()];
        let new = vec!["kept".to_owned(), "abcdefghij".to_owned()];
        terminal.rewrite_above(&old, &new, 1, &AtomicBool::new(false)).expect("rewrite");
        let output = written(&mut terminal);

        assert!(output.contains("\x1b[A\r\x08\r\x1b[0m\x1b[9999M"), "{output:?}");
        assert!(!output.contains("\x1b[2J") && !output.contains("kept"), "{output:?}");
    }

    #[test]
    fn rows_that_left_the_screen_are_replaced_by_a_full_clear() {
        let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
        first_write(&mut terminal);
        let rows = vec!["row".to_owned(); 6];
        terminal.rewrite_above(&rows, &rows, 0, &AtomicBool::new(false)).expect("rewrite");
        assert!(written(&mut terminal).contains("\x1b[2J\x1b[3J"));
    }

    #[test]
    fn a_wrapped_line_takes_the_screen_rows_it_needs_above_the_footer() {
        let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
        first_write(&mut terminal);
        // Twenty-five columns on ten.
        terminal.write_above(&["x".repeat(25)], &AtomicBool::new(false)).expect("write above");
        let output = written(&mut terminal);
        assert!(output.contains("\x1b[3L"), "{output:?}");
    }

    #[test]
    fn printed_rows_take_the_page_s_background_and_not_the_first_cell_s() {
        const FILLED: &str = "\x1b[1;1H\x1b[0;39;48;2;47;47;53mbar\x1b[0m";
        const PAGE: &str = "\x1b[48;2;19;19;22m";
        for (named, before) in [("", ""), (PAGE, PAGE)] {
            let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
            let frame = format!("\x1b[2J\x1b[H{named}\x1b[0m{FILLED}");
            terminal.split_footer_frame(frame.as_bytes()).expect("split footer");
            terminal.write_above(&["row".to_owned()], &AtomicBool::new(false)).expect("print");
            let output = written(&mut terminal);
            assert!(output.contains(&format!("\x1b[0m{before}\rrow\r\n")), "{output:?}");
            assert!(!output.contains("48;2;47;47;53"), "{output:?}");
        }
    }

    #[test]
    fn printed_text_stands_on_the_page_unless_it_has_a_background_of_its_own() {
        const PAGE: &str = "\x1b[48;2;19;19;22m";
        for (row, on_page) in [
            ("\x1b[0;39;49mtext\x1b[0m", "\x1b[0;39;49m{}text\x1b[0m"),
            ("\x1b[31mred\x1b[m tail", "\x1b[31mred\x1b[m{} tail"),
            ("\x1b[0;38;5;49mtext\x1b[0m", "\x1b[0;38;5;49m{}text\x1b[0m"),
            ("\x1b[38;2;0;49;0mtext", "\x1b[38;2;0;49;0mtext"),
            ("\x1b[0;48;5;0mown\x1b[49mpage", "\x1b[0;48;5;0mown\x1b[49m{}page"),
            ("\x1b[0;48:2::0:0:0mown", "\x1b[0;48:2::0:0:0mown"),
            ("\x1b[01;34mdir\x1b[00m file", "\x1b[01;34mdir\x1b[00m{} file"),
            ("\x1b[042mown\x1b[049mpage", "\x1b[042mown\x1b[049m{}page"),
            ("\x1b[00;048;02;0;49;0mown", "\x1b[00;048;02;0;49;0mown"),
            ("\x1b[0;42mown\x1b[0;103mown", "\x1b[0;42mown\x1b[0;103mown"),
        ] {
            for page in ["", PAGE] {
                let mut terminal = footer(SplitFooterSettings { rows: ROWS, ..Default::default() });
                let frame = format!("\x1b[2J\x1b[H{page}\x1b[0mbar");
                terminal.split_footer_frame(frame.as_bytes()).expect("split footer");
                terminal.write_above(&[row.to_owned()], &AtomicBool::new(false)).expect("print");
                let output = written(&mut terminal);
                let line = format!("\x1b[0m{page}\r{}\r\n", on_page.replace("{}", page));
                assert!(output.contains(&line), "{line:?} in {output:?}");
            }
        }
    }
}
