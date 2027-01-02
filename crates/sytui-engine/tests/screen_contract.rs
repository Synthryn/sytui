#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CellRole, CursorShape, PaintSurface, ScreenBuffer, ScreenBufferError, ScreenPoint,
    ScreenSelection, TextCursor, TextLayoutOptions, TextRun, TextRunBuffer, TextSelection,
    TextStyle, VisualLayer, compose, default_unicode_profile,
};

fn frame(value: &str, columns: usize, style: u64) -> sytui_engine::TextFrame {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame")
}

#[test]
fn screen_writes_styled_heads_and_shared_continuations_without_cell_text() {
    let text = frame("a界", 4, 9);
    let screen = ScreenBuffer::from_frame(&text).expect("screen");

    assert_eq!(text.cells()[0].text(), Some("a"));
    assert_eq!(text.cells()[1].text(), Some("界"));
    assert_eq!(text.cells()[2].text(), None);
    let head = screen.cell(0, 1).expect("wide head");
    let continuation = screen.cell(0, 2).expect("continuation");
    assert_eq!(head.role(), CellRole::Head);
    assert_eq!(continuation.role(), CellRole::Continuation { head_column: 1 });
    assert_eq!(head.style(), TextStyle::new(9));
    assert_eq!(head.glyph_id(), continuation.glyph_id());
    assert_eq!(screen.cell_text(head), Some("界"));
    assert_eq!(screen.cell_text(continuation), Some("界"));
}

#[test]
fn screen_preserves_selection_and_cursor_metadata_on_grapheme_cells() {
    let run = TextRun::new("a界", TextStyle::new(9)).expect("bounded run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(
            4,
            TextLayoutOptions {
                selection: Some(TextSelection::new(1, 4).expect("selection")),
                cursor: Some(TextCursor::new(1, CursorShape::Underline, true)),
            },
        )
        .expect("text frame");
    let screen = ScreenBuffer::from_frame(&frame).expect("screen");

    for column in [1, 2] {
        let cell = screen.cell(0, column).expect("selected wide cell");
        assert!(cell.selected());
        assert!(cell.cursor());
        assert_eq!(cell.glyph_id(), screen.cell(0, 1).expect("wide head").glyph_id());
    }
    assert!(!screen.cell(0, 0).expect("unselected cell").selected());
    assert!(!screen.cell(0, 0).expect("uncursored cell").cursor());
    assert_eq!(screen.cell(0, 1).expect("wide cell").style(), TextStyle::new(9));
}

#[test]
fn renderer_selection_keeps_wide_graphemes_atomic_and_copies_visible_rows() {
    let run =
        TextRun::new("a😀\nb界", TextStyle::new(9)).expect("bounded run").with_selectable(true);
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(6, TextLayoutOptions::default())
        .expect("text frame");
    let mut screen = ScreenBuffer::from_frame(&frame).expect("screen");
    let selection = ScreenSelection::new(ScreenPoint::new(0, 1), ScreenPoint::new(1, 3));
    screen.apply_selection(Some(selection));

    assert!(screen.cell(0, 1).expect("emoji head").selected());
    assert!(screen.cell(0, 2).expect("emoji continuation").selected());
    assert!(screen.cell(1, 1).expect("wide head").selected());
    assert!(screen.cell(1, 2).expect("wide continuation").selected());
    assert_eq!(screen.copy_selection(selection), "😀\nb界");

    let continuation_selection =
        ScreenSelection::new(ScreenPoint::new(0, 2), ScreenPoint::new(0, 2));
    screen.apply_selection(Some(continuation_selection));
    assert_eq!(screen.copy_selection(continuation_selection), "😀");

    screen.apply_selection(None);
    assert!(!screen.cell(0, 1).expect("cleared emoji").selected());
}

#[test]
fn renderer_copy_preserves_a_selected_blank_row_before_text() {
    let run = TextRun::new("\nx", TextStyle::new(9)).expect("bounded run").with_selectable(true);
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(2, TextLayoutOptions::default())
        .expect("text frame");
    let mut screen = ScreenBuffer::from_frame(&frame).expect("screen");
    let selection = ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(1, 0));
    screen.apply_selection(Some(selection));

    assert_eq!(screen.copy_selection(selection), "\nx");
}

#[test]
fn renderer_selection_uses_composed_cell_location_not_shared_glyph_identity() {
    let text = frame("ab", 2, 9);
    let mut composed = compose(
        4,
        1,
        &[
            PaintSurface::new(text.clone(), VisualLayer::Content, 0).with_origin(0, 0),
            PaintSurface::new(text, VisualLayer::Content, 1).with_origin(2, 0),
        ],
    )
    .expect("composed screen");
    let selection = ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, 0));
    composed.apply_selection(Some(selection));

    assert!(composed.screen().cell(0, 0).expect("first occurrence").renderer_selected());
    assert!(!composed.screen().cell(0, 2).expect("duplicate occurrence").renderer_selected());
    assert_eq!(composed.copy_selection(selection), "a");
}

