//! Restoring waits for a terminal that is slow but draining, and stays short for one that stopped.

use std::sync::atomic::AtomicBool;
use std::time::Duration;

use super::*;

const RELEASE: &[u8] = b"\x1b[?1006l\x1b[?2004l\x1b[=0;1u\x1b[?1003l";

fn stalled_session(
    refusals: usize,
    observes_writability: bool,
) -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
    let mut io = FakeTerminalIo::default();
    if observes_writability {
        io.observe_writability();
    }
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    for _ in 0..refusals {
        session.io_mut_for_test().queue_write_result(Err(TerminalIoError::WouldBlock));
    }
    session
}

#[test]
fn a_patient_release_outwaits_a_slow_reader_even_after_disposal_began() {
    let mut session = stalled_session(40, true);
    session.set_control_retry_deadline_ms(60_000);
    session.set_cleanup_patient(true);
    session.set_control_cancel(Arc::new(AtomicBool::new(true)));

    session.release_mouse_mode_lease().expect("a slow reader only delays the release");

    assert!(session.io().output().ends_with(RELEASE));
    assert!(session.io().writable_waits() >= 40);
    assert!(session.cleanup_patient, "progress keeps the patience");
}

#[test]
fn an_impatient_release_fails_at_once_on_a_full_terminal() {
    let mut session = stalled_session(40, true);

    assert_eq!(
        session.release_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
}

#[test]
fn a_release_that_sees_no_progress_for_the_window_returns_to_the_short_bound() {
    let mut session = stalled_session(50_000, false);
    session.set_control_retry_deadline_ms(300);
    session.set_cleanup_patient(true);

    assert_eq!(
        session.release_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert!(!session.cleanup_patient, "a stalled terminal must not be waited for again");

    let started = super::super::model::now();
    assert_eq!(
        session.release_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert!(
        super::super::model::now().duration_since(started) < Duration::from_millis(100),
        "the later control waited again"
    );
}

#[test]
fn a_reported_stall_makes_restoring_short() {
    let mut session = stalled_session(40, true);
    session.set_control_retry_deadline_ms(60_000);
    session.set_cleanup_patient(true);
    session.report_output_stalled();

    assert_eq!(
        session.release_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().writable_waits(), 0);
}
