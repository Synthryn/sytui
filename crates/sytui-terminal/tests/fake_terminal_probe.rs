#![cfg(feature = "fake-io")]
use sytui_terminal::testing::{
    FakeTerminalAction, FakeTerminalError, FakeTerminalOutputEnvelope, FakeTerminalPeer,
    FakeTerminalPlatform,
};
use sytui_terminal::{
    AsyncProbeCoordinator, InputErrorCode, InputEvent, InputParser, InputParserLimits,
    InputReplyKind, ProbeLimits, ProbeMatcher, ProbeRequest, ProbeSpec, TerminalInputEvent,
    TerminalIo, TerminalIoError, TerminalSession, TerminalSize,
};

fn probe_spec(name: &str, command: &str) -> ProbeSpec {
    let Ok(matcher) = ProbeMatcher::new(InputReplyKind::Csi, command) else {
        unreachable!("test matcher is bounded")
    };
    let request =
        ProbeRequest { query_bytes: 32, deadline_ms: 30, max_retries: 0, image_query_bytes: 0 };
    match ProbeSpec::new(name, request, matcher.clone()) {
        Ok(spec) => spec,
        Err(_) => ProbeSpec { name: name.to_owned(), request, matcher },
    }
}

fn short_probe_spec(name: &str, command: &str) -> ProbeSpec {
    let Ok(matcher) = ProbeMatcher::new(InputReplyKind::Csi, command) else {
        unreachable!("test matcher is bounded")
    };
    let request =
        ProbeRequest { query_bytes: 32, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 };
    match ProbeSpec::new(name, request, matcher.clone()) {
        Ok(spec) => spec,
        Err(_) => ProbeSpec { name: name.to_owned(), request, matcher },
    }
}

