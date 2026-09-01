#![cfg(feature = "fake-io")]

use sytui_terminal::testing::{FakeTerminalAction, FakeTerminalPeer};
use sytui_terminal::{
    GeometryProbe, GeometryProbeEvent, InputEvent, InputReplyKind, ProbeDispatcher, ProbeEventSink,
    ProbeGeneration, ProbeLimits, ProbeMatcher, ProbeRequest, ProbeSpec, ProbeStart,
    TerminalInputEvent, TerminalIo, TerminalSession, TerminalSize,
};

fn limits() -> ProbeLimits {
    ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT }
}

fn reply(session_generation: u64, route_generation: &str, payload: &str) -> TerminalInputEvent {
    TerminalInputEvent {
        session_generation,
        route_generation: route_generation.to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("t"),
            payload: payload.to_owned(),
        },
    }
}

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

fn start(
    probe: &mut GeometryProbe,
    dispatcher: &mut ProbeDispatcher,
    at_ms: u64,
) -> Vec<ProbeStart> {
    let submissions = probe.submissions().unwrap_or_else(|_| unreachable!("fixed geometry specs"));
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [probe];
    dispatcher
        .start_available(submissions, at_ms, &mut sinks)
        .unwrap_or_else(|_| unreachable!("fixed geometry starts"))
}

fn poll(
    probe: &mut GeometryProbe,
    dispatcher: &mut ProbeDispatcher,
    records: impl IntoIterator<Item = TerminalInputEvent>,
    at_ms: u64,
) -> Vec<GeometryProbeEvent> {
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [probe];
    dispatcher.poll(records, at_ms, &mut sinks).unwrap_or_else(|_| unreachable!("fixed poll"));
    probe.drain_events()
}

#[test]
fn resize_and_route_changes_fence_old_geometry_before_fresh_out_of_order_replies() {
    let limits = limits();
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits).expect("probe");
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;800t", 20, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 5, 0),
        FakeTerminalAction::resize(80, 24, 0),
        FakeTerminalAction::reconnect("route-2", 0),
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;640t", 20, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;20;8t", 5, 0),
    ])
    .expect("script");

    let starts = start(&mut probe, &mut dispatcher, 0);
    assert_eq!(starts.len(), 2);
    for start in &starts {
        peer.write(&start.query).expect("query");
    }
    peer.advance(5);
    let early = peer.poll_events();
    let events = poll(&mut probe, &mut dispatcher, early, 5);
    assert!(!probe.supports_compositing());
    assert!(events.iter().any(|event| matches!(
        event,
        GeometryProbeEvent::Snapshot(snapshot)
            if snapshot.generation.session() == 0
                && snapshot.size == TerminalSize::new(100, 30)
    )));

    peer.write(b"resize").expect("resize");
    let resize_records = peer.poll_events();
    assert!(matches!(
        resize_records.as_slice(),
        [record]
            if record.session_generation == 0
                && record.route_generation == "0"
                && record.event == InputEvent::Resize(TerminalSize::new(80, 24))
    ));
    let mut resize_sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    let resize_events = dispatcher.poll(resize_records, 6, &mut resize_sinks).expect("resize");
    assert!(
        resize_events
            .iter()
            .all(|event| matches!(event, sytui_terminal::ProbeEvent::Cancelled { .. }))
    );
    assert_eq!(probe.generation().session(), 1);
    assert_eq!(probe.size(), TerminalSize::new(80, 24));
    assert!(!probe.supports_compositing());
    assert_eq!(dispatcher.mode(), sytui_terminal::ProbeMode::Cell);

    peer.write(b"route-change").expect("route change");
    let generation = ProbeGeneration::new(2, "route-2").expect("generation");
    let events = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.reconnect(generation.clone(), 6, &mut sinks).expect("reconnect")
    };
    assert!(
        events.iter().all(|event| matches!(event, sytui_terminal::ProbeEvent::Cancelled { .. }))
    );
    assert_eq!(probe.generation(), &generation);
    assert_eq!(probe.size(), TerminalSize::new(80, 24));
    assert!(!probe.supports_compositing());
    assert!(probe.has_pending_queries());

    peer.advance(15);
    let stale = peer.poll_events();
    assert!(stale.iter().all(|record| {
        matches!(
            record.event,
            InputEvent::Error(ref error)
                if error.code == sytui_terminal::InputErrorCode::RouteTailQuarantined
        )
    }));
    let _ = poll(&mut probe, &mut dispatcher, stale, 20);
    assert!(!probe.supports_compositing());

    let starts = start(&mut probe, &mut dispatcher, 21);
    assert_eq!(starts.len(), 2);
    for start in &starts {
        peer.write(&start.query).expect("fresh query");
    }
    peer.advance(5);
    let _ = poll(&mut probe, &mut dispatcher, peer.poll_events(), 26);
    assert!(!probe.supports_compositing());
    peer.advance(15);
    let _ = poll(&mut probe, &mut dispatcher, peer.poll_events(), 41);
    assert!(probe.supports_compositing());
    assert_eq!(probe.cell_dimensions(), Some(sytui_terminal::CellDimensions::new(8, 20)));
    assert_eq!(probe.window_pixels(), Some(sytui_terminal::WindowPixels::new(640, 480)));
}

