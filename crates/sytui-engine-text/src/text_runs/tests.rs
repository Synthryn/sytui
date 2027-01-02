use std::sync::Arc;

use super::{
    CellGrid, CellRole, CellSpan, CursorShape, GlyphId, InputWrap, TextCursor, TextLayoutOptions,
    TextRun, TextRunBuffer, TextSelection, TextStyle,
};
use crate::default_unicode_profile;

mod right_to_left;
mod word_wrap;

fn run(value: &str, style: u64) -> TextRun {
    TextRun::new(value, TextStyle::new(style)).expect("bounded run")
}

/// A one-byte, one-cell span at `column`.
fn narrow_span(column: usize, glyph: GlyphId) -> CellSpan {
    CellSpan {
        row: 0,
        column,
        width: 1,
        rows: 1,
        text: Arc::from("x"),
        source_start: column,
        source_end: column + 1,
        source_utf16_start: column,
        source_utf16_end: column + 1,
        source_tracked: true,
        source_owner: None,
        glyph,
        style: TextStyle::new(2),
        selected: false,
        selectable: true,
        cursor: false,
    }
}

#[test]
fn style_boundaries_remain_distinct_materialized_spans() {
    let buffer =
        TextRunBuffer::new(&[run("a", 1), run("b", 2)], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");

    assert_eq!(frame.spans().len(), 2);
    assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
    assert_eq!(frame.spans()[1].style(), TextStyle::new(2));
    assert_ne!(frame.spans()[0].glyph_id(), frame.spans()[1].glyph_id());
    assert_eq!(frame.cells()[0].style(), TextStyle::new(1));
    assert_eq!(frame.cells()[1].style(), TextStyle::new(2));
}

#[test]
fn graphemes_crossing_style_boundaries_stay_atomic() {
    let buffer = TextRunBuffer::new(&[run("👩‍", 1), run("🔬", 2)], default_unicode_profile())
        .expect("buffer");
    let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");

    assert_eq!(frame.spans().len(), 1);
    assert_eq!(frame.spans()[0].text(), "👩‍🔬");
    assert_eq!(frame.spans()[0].source_range(), (0, 11));
    assert_eq!(frame.spans()[0].source_utf16_range(), (0, 5));
    assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
    assert_eq!(buffer.runs()[1].style(), TextStyle::new(2));
}

#[test]
fn combining_and_crlf_crossing_style_boundaries_keep_source_offsets() {
    let buffer = TextRunBuffer::new(
        &[run("e", 1), run("\u{301}", 2), run("\r", 3), run("\n", 4), run("b", 5)],
        default_unicode_profile(),
    )
    .expect("buffer");
    let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");

    assert_eq!(frame.rows(), 2);
    assert_eq!(frame.spans().len(), 2);
    assert_eq!(frame.spans()[0].text(), "e\u{301}");
    assert_eq!(frame.spans()[0].source_range(), (0, 3));
    assert_eq!(frame.spans()[0].source_utf16_range(), (0, 2));
    assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
    assert_eq!(frame.spans()[1].text(), "b");
    assert_eq!(frame.spans()[1].source_range(), (5, 6));
    assert_eq!(frame.spans()[1].source_utf16_range(), (4, 5));
    assert_eq!(frame.spans()[1].style(), TextStyle::new(5));
}

#[test]
fn row_limited_layout_stops_before_an_unpaintable_row() {
    let buffer =
        TextRunBuffer::new(&[run("a\nb\nc", 1)], default_unicode_profile()).expect("buffer");
    let frame =
        buffer.layout_with_row_limit(4, TextLayoutOptions::default(), 2).expect("bounded layout");

    assert_eq!(frame.rows(), 2);
    assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["a", "b"]);
}

