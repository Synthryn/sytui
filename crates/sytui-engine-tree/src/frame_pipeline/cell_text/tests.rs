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
