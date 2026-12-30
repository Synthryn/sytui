use std::sync::atomic::AtomicBool;

use super::super::{NativeTerminal, SplitFooterSettings};
use super::support::*;

fn footer_terminal(footer_rows: u16) -> NativeTerminal {
    let mut terminal = NativeTerminal::new_injected(10, 8, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 8, 8, 16, 80, 128)
        .expect("trusted test evidence");
    terminal.enable_split_footer(SplitFooterSettings {
        rows: footer_rows,
        ..SplitFooterSettings::default()
    });
    terminal
}

fn count(output: &[u8], needle: &[u8]) -> usize {
    output.windows(needle.len()).filter(|window| *window == needle).count()
}

fn write_fixture(terminal: &mut NativeTerminal, rows: u32, top: i32) -> Vec<u8> {
    let rect = sytui_engine::PaintRect::new(0, top, 8, 16);
    terminal
        .write_committed_graphics_frame(
            b"cells",
            Some(&sized_graphics_fixture(0, rows, (rect.width, rect.height), rect, Some(rect))),
            8,
            &AtomicBool::new(false),
        )
        .expect("footer graphics frame");
    terminal.take_output(usize::MAX).expect("output")
}

#[test]
fn footer_image_is_placed_at_the_footer_origin_with_its_half_row_lift() {
    let mut terminal = footer_terminal(5);
    let output = write_fixture(&mut terminal, 5, 8);

    assert_eq!(count(&output, b"a=p,"), 1, "the footer takes the pixel route");
    // The footer starts at terminal row 3 (zero-based): addressed once for its cells and once for
    // the placement, whose half row of lift stays in the cell.
    assert_eq!(count(&output, b"\x1b[4;1H"), 2);
    assert!(String::from_utf8_lossy(&output).contains("Y=8"));
}

#[test]
fn footer_resize_retires_the_placements_before_the_region_moves() {
    let mut terminal = footer_terminal(5);
    write_fixture(&mut terminal, 5, 0);

    terminal.set_footer_rows(6, &AtomicBool::new(false)).expect("grow");
    let output = terminal.take_output(usize::MAX).expect("grow output");
    let deleted = output.windows(4).position(|window| window == b"a=d,").expect("delete");
    let moved = output.windows(4).position(|window| window == b"\x1b[2K").expect("erase");
    assert!(deleted < moved, "deleted before the footer rows move");

    let output = write_fixture(&mut terminal, 6, 0);
    assert_eq!(count(&output, b"a=p,"), 1);
    assert_eq!(count(&output, b"\x1b[3;1H"), 2, "re-placed at the grown footer's origin");
}

#[test]
fn scrolling_rows_above_never_moves_a_footer_image_into_history() {
    let mut terminal = footer_terminal(5);
    let drawn = write_fixture(&mut terminal, 5, 8);
    let placement = |output: &[u8]| {
        let text = String::from_utf8_lossy(output).into_owned();
        let put = text.find("\x1b_Ga=p,").expect("placement");
        let cursor = text[..put].rfind("\x1b[").expect("cursor");
        let end = put + text[put..].find("\x1b\\").expect("end");
        text[cursor..end].to_owned()
    };

    // Making room scrolls the whole screen, and inserted lines do not bring an image back down.
    terminal.write_above(&["done".to_owned()], &AtomicBool::new(false)).expect("commit");
    let output = terminal.take_output(usize::MAX).expect("output");
    assert_eq!(placement(&output), placement(&drawn), "placed again where it was");
    assert_eq!(count(&output, b"a=t,"), 0, "without its pixels");
    let at = |needle: &[u8]| {
        output.windows(needle.len()).position(|window| window == needle).expect("present")
    };
    assert!(at(b"\x1b[?2026h") < at(b"a=d,"), "in one update");
    assert!(at(b"a=d,") < at(b"\n") && at(b"done") < at(b"a=p,"));
    assert!(at(b"a=p,") < at(b"\x1b[?2026l"));

    // A footer that fills the screen scrolls it whole, images included.
    let mut terminal = footer_terminal(8);
    write_fixture(&mut terminal, 8, 0);
    terminal.write_above(&["done".to_owned()], &AtomicBool::new(false)).expect("commit");
    let output = terminal.take_output(usize::MAX).expect("output");
    let deleted = output.windows(4).position(|window| window == b"a=d,").expect("delete");
    let scrolled = output.windows(2).position(|window| window == b"\r\n").expect("scroll");
    assert!(deleted < scrolled);

    terminal.clear_scrollback(&AtomicBool::new(false)).expect("clear");
}

#[test]
fn full_screen_placement_and_layout_geometry_are_untouched() {
    let mut terminal = NativeTerminal::new_injected(10, 8, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 8, 8, 16, 80, 128)
        .expect("trusted test evidence");
    let full = terminal.layout_graphics_geometry().expect("geometry");
    assert_eq!((full.rows, full.window_height), (8, 128));

    let output = write_fixture(&mut terminal, 8, 8);
    assert_eq!(count(&output, b"\x1b[1;1H"), 1, "no footer offset in full-screen mode");
    assert!(String::from_utf8_lossy(&output).contains("Y=8"));

    terminal.enable_split_footer(SplitFooterSettings { rows: 3, ..SplitFooterSettings::default() });
    let footer = terminal.layout_graphics_geometry().expect("geometry");
    assert_eq!((footer.rows, footer.window_height), (3, 48));
}

#[test]
fn a_footer_under_the_cursor_reports_the_cells_it_is_drawn_in() {
    let mut terminal = footer_terminal(5);
    assert_eq!(terminal.observation().render_backend, "kitty");

    terminal.enable_split_footer(SplitFooterSettings {
        rows: 5,
        anchor_cursor: true,
        ..SplitFooterSettings::default()
    });
    let observed = terminal.observation();
    assert_eq!(observed.render_backend, "cell");
    assert_eq!(observed.graphics_proof, "cells");
}
