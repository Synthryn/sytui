use super::*;

#[test]
fn multi_batch_commit_publishes_only_the_complete_frame() {
    let session = NativeSession::new_headless_handle();
    let transaction = TransactionId::new(1).expect("transaction");
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    for node in 2..=5_001 {
        operations.push(Mutation::CreateView { handle: handle(node), parent: handle(1) });
        operations.push(Mutation::Append { parent: handle(1), child: handle(node) });
    }
    let mut bytes = b"SYC1".to_vec();
    for chunk in operations.chunks(sytui_protocol::MAX_RECORDS as usize - 1) {
        let mut records = chunk.to_vec();
        records.push(Mutation::Commit { transaction });
        let encoded = MutationBatch::new(CURRENT_PROTOCOL_REVISION, records)
            .expect("batch")
            .encode()
            .expect("bounded batch");
        bytes.extend_from_slice(&u32::try_from(encoded.len()).expect("length").to_le_bytes());
        bytes.extend_from_slice(&encoded);
    }
    session.commit_handle(&bytes).expect("logical commit accepted");
    assert!(session.wait_for_commit_handle("1").expect("settled"));
    let events = session.drain_events_handle(10).expect("complete frame");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].node_count, 5_001);
    let applied = events[0].applied.as_ref().expect("frame witness");
    assert_eq!(applied.geometry.placements.len(), 5_002);
    assert_eq!(session.pending_events_handle().expect("empty"), 0);
    session.dispose_handle().expect("dispose");
}

#[test]
fn invalid_late_batch_cannot_publish_a_partial_frame() {
    let session = NativeSession::new_headless_handle();
    let mut bytes = b"SYC1".to_vec();
    for encoded in [root_batch(1), invalid_after_root_batch(1)] {
        bytes.extend_from_slice(&u32::try_from(encoded.len()).expect("length").to_le_bytes());
        bytes.extend_from_slice(&encoded);
    }
    session.commit_handle(&bytes).expect("admitted");
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the outcome is asserted separately; this only drains pending state"
    )]
    let _ = session.wait_for_commit_handle("1");
    let error = session.drain_events_handle(1).expect_err("candidate rejected");
    assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
    assert_eq!(session.pending_output_handle().expect("no output"), 0);
    session.commit_handle(&root_batch(2)).expect("fresh root still valid");
    assert_eq!(drain_ready_events(&session, 1)[0].node_count, 1);
    session.dispose_handle().expect("dispose");
}

#[test]
fn native_node_capacity_failure_preserves_typed_limit_and_count() {
    let session = NativeSession::new_headless_handle();
    // Isolate retained-node admission from the independent resident-byte ceiling.
    session.state.lock().expect("state").maximum_resident_work_bytes *= 2;
    let limit = sytui_engine::MAX_LAYOUT_NODES;
    let operations: Vec<_> = (1..=limit + 1)
        .map(|node| Mutation::CreateRoot { handle: handle(u64::try_from(node).expect("node")) })
        .collect();
    let mut bytes = b"SYC1".to_vec();
    for chunk in operations.chunks(sytui_protocol::MAX_RECORDS as usize - 1) {
        let mut records = chunk.to_vec();
        records.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        let encoded = MutationBatch::new(CURRENT_PROTOCOL_REVISION, records)
            .expect("batch")
            .encode()
            .expect("bounded batch");
        bytes.extend_from_slice(&u32::try_from(encoded.len()).expect("length").to_le_bytes());
        bytes.extend_from_slice(&encoded);
    }
    session.commit_handle(&bytes).expect("admitted");
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the outcome is asserted separately; this only drains pending state"
    )]
    let _ = session.wait_for_commit_handle("1");
    let error = session.drain_events_handle(1).expect_err("retained node cap");
    assert_eq!(error.kind(), BindingErrorKind::NodeLimitExceeded { limit, count: limit + 1 });
    assert_eq!(error.code(), "SYTUI_NAPI_NODE_LIMIT_EXCEEDED");
    assert!(error.message().contains("node limit 65536 exceeded: count 65537"));
    assert_eq!(session.pending_output_handle().expect("no partial output"), 0);
    // Releasing 65,537 retained nodes can outlast the 100 ms production shutdown
    // bound in unoptimized sanitizer builds; this test covers admission, not teardown.
    crate::session::with_test_shutdown_timeout(crate::test_wait::WORKER_WAIT, || {
        session.dispose_handle().expect("dispose");
    });
}

