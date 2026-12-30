#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

//! A cut line that holds only boxes ends with an ellipsis its block paints.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
mod handle_fixture;
use frame_pipeline_common::*;

use sytui_engine::Engine;
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

#[test]
fn a_block_paints_the_ellipsis_of_a_line_of_boxes() {
    let word = |value: &str| PropertyValue::Text(text(value));
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "display", word("block")),
        style(handle(2), "width", PropertyValue::Integer(9)),
        style(handle(2), "paddingTop", PropertyValue::Integer(1)),
        style(handle(2), "paddingLeft", PropertyValue::Integer(1)),
        style(handle(2), "truncate", PropertyValue::Bool(true)),
    ];
    for (boxed, label) in [(3, "one"), (5, "two"), (7, "six")] {
        operations.extend([
            Mutation::CreateView { handle: handle(boxed), parent: handle(2) },
            style(handle(boxed), "display", word("inline-block")),
            Mutation::CreateText {
                handle: handle(boxed + 1),
                parent: handle(boxed),
                text: text(label),
            },
        ]);
    }
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
        .expect("batch applies");
    lay_out(&mut engine, 12, 3);
    let frame = engine.commit_frame(12).expect("frame");
    let row = |row: usize| -> String {
        (0..12).map(|column| frame.screen().text_at(row, column).unwrap_or(" ")).collect()
    };
    assert_eq!([row(0), row(1), row(2)], ["            ", " onetwo\u{2026}    ", "            "]);
}
