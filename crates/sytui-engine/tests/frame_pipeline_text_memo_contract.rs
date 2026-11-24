//! Shaped text kept between frames must follow the node, its box and its text.

#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::Engine;
use sytui_protocol::{CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, TransactionId};

fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let mut operations = operations;
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn row(frame: &sytui_engine::CommittedFrame, row: usize, columns: usize) -> String {
    (0..columns).map(|column| frame.screen().text_at(row, column).unwrap_or(" ")).collect()
}

/// Two sibling texts: only the second one changes between frames, and then the viewport narrows.
#[test]
fn reshaping_follows_text_edits_and_width_changes_of_remembered_nodes() {
    let (root, view, first, second) = (handle(1), handle(2), handle(3), handle(4));
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: first, parent: view, text: text("alpha beta") },
                Mutation::Append { parent: view, child: first },
                Mutation::CreateText { handle: second, parent: view, text: text("one") },
                Mutation::Append { parent: view, child: second },
            ],
        ))
        .expect("mount");
    lay_out(&mut engine, 12, 4);
    let frame = engine.commit_frame(12).expect("first frame");
    assert_eq!(row(&frame, 0, 12).trim_end(), "alpha beta");
    assert_eq!(row(&frame, 1, 12).trim_end(), "one");

    engine
        .apply_batch(&batch(2, vec![Mutation::SetText { handle: second, text: text("two") }]))
        .expect("edit");
    lay_out(&mut engine, 12, 4);
    let frame = engine.commit_frame(12).expect("edited frame");
    assert_eq!(row(&frame, 0, 12).trim_end(), "alpha beta");
    assert_eq!(row(&frame, 1, 12).trim_end(), "two");

    lay_out(&mut engine, 6, 4);
    let frame = engine.commit_frame(6).expect("narrow frame");
    assert_eq!(row(&frame, 0, 6).trim_end(), "alpha");
    assert_eq!(row(&frame, 1, 6).trim_end(), "beta");
    assert_eq!(row(&frame, 2, 6).trim_end(), "two");
}
