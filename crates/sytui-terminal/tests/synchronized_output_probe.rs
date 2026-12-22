#![cfg(feature = "fake-io")]

use sytui_terminal::testing::{FakeTerminalAction, FakeTerminalPeer};
use sytui_terminal::{
    CapabilityEvidence, InputEvent, InputReplyKind, ProbeEvent, ProbeGeneration, ProbeLimits,
    ProbeReplyCoordinator, ProbeStart, SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS,
    SYNCHRONIZED_OUTPUT_QUERY, SynchronizedOutputProbe, TerminalInputEvent, TerminalIo,
    TerminalRouteCapabilities,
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

type TestResult = Result<(), Box<dyn std::error::Error>>;
type Armed = (SynchronizedOutputProbe, ProbeReplyCoordinator, ProbeStart);

fn started() -> Result<Armed, Box<dyn std::error::Error>> {
    let mut probe = SynchronizedOutputProbe::new();
    let mut coordinator = ProbeReplyCoordinator::new(ProbeLimits::DEFAULT)?;
    let start = coordinator.start(
        SynchronizedOutputProbe::specification()?,
        SynchronizedOutputProbe::query(),
        0,
    )?;
    assert!(probe.track_start(&start));
    Ok((probe, coordinator, start))
}

fn expire(
    probe: &mut SynchronizedOutputProbe,
    coordinator: &mut ProbeReplyCoordinator,
) -> TestResult {
    let events = coordinator.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS + 1)?;
    assert!(matches!(events.as_slice(), [ProbeEvent::TimedOut { .. }]));
    for event in events {
        probe.apply_event(event);
    }
    Ok(())
}

#[test]
fn query_is_non_invasive_and_does_not_delay_the_first_cell() -> TestResult {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(SYNCHRONIZED_OUTPUT_QUERY, b"\x1b[?2026;2$y", 0, 0),
        FakeTerminalAction::reply_for(b"cell", b"", 0, 0),
    ])
    .expect("fake peer script");
    let (mut probe, mut coordinator, start) = started()?;
    assert!(!start.query.contains(&b'h'));
    assert!(!start.query.contains(&b'l'));

    peer.write(&start.query).expect("query write");
    peer.write(b"cell").expect("cell write");
    assert_eq!(peer.output(), b"\x1b[?2026$pcell".as_slice());
    let completed = peer
        .poll_events()
        .into_iter()
        .find(|event| matches!(event.event, InputEvent::Reply { .. }))
        .expect("mode reply");
    for event in coordinator.receive(completed, 1)? {
        probe.apply_event(event);
    }

    assert_eq!(probe.text_capabilities().synchronized_output(), Some(true));
    assert!(probe.supports(&TerminalRouteCapabilities::supported_for(0)));
    Ok(())
}

#[test]
fn the_chain_proceeds_after_the_short_deadline_without_a_reply() -> TestResult {
    let (mut probe, mut coordinator, _) = started()?;
    assert_eq!(coordinator.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS - 1)?, []);
    assert!(probe.is_active());
    expire(&mut probe, &mut coordinator)?;
    assert!(!probe.is_active());
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);
    Ok(())
}

#[test]
fn a_reply_after_the_deadline_still_turns_support_on() -> TestResult {
    let (mut probe, mut coordinator, _) = started()?;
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
fn a_late_negative_reply_keeps_support_off() -> TestResult {
    let (mut probe, mut coordinator, _) = started()?;
    expire(&mut probe, &mut coordinator)?;
    for event in coordinator.receive(reply(0, "0", "2026;0"), 1_000)? {
        probe.apply_event(event);
    }
    assert!(!probe.supports(&TerminalRouteCapabilities::supported_for(0)));
    Ok(())
}

#[test]
fn a_late_reply_for_an_old_route_generation_is_ignored() -> TestResult {
    let (mut probe, mut coordinator, _) = started()?;
    expire(&mut probe, &mut coordinator)?;
    probe.set_generation(&ProbeGeneration::new(0, "route-2")?);
    for event in coordinator.receive(reply(0, "0", "2026;2"), 1_000)? {
        assert!(!probe.apply_event(event));
    }
    assert!(!probe.supports(&TerminalRouteCapabilities::supported_for(0)));
    Ok(())
}

#[test]
fn a_malformed_reply_stays_unknown() -> TestResult {
    let (mut probe, mut coordinator, _) = started()?;
    let dispatched = coordinator.receive(reply(0, "0", "2026;not-a-status"), 1)?;
    assert!(matches!(dispatched.as_slice(), [ProbeEvent::Completed { .. }]));
    for event in dispatched {
        probe.apply_event(event);
    }
    assert!(probe.text_capabilities().synchronized_output().is_none());
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);
    Ok(())
}

