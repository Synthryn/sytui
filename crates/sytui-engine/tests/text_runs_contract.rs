#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CellRole, CursorShape, TextCache, TextCacheError, TextCursor, TextLayoutOptions, TextRun,
    TextRunBuffer, TextRunError, TextSelection, TextStyle, UnicodeProfile, default_unicode_profile,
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

#[test]
fn escaped_bidi_control_width_and_cursor_follow_visible_text() {
    let buffer =
        TextRunBuffer::new(&[run("A\u{202E}B", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer
        .layout(
            12,
            TextLayoutOptions {
                selection: None,
                cursor: Some(TextCursor::new(4, CursorShape::Bar, true)),
            },
        )
        .expect("frame");

    assert_eq!(frame.spans()[1].text(), "\\u{202E}");
    assert_eq!(frame.spans()[1].width(), 8);
    assert_eq!(frame.spans()[2].column(), 9);
    assert_eq!(frame.cursor().expect("cursor after escaped control").column(), 9);
}

#[test]
fn layout_rejects_invalid_viewport_and_source_ranges_with_structured_errors() {
    let buffer = TextRunBuffer::new(&[run("text", 4)], default_unicode_profile()).expect("buffer");

    assert_eq!(
        buffer.layout(0, TextLayoutOptions::default()),
        Err(TextRunError::InvalidColumns { actual: 0, maximum: sytui_engine::MAX_LINE_COLUMNS })
    );
    assert_eq!(
        buffer.layout(
            4,
            TextLayoutOptions {
                selection: Some(TextSelection::new(0, 5).expect("ordered selection")),
                cursor: None,
            },
        ),
        Err(TextRunError::InvalidSelection { start: 0, end: 5 })
    );
    assert_eq!(
        buffer.layout(
            4,
            TextLayoutOptions {
                selection: None,
                cursor: Some(TextCursor::new(5, CursorShape::Bar, true)),
            },
        ),
        Err(TextRunError::InvalidCursor { actual: 5, maximum: 4 })
    );
}

#[test]
fn run_buffer_rejects_forged_profiles_before_segmentation() {
    let profile = UnicodeProfile { grapheme_revision: "48", ..default_unicode_profile() };
    let run = TextRun::new([0xff], TextStyle::new(1)).expect("bounded run");

    assert_eq!(TextRunBuffer::new(&[run], profile), Err(TextRunError::InvalidProfile));
}

#[test]
fn run_cache_rejects_forged_profiles_without_admission() {
    let profile = UnicodeProfile { grapheme_revision: "48", ..default_unicode_profile() };
    let runs = [TextRun::new("a", TextStyle::new(1)).expect("bounded run")];
    let mut cache = TextCache::default();

    cache.runs(&runs, default_unicode_profile()).expect("canonical run");
    let before = cache.stats();
    assert!(matches!(
        cache.runs(&runs, profile),
        Err(TextCacheError::Runs(TextRunError::InvalidProfile))
    ));
    let after = cache.stats();
    assert_eq!(after.entries, before.entries);
    assert_eq!(after.hits, before.hits);
    assert_eq!(after.misses, before.misses);
}

#[test]
fn split_utf8_scalar_is_replaced_per_run_with_stable_offsets_and_styles() {
    let runs = [
        TextRun::new([0xc3], TextStyle::new(1)).expect("bounded run"),
        TextRun::new([0xa9], TextStyle::new(2)).expect("bounded run"),
    ];
    let buffer = TextRunBuffer::new(&runs, default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("frame");

    assert_eq!(frame.spans().len(), 2);
    assert_eq!(frame.spans()[0].text(), "�");
    assert_eq!(frame.spans()[0].source_range(), (0, 1));
    assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
    assert_eq!(frame.spans()[1].text(), "�");
    assert_eq!(frame.spans()[1].source_range(), (1, 2));
    assert_eq!(frame.spans()[1].style(), TextStyle::new(2));
}
