use super::*;
use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
use crate::{InputParser, ProbeDispatcher, ProbeLimits, TerminalIo};

#[test]
fn query_reply_is_bounded_and_negotiation_masks_unknown_flags() {
    let reply = parse_keyboard_probe_payload("31").expect("flags");
    assert_eq!(reply.protocol, KeyboardProtocol::Kitty);
    assert_eq!(reply.version, KeyboardProtocolVersion::KITTY);
    assert_eq!(reply.flags.bits(), KeyboardFlags::SUPPORTED);
    assert_eq!(encode_keyboard_flags(reply.flags), b"\x1b[>31u");
    assert!(matches!(parse_keyboard_probe_payload("?31"), Err(KeyboardProbeError::MalformedReply)));
}

#[test]
fn keyboard_mode_controls_keep_exact_enable_disable_and_reset_bytes() {
    assert_eq!(kitty_keyboard_enable(), b"\x1b[>31u");
    assert_eq!(kitty_keyboard_disable(), b"\x1b[>0u");
    assert_eq!(kitty_keyboard_reset(), b"\x1b[<u");
    assert_eq!(KITTY_KEYBOARD_CANCEL, b"\x18");
    assert_eq!(encode_keyboard_flags(KeyboardFlags::new(KeyboardFlags::SUPPORTED)), b"\x1b[>31u");
    assert_eq!(encode_keyboard_flags(KeyboardFlags::empty()), b"\x1b[>0u");
}

#[test]
fn dispatcher_collects_independent_key_evidence_without_text_duplication() {
    let limits = ProbeLimits { max_outstanding_probes: 1, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = EnhancedKeyboardProbe::new();
    let request = probe.start(dispatcher.generation().clone()).expect("request");
    let start = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("start")
    };
    let mut peer = FakeTerminalPeer::with_script([FakeTerminalAction::reply_for(
        KITTY_KEYBOARD_QUERY,
        b"\x1b[?0u",
        0,
        0,
    )])
    .expect("peer");
    peer.write(&start.query).expect("query");
    let records = peer.poll_events();
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher.poll(records, 1, &mut sinks).expect("reply");
    assert!(probe.status().is_supported());
    assert_eq!(probe.capabilities().current_flags.bits(), 0);
    assert!(probe.capabilities().supports_protocol(KeyboardProtocol::Kitty));
    let confirmation_query = probe.negotiate_accepted().expect("negotiate");
    assert_eq!(confirmation_query, b"\x1b[>31u\x1b[?u");
    peer.push_script(FakeTerminalAction::reply_for(&confirmation_query, b"\x1b[?31u", 0, 0))
        .expect("confirmation script");
    let starts = probe.start_pending(&mut dispatcher, 2).expect("confirmation start");
    assert_eq!(starts.len(), 1);
    peer.write(&starts[0].query).expect("confirmation query");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .acknowledge_write(starts[0].token, starts[0].query.len(), &mut sinks)
            .expect("confirmation write acknowledgement")
    };
    let records = peer.poll_events();
    probe.poll(&mut dispatcher, records, 3).expect("confirmation reply");
    assert_eq!(probe.capabilities().flags.bits(), KeyboardFlags::SUPPORTED);
    assert_eq!(probe.take_restore(), Some(KITTY_KEYBOARD_POP.to_vec()));
    assert!(probe.has_pending_cleanup());
    assert!(!probe.acknowledge_restoration(KITTY_KEYBOARD_POP, false));
    assert_eq!(probe.take_restore(), Some(KITTY_KEYBOARD_POP.to_vec()));
    assert!(probe.acknowledge_restoration(KITTY_KEYBOARD_POP, true));
    assert!(!probe.has_pending_cleanup());

    let mut parser = InputParser::default();
    let legacy = parser.feed(b"\x1b[1;5A", 4).events.into_iter().next().expect("legacy key");
    assert!(matches!(
        legacy.event,
        InputEvent::Key(KeyEvent { protocol: KeyboardProtocol::Classic, .. })
    ));
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher.poll([legacy], 4, &mut sinks).expect("legacy key");
    assert!(!probe.capabilities().supports_modifiers());
    let result = parser.feed(b"\x1b[97;6:2;233u", 5);
    assert_eq!(result.events.len(), 1);
    let record = result.events.into_iter().next().expect("key");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher.poll([record], 5, &mut sinks).expect("key observation");
    assert!(probe.capabilities().supports_repeat());
    assert!(probe.capabilities().supports_modifiers());
    assert!(probe.capabilities().supports_associated_text());
    assert_eq!(probe.capabilities().associated_text.state, CapabilityEvidence::Supported);
}

#[test]
fn timeout_malformed_duplicate_and_generation_cleanup_are_fail_closed() {
    let mut probe = EnhancedKeyboardProbe::new();
    let mut dispatcher = ProbeDispatcher::new(ProbeLimits::DEFAULT).expect("dispatcher");
    let request = probe.start(dispatcher.generation().clone()).expect("request");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("start")
    };
    let timed_out = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.poll([], DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 1, &mut sinks).expect("timeout")
    };
    assert!(matches!(timed_out.as_slice(), [ProbeEvent::TimedOut { .. }]));
    assert!(probe.status().is_quiet());

    let generation = ProbeGeneration::new(1, "route-2").expect("generation");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .reconnect(generation.clone(), DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 2, &mut sinks)
            .expect("reconnect")
    };
    let request = probe.start(generation).expect("request after timeout");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(
                ProbeSubmission::new(request.spec, request.query),
                DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 2,
                &mut sinks,
            )
            .expect("start after timeout")
    };
    let malformed = dispatcher
        .poll(
            [TerminalInputEvent {
                session_generation: 1,
                route_generation: String::from("route-2"),
                event: InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: String::from("u"),
                    payload: String::from("not-flags"),
                },
            }],
            DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 3,
            &mut [&mut probe],
        )
        .expect("malformed completion");
    assert!(matches!(malformed.as_slice(), [ProbeEvent::Completed { .. }]));
    assert!(probe.status().is_malformed());
    assert!(!probe.capabilities().supports_protocol(KeyboardProtocol::Kitty));

    assert_eq!(probe.shutdown(), None);
    assert!(!probe.is_active());
}

