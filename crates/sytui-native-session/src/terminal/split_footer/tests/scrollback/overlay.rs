//! A menu or a page in tmux, which cannot take lines back out of its scrollback.

use super::*;

/// tmux with an alternate screen, ten printed lines and a footer of three rows.
fn app() -> Inline {
    let mut inline = Inline::new(false, 1, Emulated::Tmux);
    answer_alternate_screen(&mut inline.terminal);
    inline.write(10);
    inline
}

/// The footer takes `rows` rows and is drawn.
fn show(inline: &mut Inline, rows: u16) {
    inline.set_rows(rows);
    inline.paint(rows, None);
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
    let mut inline = app();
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

#[test]
fn a_menu_may_change_its_height_and_a_page_may_take_the_whole_screen() {
    let mut inline = app();
    for rows in [9, 6, 8, 12, 5, 3] {
        show(&mut inline, rows);
        assert_eq!(inline.screen.shows_alternate(), rows > 3, "{rows}");
        inline.assert_footer_at_the_foot();
        assert_no_gap(&inline);
    }
}

#[test]
fn lines_printed_under_an_open_menu_are_above_it_and_in_the_scrollback() {
    let mut inline = app();
    show(&mut inline, 8);
    inline.write(2);
    inline.paint(8, None);
    assert_eq!(inline.screen.visible()[..4], inline.written[9..], "above the menu");
    inline.write(20);
    show(&mut inline, 3);
    assert_no_gap(&inline);
}

#[test]
fn a_reply_that_grows_row_by_row_can_be_scrolled_to() {
    let mut inline = app();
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

#[test]
fn a_resize_under_an_open_menu_moves_no_line() {
    for sizes in
        [[(COLUMNS, 7), (COLUMNS, 16)], [(COLUMNS, 16), (COLUMNS, 9)], [(20, 12), (60, 14)]]
    {
        let mut inline = app();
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

#[test]
fn an_exit_and_a_suspension_give_the_main_screen_back() {
    let mut inline = app();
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
    let mut inline = app();
    for rows in 4..=10 {
        show(&mut inline, rows);
    }
    for rows in [6, 5] {
        inline.resize(COLUMNS, rows);
        show(&mut inline, rows);
    }
    inline.resize(COLUMNS, 14);
    // The app draws on until it has laid the footer out for the new size.
    inline.paint(5, None);
    show(&mut inline, 10);
    assert!(!inline.screen.shows_alternate());
    inline.check();
    inline.assert_footer_at_the_foot();

    // A menu that opens after that is one.
    show(&mut inline, 3);
    show(&mut inline, 10);
    assert!(inline.screen.shows_alternate());
}
