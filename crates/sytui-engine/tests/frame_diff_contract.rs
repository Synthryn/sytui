#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CursorShape, DiffOperation, LayoutRect, PaintSurface, ScreenBuffer, TextCursor,
    TextLayoutOptions, TextRun, TextRunBuffer, TextSelection, TextStyle, VisualLayer, compose,
    default_unicode_profile, diff_frames,
};

fn screen(value: &str, columns: usize, style: u64) -> ScreenBuffer {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame");
    ScreenBuffer::from_frame(&frame).expect("screen")
}

fn screen_with_options(
    value: &str,
    columns: usize,
    style: u64,
    options: TextLayoutOptions,
) -> ScreenBuffer {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, options)
        .expect("text frame");
    ScreenBuffer::from_frame(&frame).expect("screen")
}

fn frame(value: &str, columns: usize, style: u64) -> sytui_engine::TextFrame {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame")
}

#[test]
fn equal_screens_produce_a_noop_diff() {
    let before = screen("same", 4, 1);
    let after = screen("same", 4, 1);
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert!(diff.is_noop());
}

#[test]
fn sparse_changes_emit_one_span_without_copying_unchanged_rows() {
    let before = screen("abcd", 4, 1);
    let after = screen("abXd", 4, 1);
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert_eq!(diff.operation_count(), 1);
    let DiffOperation::ReplaceSpan(replacement) = &diff.operations()[0] else {
        panic!("expected replacement")
    };
    assert_eq!((replacement.row, replacement.column, replacement.old_width), (0, 2, 1));
    assert_eq!(replacement.new.as_ref().expect("new glyph").text.as_ref(), "X");
}

#[test]
fn wide_span_changes_remain_atomic() {
    let before = screen("界", 3, 1);
    let after = screen("a", 3, 1);
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert_eq!(diff.operation_count(), 1);
    let DiffOperation::ReplaceSpan(replacement) = &diff.operations()[0] else {
        panic!("expected replacement")
    };
    assert_eq!((replacement.column, replacement.old_width), (0, 2));
    assert_eq!(replacement.new.as_ref().expect("new glyph").width, 1);
}

#[test]
fn shifted_wide_composition_emits_clear_then_redraw() {
    let wide = frame("界", 3, 1);
    let before = compose(
        4,
        1,
        &[PaintSurface::new(wide.clone(), VisualLayer::Content, 0).with_origin(1, 0)],
    )
    .expect("before composition");
    let after =
        compose(4, 1, &[PaintSurface::new(wide, VisualLayer::Content, 0).with_origin(0, 0)])
            .expect("after composition");

    let diff = diff_frames(Some(before.screen()), after.screen()).expect("diff");

    assert!(matches!(
        diff.operations(),
        [
            DiffOperation::ReplaceSpan(clear),
            DiffOperation::ReplaceSpan(redraw),
        ] if clear.row == 0
            && clear.column == 1
            && clear.old_width == 2
            && clear.new.is_none()
            && redraw.row == 0
            && redraw.column == 0
            && redraw.old_width == 0
            && redraw.new.as_ref().is_some_and(|patch| patch.text.as_ref() == "界")
    ));
}

#[test]
fn metadata_only_changes_emit_one_atomic_replacement() {
    let before = screen("a界", 4, 1);
    let after = screen_with_options(
        "a界",
        4,
        1,
        TextLayoutOptions {
            selection: Some(TextSelection::new(1, 4).expect("selection")),
            cursor: Some(TextCursor::new(1, CursorShape::Underline, true)),
        },
    );
    let diff = diff_frames(Some(&before), &after).expect("diff");

    assert_eq!(diff.operation_count(), 1);
    let DiffOperation::ReplaceSpan(replacement) = &diff.operations()[0] else {
        panic!("expected replacement")
    };
    assert_eq!((replacement.row, replacement.column, replacement.old_width), (0, 1, 2));
    let patch = replacement.new.as_ref().expect("metadata patch");
    assert_eq!(patch.text.as_ref(), "界");
    assert_eq!(patch.width, 2);
    assert_eq!(patch.style, TextStyle::new(1));
    assert!(patch.selected);
    assert!(patch.cursor);
}

#[test]
fn clearing_a_wide_span_reports_its_complete_old_width() {
    let before = screen("界", 3, 1);
    let after = screen("", 3, 1);
    let diff = diff_frames(Some(&before), &after).expect("diff");

    assert_eq!(diff.operation_count(), 1);
    let DiffOperation::ReplaceSpan(replacement) = &diff.operations()[0] else {
        panic!("expected replacement")
    };
    assert_eq!((replacement.row, replacement.column, replacement.old_width), (0, 0, 2));
    assert!(replacement.new.is_none());
}

