//! A menu or a page in tmux, `WezTerm` and Ghostty, which cannot take lines back out of their scrollback.

use super::*;
use crate::terminal::split_footer::Keys;

const APART: [Emulated; 3] = [Emulated::Tmux, Emulated::WezTerm, Emulated::Ghostty];

impl Inline {
    /// The footer grows to `rows` rows as a reply does, which stays on the main screen.
    pub(super) fn grow(&mut self, rows: u16) {
        let before = self.terminal.split_footer.as_ref().expect("footer").settings.rows;
        for step in (before + 3..rows).step_by(3).chain([rows]) {
            self.set_rows(step);
        }
    }

    /// The lines that wait under an open menu are printed.
    pub(super) fn print_held(&mut self) {
        if self.terminal.held_lines_for_test() > 0 {
            self.terminal.pass_time_for_test(1_000);
            assert!(self.terminal.held_lines_are_due());
            assert!(self.terminal.print_held_lines(), "printed");
            self.drain();
        }
    }
}

/// A terminal with an alternate screen, ten printed lines and a footer of three rows.
fn app(terminal: Emulated) -> Inline {
    let mut inline = Inline::new(false, 1, terminal);
    if terminal == Emulated::Tmux {
        answer_alternate_screen(&mut inline.terminal);
    }
    inline.write(10);
    inline
}

/// The footer takes `rows` rows and is drawn.
fn show(inline: &mut Inline, rows: u16) {
    inline.set_rows(rows);
    inline.paint(rows, None);
}

/// The app is sent the bytes of a key.
fn press(inline: &mut Inline, key: &[u8]) {
    for record in sytui_terminal::InputParser::new().feed(key, 1).events {
        inline.terminal.note_typing(&record.event);
    }
}

/// Every written line is there, and the footer stands right below the last one.
fn assert_no_gap(inline: &Inline) {
    inline.check();
    let text = inline.screen.text();
    let last = text.iter().rposition(|line| Some(line) == inline.written.last()).expect("a line");
    assert!(text[last + 1].starts_with(FOOTER), "{text:#?}");
}

#[test]
fn a_menu_that_closes_leaves_no_blank_rows_and_shows_the_last_lines_meanwhile() {
    for terminal in APART {
        let mut inline = app(terminal);
        let before = inline.screen.text();
        for _ in 0..3 {
            show(&mut inline, 9);
            assert!(inline.screen.shows_alternate());
            let visible = inline.screen.visible();
            assert_eq!(visible[..3], inline.written[8..], "above the menu");
            assert!(visible[3..].iter().all(|line| line.starts_with(FOOTER)), "{visible:#?}");
            show(&mut inline, 3);
            assert!(!inline.screen.shows_alternate());
            assert_eq!(inline.screen.text(), before);
        }
    }
}

#[test]
fn a_menu_may_change_its_height_and_a_page_may_take_the_whole_screen() {
    for terminal in APART {
        let mut inline = app(terminal);
        for rows in [9, 6, 8, 12, 5, 3] {
            show(&mut inline, rows);
            assert_eq!(inline.screen.shows_alternate(), rows > 3, "{rows}");
            inline.assert_footer_at_the_foot();
            assert_no_gap(&inline);
        }
    }
}

#[test]
fn lines_printed_under_an_open_menu_are_above_it_and_in_the_scrollback() {
    for terminal in APART {
        let mut inline = app(terminal);
        show(&mut inline, 8);
        inline.write(2);
        inline.print_held();
        inline.paint(8, None);
        assert_eq!(inline.screen.visible()[..4], inline.written[9..], "above the menu");
        inline.write(20);
        show(&mut inline, 3);
        assert_no_gap(&inline);
    }
}

#[test]
fn a_reply_that_grows_row_by_row_can_be_scrolled_to() {
    for terminal in APART {
        let mut inline = app(terminal);
        for rows in 4..=12 {
            show(&mut inline, rows);
            assert!(!inline.screen.shows_alternate(), "{rows}");
        }
        // One that goes on growing after a jump is not kept from the scrollback either.
        show(&mut inline, 3);
        for rows in 8..=12 {
            show(&mut inline, rows);
            assert_eq!(inline.screen.shows_alternate(), rows < 12, "{rows}");
        }
        inline.check();
    }
}

#[test]
fn a_resize_under_an_open_menu_moves_no_line() {
    for terminal in APART {
        for sizes in
            [[(COLUMNS, 7), (COLUMNS, 16)], [(COLUMNS, 16), (COLUMNS, 9)], [(20, 12), (60, 14)]]
        {
            let mut inline = app(terminal);
            show(&mut inline, 9);
            for (columns, rows) in sizes {
                inline.resize(columns, rows);
                inline.paint(9, None);
                inline.check();
                inline.assert_footer_at_the_foot();
            }
            show(&mut inline, 3);
            inline.check();
            inline.assert_one_footer();
        }
    }
}

