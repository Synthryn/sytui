#![allow(dead_code, reason = "each test binary uses a subset of the helpers")]
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

pub(crate) fn handle(node: u64) -> HostHandle {
    handle_with_generation(node, 1)
}

pub(crate) fn handle_with_generation(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

pub(crate) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

pub(crate) fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let operations = operations.into_iter().chain([Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    }]);
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations.collect()).expect("mutation batch")
}
