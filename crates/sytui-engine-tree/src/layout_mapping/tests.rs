use std::collections::BTreeMap;

use crate::node::RetainedNode;
use crate::tree::EngineState;
use crate::{
    LayoutAxis, LayoutInset, LayoutLength, LayoutLimits, LayoutNode, LayoutOverflow,
    LayoutPosition, LayoutViewport,
};
use sytui_protocol::{BoundedText, HostHandle, NodeGeneration, NodeId, PropertyValue, SessionId};

use super::input::{
    STYLE_BORDER_BOTTOM_WIDTH, STYLE_BORDER_LEFT_WIDTH, STYLE_BORDER_RIGHT_WIDTH,
    STYLE_BORDER_TOP_WIDTH, STYLE_BORDER_WIDTH, STYLE_BOTTOM, STYLE_DIRECTION, STYLE_GAP,
    STYLE_HEIGHT, STYLE_INSET, STYLE_INSET_BLOCK, STYLE_INSET_INLINE, STYLE_LEFT, STYLE_OVERFLOW,
    STYLE_OVERFLOW_X, STYLE_PADDING, STYLE_PADDING_BOTTOM, STYLE_PADDING_LEFT, STYLE_PADDING_RIGHT,
    STYLE_POSITION, STYLE_WIDTH, segmented_text_cells, text_cells,
};
use super::{LayoutMapper, LayoutMappingErrorKind, SYNTHETIC_LAYOUT_ROOT_ID};

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
            .expect("bounded style text"),
    )
}

fn mapper() -> LayoutMapper {
    LayoutMapper::new(LayoutLimits::new(32, 8, 20).expect("bounded mapping limits"))
}

#[test]
fn maps_canonical_style_values_without_float_conversion() {
    let styles = BTreeMap::from([
        (String::from(STYLE_DIRECTION), text("row")),
        (String::from(STYLE_WIDTH), text("percent:10000")),
        (String::from(STYLE_HEIGHT), text("fraction:3")),
        (String::from(STYLE_GAP), PropertyValue::Integer(2)),
        (String::from(STYLE_OVERFLOW), text("clip")),
    ]);
    let mut node = LayoutNode::new(2);
    mapper()
        .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
        .expect("canonical styles map");
    assert_eq!(node.direction, LayoutAxis::Row);
    assert_eq!(node.width, LayoutLength::percent(10_000));
    assert_eq!(node.height, LayoutLength::percent(10_000));
    assert_eq!(node.gap, 2);
    assert_eq!(node.overflow, LayoutOverflow::Clip);
}

#[test]
fn maps_hidden_and_axis_overflow_with_shorthand_fallback() {
    let styles = BTreeMap::from([
        (String::from(STYLE_OVERFLOW), text("scroll")),
        (String::from(STYLE_OVERFLOW_X), text("hidden")),
    ]);
    let mut node = LayoutNode::new(2);
    mapper()
        .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
        .expect("axis overflow styles map");
    assert_eq!(node.overflow, LayoutOverflow::Scroll);
    assert_eq!(node.overflow_x, Some(LayoutOverflow::Hidden));
    assert_eq!(node.overflow_y, None);

    let hidden = BTreeMap::from([(String::from(STYLE_OVERFLOW), text("hidden"))]);
    mapper()
        .map_styles_for_parent(&hidden, &mut node, LayoutAxis::Row)
        .expect("hidden overflow maps");
    assert_eq!(node.overflow, LayoutOverflow::Hidden);
    assert_eq!(node.overflow_x, None);
    assert_eq!(node.overflow_y, None);
}

#[test]
fn maps_padding_edges_without_collapsing_to_uniform_padding() {
    let styles = BTreeMap::from([
        (String::from(STYLE_PADDING), PropertyValue::Integer(1)),
        (String::from("paddingTop"), PropertyValue::Integer(2)),
        (String::from(STYLE_PADDING_RIGHT), PropertyValue::Integer(3)),
        (String::from(STYLE_PADDING_BOTTOM), PropertyValue::Integer(4)),
        (String::from(STYLE_PADDING_LEFT), PropertyValue::Integer(5)),
    ]);
    let mut node = LayoutNode::new(2);
    mapper()
        .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
        .expect("padding edge styles map");
    assert_eq!(node.padding.top, 2);
    assert_eq!(node.padding.right, 3);
    assert_eq!(node.padding.bottom, 4);
    assert_eq!(node.padding.left, 5);
}

