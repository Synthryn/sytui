use std::error::Error;

use sytui_engine::{
    CURRENT_CUSTOM_PAINT_REVISION, CellOperation, CompositeClip, CustomPaintCellFallback,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintPathCommand, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemanticRole,
    CustomPaintSemantics, PaintColor, PaintIR, PaintNode, PaintPoint, PaintRect,
    RendererBackendKind, RendererCapabilities, RendererInput, RendererNodeOutcome,
    plan_cross_plane_damage, plan_renderer_backend,
};

fn semantics() -> Result<CustomPaintSemantics, Box<dyn Error>> {
    Ok(CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "sparkline")?
        .with_value("42")?)
}

fn registry(fallback: CustomPaintFallback) -> Result<CustomPaintRegistry, Box<dyn Error>> {
    let registration = CustomPaintRegistration::new(
        "charts.sparkline",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayloadKind::Path,
        fallback,
    )?;
    let mut registry = CustomPaintRegistry::new();
    registry.register(registration)?;
    Ok(registry)
}

fn path() -> CustomPaintPayload {
    CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(PaintPoint::new(0, 2)),
            CustomPaintPathCommand::LineTo(PaintPoint::new(4, 0)),
        ],
        fill: PaintColor::rgb(1, 2, 3),
    }
}

fn node(
    registry: &CustomPaintRegistry,
    geometry: CustomPaintGeometry,
) -> Result<sytui_engine::CustomPaintNode, Box<dyn Error>> {
    Ok(registry.instantiate(
        "charts.sparkline",
        CURRENT_CUSTOM_PAINT_REVISION,
        path(),
        geometry,
        semantics()?,
    )?)
}

#[test]
fn registered_custom_nodes_keep_identity_geometry_semantics_and_order() -> Result<(), Box<dyn Error>>
{
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let geometry = CustomPaintGeometry::new(
        PaintRect::new(0, 0, 8, 4),
        Some(PaintRect::new(2, 1, 4, 2)),
        PaintRect::new(0, 0, 8, 4),
    );
    let custom = node(&registry, geometry)?;
    assert_eq!(custom.id().as_str(), "charts.sparkline");
    assert_eq!(custom.revision(), CURRENT_CUSTOM_PAINT_REVISION);
    assert_eq!(custom.semantics().role(), CustomPaintSemanticRole::Graphic);
    assert_eq!(custom.semantics().value(), Some("42"));
    assert_eq!(custom.visible_bounds(), Some(PaintRect::new(2, 1, 4, 2)));

    let paint = PaintIR::from_nodes(vec![PaintNode::custom(custom)])?;
    assert_eq!(paint.node_count(), 1);
    assert_eq!(paint.effective_bounds(), Some(PaintRect::new(2, 1, 4, 2)));
    let enters = paint.events().filter(|event| event.is_enter()).collect::<Vec<_>>();
    assert_eq!(enters.len(), 1);
    assert_eq!(enters[0].source_order(), 0);
    assert_eq!(enters[0].node().kind(), sytui_engine::PaintNodeKind::Custom);
    assert!(!paint.serialize_debug().contains('\u{1b}'));
    Ok(())
}

#[test]
fn cell_fallback_is_typed_and_capability_only_nodes_are_explicitly_unsupported()
-> Result<(), Box<dyn Error>> {
    let cell_registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let cell_paint = PaintIR::from_nodes(vec![PaintNode::custom(node(
        &cell_registry,
        CustomPaintGeometry::new(
            PaintRect::new(0, 0, 8, 4),
            Some(PaintRect::new(2, 1, 4, 2)),
            PaintRect::new(0, 0, 8, 4),
        ),
    )?)])?;
    let graphics = sytui_engine::GraphicsFramePlan::empty();
    let capabilities = RendererCapabilities::cell_only(1);
    let cell_plan = plan_renderer_backend(
        RendererBackendKind::Cell,
        &RendererInput::new(&cell_paint, &graphics, &capabilities),
    )?;
    assert!(matches!(
        cell_plan.node_result(0).expect("custom node").outcome(),
        RendererNodeOutcome::Cell
    ));
    assert!(matches!(
        cell_plan.cell().nodes()[0].operation(),
        CellOperation::CustomFallback { .. }
    ));
    assert_eq!(cell_plan.cell().nodes()[0].clip(), Some(CompositeClip::new(2, 1, 4, 2)));

    let unsupported_registry = registry(CustomPaintFallback::unsupported(
        sytui_engine::CustomPaintCapability::KittyGraphics,
    ))?;
    let unsupported_paint = PaintIR::from_nodes(vec![PaintNode::custom(node(
        &unsupported_registry,
        CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
    )?)])?;
    let unsupported_plan = plan_renderer_backend(
        RendererBackendKind::Cell,
        &RendererInput::new(&unsupported_paint, &graphics, &capabilities),
    )?;
    assert!(matches!(
        unsupported_plan.node_result(0).expect("custom node").outcome(),
        RendererNodeOutcome::Unsupported { .. }
    ));
    Ok(())
}

#[test]
fn declared_custom_damage_clears_old_and_new_regions() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let previous = PaintIR::from_nodes(vec![PaintNode::custom(node(
        &registry,
        CustomPaintGeometry::new(PaintRect::new(0, 0, 4, 2), None, PaintRect::new(0, 0, 8, 4)),
    )?)])?;
    let current = PaintIR::from_nodes(vec![PaintNode::custom(node(
        &registry,
        CustomPaintGeometry::new(PaintRect::new(0, 0, 4, 2), None, PaintRect::new(0, 0, 14, 12)),
    )?)])?;
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current))?;
    assert_eq!(damage.all().bounds(), Some(PaintRect::new(0, 0, 14, 12)));
    assert_eq!(damage.effect_outset().previous(), Some(PaintRect::new(0, 0, 8, 4)));
    assert_eq!(damage.effect_outset().current(), Some(PaintRect::new(0, 0, 14, 12)));
    Ok(())
}

#[test]
fn malformed_registration_and_payloads_fail_before_paint_admission() -> Result<(), Box<dyn Error>> {
    let mut registry = CustomPaintRegistry::new();
    let missing_fallback = CustomPaintRegistration::try_new(
        "charts.missing",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayloadKind::Solid,
        None,
    )?;
    assert_eq!(
        registry.register(missing_fallback).expect_err("fallback required").kind(),
        sytui_engine::CustomPaintErrorKind::MissingFallback
    );
    assert!(
        registry
            .node(
                "unknown",
                CURRENT_CUSTOM_PAINT_REVISION,
                CustomPaintPayload::Solid { color: PaintColor::default() },
                PaintRect::new(0, 0, 1, 1),
                None,
                PaintRect::new(0, 0, 1, 1),
                CustomPaintSemantics::new("unknown")?,
            )
            .is_err()
    );
    Ok(())
}
