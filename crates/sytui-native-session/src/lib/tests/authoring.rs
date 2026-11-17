use super::{prelude::*, rich_residency::settled, support::*};
use sytui_protocol::{Limits, OwnedStyleAuthoring};

fn source(id: &str) -> OwnedStyleAuthoring {
    let hex = include_str!("../../../../sytui-protocol/tests/style_authoring_native_vectors.tsv")
        .lines()
        .find_map(|line| {
            let mut fields = line.split('\t');
            if fields.next()? == id { fields.next() } else { None }
        })
        .assert_value("named original source");
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&hex[index..index + 2], 16).assert_value("hex pair"))
        .collect::<Vec<_>>();
    OwnedStyleAuthoring::try_from_bytes(&bytes).assert_value("source envelope")
}

fn theme(value: Option<&str>) -> Mutation {
    Mutation::SetStyleAuthoringTheme {
        session: SessionId::new(1).assert_value("session"),
        source: value.map(source),
        light: false,
        ascii: false,
    }
}

fn style(value: Option<&str>) -> Mutation {
    Mutation::SetStyleAuthoring { handle: handle(1), source: value.map(source) }
}

fn wire(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("wire")
}

fn initial() -> Vec<u8> {
    wire(
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            theme(Some("red-theme")),
            style(Some("red-layout")),
        ],
    )
}

fn dimensions(session: &NativeSession, transaction: &str) -> (u32, u32) {
    let events = drain_ready_events(session, 1);
    let event = events.first().assert_value("completion");
    assert_eq!(event.transaction, transaction);
    let applied = event.applied.as_ref().assert_value("native applied witness");
    let root = applied
        .geometry
        .placements
        .iter()
        .find(|node| node.node == "1")
        .assert_value("retained root geometry");
    (root.rect.width, root.rect.height)
}

fn assert_retired(session: &NativeSession) {
    let state = session.state.lock().assert_value("state");
    assert_eq!(
        (
            state.rich_presented_bytes,
            state.rich_discarded_bytes,
            state.rich_execution_bytes,
            state.rich_queued_bytes
        ),
        (0, 0, 0, 0)
    );
}

#[test]
fn original_sources_survive_wire_retirement_and_replace_native_geometry() {
    let session = NativeSession::with_event_limit(4);
    let bytes = initial();
    session.commit_handle(&bytes).assert_value("admit original sources");
    drop(bytes);
    assert_eq!(dimensions(&session, "1"), (8, 2));
    settled(&session);
    let backing = source("red-theme").as_bytes().len() + source("red-layout").as_bytes().len();
    assert!(session.state.lock().assert_value("state").rich_presented_bytes >= backing);
    session
        .commit_handle(&wire(2, vec![style(Some("blue-layout"))]))
        .assert_value("replace source");
    assert_eq!(dimensions(&session, "2"), (12, 3));
    settled(&session);
    session.commit_handle(&wire(3, vec![style(None), theme(None)])).assert_value("remove sources");
    assert_eq!(dimensions(&session, "3"), (0, 24));
    settled(&session);
    assert_retired(&session);
    session.dispose_handle().assert_value("dispose");
    assert_retired(&session);
}

#[test]
fn late_source_semantic_refusal_preserves_presented_state_and_ownership() {
    let session = NativeSession::with_event_limit(4);
    session.commit_handle(&initial()).assert_value("initial");
    assert_eq!(dimensions(&session, "1"), (8, 2));
    settled(&session);
    let presented = session.state.lock().assert_value("state").rich_presented_bytes;
    session
        .commit_handle(&wire(2, vec![style(Some("invalid-utility"))]))
        .assert_value("envelope admitted");
    wait_for_ready_events(&session);
    session
        .drain_events_handle(1)
        .assert_error("unsupported source refuses during native admission");
    settled(&session);
    assert_eq!(session.last_frame_revision_handle().assert_value("revision"), Some(1));
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, presented);
    session.dispose_handle().assert_value("dispose failed candidate");
    assert_retired(&session);
}

