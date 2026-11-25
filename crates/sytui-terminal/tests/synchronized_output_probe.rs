#![cfg(feature = "fake-io")]

use sytui_terminal::testing::{FakeTerminalAction, FakeTerminalPeer};
use sytui_terminal::{
    AsyncProbeCoordinator, CapabilityEvidence, InputEvent, InputReplyKind, ProbeEvent,
    ProbeGeneration, ProbeLimits, SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS, SYNCHRONIZED_OUTPUT_QUERY,
    SynchronizedOutputProbe, TerminalInputEvent, TerminalIo, TerminalRouteCapabilities,
};

fn reply(session_generation: u64, route_generation: &str, payload: &str) -> TerminalInputEvent {
    TerminalInputEvent {
        session_generation,
        route_generation: route_generation.to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("y"),
            payload: payload.to_owned(),
        },
    }
}

#[test]
fn query_is_non_invasive_and_does_not_delay_the_first_cell() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(SYNCHRONIZED_OUTPUT_QUERY, b"\x1b[?2026;2$y", 0, 0),
        FakeTerminalAction::reply_for(b"cell", b"", 0, 0),
    ])
    .expect("fake peer script");
    let mut probe = SynchronizedOutputProbe::new();
    let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let start = coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(probe.track_start(&start));
    assert!(!start.query.contains(&b'h'));
    assert!(!start.query.contains(&b'l'));

    peer.write(&start.query).expect("query write");
    peer.write(b"cell").expect("cell write");
    assert_eq!(peer.output(), b"\x1b[?2026$pcell".as_slice());
    let events = peer.poll_events();
    let completed = events
        .into_iter()
        .find(|event| matches!(event.event, InputEvent::Reply { .. }))
        .expect("mode reply");
    for event in coordinator.receive(completed, 1).expect("reply dispatch") {
        probe.apply_event(event);
    }

    assert_eq!(probe.text_capabilities().synchronized_output(), Some(true));
    let route = TerminalRouteCapabilities::supported_for(0);
    assert!(probe.supports(&route));
    assert!(peer.output().starts_with(SYNCHRONIZED_OUTPUT_QUERY));
}

type Armed = (SynchronizedOutputProbe, AsyncProbeCoordinator);

fn started() -> Result<Armed, Box<dyn std::error::Error>> {
    let mut probe = SynchronizedOutputProbe::default();
    let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT)?;
    let start = coordinator.start(
        SynchronizedOutputProbe::specification()?,
        SynchronizedOutputProbe::query(),
        0,
    )?;
    assert!(probe.track_start(&start));
    Ok((probe, coordinator))
}

fn expire(
    probe: &mut SynchronizedOutputProbe,
    coordinator: &mut AsyncProbeCoordinator,
) -> Result<(), Box<dyn std::error::Error>> {
    let events = coordinator.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS + 1)?;
    assert!(matches!(events.as_slice(), [ProbeEvent::TimedOut { .. }]));
    for event in events {
        probe.apply_event(event);
    }
    Ok(())
}

#[test]
fn the_chain_proceeds_after_the_short_deadline_without_a_reply()
-> Result<(), Box<dyn std::error::Error>> {
    let (mut probe, mut coordinator) = started()?;
    assert_eq!(coordinator.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS - 1)?, []);
    assert!(probe.is_active());
    expire(&mut probe, &mut coordinator)?;
    assert!(!probe.is_active());
    assert_eq!(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS, 250);
    Ok(())
}

#[test]
fn a_reply_after_the_deadline_still_turns_support_on() -> Result<(), Box<dyn std::error::Error>> {
    let (mut probe, mut coordinator) = started()?;
    expire(&mut probe, &mut coordinator)?;
    assert!(probe.awaits_late_reply());
    for event in coordinator.receive(reply(0, "0", "2026;2"), 1_000)? {
        probe.apply_event(event);
    }
    assert_eq!(probe.text_capabilities().synchronized_output(), Some(true));
    assert!(probe.supports(&TerminalRouteCapabilities::supported_for(0)));
    Ok(())
}

#[test]
fn a_late_negative_reply_keeps_support_off() -> Result<(), Box<dyn std::error::Error>> {
    let (mut probe, mut coordinator) = started()?;
    expire(&mut probe, &mut coordinator)?;
    for event in coordinator.receive(reply(0, "0", "2026;0"), 1_000)? {
        probe.apply_event(event);
    }
    assert!(!probe.supports(&TerminalRouteCapabilities::supported_for(0)));
    Ok(())
}

#[test]
fn a_late_reply_for_an_old_route_generation_is_ignored() -> Result<(), Box<dyn std::error::Error>> {
    let (mut probe, mut coordinator) = started()?;
    expire(&mut probe, &mut coordinator)?;
    probe.set_generation(&ProbeGeneration::new(0, "route-2")?);
    for event in coordinator.receive(reply(0, "0", "2026;2"), 1_000)? {
        assert!(!probe.apply_event(event));
    }
    assert!(!probe.supports(&TerminalRouteCapabilities::supported_for(0)));
    Ok(())
}

