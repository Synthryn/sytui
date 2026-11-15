use super::*;

#[test]
pub(super) fn applied_commit_epoch_and_transaction_follow_the_witness_without_reads_advancing_them()
{
    let session = NativeSession::with_event_limit(2);
    let before = session.last_applied_commit_epoch_handle().expect("initial epoch");
    assert_eq!(session.last_applied_commit_transaction_handle().expect("initial tx"), None);

    session.commit_handle(&root_batch(1)).expect("commit accepted");
    drain_ready_events(&session, 1);
    let after = session.last_applied_commit_epoch_handle().expect("epoch after commit");

    assert_ne!(before, after, "a new witness must advance the epoch");
    assert_eq!(
        session.last_applied_commit_transaction_handle().expect("tx after commit"),
        Some(String::from("1")),
    );
    session.last_applied_commit_handle().expect("witness read");
    assert_eq!(session.last_applied_commit_epoch_handle().expect("epoch after read"), after);
}

pub(super) fn last_applied_geometry(
    session: &NativeSession,
) -> std::sync::Arc<crate::NativeInteractionGeometry> {
    let state = session.state.lock().assert_value("state lock");
    std::sync::Arc::clone(
        &state.last_applied_commit.as_ref().assert_value("applied commit").applied.geometry,
    )
}

#[test]
pub(super) fn text_only_commit_that_solves_nothing_shares_the_previous_geometry_and_restamps_the_witness()
 {
    let session = NativeSession::with_event_limit(4);
    let mut events = Vec::new();
    let mut shared = Vec::new();
    for (transaction, bytes) in [
        (1, root_batch(1)),
        (2, child_batch(2)),
        (3, set_child_text_batch(3, "reedy")),
        (4, set_child_text_batch(4, "ready")),
        (5, set_child_text_batch(5, "a much longer line of text")),
    ] {
        session.commit_handle(&bytes).expect("commit accepted");
        let event = drain_ready_events(&session, 1).remove(0);
        assert_eq!(event.transaction, transaction.to_string());
        shared.push(last_applied_geometry(&session));
        events.push(event);
    }
    assert!(
        std::sync::Arc::ptr_eq(&shared[1], &shared[2])
            && std::sync::Arc::ptr_eq(&shared[2], &shared[3]),
        "an unchanged-size text rewrite reuses the geometry",
    );
    assert!(!std::sync::Arc::ptr_eq(&shared[3], &shared[4]), "a resized text rebuilds it");
    // The reused snapshot equals the one a full assembly produced, under this commit's witness.
    let full = &events[1].applied.as_ref().expect("full applied").geometry;
    for (index, transaction) in [(2, "3"), (3, "4")] {
        let reused = &events[index].applied.as_ref().expect("reused applied").geometry;
        assert_eq!(reused.witness.transaction, transaction);
        assert_eq!(reused.geometry_hash, full.geometry_hash);
        assert_eq!(reused.placements, full.placements);
        assert_eq!(reused.hit_regions, full.hit_regions);
        assert_eq!(reused.active_conditions, full.active_conditions);
        assert!(reused.packed.is_none());
    }
}

#[test]
pub(super) fn delta_drain_of_a_shared_geometry_is_empty_and_carries_the_new_witness() {
    let session = NativeSession::with_event_limit(4);
    let mut deltas = Vec::new();
    for bytes in [
        root_batch(1),
        child_batch(2),
        set_child_text_batch(3, "reedy"),
        set_child_text_batch(4, "a much longer line of text"),
    ] {
        session.commit_handle(&bytes).expect("commit accepted");
        wait_for_ready_events(&session);
        deltas.push(session.drain_events_delta_handle(1).expect("delta drain").remove(0));
    }
    let packed = |index: usize| {
        deltas[index]
            .applied
            .as_ref()
            .and_then(|applied| applied.geometry.packed.as_ref())
            .assert_value("packed geometry")
    };
    let geometry = |index: usize| &deltas[index].applied.as_ref().expect("applied").geometry;
    assert!(!packed(0).delta, "the first snapshot is full");
    assert!(!packed(0).placements.is_empty(), "a full snapshot packs every placement");
    assert_eq!(
        packed(2),
        &crate::NativeGeometryPacked { delta: true, ..Default::default() },
        "the shared snapshot differs from the baseline in nothing",
    );
    assert!(
        (0..4)
            .all(|index| geometry(index).placements.is_empty()
                && geometry(index).hit_regions.is_empty()),
        "the drain sends entries as packed records only",
    );
    assert_eq!(geometry(2).witness.transaction, "3");
    assert_ne!(geometry(3).geometry_hash, geometry(2).geometry_hash);
}

#[test]
pub(super) fn delta_drain_delivers_the_frame_header_and_the_tables_on_demand() {
    let session = NativeSession::with_event_limit(4);
    session.commit_handle(&root_batch(1)).expect("commit accepted");
    session.commit_handle(&child_batch(2)).expect("commit accepted");
    wait_for_ready_events_count(&session, 2);
    let full = session.preview_events_handle(2).expect("preview");
    let events = session.drain_events_delta_handle(2).expect("delta drain");
    for (event, full) in events.iter().zip(&full) {
        let header = &event.applied.as_ref().assert_value("applied").native_frame;
        let expected = &full.applied.as_ref().assert_value("applied").native_frame;
        assert!(header.spans.is_empty() && header.cells.is_empty(), "the drain sends no tables");
        assert_eq!(header.frame_hash, expected.frame_hash);
        assert_eq!(header.columns, expected.columns);
        assert_eq!(format!("{:?}", header.cursor), format!("{:?}", expected.cursor));
        let fetched =
            session.frame_snapshot_handle(&header.frame_hash).expect("fetch").assert_value("frame");
        assert_eq!(format!("{:?}", fetched.spans), format!("{:?}", expected.spans));
        assert_eq!(format!("{:?}", fetched.cells), format!("{:?}", expected.cells));
    }
    assert!(session.frame_snapshot_handle("absent").expect("fetch").is_none());
}

#[test]
pub(super) fn delta_drain_sends_a_full_snapshot_when_a_repeated_key_leaves_the_host_without_a_baseline()
 {
    use crate::session::CompletedCommit;

    let session = NativeSession::with_event_limit(4);
    for bytes in [root_batch(1), child_batch(2), set_child_text_batch(3, "reedy")] {
        session.commit_handle(&bytes).expect("commit accepted");
    }
    wait_for_ready_events_count(&session, 3);
    {
        // A repeated key cannot be addressed by a host delta, so the host holds no baseline for it.
        let mut state = session.state.lock().assert_value("state lock");
        let mut repeated = None;
        for completed in &mut state.completed {
            let CompletedCommit::Event { event, .. } = completed else { continue };
            let shared = repeated.get_or_insert_with(|| {
                let mut geometry =
                    event.applied.as_ref().assert_value("applied").geometry.as_ref().clone();
                let placement = geometry.placements.first().assert_value("placement").clone();
                geometry.placements.push(placement);
                std::sync::Arc::new(geometry)
            });
            event.share_geometry(std::sync::Arc::clone(shared));
        }
    }
    for event in session.drain_events_delta_handle(3).expect("delta drain") {
        let packed = event.applied.as_ref().and_then(|applied| applied.geometry.packed.as_ref());
        assert!(
            !packed.assert_value("packed geometry").delta,
            "transaction {} must be a full snapshot",
            event.transaction,
        );
    }
}