#[test]
fn unsupported_and_contradictory_reports_fail_closed() -> TestResult {
    let (mut unsupported, mut coordinator, _) = started()?;
    for event in coordinator.receive(reply(0, "0", "2026;0"), 1)? {
        unsupported.apply_event(event);
    }
    assert_eq!(unsupported.evidence().state, CapabilityEvidence::Unsupported);
    assert!(!unsupported.supports(&TerminalRouteCapabilities::supported_for(0)));

    let (mut contradictory, mut coordinator, start) = started()?;
    for event in coordinator.receive(reply(0, "0", "2026;1"), 1)? {
        contradictory.apply_event(event);
    }
    let duplicate = coordinator.receive(reply(0, "0", "2026;0"), 2)?;
    assert!(matches!(duplicate.as_slice(), [ProbeEvent::Duplicate { .. }]));
    contradictory.apply_reply(start.token, &start.generation, "2026;0");
    assert_eq!(contradictory.evidence().state, CapabilityEvidence::Unknown);
    Ok(())
}

#[test]
fn only_a_reply_for_the_current_route_and_generation_upgrades_evidence() -> TestResult {
    let mut peer = FakeTerminalPeer::default();
    let (mut probe, mut coordinator, _) = started()?;
    peer.schedule_bytes(b"\x1b[?2026;1$y", 1, 0).expect("delayed reply");
    peer.push_script(FakeTerminalAction::reconnect("route-2", 0)).expect("route change");
    peer.write(b"reconnect").expect("route write");
    assert_eq!(peer.poll_events(), [] as [TerminalInputEvent; 0]);
    peer.advance(1);
    assert_ne!(peer.poll_events(), [] as [TerminalInputEvent; 0]);
    expire(&mut probe, &mut coordinator)?;
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);

    let (mut probe, mut coordinator, _) = started()?;
    let generation = ProbeGeneration::new(1, "route-2")?;
    for event in coordinator.reconnect(generation.clone(), 1)? {
        probe.apply_event(event);
    }
    probe.set_generation(&generation);
    let current = coordinator.start(
        SynchronizedOutputProbe::specification()?,
        SynchronizedOutputProbe::query(),
        1,
    )?;
    assert!(probe.track_start(&current));
    let late = coordinator.receive(reply(0, "0", "2026;1"), 2)?;
    assert!(matches!(late.as_slice(), [ProbeEvent::Late { .. }]));
    let stale = coordinator.receive(reply(1, "wrong-route", "2026;1"), 3)?;
    assert!(matches!(stale.as_slice(), [ProbeEvent::StaleGeneration { .. }]));
    for event in coordinator.receive(reply(1, "route-2", "2026;2"), 4)? {
        probe.apply_event(event);
    }
    assert!(probe.supports(&TerminalRouteCapabilities::supported_for(1)));
    assert!(!probe.supports(&TerminalRouteCapabilities::unavailable_for(1)));
    Ok(())
}

#[test]
fn keyboard_and_mouse_route_evidence_is_independent() -> TestResult {
    let (mut probe, mut coordinator, _) = started()?;
    for event in coordinator.receive(reply(0, "0", "2026;2"), 1)? {
        probe.apply_event(event);
    }
    let mut route = TerminalRouteCapabilities::supported_for(0);
    for capability in ["keyboard", "mouse"] {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = route.terminal.observe(
            capability,
            CapabilityEvidence::Unsupported,
            sytui_terminal::CapabilityEvidenceSource::Configuration,
            sytui_terminal::CapabilityConfidence::Confirmed,
        );
    }
    assert!(probe.supports(&route));
    Ok(())
}
