use super::{prelude::*, support::*};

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
    let _ = session.wait_for_commit_handle("1");
    let error = session.drain_events_handle(1).expect_err("retained node cap");
    assert_eq!(error.kind(), BindingErrorKind::NodeLimitExceeded { limit, count: limit + 1 });
    assert_eq!(error.code(), "SYTUI_NAPI_NODE_LIMIT_EXCEEDED");
    assert!(error.message().contains("node limit 65536 exceeded: count 65537"));
    assert_eq!(session.pending_output_handle().expect("no partial output"), 0);
    session.dispose_handle().expect("dispose");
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
    assert!(!applied.geometry.geometry_hash.is_empty());
    assert_eq!(applied.geometry.placements.len(), 2);
    let root = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "1")
        .expect("native root geometry");
    assert_eq!(root.generation, "1");
    assert_eq!(root.owner, Some(String::from("18446744073709551615")));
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
    assert!(applied.geometry.hit_regions.is_empty());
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
    assert_eq!(child.owner, Some(String::from("1")));
    assert!(child.visible);
    assert_eq!(child.source_order, 2);
    assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(2));
    assert!(session.pending_output_handle().expect("output query") > 0);
    assert!(!session.drain_output_handle(u32::MAX).expect("output drains").is_empty());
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

#[test]
fn applied_geometry_binds_public_targets_to_native_handles() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: Some(vec![crate::NativeTargetBinding {
                    public_node: String::from("9001"),
                    native_node: String::from("1"),
                    generation: String::from("1"),
                }]),
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: Some(crate::NativeOutputProfile {
                    kind: String::from("ansi"),
                    name: None,
                    color_depth: None,
                    no_color: None,
                    osc8: None,
                }),
                capability_snapshot: None,
                reduced_motion: None,
                modes: Some(crate::NativeTerminalModes {
                    alternate_screen: false,
                    bracketed_paste: false,
                    cursor: true,
                    mouse: false,
                }),
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("contextual root accepted");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().expect("applied frame witness");
    let root = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9001")
        .expect("public root geometry");
    assert_eq!(root.native_node, "1");
    assert_eq!(root.native_owner, Some(String::from("18446744073709551615")));
    assert_eq!(root.generation, "1");
    assert_eq!(root.owner, Some(String::from("18446744073709551615")));
    assert_eq!(applied.geometry.witness.transaction, "1");
    assert_eq!(applied.geometry.witness.session_generation, "9");
    assert_eq!(applied.geometry.witness.scene_revision, "4");
    assert_eq!(applied.geometry.witness.root_epoch, "2");
    assert_eq!(applied.geometry.witness.columns, 80);
    assert_eq!(applied.geometry.witness.rows, 24);
    let hit = applied.geometry.hit_regions.first().expect("bound native hit geometry");
    assert_eq!(hit.target.node, "9001");
    assert_eq!(hit.target.native_node, "1");
    assert_eq!(hit.target.generation, "1");
    assert_eq!(hit.owner.node, "9001");
    assert_eq!(hit.rect.column, 0);
    assert_eq!(hit.rect.height, 24);
    assert!(!hit.visible);
}

#[test]
fn committed_scroll_area_emits_generation_bound_anchor_with_applied_witness() {
    let root = handle(1);
    let children = [handle(2), handle(3), handle(4)];
    let text = |value| {
        BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded scroll fixture text")
    };
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::SetStyle { handle: root, name: text("width"), value: PropertyValue::Integer(4) },
        Mutation::SetStyle { handle: root, name: text("height"), value: PropertyValue::Integer(2) },
        Mutation::SetStyle {
            handle: root,
            name: text("overflow-y"),
            value: PropertyValue::Text(text("scroll")),
        },
        Mutation::SetProperty {
            handle: root,
            name: text("offsetRow"),
            value: PropertyValue::Integer(1),
        },
    ];
    for child in children {
        operations.push(Mutation::CreateView { handle: child, parent: root });
        operations.push(Mutation::SetStyle {
            handle: child,
            name: text("height"),
            value: PropertyValue::Integer(1),
        });
    }
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .expect("scroll area batch")
        .encode()
        .expect("encoded scroll area batch");
    let session = NativeSession::with_event_limit(2);
    let target_binding = |public_node: u64, native_node: u64| crate::NativeTargetBinding {
        public_node: public_node.to_string(),
        native_node: native_node.to_string(),
        generation: String::from("1"),
    };
    session
        .commit_with_context_handle(
            &batch,
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 4,
                rows: 2,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: Some(
                    (1..=4).map(|node| target_binding(9000 + node, node)).collect(),
                ),
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("scroll area commit accepted");

    let events = drain_ready_events(&session, 1);
    let geometry = &events[0].applied.as_ref().expect("applied commit").geometry;
    let owner = geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9001")
        .expect("bound scroll area");
    let anchor = owner.visible_child_anchor.as_ref().expect("committed visible child anchor");
    assert_eq!(anchor.child.node, "9003");
    assert_eq!(anchor.child.native_node, "3");
    assert_eq!(anchor.child.generation, "1");
    assert_eq!(anchor.intra_child_row, 0);
    assert_eq!(anchor.viewport_row, 0);
    assert_eq!(geometry.witness.root_epoch, "2");
    assert_eq!(geometry.witness.columns, 4);
    assert_eq!(geometry.witness.rows, 2);
}

