//! Rows with right-to-left text, and fields aligned to the right.

use super::super::{
    CellSpan, CursorLocation, CursorShape, InputWrap, RowShape, TextAlign, TextCursor,
    TextLayoutOptions, TextRunBuffer, TextSelection,
};
use super::{run, seated, unit_frame};
use crate::default_unicode_profile;

/// Shapes "אבג ab" and the like in a right-to-left line: Hebrew letters and blanks take `wide`
/// cells each from the right, a run of Latin letters stands in one piece.
fn right_to_left(wide: f32) -> impl FnMut(&str, &[usize]) -> Option<RowShape> {
    move |text, offsets| {
        let letters: Vec<char> = text.chars().collect();
        let mut order: Vec<usize> = (0..letters.len()).rev().collect();
        for piece in order.chunk_by_mut(|a, b| {
            letters[*a].is_ascii_alphabetic() && letters[*b].is_ascii_alphabetic()
        }) {
            piece.reverse();
        }
        let mut edges = vec![(0.0, 0.0); letters.len()];
        let mut at = 0.0;
        for index in order {
            edges[index] = (at, at + wide);
            at += wide;
        }
        let mut carets: Vec<f32> = letters
            .iter()
            .zip(&edges)
            .map(|(letter, (lo, hi))| if letter.is_ascii_alphabetic() { *lo } else { *hi })
            .collect();
        carets[0] = at;
        carets.push(0.0);
        (offsets.len() == carets.len()).then_some(RowShape { carets, edges })
    }
}

#[test]
fn a_right_to_left_row_keeps_every_letter_in_a_box_narrower_than_its_cells() {
    let frame = unit_frame("\u{5d0}\u{5d1}\u{5d2} ab", 16, TextLayoutOptions::default());
    for columns in [1, 2, 3] {
        let narrow =
            frame.proportional(columns, 1, TextAlign::Start, false, &mut right_to_left(0.5));
        let narrow = narrow.expect("proportional");
        let mut spans: Vec<_> = narrow.spans().iter().collect();
        spans.sort_by_key(|span| span.source_range().0);
        let text: String = spans.into_iter().map(CellSpan::text).collect();
        assert_eq!(text, "\u{5d0}\u{5d1}\u{5d2} ab", "{columns} columns");
    }
}

#[test]
fn the_letters_of_a_right_to_left_row_take_the_cells_they_are_drawn_on() {
    let options = TextLayoutOptions {
        cursor: Some(TextCursor::new(2, CursorShape::Bar, true)),
        selection: Some(TextSelection::new(0, 2).expect("selection")),
    };
    let frame = unit_frame("\u{5d0}\u{5d1}\u{5d2} ab", 16, options);
    let frame = frame
        .proportional(8, 1, TextAlign::End, false, &mut right_to_left(1.0))
        .expect("proportional");
    let expected = [(2, "a"), (3, "b"), (4, " "), (5, "\u{5d2}"), (6, "\u{5d1}"), (7, "\u{5d0}")];
    assert_eq!(seated(&frame), expected.map(|(column, text)| (0, column, 1, text.to_owned())));
    let selected: Vec<_> =
        frame.spans().iter().filter(|span| span.selected()).map(CellSpan::column).collect();
    assert_eq!(selected, [7]);
    // Before the second letter is at its right edge.
    assert_eq!(frame.cursor().map(CursorLocation::column), Some(7));
}

#[test]
fn an_aligned_input_keeps_its_place_and_a_column_for_the_caret() {
    let field = |value: &str, columns, offset, wrap| {
        let options = TextLayoutOptions {
            cursor: Some(TextCursor::new(offset, CursorShape::Bar, true)),
            ..TextLayoutOptions::default()
        };
        let buffer = TextRunBuffer::new(&[run(value, 1)], default_unicode_profile());
        let frame = buffer.expect("buffer").layout_with_input_viewport(
            (columns, 2),
            0,
            0,
            wrap,
            options,
            TextAlign::EndBeforeCaret,
        );
        let frame = frame.expect("layout");
        let lefts: Vec<_> = seated(&frame).into_iter().map(|(row, at, ..)| (row, at)).collect();
        let caret = frame.cursor().map(|cursor| (cursor.row(), cursor.column()));
        (lefts.first().copied(), caret)
    };
    for wrap in [InputWrap::Off, InputWrap::Word] {
        assert_eq!(field("abc", 8, 3, wrap), (Some((0, 4)), Some((0, 7))));
        assert_eq!(field("abc", 8, 0, wrap), (Some((0, 4)), Some((0, 4))));
        assert_eq!(field("", 8, 0, wrap), (None, Some((0, 7))));
        // A row that fills the field starts at its edge.
        assert_eq!(field("abc", 3, 0, wrap), (Some((0, 0)), Some((0, 0))));
    }
}
