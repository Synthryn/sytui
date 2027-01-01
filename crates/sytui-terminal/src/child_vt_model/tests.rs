use crate::{ChildVtCursor, ChildVtErase, ChildVtMode, ChildVtOperation, ChildVtStyle};

use super::*;

fn model(columns: usize, rows: usize) -> ChildVtModel {
    ChildVtModel::new(columns, rows).expect("valid model")
}

#[test]
fn split_combining_mark_attaches_to_wrap_pending_cell_before_next_wrap() {
    let mut model = model(2, 2);
    model.apply(ChildVtOperation::Text("ab".into())).expect("text");
    assert!(model.active_screen().wrap_pending);

    model.apply(ChildVtOperation::Text("\u{301}".into())).expect("combining mark");
    assert_eq!(model.text_at(0, 0), Some("a"));
    assert_eq!(model.text_at(0, 1), Some("b\u{301}"));
    assert!(model.active_screen().wrap_pending);

    model.apply(ChildVtOperation::Text("c".into())).expect("next spacing character");
    assert_eq!(model.text_at(1, 0), Some("c"));
    assert_eq!(model.text_at(0, 1), Some("b\u{301}"));
}

#[test]
fn same_feed_combining_mark_stays_with_its_spacing_character() {
    let mut model = model(2, 2);
    model.apply(ChildVtOperation::Text("ab\u{301}".into())).expect("text");

    assert_eq!(model.text_at(0, 0), Some("a"));
    assert_eq!(model.text_at(0, 1), Some("b\u{301}"));
    assert!(model.active_screen().wrap_pending);
}

#[test]
fn combining_marks_handle_single_column_and_wide_wrap_pending_cells() {
    let mut single_column = model(1, 2);
    single_column.apply(ChildVtOperation::Text("\u{301}".into())).expect("leading combining mark");
    assert_eq!(single_column.text_at(0, 0), None);
    assert!(!single_column.active_screen().wrap_pending);

    single_column.apply(ChildVtOperation::Text("a".into())).expect("single-column text");
    single_column
        .apply(ChildVtOperation::Text("\u{301}".into()))
        .expect("single-column combining mark");
    assert_eq!(single_column.text_at(0, 0), Some("a\u{301}"));
    assert!(single_column.active_screen().wrap_pending);
    single_column.apply(ChildVtOperation::Text("b".into())).expect("single-column wrap");
    assert_eq!(single_column.text_at(1, 0), Some("b"));

    let mut wide = model(2, 2);
    wide.apply(ChildVtOperation::Text("界".into())).expect("wide text");
    wide.apply(ChildVtOperation::Text("\u{301}".into())).expect("wide combining mark");
    assert_eq!(wide.text_at(0, 0), Some("界\u{301}"));
    assert_eq!(
        wide.cell(0, 1).expect("wide continuation").role(),
        ChildVtCellRole::Continuation { head_column: 0 }
    );
    assert!(wide.active_screen().wrap_pending);
    wide.apply(ChildVtOperation::Text("c".into())).expect("wide wrap");
    assert_eq!(wide.text_at(1, 0), Some("c"));
}

#[test]
fn grapheme_width_and_continuation_are_atomic_at_right_edge() {
    let mut model = model(4, 2);
    model.apply(ChildVtOperation::Text("e\u{301}界👩‍💻".into())).expect("text");
    assert_eq!(model.text_at(0, 0), Some("e\u{301}"));
    assert_eq!(model.cell(0, 0).expect("head").role(), ChildVtCellRole::Head { width: 1 });
    assert_eq!(model.cell(0, 1).expect("head").text(), Some("界"));
    assert_eq!(
        model.cell(0, 2).expect("continuation").role(),
        ChildVtCellRole::Continuation { head_column: 1 }
    );
    assert_eq!(model.cell(1, 0).expect("head").text(), Some("👩‍💻"));
    assert_eq!(
        model.cell(1, 1).expect("continuation").role(),
        ChildVtCellRole::Continuation { head_column: 0 }
    );
}

