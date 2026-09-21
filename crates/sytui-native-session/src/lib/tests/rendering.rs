use super::{prelude::*, support::*};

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
                selection: None,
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
                selection: None,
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
                        id: String::from("100"),
                        owner: String::from("1"),
                        x: 0,
                        y: 0,
                        width: 8,
                        height: 4,
                        z_index: 2,
                        clip_to_owner: false,
                        backdrop: Some(false),
                    },
                    crate::NativeOverlay {
                        id: String::from("101"),
                        owner: String::from("2"),
                        x: 0,
                        y: 0,
                        width: 8,
                        height: 4,
                        z_index: 2,
                        clip_to_owner: false,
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
                selection: None,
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
                scroll_extent: LayoutSize { width: 6, height: 1 },
                scroll_offset: LayoutScroll { columns: 2, rows: 0 },
                scroll_axes: sytui_engine::LayoutScrollAxes { columns: true, rows: false },
                visible: true,
                is_overlay: false,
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
                scroll_extent: LayoutSize { width: 6, height: 1 },
                scroll_offset: LayoutScroll::default(),
                scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                visible: true,
                is_overlay: false,
                z_index: 0,
                source_order: 1,
            },
        ],
        active_conditions: Vec::new(),
    };
    let geometry =
        crate::NativeInteractionGeometry::from_layout(&layout, 1, 1, 1, 1, &BTreeSet::new())
            .expect("layout geometry")
            .bind_targets(&[
                crate::TargetBinding { public_node: 1, native_node: 1, generation: 1 },
                crate::TargetBinding { public_node: 2, native_node: 2, generation: 1 },
            ])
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
                selection: None,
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
                selection: None,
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
                selection: None,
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
        selection: None,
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
