use sytui_engine::{
    FocusDirection, FocusGeometry, FocusGeometryErrorKind, FocusQuery, FocusScrollDelta,
    FocusTarget, LayoutAdapter, LayoutAxis, LayoutInsets, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutPlacement, LayoutRect, LayoutRequest, LayoutScroll, LayoutScrollAxes, LayoutSize,
    LayoutViewport,
};

fn placement(
    id: u64,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    owner_id: Option<u64>,
) -> LayoutPlacement {
    LayoutPlacement {
        id,
        generation: 1,
        owner_id,
        rect: LayoutRect { x, y, width, height },
        content_rect: LayoutRect { x, y, width, height },
        clipped_rect: Some(LayoutRect { x, y, width, height }),
        inherited_clip: Some(LayoutRect { x, y, width, height }),
        scroll_extent: LayoutSize { width, height },
        scroll_offset: LayoutScroll::default(),
        scroll_axes: LayoutScrollAxes { columns: true, rows: true },
        user_scroll_axes: LayoutScrollAxes { columns: true, rows: true },
        scroll_style: sytui_engine::LayoutScrollStyle::default(),
        padding: sytui_engine::LayoutInsets::default(),
        visible: true,
        is_overlay: false,
        cell_fallback: false,
        paint_lift: 0,
        column_shift: 0,
        row_shift: 0,
        z_index: 0,
        source_order: usize::try_from(id).unwrap_or(usize::MAX),
    }
}

fn target(id: u64) -> FocusTarget {
    FocusTarget::new(id)
}

#[test]
fn directional_candidates_are_visible_and_tie_ordered() {
    let placements = vec![
        placement(1, 0, 0, 4, 2, None),
        placement(2, 6, 0, 4, 2, None),
        placement(3, 6, 0, 4, 2, None),
        placement(4, -6, 0, 4, 2, None),
        placement(5, 6, 20, 4, 2, None),
    ];
    let targets = placements.iter().map(|item| target(item.id)).collect::<Vec<_>>();
    let query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    let candidates = FocusGeometry::candidates(&query).expect("directional query");

    assert_eq!(candidates.iter().map(|candidate| candidate.id).collect::<Vec<_>>(), vec![2, 3, 5]);
    assert_eq!(candidates[0].visible_rect, LayoutRect { x: 6, y: 0, width: 4, height: 2 });
    assert_eq!(candidates[0].primary_distance, candidates[1].primary_distance);
    assert_eq!(candidates[0].source_order, 2);
}

#[test]
fn modal_inert_and_owner_filters_exclude_background_targets() {
    let placements = vec![
        placement(1, 0, 0, 4, 2, None),
        placement(10, 5, 0, 10, 4, Some(1)),
        placement(11, 7, 0, 2, 2, Some(10)),
        placement(12, 12, 0, 2, 2, Some(10)),
        placement(20, 5, 8, 2, 2, Some(1)),
        placement(21, 8, 8, 2, 2, Some(1)),
    ];
    let mut source = target(1);
    source.owner_id = Some(10);
    source.modal_scope = Some(10);
    let mut modal_child = target(11);
    modal_child.owner_id = Some(10);
    let mut inert_sibling = target(12);
    inert_sibling.owner_id = Some(10);
    inert_sibling.inert = true;
    let mut background = target(20);
    background.owner_id = None;
    let mut modal_sibling = target(21);
    modal_sibling.owner_id = None;
    let targets = vec![source, target(10), modal_child, inert_sibling, background, modal_sibling];
    let mut query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    query.owner_id = Some(10);
    query.modal_scope = Some(10);

    let candidates = FocusGeometry::candidates(&query).expect("filtered query");
    assert_eq!(candidates.iter().map(|candidate| candidate.id).collect::<Vec<_>>(), vec![11]);
}

