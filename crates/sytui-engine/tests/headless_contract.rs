#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{HeadlessEngine, HeadlessError};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn batch() -> MutationBatch {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("headless", MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(7).expect("transaction") },
        ],
    )
    .expect("batch")
}

#[test]
fn protocol_bytes_run_through_cells_and_ansi_without_terminal_or_napi() {
    let bytes = batch().encode().expect("encoded batch");
    let mut engine = HeadlessEngine::new(12);
    engine.apply_bytes(&bytes).expect("headless apply");
    let frame = engine.frame().expect("headless frame");

    assert_eq!(frame.revision(), 1);
    assert_eq!(frame.screen().columns(), 12);
    assert_eq!(frame.screen().text_at(0, 0), Some("h"));
    assert!(frame.ansi().as_str().contains('h'));
}

#[test]
fn malformed_protocol_bytes_fail_closed_before_engine_mutation() {
    let mut engine = HeadlessEngine::new(12);
    let error = engine.apply_bytes(b"bad").expect_err("invalid bytes");
    assert!(matches!(error, HeadlessError::Protocol(_)));
    assert_eq!(engine.revision(), 0);
    assert!(engine.frame().expect("empty frame").is_noop());
}

#[test]
fn repeated_headless_frame_is_a_deterministic_noop() {
    let mut engine = HeadlessEngine::new(12);
    engine.apply_batch(&batch()).expect("batch");
    let first = engine.frame().expect("first");
    let second = engine.frame().expect("second");
    assert!(!first.is_noop());
    assert!(second.is_noop());
    assert!(second.ansi().bytes().is_empty());
}