#[test]
fn applied_geometry_binds_modal_scope_to_native_hit_targets() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: Some(vec![
                    crate::NativeTargetBinding {
                        public_node: String::from("9001"),
                        native_node: String::from("1"),
                        generation: String::from("1"),
                    },
                    crate::NativeTargetBinding {
                        public_node: String::from("9002"),
                        native_node: String::from("2"),
                        generation: String::from("1"),
                    },
                ]),
                overlays: Some(vec![
                    crate::NativeOverlay {
                        kind: String::from("rectangle"),
                        id: String::from("100"),
                        owner: String::from("1"),
                        x: 0,
                        y: 0,
                        width: Some(8),
                        height: Some(4),
                        z_index: 2,
                        clip_to_owner: Some(false),
                        retained_root: None,
                        backdrop: Some(false),
                    },
                    crate::NativeOverlay {
                        kind: String::from("rectangle"),
                        id: String::from("101"),
                        owner: String::from("2"),
                        x: 0,
                        y: 0,
                        width: Some(8),
                        height: Some(4),
                        z_index: 2,
                        clip_to_owner: Some(false),
                        retained_root: None,
                        backdrop: Some(true),
                    },
                ]),
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("modal contextual commit accepted");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().expect("applied modal witness");
    let retained = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9001")
        .expect("retained modal placement");
    assert_eq!(retained.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
    assert_eq!(retained.modal_scope.as_ref().map(|scope| scope.native_node.as_str()), Some("1"));
    let modal = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.native_node == "100")
        .expect("modal placement");
    assert_eq!(modal.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
    let backdrop = applied
        .geometry
        .hit_regions
        .iter()
        .find(|region| region.backdrop)
        .expect("modal backdrop hit region");
    assert_eq!(backdrop.target.node, "9002");
    assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
    assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.generation.as_str()), Some("1"));
    assert_eq!(session.feed_input_handle(b"\x1b[<0;2;1M").expect("modal pointer input"), 1);
    let input = drain_ready_input(&session, 1);
    assert_eq!(input.events[0].target.as_ref().expect("modal native target").node, "9001");
    let input_batch = EventBatch::decode(&input.bytes).expect("modal pointer event batch");
    let SemanticEvent::Pointer { target, .. } = &input_batch.events()[0] else {
        panic!("expected modal pointer input event");
    };
    assert_eq!(target.as_ref().expect("modal pointer target").node().get(), 9001);
}

