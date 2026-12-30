//! Sizes of boxes on a line that are shares of the block around them, from the CSS rules for
//! percentages.

use super::super::model::{LayoutLength, LayoutNode, LayoutRect, LayoutSize};
use super::super::style::{
    LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutDisplay, LayoutWhiteSpace,
};
use super::tests::{
    block, inline_flex, page, picture, rect, solve, text, updated, with_display, with_policy,
};

/// The rectangle of `child`, node 3, after a word in a block of `height` rows and 20 columns.
fn beside_a_word(height: LayoutLength, child: LayoutNode) -> LayoutRect {
    let mut holder = block(vec![text(2, "ab "), child]);
    holder.height = height;
    holder.width = LayoutLength::fixed(20);
    rect(&solve(holder, 30), 3)
}

fn calc(property: LayoutCalcProperty, basis_points: i32, cells: i64) -> LayoutCalc {
    let offset = cells * LayoutCalcLength::OFFSET_SCALE;
    LayoutCalc { property, length: LayoutCalcLength::Sum { basis_points, offset } }
}

/// Boxes of four columns and two rows of content that stand on a line.
fn sized_boxes() -> [LayoutNode; 4] {
    let rows = || {
        vec![
            with_policy(text(7, "abcd\nef"), |policy| policy.white_space = LayoutWhiteSpace::Pre),
            text(8, ""),
        ]
    };
    let inline_block = with_display(3, LayoutDisplay::Block, rows());
    let flex = inline_flex(3, vec![picture(4, 4, 2)]);
    let grid = with_display(3, LayoutDisplay::Grid, vec![picture(4, 4, 2)]);
    // A field or an image: a leaf with a size of its own.
    let mut leaf = with_display(3, LayoutDisplay::Block, Vec::new());
    leaf.intrinsic = Some(LayoutSize { width: 4, height: 2 });
    [inline_block, flex, grid, leaf]
}

#[test]
fn a_share_of_a_known_height_sizes_every_box_on_a_line() {
    use LayoutCalcProperty as P;
    type Edit = fn(&mut LayoutNode);
    // Of eight rows, for a box with two rows of content; then of a block as high as its content.
    let cases: [(Edit, u32, u32); 7] = [
        (|node| node.height = LayoutLength::Percent(10_000), 8, 2),
        (|node| node.height = LayoutLength::Percent(5_000), 4, 2),
        (|node| node.percent_bounds.min_height = Some(7_500), 6, 2),
        (|node| node.percent_bounds.max_height = Some(1_250), 1, 2),
        (|node| node.calc = vec![calc(P::Height, 10_000, -3)], 5, 2),
        (|node| node.calc = vec![calc(P::MinHeight, 5_000, 1)], 5, 2),
        (|node| node.calc = vec![calc(P::MaxHeight, 5_000, -3)], 1, 2),
    ];
    for (case, (edit, known, unknown)) in cases.into_iter().enumerate() {
        for (kind, mut boxed) in sized_boxes().into_iter().enumerate() {
            edit(&mut boxed);
            let rows = |height| beside_a_word(height, boxed.clone()).height;
            let found = (rows(LayoutLength::fixed(8)), rows(LayoutLength::Auto));
            assert_eq!(found, (known, unknown), "case {case}, box {kind}");
        }
    }
}

#[test]
fn a_share_of_the_line_sizes_every_box_on_it() {
    use LayoutCalcProperty as P;
    type Edit = fn(&mut LayoutNode);
    let cases: [(Edit, u32); 6] = [
        (|node| node.width = LayoutLength::Percent(3_333), 7),
        // Two thirds come to a hair more than thirteen columns.
        (|node| node.width = LayoutLength::Percent(6_510), 13),
        (|node| node.percent_bounds.min_width = Some(5_000), 10),
        (|node| node.percent_bounds.min_width = Some(1_000), 4),
        (|node| node.calc = vec![calc(P::Width, 10_000, -6)], 14),
        (|node| node.calc = vec![calc(P::MinWidth, 5_000, 2)], 12),
    ];
    for (case, (edit, columns)) in cases.into_iter().enumerate() {
        for (kind, mut boxed) in sized_boxes().into_iter().enumerate() {
            edit(&mut boxed);
            let found = beside_a_word(LayoutLength::Auto, boxed).width;
            assert_eq!(found, columns, "case {case}, box {kind}");
        }
    }
}

#[test]
fn a_share_of_a_height_goes_through_the_boxes_around_it() {
    // A block in a column takes a share of three rows; the box in it takes all of that.
    let whole = |id, children| {
        let mut node = with_display(id, LayoutDisplay::Block, children);
        node.height = LayoutLength::Percent(10_000);
        node
    };
    let inner = whole(4, vec![picture(5, 2, 9)]);
    let outer = whole(3, vec![text(2, "a"), inner]);
    let mut holder = block(vec![outer]);
    holder.height = LayoutLength::fixed(3);
    let result = solve(holder.clone(), 20);
    assert_eq!((rect(&result, 3).height, rect(&result, 4).height), (3, 3));
    // Between them a box as high as its content: the share below it is of nothing known.
    holder.child_mut(0).height = LayoutLength::Auto;
    let result = solve(holder, 20);
    assert_eq!(rect(&result, 4).height, 9);
}

#[test]
fn a_box_that_leaves_its_line_loses_the_share_it_had_there() {
    let mut boxed = inline_flex(3, vec![picture(4, 4, 1)]);
    boxed.calc = vec![calc(LayoutCalcProperty::Height, 10_000, -1)];
    let mut on_line = block(vec![boxed]);
    on_line.height = LayoutLength::fixed(6);
    let mut item = on_line.clone();
    (item.display, item.height) = (LayoutDisplay::Flex, LayoutLength::Auto);
    assert_eq!(rect(&solve(on_line.clone(), 20), 3).height, 5);
    let result = updated(&page(on_line, 20), &page(item, 20), 1);
    assert_eq!(rect(&result, 3).height, 1);
}

#[test]
fn a_calc_width_that_changes_solves_the_box_on_the_line_around_it() {
    let around = |width: Option<LayoutCalc>| {
        let mut item = with_display(4, LayoutDisplay::Block, vec![text(5, "four words off text")]);
        item.calc = width.into_iter().collect();
        page(block(vec![inline_flex(3, vec![item])]), 14)
    };
    let less = |cells| around(Some(calc(LayoutCalcProperty::Width, 10_000, cells)));
    assert_eq!(rect(&updated(&around(None), &less(-1), 4), 4).width, 13);
    assert_eq!(rect(&updated(&less(-1), &less(-5), 4), 4).width, 9);
}