#[test]
fn clipped_and_hidden_geometry_is_not_focusable() {
    let mut hidden = placement(3, 8, 0, 3, 2, None);
    hidden.visible = false;
    hidden.clipped_rect = None;
    let placements = vec![placement(1, 0, 0, 4, 2, None), placement(2, 5, 0, 3, 2, None), hidden];
    let targets = placements.iter().map(|item| target(item.id)).collect::<Vec<_>>();
    let query = FocusQuery::new(&placements, &targets, 1, FocusDirection::Right);
    let candidates = FocusGeometry::candidates(&query).expect("clipped query");

    assert_eq!(candidates.iter().map(|candidate| candidate.id).collect::<Vec<_>>(), vec![2]);
}

#[test]
fn scroll_into_view_reports_nearest_owner_first_and_clamps() {
    let mut outer = placement(10, 0, 0, 4, 3, None);
    outer.scroll_extent = LayoutSize { width: 12, height: 3 };
    let mut inner = placement(11, 0, 0, 4, 3, Some(10));
    inner.scroll_extent = LayoutSize { width: 10, height: 3 };
    let target = placement(12, 9, 0, 2, 2, Some(11));
    let placements = vec![outer, inner, target];
    let adjustments = FocusGeometry::scroll_into_view(&placements.into(), 12, None, false)
        .expect("scroll geometry");

    assert_eq!(adjustments.len(), 2);
    assert_eq!(adjustments[0].container_id, 11);
    assert_eq!(adjustments[0].delta, FocusScrollDelta { columns: 6, rows: 0 });
    assert_eq!(adjustments[0].requested_offset.columns, 6);
    assert_eq!(adjustments[1].container_id, 10);
    assert_eq!(adjustments[1].delta, FocusScrollDelta { columns: 1, rows: 0 });
    assert_eq!(adjustments[1].requested_offset.columns, 1);
}

#[test]
fn scroll_into_view_skips_non_containing_outer_axis() {
    let mut outer = placement(10, 0, 0, 4, 3, None);
    outer.scroll_extent = LayoutSize { width: 12, height: 3 };
    outer.scroll_axes.columns = false;
    let mut inner = placement(11, 0, 0, 4, 3, Some(10));
    inner.scroll_extent = LayoutSize { width: 10, height: 3 };
    let target = placement(12, 9, 0, 2, 2, Some(11));
    let placements = vec![outer, inner, target];

    let adjustments = FocusGeometry::scroll_into_view(&placements.into(), 12, None, false)
        .expect("non-containing outer axis should remain valid");

    assert_eq!(adjustments.len(), 1);
    assert_eq!(adjustments[0].container_id, 11);
    assert_eq!(adjustments[0].requested_offset.columns, 6);
}

#[test]
fn scroll_into_view_uses_padded_content_viewport_and_layout_accepts_offset() {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(12);
    root.height = LayoutLength::fixed(3);
    root.border = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
    root.padding = LayoutInsets { top: 0, right: 1, bottom: 0, left: 1 };
    root.overflow = LayoutOverflow::Scroll;
    let mut target = LayoutNode::new(2);
    target.width = LayoutLength::fixed(8);
    target.height = LayoutLength::fixed(1);
    target.margin.left = 8;
    root.set_children(vec![target]);

    let initial_request = LayoutRequest::new(LayoutViewport { columns: 12, rows: 3 }, root.clone());
    let initial = LayoutAdapter::new().solve(&initial_request).expect("padded layout should solve");
    let adjustment = FocusGeometry::scroll_into_view(&initial.placements, 2, None, false)
        .expect("padded focus geometry should solve")
        .into_iter()
        .next()
        .expect("padded target should require scrolling");

    assert_eq!(adjustment.viewport, LayoutRect { x: 2, y: 1, width: 8, height: 1 });
    assert_eq!(adjustment.requested_offset, LayoutScroll { columns: 8, rows: 0 });
    assert_eq!(adjustment.delta, FocusScrollDelta { columns: 8, rows: 0 });

    root.scroll = adjustment.requested_offset;
    let applied = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 12, rows: 3 }, root))
        .expect("requested padded offset should be accepted by layout");
    assert_eq!(placement_for(&applied, 1).scroll_offset, adjustment.requested_offset);
    let shown = placement_for(&applied, 2);
    assert_eq!(shown.rect, LayoutRect { x: 2, y: 1, width: 8, height: 1 });
    assert_eq!(shown.clipped_rect, Some(shown.rect));
}