#[test]
fn bound_native_hit_geometry_keeps_layout_scroll_translation_single() {
    let viewport = LayoutViewport { columns: 4, rows: 1 };
    let visible = Some(LayoutRect { x: 0, y: 0, width: 4, height: 1 });
    let layout = LayoutResult {
        viewport,
        placements: vec![
            LayoutPlacement {
                id: 1,
                generation: 1,
                owner_id: None,
                rect: LayoutRect { x: 0, y: 0, width: 4, height: 1 },
                content_rect: LayoutRect { x: 0, y: 0, width: 4, height: 1 },
                clipped_rect: visible,
                inherited_clip: visible,
                scroll_extent: LayoutSize { width: 6, height: 1 },
                scroll_offset: LayoutScroll { columns: 2, rows: 0 },
                scroll_axes: sytui_engine::LayoutScrollAxes { columns: true, rows: false },
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                z_index: 0,
                source_order: 0,
            },
            LayoutPlacement {
                id: 2,
                generation: 1,
                owner_id: Some(1),
                rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
                content_rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
                clipped_rect: visible,
                inherited_clip: visible,
                scroll_extent: LayoutSize { width: 6, height: 1 },
                scroll_offset: LayoutScroll::default(),
                scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                z_index: 0,
                source_order: 1,
            },
        ],
        active_conditions: Vec::new(),
    };
    let geometry = crate::NativeInteractionGeometry::from_layout(
        &layout,
        &[],
        1,
        1,
        1,
        1,
        (&BTreeSet::new(), &[]),
    )
    .expect("layout geometry")
    .bind_targets(
        &[
            crate::TargetBinding { public_node: 1, native_node: 1, generation: 1 },
            crate::TargetBinding { public_node: 2, native_node: 2, generation: 1 },
        ],
        &[],
    )
    .expect("bound geometry");

    for hit in &geometry.hit_regions {
        assert_eq!(hit.scroll_offset.columns, 0);
        assert_eq!(hit.scroll_offset.rows, 0);
    }
    let root_hit =
        geometry.hit_regions.iter().find(|hit| hit.target.node == "1").expect("root hit geometry");
    assert_eq!(root_hit.rect.column, 0);
    assert_eq!(root_hit.clip_rect.as_ref().map(|rect| rect.column), Some(0));
    let child_hit =
        geometry.hit_regions.iter().find(|hit| hit.target.node == "2").expect("child hit geometry");
    assert_eq!(child_hit.rect.column, -2);
    assert_eq!(child_hit.clip_rect.as_ref().map(|rect| rect.column), Some(0));
}

fn visible_child_anchor_fixture() -> (LayoutResult, sytui_engine::LayoutVisibleChildAnchor) {
    let visible = Some(LayoutRect { x: 0, y: 0, width: 4, height: 2 });
    let layout = LayoutResult {
        viewport: LayoutViewport { columns: 4, rows: 2 },
        active_conditions: Vec::new(),
        placements: vec![
            LayoutPlacement {
                id: 1,
                generation: 3,
                owner_id: None,
                rect: LayoutRect { x: 0, y: 0, width: 4, height: 2 },
                content_rect: LayoutRect { x: 0, y: 0, width: 4, height: 2 },
                clipped_rect: visible,
                inherited_clip: visible,
                scroll_extent: LayoutSize { width: 4, height: 5 },
                scroll_offset: LayoutScroll { columns: 0, rows: 1 },
                scroll_axes: sytui_engine::LayoutScrollAxes { columns: false, rows: true },
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                z_index: 0,
                source_order: 0,
            },
            LayoutPlacement {
                id: 2,
                generation: 5,
                owner_id: Some(1),
                rect: LayoutRect { x: 0, y: -1, width: 4, height: 3 },
                content_rect: LayoutRect { x: 0, y: -1, width: 4, height: 3 },
                clipped_rect: visible,
                inherited_clip: visible,
                scroll_extent: LayoutSize { width: 4, height: 3 },
                scroll_offset: LayoutScroll::default(),
                scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                z_index: 0,
                source_order: 1,
            },
        ],
    };
    let anchor = sytui_engine::LayoutVisibleChildAnchor {
        owner_id: 1,
        owner_generation: 3,
        child_id: 2,
        child_generation: 5,
        intra_child_row: 1,
        viewport_row: 0,
    };
    (layout, anchor)
}

