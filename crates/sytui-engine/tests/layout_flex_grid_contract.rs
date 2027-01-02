#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions."
)]

use std::sync::Arc;
use sytui_engine::{
    LayoutAdapter, LayoutAlign, LayoutAutoMargin, LayoutAxis, LayoutDisplay, LayoutGridArea,
    LayoutGridAreas, LayoutGridLine, LayoutGridNamedArea, LayoutGridRepeat, LayoutGridTrack,
    LayoutInset, LayoutLength, LayoutNode, LayoutPosition, LayoutRect, LayoutRequest, LayoutText,
    LayoutTextPolicy, LayoutViewport, LayoutWhiteSpace,
};

fn solve(root: LayoutNode, columns: u32, rows: u32) -> Vec<(u64, LayoutRect)> {
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns, rows }, root))
        .expect("layout solves");
    result.placements.all().iter().map(|p| (p.id, p.rect)).collect()
}

fn rect(x: i32, y: i32, width: u32, height: u32) -> LayoutRect {
    LayoutRect { x, y, width, height }
}

fn boxed(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.width = LayoutLength::fixed(width);
    node.height = LayoutLength::fixed(height);
    node
}

fn row(width: u32, height: u32, children: Vec<LayoutNode>) -> LayoutNode {
    let mut root = boxed(1, width, height);
    root.direction = LayoutAxis::Row;
    root.set_children(children);
    root
}

fn rect_of(rects: &[(u64, LayoutRect)], id: u64) -> LayoutRect {
    rects.iter().find(|(i, _)| *i == id).expect("placement").1
}

#[test]
fn flex_row_places_children_in_order() {
    let r = solve(row(20, 4, vec![boxed(2, 5, 1), boxed(3, 7, 2)]), 20, 4);
    assert_eq!(rect_of(&r, 2), rect(0, 0, 5, 1));
    assert_eq!(rect_of(&r, 3), rect(5, 0, 7, 2));
}

#[test]
fn wrap_breaks_lines_at_the_main_size() {
    let mut root = row(10, 4, vec![boxed(2, 4, 1), boxed(3, 4, 1), boxed(4, 4, 1)]);
    root.wrap = true;
    root.align_content = LayoutAlign::Start;
    let r = solve(root, 10, 4);
    assert_eq!(rect_of(&r, 3), rect(4, 0, 4, 1));
    assert_eq!(rect_of(&r, 4), rect(0, 1, 4, 1));
}

#[test]
fn grow_distributes_free_space_by_weight() {
    let mut a = boxed(2, 4, 1);
    a.flex_grow = 1;
    let mut b = boxed(3, 4, 1);
    b.flex_grow = 3;
    let r = solve(row(20, 2, vec![a, b]), 20, 2);
    assert_eq!(rect_of(&r, 2), rect(0, 0, 7, 1));
    assert_eq!(rect_of(&r, 3), rect(7, 0, 13, 1));
}

#[test]
fn shrink_reduces_basis_sized_items_equally() {
    let mut a = LayoutNode::new(2);
    a.flex_basis = LayoutLength::fixed(8);
    a.height = LayoutLength::fixed(1);
    let mut b = a.clone();
    b.id = 3;
    let r = solve(row(10, 2, vec![a, b]), 10, 2);
    assert_eq!(rect_of(&r, 2).width, 5);
    assert_eq!(rect_of(&r, 3), rect(5, 0, 5, 1));
}

#[test]
fn percent_width_and_gap() {
    let mut a = boxed(2, 1, 1);
    a.width = LayoutLength::percent(5_000);
    let mut root = row(20, 2, vec![a, boxed(3, 4, 1)]);
    root.gap = 2;
    let r = solve(root, 20, 2);
    assert_eq!(rect_of(&r, 2), rect(0, 0, 10, 1));
    assert_eq!(rect_of(&r, 3), rect(12, 0, 4, 1));
}

#[test]
fn negative_and_auto_margins() {
    let mut b = boxed(3, 5, 1);
    b.margin.left = -2;
    let r = solve(row(20, 2, vec![boxed(2, 5, 1), b]), 20, 2);
    assert_eq!(rect_of(&r, 3).x, 3);
    let mut c = boxed(2, 4, 1);
    c.margin_auto = LayoutAutoMargin { left: true, right: true, ..LayoutAutoMargin::default() };
    let r = solve(row(20, 2, vec![c]), 20, 2);
    assert_eq!(rect_of(&r, 2).x, 8);
}

