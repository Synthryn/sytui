use super::rendering::absolute_coordinate;
use super::validation::MAX_OWNER_LENGTH;
use super::*;
use sytui_engine_text::{CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE};
use sytui_protocol::CellSurfaceErrorKind;

fn limits() -> CustomSurfaceLimits {
    CustomSurfaceLimits {
        max_cells: 32,
        max_output_spans: 64,
        max_runs: 32,
        max_text_bytes: 1024,
        max_text_units: 1024,
    }
}

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn input(profile: &str, columns: u32, rows: u32) -> CustomSurfaceRenderInput {
    CustomSurfaceRenderInput {
        columns,
        rows,
        clip: CustomSurfaceRect { column: 0, row: 0, width: columns, height: rows },
        origin: CustomSurfacePoint { column: 0, row: 0 },
        profile: profile.to_owned(),
        cells: Vec::new(),
        runs: Vec::new(),
        limits: limits(),
    }
}

#[test]
fn native_renderer_measures_cjk_and_clips_at_twenty_columns() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.runs.push(CustomSurfaceRunInput {
        column: 19,
        row: 0,
        text: String::from("·"),
        text_utf16: utf16("·"),
        wrap: false,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let output = render_custom_surface(request).expect("native render");
    assert!(!output.clipped);
    assert_eq!(output.runs[0].width, 1);

    let mut request = input(CJK_WIDE_UNICODE_PROFILE.id, 20, 1);
    request.runs.push(CustomSurfaceRunInput {
        column: 19,
        row: 0,
        text: String::from("·"),
        text_utf16: utf16("·"),
        wrap: false,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let output = render_custom_surface(request).expect("native render");
    assert!(output.clipped);
    assert_eq!(output.runs.len(), 0);
}

#[test]
fn native_renderer_wraps_without_splitting_graphemes() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 2, 3);
    request.runs.push(CustomSurfaceRunInput {
        column: 0,
        row: 0,
        text: String::from("a界b"),
        text_utf16: utf16("a界b"),
        wrap: true,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let output = render_custom_surface(request).expect("native render");
    assert_eq!(
        output.runs.iter().map(|run| (run.row, run.text.as_str(), run.width)).collect::<Vec<_>>(),
        vec![(0, "a", 1), (1, "界", 2), (2, "b", 1)]
    );
}

#[test]
fn native_renderer_rejects_cell_with_multiple_graphemes() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.cells.push(CustomSurfaceCellInput {
        column: 0,
        row: 0,
        text: String::from("ab"),
        text_utf16: utf16("ab"),
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let error = render_custom_surface(request).expect_err("multi-grapheme cell");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidShape);
    assert_eq!(error.protocol_error().code(), "cell_surface.invalid_shape");
}

#[test]
fn native_renderer_rejects_noncanonical_utf16_and_unsupported_colors() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.runs.push(CustomSurfaceRunInput {
        column: 0,
        row: 0,
        text: String::from("x"),
        text_utf16: utf16("y"),
        wrap: false,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let error = render_custom_surface(request).expect_err("contradictory UTF-16");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidContinuation);
    assert_eq!(error.protocol_error().code(), "cell_surface.invalid_continuation");

    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.runs.push(CustomSurfaceRunInput {
        column: 0,
        row: 0,
        text: String::from("x"),
        text_utf16: utf16("x"),
        wrap: false,
        style: Some(CustomSurfaceStyle {
            foreground: Some(String::from("ansi256:256")),
            background: None,
            attributes: Vec::new(),
        }),
        semantic_owner: None,
        hit_owner: None,
    });
    let error = render_custom_surface(request).expect_err("unsupported color");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidStyle);
    assert_eq!(error.protocol_error().code(), "cell_surface.invalid_style");
}

#[test]
fn native_renderer_bounds_repeated_retained_metadata() {
    let rows = 8_200;
    let text = "x\n".repeat(usize::try_from(rows).unwrap_or(usize::MAX));
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 1, rows);
    request.limits.max_cells = 1;
    request.limits.max_runs = 1;
    request.limits.max_output_spans = 65_536;
    request.limits.max_text_bytes = 100_000;
    request.limits.max_text_units = 100_000;
    request.runs.push(CustomSurfaceRunInput {
        column: 0,
        row: 0,
        text: text.clone(),
        text_utf16: utf16(&text),
        wrap: false,
        style: None,
        semantic_owner: Some("a".repeat(MAX_OWNER_LENGTH)),
        hit_owner: None,
    });

    let error = render_custom_surface(request).expect_err("retained metadata bound");
    assert_eq!(error.kind(), CellSurfaceErrorKind::LimitExceeded);
    assert_eq!(error.protocol_error().code(), "cell_surface.limit_exceeded");
}

#[test]
fn native_renderer_rejects_overlapping_runs() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.runs.extend([
        CustomSurfaceRunInput {
            column: 0,
            row: 0,
            text: String::from("ab"),
            text_utf16: utf16("ab"),
            wrap: false,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        },
        CustomSurfaceRunInput {
            column: 1,
            row: 0,
            text: String::from("x"),
            text_utf16: utf16("x"),
            wrap: false,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        },
    ]);
    let error = render_custom_surface(request).expect_err("overlap");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidBounds);
    assert_eq!(error.protocol_error().code(), "cell_surface.invalid_bounds");
}

#[test]
fn native_renderer_counts_lone_surrogates_as_malformed() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.runs.push(CustomSurfaceRunInput {
        column: 0,
        row: 0,
        text: String::from("a\u{fffd}"),
        text_utf16: vec![0x61, 0xd800],
        wrap: false,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let output = render_custom_surface(request).expect("lone surrogates are replaced");
    assert_eq!(output.malformed_text_clusters, 1);
    assert_eq!(output.runs[0].text, "a\u{fffd}");
}

#[test]
fn native_renderer_rejects_invalid_limits_with_a_stable_code() {
    let mut request = input(DEFAULT_UNICODE_PROFILE.id, 20, 1);
    request.limits.max_cells = 0;

    let error = render_custom_surface(request).expect_err("zero cell limit");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidLimit);
    assert_eq!(error.protocol_error().code(), "cell_surface.invalid_limit");
}

#[test]
fn native_renderer_reports_coordinate_arithmetic_overflow() {
    let error = absolute_coordinate(CustomSurfacePoint { column: i32::MAX, row: 0 }, 1, 0)
        .expect_err("surface column overflow");

    assert_eq!(error.kind(), CellSurfaceErrorKind::ArithmeticOverflow);
    assert_eq!(error.protocol_error().code(), "cell_surface.arithmetic_overflow");
}