#[test]
fn wrapped_input_viewport_slices_visual_rows_with_native_cursor_mapping() {
    let buffer =
        TextRunBuffer::new(&[run("abcdef\nxy", 1)], default_unicode_profile()).expect("buffer");
    let options = TextLayoutOptions {
        selection: Some(TextSelection::new(3, 8).expect("selection")),
        cursor: Some(TextCursor::new(7, CursorShape::Bar, true)),
    };
    let frame = buffer
        .layout_with_input_viewport((3, 2), 1, 0, InputWrap::Char, options, super::TextAlign::Start)
        .expect("wrapped input layout");

    assert_eq!(frame.rows(), 2);
    assert_eq!(
        frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(),
        ["d", "e", "f", "x", "y"]
    );
    assert!(frame.spans().iter().any(CellSpan::selected));
    let cursor = frame.cursor().expect("visible cursor");
    assert_eq!(cursor.row(), 1);
    assert_eq!(cursor.column(), 0);

    let boundary = buffer
        .layout_with_input_viewport(
            (3, 2),
            0,
            0,
            InputWrap::Char,
            TextLayoutOptions {
                cursor: Some(TextCursor::new(3, CursorShape::Bar, true)),
                ..TextLayoutOptions::default()
            },
            super::TextAlign::Start,
        )
        .expect("wrapped boundary layout")
        .cursor()
        .expect("boundary cursor");
    assert_eq!(boundary.row(), 0);
    assert_eq!(boundary.column(), 3);

    let lower = buffer
        .layout_with_input_viewport(
            (3, 3),
            0,
            0,
            InputWrap::Char,
            TextLayoutOptions {
                cursor: Some(TextCursor::new(3, CursorShape::Bar, true).starting_row(true)),
                ..TextLayoutOptions::default()
            },
            super::TextAlign::Start,
        )
        .expect("wrapped boundary layout")
        .cursor()
        .expect("boundary cursor");
    assert_eq!((lower.row(), lower.column()), (1, 0));
}

#[test]
fn wrapped_input_viewport_matches_controller_tab_and_overflow_rows() {
    for (value, expected_rows) in [
        ("ab cd", ["ab c", "d"]),
        ("a\tb", ["a   ", "b"]),
        ("ab\tc", ["ab  ", "c"]),
        ("abc\td", ["abc ", "d"]),
    ] {
        let buffer =
            TextRunBuffer::new(&[run(value, 1)], default_unicode_profile()).expect("buffer");
        let frame = buffer
            .layout_with_input_viewport(
                (4, 2),
                0,
                0,
                InputWrap::Char,
                TextLayoutOptions::default(),
                super::TextAlign::Start,
            )
            .expect("wrapped input layout");
        let rows = (0..2)
            .map(|row| {
                frame
                    .spans()
                    .iter()
                    .filter(|span| span.row() == row)
                    .map(CellSpan::text)
                    .collect::<String>()
            })
            .collect::<Vec<_>>();
        assert_eq!(rows, expected_rows);
    }
}

