#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CrossPlaneClipChain, HitRegion, HitTestIndex, InteractionRect, LayoutPlacement, LayoutRect,
    LayoutResult, LayoutScroll, LayoutSize, LayoutViewport, PaintSurface, PixelDimensions,
    PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    RgbaSurface, RgbaSurfaceLimits, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
    VisualLayer, compose,
};
use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

fn frame(value: &str, columns: usize) -> sytui_engine::TextFrame {
    let run = TextRun::new(value, TextStyle::new(1)).expect("run");
    TextRunBuffer::new(&[run], sytui_engine::default_unicode_profile())
        .expect("buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("frame")
}

fn placement() -> LayoutPlacement {
    LayoutPlacement {
        id: 7,
        generation: 3,
        owner_id: None,
        rect: LayoutRect { x: 1, y: 1, width: 4, height: 2 },
        content_rect: LayoutRect { x: 1, y: 1, width: 4, height: 2 },
        clipped_rect: Some(LayoutRect { x: 0, y: 0, width: 8, height: 4 }),
        scroll_extent: LayoutSize { width: 4, height: 2 },
        scroll_offset: LayoutScroll::default(),
        visible: true,
        is_overlay: false,
        z_index: 0,
        source_order: 0,
    }
}

fn handle(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

#[test]
fn one_bound_nested_visibility_drives_cell_hit_pixel_and_resource_paths() {
    let viewport = LayoutViewport { columns: 8, rows: 4 };
    let target = placement();
    let layout = LayoutResult { viewport, placements: vec![target], active_conditions: Vec::new() };
    let chain = CrossPlaneClipChain::from_rects([
        sytui_engine::PaintRect::new(0, 0, 8, 4),
        sytui_engine::PaintRect::new(2, 1, 2, 2),
    ])
    .expect("nested clips");
    let visibility = chain.resolve_placement(&layout, &target).expect("bound visibility");
    assert_eq!(visibility.visible_bounds(), Some(LayoutRect { x: 2, y: 1, width: 2, height: 2 }));
    assert_eq!(visibility.binding().expect("binding").placement_id(), target.id);

    let composed = compose(
        usize::try_from(viewport.columns).expect("columns"),
        usize::try_from(viewport.rows).expect("rows"),
        &[PaintSurface::new(frame("界", 4), VisualLayer::Content, 0)
            .with_origin(2, 1)
            .with_logical_visibility(visibility)],
    )
    .expect("cell composition");
    assert_eq!(composed.screen().text_at(1, 2), Some("界"));

    let target_handle = handle(target.id, target.generation);
    let region = HitRegion::new(target_handle, target_handle, InteractionRect::new(1, 1, 4, 2))
        .with_logical_visibility(visibility);
    let mut index = HitTestIndex::new();
    index.replace(&[region]).expect("hit region");
    assert!(index.hit_test(2, 1).expect("hit").is_some());
    assert!(index.hit_test(1, 1).expect("miss").is_none());

    let generation = PixelGeometryGeneration::new(4, "pty-1", 0).expect("generation");
    let cell = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(8, 16).expect("cell dimensions"),
        generation.clone(),
    );
    let window = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(64, 64).expect("window dimensions"),
        generation.clone(),
    );
    let witness =
        PixelGeometryWitness::try_new(viewport, generation.clone(), cell, window).expect("witness");
    let pixels = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel projection")
        .expect("observed projection");
    let projected = pixels
        .project_cross_plane_visibility(&layout, &target, visibility, &generation)
        .expect("bound device visibility");
    assert_eq!(projected.device_bounds().map(|rect| (rect.x(), rect.y())), Some((16, 16)));
    let surface = RgbaSurface::from_pixel_clip_visibility(&projected, RgbaSurfaceLimits::default())
        .expect("surface allocation")
        .expect("visible surface");
    assert_eq!(surface.origin(), (16, 16));
}
