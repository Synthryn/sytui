use sytui_engine::{
    FocusDirection, FocusGeometry, FocusGeometryErrorKind, FocusQuery, FocusScrollDelta,
    FocusTarget, LayoutPlacement, LayoutRect, LayoutScroll, LayoutSize,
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
        owner_id,
        rect: LayoutRect { x, y, width, height },
        content_rect: LayoutRect { x, y, width, height },
        clipped_rect: Some(LayoutRect { x, y, width, height }),
        scroll_extent: LayoutSize { width, height },
        scroll_offset: LayoutScroll::default(),
        visible: true,
        is_overlay: false,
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
