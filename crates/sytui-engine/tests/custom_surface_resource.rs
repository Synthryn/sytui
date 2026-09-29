use std::error::Error;

use sytui_engine::{
    CURRENT_CUSTOM_PAINT_REVISION, CustomCellSurfaceInput, CustomPaintCellFallback,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintNode, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemanticRole,
    CustomPaintSemantics, CustomRasterSurfaceInput, CustomSurfaceAdmission, CustomSurfaceLedger,
    CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceResourceErrorKind,
    CustomSurfaceUpdateRate, GraphicsBudget, GraphicsEvictionManager, GraphicsEvictionPolicy,
    GraphicsFramePlan, LayoutResult, LayoutViewport, NativeTextSource, PaintColor, PaintIR,
    PaintNode, PaintRect, PaintResourceRef, PixelDimensions, PixelGeometry,
    PixelGeometryConfidence, PixelGeometryEvidence, PixelGeometryEvidenceSource,
    PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness, RasterPromotionProfile,
    RendererCapabilities, RendererCapabilityEvidence, RendererCapabilityFeature,
    RendererCapabilityState, RendererCapabilityVector,
};

fn kitty_capabilities(identity: &PixelGeometryIdentity) -> RendererCapabilities {
    let session = identity.generation().session();
    let evidence = RendererCapabilityEvidence::supported(session);
    let profile = RendererCapabilityFeature::ALL
        .into_iter()
        .fold(RendererCapabilityVector::unknown(session), |profile, feature| {
            profile.with(feature, evidence)
        });
    RendererCapabilities::new(session)
        .with_kitty(evidence)
        .with_kitty_profile(profile)
        .with_geometry_identity(identity.clone())
}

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

fn other_registry(fallback: CustomPaintFallback) -> Result<CustomPaintRegistry, Box<dyn Error>> {
    let registration = CustomPaintRegistration::new(
        "demo.other",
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

fn other_node(
    registry: &CustomPaintRegistry,
    bounds: PaintRect,
) -> Result<CustomPaintNode, Box<dyn Error>> {
    Ok(registry.instantiate(
        "demo.other",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
        CustomPaintGeometry::from_bounds(bounds),
        CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "other")?,
    )?)
}

fn render_input(columns: u32, rows: u32) -> sytui_engine::CustomSurfaceRenderInput {
    sytui_engine::CustomSurfaceRenderInput {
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

fn geometry() -> Result<PixelGeometry, Box<dyn Error>> {
    geometry_with_resize(1)
}

fn geometry_with_resize(resize: u64) -> Result<PixelGeometry, Box<dyn Error>> {
    let layout = LayoutResult {
        viewport: LayoutViewport { columns: 10, rows: 5 },
        placements: Vec::new(),
        active_conditions: Vec::new(),
    };
    let generation = PixelGeometryGeneration::new(7, "kitty", resize)?;
    let cell = PixelDimensions::try_new(8, 16)?;
    let window = PixelDimensions::try_new(80, 80)?;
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
    )?;
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)?
        .ok_or_else(|| std::io::Error::other("expected observed pixel geometry").into())
}

fn scoped_plan(
    node: &CustomPaintNode,
    budget: GraphicsBudget,
) -> Result<(GraphicsFramePlan, RendererCapabilities, PixelGeometryIdentity), Box<dyn Error>> {
    let geometry = geometry()?;
    let paint = PaintIR::from_nodes(vec![PaintNode::custom(node.clone())])?;
    let plan = GraphicsFramePlan::for_geometry_with_paint_profile_and_budget(
        &geometry,
        paint,
        RasterPromotionProfile::conservative(),
        budget,
    )?;
    let identity = geometry.identity();
    let capabilities = kitty_capabilities(&identity);
    Ok((plan, capabilities, identity))
}

fn raster_input(
    resource: PaintResourceRef,
    bounds: PaintRect,
    rate: CustomSurfaceUpdateRate,
    frame: u64,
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
    .with_update_rate(rate)
    .with_frame(frame))
}