#[test]
fn overwrite_and_erase_clear_whole_grapheme_span() {
    let mut model = model(4, 1);
    model.apply(ChildVtOperation::Text("界".into())).expect("text");
    model
        .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
        .expect("position");
    model.apply(ChildVtOperation::Text("x".into())).expect("overwrite");
    assert_eq!(model.text_at(0, 1), Some("x"));
    model
        .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 1 }))
        .expect("position");
    model.apply(ChildVtOperation::Text("界".into())).expect("text");
    model
        .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
        .expect("position");
    model.apply(ChildVtOperation::Erase(ChildVtErase::Characters(1))).expect("erase");
    assert!(model.cell(0, 0).expect("cell").is_empty());
    assert!(model.cell(0, 1).expect("cell").is_empty());
}

#[test]
fn insert_mode_shifts_complete_spans_and_drops_the_right_edge() {
    let mut model = model(4, 1);
    model.apply(ChildVtOperation::Text("ab界".into())).expect("text");
    model
        .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 1 }))
        .expect("position");
    model
        .apply(ChildVtOperation::Mode(ChildVtMode { private: false, mode: 4, enabled: true }))
        .expect("insert mode");
    model.apply(ChildVtOperation::Text("X".into())).expect("insert");
    assert_eq!(model.text_at(0, 0), Some("X"));
    assert_eq!(model.text_at(0, 1), Some("a"));
    assert_eq!(model.text_at(0, 2), Some("b"));
    assert!(model.cell(0, 3).expect("edge").is_empty());
}

#[test]
fn style_ids_are_interned_and_resets_are_independent() {
    let mut model = model(4, 1);
    model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![10, 11, 53] })).expect("style");
    let first = model.current_style_id();
    model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![54] })).expect("reset frame");
    assert_eq!(model.current_style().params, [10, 11, 53]);
    model.apply(ChildVtOperation::Text("x".into())).expect("styled text");
    assert_eq!(model.cell(0, 0).expect("cell").style(), first);
    assert_eq!(model.style(first).expect("interned style").params, [10, 11, 53]);
    model
        .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![55] }))
        .expect("reset overline");
    assert_eq!(model.current_style().params, [10, 11]);
    model
        .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![58, 5, 1] }))
        .expect("underline color");
    model
        .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![59] }))
        .expect("reset underline color");
    assert_eq!(model.current_style().params, [10, 11]);
    model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![0] })).expect("reset");
    assert_eq!(model.current_style_id(), ChildVtStyleId(0));
    assert_ne!(first, model.current_style_id());
}

#[test]
fn the_byte_limit_rejects_an_operation_before_mutating() {
    let limits = ChildVtModelLimits {
        max_cells: 16,
        max_scrollback: 1,
        max_bytes: 3,
        ..ChildVtModelLimits::DEFAULT
    };
    let mut model = ChildVtModel::with_limits(2, 2, limits).expect("visible cells");
    let before = model.clone();
    let error = model.apply(ChildVtOperation::Text("abcd".into())).expect_err("byte limit");
    assert!(matches!(error, ChildVtModelError::ByteLimitExceeded { .. }));
    assert_eq!(model, before);
}

#[test]
fn a_resize_over_the_byte_limit_drops_the_oldest_history() {
    let mut model = model(2, 1);
    model.apply(ChildVtOperation::Text("ab\r\ncd\r\nef".into())).expect("text");
    model.limits.max_bytes = 4;
    model.resize(2, 1).expect("resize");
    assert_eq!(model.retained_bytes(), 4);
    assert_eq!(model.scrollback_len(), 1);
    assert_eq!(model.scrollback()[0][0].text(), Some("c"));
}

