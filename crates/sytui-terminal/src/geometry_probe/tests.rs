use super::*;
use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
use crate::{TerminalInputEvent, TerminalIo};

impl GeometryProbe {
    fn start(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, GeometryProbeError> {
        let submissions = self.submissions()?;
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.start_available(submissions, at_ms, &mut sinks).map_err(GeometryProbeError::from)
    }

    fn poll(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<GeometryProbeEvent>, GeometryProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.poll(records, at_ms, &mut sinks).map_err(GeometryProbeError::from)?;
        Ok(self.drain_events())
    }

    fn resize(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        size: TerminalSize,
        at_ms: u64,
    ) -> Result<Vec<GeometryProbeEvent>, GeometryProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.resize(size, at_ms, &mut sinks).map_err(GeometryProbeError::from)?;
        Ok(self.drain_events())
    }
}

fn limits() -> ProbeLimits {
    ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT }
}

fn records(
    peer: &mut FakeTerminalPeer,
    probe: &mut GeometryProbe,
    dispatcher: &mut crate::ProbeDispatcher,
    at_ms: u64,
) -> Vec<GeometryProbeEvent> {
    probe.poll(dispatcher, peer.poll_events(), at_ms).expect("geometry records")
}

#[test]
fn report_decoder_accepts_height_then_width_and_rejects_bad_fields() {
    assert_eq!(
        GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, "6;16;8"),
        Ok(GeometryReport::CellDimensions(CellDimensions::new(8, 16)))
    );
    assert_eq!(
        GeometryProbe::parse_report(GeometryProbeKind::WindowPixels, "4;480;800"),
        Ok(GeometryReport::WindowPixels(WindowPixels::new(800, 480)))
    );
    assert_eq!(
        GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, "6;0;8"),
        Err(GeometryReportError::ZeroDimension)
    );
    assert_eq!(
        GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, "6;16"),
        Err(GeometryReportError::InvalidFieldCount)
    );
}

#[test]
fn fake_peer_completes_out_of_order_and_reconciles_current_size() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;800t", 20, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 5, 0),
    ])
    .expect("script");
    let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
    let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    assert_eq!(starts.len(), 2);
    for start in &starts {
        peer.write(&start.query).expect("query");
    }
    peer.advance(5);
    let _ = records(&mut peer, &mut probe, &mut dispatcher, 5);
    assert!(!probe.supports_compositing());
    peer.advance(15);
    let _ = records(&mut peer, &mut probe, &mut dispatcher, 20);
    assert!(probe.supports_compositing());
    assert_eq!(probe.capabilities().cell_dimensions(), Some(CellDimensions::new(8, 16)));
    assert_eq!(probe.capabilities().window_pixels(), Some(WindowPixels::new(800, 480)));
    assert_eq!(
        probe.capabilities().ledger().get(crate::CELL_DIMENSIONS_FEATURE).source,
        crate::CapabilityEvidenceSource::ProbeReply
    );
}

#[test]
fn default_capacity_admits_queries_serially() {
    let mut probe =
        GeometryProbe::new(TerminalSize::new(80, 24), ProbeLimits::DEFAULT).expect("probe");
    let mut dispatcher = crate::ProbeDispatcher::new(ProbeLimits::DEFAULT).expect("dispatcher");
    let first = probe.start(&mut dispatcher, 10).expect("first query");
    assert_eq!(first.len(), 1);
    assert!(probe.has_pending_queries());
    assert_eq!(probe.start(&mut dispatcher, 10).expect("capacity is deferred").len(), 0);
}

#[test]
fn malformed_and_contradictory_reports_fail_closed() {
    let mut malformed_peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480t", 0, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 0, 0),
    ])
    .expect("script");
    let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
    let mut malformed = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
    let starts = malformed.start(&mut dispatcher, 0).expect("starts");
    for start in &starts {
        malformed_peer.write(&start.query).expect("query");
    }
    let events = records(&mut malformed_peer, &mut malformed, &mut dispatcher, 1);
    assert!(events.iter().any(|event| matches!(
        event,
        GeometryProbeEvent::Malformed { kind: GeometryProbeKind::WindowPixels, .. }
    )));
    assert!(!malformed.supports_compositing());

    let mut contradictory =
        GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
    contradictory.state.capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    contradictory.state.capabilities.observe_window_pixels(WindowPixels::new(801, 480));
    assert_eq!(contradictory.reconcile().confidence, GeometryConfidence::Contradictory);
    assert!(!contradictory.supports_compositing());
}

#[test]
fn resize_and_reconnect_clear_derived_dimensions_before_reacquiring() {
    let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
    probe.state.capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    probe.state.capabilities.observe_window_pixels(WindowPixels::new(800, 480));
    let _ = probe.reconcile();
    assert!(probe.supports_compositing());
    let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
    let events = probe.resize(&mut dispatcher, TerminalSize::new(80, 24), 1).expect("resize");
    assert!(events.is_empty(), "{events:?}");
    assert_eq!(probe.capabilities().cell_dimensions(), None);
    assert_eq!(probe.capabilities().window_pixels(), None);
    assert!(!probe.supports_compositing());
    assert_eq!(probe.generation().session(), 1);
    assert!(probe.has_pending_queries());
}