#[test]
fn replies_are_delayed_reordered_and_duplicated_by_logical_time() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_after(b"first", 20),
        FakeTerminalAction::Reply {
            expected: Some(b"query-2".to_vec()),
            response: b"second".to_vec(),
            delay_ms: 5,
            duplicates: 1,
        },
    ])
    .expect("script loads");

    assert_eq!(peer.write(b"query-1"), Ok(7));
    assert_eq!(peer.write(b"query-2"), Ok(7));
    assert_eq!(peer.exchanges().len(), 2);
    assert_eq!(peer.exchanges()[0].scheduled, 1);
    assert_eq!(peer.exchanges()[1].scheduled, 2);

    peer.advance(5);
    let early = peer.poll_events();
    assert_eq!(
        early
            .iter()
            .filter_map(|record| match &record.event {
                InputEvent::Text(text) => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>(),
        vec!["second", "second"]
    );
    assert_eq!(peer.exchanges()[0].delivered, 0);
    assert_eq!(peer.exchanges()[1].delivered, 2);

    peer.advance(15);
    let late = peer.poll_events();
    assert!(
        matches!(late.as_slice(), [record] if record.event == InputEvent::Text("first".into()))
    );
    assert_eq!(peer.exchanges()[0].delivered, 1);
}

#[test]
fn timeout_and_malformed_bytes_are_parser_events_without_sleeping() {
    let parser = InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("parser limits");
    let mut peer = FakeTerminalPeer::with_parser(parser);
    peer.push_script(FakeTerminalAction::reply(b"\x1b[")).expect("script action");
    peer.write(b"probe").expect("probe write");
    assert_eq!(peer.poll_events(), [] as [sytui_terminal::TerminalInputEvent; 0]);

    peer.advance(10);
    assert!(matches!(
        peer.poll_events().as_slice(),
        [record]
            if matches!(
                record.event,
                InputEvent::Error(ref error) if error.code == InputErrorCode::SequenceTimeout
            )
    ));

    peer.schedule_bytes([0xff], 0, 0).expect("malformed input schedule");
    assert!(matches!(
        peer.poll_events().as_slice(),
        [record]
            if matches!(
                record.event,
                InputEvent::Error(ref error) if error.code == InputErrorCode::MalformedUtf8
            )
    ));
}

#[test]
fn resize_reconnect_and_close_are_ordered_peer_events() {
    let mut peer = FakeTerminalPeer::default();
    peer.push_script(FakeTerminalAction::reconnect("route-2", 0)).expect("reconnect script");
    peer.push_script(FakeTerminalAction::resize(132, 44, 0)).expect("resize script");
    peer.push_script(FakeTerminalAction::close(0)).expect("close script");

    peer.write(b"reconnect").expect("reconnect write");
    assert_eq!(peer.poll_events(), [] as [sytui_terminal::TerminalInputEvent; 0]);
    assert_eq!(peer.route_generation(), "route-2");

    peer.write(b"resize").expect("resize write");
    assert!(matches!(
        peer.poll_events().as_slice(),
        [record] if record.event == InputEvent::Resize(TerminalSize::new(132, 44))
    ));

    peer.write(b"close").expect("close write");
    assert!(matches!(peer.poll_events().as_slice(), [record] if record.event == InputEvent::Eof));
    assert!(peer.is_closed());
    assert_eq!(peer.read(&mut [0; 8]), Err(TerminalIoError::Closed));
}

#[test]
fn sink_failures_are_bounded_and_observable() {
    let mut peer = FakeTerminalPeer::default();
    peer.set_maximum_output_bytes(2).expect("output limit");
    assert_eq!(peer.write(b"too long"), Err(TerminalIoError::Failed));

    peer.set_maximum_output_bytes(32).expect("larger output limit");
    peer.fail_next_write(TerminalIoError::Failed);
    assert_eq!(peer.write(b"write failure"), Err(TerminalIoError::Failed));

    peer.push_script(FakeTerminalAction::fail_flush(TerminalIoError::Failed))
        .expect("flush script");
    assert_eq!(peer.write(b"accepted"), Ok(8));
    assert_eq!(peer.flush(), Err(TerminalIoError::Failed));
    assert_eq!(peer.exchanges().last().expect("exchange").accepted_bytes, 8);

    assert_eq!(peer.set_maximum_pending_inputs(0), Err(FakeTerminalError::InvalidLimit));
    peer.advance(u64::MAX);
    assert_eq!(peer.schedule_bytes(b"x", 1, 0), Err(FakeTerminalError::TimeOverflow));
}

#[test]
fn output_capture_keeps_cell_and_escape_envelopes_distinct() {
    let peer = FakeTerminalPeer::default();
    let mut session = TerminalSession::open_headless(peer, FakeTerminalPlatform::default())
        .expect("headless session");
    session
        .write_frame(b"cell\x1b[31m\x1b]title\x07\x1bPdata\x1b\\\x1b_apc\x1b\\")
        .expect("output write");
    assert_eq!(
        session.io().output_envelopes(),
        vec![
            FakeTerminalOutputEnvelope::Cell(b"cell".to_vec()),
            FakeTerminalOutputEnvelope::Csi(b"\x1b[31m".to_vec()),
            FakeTerminalOutputEnvelope::Osc(b"\x1b]title\x07".to_vec()),
            FakeTerminalOutputEnvelope::Dcs(b"\x1bPdata\x1b\\".to_vec()),
            FakeTerminalOutputEnvelope::Apc(b"\x1b_apc\x1b\\".to_vec()),
        ]
    );
}

#[test]
fn delayed_bytes_keep_their_pre_reconnect_route() {
    let mut peer = FakeTerminalPeer::default();
    peer.schedule_bytes(b"old", 10, 0).expect("delayed input");
    peer.push_script(FakeTerminalAction::reconnect("route-2", 0)).expect("reconnect script");
    peer.write(b"reconnect").expect("reconnect write");
    assert_eq!(peer.poll_events(), [] as [sytui_terminal::TerminalInputEvent; 0]);
    assert_eq!(peer.route_generation(), "route-2");

    peer.advance(10);
    assert!(matches!(
        peer.poll_events().as_slice(),
        [record]
            if matches!(
                record.event,
                InputEvent::Error(ref error) if error.code == InputErrorCode::RouteTailQuarantined
            )
    ));
}

#[test]
fn invalid_reconnect_does_not_change_parser_route() {
    let mut peer = FakeTerminalPeer::default();
    peer.push_script(FakeTerminalAction::reconnect("", 0)).expect("reconnect script");
    peer.write(b"reconnect").expect("reconnect write");

    let events = peer.poll_events();
    assert_eq!(peer.route_generation(), "0");
    assert!(matches!(
        events.as_slice(),
        [record]
            if matches!(
                record.event,
                InputEvent::Error(ref error) if error.code == InputErrorCode::MalformedControl
            )
    ));
}

#[test]
fn feed_budget_remainder_is_drained_across_polls() {
    let parser = InputParser::with_limits(InputParserLimits {
        max_input_bytes: 2,
        ..InputParserLimits::default()
    })
    .expect("parser limits");
    let mut peer = FakeTerminalPeer::with_parser(parser);
    peer.schedule_bytes(b"abcdef", 0, 0).expect("input schedule");

    for expected in ["ab", "cd", "ef"] {
        let events = peer.poll_events();
        assert!(events.iter().any(|record| record.event == InputEvent::Text(expected.into())));
    }
    assert_eq!(peer.pending_inputs(), 0);
}

#[test]
fn resident_memory_bounds_replenish_after_consumption_and_drain() {
    let mut peer = FakeTerminalPeer::default();
    peer.set_maximum_script_bytes(4).expect("script byte limit");
    assert_eq!(
        peer.push_script(FakeTerminalAction::reply(b"12345")),
        Err(FakeTerminalError::ScriptFull)
    );
    peer.push_script(FakeTerminalAction::reply(b"1234")).expect("bounded script");
    assert_eq!(peer.script_bytes(), 4);
    peer.write(b"request").expect("script write");
    assert_eq!(peer.script_bytes(), 0);
    peer.poll_events();

    peer.set_maximum_pending_bytes(4).expect("pending byte limit");
    peer.schedule_bytes(b"abc", 0, 0).expect("bounded input");
    assert_eq!(peer.pending_bytes(), 4);
    assert_eq!(peer.schedule_bytes(b"x", 0, 0), Err(FakeTerminalError::InputFull));
    peer.poll_events();
    assert_eq!(peer.pending_bytes(), 0);
    peer.schedule_bytes(b"abc", 0, 0).expect("replenished input");

    let mut history = FakeTerminalPeer::default();
    history.set_maximum_exchanges(1).expect("exchange count limit");
    history.push_script(FakeTerminalAction::reply(b"a")).expect("first script");
    history.push_script(FakeTerminalAction::reply(b"b")).expect("second script");
    history.write(b"one").expect("first exchange");
    assert_eq!(history.write(b"two"), Err(TerminalIoError::Failed));
    assert_eq!(history.drain_exchanges().len(), 1);
    history.write(b"two").expect("replenished exchange history");

    let mut byte_history = FakeTerminalPeer::default();
    byte_history.set_maximum_exchange_bytes(3).expect("exchange byte limit");
    byte_history.push_script(FakeTerminalAction::reply(b"a")).expect("script");
    assert_eq!(byte_history.write(b"one"), Err(TerminalIoError::Failed));
    assert_eq!(byte_history.output(), []);
    assert_eq!(byte_history.exchanges(), []);
    byte_history.set_maximum_exchange_bytes(4).expect("replenished exchange byte limit");
    byte_history.write(b"one").expect("bounded exchange");
    assert_eq!(byte_history.exchange_bytes(), 4);
    assert_eq!(byte_history.drain_exchanges().len(), 1);
    assert_eq!(byte_history.exchange_bytes(), 0);
}

#[test]
fn failed_reply_scheduling_accepts_no_output() {
    let mut pending_full = FakeTerminalPeer::default();
    pending_full.set_maximum_pending_inputs(1).expect("pending count limit");
    pending_full.schedule_bytes(b"x", 0, 0).expect("pending input");
    pending_full.push_script(FakeTerminalAction::reply(b"reply")).expect("reply script");
    assert_eq!(pending_full.write(b"request"), Err(TerminalIoError::Failed));
    assert_eq!(pending_full.output(), []);
    assert_eq!(pending_full.exchanges().last().expect("exchange").accepted_bytes, 0);

    let mut overflow = FakeTerminalPeer::default();
    overflow.advance(u64::MAX);
    overflow.push_script(FakeTerminalAction::reply_after(b"reply", 1)).expect("reply script");
    assert_eq!(overflow.write(b"request"), Err(TerminalIoError::Failed));
    assert_eq!(overflow.output(), []);
    assert_eq!(overflow.exchanges().last().expect("exchange").accepted_bytes, 0);
}

#[test]
fn direct_close_emits_one_eof_on_the_next_poll() {
    let mut peer = FakeTerminalPeer::default();
    peer.close();
    assert!(matches!(peer.poll_events().as_slice(), [record] if record.event == InputEvent::Eof));
    assert_eq!(peer.poll_events(), [] as [sytui_terminal::TerminalInputEvent; 0]);
}

#[test]
fn async_probe_replies_are_correlated_without_delaying_first_cell_frame() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::Reply {
            expected: Some(b"query-1".to_vec()),
            response: b"\x1b[1c".to_vec(),
            delay_ms: 20,
            duplicates: 1,
        },
        FakeTerminalAction::Reply {
            expected: Some(b"query-2".to_vec()),
            response: b"\x1b[2n".to_vec(),
            delay_ms: 5,
            duplicates: 0,
        },
    ])
    .expect("script loads");
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("probe limits");
    let first = coordinator.start(probe_spec("first", "c"), b"query-1", 0).expect("first");
    let second = coordinator.start(probe_spec("second", "n"), b"query-2", 0).expect("second");

    peer.write(&first.query).expect("first query");
    peer.write(&second.query).expect("second query");
    peer.advance(5);
    let second_events = peer.poll_events();
    let second_results = second_events
        .into_iter()
        .flat_map(|record| coordinator.receive(record, 5).expect("second reply"))
        .collect::<Vec<_>>();
    assert!(second_results.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Completed { token, name, .. }
            if *token == second.token && name == "second"
    )));

    peer.advance(15);
    let first_events = peer.poll_events();
    let first_results = first_events
        .into_iter()
        .flat_map(|record| coordinator.receive(record, 20).expect("first reply"))
        .collect::<Vec<_>>();
    assert!(first_results.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Completed { token, name, .. }
            if *token == first.token && name == "first"
    )));
    assert!(first_results.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Duplicate { token, .. } if *token == first.token
    )));

    let session_peer = FakeTerminalPeer::default();
    let mut session = TerminalSession::open_headless(session_peer, FakeTerminalPlatform::default())
        .expect("headless session");
    let start =
        session.start_async_probe(probe_spec("cell", "c"), b"query", 0).expect("session probe");
    session.write(&start.query).expect("probe write");
    session.write_frame(b"cell").expect("first cell frame");
    assert_eq!(session.io().output(), b"querycell");
    session
        .queue_input_event(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("c"),
                payload: String::from("1"),
            },
        })
        .expect("queue reply");
    assert!(matches!(
        session.poll_queued_async_probes(1).expect("poll queue").as_slice(),
        [sytui_terminal::ProbeEvent::Completed { name, .. }] if name == "cell"
    ));
}

