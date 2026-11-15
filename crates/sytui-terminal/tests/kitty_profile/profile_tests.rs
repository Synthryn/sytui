use super::*;

#[test]
fn kitty_fixture_pins_build_platform_and_records_physical_capture() {
    let fixture = KittyProfileFixture::captured();
    assert_eq!(fixture.capture.binding.version, KITTY_VERSION);
    assert_eq!(fixture.capture.binding.platform, KITTY_PLATFORM);
    assert_eq!(fixture.capture.binding.route, KITTY_ROUTE);
    assert_eq!(fixture.capture.binding.session_generation, KITTY_SESSION);
    assert!(fixture.capture.binding.is_valid());
    assert_eq!(fixture.certification(), KittyCertification::PhysicalCaptured);
    assert_eq!(KittyFeature::ALL.len(), KITTY_FEATURE_COUNT);
    for feature in KittyFeature::ALL {
        assert_eq!(fixture.state(feature), FixtureState::Supported);
    }
}

#[test]
fn static_kitty_profile_is_independent_and_generation_scoped() {
    let generation = ProbeGeneration::new(KITTY_SESSION, KITTY_ROUTE).expect("generation");
    let profile = complete_static_profile(generation.clone());
    for feature in KittyStaticFeature::ALL {
        assert!(profile.supports(feature, &generation), "{}", feature.as_str());
        let unknown = profile
            .clone()
            .with_evidence(feature, CapabilityEvidenceRecord::unknown(KITTY_SESSION));
        assert!(!unknown.supports(feature, &generation), "{}", feature.as_str());
        let rejected = profile.clone().with_evidence(
            feature,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::LiveBehavior,
                CapabilityConfidence::Observed,
                KITTY_SESSION,
                2,
            ),
        );
        assert!(!rejected.supports(feature, &generation), "{}", feature.as_str());
    }

    let stale = complete_static_profile(
        ProbeGeneration::new(KITTY_SESSION + 1, KITTY_ROUTE).expect("stale generation"),
    );
    assert!(!stale.supports(KittyStaticFeature::Placement, &generation));
    let foreign_route = complete_static_profile(
        ProbeGeneration::new(KITTY_SESSION, "other-route").expect("foreign route"),
    );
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
    let generic_query = KittyGraphicsCapabilities::supported(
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
fn kitty_capture_requires_an_intact_binding_and_each_independent_observation() {
    let captured = KittyProfileFixture::captured();
    for feature in KittyFeature::ALL {
        let missing = captured.clone().without_feature(feature);
        assert_eq!(missing.state(feature), FixtureState::Unknown);
        assert_eq!(missing.certification(), KittyCertification::PhysicalUnavailable);
    }

    for tampered in
        [captured.clone().tamper_binding(true, false), captured.tamper_binding(false, true)]
    {
        assert_eq!(tampered.certification(), KittyCertification::PhysicalUnavailable);
        assert!(
            KittyFeature::ALL
                .iter()
                .all(|feature| tampered.state(*feature) == FixtureState::Unknown)
        );
    }

    for tampered in [
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.version = "kitty-unknown";
            value
        },
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.platform = "unknown-platform";
            value
        },
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.session_generation = KITTY_SESSION + 1;
            value
        },
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.capture_id = 0;
            value
        },
    ] {
        assert_eq!(tampered.certification(), KittyCertification::PhysicalUnavailable);
        assert!(
            KittyFeature::ALL
                .iter()
                .all(|feature| tampered.state(*feature) == FixtureState::Unknown)
        );
    }

    let mut mismatched_reply = KittyProfileFixture::captured();
    mismatched_reply.capture.query.response_id = 32;
    assert_eq!(mismatched_reply.state(KittyFeature::Query), FixtureState::Unknown);
    assert_eq!(mismatched_reply.certification(), KittyCertification::PhysicalUnavailable);

    let mut stale_reply = KittyProfileFixture::captured();
    stale_reply.capture.query.evidence.session_generation = KITTY_SESSION + 1;
    assert_eq!(stale_reply.state(KittyFeature::Query), FixtureState::Unknown);
    assert_eq!(stale_reply.certification(), KittyCertification::PhysicalUnavailable);

    let mut stale_command = KittyProfileFixture::captured();
    stale_command.capture.commands[0].evidence.route = "stale-route";
    assert_eq!(stale_command.state(KittyFeature::Ids), FixtureState::Unknown);
    assert_eq!(stale_command.certification(), KittyCertification::PhysicalUnavailable);
}

