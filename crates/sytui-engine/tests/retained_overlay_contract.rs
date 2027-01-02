use sytui_engine::{
    LayoutAdapter, LayoutAlign, LayoutCache, LayoutErrorKind, LayoutInset, LayoutLength,
    LayoutNode, LayoutOverflow, LayoutOverlay, LayoutPlacement, LayoutPosition, LayoutRect,
    LayoutRequest, LayoutScroll, LayoutSize, LayoutViewport,
};

fn node(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut value = LayoutNode::new(id);
    value.width = LayoutLength::fixed(width);
    value.height = LayoutLength::fixed(height);
    value
}

/// A box that keeps its size in a parent with too little room.
fn rigid(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut value = node(id, width, height);
    value.flex_shrink = 0;
    value
}

fn request(offset: u32, natural_top: u32) -> LayoutRequest {
    let mut scroll = node(4, 20, 4);
    scroll.overflow = LayoutOverflow::Hidden;
    scroll.scroll.rows = offset;
    scroll.push_child(rigid(5, 20, 100));
    let mut modal = node(2, 20, 6);
    modal.overlay = true;
    modal.overflow = LayoutOverflow::Clip;
    modal.position = LayoutPosition::Relative;
    modal.inset.top = LayoutInset::fixed(natural_top);
    modal.set_children(vec![node(3, 20, 1), scroll, node(6, 20, 1)]);
    let mut root = node(1, 40, 12);
    root.push_child(modal);
    LayoutRequest::new(LayoutViewport { columns: 40, rows: 12 }, root)
}

fn retained(id: u64, owner: u64, x: i32, y: i32) -> LayoutOverlay {
    LayoutOverlay::retained(id, owner, 2, x, y, 2)
}

fn placement(result: &sytui_engine::LayoutResult, id: u64) -> LayoutPlacement {
    let found = result.placements.all().iter().find(|entry| entry.id == id).copied();
    assert!(found.is_some(), "fixture placement must exist");
    found.unwrap_or_default()
}

#[test]
fn retained_scroll_geometry_and_translated_ancestor_clip_stay_coherent() {
    for offset in [0_u32, 50, 200] {
        let mut request = request(offset, 0);
        let expected_offset = offset.min(96);
        request.overlays =
            vec![retained(90, 2, 3, 1), retained(91, 4, 3, 1), retained(92, 5, 3, 1)];
        let result = LayoutAdapter::new().solve(&request).expect("retained scroll projection");
        let scroll = placement(&result, 91);
        assert_eq!(scroll.rect, LayoutRect { x: 3, y: 2, width: 20, height: 4 });
        assert_eq!(scroll.content_rect, scroll.rect);
        assert_eq!(scroll.scroll_extent, LayoutSize { width: 20, height: 100 });
        assert_eq!(scroll.scroll_offset, LayoutScroll { columns: 0, rows: expected_offset });
        assert!(scroll.scroll_axes.rows);
        assert_eq!(placement(&result, 92).clipped_rect, Some(scroll.rect));
    }
}

#[test]
fn retained_projection_recovers_naturally_offscreen_content_and_clips_final_viewport() {
    let mut request = request(50, 20);
    let natural = LayoutAdapter::new().solve(&request).expect("offscreen natural layout");
    assert_eq!(placement(&natural, 4).clipped_rect, None);
    request.overlays = vec![retained(90, 2, -3, -1), retained(91, 5, -3, -1)];
    let result = LayoutAdapter::new().solve(&request).expect("translated visible overlay");
    assert_eq!(
        placement(&result, 91).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 17, height: 4 })
    );
}

#[test]
fn retained_projection_preserves_zero_sized_ancestor_clipping() {
    let mut request = request(0, 0);
    request.root.child_mut(0).child_mut(1).padding.left = 20;
    request.overlays = vec![retained(90, 5, 0, 0)];
    let result = LayoutAdapter::new().solve(&request).expect("zero-width content clip");
    assert_eq!(placement(&result, 90).clipped_rect, None);
    assert!(!placement(&result, 90).visible);
}

#[test]
fn retained_projection_rejects_invalid_roots_and_inconsistent_origins() {
    for overlays in [
        vec![LayoutOverlay::retained(90, 4, 999, 0, 0, 2)],
        vec![LayoutOverlay::retained(90, 4, 1, 0, 0, 2)],
        vec![retained(90, 1, 0, 0)],
        vec![retained(90, 2, 0, 0), retained(91, 4, 1, 0)],
    ] {
        let mut request = request(50, 0);
        request.overlays = overlays;
        assert_eq!(
            LayoutAdapter::new().solve(&request).expect_err("invalid retained projection").kind(),
            LayoutErrorKind::InvalidInput
        );
    }
}

#[test]
fn generic_rectangle_overlay_keeps_its_independent_geometry_contract() {
    let mut request = request(50, 0);
    request.overlays.push(LayoutOverlay::rectangle(
        90,
        4,
        LayoutRect { x: 7, y: 8, width: 3, height: 2 },
        2,
        false,
    ));
    let result = LayoutAdapter::new().solve(&request).expect("generic overlay");
    let projected = placement(&result, 90);
    assert_eq!(projected.content_rect, LayoutRect { x: 7, y: 8, width: 3, height: 2 });
    assert_eq!(projected.scroll_extent, LayoutSize { width: 3, height: 2 });
    assert_eq!(projected.scroll_offset, LayoutScroll::default());
    assert!(!projected.scroll_axes.rows);
}