#[test]
fn absolute_insets_and_display_none() {
    let mut abs = boxed(2, 4, 2);
    abs.position = LayoutPosition::Absolute;
    abs.inset.right = LayoutInset::fixed(2);
    abs.inset.bottom = LayoutInset::fixed(1);
    let mut hidden = boxed(3, 5, 1);
    hidden.display = LayoutDisplay::None;
    let r = solve(row(20, 10, vec![abs, hidden, boxed(4, 5, 1)]), 20, 10);
    assert_eq!(rect_of(&r, 2), rect(14, 7, 4, 2));
    assert_eq!(rect_of(&r, 3).width, 0);
    assert_eq!(rect_of(&r, 4).x, 0);
}

#[test]
fn grid_three_columns_with_span_and_gaps() {
    let mut grid = boxed(1, 14, 7);
    grid.display = LayoutDisplay::Grid;
    grid.grid.columns.tracks = vec![LayoutGridTrack::fr(1000); 3];
    grid.grid.rows.tracks = vec![LayoutGridTrack::fixed(2); 2];
    grid.column_gap = 1;
    grid.row_gap = 1;
    let mut a = LayoutNode::new(2);
    a.grid_area =
        LayoutGridArea { column_end: LayoutGridLine::Span(2), ..LayoutGridArea::default() };
    grid.set_children(vec![a, LayoutNode::new(3), LayoutNode::new(4)]);
    let r = solve(grid, 14, 7);
    assert_eq!(rect_of(&r, 2), rect(0, 0, 9, 2));
    assert_eq!(rect_of(&r, 3), rect(10, 0, 4, 2));
    assert_eq!(rect_of(&r, 4), rect(0, 3, 4, 2));
}

#[test]
fn text_policy_controls_wrapping_height() {
    let text = |id, policy| {
        let mut node = LayoutNode::new(id);
        node.text = Some(LayoutText {
            content: Arc::from("aaa bbb ccc ddd"),
            policy,
            size: 1,
            measure: None,
        });
        node
    };
    let wrap = LayoutTextPolicy { white_space: LayoutWhiteSpace::Normal, ..Default::default() };
    let nowrap = LayoutTextPolicy { white_space: LayoutWhiteSpace::NoWrap, ..Default::default() };
    let truncate = LayoutTextPolicy { truncate: true, ..Default::default() };
    let mut root = boxed(1, 10, 10);
    root.set_children(vec![text(2, wrap), text(3, nowrap), text(4, truncate)]);
    let r = solve(root, 10, 10);
    assert_eq!(rect_of(&r, 2).height, 2);
    assert_eq!(rect_of(&r, 3).height, 1);
    assert_eq!(rect_of(&r, 4).height, 1);
}

#[test]
fn grid_areas_named_lines_and_auto_repeat_place_items() {
    let mut grid = boxed(1, 30, 4);
    grid.display = LayoutDisplay::Grid;
    grid.grid.rows.tracks = vec![LayoutGridTrack::fixed(1); 2];
    grid.grid.columns.tracks = vec![LayoutGridTrack::fixed(8)];
    grid.grid.columns.repeat =
        Some(LayoutGridRepeat { start: 0, len: 1, fit: false, names: vec![] });
    grid.grid.areas = LayoutGridAreas {
        named: vec![LayoutGridNamedArea {
            name: "side".into(),
            row_start: 1,
            row_end: 3,
            column_start: 2,
            column_end: 3,
        }],
        rows: 2,
        columns: 2,
    };
    let named = |name: &str| LayoutGridLine::Named(name.into(), 0);
    let mut side = LayoutNode::new(2);
    side.grid_area = LayoutGridArea {
        row_start: named("side"),
        column_start: named("side"),
        row_end: named("side"),
        column_end: named("side"),
    };
    grid.set_children(vec![side, LayoutNode::new(3), LayoutNode::new(4), LayoutNode::new(5)]);
    let r = solve(grid, 30, 4);
    assert_eq!(rect_of(&r, 2), rect(8, 0, 8, 2));
    assert_eq!(rect_of(&r, 3), rect(0, 0, 8, 1));
    assert_eq!(rect_of(&r, 4), rect(16, 0, 8, 1));
    assert_eq!(rect_of(&r, 5), rect(0, 1, 8, 1));
}
