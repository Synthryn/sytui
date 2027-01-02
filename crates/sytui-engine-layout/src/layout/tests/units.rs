//! Layout in units finer than a cell, at 10 by 22 pixels a cell and 64 units a pixel.

use crate::{
    LayoutAdapter, LayoutAxis, LayoutCache, LayoutInset, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutOverlay, LayoutOverlayAlign, LayoutOverlayRule, LayoutOverlaySide, LayoutPosition,
    LayoutRect, LayoutRequest, LayoutResult, LayoutText, LayoutTextPolicy, LayoutUnits,
    LayoutViewport,
};

const PIXEL: u32 = 64;
const UNITS: LayoutUnits = LayoutUnits { columns: 10 * PIXEL, rows: 22 * PIXEL };

fn request(viewport: (u32, u32), root: LayoutNode) -> LayoutRequest {
    let viewport = LayoutViewport { columns: viewport.0, rows: viewport.1 };
    LayoutRequest { units: UNITS, ..LayoutRequest::new(viewport, root) }
}

fn sized(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.width = LayoutLength::fixed(width);
    node.height = LayoutLength::fixed(height);
    node
}

fn cells(result: &LayoutResult, id: u64) -> LayoutRect {
    result.placements.all().iter().find(|placement| placement.id == id).expect("placement").rect
}

fn exact(result: &LayoutResult, id: u64) -> LayoutRect {
    let (units, placements) = result.placements.exact().expect("placements in units");
    assert_eq!(units, UNITS);
    placements.all().iter().find(|placement| placement.id == id).expect("placement").rect
}

#[test]
fn boxes_keep_fractions_of_a_pixel_beside_their_cells() {
    let square = 22 * PIXEL;
    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.padding.left = square;
    // 2.75 pixels.
    root.gap = 176;
    for id in 2..8 {
        root.push_child(sized(id, square, square));
    }
    let result = LayoutAdapter::new().solve(&request((40, 4), root)).expect("solve");
    let starts: Vec<i32> = (2..8).map(|id| exact(&result, id).x).collect();
    assert_eq!(starts, [1408, 2992, 4576, 6160, 7744, 9328]);
    let columns: Vec<(i32, u32)> =
        (2..8).map(|id| cells(&result, id)).map(|rect| (rect.x, rect.width)).collect();
    assert_eq!(columns, [(2, 2), (5, 2), (7, 2), (10, 2), (12, 2), (15, 2)]);
    assert_eq!(result.viewport, LayoutViewport { columns: 40, rows: 4 });
}

#[test]
fn a_box_thinner_than_half_a_cell_still_covers_one() {
    let mut root = LayoutNode::new(1);
    root.push_child(sized(2, 10 * PIXEL * 4, PIXEL));
    root.push_child(sized(3, 0, 0));
    let result = LayoutAdapter::new().solve(&request((10, 4), root)).expect("solve");
    assert_eq!(cells(&result, 2), LayoutRect { x: 0, y: 0, width: 4, height: 1 });
    assert_eq!((cells(&result, 3).width, cells(&result, 3).height), (0, 0));
}

/// The text of a cell font wraps where the next whole column does not fit.
#[test]
fn cell_text_wraps_at_whole_columns() {
    let rows = |width: u32| {
        let mut text = LayoutNode::new(2);
        text.width = LayoutLength::fixed(width);
        text.text = Some(LayoutText {
            content: "four four".into(),
            policy: LayoutTextPolicy::default(),
            size: 1,
            measure: None,
        });
        let mut root = LayoutNode::new(1);
        root.push_child(text);
        let result = LayoutAdapter::new().solve(&request((20, 6), root)).expect("solve");
        exact(&result, 2).height / UNITS.rows
    };
    assert_eq!(rows(9 * UNITS.columns), 1);
    assert_eq!(rows(9 * UNITS.columns - PIXEL), 2);
    assert_eq!(UNITS.whole_columns(9 * UNITS.columns - 1), 9, "a unit lost to rounding");
    assert_eq!(UNITS.whole_columns(9 * UNITS.columns - PIXEL), 8);
}

