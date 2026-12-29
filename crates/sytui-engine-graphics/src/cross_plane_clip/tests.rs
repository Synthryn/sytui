use super::*;
use crate::{
    CURRENT_CUSTOM_PAINT_REVISION, CellRole, CustomPaintCellFallback, CustomPaintFallback,
    CustomPaintGeometry, CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration,
    CustomPaintRegistry, CustomPaintSemanticRole, CustomPaintSemantics, LayoutScroll, LayoutSize,
    PaintClip, PaintColor, PaintResourceRef, StackingMetadata, TextRun, TextRunBuffer, TextStyle,
    default_unicode_profile,
};

fn rect(x: i32, y: i32, width: u32, height: u32) -> PaintRect {
    PaintRect::new(x, y, width, height)
}

fn text_span() -> CellSpan {
    let run = TextRun::new("界", TextStyle::new(1)).expect("bounded text");
    let profile = default_unicode_profile();
    let buffer = TextRunBuffer::new(&[run], profile).expect("text buffer");
    let frame = buffer.layout(4, crate::TextLayoutOptions::default()).expect("text frame");
    assert!(matches!(frame.cells()[0].role(), CellRole::Head));
    frame.spans()[0].clone()
}

#[test]
fn nested_visibility_is_shared_by_all_planes() {
    let chain = CrossPlaneClipChain::from_rects([rect(0, 0, 10, 10), rect(2, 1, 6, 5)])
        .expect("rectangular chain");
    let result = chain.resolve(rect(1, 0, 10, 8)).expect("resolved visibility");
    let expected = rect(2, 1, 6, 5);
    assert_eq!(result.visible_bounds(), Some(expected));
    assert_eq!(result.raster_bounds(), Some(expected));
    assert_eq!(result.placement_bounds(), Some(expected));
    assert_eq!(result.resource_bounds(), Some(expected));
    assert_eq!(result.cell_bounds(), Some(LayoutRect { x: 2, y: 1, width: 6, height: 5 }));
    assert_eq!(result.hit_bounds(), Some(InteractionRect::new(2, 1, 6, 5)));
}

#[test]
fn custom_damage_is_transformed_and_clipped_in_world_coordinates() {
    let mut registry = CustomPaintRegistry::new();
    let registration = CustomPaintRegistration::new(
        "damage",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayloadKind::Solid,
        CustomPaintFallback::cell(CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3))),
    )
    .expect("registration");
    registry.register(registration).expect("registration");
    let custom = registry
        .instantiate(
            "damage",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
            CustomPaintGeometry::new(rect(0, 0, 4, 2), Some(rect(1, 0, 2, 2)), rect(0, 0, 8, 4)),
            CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "damage")
                .expect("semantics"),
        )
        .expect("custom node");
    let paint = PaintIR::from_nodes(vec![PaintNode::clip(
        rect(0, 0, 15, 10),
        vec![PaintNode::transform(
            rect(0, 0, 8, 4),
            PaintTransform::new(2, 0, 0, 2, 4, 3),
            vec![PaintNode::custom(custom)],
        )],
    )])
    .expect("paint");
    let snapshots = collect_custom_damage(&paint).expect("world damage");
    assert_eq!(
        snapshots[2],
        Some(CustomDamageSnapshot {
            bounds: Some(rect(4, 3, 8, 4)),
            effect_bounds: Some(rect(6, 3, 4, 4)),
            damage_bounds: Some(rect(4, 3, 11, 7)),
        })
    );
}

#[test]
fn empty_visibility_skips_resource_and_placement_work() {
    let chain = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::empty()).expect("empty clip"),
    )
    .expect("rectangular empty chain");
    let result = chain.resolve(rect(0, 0, 4, 2)).expect("resolved visibility");
    assert!(result.is_empty());
    assert_eq!(result.resource_bounds(), None);
    assert_eq!(result.placement_bounds(), None);
    assert_eq!(result.cell_bounds(), None);
}