#[test]
fn natural_projection_and_cached_presentation_keep_distinct_visibility() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let natural_request = request(50, 0);
    let natural = adapter
        .solve_incremental(&natural_request, &mut cache, &[])
        .expect("natural cached layout");
    let mut projected_request = natural_request.clone();
    projected_request.overlays =
        vec![retained(90, 2, 3, 1), retained(91, 4, 3, 1), retained(92, 5, 3, 1)];
    let presented = adapter
        .solve_incremental(&projected_request, &mut cache, &[])
        .expect("retained presentation");
    assert_eq!(placement(&presented, 4).rect, placement(&natural, 4).rect);
    assert_eq!(placement(&presented, 4).scroll_extent, LayoutSize { width: 20, height: 100 });
    assert_eq!(placement(&presented, 4).clipped_rect, None);
    assert!(!placement(&presented, 4).visible);
    assert!(placement(&presented, 91).visible);
    assert_eq!(
        adapter
            .solve_incremental(&projected_request, &mut cache, &[])
            .expect("cached presentation"),
        presented
    );
    let mut invalid = projected_request.clone();
    invalid.overlays[1] = LayoutOverlay::retained(91, 4, 999, 3, 1, 2);
    assert_eq!(
        adapter.solve_incremental(&invalid, &mut cache, &[]).expect_err("invalid root").kind(),
        LayoutErrorKind::InvalidInput
    );
    assert_eq!(
        adapter
            .solve_incremental(&projected_request, &mut cache, &[])
            .expect("cache remains committed after rejection"),
        presented
    );
    assert_eq!(
        adapter
            .solve_incremental(&natural_request, &mut cache, &[])
            .expect("natural geometry after presentation"),
        natural
    );
}

#[test]
fn naturally_offscreen_scroll_reflow_uses_the_previous_presented_child_anchor() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let mut initial = request(3, 20);
    initial.root.child_mut(0).child_mut(1).set_children((100..104).map(|id| rigid(id, 20, 2)));
    initial.overlays = vec![
        retained(90, 2, 0, 0),
        retained(91, 4, 0, 0),
        retained(92, 100, 0, 0),
        retained(93, 101, 0, 0),
        retained(94, 102, 0, 0),
        retained(95, 103, 0, 0),
    ];
    let presented =
        adapter.solve_incremental(&initial, &mut cache, &[]).expect("initial presented scroll");
    assert_eq!(placement(&presented, 91).scroll_offset.rows, 3);
    let mut changed = initial;
    changed.overlays.clear();
    changed.root.child_mut(0).child_mut(1).child_mut(0).height = LayoutLength::fixed(3);
    let natural = adapter
        .solve_incremental(&changed, &mut cache, &[100])
        .expect("reflow natural geometry for next projection");
    assert_eq!(placement(&natural, 4).scroll_offset.rows, 4);
}

#[test]
fn overlay_roots_leave_parent_flow_and_scroll_extent_unchanged() {
    for wrap in [false, true] {
        let mut content = node(3, 20, 1);
        content.height = LayoutLength::Flex { grow: 1, shrink: 1 };
        let mut overlay = node(4, 20, 100);
        overlay.overlay = true;
        let mut root = node(1, 20, 8);
        root.wrap = wrap;
        root.gap = 1;
        root.overflow = LayoutOverflow::Hidden;
        root.set_children(vec![node(2, 20, 3), content, overlay]);
        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 8 }, root))
            .expect("overlay outside normal flow");
        assert_eq!(placement(&result, 3).rect, LayoutRect { x: 0, y: 4, width: 20, height: 4 });
        assert_eq!(placement(&result, 1).scroll_extent, LayoutSize { width: 20, height: 8 });
        assert_eq!(placement(&result, 4).rect.height, 100);
    }
}

#[test]
fn cached_root_commands_use_fresh_intrinsic_child_geometry() {
    let mut input = node(4, 1, 1);
    input.width = LayoutLength::Flex { grow: 1, shrink: 1 };
    input.intrinsic = Some(LayoutSize { width: 2, height: 1 });
    let mut overlay = node(3, 1, 3);
    overlay.width = LayoutLength::percent(10_000);
    overlay.align = LayoutAlign::Start;
    overlay.overlay = true;
    overlay.push_child(input);
    let mut parent = LayoutNode::new(2);
    parent.push_child(overlay);
    let mut root = node(1, 20, 4);
    root.align = LayoutAlign::Start;
    root.push_child(parent);
    let mut request = LayoutRequest::new(LayoutViewport { columns: 20, rows: 4 }, root);
    request.overlays = vec![
        LayoutOverlay::retained(90, 3, 3, 0, 0, 2),
        LayoutOverlay::retained(91, 4, 3, 0, 0, 2),
    ];
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let before = adapter.solve_incremental(&request, &mut cache, &[]).expect("empty input");
    assert_eq!(placement(&before, 2).rect.width, 0);
    assert_eq!(placement(&before, 90).rect.width, 20);
    assert_eq!(placement(&before, 91).rect.width, 2);
    request.root.child_mut(0).child_mut(0).child_mut(0).intrinsic =
        Some(LayoutSize { width: 3, height: 1 });
    let after = adapter.solve_incremental(&request, &mut cache, &[4]).expect("input update");
    assert_eq!(placement(&after, 2).rect.width, 0);
    assert_eq!(placement(&after, 90).rect.width, 20);
    assert_eq!(placement(&after, 91).rect.width, 3);
}
