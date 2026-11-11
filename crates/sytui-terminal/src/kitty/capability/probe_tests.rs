use std::sync::{Arc, Mutex};

use super::*;
use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
use crate::{
    AsyncProbeCoordinator, CAPABILITY_IMAGES, CapabilityConfidence, CapabilityEvidence,
    CapabilityEvidenceSource, InputParser, ProbeDispatcher, ProbeEventSink, ProbeLimits,
    ProbeSubmission, TerminalIo, TransferRoute,
};

fn route(generation: u64) -> TransferRouteEvidence {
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

fn record(generation: u64, route: &str, event: InputEvent) -> TerminalInputEvent {
    TerminalInputEvent { session_generation: generation, route_generation: route.to_owned(), event }
}

fn apc(generation: u64, route: &str, id: u32, payload: &str) -> TerminalInputEvent {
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

fn da(generation: u64, route: &str) -> TerminalInputEvent {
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

fn dispatch(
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
fn query_is_exact_and_request_supplies_its_matcher_spec() {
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
fn raw_rgba_probe_preserves_rgb_bytes_and_admits_only_rgba_on_success() {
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
fn reply_policy_is_explicit_and_query_mode_stays_bounded() {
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
fn strict_parser_rejects_stripped_and_malformed_apc_replies() {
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
fn query_id_allocator_exhausts_without_wrapping_or_retaining_history() {
    let mut allocator = KittyQueryIdAllocator::new(u32::MAX).expect("max id is valid");
    assert_eq!(allocator.allocate(), KittyQueryId::new(u32::MAX));
    assert_eq!(allocator.allocated(), 1);
    assert_eq!(allocator.allocate(), Err(KittyProbeError::IdExhausted));
    assert_eq!(allocator.allocated(), 1);
}

#[test]
fn concurrent_process_probe_ids_are_unique_and_bounded() {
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
fn success_projects_only_rgb_direct_static_media_and_no_generic_route_bit() {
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
fn direct_encoding_helpers_fail_closed_for_unrelated_encodings() {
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
fn passive_dispatch_applies_success_error_da_and_duplicate_without_draining() {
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
fn passive_dispatch_handles_out_of_order_timeout_late_and_reconnect() {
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

#[test]
fn dispatcher_generation_change_forces_a_fresh_id_and_fences_foreign_events() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = KittyGraphicsProbe::new(route(0));
    let initial_generation = dispatcher.generation().clone();
    let request = probe.start(initial_generation.clone()).expect("prepare initial query");
    let initial_id = request.id;
    let initial = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("admit initial query")
    };

    probe.apply_event(ProbeEvent::Completed {
        token: initial.token,
        name: String::from("unrelated-probe"),
        generation: initial_generation,
        payload: String::from("OK"),
    });
    assert_eq!(probe.token(), Some(initial.token));
    assert!(matches!(probe.status(), KittyProbeStatus::Pending));

    let next_generation = ProbeGeneration::new(1, "route-2").expect("next generation");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.reconnect(next_generation.clone(), 1, &mut sinks).expect("reconnect");
    }
    let request = probe.start(next_generation.clone()).expect("prepare next query");
    assert_ne!(request.id, KittyQueryId::default());
    let current = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 1, &mut sinks)
            .expect("admit next query")
    };
    assert_eq!(current.generation, next_generation);

    let events = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .receive(apc(0, "0", initial_id.get(), "OK"), 2, &mut sinks)
            .expect("classify old reply")
    };
    assert!(matches!(
        events.as_slice(),
        [ProbeEvent::Late { token, .. }] if *token == initial.token
    ));
    assert_eq!(probe.token(), Some(current.token));
    assert!(matches!(probe.status(), KittyProbeStatus::Pending));
}

#[test]
fn replacement_rgba_probe_uses_a_fresh_id_after_delayed_old_reply() {
    let mut ids = KittyQueryIdAllocator::default();
    let _rgb_id = ids.allocate().expect("RGB query id");
    let old_id = ids.allocate().expect("first RGBA query id");
    let replacement_id = ids.allocate().expect("replacement RGBA query id");
    assert_eq!(old_id.get(), 32);
    assert_eq!(replacement_id.get(), 33);

    let mut coordinator = AsyncProbeCoordinator::default();
    let old_generation = ProbeGeneration::default();
    let old_route = route(0);
    let mut old = KittyGraphicsProbe::with_id_and_encoding(
        old_route,
        old_id.get(),
        GraphicsEncoding::RawRgba,
    )
    .expect("old RGBA probe");
    let old_request = old.start(old_generation).expect("old request");
    let old_start =
        coordinator.start(old_request.spec, &old_request.query, 0).expect("admit old request");
    old.bind(old_start).expect("bind old request");

    let replacement_generation = ProbeGeneration::new(1, "route-1").expect("generation");
    let cancelled = coordinator.reconnect(replacement_generation.clone(), 2).expect("reconnect");
    old.apply_events(&cancelled);

    let mut replacement = KittyGraphicsProbe::with_id_and_encoding(
        route(1),
        replacement_id.get(),
        GraphicsEncoding::RawRgba,
    )
    .expect("replacement RGBA probe");
    let replacement_request =
        replacement.start(replacement_generation.clone()).expect("replacement request");
    let replacement_start = coordinator
        .start(replacement_request.spec, &replacement_request.query, 2)
        .expect("admit replacement request");
    replacement.bind(replacement_start).expect("bind replacement request");

    let delayed =
        coordinator.receive(apc(0, "0", old_id.get(), "OK"), 3).expect("classify delayed reply");
    replacement.apply_events(&delayed);
    assert!(matches!(replacement.status(), KittyProbeStatus::Pending));

    let current = coordinator
        .receive(
            apc(
                replacement_generation.session(),
                replacement_generation.route(),
                replacement_id.get(),
                "OK",
            ),
            4,
        )
        .expect("complete replacement reply");
    replacement.apply_events(&current);
    assert!(replacement.status().is_supported());
    assert!(
        replacement
            .status()
            .capabilities()
            .is_some_and(|capabilities| { capabilities.supports_rgba() })
    );
}

#[test]
fn close_reopen_process_ids_do_not_admit_delayed_old_replies() {
    let mut coordinator = AsyncProbeCoordinator::default();
    let old_generation = ProbeGeneration::new(1, "kitty-old").expect("old generation");
    let new_generation = ProbeGeneration::new(2, "kitty-new").expect("new generation");
    let mut old = KittyGraphicsProbe::with_id_and_encoding(route(1), 32, GraphicsEncoding::RawRgba)
        .expect("old RGBA probe");

    coordinator.reconnect(old_generation.clone(), 0).expect("open old owner");
    let old_first = dispatch(&mut old, &mut coordinator, old_generation.clone(), 0);
    assert_eq!(old_first.id.get(), 32);
    let completed =
        coordinator.receive(apc(1, "kitty-old", 32, "OK"), 1).expect("complete old probe");
    old.apply_events(&completed);

    let old_second_request = old.start(old_generation).expect("old reprobe");
    assert_eq!(old_second_request.id.get(), 33);
    let old_second = coordinator
        .start(old_second_request.spec, &old_second_request.query, 1)
        .expect("admit old reprobe");
    old.bind(old_second).expect("bind old reprobe");

    // Closing the old owner retires its active matcher before the new
    // owner starts. The process allocator must leave Gi=32 and Gi=33
    // unavailable to that replacement owner.
    let cancelled = coordinator.reconnect(new_generation.clone(), 2).expect("reconnect");
    old.apply_events(&cancelled);
    let mut current = KittyGraphicsProbe::with_process_unique_id_and_encoding(
        route(2),
        GraphicsEncoding::RawRgba,
    )
    .expect("new RGBA probe");
    while current.id().get() <= 33 {
        current = KittyGraphicsProbe::with_process_unique_id_and_encoding(
            route(2),
            GraphicsEncoding::RawRgba,
        )
        .expect("replacement RGBA probe");
    }
    let current_start = dispatch(&mut current, &mut coordinator, new_generation, 2);
    assert!(current_start.id.get() > 33);

    for old_id in [32, 33] {
        let delayed = coordinator
            .receive(apc(2, "kitty-new", old_id, "OK"), 3)
            .expect("classify delayed old reply");
        current.apply_events(&delayed);
    }
    assert!(matches!(current.status(), KittyProbeStatus::Pending));

    let accepted = coordinator
        .receive(apc(2, "kitty-new", current_start.id.get(), "OK"), 4)
        .expect("complete current probe");
    current.apply_events(&accepted);
    assert!(current.status().is_supported());
}

#[test]
fn da1_requires_an_active_current_generation_operation_and_survives_stale_events() {
    let generation = ProbeGeneration::default();
    let stale_generation = ProbeGeneration::new(1, "0").expect("stale generation");
    let mut coordinator = AsyncProbeCoordinator::default();
    let mut probe = KittyGraphicsProbe::new(route(0));

    assert!(!probe.observe_record(&da(0, "0")));
    let request = probe.start(generation).expect("prepare query");
    assert!(probe.observe_record(&da(0, "0")));
    assert!(probe.saw_device_attributes());

    let start = coordinator.start(request.spec, &request.query, 0).expect("admit query");
    probe.bind(start.clone()).expect("bind query");
    assert!(!probe.observe_record(&da(1, "0")));
    assert!(probe.saw_device_attributes());

    let stale_events = coordinator
        .receive(apc(stale_generation.session(), stale_generation.route(), 31, "OK"), 1)
        .expect("classify stale reply");
    assert!(matches!(
        stale_events.as_slice(),
        [ProbeEvent::StaleGeneration { token, .. }] if *token == start.token
    ));
    probe.apply_events(&stale_events);
    assert!(probe.saw_device_attributes());
    assert_eq!(probe.token(), Some(start.token));
    assert!(matches!(probe.status(), KittyProbeStatus::Pending));

    let completed = coordinator.receive(apc(0, "0", 31, "OK"), 2).expect("complete current reply");
    probe.apply_events(&completed);
    assert!(probe.status().is_supported());
    assert!(!probe.observe_record(&da(0, "0")));
    assert!(probe.saw_device_attributes());
}

#[test]
fn max_id_probe_reports_exhaustion_when_reprobe_needs_another_generation() {
    let mut coordinator = AsyncProbeCoordinator::default();
    let mut probe = KittyGraphicsProbe::with_id(route(0), u32::MAX).expect("max id probe");
    let request = probe.start(ProbeGeneration::default()).expect("first max-id query");
    let start = coordinator.start(request.spec, &request.query, 0).expect("admit max-id query");
    probe.bind(start).expect("bind max-id query");
    let events =
        coordinator.receive(apc(0, "0", u32::MAX, "OK"), 1).expect("complete max-id query");
    probe.apply_events(&events);
    assert!(probe.status().is_supported());
    assert_eq!(
        probe.start(ProbeGeneration::new(1, "route-2").expect("next generation")),
        Err(KittyProbeError::IdExhausted)
    );
}

#[test]
fn oversized_correlated_reply_is_malformed_and_releases_the_probe() {
    let limits = ProbeLimits { max_reply_bytes: 1, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = KittyGraphicsProbe::new(route(0));
    let request = probe.start(dispatcher.generation().clone()).expect("prepare query");
    let token = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("admit query")
            .token
    };

    let events = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .receive(apc(0, "0", KITTY_GRAPHICS_QUERY_ID, "OK"), 1, &mut sinks)
            .expect("classify oversized reply")
    };
    assert!(matches!(
        events.as_slice(),
        [ProbeEvent::Rejected { token: rejected, .. }] if *rejected == token
    ));
    assert!(matches!(probe.status(), KittyProbeStatus::Malformed(_)));
    assert_eq!(probe.token(), None);
    assert_eq!(dispatcher.outstanding(), 0);
}

#[test]
fn malformed_completed_event_stays_disabled_and_da_parser_is_bounded() {
    let mut probe = KittyGraphicsProbe::new(route(0));
    let mut coordinator = AsyncProbeCoordinator::default();
    let start = dispatch(&mut probe, &mut coordinator, ProbeGeneration::default(), 0);
    probe.apply_event(&ProbeEvent::Completed {
        token: start.token,
        name: String::from("graphics.kitty"),
        generation: ProbeGeneration::default(),
        payload: String::from("OK\n"),
    });
    assert!(matches!(probe.status(), KittyProbeStatus::Malformed(_)));
    assert!(!probe.status().is_supported());
    assert_eq!(
        parse_device_attributes(&da(0, "0")).map(|reply| reply.parameters),
        Ok(vec![1, 2, 4])
    );
    assert!(!probe.observe_record(&record(0, "0", InputEvent::Text(String::from("[?1;2;4c")),)));
}

#[test]
fn input_parser_emits_correlated_apc_reply_shape() {
    let mut parser = InputParser::default();
    let result = parser.feed(b"\x1b_Gi=31;OK\x1b\\", 0);
    assert!(matches!(
        result.events.as_slice(),
        [event]
            if matches!(
                &event.event,
                InputEvent::Reply {
                    kind: InputReplyKind::Apc,
                    command,
                    payload,
                } if command == "Gi=31" && payload == "OK"
            )
    ));
}

/// Drive one static stage through the real coordinator with a scripted reply payload.
fn static_stage(
    probe: &mut KittyStaticProbe,
    coordinator: &mut AsyncProbeCoordinator,
    at_ms: u64,
    reply: Option<&str>,
) -> String {
    let request = probe.next_request().expect("encode stage").expect("stage due");
    let start = coordinator.start(request.spec, &request.query, at_ms).expect("admit stage");
    probe.bind(&start).expect("bind stage");
    let query = String::from_utf8(request.query).expect("ascii query");
    let placement = query
        .rsplit("\x1b_G")
        .next()
        .and_then(|command| {
            command.split([',', ';', '\x1b']).find_map(|field| field.strip_prefix("p="))
        })
        .expect("stage placement id")
        .to_owned();
    let events = match reply {
        Some(payload) => coordinator
            .receive(
                record(
                    0,
                    "0",
                    InputEvent::Reply {
                        kind: InputReplyKind::Apc,
                        command: format!("Gi={},p={placement}", probe.image_id().get()),
                        payload: payload.to_owned(),
                    },
                ),
                at_ms + 1,
            )
            .expect("dispatch reply"),
        None => coordinator.poll(at_ms + 1_501).expect("timeout"),
    };
    for event in &events {
        probe.apply_event(event);
    }
    query
}

fn static_coordinator() -> AsyncProbeCoordinator {
    AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator")
}

fn state(probe: &KittyStaticProbe, feature: KittyStaticFeature) -> CapabilityEvidence {
    probe.profile().evidence(feature).state
}

#[test]
fn static_probe_proves_every_feature_only_from_observed_replies() {
    let mut coordinator = static_coordinator();
    let generation = ProbeGeneration::default();
    let mut probe = KittyStaticProbe::new(generation.clone()).expect("static probe");
    let id = probe.image_id().get();
    let display = static_stage(&mut probe, &mut coordinator, 0, Some("OK"));
    assert!(display.starts_with("\x1b_Ga=T,q=1,f=32,t=d,s=1,v=1,i="), "{display}");
    for field in [
        format!("i={id}"),
        String::from("p=1"),
        String::from("x=0"),
        String::from("y=0"),
        String::from("w=1"),
        String::from("h=1"),
        String::from("X=1"),
        String::from("Y=1"),
        String::from("c=1"),
        String::from("r=1"),
        String::from("z=-1"),
        String::from("C=1"),
    ] {
        assert!(display.contains(&field), "{field} missing from {display}");
    }
    assert!(display.contains(";AAAAAA==\x1b\\\x1b_Ga=p,"), "{display}");
    assert!(display.contains("p=2") && display.contains("z=1"), "{display}");
    assert!(probe.profile().supports_base(&generation));
    assert!(!probe.is_complete(), "cleanup remains unproven");
    let cleanup = static_stage(&mut probe, &mut coordinator, 20, Some("ENOENT:image not found"));
    assert!(cleanup.starts_with(&format!("\x1b_Ga=d,q=2,i={id},d=I\x1b\\")), "{cleanup}");
    assert!(cleanup.contains("p=3"), "{cleanup}");
    assert!(probe.is_finished());
    assert!(probe.is_complete());
    assert_eq!(probe.cleanup_bytes(), None, "the verified delete released the image");
}

#[test]
fn static_probe_failures_stay_unknown_or_unsupported_and_keep_cleanup_owed() {
    let generation = ProbeGeneration::default();

    // A refused display is unsupported and still owes the silent delete.
    let mut coordinator = static_coordinator();
    let mut refused = KittyStaticProbe::new(generation.clone()).expect("probe");
    static_stage(&mut refused, &mut coordinator, 0, Some("EINVAL:bad placement"));
    assert!(refused.is_finished() && !refused.is_complete());
    assert_eq!(state(&refused, KittyStaticFeature::Placement), CapabilityEvidence::Unsupported);
    assert!(refused.cleanup_bytes().is_some());

    // Quiet terminal: every feature stays unknown and the image is still owed a delete.
    let mut coordinator = static_coordinator();
    let mut quiet = KittyStaticProbe::new(generation.clone()).expect("probe");
    static_stage(&mut quiet, &mut coordinator, 0, None);
    assert!(quiet.is_finished() && !quiet.is_complete());
    assert_eq!(state(&quiet, KittyStaticFeature::Placement), CapabilityEvidence::Unknown);
    assert_eq!(state(&quiet, KittyStaticFeature::Cleanup), CapabilityEvidence::Unknown);
    assert!(quiet.cleanup_bytes().is_some());

    // A placement that still succeeds after the delete proves cleanup did not work.
    let mut coordinator = static_coordinator();
    let mut sticky = KittyStaticProbe::new(generation).expect("probe");
    for (at, reply) in [(0, "OK"), (10, "OK")] {
        static_stage(&mut sticky, &mut coordinator, at, Some(reply));
    }
    assert!(sticky.is_finished() && !sticky.is_complete());
    assert_eq!(state(&sticky, KittyStaticFeature::Cleanup), CapabilityEvidence::Unsupported);
    assert!(sticky.cleanup_bytes().is_some(), "a surviving image must still be deleted");
}

#[test]
fn static_probe_ignores_foreign_and_stale_events() {
    let mut coordinator = static_coordinator();
    let generation = ProbeGeneration::default();
    let mut probe = KittyStaticProbe::new(generation.clone()).expect("probe");
    let request = probe.next_request().expect("encode").expect("due");
    let start = coordinator.start(request.spec, &request.query, 0).expect("admit");
    probe.bind(&start).expect("bind");
    assert!(probe.next_request().expect("encode").is_none(), "one stage at a time");
    probe.apply_event(&ProbeEvent::Completed {
        token: start.token,
        name: String::from("graphics.kitty"),
        generation,
        payload: String::from("OK"),
    });
    probe.apply_event(&ProbeEvent::Completed {
        token: start.token,
        name: String::from("graphics.kitty.static"),
        generation: ProbeGeneration::new(4, "route-b").expect("generation"),
        payload: String::from("OK"),
    });
    assert!(probe.is_pending());
    assert_eq!(state(&probe, KittyStaticFeature::RgbaFormat), CapabilityEvidence::Unknown);
}

/// Settle the display and cleanup stages the way a healthy local terminal does.
fn settle_static_stages(probe: &mut KittyStaticProbe, coordinator: &mut AsyncProbeCoordinator) {
    static_stage(probe, coordinator, 0, Some("OK"));
    static_stage(probe, coordinator, 20, Some("ENOENT:image not found"));
}

/// Issue the temporary-file stage and answer it; returns the query and the file path.
fn temp_file_stage(
    probe: &mut KittyStaticProbe,
    coordinator: &mut AsyncProbeCoordinator,
    reply: Option<&str>,
    terminal_consumes: bool,
) -> (String, std::path::PathBuf) {
    let request = probe.next_request().expect("encode stage").expect("temp-file stage due");
    let start = coordinator.start(request.spec, &request.query, 40).expect("admit stage");
    probe.bind(&start).expect("bind stage");
    let path = probe.temp_file_object.as_ref().expect("file created").path().to_owned();
    if terminal_consumes {
        // A real terminal reads the file and then deletes it.
        assert_eq!(std::fs::read(&path).expect("terminal reads"), [0; 4]);
        std::fs::remove_file(&path).expect("terminal delete");
    }
    let events = match reply {
        Some(payload) => coordinator
            .receive(
                record(
                    0,
                    "0",
                    InputEvent::Reply {
                        kind: InputReplyKind::Apc,
                        command: format!("Gi={},p=4", probe.image_id().get()),
                        payload: payload.to_owned(),
                    },
                ),
                41,
            )
            .expect("dispatch reply"),
        None => coordinator.poll(40 + 1_501).expect("timeout"),
    };
    for event in &events {
        probe.apply_event(event);
    }
    (String::from_utf8(request.query).expect("ascii query"), path)
}

#[test]
fn temp_file_stage_queries_t_t_and_proves_only_from_an_ok_reply() {
    let mut coordinator = static_coordinator();
    let mut probe =
        KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
    settle_static_stages(&mut probe, &mut coordinator);
    assert!(!probe.is_finished(), "the temp-file stage follows cleanup");
    assert_eq!(probe.temp_file().state, CapabilityEvidence::Unknown);

    let (query, path) = temp_file_stage(&mut probe, &mut coordinator, Some("OK"), true);
    let id = probe.image_id().get();
    assert!(query.starts_with(&format!("\x1b_Ga=q,f=32,t=t,s=1,v=1,i={id},p=4;")), "{query}");
    assert!(path.to_string_lossy().contains("tty-graphics-protocol"));
    let mut encoded = Vec::new();
    crate::kitty_framing::encode_base64(path.to_string_lossy().as_bytes(), &mut encoded);
    assert!(query.contains(&String::from_utf8(encoded).expect("base64")), "{query}");
    assert!(query.ends_with("\x1b\\\x1b[c"), "{query:?}");
    assert!(probe.is_finished());
    assert_eq!(probe.temp_file().state, CapabilityEvidence::Supported);
    assert!(probe.is_complete(), "the static proof is unaffected");
    assert!(!path.exists());
}

#[test]
fn temp_file_failures_never_enable_and_always_remove_the_file() {
    for (reply, expected) in [
        (Some("EINVAL:bad transmission"), CapabilityEvidence::Unsupported),
        (Some("EBADF:not a temporary directory"), CapabilityEvidence::Unsupported),
        (None, CapabilityEvidence::Unknown),
    ] {
        let mut coordinator = static_coordinator();
        let mut probe =
            KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
        settle_static_stages(&mut probe, &mut coordinator);
        let (_, path) = temp_file_stage(&mut probe, &mut coordinator, reply, false);
        assert!(probe.is_finished());
        assert_eq!(probe.temp_file().state, expected, "{reply:?}");
        assert!(!path.exists(), "an unread file must not outlive the probe: {reply:?}");
        assert!(probe.is_complete(), "temp files never gate the static proof");
    }
}

#[test]
fn temp_file_is_not_probed_unless_requested_and_abandon_removes_it() {
    let mut coordinator = static_coordinator();
    let mut plain = KittyStaticProbe::new(ProbeGeneration::default()).expect("probe");
    settle_static_stages(&mut plain, &mut coordinator);
    assert!(plain.is_finished() && plain.temp_file_object.is_none());
    assert_eq!(plain.temp_file().state, CapabilityEvidence::Unknown);

    let mut coordinator = static_coordinator();
    let mut probe =
        KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
    settle_static_stages(&mut probe, &mut coordinator);
    probe.next_request().expect("encode").expect("stage due");
    let path = probe.temp_file_object.as_ref().expect("file").path().to_owned();
    assert!(path.exists());
    probe.abandon();
    assert!(!path.exists());
}
