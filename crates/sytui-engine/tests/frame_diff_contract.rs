#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    DiffOperation, ScreenBuffer, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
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