#[test]
fn cell_surface_uses_native_continuations_and_preserves_identity() -> Result<(), Box<dyn Error>> {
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
    let mut ledger = CustomSurfaceLedger::new();
    let surface = ledger.admit_cell_surface(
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
        text_utf16: String::from("abc").encode_utf16().collect(),
        wrap: false,
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let run_output = sytui_engine::render_custom_surface(run_request)?;
    let run_surface = ledger.admit_cell_surface(
        &node(&registry, PaintRect::new(0, 0, 3, 1))?,
        CustomCellSurfaceInput::new(
            PaintResourceRef::cell_surface(7, 2)?,
            PaintRect::new(0, 0, 3, 1),
            PaintRect::new(0, 0, 3, 1),
            run_output,
            semantic()?,
        )
        .with_frame(1),
    )?;
    assert_eq!(run_surface.output().runs[0].width, 3);
    Ok(())
}

#[test]
fn cell_output_hash_metadata_and_viewport_provenance_are_checked() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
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
    let output = sytui_engine::render_custom_surface(request)?;

    let mut ledger = CustomSurfaceLedger::new();
    let mut forged_hash = output.clone();
    forged_hash.malformed_text_clusters = 1;
    let error = ledger
        .admit_cell_surface(
            &node,
            CustomCellSurfaceInput::new(
                PaintResourceRef::cell_surface(17, 1)?,
                bounds,
                bounds,
                forged_hash,
                semantic()?,
            ),
        )
        .expect_err("stale canonical hash");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);

    let mut forged_viewport = output.clone();
    forged_viewport.clip = CustomSurfaceRect { column: 1, row: 0, width: 2, height: 1 };
    let error = ledger
        .admit_cell_surface(
            &node,
            CustomCellSurfaceInput::new(
                PaintResourceRef::cell_surface(18, 1)?,
                bounds,
                bounds,
                forged_viewport,
                semantic()?,
            ),
        )
        .expect_err("viewport clip outside viewport");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);

    let mut forged_origin = output.clone();
    forged_origin.origin.column = i32::MAX;
    let error = ledger
        .admit_cell_surface(
            &node,
            CustomCellSurfaceInput::new(
                PaintResourceRef::cell_surface(19, 1)?,
                bounds,
                bounds,
                forged_origin,
                semantic()?,
            ),
        )
        .expect_err("viewport origin outside native coordinates");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);

    let mut forged_style = output;
    forged_style.cells[0].style = Some(sytui_engine::CustomSurfaceStyle {
        foreground: None,
        background: None,
        attributes: vec![String::from("unsupported")],
    });
    let error = ledger
        .admit_cell_surface(
            &node,
            CustomCellSurfaceInput::new(
                PaintResourceRef::cell_surface(20, 1)?,
                bounds,
                bounds,
                forged_style,
                semantic()?,
            ),
        )
        .expect_err("unsupported style attribute");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);
    Ok(())
}

#[test]
fn cell_output_must_stay_inside_visible_node_bounds() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let clipped_node = registry.node(
        "demo.surface",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
        bounds,
        Some(PaintRect::new(1, 0, 1, 1)),
        bounds,
        CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "demo")?,
    )?;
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
    let output = sytui_engine::render_custom_surface(request)?;
    let error = CustomSurfaceLedger::new()
        .admit_cell_surface(
            &clipped_node,
            CustomCellSurfaceInput::new(
                PaintResourceRef::cell_surface(22, 1)?,
                bounds,
                bounds,
                output,
                semantic()?,
            ),
        )
        .expect_err("output outside visible node clip");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);
    Ok(())
}

#[test]
fn disjoint_and_edge_clipped_cells_have_no_output_or_damage() -> Result<(), Box<dyn Error>> {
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
    let output = sytui_engine::render_custom_surface(request)?;

    for (generation, clip) in
        [PaintRect::new(2, 0, 1, 1), PaintRect::new(3, 0, 1, 1)].into_iter().enumerate()
    {
        let node = registry.node(
            "demo.surface",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
            bounds,
            Some(clip),
            bounds,
            CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "demo")?,
        )?;
        let surface = CustomSurfaceLedger::new().admit_cell_surface(
            &node,
            CustomCellSurfaceInput::new(
                PaintResourceRef::cell_surface(24, u64::try_from(generation + 1)?)?,
                bounds,
                bounds,
                output.clone(),
                semantic()?,
            ),
        )?;

        assert_eq!(node.visible_bounds(), None);
        assert!(surface.output().cells.is_empty());
        assert!(surface.output().runs.is_empty());
        assert!(surface.output().spans.is_empty());
        assert!(surface.damage_regions().is_empty());
    }
    Ok(())
}

