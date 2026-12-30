//! How far flex items shrink, with the sizes a browser gives the same boxes.

use super::*;

fn line(id: u64, content: &str, policy: LayoutTextPolicy) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.text = Some(LayoutText { content: content.into(), policy, size: 1, measure: None });
    node
}

/// A row or column of `size` cells that clips or scrolls what is in it.
fn container(direction: LayoutAxis, size: u32, overflow: LayoutOverflow) -> LayoutNode {
    let mut node = LayoutNode::new(1);
    node.direction = direction;
    node.overflow = overflow;
    match direction {
        LayoutAxis::Row => node.width = LayoutLength::fixed(size),
        LayoutAxis::Column => node.height = LayoutLength::fixed(size),
    }
    node
}

fn solved(root: LayoutNode) -> LayoutResult {
    let request = LayoutRequest::new(LayoutViewport { columns: 40, rows: 20 }, root);
    LayoutAdapter::new().solve(&request).expect("layout")
}

#[test]
fn items_shrink_in_a_box_that_clips_or_scrolls_as_in_any_other() {
    for overflow in [LayoutOverflow::Visible, LayoutOverflow::Hidden, LayoutOverflow::Scroll] {
        let mut row = container(LayoutAxis::Row, 20, overflow);
        let truncate = LayoutTextPolicy { truncate: true, ..LayoutTextPolicy::default() };
        let mut title = line(2, "a long title that is cut", truncate);
        title.overflow = LayoutOverflow::Hidden;
        row.push_child(title);
        row.push_child(line(3, "TAIL", LayoutTextPolicy::default()));
        let result = solved(row);
        assert_eq!(rect_of(&result, 2).width, 16, "{overflow:?}");
        assert_eq!((rect_of(&result, 3).x, rect_of(&result, 3).width), (16, 4), "{overflow:?}");

        // A scroller between a head and a foot takes the rows they leave.
        let mut column = container(LayoutAxis::Column, 5, overflow);
        column.push_child(line(2, "head", LayoutTextPolicy::default()));
        let mut body = LayoutNode::new(3);
        body.overflow = LayoutOverflow::Scroll;
        for id in 10..17 {
            body.push_child(line(id, "row", LayoutTextPolicy::default()));
        }
        column.push_child(body);
        column.push_child(line(4, "foot", LayoutTextPolicy::default()));
        let result = solved(column);
        assert_eq!((rect_of(&result, 3).y, rect_of(&result, 3).height), (1, 3), "{overflow:?}");
        assert_eq!(rect_of(&result, 4).y, 4, "{overflow:?}");
    }
}

#[test]
fn an_item_keeps_its_content_whatever_size_it_was_given() {
    // Rows two high with one row of text each, in a scroller of four rows.
    let mut column = container(LayoutAxis::Column, 4, LayoutOverflow::Scroll);
    for id in 2..8 {
        let mut row = line(id, "row", LayoutTextPolicy::default());
        row.height = LayoutLength::fixed(2);
        column.push_child(row);
    }
    let result = solved(column);
    assert!((2..8).all(|id| rect_of(&result, id).height == 1));

    // A share of the row gives way to its neighbour, but not below its longest word.
    let mut row = container(LayoutAxis::Row, 20, LayoutOverflow::Visible);
    for (id, content) in [(2, "abcdefgh ij"), (3, "abcdefghijklmno")] {
        let mut half = line(id, content, LayoutTextPolicy::default());
        half.width = LayoutLength::Percent(10_000);
        row.push_child(half);
    }
    let result = solved(row);
    assert_eq!((rect_of(&result, 2).width, rect_of(&result, 3).width), (8, 15));
}

#[test]
fn a_box_that_only_clips_keeps_its_rows_in_a_column_that_scrolls() {
    let height = |parent, child, minimum| {
        let mut column = container(LayoutAxis::Column, 4, parent);
        let mut list = LayoutNode::new(2);
        list.overflow = child;
        list.min_height = minimum;
        for id in 10..16 {
            list.push_child(line(id, "row", LayoutTextPolicy::default()));
        }
        column.push_child(list);
        rect_of(&solved(column), 2).height
    };
    assert_eq!(height(LayoutOverflow::Scroll, LayoutOverflow::Hidden, None), 6);
    // Its rows are reached another way, or were given up by the author.
    assert_eq!(height(LayoutOverflow::Scroll, LayoutOverflow::Scroll, None), 4);
    assert_eq!(height(LayoutOverflow::Scroll, LayoutOverflow::Hidden, Some(0)), 4);
    assert_eq!(height(LayoutOverflow::Visible, LayoutOverflow::Hidden, None), 4);
}

#[test]
fn a_wrapping_column_as_high_as_its_content_stays_one_column() {
    let page = |wrapping: &dyn Fn(&mut LayoutNode)| {
        let mut column = container(LayoutAxis::Column, 4, LayoutOverflow::Scroll);
        let mut tags = LayoutNode::new(2);
        tags.wrap = true;
        wrapping(&mut tags);
        for id in 10..13 {
            let mut tag = line(id, "tag", LayoutTextPolicy::default());
            tag.height = LayoutLength::fixed(2);
            tags.push_child(tag);
        }
        column.push_child(tags);
        column.push_child(line(3, "after", LayoutTextPolicy::default()));
        solved(column)
    };
    let result = page(&|_| {});
    assert_eq!((rect_of(&result, 2).height, rect_of(&result, 3).y), (6, 6));
    assert!((10..13).all(|id| rect_of(&result, id).x == 0));
    // With a height of its own it wraps at that.
    let result = page(&|tags| tags.height = LayoutLength::fixed(4));
    assert!(rect_of(&result, 12).x > 0);
}
