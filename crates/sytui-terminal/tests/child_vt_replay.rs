//! Recordings of what full-screen programs write, replayed against the screen a terminal shows.

use std::error::Error;

use sytui_terminal::{ChildVtStyle, ChildVtSurface};

/// The rows of the screen after `recording`, without trailing blanks.
fn replay(columns: usize, rows: usize, recording: &[u8]) -> Result<Vec<String>, Box<dyn Error>> {
    let mut surface = ChildVtSurface::new(columns, rows)?;
    surface.feed(recording)?;
    let frame = surface.frame();
    Ok((0..rows)
        .map(|row| {
            let cells = (0..columns).map(|column| frame.text_at(row, column).unwrap_or(" "));
            cells.collect::<String>().trim_end().to_owned()
        })
        .collect())
}

#[test]
fn an_ncurses_dialog_draws_its_box_on_the_alternate_screen() {
    let recording =
        b"\x1b[?1049h\x1b[H\x1b[2J\x1b(0lqqqk\x1b[2;1Hx\x1b[3Cx\x1b[3;1Hmqqqj\x1b(B\x1b[2;2HOK";
    assert_eq!(replay(10, 3, recording).expect("replay"), ["┌───┐", "│OK │", "└───┘"]);
}

#[test]
fn a_pager_scrolls_only_its_region_and_addresses_rows_from_its_top() {
    let recording = b"top\x1b[5;1Hbottom\x1b[2;4r\x1b[?6h\x1b[1;1Ha\r\nb\r\nc\r\nd\x1b[?6l\x1b[r";
    assert_eq!(replay(10, 5, recording).expect("replay"), ["top", "b", "c", "d", "bottom"]);
}

#[test]
fn tabs_autowrap_off_and_relative_moves_place_text_where_a_terminal_would() {
    let recording = b"a\tb\r\n\x1b[?7labcdefghijklmnop\x1b[?7h\r\n1\x1b[2a2\x1b[1e3";
    assert_eq!(
        replay(12, 4, recording).expect("replay"),
        ["a       b", "abcdefghijkp", "1  2", "    3"]
    );
}

#[test]
fn colours_written_with_colons_are_kept() {
    let mut surface = ChildVtSurface::new(4, 1).expect("surface");
    surface.feed(b"\x1b[38:2::10:20:30mx\x1b[0m\x1b[48:5:200my").expect("colours");
    assert_eq!(
        surface.model().style_at(0, 0),
        Some(&ChildVtStyle { params: vec![38, 2, 10, 20, 30] })
    );
    assert_eq!(surface.model().style_at(0, 1), Some(&ChildVtStyle { params: vec![48, 5, 200] }));
}

/// The history of the primary screen, oldest first.
fn history(surface: &ChildVtSurface) -> Vec<String> {
    let rows = surface.model().scrollback().iter();
    rows.map(|row| row.iter().filter_map(|cell| cell.text()).collect()).collect()
}

#[test]
fn a_full_feed_of_short_lines_loses_none_of_them() {
    let mut recording = b"y\r\n".repeat(20_000);
    recording.extend_from_slice(b"end");
    assert_eq!(replay(4, 2, &recording).expect("replay"), ["y", "end"]);
}

#[test]
fn bytes_that_are_no_text_show_as_replacement_characters() {
    let recording = b"a\xffb\xc3(c\xc0\xafd\xed\xa0\x80e";
    assert_eq!(
        replay(20, 1, recording).expect("replay"),
        ["a\u{fffd}b\u{fffd}(c\u{fffd}\u{fffd}d\u{fffd}\u{fffd}\u{fffd}e"]
    );
}

#[test]
fn controls_inside_a_sequence_are_carried_out_and_the_sequence_goes_on() {
    assert_eq!(replay(10, 1, b"A B\x1b[2\x08CD").expect("replay"), ["A B D"]);
    assert_eq!(replay(10, 2, b"a\x1b[\n2Cb").expect("replay"), ["a", "   b"]);
}

#[test]
fn the_alignment_pattern_fills_the_screen_and_is_no_cursor_restore() {
    let recording = b"\x1b[2;3r\x1b#8\x1b[3;1H\nz";
    assert_eq!(replay(3, 3, recording).expect("replay"), ["EEE", "EEE", "z"]);
}

#[test]
fn an_unknown_style_code_leaves_the_others_in_force() {
    let mut surface = ChildVtSurface::new(4, 1).expect("surface");
    let recording = b"\x1b[31;63;1ma\x1b[38;5mb\x1b[99mc\
        \x1b[0;1;3;4;7;9;0;38;2;1;2;3;48;2;4;5;6md";
    surface.feed(recording).expect("styles");
    let style = |column| surface.model().style_at(0, column).expect("style").params.clone();
    assert_eq!(style(0), [1, 31]);
    assert_eq!(style(1), [1, 31], "a colour cut short is not a reset");
    assert_eq!(style(2), [1, 31], "nothing known is not a reset");
    assert_eq!(style(3), [38, 2, 1, 2, 3, 48, 2, 4, 5, 6]);
}

