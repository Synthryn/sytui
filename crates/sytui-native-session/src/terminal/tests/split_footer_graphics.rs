use std::sync::atomic::AtomicBool;

use super::super::split_footer::tests::answer;
use super::super::split_footer::tests::screen::{Emulated, Screen};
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
    // The footer starts at terminal row 3 (zero-based). Only the placement addresses it, and its
    // half row of lift stays in the cell.
    assert_eq!(count(&output, b"\x1b[4;1H"), 1);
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
    assert_eq!(count(&output, b"\x1b[3;1H"), 1, "re-placed at the grown footer's origin");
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

/// A footer of three rows with a picture on its second one, under a shell that filled the screen.
struct Shown {
    terminal: NativeTerminal,
    screen: Screen,
}

/// The screen row of the picture: the footer covers rows 5 to 7 of 8.
const PICTURE_ROW: isize = 6;

impl Shown {
    fn new() -> Self {
        Self::started(footer_terminal(3), Emulated::default())
    }

    fn named(version: &str) -> Self {
        let mut terminal = footer_terminal(3);
        answer(&mut terminal, version);
        let kitty = version.starts_with("kitty");
        Self::started(terminal, if kitty { Emulated::Kitty } else { Emulated::Ghostty })
    }

    fn started(terminal: NativeTerminal, emulated: Emulated) -> Self {
        let mut shown = Self { terminal, screen: Screen::new(10, 8) };
        shown.screen.terminal = emulated;
        for line in 0..12 {
            shown.screen.apply(format!("line {line}\r\n").as_bytes());
        }
        shown.draw();
        assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW]);
        shown
    }

    /// The worker's order for a commit: pictures of a footer that moves go first.
    fn draw(&mut self) {
        self.terminal.retire_moved_footer_graphics(&AtomicBool::new(false));
        let rect = sytui_engine::PaintRect::new(0, 16, 8, 16);
        let proven = self.terminal.trusted_graphics_geometry().expect("proven graphics");
        let generation =
            (proven.session_generation, &*proven.route_generation, proven.resize_generation);
        let rows = self.terminal.footer_region().expect("footer").0;
        let plan = empty_graphics_plan((proven.columns.into(), rows.into()), generation);
        self.terminal
            .write_committed_graphics_frame(
                b"\x1b[2J\x1b[1;1H~one\x1b[3;1H~three",
                Some(&with_image(plan, 0, (64, 64), rect, Some(rect))),
                8,
                &AtomicBool::new(false),
            )
            .expect("footer frame");
        self.drain();
    }

    fn drain(&mut self) {
        let output = self.terminal.take_output(usize::MAX).expect("output");
        self.screen.apply(&output);
        for answer in std::mem::take(&mut self.screen.answers) {
            for record in sytui_terminal::InputParser::new().feed(answer.as_bytes(), 1).events {
                self.terminal.take_footer_size(&record);
            }
        }
    }

    /// The window changes, and the graphics proof comes back for its size.
    fn resize(&mut self, columns: u16, rows: u16) {
        self.terminal.resize(columns, rows).expect("resize");
        self.screen.resize(columns, rows);
        self.terminal.refresh_trusted_graphics_for_worker().expect("proof");
        if self.terminal.wants_footer_size() {
            self.terminal.ask_footer_size_first();
            self.drain();
        }
    }

    fn write(&mut self, lines: &[&str]) {
        let lines: Vec<String> = lines.iter().map(|line| (*line).to_owned()).collect();
        self.terminal.write_above(&lines, &AtomicBool::new(false)).expect("write above");
        self.drain();
    }
}

#[test]
fn rows_written_above_leave_the_footers_picture_on_its_row() {
    let mut shown = Shown::new();
    for item in ["a", "b", "c"] {
        shown.write(&[item]);
        assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW], "after {item}");
    }
    shown.write(&["d", "e", "f", "g", "h", "i", "j"]);
    assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW], "after a burst");
}

#[test]
fn a_footer_that_is_placed_again_does_not_leave_its_picture_where_the_screen_scrolled_it() {
    let mut shown = Shown::new();
    // Something else used the terminal, so the footer is put at the foot below what it wrote.
    shown.terminal.replay_modes(false, &AtomicBool::new(false)).expect("replay");
    shown.draw();
    assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW], "drawn again");

    shown.terminal.replay_modes(false, &AtomicBool::new(false)).expect("replay");
    shown.write(&["item"]);
    assert_eq!(shown.screen.picture_rows(), [0_isize; 0], "gone until the next frame");
    shown.draw();
    assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW], "drawn after the item");
}

#[test]
fn a_suspended_footer_leaves_no_picture_for_the_shell_to_scroll_under() {
    let mut shown = Shown::new();
    shown.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
    shown.drain();
    assert_eq!(shown.screen.picture_rows(), [0_isize; 0]);

    shown.screen.apply(b"$ fg\r\n");
    shown.terminal.resume().expect("resume");
    shown.draw();
    assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW], "only the new footer's");
}

