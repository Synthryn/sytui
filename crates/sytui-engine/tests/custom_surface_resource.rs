use std::error::Error;

use sytui_engine::{
    CURRENT_CUSTOM_PAINT_REVISION, CustomCellSurface, CustomCellSurfaceInput,
    CustomPaintCellFallback, CustomPaintFallback, CustomPaintGeometry, CustomPaintNode,
    CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry,
    CustomPaintSemanticRole, CustomPaintSemantics, CustomRasterSurface, CustomRasterSurfaceInput,
    CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput,
    CustomSurfaceResourceErrorKind, CustomSurfaceUpdateRate, GraphicsBudget,
    GraphicsEvictionManager, GraphicsEvictionPolicy, GraphicsFramePlan, NativeTextSource,
    PaintColor, PaintNode, PaintRect, PaintResourceRef, RendererCapabilities,
    RendererCapabilityEvidence, RendererCapabilityState,
};

fn registry(fallback: CustomPaintFallback) -> Result<CustomPaintRegistry, Box<dyn Error>> {
    let registration = CustomPaintRegistration::new(
        "demo.surface",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayloadKind::Solid,
        fallback,
    )?;
    let mut registry = CustomPaintRegistry::new();
    registry.register(registration)?;
    Ok(registry)
}

fn node(
    registry: &CustomPaintRegistry,
    bounds: PaintRect,
) -> Result<CustomPaintNode, Box<dyn Error>> {
    Ok(registry.instantiate(
        "demo.surface",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
        CustomPaintGeometry::from_bounds(bounds),
        CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "demo")?,
    )?)
}

fn render_input(columns: u32, rows: u32) -> CustomSurfaceRenderInput {
    CustomSurfaceRenderInput {
        columns,
        rows,
        clip: CustomSurfaceRect { column: 0, row: 0, width: columns, height: rows },
        origin: CustomSurfacePoint { column: 0, row: 0 },
        profile: String::from("sytui-unicode-17-narrow-v1"),
        cells: Vec::new(),
        runs: Vec::new(),
        limits: CustomSurfaceLimits {
            max_cells: 32,
            max_output_spans: 64,
            max_runs: 32,
            max_text_bytes: 1024,
            max_text_units: 1024,
        },
    }
}

fn semantic() -> Result<NativeTextSource, Box<dyn Error>> {
    Ok(NativeTextSource::new("demo semantic")?)
}

fn raster_input(
    resource: PaintResourceRef,
    bounds: PaintRect,
    update_rate: CustomSurfaceUpdateRate,
) -> Result<CustomRasterSurfaceInput, Box<dyn Error>> {
    Ok(CustomRasterSurfaceInput::new(
        resource,
        2,
        1,
        vec![1, 2, 3, 255, 4, 5, 6, 255],
        bounds,
        bounds,
        semantic()?,
    )
    .with_update_rate(update_rate))
}

