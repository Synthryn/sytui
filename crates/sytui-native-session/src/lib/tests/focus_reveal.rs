use super::{prelude::*, support::*};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("text")
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn size(node: u64, width: i64, height: i64) -> [Mutation; 2] {
    [
        style(node, "width", PropertyValue::Integer(width)),
        style(node, "height", PropertyValue::Integer(height)),
    ]
}

fn column(node: u64) -> Mutation {
    style(node, "direction", PropertyValue::Text(text("column")))
}

fn scroll(node: u64) -> Mutation {
    style(node, "overflow", PropertyValue::Text(text("scroll")))
}

fn wire(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("wire")
}

/// Root 10x6 holding one 10x3 scroll area of ten one-row children (nodes 3..=12).
fn single_owner_scene() -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(1),
        column(2),
        scroll(2),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 3));
    for row in 3..=12 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(2) });
        operations.extend(size(row, 10, 1));
    }
    wire(1, operations)
}

/// Outer 10x3 scroll area: three spacer rows (3..=5), then a 10x2 inner scroll
/// area (6) of six one-row children (7..=12).
fn nested_owner_scene() -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(1),
        column(2),
        scroll(2),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 3));
    for row in 3..=5 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(2) });
        operations.extend(size(row, 10, 1));
    }
    operations.push(Mutation::CreateView { handle: handle(6), parent: handle(2) });
    operations.extend([column(6), scroll(6)]);
    operations.extend(size(6, 10, 2));
    for row in 7..=12 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(6) });
        operations.extend(size(row, 10, 1));
    }
    wire(1, operations)
}

fn touch(transaction: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![Mutation::SetProperty {
            handle: handle(1),
            name: text("hovered"),
            value: PropertyValue::Bool(transaction % 2 == 0),
        }],
    )
}

fn context(focused: Option<u64>, reveal_focus: Option<bool>) -> crate::NativeCommitContext {
    let style_states = focused.map(|node| {
        vec![crate::NativeStyleStateEvidence {
            node: node.to_string(),
            generation: String::from("1"),
            hover: None,
            focus: Some(true),
            focus_visible: None,
            focus_within: None,
            active: None,
            selected: None,
            disabled: None,
            checked: None,
            expanded: None,
            data_states: None,
            aria: None,
            groups: None,
            peers: None,
            container: None,
        }]
    });
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 10,
        rows: 6,
        frame: None,
        target_bindings: None,
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        style_states,
        selection: None,
        reduced_motion: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus,
        dark: None,
        hover_capable: None,
        delta: None,
    }
}

fn commit(
    session: &NativeSession,
    bytes: &[u8],
    context: crate::NativeCommitContext,
) -> crate::NativeAppliedCommit {
    session.commit_with_context_handle(bytes, context).assert_value("commit accepted");
    let mut events = drain_ready_events(session, 1);
    events.remove(0).applied.assert_value("applied frame")
}

fn offset_rows(applied: &crate::NativeAppliedCommit, node: u64) -> u32 {
    let node = node.to_string();
    applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == node)
        .assert_value("placement")
        .scroll_offset
        .rows
}

fn on_screen(applied: &crate::NativeAppliedCommit, node: u64) -> bool {
    let node = node.to_string();
    applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == node)
        .assert_value("placement")
        .clipped_rect
        .is_some()
}

#[test]
fn focus_without_a_reveal_request_leaves_the_scroll_owner_alone() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let applied = commit(&session, &touch(2), context(Some(12), None));
    assert_eq!(offset_rows(&applied, 2), 0);
    assert!(!on_screen(&applied, 12));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn revealed_focus_scrolls_its_owner_just_enough_and_the_offset_persists() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let revealed = commit(&session, &touch(2), context(Some(12), Some(true)));
    // Ten rows in a three-row viewport: the last row is visible at offset 7.
    assert_eq!(offset_rows(&revealed, 2), 7);
    assert!(on_screen(&revealed, 12));
    assert!(!on_screen(&revealed, 3));
    let later = commit(&session, &touch(3), context(Some(12), None));
    assert_eq!(offset_rows(&later, 2), 7);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn revealed_focus_moves_every_nested_owner() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &nested_owner_scene(), context(None, None));
    let revealed = commit(&session, &touch(2), context(Some(12), Some(true)));
    // The inner area shows its last two of six rows; the outer area then
    // scrolls the inner area's bottom edge into its three-row viewport.
    assert_eq!(offset_rows(&revealed, 6), 4);
    assert_eq!(offset_rows(&revealed, 2), 2);
    assert!(on_screen(&revealed, 12));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn revealing_an_already_visible_target_does_not_move_the_owner() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let applied = commit(&session, &touch(2), context(Some(4), Some(true)));
    assert_eq!(offset_rows(&applied, 2), 0);
    assert!(on_screen(&applied, 4));
    session.dispose_handle().assert_value("dispose");
}
