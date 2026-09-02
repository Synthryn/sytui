use std::error::Error;

use sytui_engine::{
    CURRENT_CUSTOM_PAINT_REVISION, CellOperation, CompositeClip, CustomPaintCellFallback,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintPathCommand, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemanticRole,
    CustomPaintSemantics, PaintColor, PaintIR, PaintNode, PaintPoint, PaintRect, PaintTransform,
    RendererBackendKind, RendererCapabilities, RendererInput, RendererNodeOutcome,
    plan_cross_plane_damage, plan_renderer_backend,
};

fn semantics() -> Result<CustomPaintSemantics, Box<dyn Error>> {
    Ok(CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "sparkline")?
        .with_value("42")?)
}

fn registry(fallback: CustomPaintFallback) -> Result<CustomPaintRegistry, Box<dyn Error>> {
    registry_with_schema(CustomPaintPayloadKind::Path, fallback, "charts.sparkline")
}

fn registry_with_schema(
    payload: CustomPaintPayloadKind,
    fallback: CustomPaintFallback,
    id: &str,
) -> Result<CustomPaintRegistry, Box<dyn Error>> {
    let registration =
        CustomPaintRegistration::new(id, CURRENT_CUSTOM_PAINT_REVISION, payload, fallback)?;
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

fn solid_node(
    registry: &CustomPaintRegistry,
    geometry: CustomPaintGeometry,
) -> Result<sytui_engine::CustomPaintNode, Box<dyn Error>> {
    Ok(registry.instantiate(
        "charts.sparkline",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(4, 5, 6) },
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
fn custom_damage_follows_ancestor_transform_and_clip() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let scene = |translation_x: i32| -> Result<PaintIR, Box<dyn Error>> {
        let custom = node(
            &registry,
            CustomPaintGeometry::new(
                PaintRect::new(0, 0, 4, 2),
                Some(PaintRect::new(1, 0, 2, 2)),
                PaintRect::new(0, 0, 8, 4),
            ),
        )?;
        let transform = PaintNode::transform(
            PaintRect::new(0, 0, 8, 4),
            PaintTransform::new(2, 0, 0, 2, translation_x, 3),
            vec![PaintNode::custom(custom)],
        );
        Ok(PaintIR::from_nodes(vec![PaintNode::clip(
            PaintRect::new(0, 0, 40, 20),
            vec![transform],
        )])?)
    };
    let previous = scene(4)?;
    let current = scene(8)?;
    let damage = plan_cross_plane_damage(Some(&previous), Some(&current))?;
    assert_eq!(damage.effect_outset().previous(), Some(PaintRect::new(4, 3, 16, 8)));
    assert_eq!(damage.effect_outset().current(), Some(PaintRect::new(8, 3, 16, 8)));
    assert_eq!(damage.all().bounds(), Some(PaintRect::new(0, 0, 40, 20)));
    Ok(())
}

#[test]
fn paint_list_rejects_conflicting_cross_registry_schemas() -> Result<(), Box<dyn Error>> {
    let first = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let second = registry_with_schema(
        CustomPaintPayloadKind::Solid,
        CustomPaintFallback::cell(CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3))),
        "charts.sparkline",
    )?;
    let first_node = node(&first, CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)))?;
    let second_node =
        solid_node(&second, CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)))?;
    assert_ne!(first_node.authority(), second_node.authority());
    let mut paint = PaintIR::new();
    paint.push(PaintNode::custom(first_node))?;
    let error =
        paint.push(PaintNode::custom(second_node)).expect_err("same identity with another schema");
    assert_eq!(error.kind(), sytui_engine::PaintErrorKind::InvalidInput);
    assert_eq!(paint.len(), 1);
    paint.validate()?;
    Ok(())
}

#[test]
fn paint_list_rejects_same_schema_from_a_different_registry() -> Result<(), Box<dyn Error>> {
    let first = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let second = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let first_node = node(&first, CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)))?;
    let second_node = node(&second, CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)))?;
    assert_eq!(first_node.registration(), second_node.registration());
    assert_ne!(first_node.authority(), second_node.authority());
    let mut paint = PaintIR::new();
    paint.push(PaintNode::custom(first_node))?;
    let error =
        paint.push(PaintNode::custom(second_node)).expect_err("same schema with another registry");
    assert_eq!(error.kind(), sytui_engine::PaintErrorKind::InvalidInput);
    assert_eq!(paint.len(), 1);
    paint.validate()?;
    Ok(())
}