#[test]
fn maps_border_edges_without_rejecting_native_paint_widths() {
    let styles = BTreeMap::from([
        (String::from(STYLE_BORDER_WIDTH), PropertyValue::Integer(1)),
        (String::from(STYLE_BORDER_TOP_WIDTH), PropertyValue::Integer(2)),
        (String::from(STYLE_BORDER_RIGHT_WIDTH), PropertyValue::Integer(3)),
        (String::from(STYLE_BORDER_BOTTOM_WIDTH), PropertyValue::Integer(4)),
        (String::from(STYLE_BORDER_LEFT_WIDTH), PropertyValue::Integer(5)),
    ]);
    let mut node = LayoutNode::new(2);
    mapper()
        .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
        .expect("border edge styles map");
    assert_eq!(node.border.top, 2);
    assert_eq!(node.border.right, 3);
    assert_eq!(node.border.bottom, 4);
    assert_eq!(node.border.left, 5);
}

#[test]
fn maps_position_and_typed_inset_values() {
    let styles = BTreeMap::from([
        (String::from(STYLE_DIRECTION), text("row")),
        (String::from(STYLE_POSITION), text("absolute")),
        (String::from(STYLE_INSET), text("percent:2500")),
        (String::from(STYLE_INSET_INLINE), text("percent:3000")),
        (String::from(STYLE_INSET_BLOCK), text("percent:4000")),
        (String::from(STYLE_LEFT), text("cells:1")),
        (String::from(STYLE_BOTTOM), text("cells:2")),
    ]);
    let mut node = LayoutNode::new(2);
    mapper()
        .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
        .expect("positioning styles map");
    assert_eq!(node.position, LayoutPosition::Absolute);
    assert_eq!(node.direction, LayoutAxis::Row);
    assert_eq!(node.inset.left, LayoutInset::Fixed(1));
    assert_eq!(node.inset.right, LayoutInset::Percent(3_000));
    assert_eq!(node.inset.top, LayoutInset::Percent(4_000));
    assert_eq!(node.inset.bottom, LayoutInset::Fixed(2));
}

#[test]
fn maps_display_and_rejects_unsupported_display_values() {
    let styles = BTreeMap::from([(String::from("display"), text("grid"))]);
    let mut node = LayoutNode::new(2);
    mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).expect("grid display maps");
    assert_eq!(node.display, crate::LayoutDisplay::Grid);
    let styles = BTreeMap::from([(String::from("display"), text("inline"))]);
    mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).expect("inline maps");
    assert_eq!(node.display, crate::LayoutDisplay::Inline);
    let styles = BTreeMap::from([(String::from("display"), text("contents"))]);
    assert_eq!(
        mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).unwrap_err().kind,
        LayoutMappingErrorKind::InvalidInput
    );
}

#[test]
fn maps_negative_insets_and_rejects_flex_positioning_insets() {
    let mut node = LayoutNode::new(2);
    let negative = BTreeMap::from([(String::from(STYLE_LEFT), PropertyValue::Integer(-1))]);
    mapper()
        .map_styles_for_parent(&negative, &mut node, LayoutAxis::Row)
        .expect("negative offsets are valid CSS insets");
    assert_eq!(node.inset.left, LayoutInset::Signed(-1));
    let flex = BTreeMap::from([(String::from(STYLE_LEFT), text("fraction:1"))]);
    assert_eq!(
        mapper().map_styles_for_parent(&flex, &mut node, LayoutAxis::Row).unwrap_err().kind,
        LayoutMappingErrorKind::InvalidInput
    );
}

