use super::*;

#[test]
fn fake_terminal_lifecycle_reads_writes_resizes_and_restores() {
    let mut io = FakeTerminalIo::default();
    io.push_input(b"hello");
    let mut platform = FakeTerminalPlatform::default();
    platform.set_size(TerminalSize::new(100, 30));

    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    assert_eq!(session.state(), LifecycleState::Active);
    assert_eq!(session.size(), TerminalSize::new(100, 30));
    assert_eq!(session.capabilities(), TerminalCapabilities::supported());
    assert!(session.is_active());
    assert!(session.restore_intent().raw_mode);

    let mut input = [0; 5];
    assert_eq!(session.read(&mut input), Ok(5));
    assert_eq!(&input, b"hello");
    assert_eq!(session.write(b"world"), Ok(5));
    assert_eq!(session.flush(), Ok(()));
    assert_eq!(session.resize(), Ok(TerminalSize::new(100, 30)));
    assert_eq!(session.restore(), Ok(RestoreOutcome::Restored));
    assert_eq!(session.state(), LifecycleState::Restored);
    assert_eq!(session.restore(), Ok(RestoreOutcome::AlreadyRestored));
}

#[test]
fn terminal_session_drop_restores_unless_ownership_is_transferred() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let session = TerminalSession::open(
        FakeTerminalIo::default(),
        RecordingPlatform::new(Arc::clone(&calls)),
    )
    .expect("standalone session opens");
    drop(session);
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![
            FakePlatformOperation::EnableRawMode,
            FakePlatformOperation::EnterAlternateScreen,
            FakePlatformOperation::LeaveAlternateScreen,
            FakePlatformOperation::DisableRawMode,
        ]
    );

    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut session = TerminalSession::open(
        FakeTerminalIo::default(),
        RecordingPlatform::new(Arc::clone(&calls)),
    )
    .expect("native-owned session opens");
    session.transfer_restore_ownership_to_external_owner();
    drop(session);
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![FakePlatformOperation::EnableRawMode, FakePlatformOperation::EnterAlternateScreen]
    );
}

#[test]
fn non_alternate_screen_modes_keep_the_main_buffer_and_reserve_footer_rows() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let platform = RecordingPlatform::new(Arc::clone(&calls));
    let mut session = TerminalSession::open_with_screen_mode_and_footer_height(
        FakeTerminalIo::default(),
        platform,
        TerminalScreenMode::SplitFooter,
        12,
    )
    .expect("split-footer session opens");

    assert_eq!(session.screen_mode(), TerminalScreenMode::SplitFooter);
    assert_eq!(session.size(), TerminalSize::new(80, 24));
    assert_eq!(session.render_size(), TerminalSize::new(80, 12));
    assert_eq!(session.screen_geometry().render_offset, 12);
    assert!(!session.restore_intent().alternate_screen);
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![FakePlatformOperation::EnableRawMode]
    );

    session.restore().expect("split-footer session restores");
}

#[test]
fn footer_geometry_caps_to_small_terminal_height() {
    let geometry = crate::TerminalScreenGeometry::new(
        TerminalScreenMode::SplitFooter,
        TerminalSize::new(20, 8),
        12,
    );
    assert_eq!(geometry.render, TerminalSize::new(20, 8));
    assert_eq!(geometry.effective_footer_height, 8);
    assert_eq!(geometry.render_offset, 0);
}

#[test]
fn unknown_probe_evidence_never_guesses_optional_support() {
    let capabilities = TerminalCapabilities::from_probe(TerminalCapabilityProbe::unknown());
    assert_eq!(capabilities, TerminalCapabilities::unavailable());
}

#[test]
fn explicit_probe_evidence_preserves_color_depth_and_features() {
    let capabilities = TerminalCapabilities::from_probe(TerminalCapabilityProbe {
        color_depth: Some(TerminalColorDepth::Ansi256),
        unicode: CapabilityEvidence::Supported,
        keyboard: CapabilityEvidence::Supported,
        cursor: CapabilityEvidence::Supported,
        mouse: CapabilityEvidence::Unsupported,
        bracketed_paste: CapabilityEvidence::Unknown,
        synchronized_output: CapabilityEvidence::Supported,
        alternate_screen: CapabilityEvidence::Supported,
        raw_mode: CapabilityEvidence::Supported,
    });
    assert!(capabilities.color);
    assert_eq!(capabilities.color_depth, TerminalColorDepth::Ansi256);
    assert!(capabilities.unicode);
    assert!(capabilities.keyboard);
    assert!(!capabilities.mouse);
    assert!(!capabilities.bracketed_paste);
}