#[test]
fn overlay_rules_count_in_cells() {
    let place = |rule: LayoutOverlayRule| {
        let mut anchor = sized(2, 4 * UNITS.columns, UNITS.rows);
        anchor.position = LayoutPosition::Absolute;
        // Half a cell off the grid each way.
        anchor.inset.left = LayoutInset::Fixed(5 * UNITS.columns + 5 * PIXEL);
        anchor.inset.top = LayoutInset::Fixed(UNITS.rows + 11 * PIXEL);
        let mut menu = sized(3, 6 * UNITS.columns, 2 * UNITS.rows);
        menu.overlay = true;
        let mut root = LayoutNode::new(1);
        root.set_children(vec![anchor, menu]);
        let mut request = request((30, 10), root);
        request.overlays.push(LayoutOverlay::placed(90, 3, 3, rule, 1));
        let result = LayoutAdapter::new().solve(&request).expect("solve");
        let LayoutRect { x, y, .. } = exact(&result, 90);
        (x, y)
    };
    let below = LayoutOverlayRule::Anchored {
        anchor: 2,
        side: LayoutOverlaySide::Bottom,
        align: LayoutOverlayAlign::Start,
        offset: 1,
        cross_offset: 2,
        flip: true,
        padding: 0,
    };
    // 55 + 20 pixels across; 33 + 22 + 22 down.
    assert_eq!(place(below), (75 * 64, 77 * 64));
}

/// A host is told how far a box scrolled in whole rows, and hands that back with its next props.
#[test]
fn a_scroll_offset_told_in_rows_keeps_its_exact_value() {
    let page = |offset: u32| {
        let mut pane = sized(2, 10 * UNITS.columns, 2 * UNITS.rows);
        pane.overflow = LayoutOverflow::Scroll;
        pane.scroll.rows = offset;
        // 30 pixels more than the pane holds: a row and eight pixels.
        let mut tall = sized(3, 10 * UNITS.columns, 2 * UNITS.rows + 30 * PIXEL);
        tall.flex_shrink = 0;
        pane.push_child(tall);
        let mut root = LayoutNode::new(1);
        root.push_child(pane);
        request((10, 4), root)
    };
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let scrolled =
        adapter.solve_incremental(&page(5 * UNITS.rows), &mut cache, &[2]).expect("scrolled");
    assert_eq!(exact(&scrolled, 3).y, -(30 * 64));
    let told = scrolled.placements.all().iter().find(|placement| placement.id == 2).expect("pane");
    assert_eq!(told.scroll_offset.rows, 2);
    let echoed =
        adapter.solve_incremental(&page(2 * UNITS.rows), &mut cache, &[2]).expect("echoed");
    assert_eq!(exact(&echoed, 3).y, -(30 * 64));
    let back = adapter.solve_incremental(&page(UNITS.rows), &mut cache, &[2]).expect("back");
    assert_eq!(exact(&back, 3).y, -(22 * 64));
}

/// The same request in other units is laid out afresh.
#[test]
fn a_change_of_units_drops_what_was_solved() {
    let page = |units: LayoutUnits| {
        let mut root = LayoutNode::new(1);
        root.push_child(sized(2, 4 * units.columns, units.rows));
        LayoutRequest { units, ..request((10, 4), root) }
    };
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    for units in [LayoutUnits::CELL, UNITS, LayoutUnits::CELL] {
        let result = adapter.solve_incremental(&page(units), &mut cache, &[1, 2]).expect("solve");
        assert_eq!(cells(&result, 2), LayoutRect { x: 0, y: 0, width: 4, height: 1 });
        assert_eq!(result.placements.exact().is_some(), !units.is_cell());
    }
}
