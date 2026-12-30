use crate::LayoutLimits;
use crate::layout_mapping::{LayoutMapper, PaintLengths};
use crate::node::NodeKind;
use sytui_protocol::{BoundedText, HostHandle, NodeGeneration, NodeId, PropertyValue, SessionId};

use super::lowering::border_rects;
use super::model::LengthScale;
use super::validation::{
    STYLE_BORDER_BOTTOM_WIDTH_CLASS, STYLE_BORDER_LEFT_WIDTH_CLASS, STYLE_BORDER_RIGHT_WIDTH_CLASS,
    STYLE_BORDER_TOP_WIDTH, STYLE_BORDER_WIDTH_CLASS, STYLE_PADDING_BOTTOM_CLASS,
    STYLE_PADDING_LEFT_CLASS, STYLE_PADDING_RIGHT_CLASS, STYLE_PADDING_TOP,
    STYLE_PADDING_TOP_CLASS, computed_style,
};
use crate::{
    BorderEdge, LayoutInsets, PaintColor, PaintIR, PaintNode, PaintRect, StackingMetadata,
};

#[test]
fn rich_style_uses_kebab_class_padding_and_inline_native_precedence() {
    let session = SessionId::new(1).expect("session");
    let id = NodeId::new(1).expect("node");
    let generation = NodeGeneration::new(1).expect("generation");
    let mut node = crate::node::RetainedNode::new(
        HostHandle::new(session, id, generation),
        NodeKind::View,
        None,
    );
    node.class_styles.insert(STYLE_PADDING_TOP_CLASS.to_owned(), PropertyValue::Integer(2));
    node.class_styles.insert(STYLE_PADDING_RIGHT_CLASS.to_owned(), PropertyValue::Integer(3));
    node.class_styles.insert(STYLE_PADDING_BOTTOM_CLASS.to_owned(), PropertyValue::Integer(4));
    node.class_styles.insert(STYLE_PADDING_LEFT_CLASS.to_owned(), PropertyValue::Integer(5));
    node.inline_styles.insert(STYLE_PADDING_TOP.to_owned(), PropertyValue::Integer(7));
    node.styles.extend(node.class_styles.clone());
    node.styles.extend(node.inline_styles.clone());

    let style = computed_style(
        &node,
        &crate::LayoutPlacement::default(),
        1,
        PaintColor::default(),
        PaintColor::terminal_default(),
        &PaintLengths::new(
            LayoutMapper::new(LayoutLimits::default()),
            crate::LayoutViewport { columns: 80, rows: 24 },
            None,
            false,
        ),
        &mut None,
    )
    .expect("rich style");
    assert_eq!(style.layout().padding(), LayoutInsets { top: 7, right: 3, bottom: 4, left: 5 });
}