#[test]
fn rejects_unknown_keys_and_malformed_typed_values() {
    let unknown = BTreeMap::from([(String::from("zoom"), PropertyValue::Integer(1))]);
    let malformed = BTreeMap::from([(
        String::from(STYLE_WIDTH),
        PropertyValue::Bytes(
            sytui_protocol::BoundedBytes::try_from_slice(&[1], sytui_protocol::MAX_TEXT_BYTES)
                .expect("bounded bytes"),
        ),
    )]);
    let mut node = LayoutNode::new(2);
    assert_eq!(
        mapper().map_styles_for_parent(&unknown, &mut node, LayoutAxis::Row).unwrap_err().kind,
        LayoutMappingErrorKind::InvalidInput
    );
    assert_eq!(
        mapper().map_styles_for_parent(&malformed, &mut node, LayoutAxis::Row).unwrap_err().kind,
        LayoutMappingErrorKind::InvalidInput
    );
}

#[test]
fn rejects_an_out_of_bounds_percentage_and_cuts_a_length_to_the_largest_dimension() {
    let styles = BTreeMap::from([(String::from(STYLE_WIDTH), text("percent:100001"))]);
    let mut node = LayoutNode::new(2);
    assert_eq!(
        mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).unwrap_err().kind,
        LayoutMappingErrorKind::LimitExceeded
    );

    // The mapper admits dimensions up to 20.
    for (authored, mapped) in [(20, 20), (21, 20), (i64::from(u32::MAX), 20)] {
        let styles = BTreeMap::from([(String::from(STYLE_GAP), PropertyValue::Integer(authored))]);
        let mut node = LayoutNode::new(2);
        mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).expect("maps");
        assert_eq!(node.gap, mapped, "gap {authored}");
    }
    for refused in [-1, i64::from(u32::MAX) + 1] {
        let styles = BTreeMap::from([(String::from(STYLE_GAP), PropertyValue::Integer(refused))]);
        assert_eq!(
            mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::InvalidInput,
            "gap {refused}"
        );
    }
}

#[test]
fn a_mapped_state_hangs_its_roots_under_a_synthetic_root() {
    let session = SessionId::new(1).expect("session");
    let generation = NodeGeneration::new(1).expect("generation");
    let root_id = NodeId::new(1).expect("root");
    let root = RetainedNode::new(
        HostHandle::new(session, root_id, generation),
        crate::NodeKind::Root,
        None,
    );
    let mut state = EngineState::default();
    state.nodes.insert(root_id, std::sync::Arc::new(root));
    state.roots.push(root_id);
    let mapped = mapper()
        .map_state(&state, &BTreeMap::new(), LayoutViewport { columns: 20, rows: 8 })
        .expect("root maps");
    assert_eq!(mapped.id, SYNTHETIC_LAYOUT_ROOT_ID);
    assert_eq!(mapped.direction, LayoutAxis::Row);
    assert_eq!(mapped.children.len(), 1);
    assert_eq!(mapped.children[0].id, 1);
}

#[test]
fn printable_ascii_measures_like_its_grapheme_segmentation() {
    let every_printable: String = (0x20_u8..0x7f).map(char::from).collect();
    let samples = [
        every_printable.clone(),
        every_printable.repeat(7),
        String::from(" "),
        String::from("x"),
        String::from("trailing space "),
    ];
    for sample in &samples {
        assert_eq!(text_cells(sample).expect("fast"), segmented_text_cells(sample).expect("slow"));
    }
    for byte in 0x20_u8..0x7f {
        let one = char::from(byte).to_string();
        assert_eq!(text_cells(&one).expect("fast"), (1, 1), "{one:?}");
    }
    // Anything that is not plain printable ASCII keeps the grapheme-aware result.
    assert_eq!(text_cells("a\nbc").expect("lines"), (2, 2));
    assert_eq!(text_cells("a\tb").expect("tab"), segmented_text_cells("a\tb").expect("slow"));
    assert_eq!(text_cells("界e\u{301}").expect("wide"), (3, 1));
}