/// Prints a row and expects it on the screen once, with no picture left at a stale place.
fn assert_prints(mut shown: Shown, case: &str) {
    shown
        .terminal
        .write_above(&["done".to_owned()], &AtomicBool::new(false))
        .unwrap_or_else(|error| panic!("{case}: {error}"));
    shown.drain();
    let printed = shown.screen.text().iter().filter(|line| *line == "done").count();
    assert_eq!(printed, 1, "{case}");
    assert!(shown.terminal.kept_footer_needs_redraw(false), "{case}: an exit now draws it");
    assert_eq!(shown.screen.picture_rows(), [0_isize; 0], "{case}");
}

#[test]
fn a_row_printed_between_a_resize_and_the_next_frame_is_not_lost() {
    for (columns, rows) in [(12, 8), (10, 10), (10, 8)] {
        for proven in [false, true] {
            let mut shown = Shown::new();
            shown.terminal.resize(columns, rows).expect("resize");
            shown.screen.resize(columns, rows);
            if proven {
                shown.terminal.refresh_trusted_graphics_for_worker().expect("proof");
            }
            assert_prints(shown, &format!("{columns}x{rows}, proven: {proven}"));
        }
    }
}

#[test]
fn a_row_printed_after_a_change_of_font_size_is_not_lost() {
    let mut shown = Shown::new();
    shown
        .terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 8, 10, 20, 100, 160)
        .expect("proof");
    assert_prints(shown, "larger cells");
}

/// A terminal that gets taller, or a Kitty that gets wider too, has blank rows below the footer, which
/// stays under the last line. Its picture and the pointer go by the row it is really on.
#[test]
fn a_footer_above_the_foot_has_its_picture_and_the_pointer_on_its_own_rows() {
    let kitty = "kitty(0.51.1)";
    for (version, sizes) in [
        (kitty, &[(10, 14)][..]),
        // The lines take a row each at ten columns, and two before that.
        (kitty, &[(5, 8), (10, 8)]),
        ("ghostty 1.4.0", &[(10, 30)]),
    ] {
        let mut shown = Shown::named(version);
        for &(columns, rows) in sizes {
            shown.resize(columns, rows);
            shown.draw();
        }
        let rows = sizes[sizes.len() - 1].1;
        let placed = |shown: &Shown, when: String| {
            let text = shown.screen.visible();
            let top = text.iter().position(|line| line == "~one").expect("the footer");
            let case = format!("{version} {sizes:?}, {when}: {text:#?}");
            assert_eq!(
                shown.screen.picture_rows(),
                [isize::try_from(top + 1).expect("row")],
                "{case}"
            );
            assert_eq!(shown.terminal.top_row().map(usize::from), Some(top), "{case}");
            top
        };
        // The row is known with the answer to the first frame, and the next one has the picture.
        shown.draw();
        assert!(placed(&shown, "drawn".to_owned()) + 3 < usize::from(rows), "above the foot");
        for printed in 1..8 {
            // The picture moves along in the same write, also where no frame comes between two.
            shown.write(&["item"]);
            placed(&shown, format!("{printed} printed"));
            if printed % 3 == 0 {
                shown.draw();
                placed(&shown, format!("{printed} printed, drawn"));
            }
        }
    }
}

/// Ghostty keeps the pictures of each screen apart, and those of the alternate one until it is left.
#[test]
fn a_menu_in_ghostty_has_its_picture_and_the_footer_gets_its_own_back() {
    let mut shown = Shown::named("ghostty 1.4.0");
    let cancel = AtomicBool::new(false);
    shown.terminal.set_footer_rows(8, &cancel).expect("menu");
    shown.draw();
    assert!(shown.screen.shows_alternate());
    assert_eq!(shown.screen.picture_rows(), [1], "the menu's");

    shown.write(&["printed"]);
    assert_eq!(shown.screen.picture_rows(), [1], "the line waits");
    shown.terminal.pass_time_for_test(1_000);
    assert!(shown.terminal.held_lines_are_due() && shown.terminal.print_held_lines());
    let output = shown.terminal.take_output(usize::MAX).expect("output");
    assert!(count(&output, b"\x1b[?2026h") == 1 && count(&output, b"\x1b[?2026l") == 0, "open");
    shown.screen.apply(&output);
    shown.draw();
    assert_eq!(shown.screen.picture_rows(), [1], "sent again");

    shown.terminal.set_footer_rows(3, &cancel).expect("closed");
    shown.drain();
    assert_eq!(shown.screen.picture_rows(), [0_isize; 0], "none is left on the main screen");
    shown.draw();
    assert_eq!(shown.screen.picture_rows(), [PICTURE_ROW], "the footer's");
    assert_eq!(shown.screen.text().iter().filter(|line| *line == "printed").count(), 1);
}