#[test]
fn partial_visibility_admits_only_complete_graphemes() {
    let chain = CrossPlaneClipChain::from_rect(rect(1, 0, 3, 1)).expect("clip");
    let result = chain.resolve(rect(0, 0, 4, 1)).expect("resolved visibility");
    let span = text_span();
    assert!(!result.contains_cell_span(&span));
    assert!(!result.contains_cell_span_at(&span, (0, 0)));
    assert!(result.contains_cell_span_at(&span, (1, 0)));
}

#[test]
fn source_crop_and_damage_cover_partial_and_stale_regions() {
    let chain = CrossPlaneClipChain::from_rect(rect(4, 2, 6, 4)).expect("clip");
    let previous = chain.resolve(rect(0, 0, 16, 8)).expect("previous");
    let current = chain.resolve(rect(6, 3, 8, 4)).expect("current");
    assert_eq!(previous.source_crop(rect(0, 0, 8, 4)).expect("crop"), Some(rect(2, 1, 3, 2)));
    let damage = previous.damage_to(current).expect("damage");
    assert_eq!(damage.previous(), Some(rect(4, 2, 6, 4)));
    assert_eq!(damage.current(), Some(rect(6, 3, 4, 3)));
    assert_eq!(damage.bounds(), Some(rect(4, 2, 6, 4)));
    assert_eq!(damage.regions(), &[rect(4, 2, 6, 4), rect(6, 3, 4, 3)]);
    assert_eq!(damage.region_count(), 2);
    assert!(damage.clears_stale_pixels());
}

#[test]
fn moving_and_resized_results_are_deterministic() {
    let chain = CrossPlaneClipChain::from_rect(rect(0, 0, 8, 8)).expect("clip");
    let a = chain.resolve(rect(1, 1, 4, 4)).expect("first");
    let b = chain.resolve(rect(1, 1, 4, 4)).expect("repeat");
    let resized = chain.resolve(rect(1, 1, 5, 4)).expect("resize");
    assert_eq!(a, b);
    assert_eq!(a.geometry_hash(), b.geometry_hash());
    assert_ne!(a, resized);
    assert_ne!(a.geometry_hash(), resized.geometry_hash());
}

#[test]
fn coincident_and_unbounded_clips_keep_the_source_visible() {
    let source = LayoutRect { x: 2, y: 3, width: 4, height: 2 };
    let unbounded =
        CrossPlaneClipChain::new().resolve_logical(source).expect("unbounded visibility");
    let coincident = CrossPlaneClipChain::from_rect(PaintRect::new(2, 3, 4, 2))
        .expect("coincident clip")
        .resolve_logical(source)
        .expect("coincident visibility");
    assert!(unbounded.is_unbounded());
    assert!(unbounded.is_fully_visible());
    assert_eq!(unbounded.visible_bounds(), Some(source));
    assert!(!coincident.is_unbounded());
    assert!(coincident.is_fully_visible());
    assert_eq!(coincident.visible_bounds(), Some(source));
}

#[test]
fn rounded_entries_resolve_with_a_bounded_exact_mask() {
    let chain = PaintClipChain::from_clip(PaintClip::new(PaintClipShape::rounded_rect(
        rect(0, 0, 4, 4),
        2,
    )))
    .expect("rounded clip");
    let chain = CrossPlaneClipChain::from_paint_chain(chain).expect("rounded clip is admitted");
    let visibility = chain.resolve_with_mask(rect(0, 0, 4, 4)).expect("rounded visibility");
    assert_eq!(visibility.visible_bounds(), Some(rect(0, 0, 4, 4)));
    let mask = visibility.mask().expect("rounded clip allocates a mask");
    assert_eq!(mask.bounds(), rect(0, 0, 4, 4));
    assert!(!mask.contains(0, 0));
    assert!(mask.contains(1, 0));
    assert!(mask.contains(0, 1));
    assert!(mask.contains(1, 1));
}

