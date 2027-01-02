use super::*;

#[test]
fn mouse_mode_lease_is_idempotent_and_close_restores_each_mode_once() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.acquire_mouse_mode_lease().expect("repeated acquisition is harmless");
    session.close().expect("close restores the lease");
    let output = session.io().output().to_vec();

    assert_eq!(
        output,
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"
    );
    assert_eq!(session.close(), Ok(RestoreOutcome::AlreadyRestored));
    assert_eq!(session.io().output(), output);
    assert_eq!(session.restore_intent(), crate::RestoreIntent::default());
}

#[test]
fn explicit_mouse_mode_release_is_idempotent() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.release_mouse_mode_lease().expect("mouse lease released");
    session.release_mouse_mode_lease().expect("repeated release is harmless");

    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"
    );
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    session.close().expect("close succeeds without duplicate mouse cleanup");
}

#[test]
fn partial_mouse_mode_acquisition_is_restored_on_close() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(28, TerminalIoError::Failed);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    session.acquire_mouse_mode_lease().expect_err("partial SGR mode write is visible");
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.close().expect("close restores partially acquired modes");

    let output = session.io().output().to_vec();
    assert_eq!(output, b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1\x18\x1b[0m\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l");
    session.close().expect("restored close is idempotent");
    assert_eq!(session.io().output(), output);
}

#[test]
fn partial_mouse_acquisition_cleans_pending_csi_before_retry() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(28, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.set_control_retry_deadline_ms(0);

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().output(), b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1");
    assert!(session.sgr_mouse);

    session.acquire_mouse_mode_lease().expect("mouse lease retry succeeds");

    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1\x18\x1b[0m\x1b[?1006h"
    );
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.close().expect("restored lease closes");
}

#[test]
fn partial_mouse_acquisition_cleans_pending_csi_before_release() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(28, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.set_control_retry_deadline_ms(0);

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    session.release_mouse_mode_lease().expect("release cleans partial acquisition");

    let output = b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1\x18\x1b[0m\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
    assert_eq!(session.io().output(), output);
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    session.close().expect("released lease closes");
    assert_eq!(session.io().output(), output);
}

#[test]
fn partial_mouse_release_cleans_pending_csi_before_retry() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(36, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.set_control_retry_deadline_ms(0);
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");

    assert_eq!(
        session.release_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().output(), b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1");

    session.release_mouse_mode_lease().expect("one bounded retry releases mouse modes");

    let output = b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1\x18\x1b[0m\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
    assert_eq!(session.io().output(), output);
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    assert_eq!(output.windows(b"\x1b[0m".len()).filter(|window| *window == b"\x1b[0m").count(), 1);
    assert_eq!(
        output.windows(b"\x1b[?1006l".len()).filter(|window| *window == b"\x1b[?1006l").count(),
        1,
    );
    assert_eq!(
        output
            .windows(b"\x1b[?1003l\x1b[?1002l\x1b[?1000l".len())
            .filter(|window| *window == b"\x1b[?1003l\x1b[?1002l\x1b[?1000l")
            .count(),
        1,
    );
    assert_eq!(session.restore(), Ok(crate::RestoreOutcome::Restored));
    assert_eq!(session.io().output(), output);
}

#[test]
fn mouse_mode_acquisition_preserves_active_sync_and_cursor_modes() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.set_synchronized_output(true).expect("sync output enabled");
    session.set_cursor_visible(false).expect("cursor hidden");

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");

    assert_eq!(
        session.io().output(),
        b"\x1b[?2026h\x1b[?25l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h"
    );
    assert!(session.intent.synchronized_output);
    assert!(session.intent.cursor_hidden);
    session.restore().expect("active modes restore");
}

#[test]
fn partial_mouse_retry_preserves_active_sync_and_cursor_modes() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(42, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.set_control_retry_deadline_ms(0);
    session.set_synchronized_output(true).expect("sync output enabled");
    session.set_cursor_visible(false).expect("cursor hidden");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(
        session.io().output(),
        b"\x1b[?2026h\x1b[?25l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1"
    );

    session.acquire_mouse_mode_lease().expect("mouse lease retry succeeds");

    assert_eq!(
        session.io().output(),
        b"\x1b[?2026h\x1b[?25l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1\x18\x1b[0m\x1b[?1006h"
    );
    assert!(session.intent.synchronized_output);
    assert!(session.intent.cursor_hidden);
    session.restore().expect("active modes restore");
}

#[test]
fn mouse_mode_restore_failure_retries_only_owned_modes() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.io_mut_for_test().fail_write(TerminalIoError::Failed);

    let error = session.restore().expect_err("restore failure is visible");
    assert_eq!(error.output(), Some(TerminalIoError::Failed));
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.restore().expect("mouse restore retries");

    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"
    );
}

#[test]
fn mouse_restore_failure_does_not_skip_raw_or_alternate_restore() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut session = TerminalSession::open(
        FakeTerminalIo::default(),
        RecordingPlatform::new(Arc::clone(&calls)),
    )
    .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.io_mut_for_test().fail_write(TerminalIoError::Failed);

    let error = session.close().expect_err("mouse restore failure is visible");
    assert_eq!(error.output(), Some(TerminalIoError::Failed));
    assert_eq!(session.state(), LifecycleState::RestorePending);
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![
            FakePlatformOperation::EnableRawMode,
            FakePlatformOperation::EnterAlternateScreen,
            FakePlatformOperation::LeaveAlternateScreen,
            FakePlatformOperation::DisableRawMode,
        ]
    );
    session.close().expect("mouse restore retries");
    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"
    );
}