#[test]
fn cell_surface_keeps_native_continuation_and_paint_identity_checked() -> Result<(), Box<dyn Error>>
{
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let mut request = render_input(2, 1);
    request.cells.push(sytui_engine::CustomSurfaceCellInput {
        column: 0,
        row: 0,
        text: String::from("界"),
        text_utf16: "界".encode_utf16().collect(),
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let output = sytui_engine::render_custom_surface(request)?;
    let surface = CustomCellSurface::new(
        &node(&registry, bounds)?,
        CustomCellSurfaceInput::new(
            PaintResourceRef::cell_surface(7, 1)?,
            bounds,
            bounds,
            output,
            semantic()?,
        ),
    )?;
    assert_eq!(surface.resource().kind(), sytui_engine::PaintResourceKind::CellSurface);
    assert_eq!(surface.paint_node().kind(), sytui_engine::PaintNodeKind::CellSurface);
    assert_eq!(surface.output().cells[0].width, 2);

    let mut run_request = render_input(3, 1);
    run_request.runs.push(sytui_engine::CustomSurfaceRunInput {
        column: 0,
        row: 0,
        text: String::from("abc"),
        text_utf16: "abc".encode_utf16().collect(),
        wrap: false,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let run_output = sytui_engine::render_custom_surface(run_request)?;
    let run_surface = CustomCellSurface::new(
        &node(&registry, PaintRect::new(0, 0, 3, 1))?,
        CustomCellSurfaceInput::new(
            PaintResourceRef::cell_surface(15, 1)?,
            PaintRect::new(0, 0, 3, 1),
            PaintRect::new(0, 0, 3, 1),
            run_output,
            semantic()?,
        ),
    )?;
    assert_eq!(run_surface.output().runs[0].width, 3);
    Ok(())
}

#[test]
fn raster_surface_is_capability_gated_and_preserves_cell_fallback() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let raster = CustomRasterSurface::admit(
        &node(&registry, bounds)?,
        raster_input(PaintResourceRef::image(8, 1)?, bounds, CustomSurfaceUpdateRate::per_frame())?,
        &RendererCapabilities::cell_only(1),
        GraphicsBudget::default(),
    )?;
    assert!(raster.is_fallback());
    assert!(raster.cell_fallback().is_some());
    assert_eq!(raster.semantic().semantic_text(), "demo semantic");

    let supported = CustomRasterSurface::admit(
        &node(&registry, bounds)?,
        raster_input(PaintResourceRef::image(9, 1)?, bounds, CustomSurfaceUpdateRate::per_frame())?,
        &RendererCapabilities::kitty_only(1),
        GraphicsBudget::default(),
    )?;
    assert!(supported.is_raster());
    assert_eq!(supported.raster().expect("raster").resource().get(), 9);
    Ok(())
}

#[test]
fn malformed_raster_is_rejected_before_capability_fallback() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let error = CustomRasterSurface::admit(
        &node(&registry, bounds)?,
        CustomRasterSurfaceInput::new(
            PaintResourceRef::cell_surface(10, 1)?,
            2,
            1,
            vec![1, 2, 3, 4],
            bounds,
            bounds,
            semantic()?,
        ),
        &RendererCapabilities::cell_only(1),
        GraphicsBudget::default(),
    )
    .expect_err("cell resource kind must not be accepted as raster");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);

    let error = CustomRasterSurface::admit(
        &node(&registry, bounds)?,
        raster_input(PaintResourceRef::image(10, 1)?, bounds, CustomSurfaceUpdateRate::default())?,
        &RendererCapabilities::cell_only(1),
        GraphicsBudget::with_bounds(4, 64, 4, 4, 16, 2, 2, 2, 1)?,
    )
    .expect_err("decoded byte budget must reject before fallback");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::LimitExceeded);
    assert!(error.budget_error().is_some());
    Ok(())
}

#[test]
fn unsupported_custom_paint_keeps_semantic_fallback_without_raster_bytes()
-> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::unsupported(
        sytui_engine::CustomPaintCapability::KittyGraphics,
    ))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let admission = CustomRasterSurface::admit(
        &node(&registry, bounds)?,
        raster_input(PaintResourceRef::image(16, 1)?, bounds, CustomSurfaceUpdateRate::default())?,
        &RendererCapabilities::cell_only(1),
        GraphicsBudget::default(),
    )?;
    assert!(matches!(
        admission,
        sytui_engine::CustomSurfaceAdmission::SemanticFallback {
            required: sytui_engine::CustomPaintCapability::KittyGraphics,
            ..
        }
    ));
    assert!(!admission.is_raster());
    Ok(())
}

#[test]
fn replacement_requires_new_generation_and_rate_is_transactional() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let make = |generation| -> Result<CustomRasterSurface, Box<dyn Error>> {
        Ok(CustomRasterSurface::new(
            &node(&registry, bounds)?,
            raster_input(
                PaintResourceRef::image(11, generation)?,
                bounds,
                CustomSurfaceUpdateRate::per_frame(),
            )?,
            GraphicsBudget::default(),
        )?)
    };
    let mut current = make(1)?;
    current.record_update(3)?;
    assert_eq!(
        current.record_update(3).expect_err("one update per frame").kind(),
        CustomSurfaceResourceErrorKind::UpdateRate
    );
    let stale = make(1)?;
    assert_eq!(
        current.replace(stale, 4).expect_err("same generation").kind(),
        CustomSurfaceResourceErrorKind::StaleIdentity
    );
    let replacement = make(2)?;
    assert_eq!(current.replace(replacement, 4)?, bounds);
    Ok(())
}

