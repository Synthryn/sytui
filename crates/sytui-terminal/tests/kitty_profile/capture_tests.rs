use super::*;

#[test]
fn kitty_cleanup_resize_and_movement_keep_fallbacks_bounded() {
    let initial_plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let initial_geometry =
        geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let interactive = graphics_capabilities(7, true, true);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial_plan, Some(&initial_geometry), Some(&interactive))
        .expect("initial frame");

    let moved_plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(11, 18, 13, 9));
    let (mut moved_bridge, moved) = bridge
        .prepare(b"cells", &moved_plan, Some(&initial_geometry), Some(&interactive))
        .expect("movement frame");
    assert!(moved.has_graphics());
    assert!(contains(moved.as_bytes(), b"a=p"));
    assert!(!contains(moved.as_bytes(), b"a=d"));
    assert_eq!(moved_bridge.placement_count(), 2);

    let mut resized_geometry = initial_geometry;
    resized_geometry.resize();
    resized_geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
    resized_geometry.observe_window_pixels(WindowPixels::new(64, 64));
    assert_eq!(
        resized_geometry.reconcile_with_size(TerminalSize::new(8, 4)),
        GeometryConfidence::Observed
    );
    let resized_plan = frame_plan(2, 8, 4, 64, 64, ClipRect::new(1, 1, 8, 16));
    let (mut resized_bridge, resized) = moved_bridge
        .prepare(b"resized", &resized_plan, Some(&resized_geometry), Some(&interactive))
        .expect("resize frame");
    assert!(resized.has_graphics());
    assert!(contains(resized.as_bytes(), b"a=p"));
    assert_eq!(resized_bridge.placement_count(), 2);

    let disabled = KittyGraphicsCapabilities::disabled(
        ProbeGeneration::new(7, KITTY_ROUTE).expect("generation"),
        TransferRouteEvidence::new(TransferRoute::Unknown, CapabilityEvidenceRecord::unknown(7)),
    );
    let (_, fallback) = resized_bridge
        .prepare(b"fallback", &resized_plan, Some(&resized_geometry), Some(&disabled))
        .expect("unknown Kitty proof keeps cell output");
    assert_eq!(fallback.as_bytes(), b"fallback");
    assert!(!fallback.has_graphics());

    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let (clean, cleanup) = resized_bridge
        .prepare_cleanup_for_generation(b"fallback", usize::MAX, &generation)
        .expect("fallback cleanup");
    assert!(!clean.has_state());
    assert!(contains(cleanup.as_bytes(), b"a=d"));
    assert!(cleanup.as_bytes().ends_with(b"fallback"));
    let (_, idle) = clean
        .prepare_cleanup_for_generation(b"fallback", usize::MAX, &generation)
        .expect("idempotent cleanup");
    assert!(idle.is_empty());

    let observed_fixture = KittyProfileFixture::captured();
    assert_eq!(observed_fixture.state(KittyFeature::Cleanup), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Resize), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Movement), FixtureState::Supported);
}

#[test]
fn kitty_capture_evidence_is_observed_and_unknown_optional_features_fail_closed() {
    let media_only = KittyGraphicsCapabilities::supported(
        ProbeGeneration::new(7, KITTY_ROUTE).expect("generation"),
        TransferRouteEvidence::new(TransferRoute::Local, observed(7)),
    );
    assert!(media_only.supports_rgb());
    assert!(media_only.supports_direct_transfer());
    assert!(media_only.supports_media());
    assert!(!media_only.encoding.supports_encoding(GraphicsEncoding::RawRgba));
    assert!(!media_only.encoding.supports_compression(GraphicsCompression::Zlib));
    assert!(!media_only.transfer.supports(TransferMedia::Chunked));
    assert!(!media_only.composition.supports(CompositionFeature::StaticComposition));
    assert!(!media_only.composition.supports(CompositionFeature::InteractivePlacement));

    let fixture = KittyProfileFixture::captured();
    let evidence = observed_capabilities(&fixture.capture);
    assert!(evidence.input.keyboard.protocol_evidence.enables());
    assert!(evidence.input.keyboard.phases.repeat.state.is_unknown());
    assert!(evidence.input.keyboard.phases.release.state.is_unknown());
    assert!(evidence.input.focus.state.is_unknown());
    assert!(evidence.input.bracketed_paste.state.is_unknown());
    assert!(evidence.input.mouse.motion.state.is_unknown());
    assert!(evidence.input.mouse.pixel.state.is_unknown());
    assert!(evidence.geometry.color_depth().is_none());
    assert!(evidence.geometry.synchronized_output().is_none());
    assert!(evidence.geometry.supports_compositing());
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::RawRgb));
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::RawRgba));
    assert!(evidence.encoding.supports_compression(GraphicsCompression::Zlib));
    assert!(evidence.transfer.supports(TransferMedia::Direct));
    assert!(evidence.transfer.supports(TransferMedia::Chunked));
    assert!(evidence.composition.supports(CompositionFeature::StaticMedia));
    assert!(evidence.composition.static_composition.state.is_unknown());
    assert!(evidence.composition.interactive_placement.state.is_unknown());
    for media in [TransferMedia::File, TransferMedia::TemporaryFile, TransferMedia::SharedMemory] {
        assert!(!evidence.transfer.supports(media));
        assert!(evidence.transfer.get(media).evidence.state.is_unknown());
    }

    let uncertified = KittyProfileFixture::uncertified();
    assert_eq!(uncertified.certification(), KittyCertification::PhysicalUnavailable);
    assert!(
        KittyFeature::ALL
            .iter()
            .all(|feature| uncertified.state(*feature) == FixtureState::Unknown)
    );
}

#[test]
fn static_profile_keeps_generic_kgp_and_optional_operations_independent() {
    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let route = TransferRouteEvidence::new(TransferRoute::Local, observed(7));
    let generic = KittyGraphicsCapabilities::supported(generation.clone(), route);
    assert!(generic.supports_media());
    assert!(
        KittyStaticFeature::ALL
            .into_iter()
            .all(|feature| !generic.supports_static_feature(feature))
    );

    let static_graphics = KittyGraphicsCapabilities::supported(generation.clone(), route)
        .with_static_profile(complete_static_profile(generation.clone()));
    assert!(
        KittyStaticFeature::ALL
            .into_iter()
            .all(|feature| static_graphics.supports_static_feature(feature))
    );

    let missing_crop = complete_static_profile(generation.clone())
        .with_evidence(KittyStaticFeature::Crop, CapabilityEvidenceRecord::unknown(7));
    let partial = static_graphics.with_static_profile(missing_crop);
    assert!(!partial.supports_static_feature(KittyStaticFeature::Crop));
    assert!(partial.supports_static_feature(KittyStaticFeature::Placement));
    assert_eq!(partial.generation, generation);
}

#[test]
fn missing_crop_proof_keeps_the_complete_cell_fallback() {
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let mut graphics = graphics_capabilities(7, true, false);
    graphics.static_profile = graphics
        .static_profile
        .clone()
        .with_evidence(KittyStaticFeature::Crop, CapabilityEvidenceRecord::unknown(7));
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&graphics))
        .expect("missing crop proof must fall back to cells");

    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
}