#[test]
fn a_binding_for_a_node_the_frame_no_longer_holds_binds_nothing() {
    // The host derives bindings from the last frame it was shown: node 77 has
    // been removed since, and node 2 was replaced by a newer generation.
    let (layout, anchor) = visible_child_anchor_fixture();
    let geometry = crate::NativeInteractionGeometry::from_layout(
        &layout,
        &[anchor],
        7,
        9,
        4,
        2,
        (&BTreeSet::new(), &[]),
    )
    .expect("geometry")
    .bind_targets(
        &[
            crate::TargetBinding { public_node: 9001, native_node: 1, generation: 3 },
            crate::TargetBinding { public_node: 9002, native_node: 2, generation: 4 },
            crate::TargetBinding { public_node: 9077, native_node: 77, generation: 1 },
        ],
        &[],
    )
    .expect("stale bindings do not fail the commit");

    let nodes: Vec<&str> =
        geometry.placements.iter().map(|placement| placement.node.as_str()).collect();
    assert!(nodes.contains(&"9001"), "the live binding applies: {nodes:?}");
    assert!(!nodes.contains(&"9002"), "an older generation binds nothing: {nodes:?}");
    assert!(!nodes.contains(&"9077"), "a removed node binds nothing: {nodes:?}");
}

#[test]
fn applied_geometry_binds_visible_child_anchor_to_its_commit_witness() {
    let (layout, anchor) = visible_child_anchor_fixture();
    let geometry = crate::NativeInteractionGeometry::from_layout(
        &layout,
        &[anchor],
        7,
        9,
        4,
        2,
        (&BTreeSet::new(), &[]),
    )
    .expect("geometry with visible anchor")
    .bind_targets(
        &[
            crate::TargetBinding { public_node: 9001, native_node: 1, generation: 3 },
            crate::TargetBinding { public_node: 9002, native_node: 2, generation: 5 },
        ],
        &[],
    )
    .expect("bound geometry");

    let owner = geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9001")
        .expect("bound scroll owner");
    let anchor = owner.visible_child_anchor.as_ref().expect("visible child anchor");
    assert_eq!(anchor.child.node, "9002");
    assert_eq!(anchor.child.native_node, "2");
    assert_eq!(anchor.child.generation, "5");
    assert_eq!(anchor.intra_child_row, 1);
    assert_eq!(anchor.viewport_row, 0);
    let child = geometry
        .placements
        .iter()
        .find(|placement| {
            placement.node == anchor.child.node
                && placement.generation == anchor.child.generation
                && placement.native_node == anchor.child.native_node
        })
        .expect("anchored child placement");
    assert_eq!(
        i64::from(child.rect.row) + i64::from(anchor.intra_child_row),
        i64::from(owner.content_rect.row) + i64::from(anchor.viewport_row),
    );
    assert!(geometry.witness_matches(7, 9, 4, 2, 4, 2));
    assert!(!geometry.witness_matches(7, 9, 4, 3, 4, 2));
    assert!(!geometry.witness_matches(7, 9, 4, 2, 4, 3));
}

#[test]
fn native_geometry_rejects_visible_anchor_from_another_child_generation() {
    let (layout, anchor) = visible_child_anchor_fixture();
    let stale_anchor = sytui_engine::LayoutVisibleChildAnchor { child_generation: 4, ..anchor };

    assert!(
        crate::NativeInteractionGeometry::from_layout(
            &layout,
            &[stale_anchor],
            7,
            9,
            4,
            2,
            (&BTreeSet::new(), &[]),
        )
        .is_err()
    );
}

#[test]
fn applied_native_hit_geometry_drives_pointer_target_resolution() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: Some(vec![
                    crate::NativeTargetBinding {
                        public_node: String::from("9001"),
                        native_node: String::from("1"),
                        generation: String::from("1"),
                    },
                    crate::NativeTargetBinding {
                        public_node: String::from("9002"),
                        native_node: String::from("2"),
                        generation: String::from("1"),
                    },
                ]),
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: Some(crate::NativeOutputProfile {
                    kind: String::from("ansi"),
                    name: None,
                    color_depth: None,
                    no_color: None,
                    osc8: None,
                }),
                capability_snapshot: None,
                reduced_motion: None,
                modes: Some(crate::NativeTerminalModes {
                    alternate_screen: false,
                    bracketed_paste: false,
                    cursor: true,
                    mouse: false,
                }),
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("interactive root accepted");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().expect("applied interactive witness");
    let child_hit = applied
        .geometry
        .hit_regions
        .iter()
        .find(|region| region.target.node == "9002")
        .expect("bound child hit geometry");
    assert!(child_hit.visible);
    assert_eq!(child_hit.target.native_node, "2");
    assert_eq!(child_hit.rect.width, 8);
    assert_eq!(child_hit.rect.height, 1);
    assert_eq!(session.feed_input_handle(b"\x1b[<0;2;1M").expect("pointer input"), 1);
    let input = drain_ready_input(&session, 1);
    assert_eq!(input.events[0].target.as_ref().expect("native target").node, "9002");
    let input_batch = EventBatch::decode(&input.bytes).expect("pointer event batch");
    let SemanticEvent::Pointer { target, .. } = &input_batch.events()[0] else {
        panic!("expected pointer input event");
    };
    assert_eq!(target.as_ref().expect("pointer target").node().get(), 9002);
}

