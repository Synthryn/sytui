use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CellDimensions, CompositionFeature, CropRect, GeometryConfidence, GraphicsCapabilityProfile,
    GraphicsCompression, GraphicsEncoding, InputEvent, InputParser, KittyFormat, KittyFrameBridge,
    KittyFrameGeometry, KittyFramePlacement, KittyFramePlan, KittyFrameResource,
    KittyGraphicsProbe, KittyProbeCapabilities, KittyProbeReply, KittyQueryId,
    KittyQueryIdAllocator, KittyStackingBounds, KittyStackingEntry, KittyStackingKind,
    KittyStaticFeature, KittyStaticProfile, KittyTransferFrame, KittyTransferPayload,
    PlacementTextLayer, ProbeGeneration, TerminalColorDepth, TerminalSize,
    TerminalTextGeometryCapabilities, TransferLimits, TransferMedia, TransferRoute,
    TransferRouteEvidence, WindowPixels, lower_kitty_stacking, parse_kitty_reply,
    parse_kitty_reply_payload,
};

const KITTY_ROUTE: &str = "kitty-v0.48.1-macos-arm64";

#[test]
fn cleanup_resize_and_movement_keep_fallbacks_bounded() {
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

    let disabled = KittyProbeCapabilities::disabled(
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
}

#[test]
fn generic_kitty_support_leaves_optional_media_unproven() {
    let media_only = KittyProbeCapabilities::supported(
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
}

#[test]
fn static_profile_keeps_generic_kgp_and_optional_operations_independent() {
    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let route = TransferRouteEvidence::new(TransferRoute::Local, observed(7));
    let generic = KittyProbeCapabilities::supported(generation.clone(), route);
    assert!(generic.supports_media());
    assert!(
        KittyStaticFeature::ALL
            .into_iter()
            .all(|feature| !generic.supports_static_feature(feature))
    );

    let static_graphics = KittyProbeCapabilities::supported(generation.clone(), route)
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
fn static_kitty_profile_is_independent_and_generation_scoped() {
    let generation = ProbeGeneration::new(1, KITTY_ROUTE).expect("generation");
    let profile = complete_static_profile(generation.clone());
    for feature in KittyStaticFeature::ALL {
        assert!(profile.supports(feature, &generation), "{}", feature.as_str());
        let unknown = profile.clone().with_evidence(feature, CapabilityEvidenceRecord::unknown(1));
        assert!(!unknown.supports(feature, &generation), "{}", feature.as_str());
        let rejected = profile.clone().with_evidence(
            feature,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::LiveBehavior,
                CapabilityConfidence::Observed,
                1,
                2,
            ),
        );
        assert!(!rejected.supports(feature, &generation), "{}", feature.as_str());
    }

    let stale =
        complete_static_profile(ProbeGeneration::new(2, KITTY_ROUTE).expect("stale generation"));
    assert!(!stale.supports(KittyStaticFeature::Placement, &generation));
    let foreign_route =
        complete_static_profile(ProbeGeneration::new(1, "other-route").expect("foreign route"));
    assert!(!foreign_route.supports(KittyStaticFeature::Placement, &generation));
}

#[test]
fn static_kitty_lowering_falls_back_when_any_required_feature_is_missing() {
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let complete = graphics_capabilities(7, true, true);

    for feature in KittyStaticFeature::ALL {
        let capabilities = complete.clone().with_static_profile(
            complete
                .static_profile
                .clone()
                .with_evidence(feature, CapabilityEvidenceRecord::unknown(7)),
        );
        let (bridge, frame) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&geometry), Some(&capabilities))
            .expect("missing static evidence must be a safe cell fallback");
        assert_eq!(frame.as_bytes(), b"cells", "{}", feature.as_str());
        assert!(!frame.has_graphics(), "{}", feature.as_str());
        assert!(!bridge.has_state(), "{}", feature.as_str());
    }

    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let generic_query = KittyProbeCapabilities::supported(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, observed(7)),
    );
    let (bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&generic_query))
        .expect("generic KGP evidence must remain fail-closed");
    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
    assert!(!bridge.has_state());

    for profile in [
        complete_static_profile(
            ProbeGeneration::new(8, KITTY_ROUTE).expect("stale profile generation"),
        ),
        complete_static_profile(
            ProbeGeneration::new(7, "foreign-route").expect("foreign profile route"),
        ),
    ] {
        let capabilities = complete.clone().with_static_profile(profile);
        let (bridge, frame) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&geometry), Some(&capabilities))
            .expect("stale profile must be a safe cell fallback");
        assert_eq!(frame.as_bytes(), b"cells");
        assert!(!frame.has_graphics());
        assert!(!bridge.has_state());
    }
}

