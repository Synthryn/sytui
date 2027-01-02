//! A pointer resolves to the element painted on top where stacked boxes overlap.

use super::{prelude::*, support::*};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("bounded text")
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

/// An actionable four-cell box on the first row.
fn button(node: u64, parent: u64, position: &str) -> Vec<Mutation> {
    vec![
        Mutation::CreateView { handle: handle(node), parent: handle(parent) },
        style(node, "position", PropertyValue::Text(text(position))),
        style(node, "left", PropertyValue::Integer(0)),
        style(node, "top", PropertyValue::Integer(0)),
        style(node, "width", PropertyValue::Integer(4)),
        style(node, "height", PropertyValue::Integer(1)),
        Mutation::CallbackToken {
            handle: handle(node),
            token: sytui_protocol::CallbackToken::new(node).assert_value("callback token"),
        },
    ]
}

fn label(node: u64, parent: u64, value: &str) -> Mutation {
    Mutation::CreateText { handle: handle(node), parent: handle(parent), text: text(value) }
}

/// Commits the scene and returns the public nodes at the first cell: the one whose text the
/// frame shows there and the one the pointer resolves to.
fn painted_and_hit(scene: Vec<Mutation>, nodes: u64) -> (String, String) {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(8)),
        style(1, "height", PropertyValue::Integer(2)),
    ];
    mutations.extend(scene);
    mutations
        .push(Mutation::Commit { transaction: TransactionId::new(1).assert_value("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
        .assert_value("scene batch")
        .encode()
        .assert_value("encoded scene batch");
    let session = NativeSession::with_event_limit(2);
    let mut context = full_frame_context("4", "2", 8, 2);
    context.full_frame = None;
    context.recovery_of_transaction = None;
    context.target_bindings = Some(
        (1..=nodes)
            .map(|node| crate::NativeTargetBinding {
                public_node: (9000 + node).to_string(),
                native_node: node.to_string(),
                generation: String::from("1"),
            })
            .collect(),
    );
    session.commit_with_context_handle(&batch, context).assert_value("scene commit accepted");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().assert_value("applied frame");
    let painted = applied
        .native_frame
        .spans
        .iter()
        .find(|span| span.row == 0 && span.column == 0)
        .and_then(|span| span.source_node.as_deref())
        .assert_value("text painted at the first cell")
        .parse::<u64>()
        .assert_value("native source node");
    let hit =
        session.hit_test_handle(0, 0, None).assert_value("hit query").assert_value("hit receipt");
    session.dispose_handle().assert_value("dispose");
    ((9000 + painted).to_string(), hit.target.node)
}

#[test]
fn a_positive_z_index_box_wins_the_hit_over_the_later_sibling_it_paints_over() {
    let mut scene = button(2, 1, "relative");
    scene.push(style(2, "z-index", PropertyValue::Integer(1)));
    scene.push(label(3, 2, "A"));
    scene.extend(button(4, 1, "absolute"));
    scene.push(label(5, 4, "B"));

    let (painted, hit) = painted_and_hit(scene, 5);
    assert_eq!(painted, "9003", "the lifted box paints over its later sibling");
    assert_eq!(hit, painted);
}

#[test]
fn a_negative_z_index_child_loses_the_hit_to_the_context_text_painted_over_it() {
    let mut scene = button(2, 1, "relative");
    scene.push(style(2, "z-index", PropertyValue::Integer(0)));
    scene.push(label(3, 2, "A"));
    scene.extend(button(4, 2, "absolute"));
    scene.push(style(4, "z-index", PropertyValue::Integer(-10)));
    scene.push(label(5, 4, "B"));

    let (painted, hit) = painted_and_hit(scene, 5);
    assert_eq!(painted, "9003", "the card's text paints over its negative child");
    assert_eq!(hit, painted);
}

#[test]
fn a_child_of_a_pointer_events_none_box_lets_the_click_through() {
    let mut scene = button(2, 1, "relative");
    scene.push(label(3, 2, "A"));
    scene.push(Mutation::CreateView { handle: handle(4), parent: handle(1) });
    scene.push(style(4, "position", PropertyValue::Text(text("absolute"))));
    scene.push(style(4, "pointer-events", PropertyValue::Text(text("none"))));
    scene.extend(button(5, 4, "relative"));
    scene.push(label(6, 5, "B"));

    let (painted, hit) = painted_and_hit(scene, 6);
    assert_eq!(painted, "9006", "the see-through box paints on top");
    assert_eq!(hit, "9003", "the click reaches the button beneath");
}

#[test]
fn a_hidden_box_lets_the_click_through_and_its_visible_child_takes_it() {
    let scene = |child: Option<&str>| {
        let mut scene = button(2, 1, "relative");
        scene.push(label(3, 2, "A"));
        scene.push(Mutation::CreateView { handle: handle(4), parent: handle(1) });
        scene.push(style(4, "position", PropertyValue::Text(text("absolute"))));
        scene.push(style(4, "visibility", PropertyValue::Text(text("hidden"))));
        scene.extend(button(5, 4, "relative"));
        scene.extend(child.map(|value| style(5, "visibility", PropertyValue::Text(text(value)))));
        scene.push(label(6, 5, "B"));
        scene
    };

    let (painted, hit) = painted_and_hit(scene(None), 6);
    assert_eq!(painted, "9003", "the hidden button paints nothing");
    assert_eq!(hit, painted, "the click reaches the button that shows");

    let (painted, hit) = painted_and_hit(scene(Some("visible")), 6);
    assert_eq!(painted, "9006", "the child shows itself again");
    assert_eq!(hit, painted);
}

#[test]
fn a_state_restyle_of_pointer_events_rebuilds_the_hit_regions() {
    let mut scene = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(8)),
        style(1, "height", PropertyValue::Integer(2)),
    ];
    scene.extend(button(2, 1, "relative"));
    scene.push(label(3, 2, "A"));
    scene.extend(button(4, 1, "absolute"));
    scene.push(Mutation::SetStyleClasses {
        handle: handle(4),
        source: text(r"data-\[state\=open\]:pointer-events-none"),
    });
    scene.push(label(5, 4, "B"));

    let session = NativeSession::with_event_limit(4);
    let commit = |transaction: u64, mut mutations: Vec<Mutation>, open: bool| {
        mutations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
            .assert_value("batch")
            .encode()
            .assert_value("encoded batch");
        let mut context = commit_context("1", "1", 8, 2);
        context.target_bindings = Some(
            (1..=5)
                .map(|node| crate::NativeTargetBinding {
                    public_node: node.to_string(),
                    native_node: node.to_string(),
                    generation: String::from("1"),
                })
                .collect(),
        );
        context.style_states = open.then(|| {
            vec![crate::NativeStyleStateEvidence {
                node: String::from("4"),
                generation: String::from("1"),
                hover: None,
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![crate::NativeStyleDataState {
                    key: String::from("state"),
                    value: String::from("open"),
                }]),
                aria: None,
                groups: None,
                peers: None,
                container: None,
                dir: None,
            }]
        });
        session.commit_with_context_handle(&batch, context).assert_value("commit accepted");
        drain_ready_events(&session, 1);
        let hit = session.hit_test_handle(0, 0, None).assert_value("hit query");
        hit.assert_value("hit receipt").target.node
    };

    let closed = commit(1, scene, false);
    let open = commit(2, Vec::new(), true);
    session.dispose_handle().assert_value("dispose");
    assert_ne!(closed, open, "the button on top stopped taking the click");
}

