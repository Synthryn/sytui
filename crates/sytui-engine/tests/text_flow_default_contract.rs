#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Text of an element wraps at the width of its box with no flow style authored.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{Engine, LayoutOverlay, LayoutRect, LayoutViewport};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

const WORDS: &str = "alpha beta gamma delta epsilon";

/// The rows a 10 column box draws for `words` under `card_styles` set on the box.
fn rows_of(words: &str, card_styles: &[(&str, PropertyValue)]) -> Vec<String> {
    let (root, card, words_node) = (handle(1), handle(2), handle(3));
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
        Mutation::CreateText { handle: words_node, parent: card, text: text(words) },
        style(root, "width", PropertyValue::Integer(10)),
        style(root, "height", PropertyValue::Integer(6)),
        style(card, "width", PropertyValue::Integer(10)),
    ];
    operations.extend(card_styles.iter().map(|(name, value)| style(card, name, value.clone())));
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 10, rows: 6 }).expect("layout");
    let frame = engine.commit_frame(10).expect("frame");
    (0..6)
        .map(|row| {
            (0..10)
                .map(|column| frame.screen().text_at(row, column).unwrap_or(" ").to_owned())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .filter(|row| !row.is_empty())
        .collect()
}

#[test]
fn text_with_no_flow_style_wraps_at_the_box_width() {
    assert_eq!(rows_of(WORDS, &[]), ["alpha beta", "gamma", "delta", "epsilon"]);
}

#[test]
fn a_flow_style_on_the_box_reaches_the_text_inside_it() {
    let nowrap = [("white-space", PropertyValue::Text(text("nowrap")))];
    assert_eq!(rows_of(WORDS, &nowrap), ["alpha beta"]);
    let breaking = [("overflow-wrap", PropertyValue::Text(text("break-word")))];
    assert_eq!(rows_of("abcdefghijklmnop", &breaking), ["abcdefghij", "klmnop"]);
}

#[test]
fn truncate_on_the_box_ends_the_one_line_of_text_with_an_ellipsis() {
    let truncate = [("truncate", PropertyValue::Bool(true))];
    assert_eq!(rows_of(WORDS, &truncate), ["alpha bet\u{2026}"]);
}

#[test]
fn overlay_text_moves_a_word_that_does_not_fit_to_the_next_row() {
    let (root, owner) = (handle(1), handle(2));
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text("Apply change?") },
            style(root, "width", PropertyValue::Integer(10)),
            style(root, "height", PropertyValue::Integer(2)),
            style(owner, "width", PropertyValue::Integer(1)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let rect = LayoutRect { x: 0, y: 0, width: 8, height: 2 };
    engine
        .layout_with_overlays(
            LayoutViewport { columns: 10, rows: 2 },
            vec![LayoutOverlay::rectangle(90, owner.node().get(), rect, 1, false)],
        )
        .expect("overlay layout");
    let frame = engine.commit_frame(10).expect("frame");
    let row = |row| {
        (0..10)
            .map(|column| frame.screen().text_at(row, column).unwrap_or(" ").to_owned())
            .collect::<String>()
            .trim_end()
            .to_owned()
    };
    assert_eq!([row(0), row(1)], ["Apply", "change?"]);
}
