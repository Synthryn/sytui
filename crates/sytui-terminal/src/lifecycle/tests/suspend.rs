use super::*;

#[test]
fn suspend_resume_preserves_probe_and_output_ownership() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    let token = session
        .start_probe(ProbeRequest { query_bytes: 1, deadline_ms: 10 }, 0)
        .expect("probe starts");
    session.mark_probe_enhanced();
    session.set_synchronized_output(true).expect("sync output");
    session.set_cursor_visible(false).expect("hide cursor");

    session.suspend().expect("suspend succeeds");
    assert_eq!(session.state(), LifecycleState::Restored);
    assert_eq!(session.outstanding_probes(), 1);
    assert_eq!(session.probe_mode(), ProbeMode::Enhanced);
    assert!(!session.restore_intent().synchronized_output);
    assert!(!session.restore_intent().cursor_hidden);

    session.reacquire().expect("resume succeeds");
    assert_eq!(session.state(), LifecycleState::Active);
    assert_eq!(session.outstanding_probes(), 1);
    assert_eq!(session.probe_mode(), ProbeMode::Enhanced);
    assert!(session.restore_intent().synchronized_output);
    assert!(session.restore_intent().cursor_hidden);
    session.complete_probe(token).expect("probe survives resume");
    session.close().expect("close succeeds");
}

/// The program the terminal is lent to draws in between, and no frame has to follow the one that opened it.
#[test]
fn an_update_that_the_last_write_left_open_is_not_opened_again_by_a_resume() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.write_frame(b"\x1b[?2026hprinted").expect("write");
    assert!(session.restore_intent().synchronized_output);

    session.suspend().expect("suspend succeeds");
    session.reacquire().expect("resume succeeds");
    assert!(!session.restore_intent().synchronized_output);
    session.close().expect("close succeeds");
}

#[test]
fn suspend_resume_reacquires_the_mouse_mode_lease() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");

    session.suspend().expect("suspend restores mouse modes");
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    session.reacquire().expect("resume reacquires mouse modes");
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.close().expect("close restores reacquired modes");

    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"
    );
}

#[test]
fn suspend_resume_restores_controls_before_a_saved_output_fence() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.set_synchronized_output(true).expect("sync output");
    session.set_cursor_visible(false).expect("hide cursor");
    session.fence_output();

    session.suspend().expect("suspend succeeds");
    session.reacquire().expect("resume succeeds");

    assert_eq!(session.state(), LifecycleState::Active);
    assert!(session.output_is_fenced());
    assert!(session.restore_intent().synchronized_output);
    assert!(session.restore_intent().cursor_hidden);
    assert_eq!(
        session.io().output(),
        b"\x1b[?2026h\x1b[?25l\x1b[?2026l\x1b[?25h\x1b[?2026h\x1b[?25l"
    );
    session.close().expect("close succeeds");
}

#[test]
fn reacquire_rollback_tracks_each_released_platform_mode() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.suspend().expect("suspend succeeds");
    session
        .platform_mut_for_test()
        .fail_next(FakePlatformOperation::EnterAlternateScreen, PlatformError::Failed);
    session
        .platform_mut_for_test()
        .fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);

    assert!(session.reacquire().is_err());
    assert_eq!(session.state(), LifecycleState::RestorePending);
    assert!(!session.restore_intent().raw_mode);
    assert!(session.restore_intent().alternate_screen);

    session.reacquire().expect("rollback cleanup and resume retry");
    assert_eq!(session.state(), LifecycleState::Active);
    assert!(session.restore_intent().raw_mode);
    assert!(session.restore_intent().alternate_screen);
    session.close().expect("close succeeds");
}

#[test]
fn headless_suspend_resume_acquires_no_platform_modes() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut session = TerminalSession::open_headless(
        FakeTerminalIo::default(),
        RecordingPlatform::new(Arc::clone(&calls)),
    )
    .expect("headless session");
    session.suspend().expect("headless suspend");
    session.reacquire().expect("headless resume");
    assert_eq!(session.state(), LifecycleState::Active);
    assert!(calls.lock().map_or_else(|_| false, |calls| calls.is_empty()));
    session.close().expect("headless close");
}

#[test]
fn suspend_and_resume_failures_are_retryable_without_losing_probe_state() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    let _token = session
        .start_probe(ProbeRequest { query_bytes: 1, deadline_ms: 10 }, 0)
        .expect("probe starts");
    session
        .platform_mut_for_test()
        .fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);
    session.suspend().unwrap_err();
    assert_eq!(session.state(), LifecycleState::RestorePending);
    assert_eq!(session.outstanding_probes(), 1);
    session.suspend().expect("suspend retry");
    session
        .platform_mut_for_test()
        .fail_next(FakePlatformOperation::EnableRawMode, PlatformError::Failed);
    assert!(session.reacquire().is_err());
    assert_eq!(session.state(), LifecycleState::Restored);
    assert_eq!(session.outstanding_probes(), 1);
    session.reacquire().expect("resume retry");
    assert_eq!(session.state(), LifecycleState::Active);
    session.close().expect("close succeeds");
}

#[test]
fn a_mode_replay_repeats_only_the_modes_the_session_holds() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.acquire_input_lease().expect("input lease acquired");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    let replay = session.mode_replay();
    let holds = |mode: &[u8]| replay.windows(mode.len()).any(|bytes| bytes == mode);
    assert!(holds(b"\x1b[?1000h\x1b[?1002h\x1b[?1003h"));
    assert!(holds(b"\x1b[?1006h"));
    assert!(holds(b"\x1b[?2004h"));
    assert!(!holds(b"\x1b[?25l"), "a visible cursor stays visible");
    // Pushing the keyboard flags again would leave them set after exit.
    assert!(!holds(b"\x1b[>"));

    session.set_cursor_visible(false).expect("hide cursor");
    let replay = session.mode_replay();
    assert!(replay.windows(6).any(|bytes| bytes == b"\x1b[?25l"));

    session.suspend().expect("suspend succeeds");
    assert!(session.mode_replay().is_empty(), "a suspended session sets nothing");
}
