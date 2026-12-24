use crate::parse_child_vt;

use super::*;

fn screen(columns: usize, rows: usize, bytes: &[u8]) -> ChildVtModel {
    let mut model = ChildVtModel::new(columns, rows).expect("valid model");
    model.apply_feed(parse_child_vt(bytes)).expect("feed");
    model
}

/// Rows as text, an empty cell as a space (`line_text` drops them) and trailing blanks trimmed.
fn rows(model: &ChildVtModel) -> Vec<String> {
    let frame = model.frame();
    (0..frame.rows())
        .map(|row| {
            let text: String = (0..frame.columns())
                .filter_map(|column| match frame.cell(row, column)?.role() {
                    ChildVtCellRole::Continuation { .. } => None,
                    _ => Some(frame.text_at(row, column).unwrap_or(" ")),
                })
                .collect();
            text.trim_end().to_owned()
        })
        .collect()
}

const FILL: &[u8] = b"\x1b[1;1Hr1\x1b[2;1Hr2\x1b[3;1Hr3\x1b[4;1Hr4\x1b[5;1Hr5";

#[test]
fn line_feed_at_the_region_bottom_scrolls_only_the_region() {
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[2;4r\x1b[4;1H\n");
    let model = screen(4, 5, &bytes);
    assert_eq!(rows(&model), ["r1", "r3", "r4", "", "r5"]);
    assert_eq!(model.cursor().row, 3);
    assert_eq!(model.scrollback_len(), 0);
}

#[test]
fn a_full_screen_region_still_feeds_scrollback() {
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[5;1H\n");
    let model = screen(4, 5, &bytes);
    assert_eq!(rows(&model), ["r2", "r3", "r4", "r5", ""]);
    assert_eq!(model.frame().scrollback().len(), 1);
}

#[test]
fn insert_and_delete_lines_work_inside_the_region() {
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[2;4r\x1b[3;1H\x1b[L");
    let model = screen(4, 5, &bytes);
    assert_eq!(rows(&model), ["r1", "r2", "", "r3", "r5"]);
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[2;4r\x1b[2;1H\x1b[M");
    let model = screen(4, 5, &bytes);
    assert_eq!(rows(&model), ["r1", "r3", "r4", "", "r5"]);
}

#[test]
fn reverse_index_at_the_region_top_scrolls_the_region_down() {
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[2;4r\x1b[2;1H\x1bM");
    let model = screen(4, 5, &bytes);
    assert_eq!(rows(&model), ["r1", "", "r2", "r3", "r5"]);
}

#[test]
fn scroll_up_and_down_move_the_region() {
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[2;4r\x1b[S");
    assert_eq!(rows(&screen(4, 5, &bytes)), ["r1", "r3", "r4", "", "r5"]);
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[2;4r\x1b[2T");
    assert_eq!(rows(&screen(4, 5, &bytes)), ["r1", "", "", "r2", "r5"]);
}

#[test]
fn insert_and_delete_characters_shift_the_row() {
    let model = screen(6, 1, b"abcdef\x1b[1;3H\x1b[2@");
    assert_eq!(rows(&model), ["ab  cd"]);
    let model = screen(6, 1, b"abcdef\x1b[1;3H\x1b[2P");
    assert_eq!(rows(&model), ["abef"]);
}

#[test]
fn deleting_before_a_wide_grapheme_keeps_it_whole() {
    let model = screen(6, 1, "ab\u{4e2d}cd\x1b[1;1H\x1b[P".as_bytes());
    assert_eq!(model.text_at(0, 1), Some("\u{4e2d}"));
    assert_eq!(rows(&model), ["b\u{4e2d}cd"]);
}

#[test]
fn an_empty_or_inverted_region_is_ignored_and_a_valid_one_homes_the_cursor() {
    let mut bytes = FILL.to_vec();
    bytes.extend_from_slice(b"\x1b[4;2r\x1b[3;3H\x1b[S");
    assert_eq!(rows(&screen(4, 5, &bytes)), ["r2", "r3", "r4", "r5", ""]);
    let model = screen(4, 5, b"\x1b[3;3H\x1b[2;4r");
    assert_eq!((model.cursor().row, model.cursor().column), (0, 0));
}

#[test]
fn reverse_index_above_the_region_on_the_first_row_stays_there() {
    // Setting the region homes the cursor, so ESC M runs on row 0, above scroll_top.
    let model = screen(20, 5, b"\x1b[2;4r\x1bMx");
    assert_eq!((model.cursor().row, model.cursor().column), (0, 1));
    assert_eq!(rows(&model)[0], "x");
}

#[test]
fn an_automatic_wrap_below_the_region_on_the_last_row_returns_to_the_first_column() {
    let model = screen(6, 4, "\x1b[1;2r\x1b[4;6H\u{4e2d}".as_bytes());
    assert_eq!(rows(&model), ["", "", "", "\u{4e2d}"]);
    let model = screen(6, 4, b"\x1b[1;2r\x1b[4;6Hab");
    assert_eq!(rows(&model), ["", "", "", "b    a"]);
}