#[test]
fn a_soft_reset_keeps_the_screen_and_restores_the_defaults() {
    let mut surface = ChildVtSurface::new(3, 3).expect("surface");
    surface.feed(b"ab\x1b[31m\x1b[2;3r\x1b[?6h\x1b[?25l\x1b[4h\x1b(0\x1b[!p").expect("feed");
    assert!(surface.model().cursor().visible);
    surface.feed(b"\x1b[1;1Hq\x1b[3;1H\nz").expect("feed");
    assert_eq!(surface.model().text_at(2, 0), Some("z"), "the whole screen scrolls again");
    assert_eq!(history(&surface), ["qb"], "no insert mode, origin mode or line drawing is left");
    assert_eq!(surface.model().style_at(2, 0), Some(&ChildVtStyle::default()));
}

#[test]
fn a_tab_at_the_last_column_leaves_the_waiting_wrap() {
    assert_eq!(replay(4, 2, b"abcd\tx").expect("replay"), ["abcd", "x"]);
}

#[test]
fn a_cursor_restore_brings_back_the_character_set_or_the_defaults() {
    assert_eq!(replay(8, 1, b"\x1b(0\x1b7\x1b(Bq\x1b8q").expect("replay"), ["─"]);
    assert_eq!(replay(8, 2, b"ab\r\ncd\x1b8X").expect("replay"), ["Xb", "cd"]);
}

#[test]
fn rows_leaving_the_top_of_the_primary_screen_are_kept() {
    let mut surface = ChildVtSurface::new(3, 4).expect("surface");
    surface.feed(b"1\r\n2\r\n3\r\nbar\x1b[1;3r\x1b[3;1H\n\x1b[S").expect("a region from the top");
    assert_eq!(history(&surface), ["1", "2"]);
    assert_eq!(surface.model().text_at(3, 0), Some("b"), "the row below the region stays");

    let mut surface = ChildVtSurface::new(3, 2).expect("surface");
    surface.feed(b"\x1b[?1049h1\r\n2\r\n3\r\n4\x1b[2S").expect("alternate screen");
    assert!(history(&surface).is_empty(), "the alternate screen has no history");
}

#[test]
fn a_shorter_screen_keeps_the_newest_lines_and_the_older_ones_as_history() {
    let mut surface = ChildVtSurface::new(8, 4).expect("surface");
    surface.feed(b"one\r\ntwo\r\nthree\r\n$ ").expect("lines");
    surface.resize(8, 2).expect("resize");
    assert_eq!(surface.model().text(), "three\n$ ");
    assert_eq!(surface.model().cursor().row, 1);
    assert_eq!(history(&surface), ["one", "two"]);
}

#[test]
fn a_wider_screen_continues_the_line_that_waited_to_wrap() {
    let mut surface = ChildVtSurface::new(4, 2).expect("surface");
    surface.feed(b"abcd").expect("full row");
    surface.resize(6, 2).expect("resize");
    surface.feed(b"e").expect("more text");
    assert_eq!(surface.model().text_at(0, 4), Some("e"));
}

#[test]
fn a_shorter_alternate_screen_keeps_its_top_rows() {
    let mut surface = ChildVtSurface::new(8, 4).expect("surface");
    surface.feed(b"\x1b[?1049htitle\x1b[4;1Hstatus").expect("lines");
    surface.resize(8, 2).expect("resize");
    assert_eq!(surface.model().text_at(0, 0), Some("t"));
    assert_eq!(surface.model().cursor().row, 1);
}

#[test]
fn rows_stay_in_place_however_far_the_screen_has_scrolled() {
    let mut surface = ChildVtSurface::new(4, 5).expect("surface");
    surface.feed(b"\x1b[1;1Htop\x1b[5;1Hbot\x1b[2;4r\x1b[4;1H").expect("region");
    let mut held = None;
    for line in 0..23 {
        surface.feed(format!("\r\n{line}").as_bytes()).expect("line");
        if line == 11 {
            held = Some(surface.frame());
        }
    }
    assert_eq!(surface.model().text(), "top\n20\n21\n22\nbot");
    assert_eq!(held.expect("frame").text_at(3, 1), Some("1"), "a held frame does not move");
    // Scroll the whole screen until its window has returned to the front, then change the size.
    surface.feed(b"\x1b[r\x1b[5;1H").expect("full screen");
    for line in 0..13 {
        surface.feed(format!("\r\n{line}").as_bytes()).expect("line");
    }
    assert_eq!(surface.model().text(), "8\n9\n10\n11\n12");
    surface.resize(4, 2).expect("resize");
    assert_eq!(surface.model().text(), "11\n12");
    assert_eq!(history(&surface).last().map(String::as_str), Some("10"));
}

#[test]
fn a_run_of_text_clears_the_wide_graphemes_it_cuts_and_wraps_past_the_edge() {
    let mut surface = ChildVtSurface::new(6, 3).expect("surface");
    surface.feed("日日日\x1b[1;2Habc".as_bytes()).expect("run over wide graphemes");
    assert_eq!(surface.model().text(), "abc日\n\n");
    assert_eq!(surface.frame().text_at(0, 1), Some("a"));
    surface.feed(b"\x1b[2;3H123456789").expect("run past two edges");
    assert_eq!(surface.model().text(), "abc日\n1234\n56789");
}
