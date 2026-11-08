#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{Engine, classify_style_classes};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

fn applies(source: &str) -> bool {
    let root = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(1).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    );
    let text = BoundedText::try_from_str(source, sytui_protocol::MAX_TEXT_BYTES).expect("text");
    let operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::SetStyleClasses { handle: root, source: text },
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ];
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    Engine::new().apply_batch(&batch).is_ok()
}

#[test]
fn accepted_tokens_apply_and_each_unsupported_token_is_reported_in_order() {
    let source = "p-1 mono:not-a-real-utility bg-default group-hover:bg-default \
                  unknown:bg-default font-bold not-a-utility";
    let classified = classify_style_classes(source).expect("classification");

    assert_eq!(classified.accepted, "p-1 bg-default group-hover:bg-default font-bold");
    let tokens: Vec<&str> =
        classified.unsupported.iter().map(|entry| entry.token.as_str()).collect();
    assert_eq!(tokens, ["mono:not-a-real-utility", "unknown:bg-default", "not-a-utility"]);
    assert!(classified.unsupported.iter().all(|entry| !entry.reason.is_empty()));

    assert!(!applies(source), "the full list is rejected atomically");
    assert!(applies(&classified.accepted), "the accepted subset must apply");
    for entry in &classified.unsupported {
        assert!(!applies(&entry.token), "{} must be rejected by set-style-classes", entry.token);
    }
}

#[test]
fn empty_and_fully_supported_lists_report_nothing_unsupported() {
    for source in ["", "   ", "p-1  bg-default"] {
        let classified = classify_style_classes(source).expect("classification");
        assert!(classified.unsupported.is_empty(), "{source:?}");
        assert!(applies(&classified.accepted), "{source:?}");
    }
}

#[test]
fn malformed_tokens_are_isolated_from_their_neighbours() {
    let classified = classify_style_classes("p-1 bg-[ font-bold").expect("classification");
    assert_eq!(classified.accepted, "p-1 font-bold");
    let tokens: Vec<&str> =
        classified.unsupported.iter().map(|entry| entry.token.as_str()).collect();
    assert_eq!(tokens, ["bg-["]);
}
