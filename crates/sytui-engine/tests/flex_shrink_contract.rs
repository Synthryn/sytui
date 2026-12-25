#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    LayoutAdapter, LayoutAxis, LayoutLength, LayoutNode, LayoutOverflow, LayoutRect, LayoutRequest,
    LayoutSize, LayoutViewport,
};

fn rect(result: &sytui_engine::LayoutResult, id: u64) -> LayoutRect {
    result
        .placements
        .iter()
        .find(|candidate| candidate.id == id)
        .map(|placement| placement.rect)
        .expect("flex shrink fixture placement")
}

fn container(
    direction: LayoutAxis,
    width: u32,
    height: u32,
    children: Vec<LayoutNode>,
) -> LayoutNode {
    let mut root = LayoutNode::new(1);
    root.direction = direction;
    root.width = LayoutLength::fixed(width);
    root.height = LayoutLength::fixed(height);
    root.set_children(children);
    root
}

fn solve(root: LayoutNode) -> sytui_engine::LayoutResult {
    let viewport = LayoutViewport {
        columns: match root.width {
            LayoutLength::Fixed(columns) => columns,
            _ => 80,
        },
        rows: match root.height {
            LayoutLength::Fixed(rows) => rows,
            _ => 24,
        },
    };
    LayoutAdapter::new().solve(&LayoutRequest::new(viewport, root)).expect("flex shrink solve")
}

/// A leaf whose content measures `width` x `height` cells.
fn leaf(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.intrinsic = Some(LayoutSize { width, height });
    node
}

fn fixed_height(mut node: LayoutNode, rows: u32) -> LayoutNode {
    node.height = LayoutLength::fixed(rows);
    node
}

fn fixed_width(mut node: LayoutNode, columns: u32) -> LayoutNode {
    node.width = LayoutLength::fixed(columns);
    node
}

/// An `auto`-sized item whose flex base size is `columns`.
fn basis_width(mut node: LayoutNode, columns: u32) -> LayoutNode {
    node.flex_basis = LayoutLength::fixed(columns);
    node
}

#[test]
fn fixed_marker_keeps_its_row_and_the_full_height_child_gives_way() {
    // A one-row marker beside 40 rows of text at 100% height: the percentage is flexible, so
    // the single overflowing row comes off the content.
    let marker = fixed_height(leaf(2, 4, 1), 1);
    let mut content = leaf(3, 8, 40);
    content.height = LayoutLength::percent(10_000);
    let result = solve(container(LayoutAxis::Column, 8, 10, vec![marker, content]));
    assert_eq!(rect(&result, 2), LayoutRect { x: 0, y: 0, width: 8, height: 1 });
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 1, width: 8, height: 9 });
}

#[test]
fn fixed_sibling_after_the_full_height_child_keeps_its_row() {
    let mut content = leaf(2, 8, 40);
    content.height = LayoutLength::percent(10_000);
    let marker = fixed_height(leaf(3, 4, 1), 1);
    let result = solve(container(LayoutAxis::Column, 8, 10, vec![content, marker]));
    assert_eq!(rect(&result, 2), LayoutRect { x: 0, y: 0, width: 8, height: 9 });
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 9, width: 8, height: 1 });
}

#[test]
fn siblings_on_both_sides_keep_their_rows() {
    let header = fixed_height(leaf(2, 4, 2), 2);
    let mut content = leaf(3, 8, 40);
    content.height = LayoutLength::percent(10_000);
    let footer = fixed_height(leaf(4, 4, 1), 1);
    let result = solve(container(LayoutAxis::Column, 8, 10, vec![header, content, footer]));
    assert_eq!(rect(&result, 2).height, 2);
    assert_eq!((rect(&result, 3).y, rect(&result, 3).height), (2, 7));
    assert_eq!((rect(&result, 4).y, rect(&result, 4).height), (9, 1));
}

#[test]
fn shrink_is_proportional_to_flex_shrink_times_base_size() {
    // Base 8 and 4, shrink 1 and 1, container 6: overflow 6, weights 8:4.
    // 8 - 6*8/12 = 4; 4 - 6*4/12 = 2.
    let result = solve(container(
        LayoutAxis::Row,
        6,
        1,
        vec![basis_width(leaf(2, 0, 1), 8), basis_width(leaf(3, 0, 1), 4)],
    ));
    assert_eq!(rect(&result, 2), LayoutRect { x: 0, y: 0, width: 4, height: 1 });
    assert_eq!(rect(&result, 3), LayoutRect { x: 4, y: 0, width: 2, height: 1 });
}

#[test]
fn automatic_minimum_freezes_an_item_at_its_content_size() {
    // A has base 8 and 6 cells of content, B base 8 and none; container 10.
    // Equal weights would give A 5, below its content minimum 6, so A is
    // frozen at 6 and B takes the rest: 4.
    let result = solve(container(
        LayoutAxis::Row,
        10,
        1,
        vec![basis_width(leaf(2, 6, 1), 8), basis_width(leaf(3, 0, 1), 8)],
    ));
    assert_eq!(rect(&result, 2).width, 6);
    assert_eq!(rect(&result, 3), LayoutRect { x: 6, y: 0, width: 4, height: 1 });
}