#[test]
fn input_viewport_continues_with_later_rows_after_over_width_line() {
    let buffer =
        TextRunBuffer::new(&[run("界a\nb", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer
        .layout_with_input_viewport(
            (1, 2),
            0,
            0,
            InputWrap::Off,
            TextLayoutOptions::default(),
            super::TextAlign::Start,
        )
        .expect("input layout");

    assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["b"]);
    assert_eq!(frame.spans()[0].row(), 1);
}

#[test]
fn input_viewport_scrolls_to_requested_logical_line() {
    let buffer =
        TextRunBuffer::new(&[run("a\nb\nc", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer
        .layout_with_input_viewport(
            (1, 1),
            1,
            0,
            InputWrap::Off,
            TextLayoutOptions::default(),
            super::TextAlign::Start,
        )
        .expect("input layout");

    assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["b"]);
    assert_eq!(frame.spans()[0].row(), 0);
    assert_eq!(frame.spans()[0].source_range(), (2, 3));
}

#[test]
fn input_viewport_clips_left_graphemes_without_changing_source_offsets() {
    let buffer = TextRunBuffer::new(&[run("abc", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer
        .layout_with_input_viewport(
            (2, 1),
            0,
            1,
            InputWrap::Off,
            TextLayoutOptions::default(),
            super::TextAlign::Start,
        )
        .expect("input layout");

    assert_eq!(frame.spans().iter().map(CellSpan::text).collect::<Vec<_>>(), ["b", "c"]);
    assert_eq!(frame.spans()[0].column(), 0);
    assert_eq!(frame.spans()[0].source_range(), (1, 2));
    assert_eq!(frame.spans()[1].column(), 1);
    assert_eq!(frame.spans()[1].source_range(), (2, 3));
}

#[test]
fn input_viewport_resolves_cursor_at_the_visible_source_boundary() {
    let buffer = TextRunBuffer::new(&[run("abc", 1)], default_unicode_profile()).expect("buffer");
    let options = TextLayoutOptions {
        cursor: Some(TextCursor::new(2, CursorShape::Underline, true)),
        ..TextLayoutOptions::default()
    };
    let frame = buffer
        .layout_with_input_viewport((2, 1), 0, 1, InputWrap::Off, options, super::TextAlign::Start)
        .expect("input layout");

    let cursor = frame.cursor().expect("visible cursor");
    assert_eq!(cursor.row(), 0);
    assert_eq!(cursor.column(), 1);
    assert_eq!(cursor.shape(), CursorShape::Underline);
}

#[test]
fn wide_spans_produce_shared_glyph_continuation_cells() {
    let buffer = TextRunBuffer::new(&[run("界", 3)], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");
    let span = &frame.spans()[0];

    assert_eq!(span.width(), 2);
    assert_eq!(frame.cells()[0].role(), CellRole::Head);
    assert_eq!(frame.cells()[1].role(), CellRole::Continuation { head_column: 0 });
    assert_eq!(frame.cells()[0].glyph_id(), frame.cells()[1].glyph_id());
}

#[test]
fn wide_head_overwrite_clears_previous_continuation() {
    let buffer = TextRunBuffer::new(&[run("界", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");
    let mut grid = CellGrid::new(4, 1).expect("grid");
    grid.write_span(&frame.spans()[0]).expect("wide write");
    grid.write_span(&narrow_span(0, frame.spans()[0].glyph_id())).expect("narrow overwrite");

    assert_eq!(grid.cell(0, 0).expect("cell").role(), CellRole::Head);
    assert_eq!(grid.cell(0, 1).expect("cell").role(), CellRole::Empty);
}

#[test]
fn wide_continuation_overwrite_clears_previous_head() {
    let buffer = TextRunBuffer::new(&[run("界", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");
    let mut grid = CellGrid::new(4, 1).expect("grid");
    grid.write_span(&frame.spans()[0]).expect("wide write");
    grid.write_span(&narrow_span(1, frame.spans()[0].glyph_id())).expect("narrow overwrite");

    assert_eq!(grid.cell(0, 0).expect("cell").role(), CellRole::Empty);
    assert_eq!(grid.cell(0, 1).expect("cell").role(), CellRole::Head);
}

#[test]
fn selection_and_cursor_resolve_to_grapheme_cells() {
    let buffer = TextRunBuffer::new(&[run("a界b", 7)], default_unicode_profile()).expect("buffer");
    let options = TextLayoutOptions {
        selection: Some(TextSelection::new(1, 4).expect("selection")),
        cursor: Some(TextCursor::new(1, CursorShape::Bar, true)),
    };
    let frame = buffer.layout(8, options).expect("layout");

    assert_eq!(frame.spans()[1].source_range(), (1, 4));
    assert_eq!(frame.spans()[1].source_utf16_range(), (1, 2));
    assert!(frame.spans()[1].selected());
    assert!(frame.spans()[1].cursor());
    assert_eq!(frame.cursor().expect("cursor").column(), 1);
    assert_eq!(frame.cursor().expect("cursor").shape(), CursorShape::Bar);
}

#[test]
fn wrapping_reuses_materialized_atoms_and_tabs_follow_layout_columns() {
    let buffer = TextRunBuffer::new(&[run("a\tb", 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");

    assert_eq!(
        frame.spans().iter().map(super::CellSpan::text).collect::<Vec<_>>(),
        ["a", "   ", "b"]
    );
    assert_eq!(frame.spans()[1].width(), 3);
    assert_eq!(frame.spans()[2].row(), 1);
}

#[test]
fn mapped_display_ranges_retain_utf16_source_offsets() {
    let mapped = TextRun::new_with_source_map(
        "x",
        "界",
        vec![super::SourceMapRange {
            display_start: 0,
            display_end: 1,
            source_start: 0,
            source_end: 3,
        }],
        TextStyle::new(9),
    )
    .expect("mapped run");
    let buffer = TextRunBuffer::new(&[mapped], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(4, TextLayoutOptions::default()).expect("layout");

    assert_eq!(frame.spans()[0].source_range(), (0, 3));
    assert_eq!(frame.spans()[0].source_utf16_range(), (0, 1));
}

#[test]
fn alternating_mapped_ranges_preserve_offsets_at_scale() {
    const PAIRS: usize = 8_192;
    let mut display = Vec::with_capacity(PAIRS * 2);
    let mut source = Vec::with_capacity(PAIRS * 5);
    let mut ranges = Vec::with_capacity(PAIRS);
    for pair in 0..PAIRS {
        display.push(b'a');
        source.push(b'a');
        let display_start = pair * 4 + 1;
        let source_start = pair * 5 + 1;
        display.push(0xff);
        source.extend_from_slice("😀".as_bytes());
        ranges.push(super::SourceMapRange {
            display_start,
            display_end: display_start + 3,
            source_start,
            source_end: source_start + 4,
        });
    }
    let mapped = TextRun::new_with_source_map(display, source, ranges, TextStyle::new(10))
        .expect("mapped run");
    let buffer = TextRunBuffer::new(&[mapped], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(PAIRS * 4, TextLayoutOptions::default()).expect("layout");

    assert_eq!(frame.spans().len(), PAIRS * 2);
    for pair in 0..PAIRS {
        let source_start = pair * 5;
        let source_utf16_start = pair * 3;
        let identity = &frame.spans()[pair * 2];
        assert_eq!(identity.text(), "a");
        assert_eq!(identity.source_range(), (source_start, source_start + 1));
        assert_eq!(identity.source_utf16_range(), (source_utf16_start, source_utf16_start + 1));

        let replacement = &frame.spans()[pair * 2 + 1];
        assert_eq!(replacement.text(), "�");
        assert_eq!(replacement.source_range(), (source_start + 1, source_start + 5));
        assert_eq!(
            replacement.source_utf16_range(),
            (source_utf16_start + 1, source_utf16_start + 3)
        );
    }
}

#[test]
fn concatenated_runs_accumulate_utf16_offsets_independently_of_utf8_width() {
    let buffer = TextRunBuffer::new(&[run("a", 1), run("👩", 2)], default_unicode_profile())
        .expect("buffer");
    let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");

    assert_eq!(frame.spans()[0].source_range(), (0, 1));
    assert_eq!(frame.spans()[0].source_utf16_range(), (0, 1));
    assert_eq!(frame.spans()[1].source_range(), (1, 5));
    assert_eq!(frame.spans()[1].source_utf16_range(), (1, 3));
}

#[test]
fn glyph_identity_includes_source_metadata() {
    let tracked = TextRunBuffer::new(&[run("x", 1)], default_unicode_profile())
        .expect("tracked buffer")
        .layout(4, TextLayoutOptions::default())
        .expect("tracked layout");
    let untracked = TextRunBuffer::new(
        &[TextRun::new_untracked("x", TextStyle::new(1)).expect("untracked run")],
        default_unicode_profile(),
    )
    .expect("untracked buffer")
    .layout(4, TextLayoutOptions::default())
    .expect("untracked layout");

    assert_ne!(tracked.spans()[0].glyph_id(), untracked.spans()[0].glyph_id());
}

#[test]
fn an_atom_wider_than_the_box_wraps_as_one_cell_and_respects_the_row_limit() {
    // Found by fuzzing the showcase filter field: this text in a narrow box put a span one
    // column past the grid and ended the app.
    let text = "\u{10ffff}\u{d7ff}\u{202e}";
    let buffer = TextRunBuffer::new(&[run(text, 1)], default_unicode_profile()).expect("buffer");
    for columns in 1..=12 {
        let frame = buffer.layout(columns, TextLayoutOptions::default()).expect("layout");
        assert!(
            frame.spans().iter().all(|span| span.column() + span.width() <= columns),
            "a span leaves the {columns}-column grid"
        );
        for max_rows in 1..=8 {
            let frame = buffer
                .layout_with_row_limit(columns, TextLayoutOptions::default(), max_rows)
                .expect("bounded layout");
            assert!(frame.rows() <= max_rows, "{columns} columns, limit {max_rows}");
            assert!(frame.spans().iter().all(|span| span.row() < frame.rows()));
        }
    }
}

fn caret_at_end(value: &str, columns: usize, rows: usize, wrap: bool) -> Vec<(usize, usize)> {
    let buffer = TextRunBuffer::new(&[run(value, 1)], default_unicode_profile()).expect("buffer");
    let options = TextLayoutOptions {
        cursor: Some(TextCursor::new(value.len(), CursorShape::Bar, true)),
        ..TextLayoutOptions::default()
    };
    let flat = buffer.layout(columns, options).expect("flat layout");
    let viewport = buffer
        .layout_with_input_viewport(
            (columns, rows),
            0,
            0,
            if wrap { InputWrap::Char } else { InputWrap::Off },
            options,
            super::TextAlign::Start,
        )
        .expect("viewport layout");
    [flat, viewport]
        .iter()
        .filter_map(|frame| frame.cursor().map(|cursor| (cursor.row(), cursor.column())))
        .collect()
}

#[test]
fn caret_at_the_end_of_the_text_is_placed_after_the_last_cell() {
    for wrap in [false, true] {
        assert_eq!(caret_at_end("", 8, 1, wrap), [(0, 0), (0, 0)], "empty, wrap {wrap}");
        assert_eq!(caret_at_end("abcd", 8, 1, wrap), [(0, 4), (0, 4)], "ascii, wrap {wrap}");
        assert_eq!(caret_at_end("a\u{4e2d}", 8, 1, wrap), [(0, 3), (0, 3)], "wide, wrap {wrap}");
        assert_eq!(caret_at_end("ab\ncd", 8, 2, wrap), [(1, 2), (1, 2)], "last line, wrap {wrap}");
        assert_eq!(
            caret_at_end("ab\n", 8, 2, wrap),
            [(1, 0), (1, 0)],
            "trailing break, wrap {wrap}"
        );
    }
}

/// A narrow `i`, a double-width `W`, a column for everything else: the cell position of every
/// boundary of one shaped row.
fn shaped_stops(text: &str, offsets: &[usize]) -> Vec<f32> {
    let mut at = 0.0;
    let mut stops = Vec::new();
    for (index, character) in text.char_indices() {
        while offsets.get(stops.len()).is_some_and(|offset| *offset <= index) {
            stops.push(at);
        }
        at += match character {
            'i' => 0.4,
            'W' => 2.0,
            _ => 1.0,
        };
    }
    stops.push(at);
    stops
}

fn shaped() -> impl FnMut(&str, &[usize]) -> Option<super::RowShape> {
    |text, offsets| Some(shaped_stops(text, offsets).into())
}

fn unit_frame(value: &str, columns: usize, options: TextLayoutOptions) -> super::TextFrame {
    TextRunBuffer::new(&[run(value, 1)], default_unicode_profile())
        .expect("buffer")
        .layout(columns, options)
        .expect("layout")
}

fn seated(frame: &super::TextFrame) -> Vec<(usize, usize, usize, String)> {
    frame
        .spans()
        .iter()
        .map(|span| (span.row(), span.column(), span.width(), span.text().to_owned()))
        .collect()
}

#[test]
fn proportional_rows_give_each_grapheme_the_cells_between_its_rounded_edges() {
    // "iiii" is 1.6 cells: two cells, two letters each. "WiW" is 4.4 cells: the letters that
    // start in the same cell share it, and the last one takes the cells to the row's end.
    let frame = unit_frame("iiii\nWiW", 16, TextLayoutOptions::default());
    let frame = frame.proportional(8, 1, super::TextAlign::Start, false, &mut shaped());
    let frame = frame.expect("proportional");
    assert_eq!(
        seated(&frame),
        [
            (0, 0, 1, "ii".to_owned()),
            (0, 1, 1, "ii".to_owned()),
            (1, 0, 2, "W".to_owned()),
            (1, 2, 3, "iW".to_owned()),
        ]
    );
    // Every cell belongs to exactly one span, and the merged span keeps both source ranges.
    assert_eq!(frame.spans()[0].source_range(), (0, 2));
    assert_eq!(frame.spans()[1].source_range(), (2, 4));
    assert_eq!(frame.columns(), 8);
}

#[test]
fn proportional_rows_align_by_the_cells_they_cover_and_stretch_to_taller_rows() {
    let frame = unit_frame("WW\nab", 16, TextLayoutOptions::default());
    let end = frame.proportional(10, 2, super::TextAlign::End, false, &mut shaped());
    let end = end.expect("proportional");
    // "WW" covers four cells, "ab" two; each row is two cells tall.
    assert_eq!(end.rows(), 4);
    assert_eq!(
        seated(&end),
        [
            (0, 6, 2, "W".to_owned()),
            (0, 8, 2, "W".to_owned()),
            (2, 8, 1, "a".to_owned()),
            (2, 9, 1, "b".to_owned()),
        ]
    );
    let centre = frame.proportional(10, 1, super::TextAlign::Center, false, &mut shaped());
    assert_eq!(centre.expect("proportional").spans()[0].column(), 3);
}

#[test]
fn a_proportional_row_wider_than_its_box_is_scaled_down_to_fit_it() {
    // Six cells of capitals in a three cell box: every position halves.
    let frame = unit_frame("WWW", 16, TextLayoutOptions::default());
    let frame = frame.proportional(3, 1, super::TextAlign::Start, false, &mut shaped());
    let frame = frame.expect("proportional");
    assert_eq!(
        seated(&frame),
        [(0, 0, 1, "W".to_owned()), (0, 1, 1, "W".to_owned()), (0, 2, 1, "W".to_owned())]
    );
}

fn seat_shaped() -> impl FnMut(usize, &str, &[usize]) -> Option<super::RowShape> {
    |_, text, offsets| Some(shaped_stops(text, offsets).into())
}

fn seat(row: usize, column: usize, lead: f32) -> super::RowSeat {
    super::RowSeat { row, column, lead }
}

#[test]
fn text_on_shared_lines_seats_its_graphemes_where_the_whole_line_puts_them() {
    // "WiW" is 4.4 cells. Starting 0.6 cells in, its letters begin at 0.6, 2.6 and 3.0: the last
    // two share a cell. The second row starts on column 3, 0.4 cells early: 2.6, 4.6 and 5.0.
    let frame = unit_frame("WiW\nWiW", 16, TextLayoutOptions::default());
    let seats = [seat(0, 0, 0.6), seat(2, 3, -0.4)];
    let seated_frame = frame.seated((8, 3), 1, &seats, Some(&mut seat_shaped()));
    assert_eq!(
        seated(&seated_frame.expect("seated")),
        [
            (0, 0, 3, "W".to_owned()),
            (0, 3, 2, "iW".to_owned()),
            (2, 3, 2, "W".to_owned()),
            (2, 5, 2, "iW".to_owned()),
        ]
    );
}

#[test]
fn a_part_of_a_line_leaves_the_cells_of_the_next_part_alone() {
    // "WiW" ends at 4.4 cells and its last letter starts at 2.4; the next part starts on column 2.
    let frame = unit_frame("WiW\nW", 16, TextLayoutOptions::default());
    let frame = |seats: &[super::RowSeat]| {
        frame.seated((8, 1), 1, seats, Some(&mut seat_shaped())).expect("seated")
    };
    // A right-to-left line has the part at its right end first.
    let other_way = unit_frame("W\nWiW", 16, TextLayoutOptions::default());
    let other_way = other_way
        .seated((8, 1), 1, &[seat(0, 2, 0.4), seat(0, 0, 0.0)], Some(&mut seat_shaped()))
        .expect("seated");
    for frame in [frame(&[seat(0, 0, 0.0), seat(0, 2, 0.4)]), other_way] {
        let covered: Vec<_> =
            seated(&frame).iter().map(|(_, at, wide, _)| *at..at + wide).collect();
        assert!(covered.windows(2).all(|pair| pair[0].end <= pair[1].start), "{covered:?}");
        let text: String = frame.spans().iter().map(super::CellSpan::text).collect();
        assert_eq!(text, "WiWW");
    }
}

#[test]
fn a_caret_in_text_on_shared_lines_moves_with_the_letter_it_stands_before() {
    // After the first "W" of the second row, which starts on column 3, 0.4 cells early: 4.6.
    let options = TextLayoutOptions {
        cursor: Some(TextCursor::new(5, CursorShape::Bar, true)),
        ..TextLayoutOptions::default()
    };
    let frame = unit_frame("WiW\nWiW", 16, options);
    let seats = [seat(0, 0, 0.6), seat(2, 3, -0.4)];
    let seated = frame.seated((8, 3), 1, &seats, Some(&mut seat_shaped())).expect("seated");
    let caret = seated.cursor().expect("caret");
    assert_eq!((caret.row(), caret.column()), (2, 5));
}

#[test]
fn text_on_a_shared_line_is_not_scaled_down_where_it_runs_past_its_box() {
    // Rounding left its box a cell short of 4.9: the letters keep their places and the cells
    // past the box go to the last one, instead of every position shrinking.
    let frame = unit_frame("WiW", 16, TextLayoutOptions::default());
    let run = frame.seated((4, 1), 1, &[seat(0, 0, 0.5)], Some(&mut seat_shaped()));
    assert_eq!(
        seated(&run.expect("seated")),
        [(0, 0, 3, "W".to_owned()), (0, 3, 1, "iW".to_owned())]
    );
}

#[test]
fn rows_drawn_in_cells_move_to_their_seats_and_are_cut_at_the_edge() {
    let frame = unit_frame("abc\nde", 16, TextLayoutOptions::default());
    let moved = frame.seated((5, 2), 1, &[seat(0, 3, 0.0), seat(1, 0, 0.0)], None);
    let texts: Vec<_> = seated(&moved.expect("seated"))
        .into_iter()
        .map(|(row, at, _, text)| (row, at, text))
        .collect();
    let expected = [(0, 3, "a"), (0, 4, "b"), (1, 0, "d"), (1, 1, "e")];
    assert_eq!(texts, expected.map(|(row, at, text)| (row, at, text.to_owned())));
}

#[test]
fn a_row_the_shaper_cannot_place_keeps_its_cells() {
    let frame = unit_frame("abc", 16, TextLayoutOptions::default());
    let none = frame.proportional(8, 1, super::TextAlign::Start, false, &mut |_, _| None);
    assert_eq!(seated(&none.expect("proportional")), seated(&frame));
}

#[test]
fn the_cursor_follows_the_shaped_position_of_its_boundary() {
    // After "WiW" the cursor sits at 2.4 cells: cell 2. After the whole row, at the end.
    for (offset, column) in [(0, 0), (1, 2), (2, 2), (3, 4)] {
        let options = TextLayoutOptions {
            cursor: Some(TextCursor::new(offset, CursorShape::Bar, true)),
            ..TextLayoutOptions::default()
        };
        let frame = unit_frame("WiW", 16, options);
        let frame = frame.proportional(8, 1, super::TextAlign::Start, false, &mut shaped());
        let cursor = frame.expect("proportional").cursor().expect("cursor");
        assert_eq!((cursor.row(), cursor.column()), (0, column), "offset {offset}");
    }
}

#[test]
fn styles_do_not_merge_into_one_proportional_span() {
    let buffer = TextRunBuffer::new(&[run("ii", 1), run("ii", 2)], default_unicode_profile())
        .expect("buffer");
    let frame = buffer.layout(8, TextLayoutOptions::default()).expect("layout");
    let frame = frame.proportional(8, 1, super::TextAlign::Start, false, &mut shaped());
    let frame = frame.expect("proportional");
    assert_eq!(seated(&frame), [(0, 0, 1, "ii".to_owned()), (0, 1, 1, "ii".to_owned())]);
    assert_eq!(frame.spans()[0].style(), TextStyle::new(1));
    assert_eq!(frame.spans()[1].style(), TextStyle::new(2));
}

#[test]
fn a_press_and_a_selection_land_on_the_cells_the_shaped_glyphs_cover() {
    // "WiW" is cells 0..2, 2..2.4, 2.4..4.4: the last two graphemes share cell 2 onward.
    let options = TextLayoutOptions {
        selection: Some(TextSelection::new(2, 3).expect("selection")),
        ..TextLayoutOptions::default()
    };
    let frame = unit_frame("WiW", 16, options);
    let frame = frame.proportional(8, 1, super::TextAlign::Start, false, &mut shaped());
    let cells = frame.expect("proportional").cells().to_vec();

    // A press on any cell of a glyph resolves to that glyph's head cell and its text.
    let owners: Vec<_> = cells[..5]
        .iter()
        .enumerate()
        .map(|(column, cell)| match cell.role() {
            CellRole::Continuation { head_column } => (head_column, None),
            _ => (column, cell.text().map(str::to_owned)),
        })
        .collect();
    assert_eq!(
        owners,
        [(0, Some("W".to_owned())), (0, None), (2, Some("iW".to_owned())), (2, None), (2, None)]
    );
    // Selecting the last `W` selects the cells that own it, and no others.
    let selected: Vec<_> = cells[..6].iter().map(super::TextCell::selected).collect();
    assert_eq!(selected, [false, false, true, true, true, false]);
}

#[test]
fn a_tab_laid_out_as_blanks_is_one_span_and_no_span_has_an_empty_source() {
    let laid_out = |shown: &str, blanks| {
        let run = run(shown, 1).with_source_blanks(0, blanks);
        let buffer = TextRunBuffer::new(&[run], default_unicode_profile()).expect("buffer");
        let frame = buffer.layout(12, TextLayoutOptions::default()).expect("layout");
        let spans = frame.spans().iter().map(|span| {
            let source = span.source_tracked().then(|| span.source_utf16_range());
            (span.column(), span.width(), span.text().to_owned(), source)
        });
        spans.collect::<Vec<_>>()
    };
    let span = |column, width, text: &str, source| (column, width, text.to_owned(), source);
    // "a\tb": the first blank stands for the tab, the others for nothing.
    assert_eq!(
        laid_out("a   b", vec![(2, 0), (3, 0)]),
        [
            span(0, 1, "a", Some((0, 1))),
            span(1, 3, "   ", Some((1, 2))),
            span(4, 1, "b", Some((2, 3)))
        ]
    );
    // "ab" with a blank between that the source does not have.
    assert_eq!(
        laid_out("a b", vec![(1, 0)]),
        [span(0, 1, "a", Some((0, 1))), span(1, 1, " ", None), span(2, 1, "b", Some((1, 2)))]
    );
    // "ßa" in upper case.
    assert_eq!(
        laid_out("SSA", vec![(1, 0)]),
        [span(0, 1, "S", Some((0, 1))), span(1, 1, "S", None), span(2, 1, "A", Some((1, 2)))]
    );
}

#[test]
fn a_shaped_text_larger_than_a_grid_is_cut() {
    let mut each_a_cell = |_: &str, offsets: &[usize]| {
        let carets = offsets.iter().map(|at| f32::from(u16::try_from(*at).expect("short")));
        Some(super::proportional::RowShape::from(carets.collect::<Vec<_>>()))
    };
    let frame = |text: &str, columns| {
        let buffer = TextRunBuffer::new(&[run(text, 1)], default_unicode_profile());
        buffer.expect("buffer").layout(columns, TextLayoutOptions::default()).expect("frame")
    };
    let start = super::TextAlign::Start;

    let wide = frame(&"x".repeat(40_000), 40_000);
    let wide = wide.proportional(40_000, 1, start, false, &mut each_a_cell).expect("wide");
    assert_eq!(wide.columns(), crate::MAX_LINE_COLUMNS);
    assert!(wide.spans().iter().all(|span| span.width() == 1), "cut, not squeezed");

    let tall = frame(&"a\n".repeat(9_000), 100);
    let tall = tall.proportional(100, 2, start, false, &mut each_a_cell).expect("tall");
    assert_eq!(tall.rows(), super::MAX_TEXT_CELLS / 100);

    let seats: Vec<_> =
        (0..9_000).map(|row| super::RowSeat { row, column: 1, lead: 0.0 }).collect();
    let seated = frame(&"a\n".repeat(9_000), 100).seated((200, 9_000), 1, &seats, None);
    assert_eq!(seated.expect("seated").rows(), super::MAX_TEXT_CELLS / 200);
}

#[test]
fn the_longest_text_takes_a_line_break_after_each_character() {
    let broken = "x\n".repeat(crate::MAX_UNICODE_INPUT_BYTES);
    let buffer = TextRunBuffer::new(&[run(&broken, 1)], default_unicode_profile()).expect("buffer");
    let frame = buffer.layout(1, TextLayoutOptions::default()).expect("frame");
    assert_eq!(frame.rows(), crate::MAX_UNICODE_INPUT_BYTES + 1);
}
