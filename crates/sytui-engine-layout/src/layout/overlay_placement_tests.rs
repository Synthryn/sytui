use super::{
    LayoutOverlayAlign as Align, LayoutOverlayInset as Inset, LayoutOverlayRule as Rule,
    LayoutOverlaySide as Side,
};
use crate::{
    LayoutAdapter, LayoutCache, LayoutInset, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutOverlay, LayoutPlacement, LayoutPosition, LayoutRect, LayoutRequest, LayoutViewport,
};

const ANCHOR: u64 = 2;
const MENU: u64 = 3;
const PROJECTED: u64 = 90;

fn node(id: u64, x: u32, y: u32, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.width = LayoutLength::fixed(width);
    node.height = LayoutLength::fixed(height);
    node.position = LayoutPosition::Absolute;
    node.inset.left = LayoutInset::fixed(x);
    node.inset.top = LayoutInset::fixed(y);
    node
}

fn overlay_node(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut node = node(id, 0, 0, width, height);
    node.overlay = true;
    node
}

/// A 30x10 page with a 4x1 anchor at `(x, y)` and an overlay of `size` placed by `rule`.
fn page(anchor: (u32, u32), size: (u32, u32), rule: Rule) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.set_children(vec![
        node(ANCHOR, anchor.0, anchor.1, 4, 1),
        overlay_node(MENU, size.0, size.1),
    ]);
    let mut request = LayoutRequest::new(LayoutViewport { columns: 30, rows: 10 }, root);
    request.overlays.push(LayoutOverlay::placed(PROJECTED, MENU, MENU, rule, 1));
    request
}

fn placed(request: &LayoutRequest, id: u64) -> LayoutPlacement {
    let result = LayoutAdapter::new().solve(request).expect("placed overlays");
    let found = result.placements.all().iter().find(|placement| placement.id == id).copied();
    found.expect("projected overlay")
}

fn origin(request: &LayoutRequest, id: u64) -> (i32, i32) {
    let LayoutRect { x, y, .. } = placed(request, id).rect;
    (x, y)
}

fn beside(side: Side, align: Align) -> Rule {
    Rule::Anchored {
        anchor: ANCHOR,
        side,
        align,
        offset: 0,
        cross_offset: 0,
        flip: true,
        padding: 0,
    }
}

#[test]
fn an_anchored_overlay_lies_on_its_side_and_alignment() {
    let at = |side, align| origin(&page((10, 5), (7, 2), beside(side, align)), PROJECTED);
    // Centring an odd difference rounds towards the start, below zero too.
    assert_eq!(at(Side::Bottom, Align::Center), (8, 6));
    assert_eq!(at(Side::Bottom, Align::Start), (10, 6));
    assert_eq!(at(Side::Top, Align::End), (7, 3));
    assert_eq!(at(Side::Right, Align::Start), (14, 5));
    assert_eq!(at(Side::Left, Align::Center), (3, 4));
}

#[test]
fn an_anchored_overlay_flips_only_for_more_room() {
    let bottom = beside(Side::Bottom, Align::Start);
    assert_eq!(origin(&page((0, 9), (3, 2), bottom), PROJECTED), (0, 7));
    // Neither side holds it and below has more room: it is moved up into the viewport.
    assert_eq!(origin(&page((0, 3), (3, 8), bottom), PROJECTED), (0, 2));
    let fixed = Rule::Anchored {
        anchor: ANCHOR,
        side: Side::Bottom,
        align: Align::Start,
        offset: 0,
        cross_offset: 0,
        flip: false,
        padding: 0,
    };
    assert_eq!(origin(&page((0, 9), (3, 2), fixed), PROJECTED), (0, 8));
}

#[test]
fn offsets_move_an_overlay_and_padding_keeps_it_off_the_edges() {
    let rule = |cross_offset, padding| Rule::Anchored {
        anchor: ANCHOR,
        side: Side::Right,
        align: Align::Start,
        offset: 2,
        cross_offset,
        flip: true,
        padding,
    };
    assert_eq!(origin(&page((0, 3), (5, 1), rule(1, 0)), PROJECTED), (6, 4));
    assert_eq!(origin(&page((0, 0), (5, 1), rule(-3, 1)), PROJECTED), (6, 1));
    // Larger than the room: the start edge wins.
    assert_eq!(origin(&page((0, 0), (40, 12), rule(0, 1)), PROJECTED), (1, 1));
}

#[test]
fn an_overlay_is_inset_from_its_owner_or_the_viewport() {
    let within = |owner, column, row| {
        origin(&page((10, 4), (3, 1), Rule::Within { owner, column, row }), PROJECTED)
    };
    assert_eq!(within(None, Inset::Trailing(1), Inset::Trailing(1)), (26, 8));
    assert_eq!(within(None, Inset::Leading(0), Inset::Leading(0)), (0, 0));
    assert_eq!(within(Some(ANCHOR), Inset::Trailing(0), Inset::Leading(1)), (11, 5));
    assert_eq!(within(Some(ANCHOR), Inset::Leading(40), Inset::Leading(0)), (27, 4));
}

#[test]
fn an_overlay_leaves_with_an_anchor_that_scrolled_out() {
    let mut pane = node(5, 0, 0, 10, 2);
    pane.overflow = LayoutOverflow::Hidden;
    pane.push_child(node(ANCHOR, 0, 6, 4, 1));
    let mut root = LayoutNode::new(1);
    root.set_children(vec![pane, overlay_node(MENU, 3, 1)]);
    let mut request = LayoutRequest::new(LayoutViewport { columns: 30, rows: 10 }, root);
    let rule = beside(Side::Bottom, Align::Start);
    request.overlays.push(LayoutOverlay::placed(PROJECTED, MENU, MENU, rule, 1));
    assert_eq!(origin(&request, PROJECTED), (30, 10));
    assert!(!placed(&request, PROJECTED).visible);
}