#[test]
fn rich_style_retains_physical_border_widths_and_inline_precedence() {
    let session = SessionId::new(1).expect("session");
    let id = NodeId::new(1).expect("node");
    let generation = NodeGeneration::new(1).expect("generation");
    let mut node = crate::node::RetainedNode::new(
        HostHandle::new(session, id, generation),
        NodeKind::View,
        None,
    );
    node.class_styles.insert(STYLE_BORDER_WIDTH_CLASS.to_owned(), PropertyValue::Integer(1));
    node.class_styles.insert(STYLE_BORDER_RIGHT_WIDTH_CLASS.to_owned(), PropertyValue::Integer(2));
    node.class_styles.insert(STYLE_BORDER_BOTTOM_WIDTH_CLASS.to_owned(), PropertyValue::Integer(3));
    node.class_styles.insert(STYLE_BORDER_LEFT_WIDTH_CLASS.to_owned(), PropertyValue::Integer(4));
    node.inline_styles.insert(STYLE_BORDER_TOP_WIDTH.to_owned(), PropertyValue::Integer(5));
    node.styles.insert(
        "border".to_owned(),
        PropertyValue::Text(
            BoundedText::try_from_str("white", sytui_protocol::MAX_TEXT_BYTES)
                .expect("border color"),
        ),
    );
    node.styles.extend(node.class_styles.clone());
    node.styles.extend(node.inline_styles.clone());

    let style = computed_style(
        &node,
        &crate::LayoutPlacement::default(),
        1,
        PaintColor::default(),
        PaintColor::terminal_default(),
        &PaintLengths::new(
            LayoutMapper::new(LayoutLimits::default()),
            crate::LayoutViewport { columns: 80, rows: 24 },
            None,
            false,
        ),
        &mut None,
    )
    .expect("rich style");
    assert_eq!(
        style.paint().border().widths(),
        LayoutInsets { top: 5, right: 2, bottom: 3, left: 4 }
    );
    // A 16-pixel cell height makes one logical pixel one device pixel.
    assert_eq!(
        border_rects(&style, PaintRect::new(0, 0, 10, 12), LengthScale::new(16)),
        vec![
            (BorderEdge::Top, PaintRect::new(0, 0, 10, 5)),
            (BorderEdge::Bottom, PaintRect::new(0, 9, 10, 3)),
            (BorderEdge::Left, PaintRect::new(0, 5, 4, 4)),
            (BorderEdge::Right, PaintRect::new(8, 5, 2, 4)),
        ]
    );
    // A 32-pixel cell height doubles every edge, clamped to the bounds.
    assert_eq!(
        border_rects(&style, PaintRect::new(0, 0, 20, 24), LengthScale::new(32)),
        vec![
            (BorderEdge::Top, PaintRect::new(0, 0, 20, 10)),
            (BorderEdge::Bottom, PaintRect::new(0, 18, 20, 6)),
            (BorderEdge::Left, PaintRect::new(0, 10, 8, 8)),
            (BorderEdge::Right, PaintRect::new(16, 10, 4, 8)),
        ]
    );
}

#[test]
fn painter_order_puts_a_layers_children_above_base_content_it_follows_in_source() {
    let bounds = PaintRect::new(0, 0, 4, 4);
    let color = PaintColor::rgb(1, 2, 3);
    let stacking = |z_index, order| StackingMetadata::new(z_index, order, false);
    // Source order: layer (0), the layer's own z-index-0 child (1), base (2).
    let paint = PaintIR::from_nodes(vec![
        PaintNode::clip(bounds, vec![PaintNode::rect(bounds, color).with_stacking(stacking(0, 1))])
            .with_stacking(stacking(2, 0)),
        PaintNode::rect(bounds, color).with_stacking(stacking(0, 2)),
    ])
    .expect("paint");
    let order = paint.analyze_stacking().expect("order");

    assert_eq!(order.position_of_source_order(2), Some(0), "base content paints first");
    assert_eq!(
        order.position_of_source_order(1),
        Some(1),
        "the layer's child paints with its layer, after base"
    );
}

#[test]
fn an_outline_paints_over_the_content_of_its_box_and_under_the_next_box() {
    let bounds = PaintRect::new(0, 0, 4, 4);
    let color = PaintColor::rgb(1, 2, 3);
    let of = |order| StackingMetadata::new(0, order, false);
    // Source order: a box (0), its child (1), the outline of the box (2), its sibling (3).
    let paint = PaintIR::from_nodes(vec![
        PaintNode::rect(bounds, color).with_stacking(of(0)),
        PaintNode::rect(bounds, color).with_stacking(of(1)),
        PaintNode::RoundedRect(crate::RoundedRect::new(bounds, 0, color).as_outline())
            .with_stacking(of(0)),
        PaintNode::rect(bounds, color).with_stacking(of(2)),
    ])
    .expect("paint");
    let order = paint.analyze_stacking().expect("order");
    let painted: Vec<usize> = order.entries().iter().map(|entry| entry.source_order).collect();
    assert_eq!(painted, [0, 1, 2, 3]);
}
