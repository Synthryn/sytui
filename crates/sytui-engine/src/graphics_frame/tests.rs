#![expect(
    clippy::too_many_lines,
    reason = "The reference scene keeps graphics-plan and cell assertions together."
)]

use std::collections::BTreeMap;

use super::*;
use crate::style_ir::{OpacityIntent, StyleBorder, StyleIR, StyleLayout, StylePaint, StyleShadow};
use crate::{
    CellSurface, Engine, FramePipelineOptions, GraphicsBudget, GraphicsBudgetLimit, LayoutResult,
    LayoutViewport, NativeTextSource, PaintClip, PaintClipChain, PaintColor, PaintIR, PaintNode,
    PaintNodeKind, PaintRect, PaintResourceRef, PaintTransform, PaintTraversalEvent,
    PixelDimensions, PixelGeometry, PixelGeometryConfidence, PixelGeometryEvidence,
    PixelGeometryEvidenceSource, PixelGeometryGeneration, PixelGeometryWitness,
    RasterPromotionProfile, RgbaSurface, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
    compose, default_unicode_profile,
};

fn resource() -> GraphicsFrameResource {
    GraphicsFrameResource::new(PaintResourceRef::image(1, 1).expect("resource"), 2, 2, [255; 16])
        .expect("resource")
}

fn reference_geometry() -> PixelGeometry {
    let layout = LayoutResult {
        viewport: LayoutViewport { columns: 10, rows: 5 },
        placements: Vec::new(),
        active_conditions: Vec::new(),
    };
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell dimensions");
    let window = PixelDimensions::try_new(80, 80).expect("window dimensions");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::new(
            cell,
            PixelGeometryConfidence::Observed,
            PixelGeometryEvidenceSource::ProbeReply,
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("geometry witness");
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry")
}

fn reference_style() -> StyleIR {
    let layout = StyleLayout::try_new(
        crate::LayoutAxis::Column,
        crate::LayoutLength::Fixed(10),
        crate::LayoutLength::Fixed(6),
        1,
        crate::LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
    )
    .expect("style layout");
    let shadow =
        StyleShadow::try_new(crate::PaintPoint::new(1, 1), 0, 0, PaintColor::rgba(0, 0, 0, 128))
            .expect("style shadow");
    let paint = StylePaint::try_new(
        PaintColor::rgb(220, 230, 240),
        PaintColor::rgb(20, 48, 90),
        StyleBorder::none(),
        2,
        None,
        Some(shadow),
        OpacityIntent::group(192),
    )
    .expect("style paint");
    StyleIR::try_new(
        layout,
        paint,
        crate::LayoutOverflow::Scroll,
        crate::StackingMetadata::isolated(2, 3),
        crate::NativeTextPolicy::Preferred,
    )
    .expect("style ir")
}

fn reference_paint() -> PaintIR {
    let panel = PaintRect::new(1, 1, 10, 6);
    let image = PaintResourceRef::image(7, 1).expect("image resource");
    let text = PaintResourceRef::native_text(8, 1).expect("text resource");
    let cells = PaintResourceRef::cell_surface(9, 1).expect("cell resource");
    let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(panel, 2)).expect("rounded clip");
    let text = PaintNode::NativeTextAnchor(
        crate::NativeTextAnchor::new(text, PaintRect::new(2, 3, 8, 2))
            .with_baseline(1)
            .with_source(NativeTextSource::new("Kitty POC").expect("text source"))
            .with_policy(crate::NativeTextPolicy::Preferred)
            .with_stacking(crate::StackingMetadata::new(1, 5, false)),
    );
    PaintIR::from_nodes(vec![
        PaintNode::shadow(
            panel,
            crate::PaintPoint::new(1, 1),
            1,
            1,
            PaintColor::rgba(0, 0, 0, 160),
        )
        .with_stacking(crate::StackingMetadata::new(-2, 0, false)),
        PaintNode::rounded_rect(panel, 2, PaintColor::rgb(20, 48, 90))
            .with_stacking(crate::StackingMetadata::new(-1, 1, false)),
        PaintNode::gradient(
            panel,
            crate::PaintPoint::new(1, 1),
            crate::PaintPoint::new(11, 7),
            vec![
                crate::GradientStop::new(0, PaintColor::rgb(20, 48, 90)),
                crate::GradientStop::new(10_000, PaintColor::rgb(72, 144, 220)),
            ],
        )
        .with_stacking(crate::StackingMetadata::new(0, 2, false)),
        PaintNode::clip_chain(
            clip,
            vec![PaintNode::image(image, PaintRect::new(2, 2, 8, 4)), text],
        ),
        PaintNode::image(image, PaintRect::new(3, 2, 6, 3))
            .with_stacking(crate::StackingMetadata::new(2, 6, false)),
        PaintNode::CellSurface(
            CellSurface::new(cells, PaintRect::new(0, 0, 12, 1))
                .with_stacking(crate::StackingMetadata::new(-3, 7, false)),
        ),
    ])
    .expect("reference paint")
}