#[test]
fn partially_clipped_cells_preserve_visible_output_and_damage() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = registry.node(
        "demo.surface",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
        bounds,
        Some(PaintRect::new(1, 0, 1, 1)),
        bounds,
        CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "demo")?,
    )?;
    let mut request = render_input(2, 1);
    request.cells.push(sytui_engine::CustomSurfaceCellInput {
        column: 1,
        row: 0,
        text: String::from("b"),
        text_utf16: vec![u16::from(b'b')],
        style: None,
        semantic_owner: None,
        hit_owner: None,
    });
    let output = sytui_engine::render_custom_surface(request)?;
    let surface = CustomSurfaceLedger::new().admit_cell_surface(
        &node,
        CustomCellSurfaceInput::new(
            PaintResourceRef::cell_surface(25, 1)?,
            bounds,
            bounds,
            output.clone(),
            semantic()?,
        ),
    )?;

    assert_eq!(node.visible_bounds(), Some(PaintRect::new(1, 0, 1, 1)));
    assert_eq!(surface.output(), &output);
    assert_eq!(surface.damage_regions(), vec![bounds]);
    Ok(())
}

#[test]
fn raster_admission_requires_scoped_current_geometry_and_preserves_cell_fallback()
-> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let budget = GraphicsBudget::default();
    let (mut plan, _capabilities, identity) = scoped_plan(&node, budget)?;
    let mut ledger = CustomSurfaceLedger::new();
    let unsupported = RendererCapabilities::cell_only(identity.generation().session())
        .with_geometry_identity(identity.clone());
    let fallback = ledger.admit_raster_surface(
        &node,
        raster_input(
            PaintResourceRef::image(8, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            0,
        )?,
        &mut plan,
        &unsupported,
    )?;
    assert!(matches!(fallback, CustomSurfaceAdmission::CellFallback { .. }));
    assert!(plan.resources().is_empty());

    let (mut plan, capabilities, _) = scoped_plan(&node, budget)?;
    let accepted = ledger.admit_raster_surface(
        &node,
        raster_input(
            PaintResourceRef::image(8, 2)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            1,
        )?,
        &mut plan,
        &capabilities,
    )?;
    assert!(accepted.is_raster());
    let accepted_surface = accepted.raster().expect("raster");
    assert_eq!(accepted_surface.resource().get(), 8);
    assert_eq!(accepted_surface.logical_bounds(), bounds);
    assert_eq!(accepted_surface.bounds(), bounds);
    assert_eq!(accepted_surface.device_bounds(), PaintRect::new(0, 0, 16, 16));
    assert!(ledger.is_active(accepted_surface.instance_id()));
    let damage = plan.damage_plan().expect("categorized raster damage");
    assert!(!damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(damage.cleanup().is_noop());

    let stale_geometry = geometry_with_resize(2)?;
    let stale_capabilities = kitty_capabilities(&stale_geometry.identity());
    let (mut stale_plan, _, _) = scoped_plan(&node, budget)?;
    let error = ledger
        .admit_raster_surface(
            &node,
            raster_input(
                PaintResourceRef::image(10, 1)?,
                bounds,
                CustomSurfaceUpdateRate::default(),
                2,
            )?,
            &mut stale_plan,
            &stale_capabilities,
        )
        .expect_err("stale geometry must reject");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::StaleIdentity);
    Ok(())
}

#[test]
fn disjoint_and_edge_clipped_rasters_have_no_visible_placement_or_damage()
-> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let budget = GraphicsBudget::default();

    for (generation, clip) in
        [PaintRect::new(2, 0, 1, 1), PaintRect::new(3, 0, 1, 1)].into_iter().enumerate()
    {
        let node = registry.node(
            "demo.surface",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
            bounds,
            Some(clip),
            bounds,
            CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "demo")?,
        )?;
        let (mut plan, capabilities, _) = scoped_plan(&node, budget)?;
        let admission = CustomSurfaceLedger::new().admit_raster_surface(
            &node,
            raster_input(
                PaintResourceRef::image(26, u64::try_from(generation + 1)?)?,
                bounds,
                CustomSurfaceUpdateRate::default(),
                0,
            )?,
            &mut plan,
            &capabilities,
        )?;

        assert!(admission.is_raster());
        assert_eq!(node.visible_bounds(), None);
        assert_eq!(plan.placements().len(), 1);
        assert_eq!(plan.placements()[0].visible_destination(), None);
        assert!(plan.damage().is_empty());
        assert!(plan.damage_plan().is_some_and(|damage| damage.is_noop()));
        assert!(plan.is_noop());
    }
    Ok(())
}