#[test]
fn stale_completion_cannot_replace_an_active_generation() {
    let limits = limits();
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = GeometryProbe::new(TerminalSize::new(80, 24), limits).expect("probe");
    let starts = start(&mut probe, &mut dispatcher, 0);
    let active =
        starts.iter().find(|start| start.name == "geometry.window-pixels").expect("window query");

    let events = poll(&mut probe, &mut dispatcher, [reply(1, "route-2", "4;384;640")], 1);
    assert!(events.iter().any(|event| matches!(
        event,
        GeometryProbeEvent::Probe(sytui_terminal::ProbeEvent::StaleGeneration { token, .. })
            if *token == active.token
    )));
    assert!(!probe.supports_compositing());
    assert!(probe.is_active(sytui_terminal::GeometryProbeKind::WindowPixels));
}

#[test]
fn first_start_uses_the_dispatcher_generation_without_waiting_for_a_reply() {
    let limits = limits();
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let generation = ProbeGeneration::new(1, "route-2").expect("generation");
    dispatcher.reconnect(generation.clone(), 1, &mut []).expect("reconnect");
    let mut probe = GeometryProbe::with_generation(TerminalSize::new(80, 24), generation.clone())
        .expect("probe");

    let starts = start(&mut probe, &mut dispatcher, 2);
    assert_eq!(starts.len(), 2);
    assert_eq!(probe.generation(), &generation);
    assert!(starts.iter().all(|start| start.generation == generation));
}

#[test]
fn session_resize_records_rotate_probe_generation_without_blocking_cell_output() {
    let mut session = TerminalSession::open_headless_with_probe_limits(
        sytui_terminal::testing::FakeTerminalPeer::default(),
        sytui_terminal::testing::FakeTerminalPlatform::default(),
        ProbeLimits::DEFAULT,
    )
    .expect("session");
    let old =
        session.start_async_probe(probe_spec("geometry", "t"), b"geometry", 0).expect("probe");
    session.mark_probe_enhanced();
    session.write_frame(b"cell-before-reply").expect("cell output");
    assert_eq!(session.io().output(), b"cell-before-reply");

    let resize = TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Resize(TerminalSize::new(80, 24)),
    };
    let events = session.poll_async_probes([resize], 1).expect("resize should fence the old probe");
    assert!(events.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Cancelled { token, .. } if *token == old.token
    )));
    assert_eq!(session.probe_generation().session(), 1);
    assert_eq!(session.size(), TerminalSize::new(80, 24));
    assert_eq!(session.probe_mode(), sytui_terminal::ProbeMode::Cell);

    let current = session
        .start_async_probe(probe_spec("geometry", "t"), b"geometry-current", 1)
        .expect("fresh probe");
    session.queue_input_event(reply(1, "0", "fresh")).expect("fresh reply");
    let events = session.poll_queued_async_probes(2).expect("fresh reply poll");
    assert!(events.iter().any(|event| matches!(
        event,
        sytui_terminal::ProbeEvent::Completed { token, .. } if *token == current.token
    )));
}

