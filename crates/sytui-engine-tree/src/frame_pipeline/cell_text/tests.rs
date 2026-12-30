use super::*;

#[test]
fn overlays_without_a_raised_plane_stay_popovers_and_raised_ones_order_above() {
    assert_eq!(overlay_visual_layer(i32::MIN), VisualLayer::Popover);
    assert_eq!(overlay_visual_layer(0), VisualLayer::Popover);
    assert_eq!(overlay_visual_layer(1), VisualLayer::Popover);
    assert_eq!(overlay_visual_layer(2), VisualLayer::Modal);
    assert_eq!(overlay_visual_layer(3), VisualLayer::System);
}

#[test]
fn a_masked_field_lays_out_bullets_and_places_the_caret_between_them() {
    use sytui_protocol::{
        BoundedText, HostHandle, NodeGeneration, NodeId, PropertyValue, SessionId,
    };

    let text =
        |value: &str| PropertyValue::Text(BoundedText::try_from_str(value, 64).expect("bounded"));
    let handle = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(1).expect("id"),
        NodeGeneration::new(1).expect("generation"),
    );
    let mut node = crate::node::RetainedNode::new(handle, NodeKind::Text, Some("hé1".into()));
    node.properties.insert("value".into(), text("hé1"));
    node.properties.insert("inputMask".into(), PropertyValue::Bool(true));
    node.properties.insert("inputFocused".into(), PropertyValue::Bool(true));
    node.properties.insert("inputCursor".into(), PropertyValue::Integer(3));
    node.remask();

    let shown = text_for_node(&node).expect("text");
    assert_eq!(shown, "•••");
    let options = input::input_layout_options(&node, shown, shown.len()).expect("options");
    assert!(format!("{:?}", options.cursor).contains("offset: 6,"), "after two characters");

    // Empty, the field shows its placeholder as written.
    node.properties.insert("value".into(), text(""));
    node.text = Some("Password".into());
    node.remask();
    assert_eq!(text_for_node(&node), Some("Password"));
}

#[test]
fn the_caret_takes_the_colour_of_the_nearest_element_that_names_one() {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    let bounded = |value: &str| BoundedText::try_from_str(value, 64).expect("bounded");
    let handle = |id| {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(id).expect("id"),
            NodeGeneration::new(1).expect("generation"),
        )
    };
    let colour = |id, value: &str| Mutation::SetStyle {
        handle: handle(id),
        name: bounded("caret-color"),
        value: PropertyValue::Text(bounded(value)),
    };
    let property =
        |name: &str, value| Mutation::SetProperty { handle: handle(3), name: bounded(name), value };
    let mut engine = crate::Engine::new();
    let mut caret = |mutations: Vec<Mutation>| {
        engine
            .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
            .expect("applies");
        engine.layout(crate::LayoutViewport { columns: 20, rows: 4 }).expect("layout");
        let frame = engine.commit_frame(20).expect("frame");
        frame.composite().cursor().expect("caret").color()
    };
    let commit = |id| Mutation::Commit { transaction: TransactionId::new(id).expect("id") };

    // The class of a field is on the box drawn around its text.
    let authored = caret(vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("a") },
        Mutation::Append { parent: handle(2), child: handle(3) },
        property("value", PropertyValue::Text(bounded("a"))),
        property("inputFocused", PropertyValue::Bool(true)),
        property("inputCursor", PropertyValue::Integer(1)),
        colour(2, "truecolor:ff0000"),
        commit(1),
    ]);
    assert_eq!(authored, Some([255, 0, 0]));
    assert_eq!(caret(vec![colour(2, "truecolor:00ff00"), commit(2)]), Some([0, 255, 0]));
    assert_eq!(caret(vec![colour(3, "truecolor:0000ff"), commit(3)]), Some([0, 0, 255]));
}