#[test]
fn partially_clipped_raster_preserves_projected_visibility_and_damage() -> Result<(), Box<dyn Error>>
{
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = registry.node(
        "demo.surface",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
        bounds,
        Some(PaintRect::new(1, 0, 1, 1)),
        bounds,
        CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "demo")?,
    )?;
    let (mut plan, capabilities, _) = scoped_plan(&node, GraphicsBudget::default())?;
    let admission = CustomSurfaceLedger::new().admit_raster_surface(
        &node,
        raster_input(
            PaintResourceRef::image(27, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            0,
        )?,
        &mut plan,
        &capabilities,
    )?;

    assert!(admission.is_raster());
    assert_eq!(node.visible_bounds(), Some(PaintRect::new(1, 0, 1, 1)));
    assert_eq!(plan.placements()[0].visible_destination(), Some(PaintRect::new(8, 0, 8, 16)));
    assert!(!plan.damage().is_empty());
    assert!(plan.damage_plan().is_some_and(|damage| !damage.is_noop()));
    Ok(())
}

#[test]
fn malformed_and_oversized_raster_payloads_reject_before_copy() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let budget = GraphicsBudget::default();
    let (mut plan, capabilities, _) = scoped_plan(&node, budget)?;
    let mut malformed = raster_input(
        PaintResourceRef::image(11, 1)?,
        bounds,
        CustomSurfaceUpdateRate::default(),
        0,
    )?;
    malformed.rgba.truncate(4);
    let error = CustomSurfaceLedger::new()
        .admit_raster_surface(&node, malformed, &mut plan, &capabilities)
        .expect_err("malformed RGBA must reject");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::InvalidInput);

    let small_budget = GraphicsBudget::with_bounds(4, 64, 4, 4, 16, 2, 2, 2, 1)?;
    let (mut plan, capabilities, _) = scoped_plan(&node, small_budget)?;
    let error = CustomSurfaceLedger::new()
        .admit_raster_surface(
            &node,
            raster_input(
                PaintResourceRef::image(12, 1)?,
                bounds,
                CustomSurfaceUpdateRate::default(),
                0,
            )?,
            &mut plan,
            &capabilities,
        )
        .expect_err("decoded byte budget must reject");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::LimitExceeded);
    assert!(error.budget_error().is_some());
    Ok(())
}

#[test]
fn ledger_enforces_authority_generation_frame_and_normalized_rate() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let rate = CustomSurfaceUpdateRate::per_frame();
    let budget = GraphicsBudget::default();
    let (mut plan, capabilities, _) = scoped_plan(&node, budget)?;
    let mut ledger = CustomSurfaceLedger::new();
    let initial = ledger.admit_raster_surface(
        &node,
        raster_input(PaintResourceRef::image(13, 1)?, bounds, rate, 4)?,
        &mut plan,
        &capabilities,
    )?;
    let current = initial.raster().expect("initial raster");

    let (mut same_frame_plan, same_frame_capabilities, _) = scoped_plan(&node, budget)?;
    let error = ledger
        .replace_raster_surface(
            current,
            &node,
            raster_input(PaintResourceRef::image(13, 2)?, bounds, rate, 4)?,
            &mut same_frame_plan,
            &same_frame_capabilities,
        )
        .expect_err("same-frame update quota");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::UpdateRate);

    let (mut stale_plan, stale_capabilities, _) = scoped_plan(&node, budget)?;
    let error = ledger
        .replace_raster_surface(
            current,
            &node,
            raster_input(PaintResourceRef::image(13, 1)?, bounds, rate, 5)?,
            &mut stale_plan,
            &stale_capabilities,
        )
        .expect_err("generation must advance");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::StaleIdentity);

    let (mut replacement_plan, replacement_capabilities, _) = scoped_plan(&node, budget)?;
    let replacement = ledger.replace_raster_surface(
        current,
        &node,
        raster_input(PaintResourceRef::image(13, 2)?, bounds, rate, 5)?,
        &mut replacement_plan,
        &replacement_capabilities,
    )?;
    let replacement = replacement.raster().expect("replacement raster");
    assert_eq!(replacement.damage_regions().len(), 2);
    assert_eq!(replacement_plan.damage().len(), 1);
    let damage = replacement_plan.damage_plan().expect("replacement damage");
    assert!(!damage.raster().is_noop());
    assert!(!damage.placement().is_noop());
    assert!(!damage.cleanup().is_noop());
    assert_eq!(ledger.len(), 1);

    let old_instance = replacement.instance_id();
    ledger.teardown_raster_surface(replacement)?;
    assert_eq!(ledger.active_len(), 0);
    assert_eq!(ledger.total_len(), 1);
    assert!(!ledger.is_active(old_instance));
    let (mut resurrect_plan, resurrect_capabilities, _) = scoped_plan(&node, budget)?;
    let resurrected = ledger.admit_raster_surface(
        &node,
        raster_input(PaintResourceRef::image(13, 3)?, bounds, rate, 6)?,
        &mut resurrect_plan,
        &resurrect_capabilities,
    )?;
    let resurrected = resurrected.raster().expect("resurrected raster");
    assert!(resurrected.instance_id().get() > old_instance.get());
    assert_eq!(ledger.len(), 1);
    Ok(())
}

