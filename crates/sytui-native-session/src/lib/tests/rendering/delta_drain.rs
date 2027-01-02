use super::*;

#[test]
fn applied_commit_epoch_and_witness_follow_the_commit_without_reads_advancing_them() {
    let session = NativeSession::with_event_limit(2);
    let before = session.last_applied_commit_epoch_handle().expect("initial epoch");
    assert_eq!(session.last_applied_commit_witness_handle().expect("initial witness"), None);

    session.commit_handle(&root_batch(1)).expect("commit accepted");
    drain_ready_events(&session, 1);
    let after = session.last_applied_commit_epoch_handle().expect("epoch after commit");

    assert_ne!(before, after, "a new witness must advance the epoch");
    let witness = session.last_applied_commit_witness_handle().expect("read").expect("applied");
    let whole = session.last_applied_commit_handle().expect("read").expect("applied");
    assert_eq!(witness.transaction, "1");
    assert_eq!(
        [
            witness.transaction,
            witness.session_generation,
            witness.scene_revision,
            witness.root_epoch
        ],
        [whole.transaction, whole.session_generation, whole.scene_revision, whole.root_epoch],
    );
    assert_eq!(session.last_applied_commit_epoch_handle().expect("epoch after read"), after);
}

fn last_applied_geometry(session: &NativeSession) -> std::sync::Arc<crate::types::KeptGeometry> {
    let state = session.state.lock().assert_value("state lock");
    std::sync::Arc::clone(
        &state.last_applied_commit.as_ref().assert_value("applied commit").applied.geometry,
    )
}

#[test]
fn text_only_commit_that_solves_nothing_shares_the_previous_geometry_and_restamps_the_witness() {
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
fn delta_drain_of_a_shared_geometry_is_empty_and_carries_the_new_witness() {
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
    assert_eq!(packed(0).header[1], 0, "the first snapshot is full");
    assert!(!packed(0).placements.is_empty(), "a full snapshot packs every placement");
    let crate::NativeGeometryPacked { header, in_view, .. } = packed(1).clone();
    let header = [&header[..1], &[1], &header[2..]].concat();
    assert_eq!(
        packed(2),
        &crate::NativeGeometryPacked { header, in_view, ..Default::default() },
        "the shared snapshot differs from the baseline in nothing but what shows, which is told",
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
fn delta_drain_delivers_the_frame_header_and_the_tables_on_demand() {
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