#[test]
fn session_hit_test_query_returns_the_rust_receipt() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 80,
                rows: 24,
                frame: None,
                target_bindings: Some(vec![
                    crate::NativeTargetBinding {
                        public_node: String::from("9001"),
                        native_node: String::from("1"),
                        generation: String::from("1"),
                    },
                    crate::NativeTargetBinding {
                        public_node: String::from("9002"),
                        native_node: String::from("2"),
                        generation: String::from("1"),
                    },
                ]),
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                unicode_profile: None,
                capability_snapshot: None,
                style_states: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("interactive root accepted");
    drain_ready_events(&session, 1);

    let receipt =
        session.hit_test_handle(1, 0, None).expect("hit-test query").expect("child hit receipt");
    assert_eq!(receipt.target.node, "9002");
    assert_eq!(receipt.owner.node, "9001");
    assert_eq!(receipt.column, 1);
    assert_eq!(receipt.row, 0);
    assert_eq!(receipt.layer, "content");
    assert!(!receipt.captured);
}

#[test]
fn native_pointer_miss_keeps_the_hit_authority_presence_witness() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: Some(vec![
                    crate::NativeTargetBinding {
                        public_node: String::from("9001"),
                        native_node: String::from("1"),
                        generation: String::from("1"),
                    },
                    crate::NativeTargetBinding {
                        public_node: String::from("9002"),
                        native_node: String::from("2"),
                        generation: String::from("1"),
                    },
                ]),
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("interactive root accepted");
    drain_ready_events(&session, 1);

    assert_eq!(session.feed_input_handle(b"\x1b[<0;11;11M").expect("pointer input"), 1);
    let drain = drain_ready_input(&session, 1);
    assert!(drain.events[0].hit_test_present);
    assert!(drain.events[0].hit_test.is_none());
}

#[test]
fn applied_geometry_tracks_replacement_generation() {
    let session = NativeSession::with_event_limit(2);
    let context = |generation: &str| crate::NativeCommitContext {
        session_generation: String::from("9"),
        scene_revision: String::from("4"),
        root_epoch: String::from("2"),
        columns: 80,
        rows: 24,
        frame: None,
        unicode_profile: None,
        style_states: None,
        target_bindings: Some(vec![crate::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("1"),
            generation: String::from(generation),
        }]),
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        capability_snapshot: None,
        reduced_motion: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    };
    session
        .commit_with_context_handle(&root_batch(1), context("1"))
        .expect("initial root accepted");
    drain_ready_events(&session, 1);
    session
        .commit_with_context_handle(&replacement_root_batch(2, 2), context("2"))
        .expect("replacement root accepted");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().expect("replacement witness");
    let root = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9001")
        .expect("replacement public root geometry");
    assert_eq!(root.native_node, "1");
    assert_eq!(root.generation, "2");
}