#[test]
fn normalized_rate_cannot_be_relaxed_by_a_different_window() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let budget = GraphicsBudget::default();
    let mut ledger = CustomSurfaceLedger::new();
    let (mut first_plan, capabilities, _) = scoped_plan(&node, budget)?;
    let first = ledger.admit_raster_surface(
        &node,
        raster_input(
            PaintResourceRef::image(23, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            4,
        )?,
        &mut first_plan,
        &capabilities,
    )?;
    let first = first.raster().expect("first raster");
    let (mut same_frame_plan, same_frame_capabilities, _) = scoped_plan(&node, budget)?;
    let error = ledger
        .replace_raster_surface(
            first,
            &node,
            raster_input(
                PaintResourceRef::image(23, 2)?,
                bounds,
                CustomSurfaceUpdateRate::per_frame(),
                4,
            )?,
            &mut same_frame_plan,
            &same_frame_capabilities,
        )
        .expect_err("a stricter equal-ratio window must not be bypassed");
    assert_eq!(error.kind(), CustomSurfaceResourceErrorKind::UpdateRate);
    Ok(())
}

#[test]
fn atomic_append_preserves_existing_categorized_damage() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let budget = GraphicsBudget::default();
    let (mut plan, capabilities, _) = scoped_plan(&node, budget)?;
    plan.set_damage([PaintRect::new(0, 0, 1, 1)])?;
    plan = plan.with_damage_plan(sytui_engine::CrossPlaneDamagePlan::full_viewport(
        PaintRect::new(0, 0, 2, 1),
    )?);
    let mut ledger = CustomSurfaceLedger::new();
    let admission = ledger.admit_raster_surface(
        &node,
        raster_input(
            PaintResourceRef::image(14, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            0,
        )?,
        &mut plan,
        &capabilities,
    )?;
    assert!(admission.is_raster());
    assert_eq!(plan.damage().len(), 2);
    let damage = plan.damage_plan().expect("existing and custom damage merged");
    assert!(damage.is_full_viewport());
    assert!(!damage.raster().is_noop());
    Ok(())
}

#[test]
fn per_surface_cleanup_does_not_remove_other_resources() -> Result<(), Box<dyn Error>> {
    let registry = registry(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )))?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let node = node(&registry, bounds)?;
    let budget = GraphicsBudget::default();
    let (mut first_plan, capabilities, _) = scoped_plan(&node, budget)?;
    let mut ledger = CustomSurfaceLedger::new();
    let first = ledger.admit_raster_surface(
        &node,
        raster_input(
            PaintResourceRef::image(15, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            0,
        )?,
        &mut first_plan,
        &capabilities,
    )?;
    let first = first.raster().expect("first raster");
    let other_registry = other_registry(CustomPaintFallback::cell(
        CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3)),
    ))?;
    let other_node = other_node(&other_registry, bounds)?;
    let (mut second_plan, second_capabilities, _) = scoped_plan(&other_node, budget)?;
    let second = ledger.admit_raster_surface(
        &other_node,
        raster_input(
            PaintResourceRef::image(16, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            1,
        )?,
        &mut second_plan,
        &second_capabilities,
    )?;
    let second = second.raster().expect("second raster");

    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(sytui_engine::MAX_GRAPHICS_EVICTION_GRACE_FRAMES)?,
    )?;
    manager.prepare_reconcile(&first_plan)?;
    let first_result = manager.pending_result().cloned().expect("first pending");
    for deletion in first_result.terminal_deletions() {
        manager.acknowledge_terminal_deletion(first_result.token(), deletion.id())?;
    }
    for reclaim in first_result.resource_reclaims() {
        manager.acknowledge_resource_reclaim(first_result.token(), reclaim.resource())?;
    }
    manager.commit_reconcile()?;
    manager.prepare_reconcile(&second_plan)?;
    let second_result = manager.pending_result().cloned().expect("second pending");
    for deletion in second_result.terminal_deletions() {
        manager.acknowledge_terminal_deletion(second_result.token(), deletion.id())?;
    }
    for reclaim in second_result.resource_reclaims() {
        manager.acknowledge_resource_reclaim(second_result.token(), reclaim.resource())?;
    }
    manager.commit_reconcile()?;

    let cleanup = second.prepare_cleanup(&mut manager, 3)?;
    let cleanup_damage = second.cleanup_damage_plan()?;
    assert!(cleanup_damage.raster().is_noop());
    assert!(!cleanup_damage.placement().is_noop());
    assert!(!cleanup_damage.cleanup().is_noop());
    assert_eq!(cleanup.terminal_deletions().len(), 1);
    assert_eq!(cleanup.resource_reclaims().len(), 1);
    assert_eq!(cleanup.resource_reclaims()[0].resource(), second.resource());
    assert_ne!(first.resource(), second.resource());
    for deletion in cleanup.terminal_deletions() {
        manager.acknowledge_terminal_deletion(cleanup.token(), deletion.id())?;
    }
    for reclaim in cleanup.resource_reclaims() {
        manager.acknowledge_resource_reclaim(cleanup.token(), reclaim.resource())?;
    }
    manager.commit_reconcile()?;
    assert_eq!(manager.stats().resources, 1);
    Ok(())
}

