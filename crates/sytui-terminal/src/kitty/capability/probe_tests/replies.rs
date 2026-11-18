use super::*;

pub(super) fn route(generation: u64) -> TransferRouteEvidence {
    TransferRouteEvidence::new(
        TransferRoute::Local,
        CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
            generation,
            1,
        ),
    )
}

pub(super) fn record(generation: u64, route: &str, event: InputEvent) -> TerminalInputEvent {
    TerminalInputEvent { session_generation: generation, route_generation: route.to_owned(), event }
}

pub(super) fn apc(generation: u64, route: &str, id: u32, payload: &str) -> TerminalInputEvent {
    record(
        generation,
        route,
        InputEvent::Reply {
            kind: InputReplyKind::Apc,
            command: format!("Gi={id}"),
            payload: payload.to_owned(),
        },
    )
}

pub(super) fn da(generation: u64, route: &str) -> TerminalInputEvent {
    record(
        generation,
        route,
        InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("c"),
            payload: String::from("1;2;4"),
        },
    )
}

pub(super) fn dispatch(
    probe: &mut KittyGraphicsProbe,
    coordinator: &mut AsyncProbeCoordinator,
    generation: ProbeGeneration,
    at_ms: u64,
) -> KittyProbeStart {
    let request = probe.start(generation).expect("prepare Kitty query");
    let start = coordinator.start(request.spec, &request.query, at_ms).expect("admit Kitty query");
    probe.bind(start).expect("bind dispatcher token")
}

#[test]
pub(super) fn query_is_exact_and_request_supplies_its_matcher_spec() {
    let mut probe = KittyGraphicsProbe::new(route(0));
    let generation = ProbeGeneration::default();
    let request = probe.start(generation.clone()).expect("query request");
    assert_eq!(request.query, KITTY_PROBE_QUERY);
    assert_eq!(request.spec.name, "graphics.kitty");
    assert_eq!(request.spec.matcher.kind(), InputReplyKind::Apc);
    assert_eq!(request.spec.matcher.command(), "Gi=31");
    assert_eq!(request.spec.request.query_bytes, request.query.len());
    assert_eq!(KittyGraphicsProbe::query(), KITTY_PROBE_QUERY);
    assert_eq!(kitty_graphics_query(KittyQueryId::default()), KITTY_GRAPHICS_QUERY);
    assert!(request.query.len() <= MAX_KITTY_QUERY_BYTES);
    assert_eq!(probe.start(generation), Err(KittyProbeError::AlreadyPending));
}

#[test]
pub(super) fn raw_rgba_probe_preserves_rgb_bytes_and_admits_only_rgba_on_success() {
    let generation = ProbeGeneration::default();
    let mut probe = KittyGraphicsProbe::raw_rgba(route(0)).expect("raw RGBA probe");
    let request = probe.start(generation).expect("raw RGBA request");
    assert_eq!(request.encoding, GraphicsEncoding::RawRgba);
    assert_eq!(request.query, KITTY_RGBA_PROBE_QUERY);
    assert_eq!(request.spec.request.image_query_bytes, KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD.len());
    assert_eq!(
        KittyGraphicsProbe::encode_query_for_encoding(
            KittyQueryId::new(42).expect("query id"),
            GraphicsEncoding::RawRgba,
        ),
        b"\x1b_Gi=42,s=1,v=1,a=q,t=d,f=32,o=z;eNpjYGBgAAAABAAB\x1b\\\x1b[c"
    );
    assert!(matches!(
        KittyGraphicsProbe::with_encoding(route(0), GraphicsEncoding::Unknown),
        Err(KittyProbeError::UnsupportedEncoding { encoding: GraphicsEncoding::Unknown })
    ));

    let mut coordinator = AsyncProbeCoordinator::default();
    let query_id = request.id;
    let start = coordinator.start(request.spec, &request.query, 0).expect("admit query");
    probe.bind(start).expect("bind query");
    let events = coordinator.receive(apc(0, "0", query_id.get(), "OK"), 1).expect("receive reply");
    probe.apply_events(&events);
    let capabilities = probe.status().capabilities().expect("capabilities");
    assert!(probe.status().is_supported());
    assert!(capabilities.supports_rgba());
    assert!(!capabilities.supports_rgb());
}

