#![cfg(feature = "fake-io")]

use sytui_terminal::testing::{FakeTerminalAction, FakeTerminalPeer};
use sytui_terminal::{
    CURSOR_POSITION_PROBE_DEADLINE_MS, CursorPositionProbe, CursorPositionStatus, InputEvent,
    ProbeLimits, ProbeReplyCoordinator, TerminalIo, TerminalSize,
};

#[expect(
    clippy::expect_used,
    reason = "Fixture setup over fixed probe contracts fails the calling test directly."
)]
fn armed() -> (CursorPositionProbe, ProbeReplyCoordinator, Vec<u8>) {
    let mut coordinator = ProbeReplyCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let mut probe = CursorPositionProbe::with_generation(
        TerminalSize::new(80, 24),
        coordinator.generation().clone(),
    )
    .expect("probe");
    let submission = probe.submission().expect("submission");
    let start = coordinator.start(submission.spec, &submission.query, 0).expect("start");
    assert!(probe.track_start(&start));
    (probe, coordinator, start.query)
}

#[test]
fn parsed_terminal_report_proves_while_typed_input_passes_through() {
    let (mut probe, mut coordinator, query) = armed();
    let challenge = probe.challenge();
    // The user's keystroke lands between the query and the report.
    let report = format!("a\x1b[{};{}R", challenge.row(), challenge.column());
    let mut peer =
        FakeTerminalPeer::with_script([FakeTerminalAction::reply_for(&query, report, 0, 0)])
            .expect("fake peer script");
    peer.write(&query).expect("query write");

    let mut passed_through = Vec::new();
    for record in peer.poll_events() {
        let events = coordinator.receive(record.clone(), 1).expect("dispatch");
        if events.is_empty() {
            passed_through.push(record.event);
        }
        for event in &events {
            probe.apply_event(event);
        }
    }
    assert_eq!(probe.status(), CursorPositionStatus::Proven);
    assert!(
        passed_through.iter().any(|event| matches!(event, InputEvent::Text(text) if text == "a")),
        "typed input must reach the application: {passed_through:?}"
    );
}

#[test]
fn terminal_that_reports_home_after_the_challenge_never_proves() {
    let (mut probe, mut coordinator, query) = armed();
    let mut peer =
        FakeTerminalPeer::with_script([FakeTerminalAction::reply_for(&query, b"\x1b[1;1R", 0, 0)])
            .expect("fake peer script");
    peer.write(&query).expect("query write");
    for record in peer.poll_events() {
        for event in coordinator.receive(record, 1).expect("dispatch") {
            probe.apply_event(&event);
        }
    }
    assert_eq!(probe.status(), CursorPositionStatus::Active);
    for event in coordinator.poll(CURSOR_POSITION_PROBE_DEADLINE_MS + 1).expect("deadline") {
        probe.apply_event(&event);
    }
    assert_eq!(probe.status(), CursorPositionStatus::Unproven);
}