#[test]
fn stale_resize_record_cannot_move_dispatcher_back_to_an_old_route() {
    let limits = limits();
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let current = ProbeGeneration::new(2, "route-2").expect("generation");
    dispatcher.mark_enhanced();
    assert_eq!(dispatcher.mode(), sytui_terminal::ProbeMode::Enhanced);
    dispatcher.reconnect(current.clone(), 1, &mut []).expect("reconnect");
    let resize = TerminalInputEvent {
        session_generation: 1,
        route_generation: String::from("route-1"),
        event: InputEvent::Resize(TerminalSize::new(40, 10)),
    };
    assert_eq!(
        dispatcher.poll([resize], 2, &mut []),
        Err(sytui_terminal::ProbeCoordinationError::InvalidGeneration)
    );
    assert_eq!(dispatcher.generation(), &current);
    assert_eq!(dispatcher.mode(), sytui_terminal::ProbeMode::Cell);
    let old = ProbeGeneration::new(1, "route-1").expect("old generation");
    assert_eq!(
        dispatcher.reconnect(old, 3, &mut []),
        Err(sytui_terminal::ProbeCoordinationError::InvalidGeneration)
    );
    assert_eq!(dispatcher.generation(), &current);
}

#[test]
fn direct_resize_uses_the_same_generation_fence_without_outstanding_probes() {
    let mut session = TerminalSession::open_headless_with_probe_limits(
        sytui_terminal::testing::FakeTerminalPeer::default(),
        sytui_terminal::testing::FakeTerminalPlatform::default(),
        ProbeLimits::DEFAULT,
    )
    .expect("session");
    session.mark_probe_enhanced();
    assert_eq!(session.probe_mode(), sytui_terminal::ProbeMode::Enhanced);

    assert_eq!(session.resize(), Ok(TerminalSize::new(80, 24)));
    assert_eq!(session.probe_generation().session(), 1);
    assert_eq!(session.size(), TerminalSize::new(80, 24));
    assert_eq!(session.probe_mode(), sytui_terminal::ProbeMode::Cell);
}

#[test]
fn resize_generation_overflow_is_rejected_without_wrapping() {
    let generation = ProbeGeneration::new(u64::MAX, "0").expect("generation");
    assert_eq!(
        generation.next_resize(),
        Err(sytui_terminal::ProbeCoordinationError::InvalidGeneration)
    );
    assert_eq!(
        generation.next_after_resize(u64::MAX, "0"),
        Err(sytui_terminal::ProbeCoordinationError::InvalidGeneration)
    );
}

#[test]
fn invalid_queued_resize_keeps_generation_and_size_unchanged() {
    let mut queued = TerminalSession::open_headless_with_probe_limits(
        sytui_terminal::testing::FakeTerminalPeer::default(),
        sytui_terminal::testing::FakeTerminalPlatform::default(),
        ProbeLimits::DEFAULT,
    )
    .expect("session");
    queued
        .queue_input_event(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Resize(TerminalSize::new(0, 24)),
        })
        .expect("queue invalid resize");
    assert_eq!(
        queued.poll_queued_async_probes(1),
        Err(sytui_terminal::SessionError::InvalidSize(TerminalSize::new(0, 24)))
    );
    assert_eq!(queued.probe_generation().session(), 0);
    assert_eq!(queued.size(), TerminalSize::new(80, 24));

    let mut stale_route = TerminalSession::open_headless_with_probe_limits(
        sytui_terminal::testing::FakeTerminalPeer::default(),
        sytui_terminal::testing::FakeTerminalPlatform::default(),
        ProbeLimits::DEFAULT,
    )
    .expect("session");
    stale_route.mark_probe_enhanced();
    stale_route
        .queue_input_event(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("old-route"),
            event: InputEvent::Resize(TerminalSize::new(40, 10)),
        })
        .expect("queue stale resize");
    assert_eq!(
        stale_route.poll_queued_async_probes(1),
        Err(sytui_terminal::SessionError::ProbeCoordination(
            sytui_terminal::ProbeCoordinationError::InvalidGeneration,
        ))
    );
    assert_eq!(stale_route.probe_generation().session(), 0);
    assert_eq!(stale_route.size(), TerminalSize::new(80, 24));
    assert_eq!(stale_route.probe_mode(), sytui_terminal::ProbeMode::Enhanced);
}