#[test]
fn generation_change_keeps_pop_until_ack_and_blocks_new_negotiation() {
    let limits = ProbeLimits::DEFAULT;
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = EnhancedKeyboardProbe::new();
    let request = probe.start(dispatcher.generation().clone()).expect("query");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("query start")
    };
    let reply = TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("u"),
            payload: String::from("0"),
        },
    };
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher.poll([reply], 1, &mut sinks).expect("query reply");
    let request =
        probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).expect("push");
    let query_len = request.query.len();
    {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 2, &mut sinks)
            .expect("push start")
    };
    let token = probe.token().expect("push token");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher.acknowledge_write(token, query_len, &mut sinks).expect("push write acknowledgement");

    let next = ProbeGeneration::new(1, "route-2").expect("generation");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher.reconnect(next.clone(), 3, &mut sinks).expect("reconnect");
    let restorations = probe.restorations();
    assert_eq!(restorations.len(), 1);
    assert_eq!(restorations[0].generation.session(), 0);
    assert!(!probe.acknowledge_restoration_for(&next, KITTY_KEYBOARD_POP, true));
    assert!(probe.has_pending_cleanup());

    let _ = probe.start_with_dispatcher(&mut dispatcher, 4).expect("new generation query");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    dispatcher
        .poll(
            [TerminalInputEvent {
                session_generation: 1,
                route_generation: String::from("route-2"),
                event: InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: String::from("u"),
                    payload: String::from("0"),
                },
            }],
            5,
            &mut sinks,
        )
        .expect("new generation reply");
    assert_eq!(
        probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)),
        Err(KeyboardProbeError::CleanupPending)
    );
    assert!(probe.acknowledge_restoration(KITTY_KEYBOARD_POP, true));
    assert!(!probe.has_pending_cleanup());
    probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).unwrap();
}

#[test]
fn failed_keyboard_push_does_not_queue_pop() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = EnhancedKeyboardProbe::new();
    let capabilities = KeyboardProbeCapabilities::protocol_observed(
        ProbeGeneration::default(),
        KeyboardFlags::empty(),
    );
    probe.capabilities = capabilities.clone();
    probe.status = KeyboardProbeStatus::Supported(capabilities);
    let request =
        probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).expect("push");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    let start = dispatcher
        .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
        .expect("push start");

    let events = dispatcher
        .acknowledge_write(start.token, 0, &mut sinks)
        .expect("failed push acknowledgement");
    assert!(events.iter().any(|event| matches!(event, ProbeEvent::Cancelled { .. })));
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(!probe.has_pending_cleanup());
    assert!(probe.restorations().is_empty(), "a failed push owes no restoration");
}

#[test]
fn incomplete_keyboard_push_cancels_without_popping_prior_owner() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = EnhancedKeyboardProbe::new();
    let prior_flags = KeyboardFlags::new(KeyboardFlags::REPORT_EVENT_TYPES);
    let capabilities =
        KeyboardProbeCapabilities::protocol_observed(ProbeGeneration::default(), prior_flags);
    probe.capabilities = capabilities.clone();
    probe.status = KeyboardProbeStatus::Supported(capabilities);
    probe.current_flags = prior_flags;
    let request =
        probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).expect("push");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    let start = dispatcher
        .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
        .expect("push start");

    let events = dispatcher
        .acknowledge_write(start.token, 1, &mut sinks)
        .expect("partial push acknowledgement");
    assert!(events.iter().any(|event| matches!(event, ProbeEvent::Cancelled { .. })));
    assert_eq!(dispatcher.outstanding(), 0);
    assert_eq!(probe.current_flags(), prior_flags);
    assert_eq!(probe.restoration_queries(), vec![KITTY_KEYBOARD_CANCEL.to_vec()]);
    assert!(!probe.restoration_queries().contains(&KITTY_KEYBOARD_POP.to_vec()));
    assert_eq!(probe.restorations()[0].flags, prior_flags);
    assert!(probe.has_pending_cleanup());
    assert!(probe.acknowledge_restoration(KITTY_KEYBOARD_CANCEL, true));
    assert!(!probe.has_pending_cleanup());
}

#[test]
fn legacy_text_and_stale_key_records_do_not_upgrade_protocol_or_text() {
    let mut probe = EnhancedKeyboardProbe::new();
    let mut parser = InputParser::default();
    let text = parser.feed(b"a", 1).events.into_iter().next().expect("text");
    assert!(!probe.observe_record(&text));
    assert!(!probe.capabilities().supports_protocol(KeyboardProtocol::Kitty));
    assert!(!probe.capabilities().supports_associated_text());

    let stale = TerminalInputEvent {
        session_generation: 1,
        route_generation: String::from("other"),
        event: InputEvent::Key(KeyEvent::plain(crate::Key::Character('a'))),
    };
    assert!(!probe.observe_record(&stale));
    assert!(!probe.capabilities().supports_associated_text());
}