#[test]
fn renderer_copy_does_not_export_source_only_input_selection() {
    let run = TextRun::new("input", TextStyle::new(9)).expect("bounded run").with_selectable(false);
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(
            5,
            TextLayoutOptions {
                selection: Some(TextSelection::new(0, 5).expect("selection")),
                ..TextLayoutOptions::default()
            },
        )
        .expect("text frame");
    let screen = ScreenBuffer::from_frame(&frame).expect("screen");
    let selection = ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, 4));
    assert!(screen.cell(0, 0).expect("source-selected cell").selected());
    assert!(!screen.cell(0, 0).expect("source-selected cell").renderer_selected());
    assert_eq!(screen.copy_selection(selection), "");
}

#[test]
fn narrow_write_removes_a_previous_wide_continuation() {
    let wide = frame("界", 4, 1);
    let narrow = frame("x", 4, 2);
    let mut screen = ScreenBuffer::from_frame(&wide).expect("screen");
    screen.write_frame(&narrow).expect("narrow overwrite");

    assert_eq!(screen.cell(0, 0).expect("head").role(), CellRole::Head);
    assert!(screen.cell(0, 1).expect("continuation").is_empty());
    assert_eq!(screen.cell_text(screen.cell(0, 0).expect("head")), Some("x"));
}

#[test]
fn clear_cell_from_a_continuation_clears_the_whole_grapheme() {
    let text = frame("界", 4, 3);
    let mut screen = ScreenBuffer::from_frame(&text).expect("screen");
    screen.clear_cell(0, 1).expect("clear continuation");

    assert!(screen.cell(0, 0).expect("head").is_empty());
    assert!(screen.cell(0, 1).expect("continuation").is_empty());
    assert_eq!(screen.glyph_count(), 0);
}

#[test]
fn resize_discards_contents_and_reuses_screen_storage() {
    let text = frame("ready", 8, 4);
    let mut screen = ScreenBuffer::from_frame(&text).expect("screen");
    let before_capacity = screen.memory_bytes();
    screen.resize(3, 2).expect("resize");

    assert_eq!((screen.columns(), screen.rows()), (3, 2));
    assert_eq!(screen.cell_count(), 6);
    assert!(screen.cells().iter().all(|cell| cell.is_empty()));
    assert_eq!(screen.glyph_count(), 0);
    assert!(screen.memory_bytes() <= before_capacity);
}

#[test]
fn invalid_resize_preserves_the_existing_frame() {
    let text = frame("ready", 8, 4);
    let mut screen = ScreenBuffer::from_frame(&text).expect("screen");
    let before = screen.clone();

    assert_eq!(
        screen.resize(0, 8),
        Err(ScreenBufferError::InvalidDimensions { columns: 0, rows: 8 })
    );
    assert_eq!(screen, before);
}

#[test]
fn mismatched_frame_is_rejected_without_mutating_the_destination() {
    let mut screen = ScreenBuffer::from_frame(&frame("ready", 8, 4)).expect("screen");
    let before = screen.clone();
    let replacement = frame("new", 7, 5);

    assert_eq!(
        screen.write_frame(&replacement),
        Err(ScreenBufferError::FrameDimensions { columns: 7, rows: 1 })
    );
    assert_eq!(screen, before);
}

#[test]
fn dimensions_are_rejected_before_allocation() {
    assert_eq!(
        ScreenBuffer::new(sytui_engine::MAX_SCREEN_COLUMNS, sytui_engine::MAX_SCREEN_ROWS),
        Err(ScreenBufferError::CellLimitExceeded {
            actual: sytui_engine::MAX_SCREEN_COLUMNS * sytui_engine::MAX_SCREEN_ROWS,
            maximum: sytui_engine::MAX_SCREEN_CELLS,
        })
    );
    assert!(matches!(ScreenBuffer::new(0, 1), Err(ScreenBufferError::InvalidDimensions { .. })));
}

#[test]
fn glyph_text_budget_rejects_a_new_glyph_before_mutating_the_screen() {
    let mut large = String::with_capacity(sytui_engine::MAX_SCREEN_GLYPH_BYTES);
    large.push('a');
    large.extend(std::iter::repeat_n(
        '\u{301}',
        sytui_engine::MAX_SCREEN_GLYPH_BYTES.saturating_sub(1) / 2,
    ));
    let large_frame = frame(&large, 2, 5);
    let mut screen = ScreenBuffer::from_frame(&large_frame).expect("large glyph screen");
    let before = screen.cell(0, 0).expect("large glyph");
    let small_frame = frame("xy", 2, 6);

    assert_eq!(
        screen.write_frame(&small_frame),
        Err(ScreenBufferError::GlyphBytesExceeded {
            actual: sytui_engine::MAX_SCREEN_GLYPH_BYTES + 1,
            maximum: sytui_engine::MAX_SCREEN_GLYPH_BYTES,
        })
    );
    assert_eq!(screen.cell(0, 0).expect("large glyph"), before);
    assert_eq!(screen.glyph_count(), 1);
}

#[test]
fn selection_held_to_columns_leaves_the_neighbouring_box_alone() {
    let run =
        TextRun::new("ab cd\nef gh", TextStyle::new(9)).expect("bounded run").with_selectable(true);
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(5, TextLayoutOptions::default())
        .expect("text frame");
    let mut screen = ScreenBuffer::from_frame(&frame).expect("screen");
    let selection =
        ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(1, 1)).with_columns(0, 1);
    screen.apply_selection(Some(selection));

    assert!(screen.cell(0, 1).expect("in the box").selected());
    assert!(!screen.cell(0, 3).expect("beside the box").selected());
    assert_eq!(screen.copy_selection(selection), "ab\nef");
}