fn text_frame(value: &str, columns: usize, style: u64) -> crate::TextFrame {
    let run = TextRun::new(value, TextStyle::new(style)).expect("text run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame")
}

fn reference_raster(paint: &PaintIR) -> RgbaSurface {
    let mut surface = RgbaSurface::new(16, 8).expect("raster surface");
    let PaintNode::Shadow(shadow) = &paint.nodes()[0] else { panic!("shadow node") };
    crate::raster_shadow::raster_paint_shadow(
        &mut surface,
        shadow,
        Some(PaintRect::new(0, 0, 16, 8)),
    )
    .expect("shadow raster");
    let PaintNode::RoundedRect(panel) = &paint.nodes()[1] else { panic!("rounded panel node") };
    crate::raster_solid::fill_rounded_rect(&mut surface, panel.bounds, panel.radius, panel.fill);
    let PaintNode::Gradient(gradient) = &paint.nodes()[2] else { panic!("gradient node") };
    let raster = crate::raster_gradient::GradientRaster::linear(
        gradient.start,
        gradient.end,
        gradient.stops.iter().copied(),
    )
    .expect("gradient raster");
    raster
        .rasterize(&mut surface, Some(crate::RgbaSurfaceRect::new(2, 2, 8, 4)))
        .expect("gradient output");
    surface
}

fn assert_reference_paint(paint: &PaintIR) {
    paint.validate().expect("paint validation");
    assert_eq!(paint.node_count(), 8);
    assert_eq!(paint.resource_count(), 3);
    assert_eq!(
        paint.iter().map(PaintNode::kind).collect::<Vec<_>>(),
        vec![
            PaintNodeKind::Shadow,
            PaintNodeKind::RoundedRect,
            PaintNodeKind::Gradient,
            PaintNodeKind::ClipChain,
            PaintNodeKind::Image,
            PaintNodeKind::NativeTextAnchor,
            PaintNodeKind::Image,
            PaintNodeKind::CellSurface,
        ]
    );
    assert_eq!(
        paint
            .events()
            .filter(|event| event.is_enter())
            .map(PaintTraversalEvent::source_order)
            .collect::<Vec<_>>(),
        vec![0, 1, 2, 3, 4, 5, 6, 7]
    );
    assert_eq!(paint.iter().filter(|node| node.kind() == PaintNodeKind::Image).count(), 2);
    assert_eq!(
        paint
            .native_text_sources()
            .map(|(order, source)| (order, source.source_text()))
            .collect::<Vec<_>>(),
        vec![(5, "Kitty POC")]
    );
}

#[test]
fn shared_resource_and_empty_damage_are_retained_without_output() {
    let mut plan = GraphicsFramePlan::empty();
    let image = resource();
    let reference = image.resource();
    assert_eq!(plan.push_resource(image.clone()), Ok(0));
    assert_eq!(plan.push_resource(image), Ok(0));
    plan.push_placement(GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2)))
        .expect("placement");
    assert!(!plan.is_noop());
    plan.set_damage([]).expect("empty damage");
    assert_eq!(plan.resources().len(), 1);
    assert_eq!(plan.placements().len(), 1);
}