#[test]
fn scroll_into_view_handles_partially_clipped_nested_scroll_parents() {
    let mut target = LayoutNode::new(3);
    target.width = LayoutLength::fixed(6);
    target.height = LayoutLength::fixed(1);
    target.margin.left = 8;

    let mut inner = LayoutNode::new(2);
    inner.width = LayoutLength::fixed(10);
    inner.height = LayoutLength::fixed(1);
    inner.overflow = LayoutOverflow::Scroll;
    inner.set_children(vec![target]);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(6);
    root.height = LayoutLength::fixed(1);
    root.overflow = LayoutOverflow::Scroll;
    root.set_children(vec![inner]);

    let initial_request = LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root.clone());
    let initial = LayoutAdapter::new().solve(&initial_request).expect("nested layout should solve");
    let adjustments = FocusGeometry::scroll_into_view(&initial.placements, 3, None, false)
        .expect("nested focus geometry should solve");

    assert_eq!(adjustments.len(), 2);
    assert_eq!(adjustments[0].container_id, 2);
    assert_eq!(adjustments[0].viewport, LayoutRect { x: 0, y: 0, width: 6, height: 1 });
    assert_eq!(adjustments[0].requested_offset, LayoutScroll { columns: 4, rows: 0 });
    assert_eq!(adjustments[1].container_id, 1);
    assert_eq!(adjustments[1].viewport, LayoutRect { x: 0, y: 0, width: 6, height: 1 });
    assert_eq!(adjustments[1].requested_offset, LayoutScroll { columns: 4, rows: 0 });

    root.scroll = adjustments[1].requested_offset;
    root.child_mut(0).scroll = adjustments[0].requested_offset;
    let applied = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root))
        .expect("nested requested offsets should be accepted by layout");
    assert_eq!(placement_for(&applied, 1).scroll_offset, LayoutScroll { columns: 4, rows: 0 });
    assert_eq!(placement_for(&applied, 2).scroll_offset, LayoutScroll { columns: 4, rows: 0 });
    assert_eq!(
        placement_for(&applied, 3).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 6, height: 1 })
    );
}

#[test]
fn scroll_into_view_continues_through_fully_clipped_nested_owner() {
    let mut target = LayoutNode::new(3);
    target.width = LayoutLength::fixed(4);
    target.height = LayoutLength::fixed(1);

    let mut inner = LayoutNode::new(2);
    inner.width = LayoutLength::fixed(4);
    inner.height = LayoutLength::fixed(1);
    inner.margin.left = 8;
    inner.overflow = LayoutOverflow::Scroll;
    inner.set_children(vec![target]);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(6);
    root.height = LayoutLength::fixed(1);
    root.overflow = LayoutOverflow::Scroll;
    root.set_children(vec![inner]);

    let initial_request = LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root.clone());
    let initial =
        LayoutAdapter::new().solve(&initial_request).expect("hidden nested layout should solve");
    assert!(!placement_for(&initial, 2).visible);
    assert_eq!(placement_for(&initial, 2).clipped_rect, None);
    assert_eq!(placement_for(&initial, 3).clipped_rect, None);

    let adjustments = FocusGeometry::scroll_into_view(&initial.placements, 3, None, false)
        .expect("fully clipped nested focus geometry should solve");
    assert_eq!(adjustments.len(), 1);
    assert_eq!(adjustments[0].container_id, 1);
    assert_eq!(adjustments[0].requested_offset, LayoutScroll { columns: 6, rows: 0 });

    root.scroll = adjustments[0].requested_offset;
    let applied = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root))
        .expect("outer requested offset should reveal hidden nested target");
    assert_eq!(placement_for(&applied, 1).scroll_offset, LayoutScroll { columns: 6, rows: 0 });
    assert_eq!(
        placement_for(&applied, 2).clipped_rect,
        Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 })
    );
    assert_eq!(
        placement_for(&applied, 3).clipped_rect,
        Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 })
    );
}