#[test]
fn admission_ack_does_not_execute_engine_before_drain() {
    let session = NativeSession::with_event_limit(2);

    let acknowledgement = session.commit_handle(&root_batch(1)).expect("commit accepted");
    assert!(acknowledgement.accepted);
    assert_eq!(session.pending_events_handle().expect("pending"), 1);
    let events = drain_ready_events(&session, 1);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].transaction, "1");
    assert_eq!(events[0].node_count, 1);
    let applied = events[0].applied.as_ref().expect("applied frame witness");
    assert_eq!(applied.transaction, "1");
    assert_eq!(applied.session_generation, "1");
    assert_eq!(applied.scene_revision, "0");
    assert_eq!(applied.root_epoch, "0");
    assert_eq!(applied.columns, 80);
    assert_eq!(applied.rows, 24);
    assert_ne!(applied.geometry.geometry_hash, "");
    assert_eq!(applied.geometry.placements.len(), 2);
    let root = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "1")
        .expect("native root geometry");
    assert_eq!(root.generation, "1");
    assert_eq!(root.owner, Some(crate::NativeId(18446744073709551615)));
    assert_eq!(root.rect.column, 0);
    assert_eq!(root.rect.row, 0);
    assert_eq!(root.rect.width, 0);
    assert_eq!(root.rect.height, 24);
    assert!(!root.visible);
    assert_eq!(root.source_order, 1);
    assert_eq!(applied.geometry.witness.transaction, "1");
    assert_eq!(applied.geometry.witness.scene_revision, "0");
    assert_eq!(applied.geometry.witness.root_epoch, "0");
    assert_eq!(applied.geometry.witness.columns, 80);
    assert_eq!(applied.geometry.witness.rows, 24);
    assert!(applied.geometry.hit_regions.is_empty(), "a bare viewport has no hit regions");
    let viewport = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "18446744073709551615")
        .expect("synthetic native viewport geometry");
    assert_eq!(viewport.rect.width, 80);
    assert_eq!(viewport.rect.height, 24);
    assert!(viewport.visible);
}

#[test]
fn event_preview_is_non_destructive_and_matches_the_next_drain() {
    let session = NativeSession::with_event_limit(2);
    session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
    wait_for_ready_events(&session);

    let preview = session.preview_events_handle(1).expect("event preview");
    assert_eq!(preview.len(), 1);
    assert_eq!(session.pending_ready_events_handle().expect("still pending"), 1);
    let drained = session.drain_events_handle(1).expect("event drain");
    assert_eq!(preview[0].transaction, drained[0].transaction);
    assert_eq!(preview[0].node_count, drained[0].node_count);
}

#[test]
fn input_preview_is_non_destructive_and_matches_the_next_drain() {
    let session = NativeSession::with_event_limit(2);
    session.commit_handle(&root_batch(1)).expect("commit accepted");
    drain_ready_events(&session, 1);
    session.feed_input_handle(b"a").expect("input accepted");
    wait_for_ready_input_count(&session, 1);

    let preview = session.preview_input_events_with_provenance_handle(1).expect("input preview");
    assert_eq!(preview.events.len(), 1);
    assert_eq!(session.pending_ready_input_events_handle().expect("still pending"), 1);
    let drained = session.drain_input_events_with_provenance_handle(1).expect("input drain");
    assert_eq!(preview.bytes, drained.bytes);
    assert_eq!(preview.events[0].sequence, drained.events[0].sequence);
    assert_eq!(preview.admissions[0].sequence, drained.admissions[0].sequence);
}

#[test]
fn output_preview_is_non_destructive_and_matches_the_next_drain() {
    let session = NativeSession::with_event_limit(2);
    session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
    wait_for_ready_events(&session);
    let pending = session.pending_output_handle().expect("pending output");
    assert!(pending > 0);

    let preview = session.preview_output_handle(u32::MAX).expect("output preview");
    assert_eq!(preview.len(), pending);
    assert_eq!(session.pending_output_handle().expect("still pending"), pending);
    let drained = session.drain_output_handle(u32::MAX).expect("output drain");
    assert_eq!(preview, drained);
}

#[test]
fn draining_a_commit_assembles_one_bounded_frame_for_the_terminal_writer() {
    let session = NativeSession::with_event_limit(2);

    session.commit_handle(&root_batch(1)).expect("root commit accepted");
    session.commit_handle(&child_batch(2)).expect("text commit accepted");
    assert_eq!(session.pending_output_handle().expect("output query"), 0);

    wait_for_ready_events_count(&session, 2);
    let events = session.drain_events_handle(2).expect("frame drains");
    assert_eq!(events.len(), 2);
    let child_applied = events[1].applied.as_ref().expect("child applied frame witness");
    let child = child_applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "2")
        .expect("native child geometry");
    assert_eq!(child.generation, "1");
    assert_eq!(child.owner, Some(crate::NativeId(1)));
    assert!(child.visible);
    assert_eq!(child.source_order, 2);
    assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(2));
    assert!(session.pending_output_handle().expect("output query") > 0);
    assert_ne!(session.drain_output_handle(u32::MAX).expect("output drains"), [] as [u8; 0]);
}

#[test]
fn public_context_cannot_enable_untrusted_terminal_graphics_output() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("7"),
                scene_revision: String::from("1"),
                root_epoch: String::from("1"),
                columns: 10,
                rows: 5,
                frame: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                unicode_profile: None,
                capability_snapshot: None,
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
            },
        )
        .expect("graphics commit accepted");
    let events = drain_ready_events(&session, 1);
    assert_eq!(events.len(), 1);
    let output = session.drain_output_handle(u32::MAX).expect("cell output");
    assert!(!output.windows(4).any(|window| window == b"a=t,"));
    assert!(!output.windows(4).any(|window| window == b"a=p,"));
}
