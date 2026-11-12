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
        visible: true,
        is_overlay: false,
        cell_fallback: false,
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
    let adjustments = FocusGeometry::scroll_into_view(&placements, 12).expect("scroll geometry");

    assert_eq!(adjustments.len(), 2);
    assert_eq!(adjustments[0].container_id, 11);
    assert_eq!(adjustments[0].delta, FocusScrollDelta { columns: 6, rows: 0 });
    assert_eq!(adjustments[0].requested_offset.columns, 6);
    assert_eq!(adjustments[1].container_id, 10);
    assert_eq!(adjustments[1].delta, FocusScrollDelta { columns: 1, rows: 0 });
    assert_eq!(adjustments[1].requested_offset.columns, 1);
}

#[test]
fn scroll_into_view_does_not_scroll_the_page_under_an_overlay() {
    // A popup list is laid out under its trigger in the page and drawn as an
    // overlay: each of its nodes keeps the in-flow placement and gains a
    // projection that names it as owner. Revealing an option scrolls the
    // list, never the page beneath it.
    let mut page = placement(10, 0, 0, 4, 3, None);
    page.scroll_extent = LayoutSize { width: 12, height: 3 };
    let mut popup = placement(11, 0, 0, 4, 3, Some(10));
    popup.scroll_extent = LayoutSize { width: 10, height: 3 };
    let option = placement(12, 9, 0, 2, 2, Some(11));
    let drawn = |id, node| {
        let mut projection = placement(id, 0, 0, 2, 2, Some(node));
        projection.is_overlay = true;
        projection
    };
    let placements = [page, popup, option, drawn(911, 11), drawn(912, 12)];
    let adjustments = FocusGeometry::scroll_into_view(&placements, 12).expect("scroll geometry");

    assert_eq!(adjustments.len(), 1, "{adjustments:?}");
    assert_eq!(adjustments[0].container_id, 11);
    assert_eq!(adjustments[0].delta, FocusScrollDelta { columns: 6, rows: 0 });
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

    let adjustments = FocusGeometry::scroll_into_view(&placements, 12)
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
    target.width = LayoutLength::fixed(16);
    target.height = LayoutLength::fixed(1);
    root.set_children(vec![target]);

    let initial_request = LayoutRequest::new(LayoutViewport { columns: 12, rows: 3 }, root.clone());
    let initial = LayoutAdapter::new().solve(&initial_request).expect("padded layout should solve");
    let adjustment = FocusGeometry::scroll_into_view(&initial.placements, 2)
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
    assert_eq!(placement_for(&applied, 2).rect, LayoutRect { x: -6, y: 1, width: 16, height: 1 });
    assert_eq!(
        placement_for(&applied, 2).clipped_rect,
        Some(LayoutRect { x: 2, y: 1, width: 8, height: 1 })
    );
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
    let adjustments = FocusGeometry::scroll_into_view(&initial.placements, 3)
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

    let adjustments = FocusGeometry::scroll_into_view(&initial.placements, 3)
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
    let mut trailing = LayoutNode::new(4);
    trailing.width = LayoutLength::fixed(4);
    trailing.height = LayoutLength::fixed(1);

    let mut inner = LayoutNode::new(2);
    inner.width = LayoutLength::fixed(4);
    inner.height = LayoutLength::fixed(1);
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

    let adjustments = FocusGeometry::scroll_into_view(&initial.placements, 3)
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

    let inner_adjustments = FocusGeometry::scroll_into_view(&outer_revealed.placements, 3)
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

#[test]
fn malformed_focus_geometry_is_rejected_without_partial_results() {
    let duplicate = vec![placement(1, 0, 0, 4, 2, None), placement(1, 0, 0, 4, 2, None)];
    let error = FocusGeometry::scroll_into_view(&duplicate, 1).expect_err("duplicate IDs");
    assert_eq!(error.kind(), FocusGeometryErrorKind::InvalidInput);

    let mut overflow = placement(2, 0, 0, 4, 2, None);
    overflow.rect.x = i32::MAX;
    overflow.rect.width = 2;
    let error = FocusGeometry::scroll_into_view(&[overflow], 2).expect_err("overflow");
    assert_eq!(error.kind(), FocusGeometryErrorKind::ArithmeticOverflow);
}

#[test]
fn unrelated_owner_cycles_are_rejected_before_focus_queries() {
    let placements = vec![
        placement(1, 0, 0, 4, 2, None),
        placement(2, 6, 0, 4, 2, Some(3)),
        placement(3, 6, 0, 4, 2, Some(2)),
    ];
    let error = FocusGeometry::scroll_into_view(&placements, 1)
        .expect_err("all admitted owner chains must be acyclic");
    assert_eq!(error.kind(), FocusGeometryErrorKind::InvalidInput);
}

#[test]
fn clipped_focus_geometry_must_remain_inside_the_border_box() {
    let mut malformed = placement(1, 0, 0, 4, 2, None);
    malformed.clipped_rect = Some(LayoutRect { x: 3, y: 0, width: 4, height: 2 });
    let error = FocusGeometry::scroll_into_view(&[malformed], 1)
        .expect_err("clipped geometry outside its placement must be rejected");
    assert_eq!(error.kind(), FocusGeometryErrorKind::InvalidInput);
}

fn placement_for(result: &sytui_engine::LayoutResult, id: u64) -> LayoutPlacement {
    let matching = result.placements.iter().find(|placement| placement.id == id).copied();
    assert!(matching.is_some(), "layout fixture must contain placement");
    matching.unwrap_or_default()
}
