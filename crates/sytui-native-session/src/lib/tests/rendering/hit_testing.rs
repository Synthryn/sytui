use super::*;

#[test]
fn session_hit_test_query_returns_the_rust_receipt() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &interactive_root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                target_bindings: Some(vec![target_binding(9001, 1, 1), target_binding(9002, 2, 1)]),
                ..commit_context("4", "2", 80, 24)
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
                target_bindings: Some(vec![target_binding(9001, 1, 1), target_binding(9002, 2, 1)]),
                ..commit_context("4", "2", 80, 24)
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
    let context = |generation| crate::NativeCommitContext {
        session_generation: String::from("9"),
        target_bindings: Some(vec![target_binding(9001, 1, generation)]),
        ..commit_context("4", "2", 80, 24)
    };
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("initial root accepted");
    drain_ready_events(&session, 1);
    session
        .commit_with_context_handle(&replacement_root_batch(2, 2), context(2))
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
    let mut placements = layout.placements.to_vec();
    let (owner, child) = (placements[0], placements[1]);
    for source in &mut placements {
        source.visible = false;
        source.clipped_rect = None;
    }
    placements.extend([
        LayoutPlacement { id: 90, owner_id: Some(1), is_overlay: true, source_order: 2, ..owner },
        LayoutPlacement { id: 91, owner_id: Some(2), is_overlay: true, source_order: 3, ..child },
    ]);
    layout.placements = placements.into();
    let overlays = [
        sytui_engine::LayoutOverlay::retained(90, 1, 1, 0, 0, 0),
        sytui_engine::LayoutOverlay::retained(91, 2, 1, 0, 0, 0),
    ];
    let geometry = crate::NativeInteractionGeometry::from_layout(
        (&layout, None),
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

/// A pressable button with a label, and one absolute layer of `extra` above it: a child of the
/// button when `inside`, else its later sibling.
fn covered_button(inside: bool, extra: Vec<Mutation>) -> NativeSession {
    let style = |node: u64, name: &str, value: PropertyValue| Mutation::SetStyle {
        handle: handle(node),
        name: bounded_text(name),
        value,
    };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(8)),
        style(1, "height", PropertyValue::Integer(4)),
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(2, "width", PropertyValue::Integer(8)),
        style(2, "height", PropertyValue::Integer(1)),
        Mutation::SetProperty {
            handle: handle(2),
            name: bounded_text("actionable"),
            value: PropertyValue::Bool(true),
        },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded_text("OK") },
        Mutation::CreateText { handle: handle(4), parent: handle(1), text: bounded_text("plain") },
        Mutation::CreateView { handle: handle(5), parent: handle(if inside { 2 } else { 1 }) },
        style(5, "position", PropertyValue::Text(bounded_text("absolute"))),
        style(5, "left", PropertyValue::Integer(0)),
        style(5, "top", PropertyValue::Integer(0)),
        style(5, "width", PropertyValue::Integer(4)),
        style(5, "height", PropertyValue::Integer(1)),
    ];
    mutations.extend(extra);
    mutations
        .push(Mutation::Commit { transaction: TransactionId::new(1).assert_value("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
        .assert_value("hit policy batch")
        .encode()
        .assert_value("encoded hit policy batch");
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &batch,
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                target_bindings: Some(
                    (1..=5).map(|node| target_binding(9000 + node, node, 1)).collect(),
                ),
                ..commit_context("4", "2", 8, 4)
            },
        )
        .assert_value("hit policy commit accepted");
    drain_ready_events(&session, 1);
    session
}

fn hit_at(session: &NativeSession, column: u32, row: u32) -> crate::NativeHitTestReceipt {
    session.hit_test_handle(column, row, None).assert_value("hit query").assert_value("hit")
}

#[test]
fn a_layer_painted_over_a_button_takes_the_pointer_from_it() {
    let covered = covered_button(false, Vec::new());
    let over = hit_at(&covered, 1, 0);
    assert_eq!(over.target.node, "9005");
    assert!(over.selection_start_allowed);
    // Beside the layer the button is there, and its label is part of it.
    assert!(!hit_at(&covered, 6, 0).selection_start_allowed);

    let label = covered_button(
        false,
        vec![Mutation::SetStyle {
            handle: handle(5),
            name: bounded_text("left"),
            value: PropertyValue::Integer(4),
        }],
    );
    assert_eq!(hit_at(&label, 1, 0).target.node, "9003");
    assert!(!hit_at(&label, 1, 0).selection_start_allowed);

    let plain = hit_at(&covered, 1, 1);
    assert_eq!(plain.target.node, "9004");
    assert!(plain.selection_start_allowed);
}