#[test]
fn async_probe_timeout_cancel_close_and_reconnect_fence_late_routes() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("probe limits");
    let timed = coordinator.start(short_probe_spec("timed", "c"), b"query", 0).expect("timed");
    assert!(matches!(
        coordinator.poll(11).expect("timeout").as_slice(),
        [sytui_terminal::ProbeEvent::TimedOut { token, .. }] if *token == timed.token
    ));
    assert!(matches!(
        coordinator
            .receive(
                TerminalInputEvent {
                    session_generation: 0,
                    route_generation: String::from("0"),
                    event: InputEvent::Reply {
                        kind: InputReplyKind::Csi,
                        command: String::from("c"),
                        payload: String::from("late"),
                    },
                },
                12,
            )
            .expect("late reply")
            .as_slice(),
        [sytui_terminal::ProbeEvent::Late { token, .. }] if *token == timed.token
    ));

    let cancelled =
        coordinator.start(probe_spec("cancelled", "n"), b"query", 12).expect("cancelled");
    assert!(matches!(
        coordinator.cancel(cancelled.token).expect("cancel"),
        sytui_terminal::ProbeEvent::Cancelled { token, .. } if token == cancelled.token
    ));

    let old = coordinator.start(probe_spec("old", "R"), b"query", 13).expect("old");
    let reconnect = coordinator
        .reconnect(sytui_terminal::ProbeGeneration::new(1, "route-2").expect("generation"), 14)
        .expect("reconnect");
    assert!(matches!(
        reconnect.as_slice(),
        [sytui_terminal::ProbeEvent::Cancelled { token, .. }] if *token == old.token
    ));
    assert_eq!(coordinator.close_with_events(), [] as [sytui_terminal::ProbeEvent; 0]);
}