#[test]
fn rectangular_chains_keep_the_allocation_free_fast_path() {
    let chain = CrossPlaneClipChain::from_rect(rect(1, 1, 2, 2)).expect("rectangular clip");
    let resolved = chain.resolve_with_mask(rect(0, 0, 8, 8)).expect("visibility");

    assert!(resolved.visibility().is_rectangular());
    assert!(!resolved.requires_mask());
    assert!(resolved.mask().is_none());
    assert_eq!(resolved.visible_bounds(), Some(rect(1, 1, 2, 2)));
}

#[test]
fn rounded_interior_uses_the_rectangular_fast_path_without_a_mask() {
    let chain = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 8, 8), 2))
            .expect("rounded clip"),
    )
    .expect("cross-plane clip");
    let resolved = chain.resolve_with_mask(rect(2, 2, 4, 4)).expect("interior visibility");

    assert!(resolved.visibility().is_rectangular());
    assert!(!resolved.visibility().requires_mask());
    assert!(resolved.mask().is_none());
    assert_eq!(resolved.raster_bounds(), Some(rect(2, 2, 4, 4)));
    assert!(!resolved.is_empty());
}

#[test]
fn nested_rectangle_and_rounded_clips_intersect_before_mask_allocation() {
    let chain = PaintClipChain::from_clips([
        PaintClip::rect(rect(0, 0, 3, 3)),
        PaintClip::rounded_rect(rect(0, 0, 4, 4), 2).with_parent(0),
    ])
    .expect("nested clips");
    let chain = CrossPlaneClipChain::from_paint_chain(chain).expect("cross-plane clips");
    let resolved = chain.resolve_with_mask(rect(0, 0, 8, 8)).expect("visibility");
    let mask = resolved.mask().expect("rounded mask");

    assert_eq!(resolved.visible_bounds(), Some(rect(0, 0, 3, 3)));
    assert_eq!(mask.bounds(), rect(0, 0, 3, 3));
    assert!(!mask.contains_at(0, 0));
    assert!(mask.contains_at(1, 0));
    assert!(mask.contains_at(0, 1));
    assert!(mask.contains_at(1, 1));
    assert!(mask.contains_at(2, 2));
}

#[test]
fn rounded_mask_applies_to_an_absolute_raster_surface() {
    let chain = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::rounded_rect(rect(2, 1, 4, 4), 2))
            .expect("rounded clip"),
    )
    .expect("cross-plane clip");
    let mask = chain.mask_for(rect(0, 0, 8, 8)).expect("mask").expect("rounded mask");
    assert!(!mask.is_empty());
    let resolved = chain.resolve_with_mask(rect(0, 0, 8, 8)).expect("visibility");
    assert!(!resolved.mask().expect("resolved mask").is_empty());
    assert!(!resolved.is_empty());
    assert!(resolved.raster_bounds().is_some());
    let mut surface = crate::RgbaSurface::from_cross_plane_clip_visibility(
        &resolved,
        crate::RgbaSurfaceLimits::default(),
    )
    .expect("surface")
    .expect("non-empty rounded surface");
    surface.fill([1, 2, 3, 255]);
    mask.apply_to(&mut surface).expect("mask applies");

    assert_eq!(surface.origin(), (2, 1));
    assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
    assert_eq!(surface.pixel(1, 0), Some([1, 2, 3, 255]));
}

