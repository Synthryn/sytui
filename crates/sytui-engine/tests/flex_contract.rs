#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, LayoutAdapter, LayoutAlign, LayoutAxis, LayoutLength, LayoutNode, LayoutRect,
    LayoutRequest, LayoutViewport,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};

fn placement(result: &sytui_engine::LayoutResult, id: u64) -> sytui_engine::LayoutPlacement {
    result
        .placements
        .iter()
        .find(|candidate| candidate.id == id)
        .copied()
        .expect("flex fixture placement")
}

fn row_root(width: u32, height: u32, children: Vec<LayoutNode>) -> LayoutNode {
    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.width = LayoutLength::fixed(width);
    root.height = LayoutLength::fixed(height);
    root.children = children;
    root
}

#[test]
fn wrapped_rows_form_bounded_lines_in_source_order() {
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(3);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::fixed(3);
    second.height = LayoutLength::fixed(1);
    let mut third = LayoutNode::new(4);
    third.width = LayoutLength::fixed(3);
    third.height = LayoutLength::fixed(1);

    let mut root = row_root(6, 4, vec![first, second, third]);
    root.wrap = true;
    root.row_gap = 1;
    root.align_content = LayoutAlign::Start;

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 4 }, root))
        .expect("wrapped rows solve");

    assert_eq!(placement(&result, 2).rect, LayoutRect { x: 0, y: 0, width: 3, height: 1 });
    assert_eq!(placement(&result, 3).rect, LayoutRect { x: 3, y: 0, width: 3, height: 1 });
    assert_eq!(placement(&result, 4).rect, LayoutRect { x: 0, y: 2, width: 3, height: 1 });
}

#[test]
fn explicit_zero_axis_gaps_override_shorthand_in_wrapped_rows() {
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(4);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::fixed(4);
    second.height = LayoutLength::fixed(1);
    let mut third = LayoutNode::new(4);
    third.width = LayoutLength::fixed(4);
    third.height = LayoutLength::fixed(1);

    let mut root = row_root(8, 2, vec![first, second, third]);
    root.wrap = true;
    root.gap = 2;
    root.set_row_gap(0);
    root.set_column_gap(0);
    root.align_content = LayoutAlign::Start;

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 8, rows: 2 }, root))
        .expect("explicit zero gaps solve");

    assert_eq!(placement(&result, 3).rect, LayoutRect { x: 4, y: 0, width: 4, height: 1 });
    assert_eq!(placement(&result, 4).rect, LayoutRect { x: 0, y: 1, width: 4, height: 1 });
}

#[test]
fn wrapped_lines_apply_cross_alignment_and_reverse() {
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(4);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::fixed(4);
    second.height = LayoutLength::fixed(2);

    let mut root = row_root(4, 8, vec![first, second]);
    root.wrap = true;
    root.wrap_reverse = true;
    root.align_content = LayoutAlign::Center;
    root.row_gap = 1;

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 8 }, root))
        .expect("reverse wrapped rows solve");

    assert_eq!(placement(&result, 2).rect.y, 5);
    assert_eq!(placement(&result, 3).rect.y, 2);
}

#[test]
fn explicit_basis_grow_and_shrink_are_independent() {
    let mut grow_a = LayoutNode::new(2);
    grow_a.flex_basis = LayoutLength::fixed(2);
    grow_a.flex_grow = 1;
    grow_a.height = LayoutLength::fixed(1);
    let mut grow_b = LayoutNode::new(3);
    grow_b.flex_basis = LayoutLength::fixed(4);
    grow_b.flex_grow = 3;
    grow_b.height = LayoutLength::fixed(1);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 10, rows: 1 },
            row_root(10, 1, vec![grow_a, grow_b]),
        ))
        .expect("independent grow solve");
    assert_eq!(placement(&result, 2).rect.width, 3);
    assert_eq!(placement(&result, 3).rect, LayoutRect { x: 3, y: 0, width: 7, height: 1 });

    let mut shrink_a = LayoutNode::new(4);
    shrink_a.flex_basis = LayoutLength::fixed(8);
    shrink_a.flex_shrink = 1;
    shrink_a.height = LayoutLength::fixed(1);
    let mut shrink_b = LayoutNode::new(5);
    shrink_b.flex_basis = LayoutLength::fixed(8);
    shrink_b.flex_shrink = 2;
    shrink_b.height = LayoutLength::fixed(1);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 10, rows: 1 },
            row_root(10, 1, vec![shrink_a, shrink_b]),
        ))
        .expect("independent shrink solve");
    assert_eq!(placement(&result, 4).rect.width, 6);
    assert_eq!(placement(&result, 5).rect, LayoutRect { x: 6, y: 0, width: 4, height: 1 });
}

