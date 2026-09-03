#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::error::Error;

use sytui_engine::{
    GraphicsFramePlan, NativeTextSource, PaintColor, PaintNode, PaintRect, PaintResourceRef,
    RendererBackendKind, RendererCapabilities, RendererInput, StyleCascadeInput, StyleCascadeLayer,
    StyleEnvironment, StyleValue, StyleValueInspection, StyleVariantInspectionSource,
    canonical_style_catalog, inspect_environment_variants, inspect_graphics_frame,
    inspect_paint_ir, inspect_paint_ir_with_outputs, inspect_renderer_backend,
    inspect_resolved_style, inspect_style_cascade, inspect_typed_style,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().map_err(|error| error.to_string()).expect("canonical catalog")
}

fn property(name: &str) -> sytui_engine::StylePropertyId {
    catalog()
        .get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, name)
        .map(sytui_engine::StyleCatalogEntry::id)
        .expect("catalog property")
}

fn text_resource(id: u64) -> Result<PaintResourceRef, Box<dyn Error>> {
    Ok(PaintResourceRef::native_text(id, 1)?)
}

#[test]
fn resolved_style_inspection_explains_winner_and_redacts_theme_value() -> Result<(), Box<dyn Error>>
{
    let mut input = StyleCascadeInput::new();
    input.push(
        StyleCascadeLayer::Class,
        property("background-color"),
        StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Token("secret-theme".into())),
    )?;
    input.push(
        StyleCascadeLayer::Inline,
        property("background-color"),
        StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Token("private-theme".into())),
    )?;
    let resolved = sytui_engine::StyleCascade::new(catalog()).resolve(&input)?;
    let snapshot = inspect_resolved_style(catalog(), &resolved);
    assert_eq!(snapshot, inspect_style_cascade(catalog(), &input)?);
    let background = snapshot.property(property("background-color")).ok_or("missing property")?;

    assert_eq!(background.winner().layer(), StyleCascadeLayer::Inline);
    assert_eq!(background.winner().order(), 1);
    assert_eq!(background.degradation().reason_code(), "direct-cell");
    assert!(matches!(background.value(), StyleValueInspection::SemanticColor { token: true }));
    let debug = format!("{snapshot:?}");
    assert!(!debug.contains("secret-theme"));
    assert!(!debug.contains("private-theme"));
    assert_eq!(snapshot, inspect_resolved_style(catalog(), &resolved));
    Ok(())
}

#[test]
fn typed_style_inspection_retains_scalar_units_without_slot_expression()
-> Result<(), Box<dyn Error>> {
    let typed = sytui_engine::StyleClassCascadeCompiler::new(catalog())
        .compile_class_source("w-[12vw] h-(--private-height)")?;
    let snapshot = inspect_typed_style(catalog(), &typed);
    let width = snapshot.property(property("width")).ok_or("missing width")?;
    let height = snapshot.property(property("height")).ok_or("missing height")?;
    assert!(matches!(
        width.value(),
        StyleValueInspection::Length(
            sytui_engine::StyleLengthInspection::Percent(1_200)
                | sytui_engine::StyleLengthInspection::Viewport { basis_points: 1_200, .. },
        )
    ));
    assert!(matches!(height.value(), StyleValueInspection::Slot { .. }));
    let debug = format!("{snapshot:?}");
    assert!(!debug.contains("private-height"));
    Ok(())
}

#[test]
fn environment_variant_inspection_reports_active_and_fail_closed_predicates() {
    let generation = 9;
    let capabilities = sytui_engine::StyleCapabilityEvidence::new(
        sytui_engine::StyleCapabilityTier::Media,
        generation,
    )
    .with_color_depth(sytui_engine::StyleColorDepth::TrueColor);
    let environment = StyleEnvironment::for_generation(
        generation,
        capabilities,
        sytui_engine::StyleRouteEvidence::new(sytui_engine::StyleRouteKind::Local, generation),
        sytui_engine::StyleMotionEvidence::new(
            sytui_engine::StyleMotionPreference::Standard,
            generation,
        ),
    );
    let snapshot = inspect_environment_variants(environment, &["media", "ssh", "not-a-variant"]);
    assert_eq!(snapshot.source(), StyleVariantInspectionSource::Environment);
    assert!(snapshot.variants()[0].is_active());
    assert!(!snapshot.variants()[1].is_active());
    assert_eq!(snapshot.variants()[1].reason_code(), Some("route-mismatch"));
    assert_eq!(snapshot.variants()[2].code(), "unknown");
    assert_eq!(snapshot.variants()[2].reason_code(), Some("variant-unsupported"));
}

#[test]
fn paint_inspection_reports_promotion_reason_and_semantic_source_without_text_payload()
-> Result<(), Box<dyn Error>> {
    let bounds = PaintRect::new(0, 0, 8, 4);
    let source = NativeTextSource::new("private text")?;
    let text = PaintNode::native_text_with_source(text_resource(1)?, bounds, source);
    let paint =
        sytui_engine::PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds, 128, vec![text])])?;
    let snapshot = inspect_paint_ir(&paint)?;

    assert_eq!(snapshot.node_count(), 2);
    assert_eq!(snapshot.nodes().len(), 2);
    assert_eq!(snapshot.promotions().len(), 1);
    assert_eq!(snapshot.promotions()[0].source(), sytui_engine::PaintTextSourceCategory::Semantic);
    assert_eq!(snapshot.promotions()[0].reasons(), &["opacity"]);
    assert_eq!(snapshot.nodes()[1].promotion_reasons(), &["opacity"]);
    let debug = format!("{snapshot:?}");
    assert!(!debug.contains("private text"));
    assert_eq!(snapshot, inspect_paint_ir(&paint)?);
    Ok(())
}

