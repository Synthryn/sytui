#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CellRole, CursorShape, TextCursor, TextLayoutOptions, TextRun, TextRunBuffer, TextSelection,
    TextStyle, default_unicode_profile,
};

fn run(text: &str, style: u64) -> TextRun {
    TextRun::new(text, TextStyle::new(style)).expect("bounded text run")
}

#[test]
fn public_run_buffer_keeps_style_and_wide_cell_metadata() {
    let buffer = TextRunBuffer::new(&[run("a", 10), run("界", 20)], default_unicode_profile())
        .expect("buffer");
    let frame = buffer.layout(8, TextLayoutOptions::default()).expect("frame");

    assert_eq!(frame.spans().len(), 2);
    assert_eq!(frame.spans()[0].style(), TextStyle::new(10));
    assert_eq!(frame.spans()[1].style(), TextStyle::new(20));
    assert_eq!(frame.spans()[1].width(), 2);
    assert_eq!(frame.cells()[2].role(), CellRole::Continuation { head_column: 1 });
    assert_eq!(frame.cells()[1].glyph_id(), frame.cells()[2].glyph_id());
}

#[test]
fn public_cursor_and_selection_snap_to_one_grapheme() {
    let buffer = TextRunBuffer::new(&[run("x👩‍🔬y", 4)], default_unicode_profile()).expect("buffer");
    let frame = buffer
        .layout(
            10,
            TextLayoutOptions {
                selection: Some(TextSelection::new(1, 12).expect("selection")),
                cursor: Some(TextCursor::new(1, CursorShape::Underline, true)),
            },
        )
        .expect("frame");

    assert!(frame.spans()[1].selected());
    assert!(frame.spans()[1].cursor());
    assert_eq!(frame.cursor().expect("cursor").column(), 1);
    assert_eq!(frame.cursor().expect("cursor").shape(), CursorShape::Underline);
}
