//! Sizes resolved after the first solve: late `calc()` and zero-basis rows.

use super::*;

fn width_calc(basis_points: i32, offset: i64) -> LayoutCalc {
    LayoutCalc {
        property: LayoutCalcProperty::Width,
        length: LayoutCalcLength::Sum { basis_points, offset },
    }
}

fn grow_from_zero(id: u64) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.flex_grow = 1;
    node.flex_basis = LayoutLength::fixed(0);
    node
}

#[test]
fn calc_in_a_flexed_parent_follows_the_solved_width() {
    let request = |columns: u32| {
        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(columns);
        root.direction = LayoutAxis::Row;
        let mut pane = grow_from_zero(2);
        // `w-[calc(100%-4ch)]`
        let mut child = LayoutNode::new(3);
        child.height = LayoutLength::fixed(1);
        child.calc = vec![width_calc(10_000, -4 * LayoutCalcLength::OFFSET_SCALE)];
        pane.push_child(child);
        root.push_child(pane);
        let mut side = LayoutNode::new(4);
        side.width = LayoutLength::fixed(10);
        root.push_child(side);
        LayoutRequest::new(LayoutViewport { columns, rows: 4 }, root)
    };
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    for columns in [40, 30, 40] {
        let result = adapter
            .solve_incremental(&request(columns), &mut cache, &[1, 2, 3, 4])
            .expect("layout");
        assert_eq!(rect_of(&result, 3).width, columns - 14);
    }
}

#[test]
fn a_shrink_wrapped_row_of_zero_basis_items_shows_each_of_them() {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(60);
    root.align = LayoutAlign::Start;
    let mut row = LayoutNode::new(2);
    row.direction = LayoutAxis::Row;
    for (id, label) in [(3, "Account"), (4, "Password")] {
        let mut tab = grow_from_zero(id);
        tab.text = Some(LayoutText {
            content: Arc::from(label),
            policy: LayoutTextPolicy::default(),
            size: 1,
            measure: None,
        });
        row.push_child(tab);
    }
    root.push_child(row);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 60, rows: 5 }, root))
        .expect("layout");
    assert_eq!(rect_of(&result, 2).width, 15);
    assert_eq!((rect_of(&result, 3).width, rect_of(&result, 4).width), (7, 8));
}

fn label(id: u64, content: &str) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.text = Some(LayoutText {
        content: Arc::from(content),
        policy: LayoutTextPolicy::default(),
        size: 1,
        measure: None,
    });
    node
}

fn solve_in(columns: u32, configure: impl FnOnce(&mut LayoutNode)) -> LayoutResult {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(columns);
    root.align = LayoutAlign::Start;
    configure(&mut root);
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns, rows: 9 }, root))
        .expect("layout")
}

#[test]
fn calc_in_a_content_sized_parent_resolves_once_against_the_content_width() {
    for (axis, position) in [
        (LayoutAxis::Column, LayoutPosition::Relative),
        (LayoutAxis::Row, LayoutPosition::Relative),
        (LayoutAxis::Column, LayoutPosition::Absolute),
    ] {
        for (offset, expected) in [(-2, 6), (4, 12)] {
            let result = solve_in(40, |root| {
                root.direction = axis;
                root.align = LayoutAlign::Center;
                root.height = LayoutLength::fixed(9);
                let mut card = LayoutNode::new(2);
                card.position = position;
                card.border = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
                let mut child = label(3, "8 cells.");
                child.calc = vec![width_calc(10_000, offset * LayoutCalcLength::OFFSET_SCALE)];
                card.push_child(child);
                root.push_child(card);
            });
            assert_eq!(rect_of(&result, 2).width, 10, "{axis:?}: the parent keeps its width");
            assert_eq!(rect_of(&result, 3).width, expected, "{axis:?}");
        }
    }
}

#[test]
fn calc_inside_calc_in_a_content_sized_parent_uses_the_outer_result() {
    let less_two = vec![width_calc(10_000, -2 * LayoutCalcLength::OFFSET_SCALE)];
    let result = solve_in(40, |root| {
        let mut card = LayoutNode::new(2);
        let mut outer = LayoutNode::new(3);
        outer.calc = less_two.clone();
        let mut inner = label(4, "ten cells.");
        inner.calc = less_two.clone();
        outer.push_child(inner);
        card.push_child(outer);
        root.push_child(card);
    });
    let widths = [2, 3, 4].map(|id| rect_of(&result, id).width);
    assert_eq!(widths, [10, 8, 6]);
}