#[test]
fn graphics_and_backend_inspection_are_bounded_and_include_damage() -> Result<(), Box<dyn Error>> {
    let mut graphics = GraphicsFramePlan::empty();
    graphics.set_damage([bounds(), PaintRect::new(10, 0, 2, 2)])?;
    let graphics_snapshot = inspect_graphics_frame(&graphics);
    assert_eq!(graphics_snapshot.damage_region_count(), 2);
    assert_eq!(graphics_snapshot.all().regions().len(), 2);
    assert!(graphics_snapshot.all().changed());
    assert_eq!(graphics_snapshot.resource_count(), 0);

    let paint = sytui_engine::PaintIR::from_nodes(vec![PaintNode::rect(
        bounds(),
        PaintColor::rgba(1, 2, 3, 255),
    )])?;
    let capabilities = RendererCapabilities::cell_only(1);
    let input = RendererInput::new(&paint, &graphics, &capabilities);
    let backend = sytui_engine::plan_renderer_backend(RendererBackendKind::KittyGraphics, &input)?;
    let backend_snapshot = inspect_renderer_backend(&backend);
    assert_eq!(backend_snapshot.requested_backend(), RendererBackendKind::KittyGraphics);
    assert_eq!(backend_snapshot.selected_backend(), RendererBackendKind::Cell);
    assert!(backend_snapshot.is_fallback());
    assert_eq!(backend_snapshot.fallbacks().len(), 1);
    assert_eq!(backend_snapshot.fallbacks()[0].reason().as_str(), "missing_geometry");
    Ok(())
}

#[test]
fn environment_inspection_marks_bounded_input() {
    let prefixes = vec!["cell"; sytui_engine::MAX_STYLE_INSPECTION_VARIANTS + 1];
    let snapshot = inspect_environment_variants(StyleEnvironment::unknown(1), &prefixes);
    assert_eq!(snapshot.variants().len(), sytui_engine::MAX_STYLE_INSPECTION_VARIANTS);
    assert!(snapshot.truncated());
}

#[test]
fn paint_outputs_must_share_the_same_frame_and_paint_identity() -> Result<(), Box<dyn Error>> {
    let paint = sytui_engine::PaintIR::from_nodes(vec![PaintNode::rect(
        bounds(),
        PaintColor::rgb(1, 2, 3),
    )])?;
    let other_paint = sytui_engine::PaintIR::from_nodes(vec![PaintNode::rect(
        bounds(),
        PaintColor::rgb(4, 5, 6),
    )])?;
    let graphics = GraphicsFramePlan::empty().with_paint(paint.clone())?.with_revision(7);
    let other_graphics =
        GraphicsFramePlan::empty().with_paint(other_paint.clone())?.with_revision(7);
    let capabilities = RendererCapabilities::cell_only(1);
    let other_input = RendererInput::new(&other_paint, &other_graphics, &capabilities);
    let independent_backend =
        sytui_engine::plan_renderer_backend(RendererBackendKind::Cell, &other_input)?;

    let error = inspect_paint_ir_with_outputs(&paint, Some(&other_graphics), None)
        .expect_err("mismatched graphics paint must fail closed");
    assert_eq!(error.kind(), sytui_engine::StyleInspectionErrorKind::InvalidInput);
    let error = inspect_paint_ir_with_outputs(&paint, Some(&graphics), Some(&independent_backend))
        .expect_err("mismatched backend paint must fail closed");
    assert_eq!(error.kind(), sytui_engine::StyleInspectionErrorKind::InvalidInput);

    let same_input = RendererInput::new(&paint, &graphics, &capabilities);
    let backend = sytui_engine::plan_renderer_backend(RendererBackendKind::Cell, &same_input)?;
    let inspected = inspect_paint_ir_with_outputs(&paint, Some(&graphics), Some(&backend))?;
    assert!(inspected.graphics().is_some());
    assert!(inspected.backend().is_some());

    let later_graphics =
        GraphicsFramePlan::empty().with_paint(other_paint.clone())?.with_revision(8);
    let later_input = RendererInput::new(&other_paint, &later_graphics, &capabilities);
    let later_backend =
        sytui_engine::plan_renderer_backend(RendererBackendKind::Cell, &later_input)?;
    let error =
        inspect_paint_ir_with_outputs(&other_paint, Some(&other_graphics), Some(&later_backend))
            .expect_err("mismatched frame revision must fail closed");
    assert_eq!(error.kind(), sytui_engine::StyleInspectionErrorKind::InvalidInput);
    Ok(())
}

fn bounds() -> PaintRect {
    PaintRect::new(0, 0, 8, 4)
}