#[test]
fn per_surface_cleanup_keeps_a_shared_resource_for_other_placements() -> Result<(), Box<dyn Error>>
{
    let fallback =
        CustomPaintFallback::cell(CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3)));
    let first_registry = registry(fallback.clone())?;
    let second_registry = other_registry(fallback)?;
    let bounds = PaintRect::new(0, 0, 2, 1);
    let first_node = node(&first_registry, bounds)?;
    let second_node = other_node(&second_registry, bounds)?;
    let budget = GraphicsBudget::default();
    let (mut first_plan, capabilities, _) = scoped_plan(&first_node, budget)?;
    let mut ledger = CustomSurfaceLedger::new();
    let first_admission = ledger.admit_raster_surface(
        &first_node,
        raster_input(
            PaintResourceRef::image(21, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            0,
        )?
        .with_placement_id(101),
        &mut first_plan,
        &capabilities,
    )?;
    let first = first_admission.raster().expect("first raster");
    let (mut second_plan, second_capabilities, _) = scoped_plan(&second_node, budget)?;
    let second_admission = ledger.admit_raster_surface(
        &second_node,
        raster_input(
            PaintResourceRef::image(21, 1)?,
            bounds,
            CustomSurfaceUpdateRate::default(),
            0,
        )?
        .with_placement_id(102),
        &mut second_plan,
        &second_capabilities,
    )?;
    assert!(second_admission.is_raster());

    let mut combined = GraphicsFramePlan::empty_with_budget(budget)?;
    combined.push_raster_surface(
        first_plan.resources()[0].clone(),
        first_plan.placements()[0],
        [bounds],
    )?;
    combined.push_raster_surface(
        second_plan.resources()[0].clone(),
        second_plan.placements()[0],
        [],
    )?;
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(sytui_engine::MAX_GRAPHICS_EVICTION_GRACE_FRAMES)?,
    )?;
    manager.prepare_reconcile(&combined)?;
    let accepted = manager.pending_result().cloned().expect("accepted shared plan");
    for deletion in accepted.terminal_deletions() {
        manager.acknowledge_terminal_deletion(accepted.token(), deletion.id())?;
    }
    for reclaim in accepted.resource_reclaims() {
        manager.acknowledge_resource_reclaim(accepted.token(), reclaim.resource())?;
    }
    manager.commit_reconcile()?;

    let cleanup = first.prepare_cleanup(&mut manager, 2)?;
    assert_eq!(cleanup.terminal_deletions().len(), 1);
    assert!(cleanup.resource_reclaims().is_empty());
    for deletion in cleanup.terminal_deletions() {
        manager.acknowledge_terminal_deletion(cleanup.token(), deletion.id())?;
    }
    manager.commit_reconcile()?;
    assert_eq!(manager.stats().resources, 1);
    assert_eq!(manager.stats().placements, 1);
    Ok(())
}

#[test]
fn capability_evidence_is_generation_scoped() {
    let evidence = RendererCapabilityEvidence::supported(4);
    assert_eq!(evidence.state(), RendererCapabilityState::Supported);
    assert!(evidence.enables_for(4));
    assert!(!evidence.enables_for(5));
}
