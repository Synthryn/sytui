use std::fmt::Write as _;

use sytui_protocol::CellSurfaceError;
use sytui_terminal::{
    CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION, ChildVtCellRole, ChildVtModelLimits, ChildVtStyle,
    ChildVtSurface, ChildVtSurfaceError, ChildVtSurfaceErrorKind, ChildVtSurfaceLimits,
    ChildVtSurfaceRect, ChildVtSurfaceState,
};

#[test]
fn output_is_sanitized_and_hostile_strings_never_reach_the_surface() {
    let mut surface = ChildVtSurface::new(8, 2).expect("surface limits");
    let output = b"ok\x1b]0;title\x07\x1b_Gi=1;payload\x1b\\\x1bPimage\x1b\\\x1b[?2J\x1b[31mred";
    let update = surface.feed(output).expect("bounded output");

    assert_eq!(update.frame.text_at(0, 0), Some("o"));
    assert_eq!(update.frame.text_at(0, 1), Some("k"));
    assert_eq!(update.frame.text_at(0, 2), Some("r"));
    assert_eq!(update.frame.text_at(0, 3), Some("e"));
    assert_eq!(update.frame.text_at(0, 4), Some("d"));
    assert!(update.diagnostics().iter().any(|diagnostic| {
        matches!(
            diagnostic.family,
            sytui_terminal::ChildVtControlFamily::Osc
                | sytui_terminal::ChildVtControlFamily::Apc
                | sytui_terminal::ChildVtControlFamily::Dcs
        )
    }));
    assert!(!surface.model().text().contains('\x1b'));
}

#[test]
fn unsupported_image_strings_do_not_consume_following_cells_or_cursor_state() {
    let mut surface = ChildVtSurface::new(8, 2).expect("surface limits");
    let update = surface
        .feed(b"a\x1b_Ga=T,f=100;encoded-image\x1b\\\x1b[2;4Hxy\x1b[?25l")
        .expect("bounded output");

    assert_eq!(update.frame.text_at(0, 0), Some("a"));
    assert_eq!(update.frame.text_at(1, 3), Some("x"));
    assert_eq!(update.frame.text_at(1, 4), Some("y"));
    assert_eq!(
        update.frame.cursor(),
        sytui_terminal::ChildVtCursorState { row: 1, column: 5, visible: false }
    );
    assert!(update.diagnostics().iter().any(|diagnostic| {
        diagnostic.family == sytui_terminal::ChildVtControlFamily::Apc
            && diagnostic.kind == sytui_terminal::ChildVtDiagnosticKind::Unsupported
    }));
}

#[test]
fn copied_region_keeps_wide_graphemes_atomic_and_isolated() {
    let mut surface = ChildVtSurface::new(6, 2).expect("surface limits");
    surface.feed("a界b".as_bytes()).expect("child output");

    let complete = surface.copy_region(ChildVtSurfaceRect::new(1, 0, 3, 1)).expect("region");
    assert_eq!(complete.columns(), 3);
    assert_eq!(complete.text_at(0, 0), Some("界"));
    assert_eq!(
        complete.cell(0, 1).expect("continuation").role(),
        ChildVtCellRole::Continuation { head_column: 0 }
    );

    let clipped = surface.copy_region(ChildVtSurfaceRect::new(2, 0, 1, 1)).expect("region");
    assert!(clipped.cells().iter().all(sytui_terminal::ChildVtCell::is_empty));
}

#[test]
fn resize_input_exit_and_cleanup_are_deterministic() {
    let mut surface = ChildVtSurface::new(4, 2).expect("surface limits");
    let input = surface.admit_input(b"\x1b[A").expect("input handoff");
    assert_eq!(input.bytes(), b"\x1b[A");
    surface.feed(b"before").expect("output");
    surface.resize(2, 3).expect("resize");
    let update = surface.finish().expect("exit");
    assert_eq!(surface.state(), ChildVtSurfaceState::Exited);
    assert_eq!(update.frame.columns(), 2);
    assert!(matches!(surface.feed(b"late"), Err(ChildVtSurfaceError::InvalidState { .. })));
    assert!(matches!(surface.admit_input(b"late"), Err(ChildVtSurfaceError::InvalidState { .. })));
    let error = surface.admit_input(b"late").expect_err("input after exit is rejected");
    assert_eq!(error.kind(), ChildVtSurfaceErrorKind::InvalidState);
    assert_eq!(error.revision(), CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION);
    assert!(error.cell_surface_error().is_none());
    surface.cleanup();
    surface.cleanup();
    assert_eq!(surface.state(), ChildVtSurfaceState::Closed);
    assert!(matches!(
        surface.copy_region(ChildVtSurfaceRect::new(0, 0, 1, 1)),
        Err(ChildVtSurfaceError::InvalidState { .. })
    ));
}