#[test]
fn rounded_mask_preserves_axis_aligned_transforms_without_approximating_shear() {
    let scaled = PaintClipChain::from_clip(
        PaintClip::rounded_rect(rect(1, 1, 4, 4), 2).with_transform(PaintTransform::scale(2, 2)),
    )
    .expect("scaled rounded clip");
    let scaled = CrossPlaneClipChain::from_paint_chain(scaled).expect("cross-plane clip");
    let mask =
        scaled.mask_for(rect(0, 0, 12, 12)).expect("scaled mask").expect("scaled rounded mask");
    assert_eq!(mask.bounds(), rect(2, 2, 8, 8));
    assert!(!mask.contains_at(2, 2));
    assert!(mask.contains_at(4, 2));

    let shear = PaintClipChain::from_clip(
        PaintClip::rounded_rect(rect(0, 0, 4, 4), 1)
            .with_transform(PaintTransform::new(1, 1, 0, 1, 0, 0)),
    )
    .expect("sheared paint clip");
    let error = CrossPlaneClipChain::from_paint_chain(shear)
        .expect_err("shear cannot be represented by a rounded mask");
    assert_eq!(error.kind(), CrossPlaneClipErrorKind::UnsupportedTransform);
}

#[test]
fn rounded_shape_changes_damage_even_when_outer_bounds_are_unchanged() {
    let first = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 4, 4), 1))
            .expect("first clip"),
    )
    .expect("first cross-plane clip")
    .resolve(rect(0, 0, 4, 4))
    .expect("first visibility");
    let next = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 4, 4), 2)).expect("next clip"),
    )
    .expect("next cross-plane clip")
    .resolve(rect(0, 0, 4, 4))
    .expect("next visibility");
    let damage = first.damage_to(next).expect("rounded shape damage");

    assert!(!damage.is_noop());
    assert!(damage.clears_stale_pixels());
    assert_eq!(damage.region_count(), 2);
    assert_eq!(damage.bounds(), Some(rect(0, 0, 4, 4)));
}

#[test]
fn rounded_mask_skips_empty_output_and_rejects_oversized_allocation() {
    let clip = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 4, 4), 2))
            .expect("rounded clip"),
    )
    .expect("cross-plane clip");
    assert!(clip.mask_for(rect(8, 8, 2, 2)).expect("disjoint mask").is_none());

    let partial = clip.resolve_with_mask(rect(0, 0, 1, 1)).expect("partial mask");
    assert!(partial.mask().expect("partial mask data").is_empty());
    assert!(partial.is_empty());
    assert_eq!(partial.raster_bounds(), None);
    assert!(partial.logical_visibility().is_empty());
    assert!(
        crate::RgbaSurface::from_cross_plane_clip_visibility(
            &partial,
            crate::RgbaSurfaceLimits::default(),
        )
        .expect("empty rounded surface")
        .is_none()
    );

    let oversized = CrossPlaneClipChain::from_paint_chain(
        PaintClipChain::from_clip(PaintClip::rounded_rect(
            PaintRect::new(0, 0, 32_768, 32_768),
            16_384,
        ))
        .expect("large rounded clip"),
    )
    .expect("large cross-plane clip")
    .mask_for(PaintRect::new(0, 0, 32_768, 32_768))
    .expect_err("mask pixels exceed the bounded allocation");
    assert_eq!(oversized.kind(), CrossPlaneClipErrorKind::LimitExceeded);
}

#[test]
fn shear_and_rotation_are_deferred_instead_of_using_conservative_bounds() {
    for transform in [PaintTransform::new(1, 1, 0, 1, 0, 0), PaintTransform::new(0, 1, -1, 0, 0, 0)]
    {
        let chain =
            PaintClipChain::from_clip(PaintClip::rect(rect(0, 0, 4, 4)).with_transform(transform))
                .expect("paint clip admission");
        let error = CrossPlaneClipChain::from_paint_chain(chain)
            .expect_err("non-axis-aligned transform must not be approximated");
        assert_eq!(error.kind(), CrossPlaneClipErrorKind::UnsupportedTransform);
    }
}

#[test]
fn unchanged_visibility_has_no_damage() {
    let visible = Some(rect(1, 1, 2, 2));
    assert_eq!(damage_bounds(visible, visible), Ok(None));
    assert_eq!(damage_bounds(None, None), Ok(None));
}

