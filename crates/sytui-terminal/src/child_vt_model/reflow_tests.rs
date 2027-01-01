use super::ChildVtModel;
use crate::parse_child_vt;

fn screen(columns: usize, rows: usize, output: &str) -> ChildVtModel {
    let mut model = ChildVtModel::new(columns, rows).expect("model");
    feed(&mut model, output);
    model
}

fn feed(model: &mut ChildVtModel, output: &str) {
    model.apply_feed(parse_child_vt(output.as_bytes())).expect("child output");
}

/// The history and the screen as text, a line per row and without blank rows at the end.
fn all_text(model: &ChildVtModel) -> String {
    let screen = model.cells().chunks(model.columns());
    let rows = model.scrollback().iter().map(Vec::as_slice).chain(screen);
    let text = |row: &[super::ChildVtCell]| {
        let cells = row
            .iter()
            .filter(|cell| !matches!(cell.role(), super::ChildVtCellRole::Continuation { .. }));
        cells.map(|cell| cell.text().unwrap_or(" ")).collect::<String>().trim_end().to_owned()
    };
    rows.map(text).collect::<Vec<_>>().join("\n").trim_end().to_owned()
}

fn cursor(model: &ChildVtModel) -> (usize, usize) {
    (model.cursor().row, model.cursor().column)
}

#[test]
fn a_narrower_screen_and_back_loses_no_text() {
    let output = "first line\r\nsecond line\r\nthird\r\n$ make all";
    let mut model = screen(12, 3, output);
    let before = model.clone();
    model.resize(5, 3).expect("narrower");
    assert_eq!(all_text(&model), "first\n line\nsecon\nd lin\ne\nthird\n$ mak\ne all");
    assert_eq!(cursor(&model), (2, 4), "after a full row the cursor waits at its end");
    model.resize(12, 3).expect("wide again");
    assert_eq!(all_text(&model), all_text(&before));
    assert_eq!(cursor(&model), cursor(&before));
    assert_eq!(model.scrollback_len(), before.scrollback_len());
}

#[test]
fn text_goes_on_where_the_cursor_is_after_a_resize() {
    let mut model = screen(8, 4, "$ abcd");
    model.resize(4, 4).expect("narrower");
    feed(&mut model, "ef");
    assert_eq!(all_text(&model), "$ ab\ncdef");
    feed(&mut model, "g");
    assert_eq!(all_text(&model), "$ ab\ncdef\ng");
    model.resize(20, 4).expect("wider");
    feed(&mut model, "h");
    assert_eq!(all_text(&model), "$ abcdefgh");
}

#[test]
fn only_lines_that_wrapped_are_joined() {
    // A full row and a line feed, a wrap, and a wrap whose first row was written again.
    let mut model = screen(4, 6, "abcd\r\nefghij\r\nklmnop\x1b[4;4HN");
    model.resize(8, 6).expect("wider");
    assert_eq!(all_text(&model), "abcd\nefghij\nklmN\nop");
}

#[test]
fn a_wide_grapheme_leaves_no_gap_in_a_line_wrapped_again() {
    let mut model = screen(5, 4, "ab界界c");
    assert_eq!(all_text(&model), "ab界\n界c");
    model.resize(3, 4).expect("narrower");
    assert_eq!(all_text(&model), "ab\n界\n界c");
    model.resize(9, 4).expect("wider");
    assert_eq!(all_text(&model), "ab界界c");
}

#[test]
fn a_coloured_bar_takes_no_second_row_on_a_narrower_screen() {
    let mut model = screen(10, 3, "\x1b[44mbar\x1b[K\x1b[0m\r\nnext");
    model.resize(5, 3).expect("narrower");
    assert_eq!(all_text(&model), "bar\nnext");
    assert_eq!(model.style_at(0, 4).expect("the bar's last cell").params, [44]);
}

#[test]
fn the_alternate_screen_is_not_wrapped_again() {
    let mut model = screen(6, 2, "\x1b[?1049habcdefgh");
    model.resize(3, 2).expect("narrower");
    assert_eq!(all_text(&model), "abc\ngh");
}

#[test]
fn rows_are_counted_when_they_leave_the_screen_and_not_when_they_wrap() {
    let mut model = screen(4, 2, "abcd\r\nefgh\r\ni");
    assert_eq!(model.active_screen().scrolled_off(), 1);
    model.resize(2, 2).expect("narrower");
    assert_eq!(all_text(&model), "ab\ncd\nef\ngh\ni");
    // Of the screen, only "ef" went into the history; "ab" and "cd" were there as one row.
    assert_eq!(model.scrollback_len(), 3);
    assert_eq!(model.active_screen().scrolled_off(), 2);
}

#[test]
fn text_below_the_cursor_is_kept_when_the_lines_above_it_take_more_rows() {
    let mut model = screen(8, 4, "one line\r\ntwo line\r\n> \r\nhelp\x1b[3;3H");
    model.resize(4, 4).expect("narrower");
    assert_eq!(all_text(&model), "one\nline\ntwo\nline\n>\nhelp");
    assert_eq!(cursor(&model), (2, 2));
}

#[test]
fn a_redraw_of_the_console_leaves_the_start_of_a_line_in_the_history() {
    let mut model = screen(4, 2, "abcdef\r\ng");
    assert_eq!(model.scrollback_len(), 1);
    model.resize_redrawn(8, 2).expect("wider");
    feed(&mut model, "\x1b[Hef\x1b[K\r\ng\x1b[K");
    assert_eq!(all_text(&model), "abcd\nef\ng");
}
