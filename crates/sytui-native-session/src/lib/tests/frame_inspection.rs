use super::{prelude::*, support::*};
use crate::{NativeFrameInspectionQuery, NativeFrameInspectionRead};

fn wire(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("wire")
}

fn commit(session: &NativeSession, transaction: u64, operations: Vec<Mutation>) {
    session.commit_handle(&wire(transaction, operations)).assert_value("commit");
    drain_ready_events(session, 1);
}

fn session() -> NativeSession {
    let session = NativeSession::with_event_limit(8);
    commit(
        &session,
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::Append { parent: handle(1), child: handle(2) },
        ],
    );
    session
}

fn background(color: &str) -> Vec<Mutation> {
    vec![Mutation::SetStyle {
        handle: handle(2),
        name: BoundedText::try_from_str("background", MAX_TEXT_BYTES).assert_value("name"),
        value: PropertyValue::Text(
            BoundedText::try_from_str(color, MAX_TEXT_BYTES).assert_value("color"),
        ),
    }]
}

fn query(session: &NativeSession) -> NativeFrameInspectionQuery {
    let applied = session
        .last_applied_commit_handle()
        .assert_value("applied")
        .assert_value("current applied commit");
    NativeFrameInspectionQuery {
        transaction: applied.transaction,
        session_generation: applied.session_generation,
        scene_revision: applied.scene_revision,
        root_epoch: applied.root_epoch,
    }
}

fn read(session: &NativeSession) -> NativeFrameInspectionRead {
    session.read_frame_inspection_handle(&query(session)).assert_value("read")
}

fn refusal(read: &NativeFrameInspectionRead) -> &str {
    assert_eq!(read.status, "refused");
    assert!(read.frame.is_none() && read.witness.is_none());
    read.refusal.as_deref().assert_value("refusal code")
}

#[test]
fn frame_inspection_is_opt_in_and_not_retroactive() {
    let session = session();
    assert_eq!(refusal(&read(&session)), "disabled");

    session.enable_frame_inspection_handle(true).assert_value("enable");
    assert_eq!(refusal(&read(&session)), "unpublished", "arming never observes the past");

    let mut operations = vec![
        Mutation::CreateText {
            handle: handle(3),
            parent: handle(2),
            text: BoundedText::try_from_str("ready", MAX_TEXT_BYTES).assert_value("text"),
        },
        Mutation::Append { parent: handle(2), child: handle(3) },
    ];
    operations.extend(background("blue"));
    commit(&session, 2, operations);
    let published = read(&session);
    assert_eq!(published.status, "available");
    assert_eq!(published.witness.as_ref().assert_value("witness").transaction, "2");
    let frame = published.frame.as_ref().assert_value("frame");
    assert!(frame.columns > 0 && frame.rows > 0);
    assert_eq!(
        u64::from(frame.compact.cells),
        u64::from(frame.columns) * u64::from(frame.rows),
        "the compact census covers the whole composed screen"
    );
    assert!(frame.compact.compact_background_cells > 0, "the blue view paints a background");
    assert!(frame.encoder.ansi_bytes > 0 && !frame.encoder.noop);
    assert!(frame.layout.placements > 0);
}

#[test]
fn a_new_publication_makes_the_old_witness_stale() {
    let session = session();
    session.enable_frame_inspection_handle(true).assert_value("enable");
    commit(&session, 2, background("blue"));
    let first = query(&session);

    commit(&session, 3, background("red"));
    let stale = session.read_frame_inspection_handle(&first).assert_value("stale read");
    assert_eq!(refusal(&stale), "stale-witness");
    assert_eq!(read(&session).witness.as_ref().assert_value("witness").transaction, "3");
}

