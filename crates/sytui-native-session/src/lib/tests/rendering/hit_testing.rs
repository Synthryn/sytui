use super::*;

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
                scroll: None,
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
                scroll: None,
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
        scroll: None,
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
                scroll: None,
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
fn pointer_press_receipt_allows_selection_start_only_on_selectable_text() {
    let text =
        |value: &str| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text");
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: text("width"),
                value: PropertyValue::Integer(8),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            // Row 0: text no author marked selectable. Row 1: text that is.
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: text("plain") },
            Mutation::CreateText { handle: handle(3), parent: handle(1), text: text("chosen") },
            Mutation::SetProperty {
                handle: handle(3),
                name: text("selectable"),
                value: PropertyValue::Bool(true),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("selection batch")
    .encode()
    .expect("encoded selection batch");
    let session = NativeSession::with_event_limit(4);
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
                    (1..=3)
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
                scroll: None,
                dark: None,
                hover_capable: None,
                delta: None,
            },
        )
        .expect("selection commit accepted");
    drain_ready_events(&session, 1);

    // The host reads the whole frame to learn whether a press lands on selectable text; the
    // receipt carries the answer so a press elsewhere costs it nothing.
    let press_allowed = |sequence: &[u8]| {
        assert_eq!(session.feed_input_handle(sequence).expect("pointer input"), 1);
        let drain = drain_ready_input(&session, 1);
        drain.events[0].hit_test.as_ref().expect("press hit receipt").selection_start_allowed
    };
    assert!(!press_allowed(b"\x1b[<0;2;1M"), "plain text is not selectable");
    assert!(press_allowed(b"\x1b[<0;2;2M"), "selectable text starts a selection");
}
