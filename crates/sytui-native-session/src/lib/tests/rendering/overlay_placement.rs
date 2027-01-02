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