#[test]
fn disabling_discards_the_record_and_disposal_closes_reads() {
    let session = session();
    session.enable_frame_inspection_handle(true).assert_value("enable");
    commit(&session, 2, background("blue"));
    assert_eq!(read(&session).status, "available");

    session.enable_frame_inspection_handle(false).assert_value("disable");
    assert_eq!(refusal(&read(&session)), "disabled");

    session.enable_frame_inspection_handle(true).assert_value("re-enable");
    commit(&session, 3, background("red"));
    let live = query(&session);
    assert_eq!(read(&session).status, "available");
    session.dispose_handle().assert_value("dispose");
    assert_eq!(
        refusal(&session.read_frame_inspection_handle(&live).assert_value("closed read")),
        "closed"
    );
    session.enable_frame_inspection_handle(true).assert_error("arming after disposal");
}

#[test]
fn malformed_identifiers_are_errors_not_refusals() {
    let session = session();
    let mut malformed = query(&session);
    malformed.transaction = String::from("01");
    session.read_frame_inspection_handle(&malformed).assert_error("non-canonical transaction");
}

#[test]
fn mandatory_publication_evicts_the_optional_record_and_reports_it() {
    let session = session();
    session.enable_frame_inspection_handle(true).assert_value("enable");
    commit(&session, 2, background("blue"));
    assert_eq!(read(&session).status, "available");

    {
        let mut state = session.state.lock().assert_value("state");
        let headroom = state.maximum_completed_event_bytes - state.completed_event_bytes;
        // Exactly fills the limit: mandatory bytes fit, optional bytes cannot.
        state.reserve_completed_event(headroom).assert_value("mandatory event fits");
        state.release_completed_event(headroom).assert_value("release");
    };
    assert_eq!(refusal(&read(&session)), "evicted");

    commit(&session, 3, background("red"));
    assert_eq!(read(&session).status, "available", "the next publication re-installs the record");
}

#[test]
fn receipts_carry_all_eight_phases_and_total_their_sum() {
    let session = session();
    session.enable_completion_receipts_handle().assert_value("arm receipts");
    session.enable_frame_inspection_handle(true).assert_value("arm frame inspection");
    session.commit_handle(&wire(2, background("blue"))).assert_value("commit");
    session.wait_for_commit_handle("2").assert_value("settled");
    let receipt = session
        .completion_receipt_handle("2")
        .assert_value("lookup")
        .assert_value("armed commit has a receipt");
    let phases = [
        receipt.apply_micros,
        receipt.style_micros,
        receipt.layout_micros,
        receipt.composition_micros,
        receipt.damage_micros,
        receipt.output_micros,
        receipt.receipt_micros,
        receipt.scheduling_micros,
    ];
    assert_eq!(receipt.total_micros(), phases.iter().sum::<u64>());
    assert!(receipt.total_micros() > 0, "a cold commit takes measurable time: {phases:?}");
}

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "The phase trace reads the real diagnostic clock, so only a real wait separates the phases."
)]
fn the_wait_for_a_presentation_decision_is_charged_to_scheduling() {
    const HELD: std::time::Duration = std::time::Duration::from_millis(80);
    let session = NativeSession::with_event_limit(8);
    session.enable_completion_receipts_handle().assert_value("arm receipts");
    session.defer_presentation_handle().assert_value("defer");
    let root = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    session.commit_handle(&wire(2, root)).assert_value("commit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    // The host takes its time deciding; the worker only waits. Kept as a sleep: the phase trace
    // measures this wait on the real diagnostic clock, which no injected clock reaches.
    std::thread::sleep(HELD);
    session
        .present_commit_handle("2", false)
        .assert_value("decide")
        .wait_handle()
        .assert_value("decided");
    let receipt = session
        .completion_receipt_handle("2")
        .assert_value("lookup")
        .assert_value("armed commit has a receipt");
    let held = u64::try_from(HELD.as_micros()).assert_value("held micros");
    assert!(
        receipt.scheduling_micros >= held,
        "the wait is scheduling time: {} < {held}",
        receipt.scheduling_micros
    );
    assert!(
        receipt.receipt_micros < held,
        "the receipt phase holds no wait: {} >= {held}",
        receipt.receipt_micros
    );
    session.dispose_handle().assert_value("dispose");
}
