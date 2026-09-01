#![cfg(feature = "fake-io")]

use sytui_terminal::testing::FakeTerminalPeer;
use sytui_terminal::{
    InputEvent, InputProbe, InputProbeKind, ProbeDispatcher, ProbeLimits, TerminalIo,
};

#[test]
fn fake_terminal_replay_observes_selected_modes_and_writes_resets() {
    let limits = ProbeLimits { max_outstanding_probes: 5, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = InputProbe::new(InputProbeKind::ALL, limits).expect("input probe");
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    assert_eq!(starts.len(), InputProbeKind::ALL.len());

    let mut peer = FakeTerminalPeer::default();
    for start in &starts {
        peer.write(&start.query).expect("mode activation");
    }
    peer.schedule_bytes(b"\x1b[I\x1b[200~draft\x1b[201~\x1b[<0;2;3M\x1b[<32;2;3M", 0, 0)
        .expect("replay");
    let records = peer.poll_events();
    assert!(records.iter().any(|record| matches!(record.event, InputEvent::Focus(true))));
    assert!(records.iter().any(|record| matches!(record.event, InputEvent::Paste(_))));
    assert!(records.iter().any(|record| matches!(record.event, InputEvent::Mouse(_))));

    probe.poll(&mut dispatcher, records, 1).expect("dispatch replay");
    assert!(probe.supports(InputProbeKind::Focus));
    assert!(probe.supports(InputProbeKind::BracketedPaste));
    assert!(probe.supports(InputProbeKind::MouseCell));
    assert!(probe.supports(InputProbeKind::MouseMotion));
    assert!(probe.supports(InputProbeKind::MousePixel));
    assert_eq!(dispatcher.outstanding(), 0);

    for query in probe.drain_restoration_queries() {
        peer.write(&query).expect("mode reset");
    }
    assert!(peer.output().windows(b"\x1b[?1004l".len()).any(|window| window == b"\x1b[?1004l"));
    assert!(peer.output().windows(b"\x1b[?2004l".len()).any(|window| window == b"\x1b[?2004l"));
    assert!(peer.output().windows(b"\x1b[?1016l".len()).any(|window| window == b"\x1b[?1016l"));
}