#[test]
fn canonical_flex_styles_lower_without_frontend_layout_logic() {
    fn handle(id: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(id).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }
    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetStyle {
                handle: root,
                name: text("flex-direction"),
                value: PropertyValue::Text(text("row-reverse")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("flex-wrap"),
                value: PropertyValue::Text(text("wrap")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("align-content"),
                value: PropertyValue::Text(text("space-between")),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("flex-basis"),
                value: PropertyValue::Text(text("cells:2")),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("flex-grow"),
                value: PropertyValue::Integer(1),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("styles apply");
    let request =
        engine.layout_request(LayoutViewport { columns: 8, rows: 4 }).expect("styles lower");
    let retained = &request.root.children[0];
    assert_eq!(retained.direction, LayoutAxis::Row);
    assert!(retained.reverse);
    assert!(retained.wrap);
    assert_eq!(retained.align_content, LayoutAlign::SpaceBetween);
    assert_eq!(retained.children[0].flex_basis, LayoutLength::fixed(2));
    assert_eq!(retained.children[0].flex_grow, 1);
}

fn justify_request(justify: sytui_engine::LayoutJustify, reverse: bool) -> LayoutRequest {
    let width = if matches!(justify, sytui_engine::LayoutJustify::SpaceEvenly) { 12 } else { 14 };
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(2);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::fixed(2);
    second.height = LayoutLength::fixed(1);
    let mut root = row_root(width, 1, vec![first, second]);
    root.wrap = true;
    root.gap = 2;
    root.justify = justify;
    root.reverse = reverse;
    root.align_content = LayoutAlign::Start;
    LayoutRequest::new(LayoutViewport { columns: width, rows: 1 }, root)
}

#[test]
fn wrapped_justification_accounts_for_fixed_gap_once_and_mirrors_reverse() {
    let cases = [
        (sytui_engine::LayoutJustify::Start, 0, 4),
        (sytui_engine::LayoutJustify::Center, 4, 8),
        (sytui_engine::LayoutJustify::End, 8, 12),
        (sytui_engine::LayoutJustify::SpaceBetween, 0, 12),
        (sytui_engine::LayoutJustify::SpaceAround, 2, 10),
        (sytui_engine::LayoutJustify::SpaceEvenly, 2, 8),
    ];
    for (justify, first_x, second_x) in cases {
        let width =
            if matches!(justify, sytui_engine::LayoutJustify::SpaceEvenly) { 12 } else { 14 };
        let normal = LayoutAdapter::new()
            .solve(&justify_request(justify, false))
            .expect("wrapped justification");
        assert_eq!(placement(&normal, 2).rect.x, first_x);
        assert_eq!(placement(&normal, 3).rect.x, second_x);

        let reverse = LayoutAdapter::new()
            .solve(&justify_request(justify, true))
            .expect("reverse wrapped justification");
        assert_eq!(placement(&reverse, 2).rect.x, width - first_x - 2);
        assert_eq!(placement(&reverse, 3).rect.x, width - second_x - 2);
    }
}

#[test]
fn wrapped_auto_cross_sizes_are_clamped_before_line_alignment() {
    for align in [LayoutAlign::Start, LayoutAlign::Center, LayoutAlign::End, LayoutAlign::Stretch] {
        let mut first = LayoutNode::new(2);
        first.width = LayoutLength::fixed(4);
        first.height = LayoutLength::auto();
        first.intrinsic = Some(sytui_engine::LayoutSize { width: 4, height: 4 });
        first.min_height = Some(2);
        first.max_height = Some(3);
        let mut second = LayoutNode::new(3);
        second.width = LayoutLength::fixed(4);
        second.height = LayoutLength::fixed(1);

        let mut root = row_root(4, 8, vec![first, second]);
        root.wrap = true;
        root.row_gap = 1;
        root.align = align;
        root.align_content = LayoutAlign::Start;
        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 8 }, root))
            .expect("clamped cross-size fixture");
        assert_eq!(placement(&result, 2).rect.height, 3);
        assert_eq!(placement(&result, 3).rect.y, 4);
    }
}

#[test]
fn padded_parent_remeasures_wrapped_intrinsic_size_under_content_constraints() {
    let mut first = LayoutNode::new(3);
    first.width = LayoutLength::fixed(3);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(4);
    second.width = LayoutLength::fixed(3);
    second.height = LayoutLength::fixed(1);

    let mut wrapped = LayoutNode::new(2);
    wrapped.direction = LayoutAxis::Row;
    wrapped.wrap = true;
    wrapped.width = LayoutLength::auto();
    wrapped.height = LayoutLength::auto();
    wrapped.children = vec![first, second];

    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Column;
    root.width = LayoutLength::fixed(6);
    root.height = LayoutLength::fixed(6);
    root.padding = sytui_engine::LayoutInsets { top: 0, right: 1, bottom: 0, left: 1 };
    root.children = vec![wrapped];

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 6 }, root))
        .expect("padded wrapped intrinsic fixture");
    assert_eq!(placement(&result, 2).rect, LayoutRect { x: 1, y: 0, width: 4, height: 2 });
    assert_eq!(placement(&result, 4).rect.y, 1);
}