#[test]
fn unverified_optional_modes_are_not_acquired_or_emitted() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut platform = RecordingPlatform::new(Arc::clone(&calls));
    let mut probe = TerminalCapabilityProbe::unknown();
    probe.raw_mode = CapabilityEvidence::Supported;
    platform.inner.set_capabilities(TerminalCapabilities::from_probe(probe));

    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), platform).expect("raw-only session opens");

    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![FakePlatformOperation::EnableRawMode]
    );
    assert!(session.io().output().is_empty());
    assert!(matches!(
        session.set_cursor_visible(false),
        Err(SessionError::Platform(PlatformError::Unsupported))
    ));
    assert!(matches!(
        session.set_synchronized_output(true),
        Err(SessionError::Platform(PlatformError::Unsupported))
    ));
    assert!(session.io().output().is_empty());
    session.restore().expect("raw-only session restores");
}

#[test]
fn zero_terminal_dimensions_fail_before_mode_acquisition() {
    let io = FakeTerminalIo::default();
    let mut platform = FakeTerminalPlatform::default();
    platform.set_size(TerminalSize::new(0, 24));
    let error = match TerminalSession::open(io, platform) {
        Ok(_) => panic!("zero width is unavailable"),
        Err(error) => error,
    };
    assert!(matches!(error, OpenError::InvalidSize(TerminalSize { columns: 0, rows: 24 })));
}

#[test]
fn raw_mode_startup_failure_attempts_immediate_restoration() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut platform = RecordingPlatform::new(Arc::clone(&calls));
    platform.inner.fail_next(FakePlatformOperation::EnableRawMode, PlatformError::Failed);

    let error = TerminalSession::open(FakeTerminalIo::default(), platform)
        .err()
        .expect("raw-mode startup failure is visible");

    assert_eq!(error, OpenError::RawMode { error: PlatformError::Failed, raw_mode_restore: None });
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![FakePlatformOperation::EnableRawMode, FakePlatformOperation::DisableRawMode,]
    );
}

#[test]
fn raw_mode_startup_cleanup_failure_is_reported() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut platform = RecordingPlatform::new(Arc::clone(&calls));
    platform.inner.fail_next(FakePlatformOperation::EnableRawMode, PlatformError::Failed);
    platform.inner.fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);

    let error = TerminalSession::open(FakeTerminalIo::default(), platform)
        .err()
        .expect("raw-mode startup failure is visible");

    assert_eq!(
        error,
        OpenError::RawMode {
            error: PlatformError::Failed,
            raw_mode_restore: Some(PlatformError::Failed),
        }
    );
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![FakePlatformOperation::EnableRawMode, FakePlatformOperation::DisableRawMode,]
    );
}

#[test]
fn alternate_screen_startup_failure_restores_all_acquired_modes() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut platform = RecordingPlatform::new(Arc::clone(&calls));
    platform.inner.fail_next(FakePlatformOperation::EnterAlternateScreen, PlatformError::Failed);

    let error = TerminalSession::open(FakeTerminalIo::default(), platform)
        .err()
        .expect("alternate-screen startup failure is visible");

    assert!(matches!(
        error,
        OpenError::AlternateScreen {
            error: PlatformError::Failed,
            alternate_screen_restore: None,
            raw_mode_restore: None,
        }
    ));
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![
            FakePlatformOperation::EnableRawMode,
            FakePlatformOperation::EnterAlternateScreen,
            FakePlatformOperation::LeaveAlternateScreen,
            FakePlatformOperation::DisableRawMode,
        ]
    );
}

#[test]
fn alternate_screen_startup_cleanup_failures_are_reported_together() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut platform = RecordingPlatform::new(Arc::clone(&calls));
    platform.inner.fail_next(FakePlatformOperation::EnterAlternateScreen, PlatformError::Failed);
    platform.inner.fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);
    platform.inner.fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);

    let error = TerminalSession::open(FakeTerminalIo::default(), platform)
        .err()
        .expect("alternate-screen startup failure is visible");

    assert_eq!(
        error,
        OpenError::AlternateScreen {
            error: PlatformError::Failed,
            alternate_screen_restore: Some(PlatformError::Failed),
            raw_mode_restore: Some(PlatformError::Failed),
        }
    );
    assert_eq!(
        calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
        vec![
            FakePlatformOperation::EnableRawMode,
            FakePlatformOperation::EnterAlternateScreen,
            FakePlatformOperation::LeaveAlternateScreen,
            FakePlatformOperation::DisableRawMode,
        ]
    );
}