#[test]
fn far_moves_keep_old_and_new_damage_regions_separate() {
    let damage = damage_regions(Some(rect(0, 0, 1, 1)), Some(rect(100, 100, 1, 1)))
        .expect("far move damage");
    assert_eq!(damage.region_count(), 2);
    assert_eq!(damage.regions(), &[rect(0, 0, 1, 1), rect(100, 100, 1, 1)]);
    assert_eq!(damage.bounds(), Some(rect(0, 0, 101, 101)));
}

#[test]
fn damage_planner_keeps_unchanged_paint_empty() {
    let paint =
        PaintIR::from_nodes(vec![PaintNode::rect(rect(1, 2, 3, 4), PaintColor::rgb(1, 2, 3))])
            .expect("paint");
    let damage = plan_cross_plane_damage(Some(&paint), Some(&paint)).expect("damage");

    assert!(damage.is_noop());
    assert_eq!(damage.regions(), []);
    assert!(!damage.resources_changed());
    assert!(damage.immutable_bitmap_unchanged());
}

#[test]
fn damage_planner_treats_a_pure_move_as_placement_damage() {
    let previous = PaintIR::from_nodes(vec![PaintNode::image(
        PaintResourceRef::image(7, 1).expect("image resource"),
        rect(1, 2, 3, 4),
    )])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![PaintNode::image(
        PaintResourceRef::image(7, 1).expect("image resource"),
        rect(8, 5, 3, 4),
    )])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(!damage.is_noop());
    assert!(damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(damage.immutable_bitmap_unchanged());
    assert!(!damage.bitmap_dirty());
    assert_eq!(damage.regions(), &[rect(1, 2, 3, 4), rect(8, 5, 3, 4)]);
}

#[test]
fn damage_planner_does_not_mark_native_resources_as_bitmap_changes() {
    let native_previous = PaintResourceRef::native_text(12, 1).expect("native resource");
    let native_current = PaintResourceRef::native_text(12, 2).expect("native resource");
    let cell_previous = PaintResourceRef::cell_surface(13, 1).expect("cell resource");
    let cell_current = PaintResourceRef::cell_surface(13, 2).expect("cell resource");
    let previous = PaintIR::from_nodes(vec![
        PaintNode::native_text_anchor(native_previous, rect(0, 0, 3, 1)),
        PaintNode::cell_surface(cell_previous, rect(0, 1, 3, 1)),
    ])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![
        PaintNode::native_text_anchor(native_current, rect(0, 0, 3, 1)),
        PaintNode::cell_surface(cell_current, rect(0, 1, 3, 1)),
    ])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(!damage.cell().is_noop());
    assert!(damage.raster().is_noop());
    assert!(!damage.resources_changed());
    assert!(!damage.bitmap_dirty());
}

#[test]
fn damage_planner_keeps_stacking_only_changes_on_the_placement_plane() {
    let resource = PaintResourceRef::image(14, 1).expect("image resource");
    let previous = PaintIR::from_nodes(vec![
        PaintNode::image(resource, rect(2, 2, 4, 4))
            .with_stacking(StackingMetadata::new(1, 2, false)),
    ])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![
        PaintNode::image(resource, rect(2, 2, 4, 4))
            .with_stacking(StackingMetadata::new(3, 7, false)),
    ])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(damage.immutable_bitmap_unchanged());
    assert!(!damage.bitmap_dirty());
}

#[test]
fn damage_planner_does_not_regenerate_bitmaps_when_source_order_reorders() {
    let resource = PaintResourceRef::image(15, 1).expect("image resource");
    let previous = PaintIR::from_nodes(vec![
        PaintNode::Image(crate::Image::new(resource, rect(0, 0, 2, 2)).with_opacity(u8::MAX)),
        PaintNode::Image(crate::Image::new(resource, rect(4, 0, 2, 2)).with_opacity(128)),
    ])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![
        PaintNode::Image(crate::Image::new(resource, rect(4, 0, 2, 2)).with_opacity(128)),
        PaintNode::Image(crate::Image::new(resource, rect(0, 0, 2, 2)).with_opacity(u8::MAX)),
    ])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(damage.immutable_bitmap_unchanged());
    assert!(!damage.bitmap_dirty());
}

