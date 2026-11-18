#![expect(
    clippy::expect_used,
    reason = "This fuzz corpus uses immediate-failure setup assertions in actual test helpers."
)]

use std::panic::{AssertUnwindSafe, catch_unwind};

use sytui_engine::Engine;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let mut operations = operations;
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid batch")
}

#[test]
fn deterministic_operation_sequences_preserve_engine_safety() {
    let root = handle(1);
    let child = handle(2);
    let root_batch = batch(1, vec![Mutation::CreateRoot { handle: root }]);
    let child_batch = batch(
        2,
        vec![
            Mutation::CreateText {
                handle: child,
                parent: root,
                text: BoundedText::try_from_str("fuzz", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("text"),
            },
            Mutation::Append { parent: root, child },
        ],
    );
    let invalid_batch = batch(3, vec![Mutation::CreateView { handle: child, parent: root }]);
    let batches = [root_batch, child_batch, invalid_batch];

    for sequence in 0..256_u16 {
        let result = catch_unwind(AssertUnwindSafe(|| {
            let mut engine = Engine::new();
            for (index, candidate) in batches.iter().enumerate() {
                if sequence & (1 << index) != 0 {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the fuzz smoke accepts any outcome except a panic"
                    )]
                    let _ = engine.apply_batch(candidate);
                }
            }
            let _ = engine.node_count();
            let _ = engine.roots();
        }));
        assert!(result.is_ok(), "operation sequence {sequence} panicked");
    }
}