#[test]
fn failed_restore_is_explicit_and_retryable() {
    let io = FakeTerminalIo::default();
    let mut platform = FakeTerminalPlatform::default();
    platform.fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);

    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session
        .start_probe(
            ProbeRequest { query_bytes: 1, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 },
            0,
        )
        .expect("probe starts");
    let error = session.restore().expect_err("restore failure is visible");
    assert!(error.remaining().alternate_screen);
    assert_eq!(session.state(), LifecycleState::RestorePending);
    assert_eq!(session.outstanding_probes(), 1);
    assert_eq!(session.restore(), Ok(RestoreOutcome::Restored));
    assert_eq!(session.state(), LifecycleState::Restored);
    assert_eq!(session.outstanding_probes(), 0);
}

#[test]
fn session_operations_are_rejected_after_restore() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.restore().expect("restore succeeds");

    let error = session.write(b"late output").expect_err("closed output is rejected");
    assert_eq!(
        error,
        SessionError::InvalidState {
            operation: crate::Operation::Write,
            state: LifecycleState::Restored,
        }
    );
}

#[test]
fn public_probe_boundary_rejects_hostile_query_before_output() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open_headless(io, platform).expect("headless session");
    let token = session
        .start_probe(
            ProbeRequest { query_bytes: 4, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 },
            0,
        )
        .expect("probe starts");
    session.mark_probe_enhanced();
    let hostile = vec![0; 4_097];
    assert!(matches!(session.write_probe_query(token, &hostile), Err(SessionError::Probe(_))));
    assert_eq!(session.probe_mode(), ProbeMode::Cell);
    assert!(session.io().output().is_empty());
    assert_eq!(session.outstanding_probes(), 1);
    session.mark_probe_enhanced();
    assert!(matches!(
        session.admit_probe_reply(token, usize::MAX, 0, 1),
        Err(SessionError::Probe(_))
    ));
    assert_eq!(session.probe_mode(), ProbeMode::Cell);
    session.cancel_probe(token).expect("probe cancellation");
}

#[test]
fn session_admits_bounded_probe_lifecycle_operations_once() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open_headless(io, platform).expect("headless session");
    let token = session
        .start_probe(
            ProbeRequest { query_bytes: 4, deadline_ms: 10, max_retries: 1, image_query_bytes: 4 },
            0,
        )
        .expect("probe starts");
    session.admit_probe_query(token, b"query").expect_err("query exceeds its probe budget");
    session.cancel_probe(token).expect("failed query remains cancellable");

    let token = session
        .start_probe(
            ProbeRequest { query_bytes: 4, deadline_ms: 10, max_retries: 1, image_query_bytes: 4 },
            1,
        )
        .expect("second probe starts");
    session.admit_probe_query(token, b"q").expect("query admitted");
    session.admit_probe_image_query(token, b"img").expect("image query admitted");
    session.admit_probe_reply_field(token, 1, 2).expect("parser field admitted");
    session.admit_probe_reply(token, 1, 1, 3).expect("reply admitted");
    session.retry_probe(token, 4).expect("bounded retry admitted");
    session.retain_probe_diagnostic(b"diagnostic").expect("diagnostic admitted");
    assert_eq!(session.drain_probe_diagnostics(), vec![b"diagnostic".to_vec()]);
    session.complete_probe(token).expect("probe completion");
    assert_eq!(session.outstanding_probes(), 0);
}

#[test]
fn restoring_session_closes_probes_and_keeps_cell_mode() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open_headless(io, platform).expect("headless session");
    let _token = session
        .start_probe(
            ProbeRequest { query_bytes: 1, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 },
            0,
        )
        .expect("probe starts");
    session.mark_probe_enhanced();
    session.restore().expect("restore closes probes");
    assert_eq!(session.probe_mode(), ProbeMode::Cell);
    assert_eq!(session.outstanding_probes(), 0);
}
