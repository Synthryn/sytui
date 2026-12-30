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
