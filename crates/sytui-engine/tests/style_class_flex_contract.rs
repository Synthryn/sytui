#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Rust class runtime parity with the TypeScript compiler for the Tailwind
//! flex item utilities (`shrink`, `shrink-0`, `grow-0`, `grow-<n>`, `basis-*`).

use std::collections::BTreeMap;

use sytui_engine::Engine;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn root() -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(1).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn apply(source: &str) -> Result<BTreeMap<String, PropertyValue>, String> {
    let mut engine = Engine::new();
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root() },
            Mutation::SetStyleClasses {
                handle: root(),
                source: BoundedText::try_from_str(source, MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    match engine.apply_batch(&batch) {
        Ok(()) => Ok(engine.node(root()).expect("node").styles().clone()),
        Err(error) => {
            assert!(engine.node(root()).is_err(), "partial state published for {source:?}");
            Err(error.to_string())
        }
    }
}

fn styles(source: &str) -> BTreeMap<String, PropertyValue> {
    apply(source).expect(source)
}

fn integer(source: &str, key: &str) -> Option<i64> {
    styles(source).get(key).and_then(|value| match value {
        PropertyValue::Integer(value) => Some(*value),
        _ => None,
    })
}

fn text_of(source: &str, key: &str) -> Option<String> {
    styles(source).get(key).and_then(|value| match value {
        PropertyValue::Text(value) => Some(value.as_str().to_owned()),
        _ => None,
    })
}

#[test]
fn shrink_utilities_retain_the_flex_shrink_weight() {
    assert_eq!(integer("shrink-0", "flex-shrink"), Some(0));
    assert_eq!(integer("shrink", "flex-shrink"), Some(1));
    assert_eq!(integer("shrink-3", "flex-shrink"), Some(3));
    // The last utility wins, as in the TypeScript compiler.
    assert_eq!(integer("shrink-0 shrink", "flex-shrink"), Some(1));
    assert_eq!(integer("shrink grow", "flex-shrink"), Some(1));
}

#[test]
fn grow_utilities_retain_the_flex_grow_weight() {
    assert_eq!(integer("grow-0", "flex-grow"), Some(0));
    assert_eq!(integer("grow-3", "flex-grow"), Some(3));
    assert_eq!(integer("grow grow-0", "flex-grow"), Some(0));
}

#[test]
fn basis_utilities_retain_a_cell_or_auto_flex_basis() {
    assert_eq!(text_of("basis-12", "flex-basis").as_deref(), Some("cells:12"));
    assert_eq!(text_of("basis-auto", "flex-basis").as_deref(), Some("auto"));
    assert_eq!(text_of("basis-12 basis-auto", "flex-basis").as_deref(), Some("auto"));
}

#[test]
fn malformed_flex_item_utilities_reject_the_whole_class_list() {
    for source in ["shrink-x", "grow-a", "basis-x", "shrink-0 shrink-"] {
        assert!(apply(source).is_err(), "{source:?} must be rejected");
    }
}