#[test]
fn damage_planner_includes_shadow_outset_and_old_cleanup() {
    let previous = PaintIR::from_nodes(vec![PaintNode::shadow(
        rect(4, 4, 2, 2),
        PaintPoint::new(1, -1),
        2,
        1,
        PaintColor::rgba(0, 0, 0, 180),
    )])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![PaintNode::shadow(
        rect(4, 4, 2, 2),
        PaintPoint::new(2, -1),
        2,
        1,
        PaintColor::rgba(0, 0, 0, 180),
    )])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    // One of spread, then three standard deviations of a blur of 2 and one for rounding: 5 a side.
    assert_eq!(damage.effect_outset().previous(), Some(rect(0, -2, 12, 12)));
    assert_eq!(damage.effect_outset().current(), Some(rect(1, -2, 12, 12)));
    assert_eq!(damage.cleanup().previous(), Some(rect(0, -2, 12, 12)));
    assert!(damage.bitmap_dirty());
}

#[test]
fn damage_planner_covers_clip_changes_and_removals() {
    let resource = PaintResourceRef::image(8, 1).expect("image resource");
    let previous_clip =
        PaintClipChain::from_clip(PaintClip::rect(rect(0, 0, 6, 6))).expect("previous clip");
    let current_clip =
        PaintClipChain::from_clip(PaintClip::rect(rect(2, 2, 3, 3))).expect("current clip");
    let previous = PaintIR::from_nodes(vec![PaintNode::clip_chain(
        previous_clip,
        vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
    )])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![PaintNode::clip_chain(
        current_clip,
        vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
    )])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(!damage.effect_outset().is_noop());
    assert!(damage.cleanup().clears_stale_pixels());

    let removed = plan_cross_plane_damage(Some(&current), None).expect("removal damage");
    assert!(removed.cleanup().clears_stale_pixels());
    assert_eq!(removed.cleanup().previous(), Some(rect(0, 0, 6, 6)));
}

#[test]
fn damage_planner_detects_clip_shape_changes_with_unchanged_outer_bounds() {
    let resource = PaintResourceRef::image(9, 1).expect("image resource");
    let first = PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 6, 6), 1))
        .expect("first clip");
    let second = PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 6, 6), 2))
        .expect("second clip");
    let previous = PaintIR::from_nodes(vec![PaintNode::clip_chain(
        first,
        vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
    )])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![PaintNode::clip_chain(
        second,
        vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
    )])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(!damage.effect_outset().is_noop());
    assert!(damage.effect_outset().clears_stale_pixels());
    assert!(damage.raster().is_noop());
    assert!(damage.immutable_bitmap_unchanged());
}

#[test]
fn damage_planner_reuses_raster_output_for_transform_translation() {
    let resource = PaintResourceRef::image(10, 1).expect("image resource");
    let previous = PaintIR::from_nodes(vec![PaintNode::transform(
        rect(0, 0, 4, 4),
        PaintTransform::translation(1, 1),
        vec![PaintNode::image(resource, rect(0, 0, 4, 4))],
    )])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![PaintNode::transform(
        rect(4, 3, 4, 4),
        PaintTransform::translation(1, 1),
        vec![PaintNode::image(resource, rect(4, 3, 4, 4))],
    )])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(!damage.effect_outset().is_noop());
}

