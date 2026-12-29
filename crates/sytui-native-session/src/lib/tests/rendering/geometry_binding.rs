use super::*;

#[test]
fn applied_geometry_binds_public_targets_to_native_handles() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &root_batch(1),
            with_ansi_output(crate::NativeCommitContext {
                session_generation: String::from("9"),
                target_bindings: Some(vec![target_binding(9001, 1, 1)]),
                ..commit_context("4", "2", 80, 24)
            }),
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
    assert_eq!(root.native_owner, Some(crate::NativeId(u64::MAX)));
    assert_eq!(root.generation, "1");
    assert_eq!(root.owner, Some(crate::NativeId(u64::MAX)));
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
    session
        .commit_with_context_handle(
            &batch,
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                target_bindings: Some(
                    (1..=4).map(|node| target_binding(9000 + node, node, 1)).collect(),
                ),
                ..commit_context("4", "2", 4, 2)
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

/// Two overlapping rectangle overlays: 100 over node 1, and 101 as a backdrop over node 2.
fn modal_overlay_context() -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("9"),
        target_bindings: Some(vec![target_binding(9001, 1, 1), target_binding(9002, 2, 1)]),
        overlays: Some(vec![
            crate::NativeOverlay {
                placement: None,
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
                placement: None,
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
        ..commit_context("4", "2", 80, 24)
    }
}

#[test]
fn applied_geometry_binds_modal_scope_to_native_hit_targets() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(&interactive_root_batch(1), modal_overlay_context())
        .expect("modal contextual commit accepted");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().expect("applied modal witness");
    let retained = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9001")
        .expect("retained modal placement");
    assert_eq!(retained.modal_scope.as_ref().map(|scope| scope.node.get()), Some(9001));
    assert_eq!(retained.modal_scope.as_ref().map(|scope| scope.native_node.get()), Some(1));
    let modal = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.native_node == "100")
        .expect("modal placement");
    assert_eq!(modal.modal_scope.as_ref().map(|scope| scope.node.get()), Some(9001));
    let backdrop = applied
        .geometry
        .hit_regions
        .iter()
        .find(|region| region.backdrop)
        .expect("modal backdrop hit region");
    assert_eq!(backdrop.target.node, "9002");
    assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.node.get()), Some(9001));
    assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.generation.get()), Some(1));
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
                user_scroll_axes: sytui_engine::LayoutScrollAxes { columns: true, rows: false },
                scroll_style: sytui_engine::LayoutScrollStyle::default(),
                padding: sytui_engine::LayoutInsets::default(),
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                text_lead: None,
                paint_lift: 0,
                column_shift: 0,
                row_shift: 0,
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
                user_scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                scroll_style: sytui_engine::LayoutScrollStyle::default(),
                padding: sytui_engine::LayoutInsets::default(),
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                text_lead: None,
                paint_lift: 0,
                column_shift: 0,
                row_shift: 0,
                z_index: 0,
                source_order: 1,
            },
        ]
        .into(),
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

pub(super) fn visible_child_anchor_fixture()
-> (LayoutResult, sytui_engine::LayoutVisibleChildAnchor) {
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
                user_scroll_axes: sytui_engine::LayoutScrollAxes { columns: false, rows: true },
                scroll_style: sytui_engine::LayoutScrollStyle::default(),
                padding: sytui_engine::LayoutInsets::default(),
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                text_lead: None,
                paint_lift: 0,
                column_shift: 0,
                row_shift: 0,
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
                user_scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                scroll_style: sytui_engine::LayoutScrollStyle::default(),
                padding: sytui_engine::LayoutInsets::default(),
                visible: true,
                is_overlay: false,
                cell_fallback: false,
                text_lead: None,
                paint_lift: 0,
                column_shift: 0,
                row_shift: 0,
                z_index: 0,
                source_order: 1,
            },
        ]
        .into(),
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

    let nodes: Vec<u64> =
        geometry.placements.iter().map(|placement| placement.node.get()).collect();
    assert!(nodes.contains(&9001), "the live binding applies: {nodes:?}");
    assert!(!nodes.contains(&9002), "an older generation binds nothing: {nodes:?}");
    assert!(!nodes.contains(&9077), "a removed node binds nothing: {nodes:?}");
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

    crate::NativeInteractionGeometry::from_layout(
        &layout,
        &[stale_anchor],
        7,
        9,
        4,
        2,
        (&BTreeSet::new(), &[]),
    )
    .unwrap_err();
}

#[test]
fn applied_native_hit_geometry_drives_pointer_target_resolution() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            with_ansi_output(crate::NativeCommitContext {
                session_generation: String::from("9"),
                target_bindings: Some(vec![target_binding(9001, 1, 1), target_binding(9002, 2, 1)]),
                ..commit_context("4", "2", 80, 24)
            }),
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