#[test]
fn duplicate_damage_is_admitted_when_the_plan_is_at_capacity() {
    let mut plan = GraphicsFramePlan::empty();
    let existing = PaintRect::new(0, 0, 1, 1);
    let other = PaintRect::new(1, 1, 1, 1);
    plan.set_damage([existing, other]).expect("full damage budget");

    let image = resource();
    let reference = image.resource();
    let index = plan
        .push_raster_surface(
            image,
            GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2)),
            [existing],
        )
        .expect("duplicate damage is already admitted");

    assert_eq!(index, 0);
    assert_eq!(plan.damage(), &[existing, other]);
    plan.validate().expect("complete graphics plan");
}

#[test]
fn duplicate_pending_damage_fills_capacity_once() {
    let mut plan = GraphicsFramePlan::empty();
    let existing = PaintRect::new(0, 0, 1, 1);
    let new = PaintRect::new(1, 1, 1, 1);
    plan.set_damage([existing]).expect("existing damage");

    let image = resource();
    let reference = image.resource();
    plan.push_raster_surface(
        image,
        GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2)),
        [new, new],
    )
    .expect("duplicate pending damage uses one budget slot");

    assert_eq!(plan.damage(), &[existing, new]);
    plan.validate().expect("complete graphics plan");
}

#[test]
fn invalid_crop_and_unknown_resource_fail_before_mutation() {
    let mut plan = GraphicsFramePlan::empty();
    let result = plan.push_placement(GraphicsFramePlacement::new(
        1,
        PaintResourceRef::image(99, 1).expect("resource"),
        PaintRect::new(0, 0, 2, 2),
    ));
    assert!(result.is_err());
    assert!(plan.placements().is_empty());
    let reference = resource().resource();
    plan.push_resource(resource()).expect("resource");
    let result = plan.push_placement(
        GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2))
            .with_crop(GraphicsFrameCrop::new(1, 1, 2, 2)),
    );
    assert!(result.is_err());
    assert!(plan.placements().is_empty());
}

#[test]
fn geometry_binding_is_copied_without_terminal_protocol_values() {
    let generation = PixelGeometryGeneration::new(1, "pty", 0).expect("generation");
    assert_eq!(generation.session(), 1);
    let plan = GraphicsFramePlan::empty();
    assert!(plan.geometry().is_none());
}