#[test]
fn fake_close_delivers_replies_before_eof_at_the_same_tick() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply(b"\x1b[1c"),
        FakeTerminalAction::close(0),
    ])
    .expect("script loads");
    peer.write(b"reply").expect("reply write");
    peer.write(b"close").expect("close write");
    let events = peer.poll_events();
    assert!(matches!(events.first().map(|record| &record.event), Some(InputEvent::Reply { .. })));
    assert!(matches!(events.last().map(|record| &record.event), Some(InputEvent::Eof)));
}

#[test]
fn session_probe_queue_is_bounded_and_cleared_on_restore() {
    let mut session = TerminalSession::open_headless_with_probe_limits(
        FakeTerminalPeer::default(),
        FakeTerminalPlatform::default(),
        ProbeLimits::DEFAULT,
    )
    .expect("headless session");
    let oversized = TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("c"),
            payload: "x".repeat(16_384),
        },
    };
    assert!(matches!(
        session.queue_input_event(oversized),
        Err(sytui_terminal::SessionError::InputRecordTooLarge { .. })
    ));
    session
        .queue_input_event(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Text(String::from("queued")),
        })
        .expect("queue bounded record");
    session.restore().expect("restore session");
    assert_eq!(
        session.drain_input_events(usize::MAX),
        [] as [sytui_terminal::TerminalInputEvent; 0]
    );

    let mut bounded = TerminalSession::open_headless_with_probe_limits(
        FakeTerminalPeer::default(),
        FakeTerminalPlatform::default(),
        ProbeLimits::DEFAULT,
    )
    .expect("second headless session");
    let record = || TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Text("x".repeat(16_000)),
    };
    let mut total_error = None;
    for _ in 0..128 {
        match bounded.queue_input_event(record()) {
            Ok(()) => {}
            Err(error) => {
                total_error = Some(error);
                break;
            }
        }
    }
    assert!(matches!(total_error, Some(sytui_terminal::SessionError::InputQueueBytesFull { .. })));
}