#[test]
fn erase_display_three_clears_scrollback_but_not_visible_cells() {
    let mut model = model(2, 1);
    model.apply(ChildVtOperation::Text("ab\r\ncd".into())).expect("text");
    assert_eq!(model.scrollback_len(), 1);
    model.apply(ChildVtOperation::Erase(ChildVtErase::Display(3))).expect("erase scrollback");
    assert_eq!(model.scrollback_len(), 0);
    assert_eq!(model.text_at(0, 0), Some("c"));
}

#[test]
fn disabled_scrollback_does_not_consume_the_byte_budget() {
    let limits =
        ChildVtModelLimits { max_scrollback: 0, max_bytes: 4, ..ChildVtModelLimits::DEFAULT };
    let mut model = ChildVtModel::with_limits(2, 1, limits).expect("visible cells");
    model.apply(ChildVtOperation::Text("ab\r\ncd".into())).expect("scroll without retention");
    assert_eq!(model.retained_bytes(), 2);
    assert!(model.scrollback().is_empty(), "disabled scrollback keeps no lines");
}

#[test]
fn resizing_through_a_wide_grapheme_moves_it_to_the_next_row() {
    let mut model = model(3, 1);
    model
        .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
        .expect("position");
    model.apply(ChildVtOperation::Text("界".into())).expect("text");
    model.resize(2, 1).expect("resize");
    assert_eq!(model.scrollback_len(), 1);
    assert_eq!(model.text_at(0, 0), Some("界"));
    assert_eq!(
        model.cell(0, 1).expect("continuation").role(),
        ChildVtCellRole::Continuation { head_column: 0 }
    );
}

#[test]
fn alternate_and_reset_keep_screens_isolated() {
    let mut model = model(4, 2);
    model.apply(ChildVtOperation::Text("main".into())).expect("main");
    model.apply(ChildVtOperation::AlternateScreen { enabled: true }).expect("alternate");
    model.apply(ChildVtOperation::Text("alt".into())).expect("alt");
    assert_eq!(model.primary_screen().text_at(0, 0), Some("m"));
    assert_eq!(model.alternate_screen().text_at(0, 0), Some("a"));
    model.apply(ChildVtOperation::Reset).expect("reset");
    assert_eq!(model.screen_kind(), ChildVtScreenKind::Primary);
    assert!(model.primary_screen().text_at(0, 0).is_none());
    assert!(model.alternate_screen().text_at(0, 0).is_none());
}

#[test]
fn detached_frames_use_copy_on_write_storage() {
    let mut model = model(3, 1);
    model.apply(ChildVtOperation::Text("old".into())).expect("text");
    let frame = model.frame();
    model
        .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 1 }))
        .expect("position");
    model.apply(ChildVtOperation::Text("new".into())).expect("text");
    assert_eq!(frame.text_at(0, 0), Some("o"));
    assert_eq!(model.text_at(0, 0), Some("n"));
}

#[test]
fn wrap_pending_belongs_to_each_isolated_screen() {
    let mut model = model(2, 2);
    model.apply(ChildVtOperation::Text("ab".into())).expect("primary edge");
    model.apply(ChildVtOperation::AlternateScreen { enabled: true }).expect("alternate");
    model.apply(ChildVtOperation::Text("b".into())).expect("alternate text");
    model.apply(ChildVtOperation::AlternateScreen { enabled: false }).expect("primary");
    model.apply(ChildVtOperation::Text("c".into())).expect("primary wrap");
    assert_eq!(model.text_at(1, 0), Some("c"));
}

#[test]
fn parser_feed_applies_without_parent_output() {
    let feed = crate::parse_child_vt("A\x1b[31m\u{754c}".as_bytes());
    let mut model = model(4, 1);
    model.apply_feed(feed).expect("child feed");
    assert_eq!(model.text_at(0, 0), Some("A"));
    assert_eq!(model.text_at(0, 1), Some("\u{754c}"));
    assert_eq!(
        model.cell(0, 2).expect("continuation").role(),
        ChildVtCellRole::Continuation { head_column: 1 }
    );
    assert_eq!(model.style_at(0, 1).expect("style").params, [31]);
}