#[test]
fn pixel_scroll_projection_preserves_negative_destination_and_current_clip() {
    let viewport = crate::LayoutViewport { columns: 4, rows: 1 };
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let cell = crate::PixelDimensions::try_new(8, 16).expect("cell dimensions");
    let window = crate::PixelDimensions::try_new(32, 16).expect("window dimensions");
    let witness = crate::PixelGeometryWitness::try_new(
        viewport,
        generation.clone(),
        crate::PixelGeometryEvidence::observed(cell, generation.clone()),
        crate::PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("geometry witness");
    let layout = crate::LayoutResult {
        viewport,
        placements: vec![crate::LayoutPlacement {
            id: 1,
            generation: 1,
            owner_id: None,
            rect: crate::LayoutRect { x: -3, y: 0, width: 8, height: 1 },
            content_rect: crate::LayoutRect { x: -3, y: 0, width: 8, height: 1 },
            clipped_rect: Some(crate::LayoutRect { x: 0, y: 0, width: 4, height: 1 }),
            scroll_extent: crate::LayoutSize { width: 8, height: 1 },
            scroll_offset: crate::LayoutScroll::default(),
            scroll_axes: crate::LayoutScrollAxes::default(),
            visible: true,
            is_overlay: false,
            z_index: 0,
            source_order: 0,
        }],
        active_conditions: Vec::new(),
    };
    let geometry = crate::PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel projection")
        .expect("observed geometry");
    let resource = resource();
    let placement = GraphicsFramePlacement::from_pixel_placement(
        resource.resource(),
        &geometry.placements()[0],
    );

    assert_eq!(placement.destination(), PaintRect::new(-24, 0, 64, 16));
    assert_eq!(placement.visible_destination(), Some(PaintRect::new(0, 0, 32, 16)));

    let mut hidden_layout = layout;
    hidden_layout.placements[0].visible = false;
    let hidden_geometry =
        crate::PixelGeometry::from_observed(&hidden_layout, Some(&witness), &generation)
            .expect("hidden pixel projection")
            .expect("observed hidden geometry");
    let hidden = GraphicsFramePlacement::from_pixel_placement(
        resource.resource(),
        &hidden_geometry.placements()[0],
    );
    assert_eq!(hidden.visible_destination(), None);
}

#[test]
fn paint_analysis_retains_fallback_source_orders() {
    let text = PaintNode::native_text_with_source(
        PaintResourceRef::native_text(7, 1).expect("text resource"),
        PaintRect::new(0, 0, 4, 2),
        NativeTextSource::new("text").expect("source"),
    );
    let paint = PaintIR::from_nodes(vec![PaintNode::transform(
        PaintRect::new(0, 0, 4, 2),
        PaintTransform::translation(1, 0),
        vec![text],
    )])
    .expect("paint");
    let plan = GraphicsFramePlan::empty()
        .with_paint_profile(paint, RasterPromotionProfile::unsupported())
        .expect("analysis");
    assert!(plan.promotion().is_some_and(|promotion| !promotion.fallbacks().is_empty()));
    assert!(plan.has_promotion_fallback(1));
    assert!(!plan.admits_placement_source_order(1));
}

#[test]
fn aggregate_resource_bytes_are_accounted_before_admission() {
    let mut plan = GraphicsFramePlan::empty();
    plan.push_resource(resource()).expect("resource");
    let second =
        GraphicsFrameResource::new(PaintResourceRef::image(2, 1).expect("resource"), 2, 2, [1; 16])
            .expect("resource");
    plan.push_resource(second).expect("resource");
    assert_eq!(plan.resource_bytes(), 32);
    plan.validate().expect("byte accounting");
}

#[test]
fn resource_admission_names_dimension_and_decoded_byte_budgets() {
    let image = PaintResourceRef::image(1, 1).expect("image resource");
    let dimension_budget =
        GraphicsBudget::with_bounds(16, 8, 1, 2, 2, 2, 2, 2, 1).expect("dimension budget");
    let error =
        GraphicsFrameResource::from_bytes_with_budget(image, 2, 1, &[0; 8], dimension_budget)
            .expect_err("width budget");
    assert_eq!(error.kind(), GraphicsFramePlanErrorKind::LimitExceeded);
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Width));
    assert!(error.message().contains("width"));

    let bytes_budget =
        GraphicsBudget::with_bounds(4, 8, 2, 2, 4, 2, 2, 2, 1).expect("decoded-byte budget");
    let error = GraphicsFrameResource::from_bytes_with_budget(image, 2, 1, &[0; 8], bytes_budget)
        .expect_err("decoded-byte budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
    assert!(error.message().contains("decoded bytes"));
}

#[test]
fn plan_rejects_resource_surface_and_placement_counts_without_mutation() {
    let image = PaintResourceRef::image(1, 1).expect("image resource");
    let second_image = PaintResourceRef::image(2, 1).expect("image resource");
    let resource_budget =
        GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 1, 2, 2, 1).expect("resource budget");
    let mut resource_plan = GraphicsFramePlan::empty_with_budget(resource_budget).expect("plan");
    resource_plan
        .push_resource(
            GraphicsFrameResource::from_bytes_with_budget(image, 1, 1, &[0; 4], resource_budget)
                .expect("resource"),
        )
        .expect("first resource");
    let error = resource_plan
        .push_resource(
            GraphicsFrameResource::from_bytes_with_budget(
                second_image,
                1,
                1,
                &[0; 4],
                resource_budget,
            )
            .expect("resource"),
        )
        .expect_err("resource budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Resources));
    assert_eq!(resource_plan.resources().len(), 1);

    let budget = GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 2, 2, 1, 1).expect("surface budget");
    let first = GraphicsFrameResource::from_bytes_with_budget(image, 1, 1, &[0; 4], budget)
        .expect("first resource");
    let second = GraphicsFrameResource::from_bytes_with_budget(second_image, 1, 1, &[0; 4], budget)
        .expect("second resource");
    let mut plan = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
    plan.push_resource(first).expect("first resource");
    let error = plan.push_resource(second).expect_err("surface budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Surfaces));
    assert_eq!(plan.resources().len(), 1);

    let placement_budget =
        GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 2, 1, 2, 1).expect("placement budget");
    let mut plan = GraphicsFramePlan::empty_with_budget(placement_budget).expect("plan");
    let resource =
        GraphicsFrameResource::from_bytes_with_budget(image, 1, 1, &[0; 4], placement_budget)
            .expect("resource");
    plan.push_resource(resource).expect("resource");
    plan.push_placement(GraphicsFramePlacement::new(1, image, PaintRect::new(0, 0, 1, 1)))
        .expect("placement");
    let error = plan
        .push_placement(GraphicsFramePlacement::new(2, image, PaintRect::new(1, 0, 1, 1)))
        .expect_err("placement budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Placements));
    assert_eq!(plan.placements().len(), 1);
}

