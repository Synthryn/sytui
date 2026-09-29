//! Renderer-backend planning at the immutable engine boundary.
//!
//! This module intentionally stops before terminal protocols. It turns one
//! validated [`PaintIR`] and one current [`GraphicsFramePlan`] into an
//! inspectable cell-plus-graphics plan. Terminal ids and escape bytes belong
//! to the adapter that consumes the plan.

mod cell_graphics_plan;
mod planning;
mod selection;
mod validation;

/// Maximum paint-node results retained by one backend plan.
pub const MAX_RENDERER_NODE_RESULTS: usize = crate::MAX_PAINT_NODES;
/// Maximum immutable resource requests retained by one backend plan.
pub const MAX_RENDERER_RESOURCE_REQUESTS: usize = crate::MAX_PAINT_RESOURCES;
/// Maximum placement commands retained by one backend plan.
pub const MAX_RENDERER_PLACEMENT_COMMANDS: usize = crate::MAX_GRAPHICS_FRAME_PLACEMENTS;
/// Maximum explicit fallback records retained by one backend plan.
pub const MAX_RENDERER_FALLBACKS: usize = MAX_RENDERER_NODE_RESULTS.saturating_add(1);

pub use cell_graphics_plan::*;
pub(crate) use planning::paint_identity;
pub use planning::{
    CellBackend, FakeRendererBackend, KittyGraphicsBackend, MediaBackend, RendererBackend,
    plan_renderer_backend,
};
pub use selection::*;
pub use validation::*;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        GraphicsBudget, GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError,
        GraphicsFrameResource, LayoutResult, LayoutViewport, PaintIR, PaintNode, PaintRect,
        PaintResourceRef, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
        PixelGeometryGeneration, PixelGeometryWitness,
    };

    fn image_resource() -> Result<(PaintResourceRef, GraphicsFrameResource), RendererBackendError> {
        let reference = PaintResourceRef::image(1, 1)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let resource = GraphicsFrameResource::new(reference, 2, 2, [255; 16])?;
        Ok((reference, resource))
    }

    fn image_paint(reference: PaintResourceRef) -> Result<PaintIR, RendererBackendError> {
        PaintIR::from_nodes(vec![PaintNode::image(reference, PaintRect::new(0, 0, 2, 2))])
            .map_err(|error| RendererBackendError::invalid(error.to_string()))
    }

    fn two_image_paint(reference: PaintResourceRef) -> Result<PaintIR, RendererBackendError> {
        PaintIR::from_nodes(vec![
            PaintNode::image(reference, PaintRect::new(0, 0, 2, 2)),
            PaintNode::image(reference, PaintRect::new(8, 0, 2, 2)),
        ])
        .map_err(|error| RendererBackendError::invalid(error.to_string()))
    }

    fn two_image_graphics(
        geometry: &PixelGeometry,
        reference: PaintResourceRef,
        resource: GraphicsFrameResource,
    ) -> Result<GraphicsFramePlan, RendererBackendError> {
        let mut graphics = GraphicsFramePlan::for_geometry(geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(
            GraphicsFramePlacement::new(9, reference, PaintRect::new(0, 0, 2, 2))
                .with_visible_destination(Some(PaintRect::new(1, 0, 1, 2)))
                .with_source_order(0),
        )?;
        graphics.push_placement(
            GraphicsFramePlacement::new(10, reference, PaintRect::new(8, 0, 2, 2))
                .with_source_order(1),
        )?;
        Ok(graphics)
    }

    fn geometry(
        session: u64,
        route: &str,
        resize: u64,
        columns: u16,
    ) -> Result<PixelGeometry, RendererBackendError> {
        let viewport = LayoutViewport { columns: columns.into(), rows: 5 };
        let layout =
            LayoutResult { viewport, placements: Vec::new(), active_conditions: Vec::new() };
        let generation = PixelGeometryGeneration::new(session, route, resize)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let cell = PixelDimensions::try_new(8, 16)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let window = PixelDimensions::try_new(u32::from(columns) * 8, 80)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let witness = PixelGeometryWitness::try_new(
            viewport,
            generation.clone(),
            PixelGeometryEvidence::observed(cell, generation.clone()),
            PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?
            .ok_or_else(|| RendererBackendError::invalid("geometry observation was unavailable"))
    }

    fn kitty_capabilities(geometry: &PixelGeometry) -> RendererCapabilities {
        let session = geometry.identity().generation().session();
        let evidence = RendererCapabilityEvidence::supported(session);
        let profile = RendererCapabilityFeature::ALL
            .into_iter()
            .fold(RendererCapabilityVector::unknown(session), |profile, feature| {
                profile.with(feature, evidence)
            });
        RendererCapabilities::new(session)
            .with_kitty(evidence)
            .with_kitty_profile(profile)
            .with_geometry_identity(geometry.identity())
    }

    #[test]
    fn unknown_kitty_evidence_is_an_explicit_cell_fallback() -> Result<(), RendererBackendError> {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let graphics = GraphicsFramePlan::for_geometry(&geometry);
        let capabilities =
            RendererCapabilities::cell_only(7).with_geometry_identity(geometry.identity());
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.requested_backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        assert_eq!(plan.fallbacks().len(), 1);
        assert!(matches!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Unsupported { reason: RendererUnsupportedReason::Image })
        ));
        Ok(())
    }

    #[test]
    fn kitty_profile_requires_independent_base_features() -> Result<(), RendererBackendError> {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let capabilities =
            kitty_capabilities(&geometry).with_kitty_profile(RendererCapabilityVector::unknown(7));
        let graphics = GraphicsFramePlan::for_geometry(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        assert!(plan.cell().validate().is_ok());
        Ok(())
    }

    #[test]
    fn kitty_profile_base_features_fail_closed_independently() -> Result<(), RendererBackendError> {
        let geometry = geometry(7, "kitty", 1, 10)?;
        for feature in [
            RendererCapabilityFeature::RgbaFormat,
            RendererCapabilityFeature::Transfer,
            RendererCapabilityFeature::Resource,
            RendererCapabilityFeature::Placement,
        ] {
            let profile = RendererCapabilityVector::supported(7)
                .with(feature, RendererCapabilityEvidence::unknown(7));
            let capabilities = kitty_capabilities(&geometry).with_kitty_profile(profile);
            let selection = selection_for_geometry(&geometry, &capabilities)?;
            assert_eq!(selection.selected(), RendererBackendKind::Cell, "{}", feature.as_str());
            assert_eq!(
                selection.fallback_reason(),
                Some(RendererFallbackReason::CapabilityUnknown),
                "{}",
                feature.as_str()
            );
        }

        let stale = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Transfer, RendererCapabilityEvidence::supported(6));
        let stale_selection = selection_for_geometry(
            &geometry,
            &kitty_capabilities(&geometry).with_kitty_profile(stale),
        )?;
        assert_eq!(
            stale_selection.fallback_reason(),
            Some(RendererFallbackReason::StaleCapability)
        );

        let unsupported = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Transfer, RendererCapabilityEvidence::unsupported(7));
        let unsupported_selection = selection_for_geometry(
            &geometry,
            &kitty_capabilities(&geometry).with_kitty_profile(unsupported),
        )?;
        assert_eq!(
            unsupported_selection.fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnsupported)
        );
        Ok(())
    }

    #[test]
    fn kitty_profile_does_not_infer_from_an_unknown_route_name() -> Result<(), RendererBackendError>
    {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "ghostty", 1, 10)?;
        let graphics = GraphicsFramePlan::for_geometry(&geometry);
        let capabilities =
            RendererCapabilities::cell_only(7).with_geometry_identity(geometry.identity());
        let plan =
            KittyGraphicsBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        Ok(())
    }

    #[test]
    fn crop_fallback_retires_only_the_previous_owned_placement() -> Result<(), RendererBackendError>
    {
        let (reference, resource) = image_resource()?;
        let paint = two_image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let first_graphics = two_image_graphics(&geometry, reference, resource.clone())?;
        let first_capabilities = kitty_capabilities(&geometry);
        let first_plan = KittyGraphicsBackend.plan(&RendererInput::new(
            &paint,
            &first_graphics,
            &first_capabilities,
        ))?;
        assert!(matches!(
            first_plan.placement_commands(),
            [
                RendererPlacementCommand::Place { placement: first },
                RendererPlacementCommand::Place { placement: second },
            ] if first.id() == 9 && second.id() == 10
        ));

        let graphics = two_image_graphics(&geometry, reference, resource)?;
        let profile = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Crop, RendererCapabilityEvidence::unsupported(7));
        let capabilities = kitty_capabilities(&geometry).with_kitty_profile(profile);
        let plan =
            KittyGraphicsBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::KittyGraphics);
        assert!(plan.requires_graphics_cleanup());
        assert!(matches!(
            plan.placement_commands(),
            [
                RendererPlacementCommand::Retire { id: 9, resource: retired, source_order: 0 },
                RendererPlacementCommand::Place { placement },
            ] if *retired == reference && placement.id() == 10
        ));
        assert_eq!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Fallback {
                target: RendererBackendKind::Cell,
                reason: RendererFallbackReason::PromotionFallback,
            })
        );
        assert_eq!(
            plan.node_result(1).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Graphics)
        );
        Ok(())
    }

    #[test]
    fn unsupported_cleanup_rejects_the_frame_without_mutating_owned_placements()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = two_image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let first_graphics = two_image_graphics(&geometry, reference, resource.clone())?;
        let first_plan = KittyGraphicsBackend.plan(&RendererInput::new(
            &paint,
            &first_graphics,
            &kitty_capabilities(&geometry),
        ))?;
        assert_eq!(first_plan.placement_commands().len(), 2);

        let graphics = two_image_graphics(&geometry, reference, resource)?;
        let profile = RendererCapabilityVector::supported(7)
            .with(RendererCapabilityFeature::Cleanup, RendererCapabilityEvidence::unsupported(7));
        let capabilities = kitty_capabilities(&geometry).with_kitty_profile(profile);
        let error = KittyGraphicsBackend
            .plan(&RendererInput::new(&paint, &graphics, &capabilities))
            .expect_err("must not publish cells while an owned image cannot be retired");

        assert_eq!(error.kind(), RendererBackendErrorKind::InvalidInput);
        assert_eq!(
            error.message(),
            "renderer placement fallback requires current Cleanup capability support"
        );
        assert_eq!(
            graphics.placements().iter().map(|placement| placement.id()).collect::<Vec<_>>(),
            [9, 10]
        );
        Ok(())
    }

    #[test]
    fn kitty_plan_contains_neutral_resource_and_place_commands() -> Result<(), RendererBackendError>
    {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = FakeRendererBackend::new(RendererBackendKind::KittyGraphics).plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(plan.resource_requests().len(), 1);
        assert_eq!(plan.resource_requests()[0].dimensions(), Some((2, 2)));
        assert!(!plan.requires_graphics_cleanup());
        assert!(matches!(
            plan.placement_commands(),
            [RendererPlacementCommand::Place { placement }] if placement.id() == 9
        ));
        assert_eq!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Graphics)
        );
        Ok(())
    }

    #[test]
    fn media_selection_requires_its_own_positive_evidence() -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let kitty_only = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &kitty_only);
        let kitty_only_plan = MediaBackend.plan(&input)?;
        assert_eq!(kitty_only_plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            kitty_only_plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnknown)
        );
        let unsupported_media =
            kitty_capabilities(&geometry).with_media(RendererCapabilityEvidence::unsupported(7));
        let unsupported_plan =
            MediaBackend.plan(&RendererInput::new(&paint, &graphics, &unsupported_media))?;
        assert_eq!(unsupported_plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            unsupported_plan.selection().fallback_reason(),
            Some(RendererFallbackReason::CapabilityUnsupported)
        );
        let capabilities = RendererCapabilities::new(7)
            .with_media(RendererCapabilityEvidence::supported(7))
            .with_geometry_identity(geometry.identity());
        let plan = MediaBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Media);
        assert!(!plan.is_fallback());
        assert!(plan.placement_commands()[0].is_place());
        Ok(())
    }

    #[test]
    fn one_plan_keeps_cell_and_graphics_artifacts_together() -> Result<(), RendererBackendError> {
        let (image, resource) = image_resource()?;
        let cells = PaintResourceRef::cell_surface(2, 1)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let paint = PaintIR::from_nodes(vec![
            PaintNode::cell_surface(cells, PaintRect::new(0, 0, 2, 1)),
            PaintNode::image(image, PaintRect::new(3, 0, 2, 2)),
        ])
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(
            GraphicsFramePlacement::new(9, image, PaintRect::new(3, 0, 2, 2)).with_source_order(1),
        )?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.cell().nodes().len(), 2);
        assert_eq!(plan.resource_requests().len(), 2);
        assert_eq!(plan.resource_requests()[0].class(), RendererResourceClass::Cell);
        assert_eq!(plan.resource_requests()[1].class(), RendererResourceClass::Graphics);
        assert_eq!(
            plan.node_result(0).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Cell)
        );
        assert_eq!(
            plan.node_result(1).map(RendererNodeResult::outcome),
            Some(RendererNodeOutcome::Graphics)
        );
        Ok(())
    }

    #[test]
    fn deterministic_encoder_is_repeatable_and_scene_remains_unchanged()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let original = paint.serialize_debug();
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = FakeRendererBackend::new(RendererBackendKind::KittyGraphics).plan(&input)?;
        let encoder = DeterministicRendererEncoder;
        let first = plan
            .encode(&encoder)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let second = plan
            .encode(&encoder)
            .map_err(|error| RendererBackendError::invalid(error.to_string()))?;

        assert_eq!(first, second);
        assert_eq!(first.backend(), RendererBackendKind::KittyGraphics);
        assert_eq!(paint.serialize_debug(), original);
        Ok(())
    }

    #[test]
    fn stale_positive_evidence_falls_back_without_graphics_commands()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let mut graphics = GraphicsFramePlan::for_geometry(&geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities =
            kitty_capabilities(&geometry).with_kitty(RendererCapabilityEvidence::supported(6));
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::StaleCapability)
        );
        assert!(plan.placement_commands().is_empty());
        Ok(())
    }

    fn selection_for_geometry(
        frame_geometry: &PixelGeometry,
        capabilities: &RendererCapabilities,
    ) -> Result<RendererSelection, RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let mut graphics = GraphicsFramePlan::for_geometry(frame_geometry);
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let input = RendererInput::new(&paint, &graphics, capabilities);
        Ok(KittyGraphicsBackend.plan(&input)?.selection())
    }

    #[test]
    fn optional_backends_require_a_matching_full_geometry_identity()
    -> Result<(), RendererBackendError> {
        let frame = geometry(7, "kitty", 1, 10)?;
        let same = kitty_capabilities(&frame);
        assert_eq!(
            selection_for_geometry(&frame, &same)?.selected(),
            RendererBackendKind::KittyGraphics
        );

        let stale_session = kitty_capabilities(&geometry(6, "kitty", 1, 10)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_session)?.fallback_reason(),
            Some(RendererFallbackReason::StaleSession)
        );
        let stale_route = kitty_capabilities(&geometry(7, "other", 1, 10)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_route)?.fallback_reason(),
            Some(RendererFallbackReason::StaleRoute)
        );
        let stale_resize = kitty_capabilities(&geometry(7, "kitty", 2, 10)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_resize)?.fallback_reason(),
            Some(RendererFallbackReason::StaleResize)
        );
        let stale_geometry = kitty_capabilities(&geometry(7, "kitty", 1, 11)?);
        assert_eq!(
            selection_for_geometry(&frame, &stale_geometry)?.fallback_reason(),
            Some(RendererFallbackReason::StaleGeometry)
        );
        Ok(())
    }

    #[test]
    fn missing_geometry_evidence_falls_back_even_with_positive_kitty_proof()
    -> Result<(), RendererBackendError> {
        let frame = geometry(7, "kitty", 1, 10)?;
        let graphics = GraphicsFramePlan::for_geometry(&frame);
        let capabilities = RendererCapabilities::kitty_only(7);
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let mut graphics = graphics;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let selection = KittyGraphicsBackend.plan(&input)?.selection();

        assert_eq!(selection.selected(), RendererBackendKind::Cell);
        assert_eq!(selection.fallback_reason(), Some(RendererFallbackReason::MissingGeometry));
        Ok(())
    }

    #[test]
    fn cell_only_budget_fallback_wins_over_matching_kitty_evidence()
    -> Result<(), RendererBackendError> {
        let (reference, _) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget::default();
        let budget_error = match budget
            .check_encoded_bytes(budget.max_encoded_bytes.saturating_add(1))
        {
            Ok(()) => {
                return Err(RendererBackendError::invalid("encoded budget unexpectedly passed"));
            }
            Err(error) => error,
        };
        let graphics = GraphicsFramePlan::cell_fallback_with_budget(
            11,
            Some(&geometry),
            GraphicsFramePlanError::from(budget_error),
            budget,
        );
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert_eq!(plan.selected_backend(), RendererBackendKind::Cell);
        assert!(plan.is_cell_only_fallback());
        assert!(plan.requires_graphics_cleanup());
        let identity = geometry.identity();
        assert_eq!(plan.geometry_identity(), Some(&identity));
        assert_eq!(
            plan.fallback_error().and_then(GraphicsFramePlanError::budget_error),
            Some(budget_error)
        );
        assert_eq!(
            plan.selection().fallback_reason(),
            Some(RendererFallbackReason::GraphicsPlanFallback)
        );
        assert!(plan.placement_commands().is_empty());
        Ok(())
    }

    #[test]
    fn conservative_encoded_size_is_checked_before_adapter_encoding()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget { max_encoded_bytes: 512, ..GraphicsBudget::default() };
        let mut graphics = GraphicsFramePlan::for_geometry_with_budget(&geometry, budget)?;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;

        assert!(plan.conservative_encoded_size()? > budget.max_encoded_bytes);
        let error = match plan.preflight_encoded_size() {
            Ok(_) => {
                return Err(RendererBackendError::invalid("encoded preflight unexpectedly passed"));
            }
            Err(error) => error,
        };
        assert_eq!(error.kind(), RendererEncodingErrorKind::BudgetExceeded);
        assert_eq!(error.budget_limit(), Some(crate::GraphicsBudgetLimit::EncodedBytes));

        let mismatch = RendererEncodedFrame::try_from_vec(
            RendererBackendKind::Cell,
            Vec::new(),
            GraphicsBudget::default(),
        )
        .map_err(|error| RendererBackendError::invalid(error.to_string()))?;
        let error = match plan.verify_encoded_frame(&mismatch) {
            Ok(()) => {
                return Err(RendererBackendError::invalid("backend mismatch unexpectedly passed"));
            }
            Err(error) => error,
        };
        assert_eq!(error.kind(), RendererEncodingErrorKind::OutputMismatch);
        Ok(())
    }

    struct OversizedEncoder;

    impl RendererByteEncoder for OversizedEncoder {
        fn conservative_encoded_size(
            &self,
            _plan: &RendererBackendPlan,
        ) -> Result<usize, RendererEncodingError> {
            Ok(512)
        }

        fn encode(
            &self,
            plan: &RendererBackendPlan,
        ) -> Result<RendererEncodedFrame, RendererEncodingError> {
            RendererEncodedFrame::try_from_vec(
                plan.selected_backend(),
                vec![0; 2048],
                GraphicsBudget::default(),
            )
        }
    }

    #[test]
    fn actual_encoder_output_is_verified_against_the_admitted_budget()
    -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget { max_encoded_bytes: 1024, ..GraphicsBudget::default() };
        let mut graphics = GraphicsFramePlan::for_geometry_with_budget(&geometry, budget)?;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let input = RendererInput::new(&paint, &graphics, &capabilities);
        let plan = KittyGraphicsBackend.plan(&input)?;
        let error = match plan.encode(&OversizedEncoder) {
            Ok(_) => {
                return Err(RendererBackendError::invalid("oversized output unexpectedly passed"));
            }
            Err(error) => error,
        };

        assert_eq!(error.kind(), RendererEncodingErrorKind::BudgetExceeded);
        assert_eq!(error.budget_limit(), Some(crate::GraphicsBudgetLimit::EncodedBytes));
        Ok(())
    }

    struct OverBudgetBoundEncoder {
        called: std::cell::Cell<bool>,
    }

    impl RendererByteEncoder for OverBudgetBoundEncoder {
        fn conservative_encoded_size(
            &self,
            plan: &RendererBackendPlan,
        ) -> Result<usize, RendererEncodingError> {
            plan.budget()
                .max_encoded_bytes
                .checked_add(1)
                .ok_or_else(|| RendererEncodingError::invalid_plan("bound overflowed"))
        }

        fn encode(
            &self,
            _plan: &RendererBackendPlan,
        ) -> Result<RendererEncodedFrame, RendererEncodingError> {
            self.called.set(true);
            Err(RendererEncodingError::invalid_plan("encode should not be called"))
        }
    }

    #[test]
    fn encoder_upper_bound_rejects_before_encode_is_invoked() -> Result<(), RendererBackendError> {
        let (reference, resource) = image_resource()?;
        let paint = image_paint(reference)?;
        let geometry = geometry(7, "kitty", 1, 10)?;
        let budget = GraphicsBudget { max_encoded_bytes: 1024, ..GraphicsBudget::default() };
        let mut graphics = GraphicsFramePlan::for_geometry_with_budget(&geometry, budget)?;
        graphics.push_resource(resource)?;
        graphics.push_placement(GraphicsFramePlacement::new(
            9,
            reference,
            PaintRect::new(3, 4, 2, 2),
        ))?;
        let capabilities = kitty_capabilities(&geometry);
        let plan =
            KittyGraphicsBackend.plan(&RendererInput::new(&paint, &graphics, &capabilities))?;
        let encoder = OverBudgetBoundEncoder { called: std::cell::Cell::new(false) };

        let error = match plan.encode(&encoder) {
            Ok(_) => {
                return Err(RendererBackendError::invalid("over-budget bound unexpectedly passed"));
            }
            Err(error) => error,
        };
        assert_eq!(error.kind(), RendererEncodingErrorKind::BudgetExceeded);
        assert!(!encoder.called.get());
        Ok(())
    }
}
