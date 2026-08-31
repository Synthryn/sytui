#![cfg(feature = "fake-io")]
use sytui_terminal::testing::{
    FakeTerminalAction, FakeTerminalError, FakeTerminalOutputEnvelope, FakeTerminalPeer,
    FakeTerminalPlatform,
};
use sytui_terminal::{
    InputErrorCode, InputEvent, InputParser, InputParserLimits, TerminalIo, TerminalIoError,
    TerminalSession, TerminalSize,
};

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
        ..InputParserLimits::default()
    })
    .expect("parser limits");
    let mut peer = FakeTerminalPeer::with_parser(parser);
    peer.push_script(FakeTerminalAction::reply(b"\x1b[")).expect("script action");
    peer.write(b"probe").expect("probe write");
    assert!(peer.poll_events().is_empty());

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
    assert!(peer.poll_events().is_empty());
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
    assert!(peer.poll_events().is_empty());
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
    assert!(byte_history.output().is_empty());
    assert!(byte_history.exchanges().is_empty());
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
    assert!(pending_full.output().is_empty());
    assert_eq!(pending_full.exchanges().last().expect("exchange").accepted_bytes, 0);

    let mut overflow = FakeTerminalPeer::default();
    overflow.advance(u64::MAX);
    overflow.push_script(FakeTerminalAction::reply_after(b"reply", 1)).expect("reply script");
    assert_eq!(overflow.write(b"request"), Err(TerminalIoError::Failed));
    assert!(overflow.output().is_empty());
    assert_eq!(overflow.exchanges().last().expect("exchange").accepted_bytes, 0);
}

#[test]
fn direct_close_emits_one_eof_on_the_next_poll() {
    let mut peer = FakeTerminalPeer::default();
    peer.close();
    assert!(matches!(peer.poll_events().as_slice(), [record] if record.event == InputEvent::Eof));
    assert!(peer.poll_events().is_empty());
}