#[test]
fn content_sized_items_never_shrink_below_their_content() {
    let result = solve(container(LayoutAxis::Row, 10, 1, vec![leaf(2, 7, 1), leaf(3, 7, 1)]));
    assert_eq!(rect(&result, 2).width, 7);
    assert_eq!(rect(&result, 3), LayoutRect { x: 7, y: 0, width: 7, height: 1 });
}

#[test]
fn fixed_sizes_shrink_to_their_content_unless_shrinking_is_off() {
    // CSS Flexbox 4.5: a fixed width is a cap on the automatic minimum, not the minimum itself.
    let shrunk = solve(container(
        LayoutAxis::Row,
        10,
        1,
        vec![fixed_width(leaf(2, 0, 1), 8), fixed_width(leaf(3, 0, 1), 8)],
    ));
    assert_eq!(rect(&shrunk, 2).width, 5);
    assert_eq!(rect(&shrunk, 3), LayoutRect { x: 5, y: 0, width: 5, height: 1 });

    // Content holds the item open: six cells of it leave four for the empty sibling.
    let held = solve(container(
        LayoutAxis::Row,
        10,
        1,
        vec![fixed_width(leaf(2, 6, 1), 8), fixed_width(leaf(3, 0, 1), 8)],
    ));
    assert_eq!(rect(&held, 2).width, 6);
    assert_eq!(rect(&held, 3), LayoutRect { x: 6, y: 0, width: 4, height: 1 });

    let mut rigid = fixed_width(leaf(2, 0, 1), 8);
    rigid.flex_shrink = 0;
    let kept = solve(container(LayoutAxis::Row, 10, 1, vec![rigid, fixed_width(leaf(3, 0, 1), 8)]));
    assert_eq!(rect(&kept, 2).width, 8);

    let mut shrinkable = fixed_width(leaf(2, 0, 1), 8);
    shrinkable.min_width = Some(1);
    let result =
        solve(container(LayoutAxis::Row, 10, 1, vec![shrinkable, basis_width(leaf(3, 0, 1), 8)]));
    assert_eq!(rect(&result, 2).width, 5);
    assert_eq!(rect(&result, 3), LayoutRect { x: 5, y: 0, width: 5, height: 1 });
}

#[test]
fn flex_shrink_zero_keeps_the_base_size() {
    let mut rigid = basis_width(leaf(2, 0, 1), 8);
    rigid.flex_shrink = 0;
    let result =
        solve(container(LayoutAxis::Row, 10, 1, vec![rigid, basis_width(leaf(3, 0, 1), 8)]));
    assert_eq!(rect(&result, 2).width, 8);
    assert_eq!(rect(&result, 3), LayoutRect { x: 8, y: 0, width: 2, height: 1 });
}

#[test]
fn explicit_minimum_replaces_the_automatic_minimum() {
    // min-width 0 lets A shrink below its 6 cells of content: equal weights
    // split the 6 cells of overflow evenly, 5 and 5.
    let mut shrinkable = basis_width(leaf(2, 6, 1), 8);
    shrinkable.min_width = Some(0);
    let result =
        solve(container(LayoutAxis::Row, 10, 1, vec![shrinkable, basis_width(leaf(3, 0, 1), 8)]));
    assert_eq!(rect(&result, 2).width, 5);
    assert_eq!(rect(&result, 3), LayoutRect { x: 5, y: 0, width: 5, height: 1 });
}

#[test]
fn scroll_container_item_has_no_content_minimum() {
    let mut scroller = LayoutNode::new(3);
    scroller.overflow = LayoutOverflow::Scroll;
    scroller.set_children(vec![fixed_height(leaf(4, 4, 30), 30)]);
    let result =
        solve(container(LayoutAxis::Column, 8, 10, vec![fixed_height(leaf(2, 4, 3), 3), scroller]));
    assert_eq!(rect(&result, 2).height, 3);
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 3, width: 8, height: 7 });
}

#[test]
fn percent_items_shrink_proportionally() {
    // 75% + 75% of 10 = 15 cells; each base 7.5 shrinks 2.5 to 5.
    let mut first = leaf(2, 20, 1);
    first.width = LayoutLength::percent(7_500);
    let mut second = leaf(3, 20, 1);
    second.width = LayoutLength::percent(7_500);
    let result = solve(container(LayoutAxis::Row, 10, 1, vec![first, second]));
    assert_eq!(rect(&result, 2).width, 5);
    assert_eq!(rect(&result, 3).x, 5);
    assert_eq!(rect(&result, 3).width, 5);
}