#[test]
fn source_backing_is_admitted_with_the_queue_before_owned_decode() {
    let session = NativeSession::with_event_limit(4);
    let bytes = initial();
    let scan =
        MutationBatch::scan_with_limits(&bytes, Limits::default()).assert_value("borrowed scan");
    let payload = source("red-theme").as_bytes().len() + source("red-layout").as_bytes().len();
    assert!(
        scan.rich_queue_bytes()
            >= payload + 4 * core::mem::size_of::<core::sync::atomic::AtomicUsize>()
    );
    session.state.lock().assert_value("state").maximum_pending_work_bytes =
        core::mem::size_of::<crate::session::PendingCommit>() + scan.legacy_queue_bytes();
    session.state.lock().assert_value("state").pending_work_bytes = 1;
    session.commit_handle(&bytes).assert_error("wire proxy alone cannot admit source backing");
    session.state.lock().assert_value("state").pending_work_bytes = 0;
    assert_eq!(session.last_frame_revision_handle().assert_value("revision"), None);
    assert_eq!(session.pending_events_handle().assert_value("pending"), 0);
    assert_retired(&session);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn discarded_source_candidates_keep_their_owners_until_successor_presentation() {
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().assert_value("defer");
    session.commit_handle(&initial()).assert_value("initial");
    assert_eq!(dimensions(&session, "1"), (8, 2));
    session
        .present_commit_handle("1", false)
        .assert_value("present")
        .wait_handle()
        .assert_value("presented");
    settled(&session);
    let presented = session.state.lock().assert_value("state").rich_presented_bytes;
    session
        .commit_handle(&wire(2, vec![style(Some("blue-layout"))]))
        .assert_value("prepare source replacement");
    assert_eq!(dimensions(&session, "2"), (12, 3));
    session
        .present_commit_handle("2", true)
        .assert_value("discard")
        .wait_handle()
        .assert_value("discarded");
    settled(&session);
    {
        let state = session.state.lock().assert_value("state");
        assert_eq!(state.rich_presented_bytes, presented);
        assert!(
            state.rich_discarded_bytes
                >= source("blue-layout").as_bytes().len() + source("red-theme").as_bytes().len()
        );
    };
    session
        .commit_handle(&wire(3, vec![style(None), theme(None)]))
        .assert_value("successor source removal");
    assert_eq!(dimensions(&session, "3"), (0, 24));
    session
        .present_commit_handle("3", false)
        .assert_value("present successor")
        .wait_handle()
        .assert_value("presented");
    settled(&session);
    assert_retired(&session);
    session.dispose_handle().assert_value("dispose");
}

fn mouse_evidence(
    state: &str,
    recognition: &str,
    conflict: bool,
) -> crate::NativeCapabilityEvidence {
    crate::NativeCapabilityEvidence {
        feature: String::from("mouse"),
        state: state.to_owned(),
        source: String::from("route-observation"),
        route_generation: String::from("1"),
        recognition: recognition.to_owned(),
        conflict,
    }
}

fn capability_context(
    evidence: Vec<crate::NativeCapabilityEvidence>,
) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 20,
        rows: 6,
        frame: None,
        style_states: None,
        target_bindings: None,
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: Some(crate::NativeCapabilitySnapshot {
            route: Some(String::from("local")),
            route_generation: String::from("1"),
            evidence,
        }),
        reduced_motion: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    }
}

#[test]
fn negative_capability_recipes_require_observed_false_and_withdraw_on_uncertainty() {
    let session = NativeSession::with_event_limit(4);
    session
        .commit_handle(&wire(
            1,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                theme(Some("mouse-theme")),
                style(Some("negative-mouse")),
            ],
        ))
        .assert_value("original capability recipe");
    assert_eq!(dimensions(&session, "1"), (8, 2));
    let cases = [
        ("unsupported", "confirmed", false, 12),
        ("unknown", "unknown", false, 8),
        ("observed", "confirmed", false, 16),
        ("observed", "unknown", false, 8),
        ("observed", "confirmed", true, 8),
        ("disabled", "confirmed", false, 12),
        ("disabled", "confirmed", true, 8),
        ("unsupported", "unknown", false, 8),
    ];
    for (index, (state, recognition, conflict, width)) in cases.into_iter().enumerate() {
        let transaction = u64::try_from(index).assert_value("index") + 2;
        session
            .commit_with_context_handle(
                &wire(transaction, vec![]),
                capability_context(vec![mouse_evidence(state, recognition, conflict)]),
            )
            .assert_value("capability observation");
        assert_eq!(
            dimensions(&session, &transaction.to_string()),
            (width, 2),
            "{state}/{recognition}/conflict={conflict}"
        );
    }
    let mut alternate = mouse_evidence("unsupported", "confirmed", false);
    alternate.feature = String::from("mouse.cell");
    session
        .commit_with_context_handle(
            &wire(10, vec![]),
            capability_context(vec![mouse_evidence("unknown", "unknown", false), alternate]),
        )
        .assert_value("unknown preferred observation");
    assert_eq!(dimensions(&session, "10"), (8, 2));
    session.dispose_handle().assert_value("dispose");
    assert_retired(&session);
}