#[test]
fn session_correlated_probes_share_legacy_ledger_and_reconnect_generation() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut session = TerminalSession::open_headless_with_probe_limits(
        FakeTerminalPeer::default(),
        FakeTerminalPlatform::default(),
        limits,
    )
    .expect("headless session");
    let legacy = session
        .start_probe(
            ProbeRequest { query_bytes: 8, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 },
            0,
        )
        .expect("legacy probe");
    let first = session.start_async_probe(probe_spec("first", "c"), b"one", 0).expect("first");
    assert_eq!(session.outstanding_probes(), 2);
    session.complete_probe(legacy).expect("legacy completion");
    assert_eq!(session.outstanding_probes(), 1);
    session
        .queue_input_event(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("c"),
                payload: String::from("one"),
            },
        })
        .expect("queue first reply");
    assert!(matches!(
        session.poll_queued_async_probes(1).expect("poll first").as_slice(),
        [sytui_terminal::ProbeEvent::Completed { token, .. }] if *token == first.token
    ));

    let old = session.start_async_probe(probe_spec("old", "R"), b"old", 1).expect("old");
    let cancelled = session
        .reconnect_probes(
            sytui_terminal::ProbeGeneration::new(1, "route-2").expect("generation"),
            2,
        )
        .expect("reconnect");
    assert!(matches!(
        cancelled.as_slice(),
        [sytui_terminal::ProbeEvent::Cancelled { token, .. }] if *token == old.token
    ));
    let current =
        session.start_async_probe(probe_spec("current", "R"), b"new", 2).expect("current");
    session
        .queue_input_event(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("R"),
                payload: String::from("old"),
            },
        })
        .expect("queue late reply");
    session
        .queue_input_event(TerminalInputEvent {
            session_generation: 1,
            route_generation: String::from("route-2"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("R"),
                payload: String::from("new"),
            },
        })
        .expect("queue current reply");
    let results = session.poll_queued_async_probes(3).expect("poll reconnect");
    assert!(results.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Late { token, generation, .. }
            if *token == old.token && generation.session() == 0 && generation.route() == "0"
    )));
    assert!(results.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Completed { token, .. } if *token == current.token
    )));
}