/// The footer under the menu is wrapped then, and its caret as far from its last row as the rows between are long.
#[test]
fn a_menu_that_closes_on_a_narrower_screen_loses_no_line() {
    for terminal in APART {
        for caret in [None, Some(0), Some(1)] {
            let mut inline = app(terminal);
            inline.paint(3, caret);
            show(&mut inline, 9);
            inline.resize(20, ROWS);
            inline.set_rows(3);
            inline.write(1);
            inline.paint(3, None);
            assert_eq!(names(&inline.screen), inline.written, "{terminal:?}, caret {caret:?}");
        }
    }
}

#[test]
fn an_exit_and_a_suspension_give_the_main_screen_back() {
    for terminal in APART {
        let mut inline = app(terminal);
        show(&mut inline, 9);
        inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
        inline.drain();
        assert!(!inline.screen.shows_alternate());
        inline.shell("shell", 2);
        inline.terminal.resume().expect("resume");
        inline.drain();
        // The menu is still open for the app.
        inline.paint(9, None);
        inline.check();
        inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
        inline.drain();
        assert!(!inline.screen.shows_alternate());
        inline.check();
    }
}

#[test]
fn a_tmux_without_an_alternate_screen_is_not_sent_to_it() {
    let mut inline = Inline::new(false, 1, Emulated::Tmux);
    inline.write(10);
    show(&mut inline, 9);
    assert!(!inline.screen.shows_alternate());
    inline.check();
}

#[test]
fn a_footer_that_gets_its_rows_back_from_a_taller_screen_is_no_menu() {
    for terminal in APART {
        let mut inline = app(terminal);
        for rows in 4..=10 {
            show(&mut inline, rows);
        }
        for rows in [6, 5] {
            inline.resize(COLUMNS, rows);
            show(&mut inline, rows);
        }
        inline.resize(COLUMNS, 14);
        // The app draws on until it has laid the footer out for the new size.
        show(&mut inline, 5);
        show(&mut inline, 10);
        assert!(!inline.screen.shows_alternate());
        inline.check();
        inline.assert_footer_at_the_foot();

        // A menu that opens after that is one. In Ghostty the footer is at the foot once more is printed.
        show(&mut inline, 3);
        inline.write(12);
        show(&mut inline, 10);
        assert!(inline.screen.shows_alternate());
    }
}

#[test]
fn a_small_menu_opened_with_a_key_leaves_no_blank_rows() {
    for terminal in APART {
        for rows in 5..=7 {
            let mut inline = app(terminal);
            let before = inline.screen.text();
            for key in [b"/".as_slice(), b"\x1b[B", b"\x1b[<0;1;1M"] {
                press(&mut inline, key);
                show(&mut inline, rows);
                assert!(inline.screen.shows_alternate(), "{terminal:?}, {rows} rows, {key:?}");
                show(&mut inline, 3);
                assert_eq!(inline.screen.text(), before, "{terminal:?}, {rows} rows, {key:?}");
            }
        }
    }
}

#[test]
fn a_reply_that_grows_by_a_few_rows_at_a_time_can_be_scrolled_to() {
    for terminal in APART {
        for growth in 2..=4 {
            // Enter sends what was typed, and the reply begins.
            let mut inline = app(terminal);
            press(&mut inline, b"hello");
            press(&mut inline, b"\r");
            for (step, rows) in (3..=12).step_by(growth).enumerate() {
                show(&mut inline, rows);
                // Four rows may be a menu, as long as they do not grow on.
                let may_be_menu = growth == 4 && step == 1;
                assert_eq!(
                    inline.screen.shows_alternate(),
                    may_be_menu,
                    "{terminal:?}, {rows} by {growth}"
                );
            }
            inline.check();
            // What is typed meanwhile makes a menu of one growth and not of the next.
            show(&mut inline, 3);
            press(&mut inline, b"a");
            for (step, rows) in (3..=12).step_by(growth).enumerate() {
                show(&mut inline, rows);
                assert_eq!(
                    inline.screen.shows_alternate(),
                    step == 1,
                    "{terminal:?}, {rows} by {growth}"
                );
            }
            inline.check();
        }
    }
}

