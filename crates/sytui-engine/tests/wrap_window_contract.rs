//! Contract for the bounded Rust-canonical wrap window.
//!
//! The oracle for row content is the unwindowed `wrap_text` algorithm; the
//! oracle for UTF-16 offsets is an independent `encode_utf16` count over the
//! original source prefix.

use sytui_engine::{
    LineLayoutError, MAX_UNICODE_INPUT_BYTES, MAX_WRAP_WINDOW_ROWS, WrapWindowRequest,
    default_unicode_profile, segment_utf8, wrap_row_count, wrap_text, wrap_window,
};

fn request(columns: usize, first_row: usize, row_limit: usize) -> WrapWindowRequest {
    WrapWindowRequest { columns, initial_column: 0, first_row, row_limit }
}

const SAMPLES: [&str; 6] = [
    "Allows: read allowed/notes.txt and then some more words to wrap",
    "A\tB\tC wide 界界界 and e\u{301}\u{301} 👨‍👩‍👧 🇺🇸🇯🇵 end",
    "one\r\ntwo\nthree\n\nfive\n",
    "नमस्ते दुनिया क्षि क्ष्मी hello",
    "",
    "averyveryverylongunbrokenwordthatmustbesplitatgraphemeboundaries",
];

#[test]
fn every_window_equals_the_matching_slice_of_the_unwindowed_wrap() {
    let profile = default_unicode_profile();
    for text in SAMPLES {
        for columns in [1_usize, 3, 7, 20, 80] {
            let baseline = wrap_text(text, columns, profile).expect("baseline wrap");
            for (first_row, row_limit) in [(0, 1), (0, 4), (1, 3), (2, 50), (50, 5)] {
                let window = wrap_window(text, request(columns, first_row, row_limit), profile)
                    .expect("window");
                let expected: Vec<_> = baseline.iter().skip(first_row).take(row_limit).collect();
                assert_eq!(window.total_rows, baseline.len(), "{text:?} @{columns}");
                assert_eq!(window.first_row, first_row);
                assert_eq!(window.rows.len(), expected.len(), "{text:?} @{columns}");
                for (row, line) in window.rows.iter().zip(expected) {
                    assert_eq!(row.text, line.text);
                    assert_eq!(
                        (row.source_start, row.source_end),
                        (line.source_start, line.source_end)
                    );
                    assert_eq!(
                        (row.width, row.hard_break, row.overflow),
                        (line.width, line.hard_break, line.overflow)
                    );
                }
                assert_eq!(
                    wrap_row_count(text, columns, 0, profile).expect("count"),
                    baseline.len()
                );
            }
        }
    }
}

#[test]
fn utf16_ranges_match_an_independent_prefix_count_and_stay_on_graphemes() {
    let profile = default_unicode_profile();
    for text in SAMPLES {
        let boundaries: Vec<usize> = std::iter::once(0)
            .chain(segment_utf8(text.as_bytes(), profile).clusters().iter().map(|c| c.source_end))
            .collect();
        for columns in [1_usize, 5, 17] {
            let window = wrap_window(text, request(columns, 0, MAX_WRAP_WINDOW_ROWS), profile)
                .expect("window");
            for row in &window.rows {
                assert_eq!(row.source_start_utf16, text[..row.source_start].encode_utf16().count());
                assert_eq!(row.source_end_utf16, text[..row.source_end].encode_utf16().count());
                assert!(
                    boundaries.contains(&row.source_start),
                    "{text:?} start {}",
                    row.source_start
                );
                assert!(boundaries.contains(&row.source_end), "{text:?} end {}", row.source_end);
            }
        }
    }
}

#[test]
fn rows_cover_the_original_text_without_gaps_or_gutters() {
    let profile = default_unicode_profile();
    let text = "alpha beta\tgamma 😀😀 delta\r\nepsilon  zeta\n";
    let window = wrap_window(text, request(6, 0, MAX_WRAP_WINDOW_ROWS), profile).expect("window");
    let mut cursor = 0;
    for row in &window.rows {
        // Only a mandatory terminator may sit between consecutive rows.
        let gap = &text[cursor..row.source_start];
        assert!(gap.is_empty() || gap == "\r\n" || gap == "\n", "gap {gap:?}");
        // Original text is returned by source range; display text may expand tabs.
        if !text[row.source_start..row.source_end].contains('\t') {
            assert_eq!(&text[row.source_start..row.source_end], row.text);
        }
        cursor = row.source_end;
    }
    // A trailing terminator leaves one final empty row positioned at the end of the text.
    assert_eq!(cursor, text.len());
    assert_eq!(window.rows.last().map(|row| row.text.as_str()), Some(""));
}

