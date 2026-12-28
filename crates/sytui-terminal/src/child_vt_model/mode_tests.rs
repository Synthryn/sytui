use crate::parse_child_vt;

use super::*;

fn screen(columns: usize, rows: usize, bytes: &[u8]) -> ChildVtModel {
    let mut model = ChildVtModel::new(columns, rows).expect("valid model");
    model.apply_feed(parse_child_vt(bytes)).expect("feed");
    model
}

fn cursor(model: &ChildVtModel) -> (usize, usize) {
    let cursor = model.cursor();
    (cursor.row, cursor.column)
}

fn text(model: &ChildVtModel, row: usize, column: usize) -> Option<String> {
    model.frame().text_at(row, column).map(str::to_owned)
}

#[test]
fn without_autowrap_text_overwrites_the_last_column() {
    let mut model = screen(4, 2, b"\x1b[?7labcdef");
    assert_eq!(cursor(&model), (0, 3));
    assert_eq!(text(&model, 0, 3).as_deref(), Some("f"));
    model.apply_feed(parse_child_vt(b"\x1b[?7hgh")).expect("feed");
    assert_eq!(cursor(&model), (1, 1));
    assert_eq!(text(&model, 1, 0).as_deref(), Some("h"));
}

#[test]
fn origin_mode_counts_rows_from_the_region_and_stays_inside_it() {
    let mut model = screen(4, 6, b"\x1b[3;5r\x1b[?6h");
    assert_eq!(cursor(&model), (2, 0));
    model.apply_feed(parse_child_vt(b"\x1b[2;2H")).expect("feed");
    assert_eq!(cursor(&model), (3, 1));
    assert_eq!(model.reported_cursor(), (2, 2));
    model.apply_feed(parse_child_vt(b"\x1b[99;1H")).expect("feed");
    assert_eq!(cursor(&model), (4, 0));
    model.apply_feed(parse_child_vt(b"\x1b[?6l\x1b[6;1H")).expect("feed");
    assert_eq!(cursor(&model), (5, 0));
}

#[test]
fn a_restored_cursor_brings_back_its_origin_mode() {
    let model = screen(4, 6, b"\x1b[3;5r\x1b7\x1b[?6h\x1b8\x1b[2;1H");
    assert_eq!(cursor(&model), (1, 0));
}

#[test]
fn tab_stops_can_be_set_cleared_and_walked_both_ways() {
    let mut model = screen(30, 1, b"\x1b[5G\x1bH\r\t");
    assert_eq!(cursor(&model), (0, 4));
    model.apply_feed(parse_child_vt(b"\x1b[2I")).expect("feed");
    assert_eq!(cursor(&model), (0, 16));
    model.apply_feed(parse_child_vt(b"\x1b[2Z")).expect("feed");
    assert_eq!(cursor(&model), (0, 4));
    model.apply_feed(parse_child_vt(b"\x1b[g\r\t")).expect("feed");
    assert_eq!(cursor(&model), (0, 8));
    model.apply_feed(parse_child_vt(b"\x1b[3g\r\t")).expect("feed");
    assert_eq!(cursor(&model), (0, 29));
}

#[test]
fn widening_keeps_custom_stops_and_adds_default_ones() {
    let mut model = screen(10, 1, b"\x1b[3g\x1b[4G\x1bH");
    model.resize(20, 1).expect("resize");
    model.apply_feed(parse_child_vt(b"\r\t")).expect("feed");
    assert_eq!(cursor(&model), (0, 3));
    model.apply_feed(parse_child_vt(b"\t")).expect("feed");
    assert_eq!(cursor(&model), (0, 16));
}

#[test]
fn colon_colours_read_like_their_semicolon_forms() {
    for (colon, plain) in [
        (&b"\x1b[38:2::1:2:3mx"[..], &b"\x1b[38;2;1;2;3mx"[..]),
        (b"\x1b[38:2:1:2:3mx", b"\x1b[38;2;1;2;3mx"),
        (b"\x1b[1;48:5:200;3mx", b"\x1b[1;48;5;200;3mx"),
        (b"\x1b[4:3mx", b"\x1b[4mx"),
        (b"\x1b[4m\x1b[4:0mx", b"\x1b[4m\x1b[24mx"),
    ] {
        let (colon, plain) = (screen(4, 1, colon), screen(4, 1, plain));
        assert_eq!(colon.current_style(), plain.current_style());
        assert_eq!(text(&colon, 0, 0).as_deref(), Some("x"));
    }
}

#[test]
fn an_unknown_colon_form_changes_no_style_and_prints_nothing() {
    let model = screen(4, 1, b"\x1b[31:7m\x1b[2:3Hx");
    let plain = screen(4, 1, b"x");
    assert_eq!(model.current_style(), plain.current_style());
    assert_eq!(cursor(&model), (0, 1));
}
