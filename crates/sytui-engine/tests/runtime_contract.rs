#![expect(
    clippy::expect_used,
    reason = "The conformance fixture uses immediate-failure setup assertions."
)]

use sytui_engine::{
    Engine, LayoutViewport, MAX_RUNTIME_EVENT_MEMORY_BYTES, Runtime, RuntimeErrorKind,
    RuntimeSessionOptions,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, MAX_PENDING_COMMITS, Mutation, MutationBatch, SessionId,
    TransactionId,
};

// This is the same complete scene batch emitted by the Node host retained-tree
// fixture.  Keeping the bytes here proves the direct Rust API consumes the
// existing semantic boundary rather than a frontend-only representation.
const NODE_INITIAL_FRAME: &str = "5359544d000001000400010100000000000000010000000000000001000000000000000301000000000000000200000000000000020000000000000001000000000000000100000000000000010000000000000005000000726561647905010000000000000001000000000000000100000000000000010000000000000002000000000000000200000000000000070100000000000000";

fn decode_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            u8::from_str_radix(std::str::from_utf8(pair).expect("fixture is UTF-8"), 16)
                .expect("fixture is hexadecimal")
        })
        .collect()
}

fn remap_session(batch: &MutationBatch, session: SessionId) -> MutationBatch {
    let handle = |value: HostHandle| HostHandle::new(session, value.node(), value.generation());
    let operations = batch
        .operations()
        .iter()
        .map(|operation| match operation {
            Mutation::CreateRoot { handle: value } => {
                Mutation::CreateRoot { handle: handle(*value) }
            }
            Mutation::CreateText { handle: value, parent, text } => Mutation::CreateText {
                handle: handle(*value),
                parent: handle(*parent),
                text: text.clone(),
            },
            Mutation::Append { parent, child } => {
                Mutation::Append { parent: handle(*parent), child: handle(*child) }
            }
            Mutation::Commit { transaction } => Mutation::Commit { transaction: *transaction },
            other => other.clone(),
        })
        .collect();
    MutationBatch::new(batch.revision(), operations).expect("remapped fixture remains valid")
}

fn commit_only(transaction: u64) -> MutationBatch {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        }],
    )
    .expect("commit-only batch remains valid")
}

#[test]
fn direct_runtime_matches_headless_node_batch_and_frame() {
    let bytes = decode_hex(NODE_INITIAL_FRAME);
    let batch = MutationBatch::decode(&bytes).expect("Node fixture is valid");
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    let batch = remap_session(&batch, session.session_id());
    let bytes = batch.encode().expect("remapped fixture encodes");

    runtime.submit_bytes(session, &bytes).expect("direct Rust submission");
    let event = runtime
        .drain_events(session, 1)
        .expect("direct event drain")
        .pop()
        .expect("one completion event");

    let mut expected_engine = Engine::new();
    expected_engine.apply_batch(&batch).expect("headless submission");
    expected_engine.layout(LayoutViewport { columns: 80, rows: 24 }).expect("headless layout");
    let expected = expected_engine.commit_frame(80).expect("headless frame");
    assert_eq!(event.frame().revision(), expected.revision());
    assert_eq!(event.frame().columns(), expected.ansi().columns());
    assert_eq!(event.frame().rows(), expected.ansi().rows());
    assert_eq!(event.frame().output_bytes(), expected.ansi().bytes().len());
    assert!(!event.frame().is_noop());
    assert_eq!(
        runtime.drain_output(session, usize::MAX).expect("output drain"),
        expected.ansi().bytes()
    );
}

#[test]
fn stale_handles_are_rejected_without_exposing_scene_mutation() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    assert!(runtime.session_id(session).expect("session identity").get() > 0);

    runtime.close_domain(domain).expect("close domain");
    let error = runtime
        .submit_bytes(session, &decode_hex(NODE_INITIAL_FRAME))
        .expect_err("closed session must reject stale handle");
    assert_eq!(error.kind(), RuntimeErrorKind::InvalidHandle);
}