#[test]
fn tabs_keep_their_source_character_while_display_expands() {
    let profile = default_unicode_profile();
    let window = wrap_window("A\tB", request(8, 0, 4), profile).expect("tab window");
    assert_eq!(window.rows.len(), 1);
    assert_eq!(window.rows[0].text, "A   B");
    assert_eq!((window.rows[0].source_start, window.rows[0].source_end), (0, 3));
    assert_eq!(window.rows[0].source_end_utf16, 3);
}

#[test]
fn a_window_materializes_only_its_rows_for_a_maximum_size_text() {
    let profile = default_unicode_profile();
    let word = "lorem ";
    let text = word.repeat(MAX_UNICODE_INPUT_BYTES / word.len());
    assert!(text.len() <= MAX_UNICODE_INPUT_BYTES);
    let columns = 10;
    let total = wrap_row_count(&text, columns, 0, profile).expect("count");
    assert!(total > 5_000, "fixture must be much larger than any window: {total}");

    let middle = wrap_window(&text, request(columns, total / 2, 12), profile).expect("middle");
    assert_eq!(middle.total_rows, total);
    assert_eq!(middle.rows.len(), 12);
    let returned: usize = middle.rows.iter().map(|row| row.text.len()).sum();
    assert!(returned <= 12 * columns, "window output must not scale with the document: {returned}");
    let all = wrap_text(&text, columns, profile).expect("all");
    assert_eq!(middle.rows[0].source_start, all[total / 2].source_start);

    let tail = wrap_window(&text, request(columns, total - 2, 12), profile).expect("tail");
    assert_eq!(tail.rows.len(), 2);
    let past = wrap_window(&text, request(columns, total + 9, 12), profile).expect("past end");
    assert_eq!(past.rows.len(), 0);
    assert_eq!(past.total_rows, total);
}

#[test]
fn malformed_and_over_budget_requests_fail_closed() {
    let profile = default_unicode_profile();
    assert!(matches!(
        wrap_window("x", request(0, 0, 1), profile),
        Err(LineLayoutError::InvalidColumns { .. })
    ));
    assert!(matches!(
        wrap_window("x", request(40_000, 0, 1), profile),
        Err(LineLayoutError::InvalidColumns { .. })
    ));
    assert!(matches!(
        wrap_window("x", request(4, 0, 0), profile),
        Err(LineLayoutError::InvalidWindow { actual: 0, .. })
    ));
    assert!(matches!(
        wrap_window("x", request(4, 0, MAX_WRAP_WINDOW_ROWS + 1), profile),
        Err(LineLayoutError::InvalidWindow { .. })
    ));
    let bad_initial =
        WrapWindowRequest { columns: 4, initial_column: 5, first_row: 0, row_limit: 1 };
    assert!(matches!(
        wrap_window("x", bad_initial, profile),
        Err(LineLayoutError::InvalidInitialColumn { .. })
    ));
    let oversize = "a".repeat(MAX_UNICODE_INPUT_BYTES + 1);
    assert!(matches!(
        wrap_window(&oversize, request(4, 0, 1), profile),
        Err(LineLayoutError::Input(_))
    ));
    assert!(matches!(wrap_row_count(&oversize, 4, 0, profile), Err(LineLayoutError::Input(_))));
}

#[test]
fn an_initial_column_shortens_only_the_first_row() {
    let profile = default_unicode_profile();
    let first = WrapWindowRequest { columns: 6, initial_column: 4, first_row: 0, row_limit: 8 };
    let window = wrap_window("abcd efgh", first, profile).expect("window");
    let rows: Vec<_> = window.rows.iter().map(|row| row.text.as_str()).collect();
    assert_eq!(rows, ["ab", "cd ", "efgh"]);
}

#[test]
fn a_space_that_overflows_hangs_on_its_row_and_never_opens_a_blank_row() {
    let profile = default_unicode_profile();
    let window =
        wrap_window("one two three four five", request(5, 0, 16), profile).expect("window");
    let rows: Vec<_> = window.rows.iter().map(|row| row.text.as_str()).collect();
    assert_eq!(rows, ["one ", "two ", "three ", "four ", "five"]);
    assert!(window.rows.iter().all(|row| row.width <= 5 && !row.overflow));
    // The hung space is part of its row's source range, so copy keeps it.
    assert_eq!(
        (window.rows[2].source_start, window.rows[2].source_end),
        (8, 14),
        "\"three \" spans bytes 8..14"
    );
}