#[test]
fn query_formats_chunking_and_ids_use_bounded_protocol_vectors() {
    assert_eq!(KittyGraphicsProbe::query(), b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
    assert_eq!(
        KittyGraphicsProbe::encode_query(KittyQueryId::new(42).expect("positive id")),
        b"\x1b_Gi=42,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c"
    );
    assert_eq!(reply_accepted(b"\x1b_Gi=31;OK\x1b\\"), Some(true));
    assert_eq!(reply_accepted(b"\x1b_Gi=31;EINVAL\x1b\\"), Some(false));
    assert_eq!(reply_accepted(b"\x1b_Gi=31;OK\x1b"), None);
    assert!(
        parse_kitty_reply_payload(KittyQueryId::new(31).expect("positive id"), "OK")
            .expect("valid reply")
            .is_success()
    );

    let rgb = KittyTransferPayload::rgb(2, 1, [1, 2, 3, 4, 5, 6]).expect("RGB payload");
    let rgba = KittyTransferPayload::rgba(1, 1, [1, 2, 3, 4]).expect("RGBA payload");
    assert_eq!(rgb.format(), KittyFormat::Rgb);
    assert_eq!(rgb.encode_metadata().expect("RGB metadata"), b"\x1b_Ga=t,f=24,t=d,s=2,v=1\x1b\\");
    assert_eq!(rgba.format(), KittyFormat::Rgba);
    assert_eq!(rgba.encode_metadata().expect("RGBA metadata"), b"\x1b_Ga=t,f=32,t=d,s=1,v=1\x1b\\");

    let compressed = KittyTransferPayload::rgba(8, 8, vec![0; 8 * 8 * 4])
        .expect("compressible RGBA")
        .choose_compression(&GraphicsCapabilityProfile::partial(7))
        .expect("compression admission");
    assert_eq!(compressed.compression(), GraphicsCompression::Zlib);
    assert_eq!(compressed.decompress().expect("decompress"), vec![0; 8 * 8 * 4]);

    let chunked = KittyTransferFrame::new(
        &KittyTransferPayload::rgba(32, 1, vec![0xab; 128]).expect("chunked payload"),
        TransferLimits::new(32, 256),
    )
    .expect("chunked transfer");
    assert!(chunked.chunk_count() > 1);
    let chunks = chunked.chunks().collect::<Vec<_>>();
    assert!(contains(chunks[0], b"m=1"));
    assert!(contains(chunks[chunks.len() - 1], b"m=0"));
    let identified = chunked
        .with_image_id(KittyQueryId::new(99).expect("positive image id"))
        .expect("image identity");
    assert!(contains(identified.chunks().next().expect("first chunk"), b"i=99"));

    let mut allocator = KittyQueryIdAllocator::new(u32::MAX - 1).expect("allocator");
    assert_eq!(allocator.allocate().expect("first id").get(), u32::MAX - 1);
    assert_eq!(allocator.allocate().expect("second id").get(), u32::MAX);
    allocator.allocate().unwrap_err();
}

#[test]
fn placement_frame_carries_crop_offset_and_signed_z() {
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 10, 6));
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let graphics = graphics_capabilities(7, true, false);
    let (mut bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&graphics))
        .expect("supported Kitty frame");
    assert!(frame.has_graphics());
    let at =
        |needle: &[u8]| frame.as_bytes().windows(needle.len()).position(|window| window == needle);
    assert!(at(b"cells").is_some() && at(b"cells") < at(b"a=p,"));
    assert!(contains(frame.as_bytes(), b"i=1"));
    assert!(contains(frame.as_bytes(), b"p=1"));
    assert!(contains(frame.as_bytes(), b"p=2"));
    assert!(contains(frame.as_bytes(), b"x=2,y=1,w=10,h=6,X=3,Y=2"));
    assert!(contains(frame.as_bytes(), b"z=1"));
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(bridge.placement_count(), 2);

    let stacking = lower_kitty_stacking([
        KittyStackingEntry::from_stacking(
            1,
            KittyStackingKind::Image,
            -1,
            0,
            0,
            0,
            KittyStackingBounds::new(0, 0, 2, 1),
        ),
        KittyStackingEntry::from_stacking(
            2,
            KittyStackingKind::NativeText,
            0,
            1,
            1,
            u8::MAX,
            KittyStackingBounds::new(0, 0, 2, 1),
        ),
        KittyStackingEntry::from_stacking(
            3,
            KittyStackingKind::Image,
            1,
            2,
            2,
            u8::MAX,
            KittyStackingBounds::new(0, 0, 2, 1),
        ),
    ])
    .expect("stacking plan");
    assert!(stacking.promoted_text_ids().eq([2]));
    assert!(stacking.entries().iter().any(|entry| entry.identity == 1));
    assert!(!stacking.entries().iter().any(|entry| entry.identity == 2));
}