#[test]
fn paint_list_persists_and_checks_custom_usage_counters() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let payload = CustomPaintPayload::Path {
        commands: (0..2_048)
            .flat_map(|_| {
                [
                    CustomPaintPathCommand::MoveTo(PaintPoint::new(0, 0)),
                    CustomPaintPathCommand::LineTo(PaintPoint::new(1, 1)),
                ]
            })
            .collect(),
        fill: PaintColor::rgb(1, 2, 3),
    };
    let mut paths = PaintIR::new();
    for _ in 0..16 {
        let node = registry.instantiate(
            "charts.sparkline",
            CURRENT_CUSTOM_PAINT_REVISION,
            payload.clone(),
            CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
            semantics()?,
        )?;
        paths.push(PaintNode::custom(node))?;
    }
    assert_eq!(paths.custom_path_commands(), sytui_engine::MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS);
    paths.validate()?;
    let overflow = registry.instantiate(
        "charts.sparkline",
        CURRENT_CUSTOM_PAINT_REVISION,
        payload,
        CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
        semantics()?,
    )?;
    let error = paths.push(PaintNode::custom(overflow)).expect_err("path aggregate bound");
    assert_eq!(error.kind(), sytui_engine::PaintErrorKind::LimitExceeded);
    assert_eq!(paths.custom_path_commands(), sytui_engine::MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS);
    paths.validate()?;
    Ok(())
}

#[test]
fn paint_list_rejects_aggregate_custom_text_and_semantic_limits() -> Result<(), Box<dyn Error>> {
    let text_registry = registry_with_schema(
        CustomPaintPayloadKind::Text,
        CustomPaintFallback::cell(CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3))),
        "charts.text",
    )?;
    let text = "x".repeat(sytui_engine::MAX_CUSTOM_PAINT_TEXT_BYTES);
    let mut texts = PaintIR::new();
    for _ in 0..256 {
        let node = text_registry.instantiate(
            "charts.text",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayload::Text { text: text.clone() },
            CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
            semantics()?,
        )?;
        texts.push(PaintNode::custom(node))?;
    }
    assert_eq!(texts.custom_text_bytes(), sytui_engine::MAX_CUSTOM_PAINT_LIST_TEXT_BYTES);
    texts.validate()?;
    let node = text_registry.instantiate(
        "charts.text",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Text { text },
        CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
        semantics()?,
    )?;
    assert_eq!(
        texts.push(PaintNode::custom(node)).expect_err("text aggregate bound").kind(),
        sytui_engine::PaintErrorKind::LimitExceeded
    );
    assert_eq!(texts.custom_text_bytes(), sytui_engine::MAX_CUSTOM_PAINT_LIST_TEXT_BYTES);

    let semantic_registry = registry_with_schema(
        CustomPaintPayloadKind::Solid,
        CustomPaintFallback::cell(CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3))),
        "charts.semantic",
    )?;
    let label = "s".repeat(sytui_engine::MAX_CUSTOM_PAINT_TEXT_BYTES);
    let mut semantics_list = PaintIR::new();
    for _ in 0..256 {
        let node = semantic_registry.instantiate(
            "charts.semantic",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
            CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
            CustomPaintSemantics::new(label.clone())?,
        )?;
        semantics_list.push(PaintNode::custom(node))?;
    }
    assert_eq!(
        semantics_list.custom_semantic_bytes(),
        sytui_engine::MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES
    );
    semantics_list.validate()?;
    let node = semantic_registry.instantiate(
        "charts.semantic",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
        CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4)),
        CustomPaintSemantics::new(label)?,
    )?;
    assert_eq!(
        semantics_list.push(PaintNode::custom(node)).expect_err("semantic aggregate bound").kind(),
        sytui_engine::PaintErrorKind::LimitExceeded
    );
    assert_eq!(
        semantics_list.custom_semantic_bytes(),
        sytui_engine::MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES
    );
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