#[test]
fn plan_preflights_encoded_bytes_and_in_flight_uploads() {
    let budget = GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 1, 1, 1, 1).expect("upload budget");
    let plan = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
    let error = plan.preflight_encoded_bytes(9).expect_err("encoded budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::EncodedBytes));
    assert!(error.message().contains("encoded bytes"));
    let error = plan.preflight_in_flight_uploads(2).expect_err("in-flight upload budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::InFlightUploads));
    assert!(error.message().contains("in-flight upload"));
}

#[test]
fn paint_and_resources_reserve_the_same_aggregate_decoded_budget() {
    let bounds = PaintRect::new(0, 0, 2, 2);
    let text = PaintNode::native_text_with_source(
        PaintResourceRef::native_text(7, 1).expect("text resource"),
        bounds,
        NativeTextSource::new("text").expect("text source"),
    );
    let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, 1)).expect("clip");
    let paint = PaintIR::from_nodes(vec![PaintNode::clip_chain(clip, vec![text])]).expect("paint");
    let budget = GraphicsBudget::with_bounds(19, 8, 2, 2, 4, 2, 2, 2, 1).expect("budget");
    let resource = resource();
    let reference = resource.resource();

    let mut paint_first = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
    paint_first = paint_first.with_paint(paint.clone()).expect("paint admission");
    assert!(paint_first.promotion_bytes() > 0);
    let error = paint_first.push_resource(resource.clone()).expect_err("aggregate budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
    assert!(paint_first.resources().is_empty());

    let mut resource_first = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
    resource_first.push_resource(resource).expect("resource admission");
    let error = resource_first.clone().with_paint(paint).expect_err("aggregate budget");
    assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
    assert_eq!(resource_first.resources().len(), 1);
    assert_eq!(resource_first.resources()[0].resource(), reference);

    let profile_error = resource_first
        .with_paint_profile(
            paint_first.paint().cloned().expect("paint"),
            RasterPromotionProfile::conservative(),
        )
        .expect_err("aggregate budget");
    assert_eq!(profile_error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
}

#[test]
fn reference_scene_builds_one_plan_and_forced_cell_artifacts() {
    let paint = reference_paint();
    let geometry = reference_geometry();
    let image = PaintResourceRef::image(7, 1).expect("image resource");
    let cells = PaintResourceRef::cell_surface(9, 1).expect("cell resource");
    let text = PaintResourceRef::native_text(8, 1).expect("text resource");
    let style = reference_style();
    let fallback = crate::cell_lowering::lower(Some(&style), &paint).expect("style fallback");
    let fallback = fallback.style().expect("style fallback artifact");
    assert_eq!(fallback.layout(), style.layout());
    assert_eq!(fallback.overflow(), crate::LayoutOverflow::Scroll);
    assert_eq!(fallback.paint().background(), PaintColor::rgb(20, 48, 90));
    assert_eq!(fallback.paint().radius(), 2);
    assert_eq!(fallback.stacking(), crate::StackingMetadata::isolated(2, 3));

    assert_reference_paint(&paint);

    let raster = reference_raster(&paint);
    let resource = GraphicsFrameResource::from_surface(image, &raster).expect("raster resource");
    assert_eq!(resource.byte_len(), 16 * 8 * crate::RGBA_BYTES_PER_PIXEL);
    assert_eq!(resource.rgba(), raster.data());
    assert!(raster.data().chunks_exact(4).any(|pixel| pixel[3] != 0));
    let samples = [
        raster.pixel(0, 0),
        raster.pixel(1, 1),
        raster.pixel(5, 4),
        raster.pixel(10, 6),
        raster.pixel(15, 7),
    ];
    assert_eq!(
        samples,
        [
            Some([0, 0, 0, 18]),
            Some([0, 0, 0, 71]),
            Some([42, 89, 145, 255]),
            Some([0, 0, 0, 160]),
            Some([0, 0, 0, 0]),
        ]
    );

    let mut plan = GraphicsFramePlan::for_geometry_with_paint_profile(
        &geometry,
        paint.clone(),
        RasterPromotionProfile::supported(),
    )
    .expect("graphics plan paint");
    plan.push_resource(resource).expect("graphics plan resource");
    plan.push_placement(
        GraphicsFramePlacement::new(1, image, PaintRect::new(0, 0, 13, 9))
            .with_visible_destination(Some(PaintRect::new(3, 2, 6, 5)))
            .with_crop(GraphicsFrameCrop::new(2, 1, 12, 6))
            .with_z_index(-1)
            .with_source_order(0),
    )
    .expect("first placement");
    plan.push_placement(
        GraphicsFramePlacement::new(2, image, PaintRect::new(16, 16, 13, 9))
            .with_visible_destination(Some(PaintRect::new(19, 18, 6, 5)))
            .with_crop(GraphicsFrameCrop::new(2, 1, 12, 6))
            .with_z_index(1)
            .with_source_order(1),
    )
    .expect("second placement");
    plan.set_damage([PaintRect::new(1, 1, 10, 6)]).expect("graphics damage");
    plan.validate().expect("complete graphics plan");
    let mut engine = Engine::new();
    let committed = engine
        .commit_frame_with_graphics_plan(FramePipelineOptions::new(10), plan.clone())
        .expect("committed graphics frame");
    assert_eq!(committed.graphics(), &plan);
    assert_eq!(plan.resources().len(), 1);
    assert_eq!(plan.placements().len(), 2);
    assert_eq!(
        plan.placements().iter().map(|placement| placement.resource()).collect::<Vec<_>>(),
        vec![image, image]
    );
    assert_eq!(plan.resource_bytes(), raster.data().len());
    assert_eq!(plan.promotion().expect("promotion plan").promotions().len(), 0);
    assert_eq!(plan.promotion().expect("promotion plan").fallbacks().len(), 0);

    let lowered = crate::cell_lowering::lower(None, &paint).expect("forced-cell lowering");
    assert_eq!(lowered.nodes().len(), paint.node_count());
    assert_eq!(
        lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
        vec![
            crate::cell_lowering::CellOmissionReason::BlurredShadow,
            crate::cell_lowering::CellOmissionReason::Image,
            crate::cell_lowering::CellOmissionReason::Image,
        ]
    );
    assert!(lowered.nodes().iter().any(|node| matches!(
        node.operation(),
        crate::cell_lowering::CellLoweredOperation::NativeText { .. }
    )));
    assert!(lowered.nodes().iter().any(|node| matches!(
        node.operation(),
        crate::cell_lowering::CellLoweredOperation::NativeCell { .. }
    )));
    let mut frames = BTreeMap::new();
    frames.insert(text, text_frame("Kitty", 8, 3));
    frames.insert(cells, text_frame("CELL", 12, 2));
    let surfaces = lowered.native_surfaces(&frames).expect("native cell surfaces");
    let composed = compose(12, 8, &surfaces).expect("forced-cell composition");
    assert_eq!(composed.screen().text_at(0, 0), Some("C"));
    assert_eq!(composed.screen().text_at(3, 2), Some("K"));
}
