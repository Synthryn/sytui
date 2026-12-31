//! Fields that wrap before whole words: which row and column every letter, blank and caret has.

use super::super::{
    CellSpan, CursorShape, InputWrap, TextAlign, TextCursor, TextFrame, TextLayoutOptions,
    TextRunBuffer,
};
use super::run;
use crate::default_unicode_profile;

fn wrapped(value: &str, columns: usize, cursor: Option<TextCursor>) -> TextFrame {
    TextRunBuffer::new(&[run(value, 1)], default_unicode_profile())
        .expect("buffer")
        .layout_with_input_viewport(
            (columns, 4),
            0,
            0,
            InputWrap::Word,
            TextLayoutOptions { cursor, ..TextLayoutOptions::default() },
            TextAlign::Start,
        )
        .expect("word wrapped input layout")
}

/// The drawn text of each row, up to the last row that has any.
fn rows(frame: &TextFrame) -> Vec<String> {
    let last = frame.spans().iter().map(CellSpan::row).max().unwrap_or(0);
    let row =
        |row| frame.spans().iter().filter(|span| span.row() == row).map(CellSpan::text).collect();
    (0..=last).map(row).collect()
}

#[test]
fn a_word_that_straddles_the_row_end_moves_whole_and_one_wider_than_a_row_breaks() {
    for (value, columns, expected) in [
        ("ab cdef", 5, vec!["ab ", "cdef"]),
        ("abcdefgh ij", 5, vec!["abcde", "fgh ", "ij"]),
        ("ab cd", 5, vec!["ab cd"]),
    ] {
        assert_eq!(rows(&wrapped(value, columns, None)), expected, "{value:?} at {columns}");
    }
}

#[test]
fn blanks_past_the_row_end_hang_there_and_the_next_word_starts_the_row_below() {
    for (value, columns, expected) in [
        ("ab\ncdef gh", 4, vec!["ab", "cdef", "gh"]),
        ("cdef   gh", 4, vec!["cdef", "gh"]),
        ("cde   gh", 4, vec!["cde ", "gh"]),
        ("cdef \t gh", 4, vec!["cdef", "gh"]),
        // A wide blank that has one cell left, and the narrow one after it.
        ("cde\u{3000} f", 4, vec!["cde", "f"]),
        ("cdef \u{6f22}", 4, vec!["cdef", "\u{6f22}"]),
        ("cdef ghijkl", 4, vec!["cdef", "ghij", "kl"]),
        (
            "\u{5d0}\u{5d1}\u{5d2} \u{5d3}\u{5d4}",
            3,
            vec!["\u{5d0}\u{5d1}\u{5d2}", "\u{5d3}\u{5d4}"],
        ),
        ("cdef  ", 4, vec!["cdef"]),
        // The break after hanging blanks ends their row, not an empty one below.
        ("cdef \ngh", 4, vec!["cdef", "gh"]),
        // Blanks that start a line of the text stay.
        ("cd\n  gh", 4, vec!["cd", "  gh"]),
    ] {
        assert_eq!(rows(&wrapped(value, columns, None)), expected, "{value:?} at {columns}");
    }
}

#[test]
fn the_caret_in_hanging_blanks_stays_at_the_end_of_their_row() {
    let caret = |value: &str, columns, offset, starts_row| {
        let cursor = TextCursor::new(offset, CursorShape::Bar, true).starting_row(starts_row);
        let frame = wrapped(value, columns, Some(cursor));
        frame.cursor().map(|cursor| (cursor.row(), cursor.column()))
    };
    for offset in 4..=6 {
        assert_eq!(caret("cdef   gh", 4, offset, false), Some((0, 4)), "before blank {offset}");
        assert_eq!(caret("cdef   gh", 4, offset, true), Some((0, 4)), "before blank {offset}");
    }
    assert_eq!(caret("cdef   gh", 4, 8, false), Some((1, 1)));
    assert_eq!(caret("cdef  ", 4, 6, false), Some((0, 4)), "the end of the text");
    // Between the blanks and the word the caret is on either row, as the field asks.
    for (value, columns, offset, end) in [("cdef   gh", 4, 7, 4), ("ab cdef", 5, 3, 3)] {
        assert_eq!(caret(value, columns, offset, false), Some((0, end)), "{value:?}");
        assert_eq!(caret(value, columns, offset, true), Some((1, 0)), "{value:?}");
    }
}
