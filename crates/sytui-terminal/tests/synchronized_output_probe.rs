#![cfg(feature = "fake-io")]

use sytui_terminal::testing::{FakeTerminalAction, FakeTerminalPeer};
use sytui_terminal::{
    CapabilityEvidence, InputEvent, InputReplyKind, ProbeEvent, ProbeGeneration, ProbeLimits,
    SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS, SYNCHRONIZED_OUTPUT_QUERY, SynchronizedOutputProbe,
    TerminalInputEvent, TerminalIo, TerminalRouteCapabilities,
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
    let mut probe = SynchronizedOutputProbe::new(ProbeLimits::DEFAULT).expect("probe");
    let start = probe.start(0).expect("probe starts");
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
    probe.receive(completed, 1).expect("reply consumed");

    assert_eq!(probe.text_capabilities().synchronized_output(), Some(true));
    let route = TerminalRouteCapabilities::supported_for(0);
    assert!(probe.supports(&route));
    assert!(peer.output().starts_with(SYNCHRONIZED_OUTPUT_QUERY));
}

#[test]
fn missing_timeout_and_malformed_replies_remain_conservative() {
    let mut probe = SynchronizedOutputProbe::default();
    probe.start(0).expect("probe starts");
    assert!(matches!(
        probe.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS + 1).expect("timeout").as_slice(),
        [ProbeEvent::TimedOut { .. }]
    ));
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);

    let mut malformed = SynchronizedOutputProbe::default();
    malformed.start(0).expect("probe starts");
    let events = malformed
        .receive(reply(0, "0", "2026;not-a-status"), 1)
        .expect("malformed reply is consumed");
    assert!(matches!(events.as_slice(), [ProbeEvent::Completed { .. }]));
    assert_eq!(malformed.evidence().state, CapabilityEvidence::Unknown);
}

#[test]
fn unsupported_and_contradictory_reports_fail_closed() {
    let mut unsupported = SynchronizedOutputProbe::default();
    unsupported.start(0).expect("probe starts");
    unsupported.receive(reply(0, "0", "2026;0"), 1).expect("reply");
    assert_eq!(unsupported.evidence().state, CapabilityEvidence::Unsupported);
    assert!(!unsupported.supports(&TerminalRouteCapabilities::supported_for(0)));

    let mut contradictory = SynchronizedOutputProbe::default();
    contradictory.start(0).expect("probe starts");
    contradictory.receive(reply(0, "0", "2026;1"), 1).expect("reply");
    let duplicate = contradictory.receive(reply(0, "0", "2026;0"), 2).expect("duplicate reply");
    assert!(matches!(duplicate.as_slice(), [ProbeEvent::Duplicate { .. }]));
    assert_eq!(contradictory.evidence().state, CapabilityEvidence::Unknown);
}

#[test]
fn route_stripping_late_replies_and_generation_changes_never_upgrade_evidence() {
    let mut peer = FakeTerminalPeer::default();
    let mut probe = SynchronizedOutputProbe::default();
    probe.start(0).expect("probe starts");
    peer.schedule_bytes(b"\x1b[?2026;1$y", 1, 0).expect("delayed reply");
    peer.push_script(FakeTerminalAction::reconnect("route-2", 0)).expect("route change");
    peer.write(b"reconnect").expect("route write");
    assert!(peer.poll_events().is_empty());
    peer.advance(1);
    assert!(!peer.poll_events().is_empty());
    probe.poll(SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS + 1).expect("timeout");
    assert_eq!(probe.evidence().state, CapabilityEvidence::Unknown);

    let mut generations = SynchronizedOutputProbe::default();
    generations.start(0).expect("probe starts");
    generations
        .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 1)
        .expect("reconnect");
    let current = generations.start(1).expect("current probe");
    let late = generations.receive(reply(0, "0", "2026;1"), 2).expect("late reply");
    assert!(matches!(late.as_slice(), [ProbeEvent::Late { .. }]));
    let stale = generations.receive(reply(1, "wrong-route", "2026;1"), 3).expect("stale reply");
    assert!(matches!(stale.as_slice(), [ProbeEvent::StaleGeneration { .. }]));
    generations.receive(reply(1, "route-2", "2026;2"), 4).expect("current reply");
    assert_eq!(current.generation.session(), 1);
    assert!(generations.supports(&TerminalRouteCapabilities::supported_for(1)));

    let unknown_route = TerminalRouteCapabilities::unavailable_for(1);
    assert!(!generations.supports(&unknown_route));
}

#[test]
fn keyboard_and_mouse_route_evidence_is_independent() {
    let mut probe = SynchronizedOutputProbe::default();
    probe.start(0).expect("probe starts");
    probe.receive(reply(0, "0", "2026;2"), 1).expect("reply");
    let mut route = TerminalRouteCapabilities::supported_for(0);
    let _ = route.terminal.observe(
        "keyboard",
        CapabilityEvidence::Unsupported,
        sytui_terminal::CapabilityEvidenceSource::Configuration,
        sytui_terminal::CapabilityConfidence::Confirmed,
    );
    let _ = route.terminal.observe(
        "mouse",
        CapabilityEvidence::Unsupported,
        sytui_terminal::CapabilityEvidenceSource::Configuration,
        sytui_terminal::CapabilityConfidence::Confirmed,
    );
    assert!(probe.supports(&route));
}