fn observed(generation: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        generation,
        1,
    )
}

fn complete_static_profile(generation: ProbeGeneration) -> KittyStaticProfile {
    let evidence = observed(generation.session());
    KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
            profile.with_evidence(feature, evidence)
        })
}

/// Whether the reply split across reads accepts the query; `None` without a complete reply.
fn reply_accepted(bytes: &[u8]) -> Option<bool> {
    let mut parser = InputParser::default();
    let record = bytes
        .chunks(3)
        .flat_map(|chunk| parser.feed(chunk, 0).events)
        .find(|event| matches!(event.event, InputEvent::Reply { .. }))?;
    match parse_kitty_reply(&record) {
        Ok(KittyProbeReply::Success { .. }) => Some(true),
        Ok(KittyProbeReply::Error { .. }) => Some(false),
        Err(_) => None,
    }
}

fn geometry_capabilities(
    generation: u64,
    size: TerminalSize,
    window: WindowPixels,
) -> TerminalTextGeometryCapabilities {
    let mut capabilities = TerminalTextGeometryCapabilities::new(generation);
    capabilities.observe_color_depth(TerminalColorDepth::TrueColor);
    capabilities.observe_synchronized_output(true);
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.observe_window_pixels(window);
    assert_eq!(capabilities.reconcile_with_size(size), GeometryConfidence::Observed);
    capabilities
}

fn graphics_capabilities(
    session: u64,
    static_composition: bool,
    interactive_placement: bool,
) -> KittyProbeCapabilities {
    let generation = ProbeGeneration::new(session, KITTY_ROUTE)
        .unwrap_or_else(|_| unreachable!("the pinned Kitty route is bounded"));
    let evidence = observed(session);
    let mut graphics = KittyProbeCapabilities::supported(
        generation.clone(),
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    graphics.encoding = GraphicsCapabilityProfile::partial(session);
    graphics.static_profile = complete_static_profile(generation);
    if static_composition {
        graphics.composition.static_composition = evidence;
    }
    if interactive_placement {
        graphics.composition.interactive_placement = evidence;
    }
    graphics
}

fn frame_plan(
    resize_generation: u64,
    columns: u16,
    rows: u16,
    window_width: u32,
    window_height: u32,
    first_destination: ClipRect,
) -> KittyFramePlan {
    KittyFramePlan {
        file_uploads: false,
        may_wait: false,
        overdue: false,
        geometry: KittyFrameGeometry {
            session_generation: 7,
            route_generation: String::from(KITTY_ROUTE),
            resize_generation,
            columns,
            rows,
            cell_width: 8,
            cell_height: 16,
            window_width,
            window_height,
        },
        resources: vec![KittyFrameResource {
            id: 9,
            generation: 1,
            width: 16,
            height: 8,
            rgba: vec![255; 16 * 8 * 4].into(),
        }],
        placements: vec![
            KittyFramePlacement {
                id: 1,
                resource_id: 9,
                resource_generation: 1,
                destination: first_destination,
                visible_destination: Some(first_destination),
                crop: Some(CropRect::new(2, 1, 10, 6)),
                z_index: 0,
                source_order: 0,
                alpha: 128,
                text_layer: PlacementTextLayer::BelowText,
            },
            KittyFramePlacement {
                id: 2,
                resource_id: 9,
                resource_generation: 1,
                destination: ClipRect::new(16, 16, 8, 16),
                visible_destination: Some(ClipRect::new(16, 16, 8, 16)),
                crop: None,
                z_index: 1,
                source_order: 1,
                alpha: u8::MAX,
                text_layer: PlacementTextLayer::AboveText,
            },
        ],
    }
}

fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|window| window == needle)
}