#[test]
fn kitty_capture_keeps_correlated_query_ids_ordered_commands_and_scoped_cleanup() {
    let capture = KittyProfileFixture::captured().capture;
    assert_eq!(capture.query.expected_id, 31);
    assert_eq!(capture.query.response_id, 31);
    assert_eq!(capture.query.evidence.session_generation, KITTY_SESSION);
    assert_eq!(capture.query.evidence.route, KITTY_ROUTE);
    assert_eq!(capture.da1_payload, "62;52;");
    assert_eq!(
        capture.formats.map(|format| (format.format, format.reply.expected_id)),
        [(KittyFormat::Rgb, 101), (KittyFormat::Rgba, 102)]
    );
    assert_eq!(capture.zlib_compression, GraphicsCompression::Zlib);
    assert_eq!(capture.zlib.expected_id, 105);
    assert_eq!(capture.chunking.expected_id, 104);
    assert_eq!(capture.chunk_count, 32);
    assert!(capture.chunk_markers);
    assert!(command_trace_valid(&capture.commands, &capture.binding));
    assert!(cleanup_trace_valid(&capture.commands, &capture.binding));
    assert_eq!(capture.cleanup_scope, [(1, 1), (1, 2)]);
    assert_eq!(capture.cleanup_image, 1);
    assert!(
        capture
            .commands
            .iter()
            .filter(|command| command.kind == CommandKind::ScopedDelete)
            .all(|command| command.image_id == Some(1) && command.placement_id.is_some())
    );
}

#[test]
fn kitty_query_formats_chunking_and_ids_use_bounded_protocol_vectors() {
    let fixture = KittyProfileFixture::uncertified();
    assert_eq!(KittyGraphicsProbe::query(), b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
    assert_eq!(
        KittyGraphicsProbe::encode_query(KittyQueryId::new(42).expect("positive id")),
        b"\x1b_Gi=42,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c"
    );
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b\\"), FixtureState::Supported);
    assert_eq!(parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"), FixtureState::Unsupported);
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b"), FixtureState::Unknown);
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

    let chunked = KittyTransferFramer::new(TransferLimits::new(32, 256))
        .frame(&KittyTransferPayload::rgba(32, 1, vec![0xab; 128]).expect("chunked payload"))
        .expect("chunked transfer");
    assert!(chunked.chunk_count() > 1);
    let chunks = chunked.chunks().collect::<Vec<_>>();
    assert!(contains(chunks[0], b"m=1"));
    assert!(contains(chunks[chunks.len() - 1], b"m=0"));
    let identified = chunked
        .with_image_id(KittyQueryId::new(99).expect("positive image id"))
        .expect("image identity");
    assert!(contains(identified.chunks().next().expect("first chunk"), b"i=99"));

    let mut allocator = KittyProbeIdAllocator::new(u32::MAX - 1).expect("allocator");
    assert_eq!(allocator.allocate().expect("first id").get(), u32::MAX - 1);
    assert_eq!(allocator.allocate().expect("second id").get(), u32::MAX);
    assert!(allocator.allocate().is_err());

    let captured = KittyProfileFixture::captured();
    for feature in [
        KittyFeature::Query,
        KittyFeature::Da1,
        KittyFeature::Formats,
        KittyFeature::Zlib,
        KittyFeature::Chunking,
        KittyFeature::Ids,
    ] {
        assert_eq!(captured.state(feature), FixtureState::Supported);
    }
    assert_eq!(fixture.certification(), KittyCertification::PhysicalUnavailable);
}

#[test]
fn kitty_placement_harness_exercises_crop_offset_alpha_and_signed_z() {
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let graphics = graphics_capabilities(7, true, false);
    let (mut bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&graphics))
        .expect("supported Kitty frame");
    assert!(frame.has_graphics());
    assert!(frame.as_bytes().ends_with(b"cells"));
    assert!(contains(frame.as_bytes(), b"i=1"));
    assert!(contains(frame.as_bytes(), b"p=1"));
    assert!(contains(frame.as_bytes(), b"p=2"));
    assert!(contains(frame.as_bytes(), b"x=2,y=1,w=10,h=6"));
    assert!(contains(frame.as_bytes(), b"X=3,Y=2"));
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

    let observed_fixture = KittyProfileFixture::captured();
    assert_eq!(observed_fixture.state(KittyFeature::Placements), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Crop), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Offset), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Alpha), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::SignedZ), FixtureState::Supported);
}