#[test]
fn calc_in_a_content_sized_parent_keeps_a_column_for_short_content() {
    let less_two = vec![width_calc(10_000, -2 * LayoutCalcLength::OFFSET_SCALE)];
    let widths = |parent_width: LayoutLength| {
        let result = solve_in(40, |root| {
            let mut card = LayoutNode::new(2);
            card.width = parent_width;
            let mut outer = LayoutNode::new(3);
            outer.calc = less_two.clone();
            let mut inner = label(4, "a");
            inner.calc = less_two.clone();
            outer.push_child(inner);
            card.push_child(outer);
            root.push_child(card);
        });
        [2, 3, 4].map(|id| rect_of(&result, id).width)
    };
    assert_eq!(widths(LayoutLength::Auto), [1, 1, 1]);
    // An authored width is the author's: the share of it may be nothing.
    assert_eq!(widths(LayoutLength::fixed(2)), [2, 0, 0]);
}

fn wide_tabs(id: u64) -> LayoutNode {
    let mut row = LayoutNode::new(id);
    row.direction = LayoutAxis::Row;
    for (child, content) in [(10, "a long first label"), (11, "a long second label")] {
        let mut tab = label(child, content);
        tab.flex_grow = 1;
        tab.flex_basis = LayoutLength::fixed(0);
        row.push_child(tab);
    }
    row
}

#[test]
fn a_zero_basis_row_stays_between_its_insets() {
    let row = |right: LayoutInset| {
        let result = solve_in(20, |root| {
            root.height = LayoutLength::fixed(9);
            let mut row = wide_tabs(2);
            row.position = LayoutPosition::Absolute;
            row.inset.left = LayoutInset::Fixed(4);
            row.inset.right = right;
            root.push_child(row);
        });
        let rect = rect_of(&result, 2);
        (rect.x, rect.width)
    };
    assert_eq!(row(LayoutInset::Fixed(4)), (4, 12));
    assert_eq!(row(LayoutInset::Unset), (4, 16));
}

#[test]
fn a_zero_basis_row_stays_in_its_grid_cell() {
    let result = solve_in(20, |root| {
        root.display = LayoutDisplay::Grid;
        root.grid.columns.tracks = vec![LayoutGridTrack::fixed(10), LayoutGridTrack::fixed(10)];
        root.push_child(wide_tabs(2));
        root.push_child(label(3, "beside"));
    });
    assert_eq!(rect_of(&result, 2).width, 10);
}

#[test]
fn a_content_sized_wrapper_is_as_wide_as_its_zero_basis_row() {
    for (columns, expected) in [(60, 37), (20, 18)] {
        let result = solve_in(columns, |root| {
            let mut card = LayoutNode::new(2);
            card.border = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
            let mut wrapper = LayoutNode::new(3);
            wrapper.push_child(wide_tabs(4));
            card.push_child(wrapper);
            root.push_child(card);
        });
        let widths = [2, 3, 4].map(|id| rect_of(&result, id).width);
        assert_eq!(widths, [expected + 2, expected, expected], "{columns} columns");
    }
}

#[test]
fn a_fallback_row_of_equal_shares_fills_the_box_it_stands_in_for() {
    let result = solve_in(60, |root| {
        let mut picture = LayoutNode::new(2);
        picture.width = LayoutLength::fixed(30);
        picture.height = LayoutLength::fixed(3);
        let mut fallback = LayoutNode::new(3);
        fallback.cell_fallback = true;
        fallback.direction = LayoutAxis::Row;
        let mut share = grow_from_zero(4);
        share.push_child(label(5, "alt"));
        fallback.push_child(share);
        picture.push_child(fallback);
        root.push_child(picture);
    });
    let boxes = [3, 4].map(|id| rect_of(&result, id));
    assert_eq!(boxes.map(|rect| (rect.width, rect.height)), [(30, 3), (30, 3)]);
}