#[test]
fn damage_planner_treats_image_crop_changes_as_placement_updates() {
    let resource = PaintResourceRef::image(11, 1).expect("image resource");
    let previous = PaintIR::from_nodes(vec![PaintNode::Image(
        crate::Image::new(resource, rect(0, 0, 4, 4)).with_source(rect(0, 0, 2, 2)),
    )])
    .expect("previous paint");
    let current = PaintIR::from_nodes(vec![PaintNode::Image(
        crate::Image::new(resource, rect(0, 0, 4, 4)).with_source(rect(2, 2, 2, 2)),
    )])
    .expect("current paint");
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

    assert!(damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(damage.immutable_bitmap_unchanged());
}

#[test]
fn damage_planner_only_uses_full_viewport_when_explicit() {
    let viewport = rect(0, 0, 12, 8);
    let paint =
        PaintIR::from_nodes(vec![PaintNode::rect(rect(2, 2, 1, 1), PaintColor::rgb(1, 2, 3))])
            .expect("paint");
    let localized =
        CrossPlaneDamagePlanner::new().plan(None, Some(&paint)).expect("localized damage");
    assert_eq!(localized.all().bounds(), Some(rect(2, 2, 1, 1)));
    assert!(!localized.is_full_viewport());

    let full = CrossPlaneDamagePlanner::new()
        .with_viewport(viewport)
        .expect("viewport")
        .invalidate_viewport()
        .expect("explicit invalidation")
        .plan(None, Some(&paint))
        .expect("full damage");
    assert!(full.is_full_viewport());
    assert_eq!(full.regions(), &[viewport]);
    assert_eq!(full.all().bounds(), Some(viewport));
}

#[test]
fn empty_interaction_intersection_remains_distinct_from_overflow() {
    let disjoint = intersect_interaction_rects(
        InteractionRect::new(0, 0, 4, 4),
        InteractionRect::new(8, 0, 1, 1),
    )
    .expect("disjoint rectangles produce an empty intersection");
    assert_eq!(disjoint, InteractionRect::new(8, 0, 0, 0));
    assert_eq!(
        intersect_interaction_rects(disjoint, InteractionRect::new(0, 0, 4, 4))
            .expect("empty intersections remain composable"),
        disjoint
    );

    intersect_interaction_rects(
        InteractionRect::new(0, 0, 1, 1),
        InteractionRect::new(i64::MAX, 0, 1, 1),
    )
    .unwrap_err();
}

#[test]
fn placement_batch_resolves_at_the_layout_limit_without_rescans() {
    let placements = (0..crate::MAX_LAYOUT_NODES)
        .map(|index| LayoutPlacement {
            id: u64::try_from(index).expect("placement ID") + 1,
            generation: 1,
            owner_id: None,
            rect: LayoutRect { x: 0, y: 0, width: 1, height: 1 },
            content_rect: LayoutRect { x: 0, y: 0, width: 1, height: 1 },
            clipped_rect: Some(LayoutRect { x: 0, y: 0, width: 1, height: 1 }),
            inherited_clip: Some(LayoutRect { x: 0, y: 0, width: 1, height: 1 }),
            scroll_extent: LayoutSize { width: 1, height: 1 },
            scroll_offset: LayoutScroll::default(),
            scroll_axes: crate::LayoutScrollAxes::default(),
            user_scroll_axes: crate::LayoutScrollAxes::default(),
            scroll_style: crate::LayoutScrollStyle::default(),
            padding: crate::LayoutInsets::default(),
            visible: true,
            is_overlay: false,
            cell_fallback: false,
            text_lead: None,
            paint_lift: 0,
            column_shift: 0,
            row_shift: 0,
            z_index: 0,
            source_order: index,
        })
        .collect();
    let layout = LayoutResult {
        viewport: crate::LayoutViewport { columns: 1, rows: 1 },
        placements,
        active_conditions: Vec::new(),
    };
    let visibilities = CrossPlaneClipChain::new()
        .resolve_placements(&layout)
        .expect("maximum placement batch should resolve");

    assert_eq!(visibilities.len(), crate::MAX_LAYOUT_NODES);
    for (index, visibility) in visibilities.iter().enumerate() {
        let visibility = visibility.expect("placement remains visible");
        assert_eq!(visibility.binding().expect("batch binding").placement_source_order(), index);
    }
}