/// Only menus of up to three rows leave their rows blank, and only without a key or with a line printed
/// under them.
#[test]
fn a_menu_of_any_size_leaves_three_blank_rows_at_most() {
    for terminal in APART {
        for (key, lines) in [(None, 0), (None, 1), (Some(b"/"), 0), (Some(b"/"), 1)] {
            // The footer may have grown by a row before, as it does when an app starts.
            for (before, growth) in
                [3, 4].into_iter().flat_map(|rows| (1..=8).map(move |by| (rows, by)))
            {
                let mut inline = app(terminal);
                show(&mut inline, before);
                if let Some(key) = key {
                    press(&mut inline, key);
                }
                show(&mut inline, before + growth);
                if lines > 0 {
                    inline.write(lines);
                    inline.paint(before + growth, None);
                }
                show(&mut inline, before);
                inline.check();
                let text = inline.screen.text();
                let foot = text.iter().position(|line| line.starts_with(FOOTER)).expect("footer");
                let blank = text[..foot].iter().rev().take_while(|line| line.is_empty()).count();
                assert!(
                    blank <= 3,
                    "{terminal:?}, {before} and {growth} rows, {key:?}, {lines} lines: {text:#?}"
                );
            }
        }
    }
}

#[test]
fn a_line_printed_under_a_small_menu_moves_it_to_the_main_screen() {
    for terminal in APART {
        let mut inline = app(terminal);
        press(&mut inline, b"/");
        show(&mut inline, 6);
        inline.write(2);
        inline.paint(6, None);
        assert!(!inline.screen.shows_alternate());
        assert_no_gap(&inline);
        inline.assert_footer_at_the_foot();
        inline.assert_one_footer();
    }
}

/// `WezTerm` moves a cursor in the first column a row up with each new width, also on the screen that is
/// not shown.
#[test]
fn a_caret_in_the_first_column_is_found_again_under_a_menu() {
    for terminal in APART {
        let mut inline = app(terminal);
        inline.caret_column = 1;
        inline.paint(3, Some(1));
        show(&mut inline, 9);
        for columns in [30, 20, 34] {
            inline.resize(columns, ROWS);
            inline.paint(9, None);
        }
        inline.write(1);
        show(&mut inline, 3);
        if terminal == Emulated::Tmux {
            // How many rows it has wrapped and joined there in between is not known.
            assert_eq!(names(&inline.screen), inline.written);
        } else {
            inline.check();
        }
        inline.assert_one_footer();
    }
}

/// A terminal keeps the keyboard flags of each screen apart.
#[test]
fn a_menu_gets_the_keyboard_flags_of_the_main_screen_and_leaves_none() {
    for terminal in APART {
        let mut inline = app(terminal);
        let footer = inline.terminal.split_footer.as_mut().expect("footer");
        footer.keys = Keys::Flagged;
        let has = |bytes: &[u8], part: &[u8]| bytes.windows(part.len()).any(|found| found == part);
        assert!(has(&footer.set_rows((COLUMNS, ROWS), 9), b"\x1b[?1049h\x1b[=5;1u"));
        assert!(has(&footer.set_rows((COLUMNS, ROWS), 3), b"\x1b[=0;1u\x1b[?1049l"));
    }
}

/// The pictures of a menu go with its screen, so Ghostty is not sent to the other one for each line.
#[test]
fn lines_printed_under_a_menu_in_ghostty_wait_and_are_printed_together() {
    let mut inline = app(Emulated::Ghostty);
    show(&mut inline, 9);
    let menu = inline.screen.visible();
    for _ in 0..3 {
        inline.write(1);
        assert_eq!(inline.screen.visible(), menu, "the menu stays as it is");
    }
    assert!(!inline.terminal.held_lines_are_due());
    inline.print_held();
    assert_eq!(names(&inline.screen), inline.written);
    inline.paint(9, None);
    assert_eq!(inline.screen.visible()[..3], inline.written[11..], "above the menu");

    // What waits is printed at once by all that leaves the menu, and when it is too much.
    inline.write(2);
    show(&mut inline, 3);
    assert_eq!(names(&inline.screen), inline.written);
    assert_no_gap(&inline);
    show(&mut inline, 9);
    inline.write(2);
    for _ in 0..2 {
        let long = ["x".repeat(20_000)];
        inline.terminal.write_above(&long, &AtomicBool::new(false)).expect("write above");
        inline.drain();
    }
    assert_eq!(names(&inline.screen), inline.written);
    inline.write(2);
    inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
    inline.drain();
    assert_eq!(names(&inline.screen), inline.written);
}

/// The app lays out for the taller pane of a moment ago, which has no room for that any more.
#[test]
fn a_height_made_for_a_taller_pane_that_is_gone_keeps_no_menu_off_the_alternate_screen() {
    let mut inline = app(Emulated::Tmux);
    inline.resize(COLUMNS, 5);
    inline.set_rows(10);
    show(&mut inline, 5);
    inline.resize(COLUMNS, 14);
    show(&mut inline, 10);
    assert!(inline.screen.shows_alternate());
    inline.check();
}