#[test]
fn missing_timeout_and_malformed_replies_remain_conservative() {
    let mut probe = SynchronizedOutputProbe::default();
    let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let start = coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(probe.track_start(&start));
    assert!(matches!(
        coordinator.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS + 1).expect("timeout").as_slice(),
        [ProbeEvent::TimedOut { .. }]
    ));
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);

    let mut malformed = SynchronizedOutputProbe::default();
    let mut malformed_coordinator =
        AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let malformed_start = malformed_coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(malformed.track_start(&malformed_start));
    let dispatched = malformed_coordinator
        .receive(reply(0, "0", "2026;not-a-status"), 1)
        .expect("malformed reply is consumed");
    assert!(matches!(dispatched.as_slice(), [ProbeEvent::Completed { .. }]));
    for event in dispatched {
        malformed.apply_event(event);
    }
    assert!(malformed.text_capabilities().synchronized_output().is_none());
    assert_eq!(malformed.evidence().state, CapabilityEvidence::Unknown);
}

#[test]
fn unsupported_and_contradictory_reports_fail_closed() {
    let mut unsupported = SynchronizedOutputProbe::default();
    let mut unsupported_coordinator =
        AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let unsupported_start = unsupported_coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(unsupported.track_start(&unsupported_start));
    for event in unsupported_coordinator.receive(reply(0, "0", "2026;0"), 1).expect("reply") {
        unsupported.apply_event(event);
    }
    assert_eq!(unsupported.evidence().state, CapabilityEvidence::Unsupported);
    assert!(!unsupported.supports(&TerminalRouteCapabilities::supported_for(0)));

    let mut contradictory = SynchronizedOutputProbe::default();
    let mut contradictory_coordinator =
        AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let contradictory_start = contradictory_coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(contradictory.track_start(&contradictory_start));
    for event in contradictory_coordinator.receive(reply(0, "0", "2026;1"), 1).expect("reply") {
        contradictory.apply_event(event);
    }
    let duplicate =
        contradictory_coordinator.receive(reply(0, "0", "2026;0"), 2).expect("duplicate reply");
    assert!(matches!(duplicate.as_slice(), [ProbeEvent::Duplicate { .. }]));
    contradictory.apply_reply(contradictory_start.token, &contradictory_start.generation, "2026;0");
    assert_eq!(contradictory.evidence().state, CapabilityEvidence::Unknown);
}

#[test]
fn route_stripping_late_replies_and_generation_changes_never_upgrade_evidence() {
    let mut peer = FakeTerminalPeer::default();
    let mut probe = SynchronizedOutputProbe::default();
    let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let start = coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(probe.track_start(&start));
    peer.schedule_bytes(b"\x1b[?2026;1$y", 1, 0).expect("delayed reply");
    peer.push_script(FakeTerminalAction::reconnect("route-2", 0)).expect("route change");
    peer.write(b"reconnect").expect("route write");
    assert_eq!(peer.poll_events(), [] as [sytui_terminal::TerminalInputEvent; 0]);
    peer.advance(1);
    assert_ne!(peer.poll_events(), [] as [sytui_terminal::TerminalInputEvent; 0]);
    for event in coordinator.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS + 1).expect("timeout") {
        probe.apply_event(event);
    }
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);

    let mut generations = SynchronizedOutputProbe::default();
    let mut generations_coordinator =
        AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let old_start = generations_coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(generations.track_start(&old_start));
    let cancelled = generations_coordinator
        .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 1)
        .expect("reconnect");
    for event in cancelled {
        generations.apply_event(event);
    }
    let generation = ProbeGeneration::new(1, "route-2").expect("generation");
    generations.set_generation(&generation);
    let current = generations_coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            1,
        )
        .expect("current probe");
    assert!(generations.track_start(&current));
    let late = generations_coordinator.receive(reply(0, "0", "2026;1"), 2).expect("late reply");
    assert!(matches!(late.as_slice(), [ProbeEvent::Late { .. }]));
    let stale =
        generations_coordinator.receive(reply(1, "wrong-route", "2026;1"), 3).expect("stale reply");
    assert!(matches!(stale.as_slice(), [ProbeEvent::StaleGeneration { .. }]));
    for event in
        generations_coordinator.receive(reply(1, "route-2", "2026;2"), 4).expect("current reply")
    {
        generations.apply_event(event);
    }
    assert_eq!(current.generation.session(), 1);
    assert!(generations.supports(&TerminalRouteCapabilities::supported_for(1)));

    let unknown_route = TerminalRouteCapabilities::unavailable_for(1);
    assert!(!generations.supports(&unknown_route));
}

#[test]
fn keyboard_and_mouse_route_evidence_is_independent() {
    let mut probe = SynchronizedOutputProbe::default();
    let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let start = coordinator
        .start(
            SynchronizedOutputProbe::specification().expect("spec"),
            SynchronizedOutputProbe::query(),
            0,
        )
        .expect("probe starts");
    assert!(probe.track_start(&start));
    for event in coordinator.receive(reply(0, "0", "2026;2"), 1).expect("reply") {
        probe.apply_event(event);
    }
    let mut route = TerminalRouteCapabilities::supported_for(0);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = route.terminal.observe(
        "keyboard",
        CapabilityEvidence::Unsupported,
        sytui_terminal::CapabilityEvidenceSource::Configuration,
        sytui_terminal::CapabilityConfidence::Confirmed,
    );
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = route.terminal.observe(
        "mouse",
        CapabilityEvidence::Unsupported,
        sytui_terminal::CapabilityEvidenceSource::Configuration,
        sytui_terminal::CapabilityConfidence::Confirmed,
    );
    assert!(probe.supports(&route));
}