#[test]
fn alignment_witness_is_published_and_fenced_with_geometry_generation() {
    let mut probe = GeometryProbe::new(TerminalSize::new(80, 24), limits()).expect("probe");
    probe.state.capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    probe.state.capabilities.observe_window_pixels(WindowPixels::new(640, 384));
    let capture = CapabilityEvidenceRecord::new(
        crate::CapabilityEvidence::Supported,
        crate::CapabilityEvidenceSource::Capture,
        crate::CapabilityConfidence::Observed,
        0,
        0,
    );
    assert!(probe.observe_native_text_alignment(1, capture));

    assert!(probe.supports_native_text_alignment());
    assert_eq!(
        probe.snapshot().native_text_alignment,
        probe.capabilities().native_text_alignment()
    );
    assert_eq!(probe.snapshot().native_text_alignment_capture_id, Some(1));

    let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
    let _ = probe.resize(&mut dispatcher, TerminalSize::new(80, 24), 1).expect("resize");
    assert!(!probe.supports_native_text_alignment());
    assert!(probe.snapshot().native_text_alignment.is_none());
    assert!(probe.snapshot().native_text_alignment_capture_id.is_none());
}

#[test]
fn fake_resize_record_changes_generation_and_clears_geometry() {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;800t", 0, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 0, 0),
        FakeTerminalAction::resize(80, 24, 0),
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;640t", 0, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;20;8t", 0, 0),
    ])
    .expect("script");
    let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
    let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    for start in &starts {
        peer.write(&start.query).expect("query");
    }
    let _ = records(&mut peer, &mut probe, &mut dispatcher, 1);
    assert!(probe.supports_compositing());

    peer.write(b"resize").expect("resize action");
    let resize_records = peer.poll_events();
    assert!(matches!(
        resize_records.as_slice(),
        [record]
            if record.session_generation == 0
                && record.event == crate::InputEvent::Resize(TerminalSize::new(80, 24))
    ));
    assert_eq!(peer.session_generation(), 1);
    probe.poll(&mut dispatcher, resize_records, 2).expect("resize record");
    assert_eq!(probe.generation().session(), 1);
    assert_eq!(probe.size(), TerminalSize::new(80, 24));
    assert_eq!(probe.capabilities().cell_dimensions(), None);
    assert_eq!(probe.capabilities().window_pixels(), None);
    assert!(!probe.supports_compositing());

    let starts = probe.start(&mut dispatcher, 3).expect("reacquire");
    assert_eq!(starts.len(), 2);
    for start in &starts {
        peer.write(&start.query).expect("reacquire query");
    }
    let _ = records(&mut peer, &mut probe, &mut dispatcher, 4);
    assert!(probe.supports_compositing());
    assert_eq!(probe.cell_dimensions(), Some(CellDimensions::new(8, 20)));
    assert_eq!(probe.window_pixels(), Some(WindowPixels::new(640, 480)));
}

/// Hands every event to the probe, late ones too, as a terminal session does.
fn deliver_all(
    peer: &mut FakeTerminalPeer,
    probe: &mut GeometryProbe,
    dispatcher: &mut crate::ProbeDispatcher,
    at_ms: u64,
) -> Vec<ProbeEvent> {
    let events = dispatcher.poll(peer.poll_events(), at_ms, &mut []).expect("probe events");
    for event in &events {
        probe.probe_event(event);
    }
    events
}

/// Both size queries asked at 0 and answered at `answer_ms`, long after they timed out.
fn overdue_sizes(answer_ms: u64) -> (FakeTerminalPeer, crate::ProbeDispatcher, GeometryProbe) {
    let mut peer = FakeTerminalPeer::with_script([
        FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;800t", answer_ms, 0),
        FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", answer_ms, 0),
    ])
    .expect("script");
    let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
    let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
    for start in &probe.start(&mut dispatcher, 0).expect("starts") {
        peer.write(&start.query).expect("query");
    }
    let events = deliver_all(&mut peer, &mut probe, &mut dispatcher, answer_ms - 1);
    assert!(matches!(events[..], [ProbeEvent::TimedOut { .. }, ProbeEvent::TimedOut { .. }]));
    assert!(!probe.supports_compositing());
    (peer, dispatcher, probe)
}

#[test]
fn a_size_answer_after_its_deadline_still_counts() {
    let (mut peer, mut dispatcher, mut probe) = overdue_sizes(5_500);
    peer.advance(5_500);
    let events = deliver_all(&mut peer, &mut probe, &mut dispatcher, 5_500);
    assert!(matches!(events[..], [ProbeEvent::Late { .. }, ProbeEvent::Late { .. }]));
    assert_eq!(probe.capabilities().cell_dimensions(), Some(CellDimensions::new(8, 16)));
    assert_eq!(probe.capabilities().window_pixels(), Some(WindowPixels::new(800, 480)));
    assert!(probe.supports_compositing());
}

#[test]
fn an_overdue_size_answer_from_before_a_resize_is_refused() {
    let (mut peer, mut dispatcher, mut probe) = overdue_sizes(5_500);
    let _ = probe.resize(&mut dispatcher, TerminalSize::new(50, 20), 5_499).expect("resize");
    peer.advance(5_500);
    let events = deliver_all(&mut peer, &mut probe, &mut dispatcher, 5_500);
    assert!(matches!(events[..], [ProbeEvent::Late { .. }, ProbeEvent::Late { .. }]));
    assert_eq!(probe.capabilities().cell_dimensions(), None);
    assert_eq!(probe.capabilities().window_pixels(), None);
}