#[test]
fn scroll_into_view_reveals_hidden_owner_before_existing_inner_scroll() {
    let mut target = LayoutNode::new(3);
    target.width = LayoutLength::fixed(4);
    target.height = LayoutLength::fixed(1);
    target.flex_shrink = 0;
    let mut trailing = LayoutNode::new(4);
    trailing.width = LayoutLength::fixed(4);
    trailing.height = LayoutLength::fixed(1);
    trailing.flex_shrink = 0;

    let mut inner = LayoutNode::new(2);
    inner.width = LayoutLength::fixed(4);
    inner.height = LayoutLength::fixed(1);
    inner.flex_shrink = 0;
    inner.margin.left = 8;
    inner.direction = LayoutAxis::Row;
    inner.overflow = LayoutOverflow::Scroll;
    inner.scroll = LayoutScroll { columns: 4, rows: 0 };
    inner.set_children(vec![target, trailing]);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(6);
    root.height = LayoutLength::fixed(1);
    root.overflow = LayoutOverflow::Scroll;
    root.set_children(vec![inner]);

    let initial_request = LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root.clone());
    let initial =
        LayoutAdapter::new().solve(&initial_request).expect("hidden nested layout should solve");
    assert_eq!(placement_for(&initial, 2).scroll_offset, LayoutScroll { columns: 4, rows: 0 });
    assert!(!placement_for(&initial, 2).visible);
    assert_eq!(placement_for(&initial, 2).clipped_rect, None);
    assert_eq!(placement_for(&initial, 3).clipped_rect, None);

    let adjustments = FocusGeometry::scroll_into_view(&initial.placements, 3, None, false)
        .expect("hidden nested focus geometry should solve");
    assert_eq!(adjustments.len(), 1);
    assert_eq!(adjustments[0].container_id, 1);
    assert_eq!(adjustments[0].target_rect, placement_for(&initial, 2).rect);
    assert_eq!(adjustments[0].requested_offset, LayoutScroll { columns: 6, rows: 0 });

    root.scroll = adjustments[0].requested_offset;
    let outer_revealed = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root.clone()))
        .expect("outer requested offset should reveal hidden owner");
    assert_eq!(
        placement_for(&outer_revealed, 2).clipped_rect,
        Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 })
    );
    assert_eq!(placement_for(&outer_revealed, 3).clipped_rect, None);

    let inner_adjustments =
        FocusGeometry::scroll_into_view(&outer_revealed.placements, 3, None, false)
            .expect("visible owner should now report its inner adjustment");
    assert_eq!(inner_adjustments.len(), 1);
    assert_eq!(inner_adjustments[0].container_id, 2);
    assert_eq!(inner_adjustments[0].requested_offset, LayoutScroll::default());

    root.child_mut(0).scroll = inner_adjustments[0].requested_offset;
    let fully_revealed = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root))
        .expect("inner requested offset should reveal target");
    assert_eq!(
        placement_for(&fully_revealed, 2).clipped_rect,
        Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 })
    );
    assert_eq!(
        placement_for(&fully_revealed, 3).clipped_rect,
        Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 })
    );
}

