#![cfg(feature = "fake-io")]
#![expect(
    clippy::expect_used,
    reason = "The fake-terminal contract uses immediate-failure setup assertions."
)]

use sytui_terminal::testing::FakeTerminalPeer;
use sytui_terminal::{
    InputEvent, InputModePriorState, InputParser, InputProbe, InputProbeKind, MouseEncoding,
    ProbeDispatcher, ProbeEventSink, ProbeLimits, TerminalInputEvent, TerminalIo,
};

#[derive(Default)]
struct ApplicationInput {
    records: Vec<TerminalInputEvent>,
}

impl ProbeEventSink for ApplicationInput {
    fn probe_event(&mut self, _event: &sytui_terminal::ProbeEvent) {}

    fn probe_input(&mut self, record: &TerminalInputEvent) {
        self.records.push(record.clone());
    }
}

#[derive(Default)]
struct ForeignSink {
    lifecycle: usize,
    records: usize,
}

struct ClaimingSink;

impl ProbeEventSink for ClaimingSink {
    fn probe_event(&mut self, _event: &sytui_terminal::ProbeEvent) {}

    fn probe_claim(
        &mut self,
        _start: &sytui_terminal::ProbeStart,
    ) -> Option<sytui_terminal::ProbeObservationKind> {
        Some(sytui_terminal::ProbeObservationKind::Focus)
    }
}

impl ProbeEventSink for ForeignSink {
    fn probe_event(&mut self, _event: &sytui_terminal::ProbeEvent) {
        self.lifecycle += 1;
    }

    fn probe_input(&mut self, _record: &TerminalInputEvent) {
        self.records += 1;
    }
}

fn acknowledge(
    dispatcher: &mut ProbeDispatcher,
    probe: &mut InputProbe,
    starts: &[sytui_terminal::ProbeStart],
) {
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [probe];
    for start in starts {
        dispatcher
            .acknowledge_write(start.token, start.query.len(), &mut sinks)
            .expect("write acknowledgement");
    }
}

#[test]
fn fake_terminal_replay_observes_selected_modes_and_writes_resets() {
    let limits = ProbeLimits { max_outstanding_probes: 5, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = InputProbe::new(InputProbeKind::ALL, limits)
        .expect("input probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::BracketedPaste, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MouseMotion, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    assert_eq!(starts.len(), 3);

    let mut peer = FakeTerminalPeer::default();
    for start in &starts {
        peer.write(&start.query).expect("mode activation");
    }
    acknowledge(&mut dispatcher, &mut probe, &starts);
    peer.schedule_bytes(b"\x1b[I\x1b[200~draft\x1b[201~\x1b[<0;2;3M\x1b[<32;2;3M", 0, 0)
        .expect("replay");
    let records = peer.poll_events();
    assert!(records.iter().any(|record| matches!(record.event, InputEvent::Focus(true))));
    assert!(records.iter().any(|record| matches!(record.event, InputEvent::Paste(_))));
    assert!(records.iter().any(|record| matches!(record.event, InputEvent::Mouse(_))));

    let mut application = ApplicationInput::default();
    let mut sinks: [&mut dyn ProbeEventSink; 2] = [&mut probe, &mut application];
    dispatcher.poll(records, 1, &mut sinks).expect("dispatch replay");
    assert_eq!(application.records.len(), 4);
    assert!(probe.supports(InputProbeKind::Focus));
    assert!(probe.supports(InputProbeKind::BracketedPaste));
    assert!(probe.supports(InputProbeKind::MouseCell));
    assert!(!probe.supports(InputProbeKind::MouseMotion));
    assert!(!probe.supports(InputProbeKind::MousePixel));
    assert_eq!(dispatcher.outstanding(), 0);

    for query in probe.drain_restoration_queries() {
        peer.write(&query).expect("mode reset");
        assert!(probe.acknowledge_restoration(&query, query.len()));
    }
    assert!(peer.output().windows(b"\x1b[?1004l".len()).any(|window| window == b"\x1b[?1004l"));
    assert!(peer.output().windows(b"\x1b[?2004l".len()).any(|window| window == b"\x1b[?2004l"));
    assert!(
        peer.output()
            .windows(sytui_terminal::MOUSE_CELL_MODE_DISABLE.len())
            .any(|window| window == sytui_terminal::MOUSE_CELL_MODE_DISABLE)
    );
}

#[test]
fn owned_probe_events_do_not_reach_foreign_sink() {
    let limits = ProbeLimits::DEFAULT;
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], limits)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let mut foreign = ForeignSink::default();
    let submission = probe.submissions().expect("submission").remove(0);
    let mut sinks: [&mut dyn ProbeEventSink; 2] = [&mut probe, &mut foreign];
    let start = dispatcher.start_owned(submission, 0, 0, &mut sinks).expect("owned start");
    let ownership = dispatcher.ownership(start.token).expect("ownership");
    assert_eq!(ownership.kind, sytui_terminal::ProbeObservationKind::Focus);
    assert!(!ownership.write_acknowledged);
    dispatcher
        .acknowledge_write(start.token, start.query.len(), &mut sinks)
        .expect("write acknowledgement");
    let record = TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Focus(true),
    };
    dispatcher.poll([record], 1, &mut sinks).expect("focus report");
    assert!(probe.supports(InputProbeKind::Focus));
    assert_eq!(foreign.lifecycle, 0);
    assert_eq!(foreign.records, 1);
}

#[test]
fn duplicate_probe_claims_are_rejected_without_admitting_a_foreign_owner() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let mut foreign = ClaimingSink;
    let submission = probe.submissions().expect("submission").remove(0);
    let result = dispatcher.start(submission, 0, &mut [&mut probe, &mut foreign]);
    assert_eq!(result, Err(sytui_terminal::ProbeCoordinationError::InvalidOwnership));
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(!probe.is_active(InputProbeKind::Focus));
}

#[test]
fn foreign_record_pressure_does_not_complete_owned_probe() {
    let limits = ProbeLimits::DEFAULT;
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], limits)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let foreign = TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Mouse(sytui_terminal::MouseEvent {
            button: sytui_terminal::MouseButton::Primary,
            action: sytui_terminal::MouseAction::Press,
            column: 2,
            row: 3,
            motion: false,
            modifiers: sytui_protocol::Modifiers::empty(),
            encoding: sytui_terminal::MouseEncoding::Sgr,
            coordinate_unit: sytui_terminal::MouseCoordinateUnit::Cell,
        }),
    };
    dispatcher.poll([foreign], 1, &mut [&mut probe]).expect("foreign record");
    assert!(!probe.supports(InputProbeKind::Focus));
    assert_eq!(dispatcher.outstanding(), 1);
}

#[test]
fn pixel_replay_requires_acknowledged_parser_unit() {
    let limits = ProbeLimits::DEFAULT;
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::MousePixel], limits)
        .expect("probe")
        .with_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    acknowledge(&mut dispatcher, &mut probe, &starts);

    let mut parser = InputParser::new();
    let cell = parser.feed(b"\x1b[<0;240;120M", 1).events;
    probe.poll(&mut dispatcher, cell, 1).expect("cell replay");
    assert!(!probe.supports(InputProbeKind::MousePixel));
    assert_eq!(dispatcher.outstanding(), 1);

    parser.set_mouse_encoding(MouseEncoding::SgrPixels);
    let pixels = parser.feed(b"\x1b[<0;240;120M", 2).events;
    probe.poll(&mut dispatcher, pixels, 2).expect("pixel replay");
    assert!(probe.supports(InputProbeKind::MousePixel));
    assert_eq!(dispatcher.outstanding(), 0);
}
