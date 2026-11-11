use super::*;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
        .expect("test text remains bounded")
}

fn batch(session: SessionId, transaction: u64, value: &str) -> MutationBatch {
    let root = HostHandle::new(
        session,
        NodeId::new(1).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    );
    let child = HostHandle::new(
        session,
        NodeId::new(2).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    );
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: child, parent: root, text: text(value) },
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") },
        ],
    )
    .expect("test batch")
}

fn commit_only(transaction: u64) -> MutationBatch {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") }],
    )
    .expect("commit-only batch")
}

fn update(session: SessionId, transaction: u64, value: &str) -> MutationBatch {
    let child = HostHandle::new(
        session,
        NodeId::new(2).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    );
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: child, text: text(value) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") },
        ],
    )
    .expect("update batch")
}

#[test]
fn failed_commit_leaves_the_scene_and_next_frame_identical_to_an_uninterrupted_run() {
    let mut reference = Runtime::new();
    let domain = reference.create_domain().expect("domain");
    let session = reference.create_session(domain).expect("session");
    reference.submit_batch(session, &batch(session.session_id(), 1, "ready")).expect("first");
    let first_len = reference.pending_output(session).expect("output");
    reference.drain_output(session, usize::MAX).expect("drain");
    reference.submit_batch(session, &update(session.session_id(), 2, "updated")).expect("second");
    let expected = reference.drain_output(session, usize::MAX).expect("drain");

    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let options = RuntimeSessionOptions::default().with_maximum_output_bytes(first_len);
    let session = runtime.create_session_with_options(domain, options).expect("session");
    runtime.submit_batch(session, &batch(session.session_id(), 1, "ready")).expect("first");
    let rejected = runtime.submit_batch(session, &update(session.session_id(), 2, "updated"));
    assert!(matches!(rejected, Err(RuntimeError::OutputQueueFull { .. })));
    runtime.drain_output(session, usize::MAX).expect("drain");
    runtime.submit_batch(session, &update(session.session_id(), 3, "updated")).expect("retry");
    assert_eq!(runtime.drain_output(session, usize::MAX).expect("drain"), expected);
}

#[test]
fn submit_and_drain_preserve_one_engine_frame_and_output_order() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    let receipt =
        runtime.submit_batch(session, &batch(session.session_id(), 1, "ready")).expect("batch");

    assert_eq!(receipt.transaction.get(), 1);
    assert!(receipt.woke);
    assert_eq!(runtime.pending_events(session).expect("events"), 1);
    assert!(runtime.pending_output(session).expect("output") > 0);
    let events = runtime.drain_events(session, 1).expect("event drain");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].transaction().get(), 1);
    assert_eq!(events[0].node_count(), 2);
    assert_eq!(events[0].frame().columns(), 80);
    assert_eq!(events[0].frame().rows(), 24);
    assert!(!events[0].frame().is_noop());
    let output = runtime.drain_output(session, usize::MAX).expect("output drain");
    assert!(!output.is_empty());
}

#[test]
fn close_rejects_stale_domain_and_session_handles() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    runtime.close_session(session).expect("session close");
    assert_eq!(
        runtime.pending_events(session).expect_err("stale session"),
        RuntimeError::InvalidSession(session)
    );
    runtime.close_domain(domain).expect("domain close");
    assert_eq!(
        runtime.create_session(domain).expect_err("stale domain"),
        RuntimeError::InvalidDomain(domain)
    );
}

#[test]
fn foreign_protocol_handles_are_rejected_before_engine_mutation() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    let foreign = SessionId::new(session.session_id().get() + 1).expect("foreign session");
    let error =
        runtime.submit_batch(session, &batch(foreign, 1, "foreign")).expect_err("foreign batch");
    assert_eq!(error.kind(), RuntimeErrorKind::InvalidHandle);
    assert_eq!(runtime.pending_events(session).expect("events"), 0);
    assert!(runtime.engine(session).expect("engine").is_empty());
}