#[test]
fn remembered_non_ascii_measurements_stay_exact_past_the_memo_bound() {
    // More distinct strings than the memo holds, each measured twice: the second
    // pass mixes surviving and evicted entries and must agree with fresh segmentation.
    let samples: Vec<String> = (0..5_000).map(|index| format!("界 caf\u{e9} {index}\n•")).collect();
    for pass in 0..2 {
        for sample in &samples {
            assert_eq!(
                text_cells(sample).expect("memoized"),
                segmented_text_cells(sample).expect("fresh"),
                "pass {pass}: {sample:?}"
            );
        }
    }
}

#[test]
fn percentage_bounds_map_to_basis_points_instead_of_cells() {
    // `max-w-full` and `style={{ maxWidth: '100%' }}` reach the engine as `full` / a pure percent sum.
    for (value, points) in [("full", 10_000), ("sum(0,50,0,0,0,0)", 5_000)] {
        let styles = BTreeMap::from([(String::from("maxWidth"), text(value))]);
        let mut node = LayoutNode::new(2);
        mapper()
            .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
            .expect("percentage bound maps");
        assert_eq!(node.percent_bounds.max_width, Some(points), "{value}");
        assert_eq!(node.max_width, None, "{value}");
    }
    let fixed = BTreeMap::from([(String::from("maxWidth"), PropertyValue::Integer(12))]);
    let mut node = LayoutNode::new(2);
    mapper().map_styles_for_parent(&fixed, &mut node, LayoutAxis::Row).expect("cell bound maps");
    assert_eq!((node.max_width, node.percent_bounds.max_width), (Some(12), None));
}

fn overlay_root_align(align_items: Option<&str>) -> crate::LayoutAlign {
    let session = SessionId::new(1).expect("session");
    let generation = NodeGeneration::new(1).expect("generation");
    let (root_id, overlay_id) = (NodeId::new(1).expect("root"), NodeId::new(2).expect("overlay"));
    let mut root = RetainedNode::new(
        HostHandle::new(session, root_id, generation),
        crate::NodeKind::Root,
        None,
    );
    root.children.push(overlay_id);
    let mut overlay = RetainedNode::new(
        HostHandle::new(session, overlay_id, generation),
        crate::NodeKind::View,
        None,
    );
    overlay.parent = Some(root_id);
    overlay.properties.insert(String::from("overlay"), PropertyValue::Bool(true));
    if let Some(value) = align_items {
        overlay.styles.insert(String::from("align-items"), text(value));
    }
    let mut state = EngineState::default();
    state.nodes.insert(root_id, std::sync::Arc::new(root));
    state.nodes.insert(overlay_id, std::sync::Arc::new(overlay));
    state.roots.push(root_id);
    let mapped = mapper()
        .map_state(&state, &BTreeMap::new(), LayoutViewport { columns: 20, rows: 8 })
        .expect("overlay maps");
    mapped.children[0].children[0].align
}

#[test]
fn overlay_root_packs_at_the_start_unless_it_authors_align_items() {
    assert_eq!(overlay_root_align(None), crate::LayoutAlign::Start);
    assert_eq!(overlay_root_align(Some("center")), crate::LayoutAlign::Center);
}

#[test]
fn text_longer_than_the_layout_limit_is_cut_to_it_instead_of_refusing_the_frame() {
    let session = SessionId::new(1).expect("session");
    let generation = NodeGeneration::new(1).expect("generation");
    let root_id = NodeId::new(1).expect("root");
    let text_id = NodeId::new(2).expect("text");
    let mut root = RetainedNode::new(
        HostHandle::new(session, root_id, generation),
        crate::NodeKind::Root,
        None,
    );
    root.children.push(text_id);
    let mut text = RetainedNode::new(
        HostHandle::new(session, text_id, generation),
        crate::NodeKind::Text,
        // A paste larger than the widest box layout can describe.
        Some("x".repeat(50_000)),
    );
    text.parent = Some(root_id);
    let mut state = EngineState::default();
    state.nodes.insert(root_id, std::sync::Arc::new(root));
    state.nodes.insert(text_id, std::sync::Arc::new(text));
    state.roots.push(root_id);
    let mapped = mapper()
        .map_state(&state, &BTreeMap::new(), LayoutViewport { columns: 20, rows: 8 })
        .expect("the frame is still laid out");
    assert_eq!(mapped.children[0].children.len(), 1);
}