#[test]
fn runtime_and_protocol_identities_are_global_and_foreign_access_is_read_only() {
    let mut first = Runtime::new();
    let mut second = Runtime::new();
    assert_ne!(first.identity(), second.identity());
    let first_domain = first.create_domain().expect("first domain");
    let second_domain = second.create_domain().expect("second domain");
    let first_session = first.create_session(first_domain).expect("first session");
    let second_session = second.create_session(second_domain).expect("second session");
    assert_ne!(first_session.session_id(), second_session.session_id());

    let first_batch = remap_session(
        &MutationBatch::decode(&decode_hex(NODE_INITIAL_FRAME)).expect("fixture"),
        first_session.session_id(),
    );
    let second_batch = remap_session(&first_batch, second_session.session_id());
    second.submit_batch(second_session, &second_batch).expect("second own batch");
    let events_before = second.pending_events(second_session).expect("event count");
    let output_before = second.pending_output(second_session).expect("output count");
    let nodes_before = second.engine(second_session).expect("engine").node_count();
    let transaction_before = second.last_transaction(second_session).expect("transaction");

    assert!(second.session_id(first_session).is_err());
    assert!(second.pending_events(first_session).is_err());
    assert!(second.pending_output(first_session).is_err());
    assert!(second.last_transaction(first_session).is_err());
    assert!(second.engine(first_session).is_err());
    assert!(second.drain_events(first_session, 1).is_err());
    assert!(second.drain_output(first_session, 1).is_err());
    assert!(second.drain_output_with_provenance(first_session, 1).is_err());
    assert!(second.submit_batch(second_session, &first_batch).is_err());
    assert!(second.close_session(first_session).is_err());
    assert!(second.close_domain(first_domain).is_err());

    assert!(second.is_session_open(second_session));
    assert_eq!(second.pending_events(second_session).expect("event count"), events_before);
    assert_eq!(second.pending_output(second_session).expect("output count"), output_before);
    assert_eq!(second.engine(second_session).expect("engine").node_count(), nodes_before);
    assert_eq!(second.last_transaction(second_session).expect("transaction"), transaction_before);
    assert!(first.is_session_open(first_session));
}

#[test]
fn max_viewport_noop_commits_retain_only_bounded_completion_metadata() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime
        .create_session_with_options(
            domain,
            RuntimeSessionOptions::new(u16::MAX).with_rows(u16::MAX),
        )
        .expect("session");

    assert!(
        std::mem::size_of::<sytui_engine::RuntimeEvent>() * usize::from(MAX_PENDING_COMMITS)
            <= MAX_RUNTIME_EVENT_MEMORY_BYTES
    );
    for transaction in 1..=u64::from(MAX_PENDING_COMMITS) {
        runtime
            .submit_batch(session, &commit_only(transaction))
            .expect("no-op commit remains bounded");
    }
    assert_eq!(runtime.pending_events(session).expect("events"), usize::from(MAX_PENDING_COMMITS));
    assert_eq!(runtime.pending_output(session).expect("output"), 0);
    let error = runtime.submit_batch(session, &commit_only(257)).expect_err("event queue bound");
    assert_eq!(error.kind(), RuntimeErrorKind::QueueFull);
    assert_eq!(runtime.pending_events(session).expect("events"), usize::from(MAX_PENDING_COMMITS));
    assert_eq!(
        runtime.last_transaction(session).expect("runtime transaction").map(TransactionId::get),
        Some(u64::from(MAX_PENDING_COMMITS))
    );
    assert_eq!(
        runtime.engine(session).expect("engine").last_transaction().map(TransactionId::get),
        Some(u64::from(MAX_PENDING_COMMITS))
    );
    let first_event = runtime
        .drain_events(session, 1)
        .expect("first event")
        .into_iter()
        .next()
        .expect("first event record");
    assert_eq!(first_event.transaction().get(), 1);
    assert_eq!(first_event.frame().revision(), 0);
    assert_eq!(first_event.frame().columns(), u16::MAX);
    assert_eq!(first_event.frame().rows(), u16::MAX);
    assert_eq!(first_event.frame().output_bytes(), 0);
    assert!(first_event.frame().is_noop());
}