#[test]
pub(super) fn reply_policy_is_explicit_and_query_mode_stays_bounded() {
    let generation = ProbeGeneration::default();
    let mut probe = KittyGraphicsProbe::new(route(0));
    let request =
        probe.start_with_reply_policy(generation, KittyReplyPolicy::Query).expect("query policy");
    assert_eq!(request.reply_policy, KittyReplyPolicy::Query);
    assert_eq!(request.query, b"\x1b_Gi=31,q=1,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
    assert_eq!(probe.reply_policy(), KittyReplyPolicy::Query);
    assert!(KittyReplyPolicy::Query.preserves_errors());
}

#[test]
pub(super) fn strict_parser_rejects_stripped_and_malformed_apc_replies() {
    assert_eq!(
        parse_kitty_reply(&apc(0, "0", 31, "OK")),
        Ok(KittyProbeReply::Success { id: KittyQueryId::default() })
    );
    assert_eq!(
        parse_kitty_reply(&apc(0, "0", 31, "EINVAL: bad query")),
        Ok(KittyProbeReply::Error {
            id: KittyQueryId::default(),
            message: String::from("EINVAL: bad query"),
        })
    );
    assert_eq!(
        parse_kitty_reply(&record(0, "0", InputEvent::Text(String::from("Gi=31;OK")))),
        Err(KittyProbeError::MalformedReply)
    );
    assert_eq!(parse_kitty_reply(&apc(0, "0", 31, "OK\n")), Err(KittyProbeError::MalformedReply));
    assert_eq!(
        parse_kitty_reply(&record(
            0,
            "0",
            InputEvent::Reply {
                kind: InputReplyKind::Apc,
                command: String::from("Gi=31,p=2"),
                payload: String::from("OK"),
            },
        )),
        Err(KittyProbeError::MalformedReply)
    );
    let oversized = "x".repeat(MAX_KITTY_REPLY_BYTES + 1);
    assert_eq!(
        parse_kitty_reply_payload(KittyQueryId::default(), &oversized),
        Err(KittyProbeError::MalformedReply)
    );
}

#[test]
pub(super) fn query_id_allocator_exhausts_without_wrapping_or_retaining_history() {
    let mut allocator = KittyQueryIdAllocator::new(u32::MAX).expect("max id is valid");
    assert_eq!(allocator.allocate(), KittyQueryId::new(u32::MAX));
    assert_eq!(allocator.allocated(), 1);
    assert_eq!(allocator.allocate(), Err(KittyProbeError::IdExhausted));
    assert_eq!(allocator.allocated(), 1);
}

#[test]
pub(super) fn concurrent_process_probe_ids_are_unique_and_bounded() {
    let ids = Arc::new(Mutex::new(Vec::new()));
    std::thread::scope(|scope| {
        for _ in 0..32 {
            let ids = Arc::clone(&ids);
            scope.spawn(move || {
                let probe = KittyGraphicsProbe::with_process_unique_id_and_encoding(
                    route(0),
                    GraphicsEncoding::RawRgb,
                )
                .expect("process probe");
                ids.lock().expect("ids lock").push(probe.id().get());
            });
        }
    });
    let mut ids = ids.lock().expect("ids lock").clone();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 32);
    assert!(ids.windows(2).all(|window| window[0] < window[1]));
    assert!(
        PROCESS_KITTY_WIRE_IDS.lock().expect("namespace lock").probe_order.len()
            <= MAX_PROCESS_KITTY_PROBE_RESERVATIONS
    );
}

#[test]
pub(super) fn success_projects_only_rgb_direct_static_media_and_no_generic_route_bit() {
    let capabilities = KittyProbeCapabilities::supported(ProbeGeneration::default(), route(0));
    assert!(capabilities.supports_rgb());
    assert!(capabilities.supports_direct_transfer());
    assert!(capabilities.supports_media());
    assert!(!capabilities.encoding.supports_encoding(GraphicsEncoding::RawRgba));
    assert!(!capabilities.encoding.supports_compression(crate::GraphicsCompression::Zlib));
    assert!(!capabilities.transfer.supports(TransferMedia::Chunked));
    assert!(!capabilities.transfer.supports(TransferMedia::File));
    assert!(!capabilities.composition.supports(crate::CompositionFeature::StaticComposition));
    assert!(!capabilities.composition.supports(crate::CompositionFeature::InteractivePlacement));
    assert!(!capabilities.route.supports(CAPABILITY_IMAGES));
}

#[test]
pub(super) fn direct_encoding_helpers_fail_closed_for_unrelated_encodings() {
    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let route = route(7);
    let expected = KittyProbeCapabilities::disabled(generation.clone(), route);

    let encoding = GraphicsEncoding::Unknown;
    assert_eq!(
        KittyProbeCapabilities::supported_for_encoding(generation.clone(), route, encoding),
        expected,
        "supported helper admitted an unknown encoding",
    );
    assert_eq!(
        KittyProbeCapabilities::rejected_for_encoding(generation, route, encoding),
        expected,
        "rejected helper manufactured evidence for an unknown encoding",
    );
}