#[test]
fn raster_append_and_eviction_cleanup_are_atomic() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let admission = CustomRasterSurface::admit(
        &node(&registry, bounds)?,
        raster_input(PaintResourceRef::image(12, 1)?, bounds, CustomSurfaceUpdateRate::default())?,
        &RendererCapabilities::kitty_only(1),
        GraphicsBudget::with_bounds(64, 64, 4, 4, 16, 2, 2, 2, 1)?,
    )?;
    let surface = admission.raster().expect("capability-admitted raster");
    let budget = surface.frame_resource().byte_len();
    let graphics_budget = GraphicsBudget::with_bounds(64, 64, 4, 4, 16, 2, 2, 2, 1)?;
    let mut plan = GraphicsFramePlan::empty_with_budget(graphics_budget)?;
    surface.append_to_plan(&mut plan)?;
    assert_eq!(plan.resource_bytes(), budget);
    assert_eq!(plan.placements().len(), 1);
    let before = plan.clone();
    assert!(surface.append_to_plan(&mut plan).is_err());
    assert_eq!(plan, before);

    let mut manager =
        GraphicsEvictionManager::with_policy(graphics_budget, GraphicsEvictionPolicy::new(0)?)?;
    manager.prepare_reconcile(&plan)?;
    let accepted = manager.pending_result().cloned().expect("pending cleanup");
    manager.commit_reconcile()?;
    assert_eq!(manager.stats().resources, 1);
    let cleanup = surface.prepare_cleanup(&mut manager, 2)?;
    assert_eq!(cleanup.terminal_deletions().len(), 1);
    assert_eq!(cleanup.resource_reclaims().len(), 1);
    for deletion in cleanup.terminal_deletions() {
        manager.acknowledge_terminal_deletion(cleanup.token(), deletion.id())?;
    }
    for reclaim in cleanup.resource_reclaims() {
        manager.acknowledge_resource_reclaim(cleanup.token(), reclaim.resource())?;
    }
    manager.commit_reconcile()?;
    assert_eq!(manager.stats().resources, 0);
    assert_eq!(accepted.epoch(), 1);
    Ok(())
}

#[test]
fn capability_evidence_is_generation_scoped() {
    let evidence = RendererCapabilityEvidence::supported(4);
    assert_eq!(evidence.state(), RendererCapabilityState::Supported);
    assert!(evidence.enables_for(4));
    assert!(!evidence.enables_for(5));
}

#[test]
fn custom_cell_surface_rejects_forged_continuation_metadata() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let mut request = render_input(2, 1);
    request.cells.push(sytui_engine::CustomSurfaceCellInput {
        column: 0,
        row: 0,
        text: String::from("a"),
        text_utf16: vec![u16::from(b'a')],
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let mut output = sytui_engine::render_custom_surface(request)?;
    output.spans[0].width = 2;
    let error = CustomCellSurface::new(
        &node(&registry, bounds)?,
        CustomCellSurfaceInput::new(
            PaintResourceRef::cell_surface(13, 1)?,
            bounds,
            bounds,
            output,
            semantic()?,
        ),
    )
    .expect_err("forged span width");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);
    Ok(())
}

#[test]
fn cell_paint_node_is_the_universal_surface_escape_hatch() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let paint = sytui_engine::PaintIR::from_nodes(vec![PaintNode::cell_surface(
        PaintResourceRef::cell_surface(14, 1)?,
        bounds,
    )])?;
    assert_eq!(paint.node_count(), 1);
    assert_eq!(node.bounds(), bounds);
    Ok(())
}
