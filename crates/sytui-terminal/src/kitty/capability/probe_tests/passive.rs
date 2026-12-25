use super::*;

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
        dispatcher.reconnect(next_generation.clone(), 1, &mut sinks).expect("reconnect")
    };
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

    let mut coordinator = ProbeReplyCoordinator::default();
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
    let mut coordinator = ProbeReplyCoordinator::default();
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
    let mut coordinator = ProbeReplyCoordinator::default();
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
    let mut coordinator = ProbeReplyCoordinator::default();
    let mut probe =
        KittyGraphicsProbe::with_id_and_encoding(route(0), u32::MAX, GraphicsEncoding::RawRgb)
            .expect("max id probe");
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
    let mut coordinator = ProbeReplyCoordinator::default();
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
fn a_device_attributes_reply_with_an_omitted_parameter_is_valid() {
    let mut parser = InputParser::default();
    let result = parser.feed(b"\x1b[?62;52;c", 0);
    let [reply] = result.events.as_slice() else {
        panic!("one reply, got {:?}", result.events);
    };
    assert_eq!(parse_device_attributes(reply).map(|reply| reply.parameters), Ok(vec![62, 52, 0]));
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
