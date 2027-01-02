use super::*;

/// The batch of `operations` as commit `transaction`.
fn page(transaction: u64, operations: Vec<Mutation>) -> Vec<u8> {
    let mut operations = operations;
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("commit"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("overlay batch")
        .encode()
        .assert_value("encoded overlay batch")
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("text")
}

fn rows(node: u64, rows: i64) -> Mutation {
    Mutation::SetStyle {
        handle: handle(node),
        name: text("height"),
        value: PropertyValue::Integer(rows),
    }
}

fn overlay(
    id: u64,
    owner: u64,
    placement: Option<crate::NativeOverlayPlacement>,
) -> crate::NativeOverlay {
    crate::NativeOverlay {
        kind: String::from("retained"),
        id: id.to_string(),
        owner: owner.to_string(),
        x: 0,
        y: 0,
        width: None,
        height: None,
        z_index: 1,
        clip_to_owner: None,
        retained_root: Some(String::from("4")),
        backdrop: None,
        placement,
    }
}

fn menu_context(revision: &str) -> crate::NativeCommitContext {
    let below = crate::NativeOverlayPlacement {
        kind: String::from("anchored"),
        node: Some(String::from("3")),
        side: Some(String::from("bottom")),
        align: Some(String::from("start")),
        ..crate::NativeOverlayPlacement::default()
    };
    crate::NativeCommitContext {
        // The host's tree may already hold a node that this commit does not.
        overlays: Some(vec![overlay(90, 4, Some(below)), overlay(91, 777, None)]),
        ..commit_context(revision, "2", 20, 10)
    }
}

fn menu_row(session: &NativeSession) -> i32 {
    let applied = drain_ready_events(session, 1).remove(0).applied.assert_value("applied");
    let overlays: Vec<_> = applied
        .geometry
        .placements
        .iter()
        .filter(|placement| placement.is_overlay)
        .map(|placement| (placement.native_node.to_string(), placement.rect.row))
        .collect();
    assert_eq!(overlays.len(), 1, "{overlays:?}");
    assert_eq!(overlays[0].0, "90");
    overlays[0].1
}

#[test]
fn an_open_menu_follows_its_button_in_the_commit_that_moves_it() {
    let session = NativeSession::with_event_limit(2);
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::SetStyle {
            handle: handle(1),
            name: text("direction"),
            value: PropertyValue::Text(text("column")),
        },
    ];
    for node in 2..=4 {
        operations.push(Mutation::CreateView { handle: handle(node), parent: handle(1) });
        operations.push(rows(node, 1));
    }
    operations.push(Mutation::SetProperty {
        handle: handle(4),
        name: text("overlay"),
        value: PropertyValue::Bool(true),
    });
    session
        .commit_with_context_handle(&page(1, operations), menu_context("1"))
        .assert_value("open");
    assert_eq!(menu_row(&session), 2);
    session
        .commit_with_context_handle(&page(2, vec![rows(2, 4)]), menu_context("2"))
        .assert_value("moved");
    assert_eq!(menu_row(&session), 5);
}

/// A box of two rows with a text of three rows that is scrolled in it, by itself or for an overlay.
fn scrolled_box(is_overlay: bool) -> Vec<Mutation> {
    let style =
        |node, name, value| Mutation::SetStyle { handle: handle(node), name: text(name), value };
    let property =
        |name, value| Mutation::SetProperty { handle: handle(4), name: text(name), value };
    vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(4), parent: handle(1) },
        rows(4, 2),
        style(4, "width", PropertyValue::Integer(4)),
        style(4, "overflow", PropertyValue::Text(text("scroll"))),
        property("overlay", PropertyValue::Bool(is_overlay)),
        property("offsetRow", PropertyValue::Integer(1)),
        Mutation::CreateText { handle: handle(5), parent: handle(4), text: text("row") },
        rows(5, 3),
        style(5, "flex-shrink", PropertyValue::Integer(0)),
    ]
}

/// Checks that the scrolled box names the text in it as the child it shows, where it shows it.
fn assert_anchored(overlays: Vec<crate::NativeOverlay>) -> crate::NativeInteractionGeometry {
    let session = NativeSession::with_event_limit(2);
    let scene = page(1, scrolled_box(!overlays.is_empty()));
    let context = crate::NativeCommitContext {
        target_bindings: Some(vec![target_binding(9001, 4, 1), target_binding(9002, 5, 1)]),
        overlays: Some(overlays),
        ..commit_context("1", "2", 20, 10)
    };
    session.commit_with_context_handle(&scene, context).assert_value("open");
    let applied = drain_ready_events(&session, 1).remove(0).applied.assert_value("applied");
    let named = |node: &str| {
        let mut placements = applied.geometry.placements.iter();
        placements.find(|placement| placement.node == node).copied().assert_value("placement")
    };
    let (owner, child) = (named("9001"), named("9002"));
    assert!(owner.visible && child.visible);
    let anchor = owner.visible_child_anchor.assert_value("anchor");
    assert_eq!(anchor.child.node, child.node);
    assert_eq!(anchor.child.native_node, child.native_node);
    assert_eq!(anchor.child.generation, child.generation);
    assert_eq!((anchor.intra_child_row, child.rect.row), (1, owner.content_rect.row - 1));
    assert_eq!(
        i64::from(child.rect.row) + i64::from(anchor.intra_child_row),
        i64::from(owner.content_rect.row) + i64::from(anchor.viewport_row)
    );
    applied.geometry
}

#[test]
fn an_anchor_names_the_child_where_it_shows_also_in_a_popup() {
    assert_anchored(Vec::new());
    let popup = assert_anchored(vec![overlay(90, 4, None), overlay(91, 5, None)]);
    let overlay = popup.placements.iter().find(|placement| placement.native_node == "90");
    assert!(overlay.assert_value("overlay").visible_child_anchor.is_none());
}

#[test]
fn a_repeated_region_leaves_the_host_without_a_baseline_for_a_delta() {
    // The popup and the overlay that shows it are both targets with the popup as their owner,
    // since the host does not bind the root: it cannot tell a change of one from one of the other.
    let session = NativeSession::with_event_limit(4);
    let batches = [scrolled_box(true), vec![rows(5, 4)], vec![rows(5, 5)]];
    for (transaction, operations) in (1..).zip(batches) {
        let context = crate::NativeCommitContext {
            target_bindings: Some(vec![target_binding(9001, 4, 1)]),
            overlays: Some(vec![overlay(90, 4, None)]),
            ..commit_context(&transaction.to_string(), "2", 20, 10)
        };
        session
            .commit_with_context_handle(&page(transaction, operations), context)
            .assert_value("commit");
    }
    wait_for_ready_events_count(&session, 3);
    for event in session.drain_events_delta_handle(3).assert_value("delta drain") {
        let packed = event.applied.as_ref().and_then(|applied| applied.geometry.packed.as_ref());
        assert_eq!(
            packed.assert_value("packed geometry").header[1],
            0,
            "transaction {} must be a full snapshot",
            event.transaction,
        );
    }
}