#[test]
fn output_provenance_supports_bounded_partial_drains() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    runtime.submit_batch(session, &batch(session.session_id(), 1, "ready")).expect("batch");
    let first = runtime
        .drain_output_with_provenance(session, 1)
        .expect("first output")
        .expect("output record");
    assert_eq!(first.transaction().get(), 1);
    assert_eq!(first.offset(), 0);
    assert_eq!(first.total(), runtime.pending_output(session).expect("remaining") + 1);
    let remainder = runtime.drain_output(session, usize::MAX).expect("remainder");
    assert_eq!(first.bytes().len() + remainder.len(), first.total());
}

#[test]
fn semantic_and_external_frames_share_one_transaction_authority() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    let clones_before_mutation = crate::tree::engine_state_clone_count_for_test();
    runtime
        .submit_batch(session, &batch(session.session_id(), 1, "semantic"))
        .expect("semantic transaction");
    assert_eq!(crate::tree::engine_state_clone_count_for_test(), clones_before_mutation + 2);
    runtime
        .submit_cell_frame(
            session,
            TransactionId::new(2).expect("frame transaction"),
            9,
            2,
            1,
            &[0x01, 0x02],
        )
        .expect("external transaction");

    assert_eq!(
        runtime.submit_batch(session, &commit_only(2)).expect_err("semantic duplicate"),
        RuntimeError::InvalidInput("commit transaction must increase")
    );
    assert_eq!(
        runtime
            .submit_cell_frame(
                session,
                TransactionId::new(1).expect("old frame transaction"),
                9,
                2,
                1,
                &[0x03, 0x04],
            )
            .expect_err("external regression"),
        RuntimeError::InvalidInput("commit transaction must increase")
    );
    let output_bytes_before_noop = runtime.pending_output(session).expect("pending output");
    let clones_before_noop = crate::tree::engine_state_clone_count_for_test();
    let receipt = runtime
        .submit_batch(session, &commit_only(3))
        .expect("semantic transaction after external frame");
    assert_eq!(crate::tree::engine_state_clone_count_for_test(), clones_before_noop);
    assert_eq!(receipt.transaction, TransactionId::new(3).expect("transaction"));
    assert_eq!(receipt.queued, 3);
    assert!(!receipt.woke);
    assert_eq!(runtime.pending_output(session).expect("pending output"), output_bytes_before_noop);
    assert_eq!(
        runtime.engine(session).expect("engine").last_transaction(),
        Some(TransactionId::new(3).expect("transaction"))
    );
    runtime
        .submit_cell_frame(
            session,
            TransactionId::new(4).expect("frame transaction"),
            9,
            2,
            1,
            &[0x05, 0x06],
        )
        .expect("second external transaction");
    assert_eq!(
        runtime.last_transaction(session).expect("last transaction").map(TransactionId::get),
        Some(4)
    );

    let events = runtime.drain_events(session, 4).expect("event drain");
    assert_eq!(
        events.iter().map(|event| event.transaction().get()).collect::<Vec<_>>(),
        [1, 2, 3, 4]
    );
    assert_eq!(events[2].node_count(), events[0].node_count());
    assert_eq!(events[2].frame().revision(), events[0].frame().revision());
    assert_eq!(events[2].frame().columns(), events[0].frame().columns());
    assert_eq!(events[2].frame().rows(), events[0].frame().rows());
    assert_eq!(events[2].frame().output_bytes(), 0);
    assert!(events[2].frame().is_noop());
    let first_frame =
        runtime.drain_cell_frame(session).expect("first frame").expect("first frame record");
    assert_eq!(first_frame.transaction().get(), 2);
    let second_frame =
        runtime.drain_cell_frame(session).expect("second frame").expect("second frame record");
    assert_eq!(second_frame.transaction().get(), 4);
}

#[test]
fn external_cell_frame_commit_owns_and_drains_exact_bytes() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    let mut bytes = b"SYTC\0frame".to_vec();
    let expected = bytes.clone();

    runtime
        .submit_cell_frame(session, TransactionId::new(1).expect("transaction"), 3, 1, 1, &bytes)
        .expect("external frame");
    bytes.fill(0xff);

    let frame = runtime.drain_cell_frame(session).expect("frame drain").expect("queued frame");
    assert_eq!(frame.bytes(), expected);
    assert_eq!(frame.total(), expected.len());
}
