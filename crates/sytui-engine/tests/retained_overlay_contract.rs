use sytui_engine::{
    LayoutAdapter, LayoutCache, LayoutErrorKind, LayoutInset, LayoutLength, LayoutNode,
    LayoutOverflow, LayoutOverlay, LayoutPlacement, LayoutPosition, LayoutRect, LayoutRequest,
    LayoutScroll, LayoutSize, LayoutViewport,
};

fn node(id: u64, width: u32, height: u32) -> LayoutNode {
    let mut value = LayoutNode::new(id);
    value.width = LayoutLength::fixed(width);
    value.height = LayoutLength::fixed(height);
    value
}

fn request(offset: u32, natural_top: u32) -> LayoutRequest {
    let mut scroll = node(4, 20, 4);
    scroll.overflow = LayoutOverflow::Hidden;
    scroll.scroll.rows = offset;
    scroll.children.push(node(5, 20, 100));
    let mut modal = node(2, 20, 6);
    modal.overlay = true;
    modal.overflow = LayoutOverflow::Clip;
    modal.position = LayoutPosition::Relative;
    modal.inset.top = LayoutInset::fixed(natural_top);
    modal.children = vec![node(3, 20, 1), scroll, node(6, 20, 1)];
    let mut root = node(1, 40, 12);
    root.children.push(modal);
    LayoutRequest::new(LayoutViewport { columns: 40, rows: 12 }, root)
}

fn retained(id: u64, owner: u64, x: i32, y: i32, height: u32) -> LayoutOverlay {
    LayoutOverlay {
        id,
        owner_id: owner,
        x,
        y,
        width: 20,
        height,
        z_index: 2,
        clip_to_owner: false,
        retained_root_id: Some(2),
    }
}

fn placement(result: &sytui_engine::LayoutResult, id: u64) -> LayoutPlacement {
    let found = result.placements.iter().find(|entry| entry.id == id).copied();
    assert!(found.is_some(), "fixture placement must exist");
    found.unwrap_or_default()
}

#[test]
fn retained_scroll_geometry_and_translated_ancestor_clip_stay_coherent() {
    for offset in [0_u32, 50, 200] {
        let mut request = request(offset, 0);
        let expected_offset = offset.min(96);
        let offset_i32 = i32::try_from(expected_offset).expect("bounded offset");
        request.overlays = vec![
            retained(90, 2, 3, 1, 6),
            retained(91, 4, 3, 2, 4),
            retained(92, 5, 3, 2 - offset_i32, 100),
        ];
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
    request.overlays = vec![retained(90, 2, -3, -1, 6), retained(91, 5, -3, -50, 100)];
    let result = LayoutAdapter::new().solve(&request).expect("translated visible overlay");
    assert_eq!(
        placement(&result, 91).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 17, height: 4 })
    );
}

#[test]
fn retained_projection_preserves_zero_sized_ancestor_clipping() {
    let mut request = request(0, 0);
    request.root.children[0].children[1].padding.left = 20;
    request.overlays = vec![retained(90, 5, 20, 1, 100)];
    let result = LayoutAdapter::new().solve(&request).expect("zero-width content clip");
    assert_eq!(placement(&result, 90).clipped_rect, None);
    assert!(!placement(&result, 90).visible);
}

#[test]
fn retained_projection_rejects_invalid_roots_resizing_and_conflicting_clip_modes() {
    let mut invalid_root = retained(90, 4, 0, 1, 4);
    invalid_root.retained_root_id = Some(999);
    let mut non_overlay_root = invalid_root.clone();
    non_overlay_root.retained_root_id = Some(1);
    let mut wrong_ancestry = retained(90, 1, 0, 0, 12);
    wrong_ancestry.width = 40;
    let mut resized = retained(90, 4, 0, 1, 5);
    resized.width = 19;
    let mut conflicting_clip = retained(90, 4, 0, 1, 4);
    conflicting_clip.clip_to_owner = true;
    for overlay in [invalid_root, non_overlay_root, wrong_ancestry, resized, conflicting_clip] {
        let mut request = request(50, 0);
        request.overlays.push(overlay);
        assert_eq!(
            LayoutAdapter::new().solve(&request).expect_err("invalid retained projection").kind(),
            LayoutErrorKind::InvalidInput
        );
    }
}

#[test]
fn generic_rectangle_overlay_keeps_its_independent_geometry_contract() {
    let mut request = request(50, 0);
    let mut overlay = retained(90, 4, 7, 8, 2);
    overlay.width = 3;
    overlay.retained_root_id = None;
    request.overlays.push(overlay);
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
        vec![retained(90, 2, 3, 1, 6), retained(91, 4, 3, 2, 4), retained(92, 5, 3, -48, 100)];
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
    invalid.overlays[1].retained_root_id = Some(999);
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
    initial.root.children[0].children[1].children = (100..104).map(|id| node(id, 20, 2)).collect();
    initial.overlays = vec![
        retained(90, 2, 0, 0, 6),
        retained(91, 4, 0, 1, 4),
        retained(92, 100, 0, -2, 2),
        retained(93, 101, 0, 0, 2),
        retained(94, 102, 0, 2, 2),
        retained(95, 103, 0, 4, 2),
    ];
    let presented =
        adapter.solve_incremental(&initial, &mut cache, &[]).expect("initial presented scroll");
    assert_eq!(placement(&presented, 91).scroll_offset.rows, 3);
    let mut changed = initial;
    changed.overlays.clear();
    changed.root.children[0].children[1].children[0].height = LayoutLength::fixed(3);
    let natural = adapter
        .solve_incremental(&changed, &mut cache, &[100])
        .expect("reflow natural geometry for next projection");
    assert_eq!(placement(&natural, 4).scroll_offset.rows, 4);
}