/// A container of ten cells by `rows` from the top of the screen, scrolled down to `offset` of
/// forty rows.
fn container(id: u64, rows: u32, offset: u32, owner_id: Option<u64>) -> LayoutPlacement {
    LayoutPlacement {
        scroll_extent: LayoutSize { width: 10, height: 40 },
        scroll_offset: LayoutScroll { columns: 0, rows: offset },
        ..placement(id, 0, 0, 10, rows, owner_id)
    }
}

/// The containers a reveal of node 9 moves and the rows it has them at then.
fn revealed(placements: &[LayoutPlacement], only_shown: bool) -> Option<Vec<(u64, u32)>> {
    let placements = placements.to_vec().into();
    let adjustments = FocusGeometry::scroll_into_view(&placements, 9, None, only_shown).ok()?;
    Some(adjustments.iter().map(|to| (to.container_id, to.requested_offset.rows)).collect())
}

#[test]
fn a_target_longer_than_its_container_comes_to_rest() {
    let from = |offset: u32, y: i32| {
        revealed(&[container(1, 4, offset, None), placement(9, 0, y, 4, 9, Some(1))], false)
    };
    // From below its start shows, from above its end, and nothing moves while it covers the view.
    assert_eq!(from(10, 6), Some(vec![(1, 16)]));
    assert_eq!(from(16, 0), Some(vec![]));
    assert_eq!(from(20, -12), Some(vec![(1, 13)]));
    assert_eq!(from(13, -5), Some(vec![]));
    assert_eq!(from(13, -2), Some(vec![]));
}

#[test]
fn a_target_beside_the_box_that_holds_it_is_revealed_itself() {
    let mut around = placement(2, 0, -12, 10, 1, Some(1));
    around.scroll_axes = LayoutScrollAxes::default();
    (around.visible, around.clipped_rect) = (false, None);
    let page = [container(1, 4, 16, None), around, placement(9, 0, 2, 4, 1, Some(2))];
    // Four rows never show both, and the target is in view.
    assert_eq!(revealed(&page, false), Some(vec![]));
    assert_eq!(revealed(&page, true), Some(vec![]));
}

#[test]
fn a_container_shows_the_part_of_the_target_that_the_inner_one_shows() {
    // The inner one shows the last four rows, and all that is above them is hidden in it.
    let inner = container(2, 4, 5, Some(1));
    let page = [container(1, 6, 3, None), inner, placement(9, 0, -5, 4, 9, Some(2))];
    assert_eq!(revealed(&page, true), Some(vec![]));
    assert_eq!(revealed(&page, false), Some(vec![]));
}

#[test]
fn a_hidden_box_with_room_in_one_direction_is_brought_back_in_that_one() {
    let mut view = container(1, 5, 0, None);
    (view.scroll_extent.width, view.scroll_offset.columns) = (20, 1);
    // As wide as the view and longer, and the target in it wider than the view and as long.
    let mut around = placement(2, -1, 6, 10, 7, Some(1));
    around.scroll_axes = LayoutScrollAxes::default();
    (around.visible, around.clipped_rect) = (false, None);
    let page = vec![view, around, placement(9, -1, 6, 12, 5, Some(2))];
    let moved = FocusGeometry::scroll_into_view(&page.into(), 9, None, false).expect("reveal");
    let offsets: Vec<_> = moved.iter().map(|to| to.requested_offset).collect();
    assert_eq!(offsets, [LayoutScroll { columns: 0, rows: 6 }]);
}

#[test]
fn a_hidden_box_with_room_in_one_direction_keeps_no_target_out_of_view() {
    // As wide as the view and longer, below it: the target in it is beside the view.
    let mut view = container(1, 3, 0, None);
    view.scroll_extent.width = 31;
    let mut around = placement(2, 0, 4, 10, 8, Some(1));
    around.scroll_axes = LayoutScrollAxes::default();
    (around.visible, around.clipped_rect) = (false, None);
    let page = vec![view, around, placement(9, 21, 1, 10, 8, Some(2))];
    let moved = FocusGeometry::scroll_into_view(&page.into(), 9, None, false).expect("reveal");
    let offsets: Vec<_> = moved.iter().map(|to| to.requested_offset).collect();
    assert_eq!(offsets, [LayoutScroll { columns: 21, rows: 1 }]);
}