/// A menu below its anchor with a submenu beside a row of it and an arrow on its border.
#[test]
fn an_overlay_inside_another_moves_with_it() {
    let mut menu = overlay_node(MENU, 8, 4);
    menu.set_children(vec![node(6, 1, 2, 5, 1), overlay_node(7, 4, 1), overlay_node(8, 1, 1)]);
    let mut root = LayoutNode::new(1);
    root.set_children(vec![node(ANCHOR, 2, 1, 4, 1), menu]);
    let mut request = LayoutRequest::new(LayoutViewport { columns: 30, rows: 10 }, root);
    let below = beside(Side::Bottom, Align::Start);
    let submenu = Rule::Anchored {
        anchor: 6,
        side: Side::Right,
        align: Align::Start,
        offset: 0,
        cross_offset: 0,
        flip: true,
        padding: 0,
    };
    let arrow = |gap| Rule::Arrow { overlay: MENU, anchor: ANCHOR, side: Side::Top, gap };
    request.overlays = vec![
        LayoutOverlay::placed(90, MENU, MENU, below, 1),
        LayoutOverlay::placed(91, 6, MENU, below, 1),
        LayoutOverlay::placed(92, 7, 7, submenu, 1),
        LayoutOverlay::placed(93, 8, 8, arrow(false), 1),
    ];
    assert_eq!(origin(&request, 90), (2, 2));
    assert_eq!(origin(&request, 91), (3, 4));
    assert_eq!(origin(&request, 92), (8, 4));
    // The menu lies below its anchor whatever side was asked for.
    assert_eq!(origin(&request, 93), (4, 2));
    request.overlays[3] = LayoutOverlay::placed(93, 8, 8, arrow(true), 1);
    assert_eq!(origin(&request, 93), (4, 1));
}

#[test]
fn overlays_placed_by_each_other_are_refused() {
    let mut root = LayoutNode::new(1);
    root.set_children(vec![overlay_node(3, 4, 1), overlay_node(4, 4, 1)]);
    let mut request = LayoutRequest::new(LayoutViewport { columns: 30, rows: 10 }, root);
    let by = |anchor| Rule::Anchored {
        anchor,
        side: Side::Bottom,
        align: Align::Start,
        offset: 0,
        cross_offset: 0,
        flip: true,
        padding: 0,
    };
    request.overlays =
        vec![LayoutOverlay::placed(90, 3, 3, by(4), 1), LayoutOverlay::placed(91, 4, 4, by(3), 1)];
    let error = LayoutAdapter::new().solve(&request).expect_err("cycle");
    assert!(error.to_string().contains("depend on each other"), "{error}");
}

#[test]
fn an_overlay_without_a_laid_out_owner_is_dropped() {
    let mut request = page((0, 0), (3, 1), beside(Side::Bottom, Align::Start));
    let rule = beside(Side::Bottom, Align::Start);
    request.overlays.push(LayoutOverlay::placed(91, 777, MENU, rule, 1));
    request.drop_overlays_without_layout();
    assert_eq!(request.overlays.iter().map(|overlay| overlay.id).collect::<Vec<_>>(), [PROJECTED]);
}

#[test]
fn an_overlay_follows_its_anchor_in_the_solve_that_moves_it() {
    let solve = |request: &LayoutRequest, cache: &mut LayoutCache, dirty: &[u64]| {
        let result = LayoutAdapter::new().solve_incremental(request, cache, dirty).expect("solve");
        let menu = result.placements.all().iter().find(|placement| placement.id == PROJECTED);
        menu.map(|placement| (placement.rect.x, placement.rect.y))
    };
    let rule = beside(Side::Bottom, Align::Start);
    let mut cache = LayoutCache::default();
    assert_eq!(solve(&page((0, 2), (7, 2), rule), &mut cache, &[]), Some((0, 3)));
    let moved = page((0, 5), (7, 2), rule);
    assert_eq!(solve(&moved, &mut cache, &[ANCHOR]), Some((0, 6)));
    let solved = cache.stats();
    assert_eq!(solve(&moved, &mut cache, &[]), Some((0, 6)));
    assert_eq!(cache.stats().no_op_solves, solved.no_op_solves + 1);
}

/// A menu with a one-row list that hides a badge hanging two rows below it.
#[test]
fn a_box_in_an_overlay_is_clipped_by_its_containing_block_as_on_the_page() {
    let visible = |list: LayoutPosition| {
        let mut badge = node(7, 1, 2, 3, 1);
        badge.position = LayoutPosition::Absolute;
        let mut pane = LayoutNode::new(6);
        pane.width = LayoutLength::fixed(6);
        pane.height = LayoutLength::fixed(1);
        pane.overflow = LayoutOverflow::Hidden;
        pane.position = list;
        pane.push_child(badge);
        let mut menu = overlay_node(MENU, 8, 4);
        menu.push_child(pane);
        let mut root = LayoutNode::new(1);
        root.set_children(vec![node(ANCHOR, 2, 1, 4, 1), menu]);
        let mut request = LayoutRequest::new(LayoutViewport { columns: 30, rows: 10 }, root);
        let rule = beside(Side::Bottom, Align::Start);
        request.overlays = [(91, MENU), (92, 6), (PROJECTED, 7)]
            .map(|(id, owner)| LayoutOverlay::placed(id, owner, MENU, rule, 1))
            .into();
        placed(&request, PROJECTED).visible
    };
    assert!(visible(LayoutPosition::Static), "the menu holds the badge, and the list does not");
    assert!(!visible(LayoutPosition::Relative));
}