#[test]
fn the_end_of_a_line_scrolled_into_view_takes_the_click() {
    let mut scene = vec![
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(2, "width", PropertyValue::Integer(4)),
        style(2, "height", PropertyValue::Integer(1)),
        style(2, "overflow-x", PropertyValue::Text(text("scroll"))),
        Mutation::SetProperty {
            handle: handle(2),
            name: text("offsetColumn"),
            value: PropertyValue::Integer(5),
        },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        style(3, "width", PropertyValue::Integer(4)),
        label(4, 3, "0123456789"),
    ];
    scene.push(style(4, "white-space", PropertyValue::Text(text("nowrap"))));
    let (painted, hit) = painted_and_hit(scene, 4);
    assert_eq!(painted, "9004", "the text shows past the box it is in");
    assert_eq!(hit, painted);
}

#[test]
fn a_line_below_its_box_scrolled_into_view_takes_the_click() {
    let mut scene = vec![
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(2, "width", PropertyValue::Integer(4)),
        style(2, "height", PropertyValue::Integer(1)),
        style(2, "overflow-y", PropertyValue::Text(text("scroll"))),
        Mutation::SetProperty {
            handle: handle(2),
            name: text("offsetRow"),
            value: PropertyValue::Integer(2),
        },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        style(3, "height", PropertyValue::Integer(1)),
        label(4, 3, "0000\n1111\n4444"),
    ];
    scene.push(style(4, "white-space", PropertyValue::Text(text("pre"))));
    let (painted, hit) = painted_and_hit(scene, 4);
    assert_eq!(painted, "9004", "the text shows past the box it is in");
    assert_eq!(hit, painted);
}