#[test]
fn projected_visible_anchor_uses_presented_geometry_and_retained_target_identity() {
    let (mut layout, anchor) = visible_child_anchor_fixture();
    let owner = layout.placements[0];
    let child = layout.placements[1];
    layout.placements[0].visible = false;
    layout.placements[0].clipped_rect = None;
    layout.placements[1].visible = false;
    layout.placements[1].clipped_rect = None;
    layout.placements.extend([
        LayoutPlacement { id: 90, owner_id: Some(1), is_overlay: true, source_order: 2, ..owner },
        LayoutPlacement { id: 91, owner_id: Some(2), is_overlay: true, source_order: 3, ..child },
    ]);
    let overlays = [
        sytui_engine::LayoutOverlay::retained(90, 1, 1, 0, 0, 0),
        sytui_engine::LayoutOverlay::retained(91, 2, 1, 0, 0, 0),
    ];
    let geometry = crate::NativeInteractionGeometry::from_layout(
        &layout,
        &[anchor],
        7,
        9,
        4,
        2,
        (&BTreeSet::new(), &overlays),
    )
    .expect("projected anchor geometry")
    .bind_targets(
        &[
            crate::TargetBinding { public_node: 9001, native_node: 1, generation: 3 },
            crate::TargetBinding { public_node: 9002, native_node: 2, generation: 5 },
        ],
        &[],
    )
    .expect("bound projected geometry");
    let owner = geometry
        .placements
        .iter()
        .find(|value| value.node == "9001")
        .expect("retained scroll owner");
    let child = geometry
        .placements
        .iter()
        .find(|value| value.node == "9002")
        .expect("retained scroll child");
    assert!(owner.visible && child.visible);
    let anchor = owner.visible_child_anchor.as_ref().expect("projected visible anchor");
    assert_eq!(anchor.child.node, child.node);
    assert_eq!(anchor.child.native_node, child.native_node);
    assert_eq!(anchor.child.generation, child.generation);
    assert_eq!(
        i64::from(child.rect.row) + i64::from(anchor.intra_child_row),
        i64::from(owner.content_rect.row) + i64::from(anchor.viewport_row)
    );
    assert!(
        geometry
            .placements
            .iter()
            .find(|value| value.node == "90")
            .expect("synthetic projection")
            .visible_child_anchor
            .is_none()
    );
}

#[test]
fn native_hit_receipt_routes_decorative_overlap_and_gates_selection_start() {
    let text =
        |value: &str| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text");
    let style = |node: u64, name: &str, value: PropertyValue| Mutation::SetStyle {
        handle: handle(node),
        name: text(name),
        value,
    };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "width", PropertyValue::Integer(8)),
            style(1, "height", PropertyValue::Integer(4)),
            // 2: actionable button (owns a callback) with a plain text label 3.
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            style(2, "width", PropertyValue::Integer(8)),
            style(2, "height", PropertyValue::Integer(1)),
            Mutation::CallbackToken {
                handle: handle(2),
                token: sytui_protocol::CallbackToken::new(7).expect("callback token"),
            },
            Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("OK") },
            // 4: plain, selectable text outside every actionable.
            Mutation::CreateText { handle: handle(4), parent: handle(1), text: text("plain") },
            // 5: decorative overlay painted above the button, no callback.
            Mutation::CreateView { handle: handle(5), parent: handle(1) },
            style(5, "position", PropertyValue::Text(text("absolute"))),
            style(5, "left", PropertyValue::Integer(0)),
            style(5, "top", PropertyValue::Integer(0)),
            style(5, "width", PropertyValue::Integer(4)),
            style(5, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("hit policy batch")
    .encode()
    .expect("encoded hit policy batch");
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &batch,
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                scene_revision: String::from("4"),
                root_epoch: String::from("2"),
                columns: 8,
                rows: 4,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: Some(
                    (1..=5)
                        .map(|node: u64| crate::NativeTargetBinding {
                            public_node: (9000 + node).to_string(),
                            native_node: node.to_string(),
                            generation: String::from("1"),
                        })
                        .collect(),
                ),
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                selection: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                delta: None,
            },
        )
        .expect("hit policy commit accepted");
    drain_ready_events(&session, 1);

    // The decorative overlay passes the pointer through to the actionable
    // button content, which captures it and blocks selection start.
    let over_decorative =
        session.hit_test_handle(1, 0, None).expect("hit query").expect("button hit");
    assert_ne!(over_decorative.target.node, "9005");
    assert!(!over_decorative.selection_start_allowed);
    let on_button = session.hit_test_handle(6, 0, None).expect("hit query").expect("button hit");
    assert!(!on_button.selection_start_allowed);

    let plain = session.hit_test_handle(1, 1, None).expect("hit query").expect("plain text hit");
    assert_eq!(plain.target.node, "9004");
    assert!(plain.selection_start_allowed);
}

#[test]
fn applied_commit_epoch_and_transaction_follow_the_witness_without_reads_advancing_them() {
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

fn last_applied_geometry(
    session: &NativeSession,
) -> std::sync::Arc<crate::NativeInteractionGeometry> {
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

#[test]
fn delta_drain_sends_a_full_snapshot_when_a_repeated_key_leaves_the_host_without_a_baseline() {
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