#[test]
fn headless_session_rejects_mouse_mode_lease_without_writing() {
    let mut session =
        TerminalSession::open_headless(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("headless session opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Platform(PlatformError::Unsupported))
    );
    assert_eq!(session.io().output(), []);
}

#[test]
fn stalled_mouse_lease_write_waits_for_the_reader_and_delivers() {
    let mut io = FakeTerminalIo::default();
    io.observe_writability();
    for _ in 0..40 {
        io.queue_write_result(Err(TerminalIoError::WouldBlock));
    }
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    session.acquire_mouse_mode_lease().expect("a stalled reader only delays the lease");

    assert_eq!(session.io().output(), b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h");
    assert!(session.io().writable_waits() >= 40);
    assert!(session.mouse_tracking && session.sgr_mouse);
}

#[test]
fn stalled_mouse_lease_write_fails_only_after_the_deadline() {
    let mut io = FakeTerminalIo::default();
    for _ in 0..5_000 {
        io.queue_write_result(Err(TerminalIoError::WouldBlock));
    }
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().output(), b"");
}

#[test]
fn focus_reporting_suspends_reacquires_and_restores_cleanly() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");

    session.acquire_focus_reporting().expect("acquire focus reporting");
    assert_eq!(session.io().output(), b"\x1b[?1004h");
    session.suspend().expect("suspend");
    assert!(!session.focus_reporting);
    session.reacquire().expect("reacquire");
    assert!(session.focus_reporting);
    session.restore().expect("restore");
    assert!(!session.focus_reporting);
    assert_eq!(session.io().output(), b"\x1b[?1004h\x1b[?1004l\x1b[?1004h\x1b[?1004l");
}

#[test]
fn color_scheme_reports_are_off_while_suspended_and_after_the_exit() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");

    session.acquire_color_scheme_reports().expect("acquire");
    session.acquire_color_scheme_reports().expect("a second request writes nothing");
    assert_eq!(session.io().output(), b"\x1b[?2031h");
    session.suspend().expect("suspend");
    assert_eq!(session.io().output(), b"\x1b[?2031h\x1b[?2031l");
    session.reacquire().expect("reacquire");
    session.restore().expect("restore");
    assert_eq!(session.io().output(), b"\x1b[?2031h\x1b[?2031l\x1b[?2031h\x1b[?2031l");
}

#[test]
fn the_bidi_layout_the_session_switched_on_is_off_while_suspended_and_after_the_exit() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");

    session.acquire_bidi_layout().expect("acquire");
    session.acquire_bidi_layout().expect("a second request writes nothing");
    assert_eq!(session.io().output(), b"\x1b[8h");
    assert_eq!(session.changed_settings().restore_bytes(), b"\x1b[8l", "for a killed app");
    assert!(session.mode_replay().ends_with(b"\x1b[8h"));
    session.suspend().expect("suspend");
    assert_eq!(session.io().output(), b"\x1b[8h\x1b[8l");
    session.reacquire().expect("reacquire");
    session.restore().expect("restore");
    assert_eq!(session.io().output(), b"\x1b[8h\x1b[8l\x1b[8h\x1b[8l");
}

#[test]
fn a_restore_that_failed_still_says_what_is_left_to_undo() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.acquire_bidi_layout().expect("bidi layout");
    session.io_mut_for_test().fail_write(TerminalIoError::Failed);
    session.close().expect_err("the write fails");
    assert_eq!(session.changed_settings().restore_bytes(), b"\x1b[8l");
    session.close().expect("the second try");
    assert_eq!(session.changed_settings().restore_bytes(), b"");
}