#[test]
fn a_container_of_which_only_the_border_shows_is_brought_further() {
    // One row in view, which the border of the longer inner one covers.
    let mut inner = container(2, 4, 0, Some(1));
    inner.rect = LayoutRect { x: 0, y: 0, width: 10, height: 6 };
    inner.content_rect = LayoutRect { x: 1, y: 1, width: 8, height: 4 };
    inner.clipped_rect = Some(LayoutRect { x: 0, y: 0, width: 10, height: 1 });
    let page = [container(1, 1, 3, None), inner, placement(9, 1, 1, 4, 1, Some(2))];
    assert_eq!(revealed(&page, false), Some(vec![(1, 4)]));
}

/// A container of four rows from `y` with a border, in which the padding leaves no row for content.
fn padded_away(id: u64, y: i32, width: u32, owner_id: u64) -> LayoutPlacement {
    let mut held = container(id, 4, 0, Some(owner_id));
    held.rect = LayoutRect { x: 0, y, width, height: 4 };
    held.content_rect = LayoutRect { x: 2, y: y + 2, width: width - 4, height: 0 };
    held.padding = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
    held.scroll_extent = LayoutSize { width: width - 4, height: 2 };
    held
}

#[test]
fn a_container_without_a_row_for_its_content_shows_it_in_the_padding() {
    // The first two rows of the inner one are in view: its border and the padding above.
    let mut inner = padded_away(2, 1, 10, 1);
    inner.clipped_rect = Some(LayoutRect { x: 0, y: 1, width: 10, height: 2 });
    let mut target = placement(9, 2, 3, 6, 2, Some(2));
    (target.visible, target.clipped_rect) = (false, None);
    let page = [container(1, 3, 6, None), inner, target];
    assert_eq!(revealed(&page, false), Some(vec![(2, 1), (1, 7)]));
}

#[test]
fn a_container_without_a_row_for_its_content_is_not_gone_to_when_it_shows() {
    // Twice as wide as the view: what is brought into view across is the target alone.
    let mut view = container(1, 6, 0, None);
    view.scroll_extent.width = 20;
    let mut inner = padded_away(2, 0, 20, 1);
    inner.clipped_rect = Some(LayoutRect { x: 0, y: 0, width: 10, height: 4 });
    let page = [view, inner, placement(9, 1, 2, 9, 1, Some(2))];
    assert_eq!(revealed(&page, false), Some(vec![]));
}

#[test]
fn a_hidden_box_in_one_too_long_to_show_is_gone_to() {
    let hidden = |id, y, rows, owner| {
        let mut held = placement(id, 0, y, 10, rows, Some(owner));
        held.scroll_axes = LayoutScrollAxes::default();
        (held.visible, held.clipped_rect) = (false, None);
        held
    };
    // The box of three rows shows whole, and the target above it is in view then.
    let page = [
        container(1, 5, 0, None),
        hidden(2, 6, 9, 1),
        hidden(3, 11, 3, 2),
        placement(9, 0, 10, 4, 1, Some(3)),
    ];
    assert_eq!(revealed(&page, false), Some(vec![(1, 9)]));
}

#[test]
fn a_target_longer_than_the_content_box_shows_in_the_padding_too() {
    let mut view = container(1, 5, 3, None);
    (view.content_rect.y, view.content_rect.height) = (1, 3);
    (view.padding.top, view.padding.bottom) = (1, 1);
    let page = vec![view, placement(9, 0, -2, 4, 5, Some(1))];
    assert_eq!(revealed(&page, false), Some(vec![(1, 1)]));
    assert_eq!(revealed(&page, true), Some(vec![(1, 1)]));
}

