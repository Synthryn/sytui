//! Cell paint follows the text policy Taffy measured: the painted rows equal the
//! measured height, clipped or ellipsized as the policy asks.
#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{CellRole, Engine, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

/// Paint `content` in a text node `width` cells wide under `styles`; returns the painted
/// rows without trailing blanks.
fn paint(content: &str, width: i64, styles: &[(&str, PropertyValue)]) -> Vec<String> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateText { handle: handle(2), parent: handle(1), text: text(content) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(1, "width", PropertyValue::Integer(30)),
        style(2, "width", PropertyValue::Integer(width)),
    ];
    mutations.extend(styles.iter().map(|(name, value)| style(2, name, value.clone())));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("tree applies");
    engine.layout(LayoutViewport { columns: 30, rows: 8 }).expect("layout");
    let frame = engine.commit_frame(30).expect("frame");
    let screen = frame.screen();
    let mut rows: Vec<String> = (0..screen.rows())
        .map(|row| {
            (0..screen.columns())
                .filter(|&column| {
                    screen.cell(row, column).is_some_and(|cell| cell.role() == CellRole::Head)
                })
                .filter_map(|column| screen.text_at(row, column))
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .collect();
    while rows.last().is_some_and(String::is_empty) {
        rows.pop();
    }
    rows
}

#[test]
fn nowrap_clips_without_a_marker() {
    assert_eq!(paint("hello world", 5, &[("white-space", word("nowrap"))]), ["hello"]);
}

#[test]
fn text_transform_changes_the_text_that_is_measured_and_painted() {
    let rows =
        |transform: &str| paint("hello wide world", 5, &[("text-transform", word(transform))]);
    assert_eq!(rows("uppercase"), ["HELLO", "WIDE", "WORLD"]);
    assert_eq!(rows("lowercase"), ["hello", "wide", "world"]);
    assert_eq!(rows("capitalize"), ["Hello", "Wide", "World"]);
    // `ß` upper-cases to two cells: the wider text wraps and the painted rows follow it.
    assert_eq!(paint("ßß ß", 4, &[("text-transform", word("uppercase"))]), ["SSSS", "SS"]);
}

#[test]
fn truncate_ends_the_row_with_an_ellipsis() {
    let truncate = [("truncate", PropertyValue::Bool(true))];
    assert_eq!(paint("hello world", 8, &truncate), ["hello w…"]);
    assert_eq!(paint("short", 8, &truncate), ["short"]);
    // Three 2-cell glyphs leave 5 cells before the 1-cell marker: two glyphs fit.
    assert_eq!(paint("界界界界界", 6, &truncate), ["界界…"]);
}

#[test]
fn truncate_uses_ascii_dots_for_the_ascii_glyph_profile() {
    let styles = [("truncate", PropertyValue::Bool(true)), ("glyphProfile", word("ascii"))];
    assert_eq!(paint("hello world", 8, &styles), ["hello..."]);
}

#[test]
fn line_clamp_ellipsizes_the_last_visible_row() {
    let clamp = [("line-clamp", PropertyValue::Integer(2))];
    assert_eq!(paint("aaa bbb ccc ddd", 6, &clamp), ["aaa", "bbb…"]);
    // The text already fits its rows: no marker.
    assert_eq!(paint("aaa bbb", 6, &clamp), ["aaa", "bbb"]);
    // Wide glyphs: the last row gives up a whole glyph for the marker.
    assert_eq!(paint("界界界 界界界 界界界", 6, &clamp), ["界界界", "界界…"]);
}

#[test]
fn break_all_splits_at_any_grapheme_by_width() {
    let break_all = [("word-break", word("break-all"))];
    assert_eq!(paint("abcdefgh", 3, &break_all), ["abc", "def", "gh"]);
    // 4 cells hold two 2-cell emoji.
    assert_eq!(paint("😀😀😀", 4, &break_all), ["😀😀", "😀"]);
    // A 2-cell glyph never straddles a 3-cell row edge.
    assert_eq!(paint("界界界", 3, &break_all), ["界", "界", "界"]);
}

#[test]
fn pre_wrap_keeps_spaces_and_newlines_while_normal_collapses_them() {
    assert_eq!(paint("a  b\nc", 10, &[("white-space", word("pre-wrap"))]), ["a  b", "c"]);
    assert_eq!(paint("a  b\nc", 10, &[("white-space", word("normal"))]), ["a b c"]);
}

#[test]
fn pre_never_wraps_and_clips_to_the_box() {
    assert_eq!(paint("a b c d\ne", 3, &[("white-space", word("pre"))]), ["a b", "e"]);
}
