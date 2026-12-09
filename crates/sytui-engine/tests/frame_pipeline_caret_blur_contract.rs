#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A caret that leaves a frame whose cells did not change must still hide the terminal cursor.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{Engine, FramePipelineOptions, LayoutViewport};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

fn apply(engine: &mut Engine, transaction: u64, mutations: Vec<Mutation>) {
    let mut mutations = mutations;
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
}

#[test]
fn blurring_an_empty_input_hides_the_cursor_though_no_cell_changed() {
    let (root, input) = (handle(1), handle(2));
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            property(input, "value", PropertyValue::Text(text(""))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(0)),
            style(input, "width", PropertyValue::Integer(8)),
        ],
    );
    let focused = engine.commit_frame(20).expect("focused frame");
    assert!(focused.ansi().as_str().contains("\x1b[?25h"), "{:?}", focused.ansi());

    apply(&mut engine, 2, vec![property(input, "inputFocused", PropertyValue::Bool(false))]);
    let blurred = engine.commit_frame(20).expect("blurred frame");
    assert!(blurred.diff().is_noop(), "the caret is no cell, so no cell changed");
    assert!(blurred.ansi().as_str().contains("\x1b[?25l"), "{:?}", blurred.ansi());
}

#[test]
fn a_complete_repaint_without_a_caret_hides_a_cursor_the_cut_short_write_left_shown() {
    let (root, input) = (handle(1), handle(2));
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            property(input, "value", PropertyValue::Text(text(""))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(0)),
            style(input, "width", PropertyValue::Integer(8)),
        ],
    );
    engine.commit_frame(20).expect("focused frame");

    // The caret leaves, but the frame that would have hidden the cursor never reached the
    // terminal: the host repaints everything from a reset baseline.
    apply(&mut engine, 2, vec![property(input, "inputFocused", PropertyValue::Bool(false))]);
    engine.reset_frame_baseline();
    let mut options = FramePipelineOptions::new(20);
    options.ansi.full_frame = true;
    let repaint = engine.commit_frame_with_options(options).expect("complete repaint");
    assert!(
        repaint.ansi().as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"),
        "{:?}",
        repaint.ansi()
    );
    assert!(repaint.ansi().as_str().contains("\x1b[?25l"), "{:?}", repaint.ansi());
}

#[test]
fn the_cursor_is_parked_after_a_wide_character_and_hidden_when_focus_leaves() {
    let (root, input) = (handle(1), handle(2));
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("界a") },
            property(input, "value", PropertyValue::Text(text("界a"))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(3)),
            style(input, "width", PropertyValue::Integer(8)),
        ],
    );
    let focused = engine.commit_frame(20).expect("focused frame");
    let ansi = focused.ansi().as_str();
    assert!(ansi.ends_with("\x1b[1;3H\x1b[?25h\x1b[?2026l"), "{ansi:?}");

    apply(&mut engine, 2, vec![property(input, "inputFocused", PropertyValue::Bool(false))]);
    let blurred = engine.commit_frame(20).expect("blurred frame");
    let ansi = blurred.ansi().as_str();
    assert!(ansi.contains("\x1b[?25l") && !ansi.contains("\x1b[?25h"), "{ansi:?}");
}