#[test]
fn input_and_style_limits_are_admitted_before_mutation() {
    let limits = ChildVtSurfaceLimits {
        max_input_bytes: 2,
        max_region_cells: 2,
        model: ChildVtModelLimits { max_styles: 2, ..ChildVtModelLimits::DEFAULT },
        ..ChildVtSurfaceLimits::DEFAULT
    };
    let mut surface = ChildVtSurface::with_limits(2, 1, limits).expect("surface limits");
    let error = surface.admit_input(b"abc").expect_err("input limit");
    assert!(matches!(&error, ChildVtSurfaceError::InputLimitExceeded { actual: 3, maximum: 2 }));
    assert_eq!(error.kind(), ChildVtSurfaceErrorKind::InputLimitExceeded);
    assert!(error.cell_surface_error().is_none());
    surface.feed(b"\x1b[31mred").expect("one retained style");
    surface.feed(b"\r\x1b[32mgreen").expect("a style past the limit is ignored, not fatal");
    assert_eq!(surface.frame().text_at(0, 0), Some("n"));
    assert_eq!(surface.model().style_at(0, 0), Some(&ChildVtStyle { params: vec![31] }));
    let before = surface.frame();
    let oversized = format!("a{}", "\u{301}".repeat(2_048));
    let error = surface.feed(oversized.as_bytes()).expect_err("grapheme limit remains bounded");
    assert_eq!(error.code(), "child_vt_surface.model");
    assert_eq!(
        error.cell_surface_error().map(CellSurfaceError::code),
        Some("cell_surface.limit_exceeded")
    );
    assert_eq!(surface.frame(), before);
    assert!(matches!(
        surface.copy_region(ChildVtSurfaceRect::new(0, 0, 3, 1)),
        Err(ChildVtSurfaceError::RegionLimitExceeded { actual: 3, maximum: 2 })
    ));
    let error = surface
        .copy_region(ChildVtSurfaceRect::new(usize::MAX, 0, 1, 1))
        .expect_err("overflowing region is rejected");
    assert_eq!(error.kind(), ChildVtSurfaceErrorKind::ArithmeticOverflow);
    assert_eq!(
        error.cell_surface_error().map(CellSurfaceError::code),
        Some("cell_surface.arithmetic_overflow")
    );
    assert_eq!(surface.model().style_at(0, 0), Some(&ChildVtStyle { params: vec![31] }));
}

#[test]
fn styles_no_cell_shows_are_reclaimed_so_new_colours_keep_working() {
    let mut surface = ChildVtSurface::new(4, 2).expect("surface");
    for colour in 0..6_000_u32 {
        let sgr = format!("\r\x1b[38;2;{};{};0mx", colour / 256, colour % 256);
        surface.feed(sgr.as_bytes()).expect("true colour");
    }
    assert_eq!(
        surface.model().style_at(0, 0),
        Some(&ChildVtStyle { params: vec![38, 2, 23, 111, 0] })
    );
}

/// The style of a cell that shows only this colour.
#[expect(clippy::expect_used, reason = "a test helper fails at once")]
fn colour(number: usize) -> ChildVtStyle {
    let [_, red, green, blue] = u32::try_from(number).expect("a colour").to_be_bytes();
    ChildVtStyle { params: vec![38, 2, red.into(), green.into(), blue.into()] }
}

/// A screenful with another colour in every cell, starting at `first`.
#[expect(clippy::expect_used, reason = "a test helper fails at once")]
fn colourful(columns: usize, rows: usize, first: usize) -> String {
    let mut output = String::from("\x1b[H");
    for number in first..first + columns * rows {
        let [_, red, green, blue] = u32::try_from(number).expect("a colour").to_be_bytes();
        write!(output, "\x1b[38;2;{red};{green};{blue}mx").expect("text");
        if (number - first) % columns == columns - 1 && number - first + 1 < columns * rows {
            output.push_str("\r\n");
        }
    }
    output
}

#[test]
fn every_cell_of_a_screen_keeps_a_colour_of_its_own() {
    // A picture of half blocks on a large screen has more colours than the 4,096 kept before.
    let (columns, rows) = (160, 60);
    let mut surface = ChildVtSurface::new(columns, rows).expect("surface");
    surface.feed(b"history\r\n").expect("text");
    surface.feed("\r\n".repeat(rows).as_bytes()).expect("a line in the history");
    let history = surface.frame().scrollback().len();
    for first in [1, 20_001, 40_001] {
        for part in colourful(columns, rows, first).as_bytes().chunks(8_192) {
            surface.feed(part).expect("colours");
        }
        for (number, (row, column)) in
            (0..rows).flat_map(|row| (0..columns).map(move |column| (row, column))).enumerate()
        {
            let shown = surface.model().style_at(row, column);
            assert_eq!(shown, Some(&colour(first + number)), "row {row}, column {column}");
        }
    }
    assert_eq!(surface.frame().scrollback().len(), history, "the history stays");
}