#[test]
fn main_axis_scroll_container_overflows_instead_of_squeezing_children() {
    // Scrolling lists keep every row at its specified height.
    let mut list = container(
        LayoutAxis::Column,
        8,
        10,
        vec![
            fixed_height(leaf(2, 4, 1), 5),
            fixed_height(leaf(3, 4, 1), 5),
            fixed_height(leaf(4, 4, 1), 5),
        ],
    );
    list.overflow = LayoutOverflow::Scroll;
    let result = solve(list);
    assert_eq!((rect(&result, 2).y, rect(&result, 2).height), (0, 5));
    assert_eq!((rect(&result, 3).y, rect(&result, 3).height), (5, 5));
    assert_eq!((rect(&result, 4).y, rect(&result, 4).height), (10, 5));
}

#[test]
fn free_space_still_flows_to_grow_items_beside_rigid_ones() {
    let mut growing = leaf(3, 0, 1);
    growing.flex_grow = 1;
    let result = solve(container(
        LayoutAxis::Row,
        10,
        1,
        vec![fixed_width(leaf(2, 3, 1), 3), growing, fixed_width(leaf(4, 2, 1), 2)],
    ));
    assert_eq!(rect(&result, 3), LayoutRect { x: 3, y: 0, width: 5, height: 1 });
    assert_eq!(rect(&result, 4).x, 8);
}

/// `flex: 1; min-height: 0` (fraction height with an authored zero minimum).
fn fraction_min0(mut node: LayoutNode) -> LayoutNode {
    node.height = LayoutLength::flex(1, 1);
    node.min_height = Some(0);
    node
}

fn hidden(mut node: LayoutNode) -> LayoutNode {
    node.overflow = LayoutOverflow::Hidden;
    node
}

#[test]
fn fraction_with_zero_minimum_fills_a_definite_overflow_hidden_parent() {
    // CSS: `display:flex; flex-direction:column; height:10; overflow:hidden`
    // holding `flex:1 1 auto; min-height:0` with 40 rows of content. The item's
    // flex base size is its 40-row content; the 30 rows of negative free space
    // shrink it to the parent's 10 rows.
    let result =
        solve(hidden(container(LayoutAxis::Column, 8, 10, vec![fraction_min0(leaf(2, 8, 40))])));
    assert_eq!(rect(&result, 2), LayoutRect { x: 0, y: 0, width: 8, height: 10 });
}

#[test]
fn nested_fraction_under_an_inner_overflow_hidden_parent_shrinks_to_it() {
    // A 30-row column holds a 10-row overflow-hidden parent whose only child is a fraction
    // column with 40 rows of content (two auto-height blocks).
    let mut shell = LayoutNode::new(3);
    shell.direction = LayoutAxis::Column;
    shell.set_children(vec![leaf(4, 8, 20), leaf(5, 8, 20)]);
    let mut inner = hidden(fixed_height(LayoutNode::new(2), 10));
    inner.set_children(vec![fraction_min0(shell)]);
    let result = solve(container(LayoutAxis::Column, 8, 30, vec![inner]));
    assert_eq!(rect(&result, 2).height, 10);
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 0, width: 8, height: 10 });
}

#[test]
fn fraction_with_zero_minimum_yields_to_a_fixed_sibling_in_a_hidden_parent() {
    // 10 rows: the h-2 header keeps its rows, the fraction takes the other 8.
    let header = fixed_height(leaf(2, 4, 2), 2);
    let result = solve(hidden(container(
        LayoutAxis::Column,
        8,
        10,
        vec![header, fraction_min0(leaf(3, 8, 40))],
    )));
    assert_eq!(rect(&result, 2).height, 2);
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 2, width: 8, height: 8 });
}

#[test]
fn fraction_without_an_authored_minimum_keeps_its_content_in_a_hidden_parent() {
    // Only the explicit `min-height` opts a fraction into shrinking inside a
    // scroll container; a bare fraction row of a scrolling list keeps its rows.
    let mut row = leaf(2, 8, 40);
    row.height = LayoutLength::flex(1, 1);
    let result = solve(hidden(container(LayoutAxis::Column, 8, 10, vec![row])));
    assert_eq!(rect(&result, 2).height, 40);
}

#[test]
fn fixed_rows_still_overflow_a_hidden_parent_beside_a_shrinkable_fraction() {
    // Fixed rows keep their cells (scroll-container behavior), so with the
    // 14 fixed rows exceeding the 10-row parent the fraction collapses to its
    // authored zero minimum instead of pushing them out.
    let result = solve(hidden(container(
        LayoutAxis::Column,
        8,
        10,
        vec![
            fixed_height(leaf(2, 4, 1), 7),
            fraction_min0(leaf(3, 8, 40)),
            fixed_height(leaf(4, 4, 1), 7),
        ],
    )));
    assert_eq!(rect(&result, 2).height, 7);
    assert_eq!(rect(&result, 3).height, 0);
    assert_eq!(rect(&result, 4).y, 7);
}