#[test]
fn a_container_out_of_view_is_brought_back_for_a_target_longer_than_it() {
    let mut view = container(1, 4, 3, None);
    (view.content_rect.y, view.content_rect.height) = (1, 2);
    (view.padding.top, view.padding.bottom) = (1, 1);
    let mut inner = placement(3, 0, -3, 10, 4, Some(1));
    inner.scroll_extent = LayoutSize { width: 10, height: 9 };
    inner.clipped_rect = Some(LayoutRect { x: 0, y: 0, width: 10, height: 1 });
    let mut target = placement(9, 0, -2, 10, 8, Some(3));
    target.clipped_rect = inner.clipped_rect;
    let page = vec![view, inner, target];
    // The three rows of it that the inner one has room for.
    assert_eq!(revealed(&page, false), Some(vec![(1, 1)]));
}

#[test]
fn a_hidden_container_with_no_room_moves_only_the_one_it_is_hidden_in() {
    let mut inner = container(2, 5, 0, Some(1));
    (inner.rect.y, inner.content_rect.y) = (3, 3);
    inner.clipped_rect = Some(LayoutRect { x: 0, y: 3, width: 10, height: 4 });
    let mut hidden = placement(3, 0, 10, 10, 6, Some(2));
    (hidden.visible, hidden.clipped_rect) = (false, None);
    let page = [container(1, 7, 2, None), inner, hidden, placement(9, 0, 10, 10, 1, Some(3))];
    // The target shows then, so the outer one has no more of the hidden one to bring into view.
    assert_eq!(revealed(&page, false), Some(vec![(2, 7)]));
}

/// Why directional focus from the first placement is refused, which admits all of them.
fn refusal(placements: &[LayoutPlacement]) -> Option<FocusGeometryErrorKind> {
    let targets = [target(1)];
    let query = FocusQuery::new(placements, &targets, 1, FocusDirection::Right);
    FocusGeometry::candidates(&query).err().map(|error| error.kind())
}

#[test]
fn malformed_focus_geometry_is_rejected_without_partial_results() {
    let duplicate = vec![placement(1, 0, 0, 4, 2, None), placement(1, 0, 0, 4, 2, None)];
    assert_eq!(refusal(&duplicate), Some(FocusGeometryErrorKind::InvalidInput));

    let mut overflow = placement(2, 0, 0, 4, 2, None);
    overflow.rect.x = i32::MAX;
    overflow.rect.width = 2;
    let error = FocusGeometry::scroll_into_view(&vec![overflow].into(), 2, None, false)
        .expect_err("overflow");
    assert_eq!(error.kind(), FocusGeometryErrorKind::ArithmeticOverflow);
}

#[test]
fn unrelated_owner_cycles_are_rejected_before_focus_queries() {
    let placements = vec![
        placement(1, 0, 0, 4, 2, None),
        placement(2, 6, 0, 4, 2, Some(3)),
        placement(3, 6, 0, 4, 2, Some(2)),
    ];
    assert_eq!(
        refusal(&placements),
        Some(FocusGeometryErrorKind::InvalidInput),
        "all admitted owner chains must be acyclic"
    );
}

#[test]
fn clipped_focus_geometry_must_remain_inside_the_border_box() {
    let mut malformed = placement(1, 0, 0, 4, 2, None);
    malformed.clipped_rect = Some(LayoutRect { x: 3, y: 0, width: 4, height: 2 });
    assert_eq!(
        refusal(&[malformed]),
        Some(FocusGeometryErrorKind::InvalidInput),
        "clipped geometry outside its placement must be rejected"
    );
}

fn placement_for(result: &sytui_engine::LayoutResult, id: u64) -> LayoutPlacement {
    let matching = result.placements.all().iter().find(|placement| placement.id == id).copied();
    assert!(matching.is_some(), "layout fixture must contain placement");
    matching.unwrap_or_default()
}