#[test]
pub(super) fn passive_dispatch_applies_success_error_da_and_duplicate_without_draining() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(KITTY_PROBE_QUERY, b"\x1b[?1;2;4c\x1b_Gi=31;OK\x1b\\", 0, 1),
        FakeTerminalAction::reply_for(
            kitty_probe_query(KittyQueryId::new(32).expect("id")),
            b"\x1b_Gi=32;EINVAL\x1b\\\x1b[?1;2c",
            0,
            0,
        ),
    ])
    .expect("script");
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("coordinator");
    let generation = ProbeGeneration::default();
    let mut first = KittyGraphicsProbe::new(route(0));
    let first_start = dispatch(&mut first, &mut coordinator, generation.clone(), 0);
    assert_eq!(first_start.id, 31);
    peer.write(&first_start.query).expect("first query");
    for record in peer.poll_events() {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = first.observe_record(&record);
        let events = coordinator.receive(record, 0).expect("dispatch first reply");
        first.apply_events(&events);
    }
    assert!(first.status().is_supported());
    assert!(first.saw_device_attributes());
    assert!(first.device_attributes().is_some());
    assert_eq!(coordinator.outstanding(), 0);

    let mut second = KittyGraphicsProbe::with_id(route(0), 32).expect("second probe");
    let second_start = dispatch(&mut second, &mut coordinator, generation, 1);
    peer.write(&second_start.query).expect("second query");
    for record in peer.poll_events() {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = second.observe_record(&record);
        let events = coordinator.receive(record, 1).expect("dispatch second reply");
        second.apply_events(&events);
    }
    assert!(
        matches!(second.status(), KittyProbeStatus::Rejected { message, .. } if message == "EINVAL")
    );
    assert!(first.status().is_supported());
}

#[test]
pub(super) fn passive_dispatch_handles_out_of_order_timeout_late_and_reconnect() {
    let first_query = kitty_probe_query(KittyQueryId::default());
    let second_id = KittyQueryId::new(32).expect("id");
    let second_query = kitty_probe_query(second_id);
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(first_query, b"\x1b_Gi=31;OK\x1b\\", 20, 0),
        FakeTerminalAction::reply_for(second_query, b"\x1b_Gi=32;OK\x1b\\", 5, 0),
    ])
    .expect("script");
    let limits = ProbeLimits {
        max_outstanding_probes: 2,
        max_startup_budget_ms: 20_000,
        ..ProbeLimits::DEFAULT
    };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("coordinator");
    let generation = ProbeGeneration::default();
    let mut first = KittyGraphicsProbe::new(route(0));
    let mut second = KittyGraphicsProbe::with_id(route(0), 32).expect("second probe");
    let first_start = dispatch(&mut first, &mut coordinator, generation.clone(), 0);
    let second_start = dispatch(&mut second, &mut coordinator, generation, 0);
    peer.write(&first_start.query).expect("first query");
    peer.write(&second_start.query).expect("second query");
    peer.advance(5);
    for record in peer.poll_events() {
        let events = coordinator.receive(record, 5).expect("dispatch early reply");
        second.apply_events(&events);
        first.apply_events(&events);
    }
    assert!(second.status().is_supported());
    assert!(!first.status().is_supported());
    peer.advance(15);
    for record in peer.poll_events() {
        let events = coordinator.receive(record, 20).expect("dispatch late reply");
        first.apply_events(&events);
    }
    assert!(first.status().is_supported());

    let mut quiet = KittyGraphicsProbe::with_id(route(0), 33).expect("quiet probe");
    let quiet_start = dispatch(&mut quiet, &mut coordinator, ProbeGeneration::default(), 20);
    let timeout = coordinator.poll(DEFAULT_KITTY_PROBE_DEADLINE_MS + 21).expect("timeout");
    quiet.apply_events(&timeout);
    assert!(quiet.status().is_quiet());
    let late = coordinator
        .receive(apc(0, "0", quiet_start.id.get(), "OK"), DEFAULT_KITTY_PROBE_DEADLINE_MS + 22)
        .expect("late reply");
    quiet.apply_events(&late);
    assert!(quiet.status().is_quiet());

    let cancelled = coordinator
        .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 10_000)
        .expect("reconnect");
    quiet.apply_events(&cancelled);
    quiet.reset(route(1));
    let current = dispatch(
        &mut quiet,
        &mut coordinator,
        ProbeGeneration::new(1, "route-2").expect("generation"),
        10_000,
    );
    assert_ne!(quiet_start.id, current.id);
    assert!(!quiet.status().is_supported());
}