#[test]
fn resize_is_emitted_before_new_frame_contents() {
    let before = screen("old", 3, 1);
    let after = screen("new\nx", 4, 1);
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert_eq!(diff.operations().first(), Some(&DiffOperation::Resize { columns: 4, rows: 2 }));
}

#[test]
fn first_frame_writes_only_occupied_spans() {
    let after = screen("a", 3, 1);
    let diff = diff_frames(None, &after).expect("diff");
    assert_eq!(diff.operation_count(), 1);
    assert!(!diff.is_noop());
}

#[test]
fn styled_empty_cells_emit_one_contiguous_style_replacement() {
    let style = TextStyle::new((1_u64 << 63) | (5 << 33));
    let empty = TextRun::new("", TextStyle::default()).expect("empty run");
    let frame = TextRunBuffer::new(&[empty], default_unicode_profile())
        .expect("text buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("empty frame");
    let after = compose(
        4,
        2,
        &[PaintSurface::new(frame, VisualLayer::Content, 0)
            .with_origin(0, 0)
            .with_background(LayoutRect { x: 0, y: 0, width: 4, height: 2 }, style)],
    )
    .expect("styled screen");

    let diff = diff_frames(None, after.screen()).expect("diff");

    assert_eq!(diff.operation_count(), 2);
    assert!(diff.operations().iter().all(|operation| matches!(
        operation,
        DiffOperation::ReplaceStyle(replacement)
            if replacement.column == 0 && replacement.width == 4 && replacement.style == style
    )));
}

#[test]
fn opaque_fill_repaints_after_clearing_an_underlying_glyph() {
    let style = TextStyle::new((1_u64 << 63) | (5 << 33));
    let glyph = TextRun::new("x", TextStyle::new(1)).expect("glyph run");
    let glyph_frame = TextRunBuffer::new(&[glyph], default_unicode_profile())
        .expect("glyph buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("glyph frame");
    let before =
        compose(4, 1, &[PaintSurface::new(glyph_frame, VisualLayer::Content, 0).with_origin(2, 0)])
            .expect("underlay");
    let empty = TextRun::new("", TextStyle::default()).expect("empty run");
    let empty_frame = TextRunBuffer::new(&[empty], default_unicode_profile())
        .expect("empty buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("empty frame");
    let after = compose(
        4,
        1,
        &[PaintSurface::new(empty_frame, VisualLayer::Popover, 0)
            .with_origin(0, 0)
            .with_background(LayoutRect { x: 0, y: 0, width: 4, height: 1 }, style)],
    )
    .expect("opaque overlay");

    let diff = diff_frames(Some(before.screen()), after.screen()).expect("diff");

    // The fill's style run overwrites the old glyph cell, so no separate clear is emitted and
    // the pieces split around that glyph join into one run.
    assert!(matches!(
        diff.operations(),
        [DiffOperation::ReplaceStyle(fill)] if fill.column == 0 && fill.width == 4 && fill.style == style
    ));
}

#[test]
fn glyphs_replaced_by_a_styled_fill_are_repainted_once_as_one_run() {
    let fill = TextStyle::new((1_u64 << 63) | (272 << 33));
    let before = screen("abcd", 4, 1);
    let empty = TextRun::new("", TextStyle::default()).expect("empty run");
    let empty_frame = TextRunBuffer::new(&[empty], default_unicode_profile())
        .expect("buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("frame");
    let after = compose(
        4,
        1,
        &[PaintSurface::new(empty_frame, VisualLayer::Popover, 0)
            .with_origin(0, 0)
            .with_background(LayoutRect { x: 0, y: 0, width: 4, height: 1 }, fill)],
    )
    .expect("opaque fill");

    let diff = diff_frames(Some(&before), after.screen()).expect("diff");

    // No clear-then-fill pair per cell, and the per-cell fills (split at each old glyph) join up.
    assert_eq!(diff.operation_count(), 1, "{:?}", diff.operations());
    let DiffOperation::ReplaceStyle(run) = &diff.operations()[0] else {
        panic!("expected one style run, got {:?}", diff.operations());
    };
    assert_eq!((run.row, run.column, run.width, run.style), (0, 0, 4, fill));
}