#[test]
fn a_session_that_did_not_switch_the_bidi_layout_never_writes_the_mode() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.acquire_focus_reporting().expect("acquire focus reporting");
    assert_eq!(session.changed_settings().restore_bytes(), b"");
    session.restore().expect("restore");
    assert_eq!(session.io().output(), b"\x1b[?1004h\x1b[?1004l");
}

#[test]
fn keyboard_flags_wait_for_the_terminal_to_answer_the_keyboard_question() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.acquire_input_lease().expect("input lease acquired");
    let unasked = b"\x1b[?2004h\x1b[>4;1m";
    assert_eq!(session.io().output(), unasked);

    session.confirm_keyboard_protocol().expect("the flags are written");
    session.confirm_keyboard_protocol().expect("a repeated answer writes nothing");
    assert_eq!(session.io().output(), [&unasked[..], b"\x1b[>4m\x1b[=5;1u"].concat());

    session.restore().expect("restore");
    assert!(session.io().output().ends_with(b"\x1b[?2004l\x1b[=0;1u"));
}

#[test]
fn the_keyboard_flags_of_the_program_before_come_back() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.acquire_input_lease().expect("input lease acquired");
    session.set_outer_key_flags(9);
    session.confirm_keyboard_protocol().expect("the flags are written");
    assert_eq!(session.changed_settings().restore_bytes(), b"\x1b[=9;1u");
    session.restore().expect("restore");
    assert!(session.io().output().ends_with(b"\x1b[?2004l\x1b[=9;1u"));
}

#[test]
fn paste_and_keyboard_modes_are_held_without_mouse_tracking() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");

    session.acquire_input_lease().expect("input lease acquired");
    session.acquire_input_lease().expect("a second request writes nothing");
    assert_eq!(session.io().output(), b"\x1b[?2004h\x1b[=5;1u");
    assert_eq!(
        session.mode_replay(),
        [&b"\x1b[?1049h\x1b[?1007h"[..], b"\x1b[?2004h\x1b[=5;1u"].concat()
    );

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.release_mouse_mode_lease().expect("releasing the mouse keeps paste");
    assert!(session.input_lease);
    session.suspend().expect("suspend gives the lease back");
    assert!(!session.input_lease);
    session.reacquire().expect("resume takes it again");
    assert!(session.input_lease);
    session.restore().expect("restore");
    assert!(session.io().output().ends_with(b"\x1b[?2004l\x1b[=0;1u"));
}

#[test]
fn a_pointer_shape_is_written_on_change_and_reset_on_suspend_and_exit() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");

    session.set_pointer_shape("").expect("the terminal's own pointer writes nothing");
    session.set_pointer_shape("pointer").expect("shape");
    session.set_pointer_shape("pointer").expect("the same shape writes nothing");
    assert_eq!(session.io().output(), b"\x1b]22;pointer\x1b\\");
    assert!(session.mode_replay().ends_with(b"\x1b]22;pointer\x1b\\"));

    session.suspend().expect("suspend");
    assert!(session.io().output().ends_with(b"\x1b]22;\x1b\\"));
    session.reacquire().expect("reacquire");
    session.set_pointer_shape("text").expect("set again after resume");
    session.restore().expect("restore");
    assert_eq!(
        session.io().output(),
        b"\x1b]22;pointer\x1b\\\x1b]22;\x1b\\\x1b]22;text\x1b\\\x1b]22;\x1b\\"
    );
}

#[test]
fn cursor_keywords_are_named_as_each_terminal_reads_them() {
    use crate::{PointerShapeNames, pointer_shape_name};
    for (cursor, css, x11) in [
        ("pointer", "pointer", "hand2"),
        ("text", "text", "xterm"),
        ("not-allowed", "not-allowed", "X_cursor"),
        ("auto", "", ""),
        ("col-resize", "ew-resize", "sb_h_double_arrow"),
        ("row-resize", "ns-resize", "sb_v_double_arrow"),
        ("all-scroll", "move", "fleur"),
        ("context-menu", "default", "left_ptr"),
        ("none", "default", ""),
        ("unheard-of", "", ""),
    ] {
        assert_eq!(pointer_shape_name(cursor, PointerShapeNames::Css), css, "{cursor}");
        assert_eq!(pointer_shape_name(cursor, PointerShapeNames::X11), x11, "{cursor}");
    }
}