#[test]
fn a_layer_without_pointer_events_or_inside_the_button_leaves_the_press_to_it() {
    let through = covered_button(
        false,
        vec![Mutation::SetStyle {
            handle: handle(5),
            name: bounded_text("pointer-events"),
            value: PropertyValue::Text(bounded_text("none")),
        }],
    );
    assert_eq!(hit_at(&through, 1, 0).target.node, "9003");

    let inside = covered_button(true, Vec::new());
    assert_eq!(hit_at(&inside, 1, 0).target.node, "9005");
    assert!(!hit_at(&inside, 1, 0).selection_start_allowed);
}

#[test]
fn pointer_press_receipt_allows_selection_start_only_on_selectable_text() {
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded_text("width"),
                value: PropertyValue::Integer(8),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded_text("height"),
                value: PropertyValue::Integer(4),
            },
            // Row 0: text no author marked selectable. Row 1: text that is.
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: bounded_text("plain"),
            },
            Mutation::CreateText {
                handle: handle(3),
                parent: handle(1),
                text: bounded_text("chosen"),
            },
            Mutation::SetProperty {
                handle: handle(3),
                name: bounded_text("selectable"),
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
                target_bindings: Some(
                    (1..=3).map(|node| target_binding(9000 + node, node, 1)).collect(),
                ),
                ..commit_context("4", "2", 8, 4)
            },
        )
        .expect("selection commit accepted");
    drain_ready_events(&session, 1);

    let press_allowed = |sequence: &[u8]| {
        assert_eq!(session.feed_input_handle(sequence).expect("pointer input"), 1);
        let drain = drain_ready_input(&session, 1);
        drain.events[0].hit_test.as_ref().expect("press hit receipt").selection_start_allowed
    };
    assert!(!press_allowed(b"\x1b[<0;2;1M"), "plain text is not selectable");
    assert!(press_allowed(b"\x1b[<0;2;2M"), "selectable text starts a selection");
}

/// Commits "see " + a link + " end" in a block of 12 columns and returns what is under each cell of
/// its two rows: `L` for the link and `.` for anything else.
fn link_cells(session: &NativeSession, transaction: u64, label: &str) -> [String; 2] {
    let style = |node: u64, name: &str, value: &str| Mutation::SetStyle {
        handle: handle(node),
        name: bounded_text(name),
        value: PropertyValue::Text(bounded_text(value)),
    };
    let text = |node, parent, value| Mutation::CreateText {
        handle: handle(node),
        parent: handle(parent),
        text: bounded_text(value),
    };
    let mutations = if transaction == 1 {
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            style(2, "display", "block"),
            Mutation::SetStyle {
                handle: handle(2),
                name: bounded_text("width"),
                value: PropertyValue::Integer(12),
            },
            text(3, 2, "see "),
            Mutation::CreateView { handle: handle(4), parent: handle(2) },
            style(4, "display", "inline"),
            Mutation::SetProperty {
                handle: handle(4),
                name: bounded_text("actionable"),
                value: PropertyValue::Bool(true),
            },
            text(5, 4, label),
            text(6, 2, " end"),
        ]
    } else {
        vec![Mutation::SetText { handle: handle(5), text: bounded_text(label) }]
    };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        mutations
            .into_iter()
            .chain([Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            }])
            .collect(),
    )
    .assert_value("link batch")
    .encode()
    .assert_value("encoded link batch");
    session
        .commit_with_context_handle(
            &batch,
            crate::NativeCommitContext {
                session_generation: String::from("9"),
                target_bindings: Some(
                    (1..=6).map(|node| target_binding(9000 + node, node, 1)).collect(),
                ),
                ..commit_context("4", "2", 12, 2)
            },
        )
        .assert_value("link commit accepted");
    drain_ready_events(session, 1);
    [0, 1].map(|row| {
        (0..12)
            .map(|column| {
                let hit = session.hit_test_handle(column, row, None).assert_value("hit query");
                let on_link =
                    hit.is_some_and(|hit| ["9004", "9005"].contains(&hit.target.node.as_str()));
                if on_link { 'L' } else { '.' }
            })
            .collect()
    })
}

#[test]
fn a_link_on_two_lines_is_hit_on_either_part_and_not_between() {
    let session = NativeSession::with_event_limit(2);
    // see the long
    // link end
    assert_eq!(link_cells(&session, 1, "the long link"), ["....LLLLLLLL", "LLLL........"]);
    // see a longer
    // link end     (the same rectangle around both parts, other words)
    assert_eq!(link_cells(&session, 2, "a longer link"), ["....LLLLLLLL", "LLLL........"]);
    // see one
    // elephants end
    assert_eq!(link_cells(&session, 3, "one tusk"), ["....LLLLLLLL", "............"]);
    // see the
    // longer link
    assert_eq!(link_cells(&session, 4, "the longer link"), ["....LLL.....", "LLLLLLLLLLL."]);
    // see they
    // longer link  (only the parts changed: the rectangle around them did not)
    assert_eq!(link_cells(&session, 5, "they longer link"), ["....LLLL....", "LLLLLLLLLLL."]);
}
