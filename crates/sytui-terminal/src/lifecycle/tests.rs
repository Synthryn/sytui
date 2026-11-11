use std::sync::{Arc, Mutex};

use crate::testing::{FakePlatformOperation, FakeTerminalIo, FakeTerminalPlatform};
use crate::{
    CapabilityEvidence, Key, LifecycleState, OpenError, PlatformError, ProbeMode, ProbeRequest,
    RestoreOutcome, SessionError, TerminalCapabilities, TerminalCapabilityProbe,
    TerminalColorDepth, TerminalIoError, TerminalPlatform, TerminalScreenMode, TerminalSession,
    TerminalSize, WritePolicy, WriteReceipt,
};

#[derive(Debug)]
struct RecordingPlatform {
    inner: FakeTerminalPlatform,
    calls: Arc<Mutex<Vec<FakePlatformOperation>>>,
}

impl RecordingPlatform {
    fn new(calls: Arc<Mutex<Vec<FakePlatformOperation>>>) -> Self {
        Self { inner: FakeTerminalPlatform::default(), calls }
    }

    fn record(&self, operation: FakePlatformOperation) {
        if let Ok(mut calls) = self.calls.lock() {
            calls.push(operation);
        }
    }
}

impl TerminalPlatform for RecordingPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        self.inner.capabilities()
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        self.inner.size()
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::EnableRawMode);
        self.inner.enable_raw_mode()
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::DisableRawMode);
        self.inner.disable_raw_mode()
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::EnterAlternateScreen);
        self.inner.enter_alternate_screen()
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::LeaveAlternateScreen);
        self.inner.leave_alternate_screen()
    }
}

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

#[test]
fn fake_terminal_writes_frame_and_parses_one_key() {
    let mut io = FakeTerminalIo::default();
    io.push_input(b"\x1b[A");
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write_frame(b"\x1b[2J\x1b[Hframe\r\n").expect("frame writes");
    assert_eq!(session.read_key(), Ok(Key::Up));
    session.restore().expect("restore succeeds");
}

#[test]
fn bounded_writer_handles_short_writes_and_reports_budget_exhaustion() {
    let mut io = FakeTerminalIo::default();
    io.set_maximum_write(2);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let receipt = session
        .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 4))
        .expect("short writes complete");
    assert_eq!(receipt.bytes, 6);
    assert_eq!(receipt.writes, 3);
    assert_eq!(session.io().write_calls(), 3);
    let error = session
        .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 2))
        .expect_err("write budget");
    assert!(matches!(error, SessionError::WriteLimitExceeded { bytes: 4, writes: 2 }));
}

#[test]
fn bounded_writer_renews_its_stall_deadline_after_progress() {
    // Eight separate ~1 ms stalls exceed the 3 ms deadline in total but none alone does;
    // a terminal that keeps draining a large upload must not be cut off mid-transfer.
    let mut io = FakeTerminalIo::default();
    for _ in 0..8 {
        io.queue_write_result(Ok(0));
        io.queue_write_result(Ok(1));
    }
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let policy = WritePolicy::new(8, 32).with_retry_deadline_ms(3);
    let started = super::model::now();
    let receipt = session
        .write_frame_with_policy(b"abcdefgh", policy)
        .expect("each stall stays within the renewed deadline");
    assert_eq!(receipt, WriteReceipt { bytes: 8, writes: 16 });
    assert!(
        super::model::now().duration_since(started) > std::time::Duration::from_millis(3),
        "total stall time must exceed the deadline for renewal to be proven"
    );
    session.close().expect("close after draining write");

    // A genuine stall (no progress) still fires once the deadline elapses.
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(1));
    for _ in 0..16 {
        io.queue_write_result(Ok(0));
    }
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let error = session
        .write_frame_with_policy(b"abcdefgh", policy)
        .expect_err("a real stall exhausts the renewed deadline");
    assert_eq!(error, SessionError::Io(TerminalIoError::WouldBlock));
}

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "The physical-output retry contract must yield real execution time to its external reader."
)]
fn bounded_writer_retries_only_with_a_deadline_and_restores_after_cancel() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(0));
    io.queue_write_result(Ok(6));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    let one_attempt = session
        .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 4))
        .expect_err("default policy does not retry WouldBlock");
    assert_eq!(one_attempt, SessionError::Io(TerminalIoError::WouldBlock));
    assert_eq!(session.io().write_calls(), 1);
    session.close().expect("close after one failed attempt");

    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(0));
    io.queue_write_result(Ok(6));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let policy = WritePolicy::new(6, 4).with_retry_deadline_ms(50);
    let retry_started = super::model::now();
    let receipt = session
        .write_frame_with_policy(b"abcdef", policy)
        .expect("deadline policy retries the transient WouldBlock");
    assert_eq!(receipt, WriteReceipt { bytes: 6, writes: 2 });
    assert!(
        super::model::now().duration_since(retry_started) >= std::time::Duration::from_millis(1),
        "a transient full output queue must yield before consuming another write attempt"
    );
    assert_eq!(session.io().write_calls(), 2);
    session.close().expect("close after retry");

    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(0));
    io.queue_write_result(Ok(6));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let mut checks = 0;
    let error = session
        .write_frame_with_policy_cancellable(b"abcdef", policy, || {
            checks += 1;
            checks > 1
        })
        .expect_err("cancellation stops a retry before another IO call");
    assert_eq!(error, SessionError::WriteCancelled);
    assert_eq!(session.io().write_calls(), 1);
    session.close().expect("close after cancellation");
}

#[test]
fn blocked_writer_waits_on_output_readiness_instead_of_a_fixed_pause() {
    let mut io = FakeTerminalIo::default();
    io.observe_writability();
    io.queue_write_result(Err(TerminalIoError::WouldBlock));
    io.queue_write_result(Ok(2));
    io.queue_write_result(Ok(0));
    io.queue_write_result(Ok(4));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let policy = WritePolicy::new(6, 8).with_retry_deadline_ms(50);
    let started = super::model::now();
    let receipt = session
        .write_frame_with_policy(b"abcdef", policy)
        .expect("a blocked write resumes once the output is writable");
    assert_eq!(receipt.bytes, 6);
    assert_eq!(session.io().output(), b"abcdef");
    assert_eq!(session.io().writable_waits(), 2, "one readiness wait per blocked attempt");
    assert_eq!(
        super::model::now().duration_since(started),
        std::time::Duration::ZERO,
        "an adapter that waits for readiness must not also be paused for a fixed slice"
    );
    session.close().expect("close after readiness retry");
}

#[test]
fn restore_closes_synchronized_output_and_shows_a_hidden_cursor() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.set_synchronized_output(true).expect("sync output");
    session.set_cursor_visible(false).expect("hide cursor");
    session.restore().expect("restore succeeds");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?25l\x1b[?2026l\x1b[?25h");
    assert_eq!(session.restore_intent(), crate::RestoreIntent::default());
}

#[test]
fn mouse_mode_lease_is_idempotent_and_close_restores_each_mode_once() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.acquire_mouse_mode_lease().expect("repeated acquisition is harmless");
    session.close().expect("close restores the lease");
    let output = session.io().output().to_vec();

    assert_eq!(output, b"\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l");
    assert_eq!(session.close(), Ok(RestoreOutcome::AlreadyRestored));
    assert_eq!(session.io().output(), output);
    assert_eq!(session.restore_intent(), crate::RestoreIntent::default());
}

#[test]
fn explicit_mouse_mode_release_is_idempotent() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.release_mouse_mode_lease().expect("mouse lease released");
    session.release_mouse_mode_lease().expect("repeated release is harmless");

    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l");
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    session.close().expect("close succeeds without duplicate mouse cleanup");
}

#[test]
fn partial_mouse_mode_acquisition_is_restored_on_close() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(12, TerminalIoError::Failed);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");

    session.acquire_mouse_mode_lease().expect_err("partial SGR mode write is visible");
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.close().expect("close restores partially acquired modes");

    let output = session.io().output().to_vec();
    assert_eq!(output, b"\x1b[?1003h\x1b[?1\x1b[0m\x1b[?1006l\x1b[?1003l");
    session.close().expect("restored close is idempotent");
    assert_eq!(session.io().output(), output);
}

#[test]
fn partial_mouse_acquisition_cleans_pending_csi_before_retry() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(12, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1");
    assert!(session.sgr_mouse);

    session.acquire_mouse_mode_lease().expect("mouse lease retry succeeds");

    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1\x1b[0m\x1b[?1006h");
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.close().expect("restored lease closes");
}

#[test]
fn partial_mouse_acquisition_cleans_pending_csi_before_release() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(12, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    session.release_mouse_mode_lease().expect("release cleans partial acquisition");

    let output = b"\x1b[?1003h\x1b[?1\x1b[0m\x1b[?1006l\x1b[?1003l";
    assert_eq!(session.io().output(), output);
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    session.close().expect("released lease closes");
    assert_eq!(session.io().output(), output);
}

#[test]
fn partial_mouse_release_cleans_pending_csi_before_retry() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(20, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");

    assert_eq!(
        session.release_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1006h\x1b[?1");

    session.release_mouse_mode_lease().expect("one bounded retry releases mouse modes");

    let output = b"\x1b[?1003h\x1b[?1006h\x1b[?1\x1b[0m\x1b[?1006l\x1b[?1003l";
    assert_eq!(session.io().output(), output);
    assert!(!session.mouse_tracking);
    assert!(!session.sgr_mouse);
    assert_eq!(output.windows(b"\x1b[0m".len()).filter(|window| *window == b"\x1b[0m").count(), 1);
    assert_eq!(
        output.windows(b"\x1b[?1006l".len()).filter(|window| *window == b"\x1b[?1006l").count(),
        1,
    );
    assert_eq!(
        output.windows(b"\x1b[?1003l".len()).filter(|window| *window == b"\x1b[?1003l").count(),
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
    session.set_synchronized_output(true).expect("sync output enabled");
    session.set_cursor_visible(false).expect("cursor hidden");

    session.acquire_mouse_mode_lease().expect("mouse lease acquired");

    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?25l\x1b[?1003h\x1b[?1006h");
    assert!(session.intent.synchronized_output);
    assert!(session.intent.cursor_hidden);
    session.restore().expect("active modes restore");
}

#[test]
fn partial_mouse_retry_preserves_active_sync_and_cursor_modes() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(26, TerminalIoError::WouldBlock);
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    session.set_synchronized_output(true).expect("sync output enabled");
    session.set_cursor_visible(false).expect("cursor hidden");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?25l\x1b[?1003h\x1b[?1");

    session.acquire_mouse_mode_lease().expect("mouse lease retry succeeds");

    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?25l\x1b[?1003h\x1b[?1\x1b[0m\x1b[?1006h");
    assert!(session.intent.synchronized_output);
    assert!(session.intent.cursor_hidden);
    session.restore().expect("active modes restore");
}

#[test]
fn mouse_mode_restore_failure_retries_only_owned_modes() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.io_mut_for_test().fail_write(TerminalIoError::Failed);

    let error = session.restore().expect_err("restore failure is visible");
    assert_eq!(error.output(), Some(TerminalIoError::Failed));
    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    session.restore().expect("mouse restore retries");

    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l");
}

#[test]
fn mouse_restore_failure_does_not_skip_raw_or_alternate_restore() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let mut session = TerminalSession::open(
        FakeTerminalIo::default(),
        RecordingPlatform::new(Arc::clone(&calls)),
    )
    .expect("fake platform opens");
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
    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l");
}

#[test]
fn headless_session_rejects_mouse_mode_lease_without_writing() {
    let mut session =
        TerminalSession::open_headless(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("headless session opens");

    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Platform(PlatformError::Unsupported))
    );
    assert!(session.io().output().is_empty());
}

#[test]
fn suspend_resume_preserves_probe_and_output_ownership() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    let token = session
        .start_probe(
            ProbeRequest { query_bytes: 1, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 },
            0,
        )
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
    session.cancel_probe(token).expect("probe remains cancellable");
    session.close().expect("close succeeds");
}

#[test]
fn suspend_resume_reacquires_the_mouse_mode_lease() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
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
        b"\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l"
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
        .start_probe(
            ProbeRequest { query_bytes: 1, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 },
            0,
        )
        .expect("probe starts");
    session
        .platform_mut_for_test()
        .fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);
    assert!(session.suspend().is_err());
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
fn failed_output_cleanup_remains_retryable_and_visible() {
    let mut io = FakeTerminalIo::default();
    io.fail_write(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.set_synchronized_output(true).expect_err("first write fails");
    session.set_synchronized_output(true).expect("retry sync output");
    session.io_mut_for_test().fail_write(TerminalIoError::Failed);
    let error = session.restore().expect_err("cleanup failure is visible");
    assert_eq!(error.output(), Some(TerminalIoError::Failed));
    assert!(error.remaining().synchronized_output);
    session.restore().expect("cleanup retries");
}

#[test]
fn partial_synchronized_output_write_retains_cleanup_ownership() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(3));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session
        .set_synchronized_output(true)
        .expect_err("partial synchronized-output write is visible");
    assert!(session.restore_intent().synchronized_output);
    session.restore().expect("partial control write is cleaned up");
    assert_eq!(
        session.io().output(),
        b"\x1b[?\x1b[?2026l",
        "a partial control sequence must be followed by its cleanup"
    );
}

#[test]
fn failed_synchronized_output_write_retries_cleanup_even_without_accepted_bytes() {
    let mut io = FakeTerminalIo::default();
    io.fail_write(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session
        .set_synchronized_output(true)
        .expect_err("synchronized-output write failure is visible");
    assert!(session.restore_intent().synchronized_output);
    session.restore().expect("retry flag requests safe cleanup");
    assert_eq!(session.io().output(), b"\x1b[?2026l");
}

#[test]
fn partial_cursor_write_retains_cleanup_ownership() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(2));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.set_cursor_visible(false).expect_err("partial cursor write is visible");
    assert!(session.restore_intent().cursor_hidden);
    session.restore().expect("partial control write is cleaned up");
    assert_eq!(
        session.io().output(),
        b"\x1b[\x1b[?25h",
        "a partial control sequence must be followed by its cleanup"
    );
}

#[test]
fn failed_cursor_write_retries_cleanup_even_without_accepted_bytes() {
    let mut io = FakeTerminalIo::default();
    io.fail_write(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.set_cursor_visible(false).expect_err("cursor write failure is visible");
    assert!(session.restore_intent().cursor_hidden);
    session.restore().expect("retry flag requests safe cleanup");
    assert_eq!(session.io().output(), b"\x1b[?25h");
}

#[test]
fn output_control_flush_failure_keeps_sync_and_cursor_cleanup_owned() {
    let mut io = FakeTerminalIo::default();
    io.fail_flush(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.set_synchronized_output(true).expect_err("sync control flush failure is visible");
    assert!(session.restore_intent().synchronized_output);
    session.set_synchronized_output(true).expect("sync control retries");
    session.set_cursor_visible(false).expect("cursor hides");
    session.io_mut_for_test().fail_flush(TerminalIoError::Failed);
    session.set_cursor_visible(true).expect_err("cursor control flush failure is visible");
    assert!(session.restore_intent().cursor_hidden);

    session.restore().expect("output controls restore");
    assert_eq!(session.restore_intent(), crate::RestoreIntent::default());
    assert_eq!(
        session.io().output(),
        b"\x1b[?2026h\x1b[?2026h\x1b[?25l\x1b[?25h\x1b[?2026l\x1b[?25h"
    );
}

#[test]
fn interrupted_frame_closes_completed_synchronized_output() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(8, TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    let frame = b"\x1b[?2026hcell\x1b[?2026l";
    session
        .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
        .expect_err("the sink interrupts after the sync opener");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026l");
    assert!(!session.restore_intent().synchronized_output);
    session.restore().expect("terminal modes restore after interruption");
}

#[test]
fn interrupted_frame_terminates_partial_apc_and_dcs_envelopes() {
    for envelope in [b"\x1b_Gpayload".as_slice(), b"\x1bPpayload".as_slice()] {
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(4, TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session
            .write_frame_with_policy(envelope, WritePolicy::new(envelope.len(), envelope.len()))
            .expect_err("the sink interrupts the string envelope");
        let mut expected = envelope[..4].to_vec();
        expected.extend_from_slice(b"\x1b\\");
        assert_eq!(session.io().output(), expected.as_slice());
        session.restore().expect("terminal modes restore after interruption");
    }
}

#[test]
fn interrupted_frame_resets_partial_ansi_style() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(5, TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    let frame = b"\x1b[31mred";
    session
        .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
        .expect_err("the sink interrupts after the style control");
    assert_eq!(session.io().output(), b"\x1b[31m\x1b[0m");
    session.restore().expect("terminal modes restore after interruption");
}

#[test]
fn interrupted_frame_cleanup_preserves_the_mouse_mode_lease() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.io_mut_for_test().fail_after_bytes(3, TerminalIoError::Failed);
    let frame = b"\x1b[31mred";

    session
        .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
        .expect_err("the frame is interrupted inside its style control");

    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    assert_eq!(session.io().output(), b"\x1b[?1003h\x1b[?1006h\x1b[3\x1b[0m");
    session.write_frame(b"next").expect("frame output resumes after cleanup");
    session.close().expect("close releases the mouse lease");
    assert_eq!(
        session.io().output(),
        b"\x1b[?1003h\x1b[?1006h\x1b[3\x1b[0mnext\x1b[?1006l\x1b[?1003l"
    );
}

#[test]
fn output_frame_bytes_remain_unchanged_when_the_sink_succeeds() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write_frame(b"cell output").expect("frame writes");
    assert_eq!(session.io().output(), b"cell output");
    session.restore().expect("terminal modes restore");
    assert_eq!(session.io().output(), b"cell output");
}

#[test]
fn cancellation_controls_close_partial_sequences_without_extra_output() {
    for frame in [b"\x1b[31\x18".as_slice(), b"\x1b_Gpayload\x18".as_slice()] {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write_frame(frame).expect("cancellation frame writes");
        session.restore().expect("cancellation leaves no pending output");
        assert_eq!(session.io().output(), frame);
    }
}

#[test]
fn direct_write_failure_cleans_up_accepted_partial_output() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(5));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let frame = b"\x1b[?2026hframe";

    assert_eq!(session.write(frame), Ok(5));
    session.write(&frame[5..]).expect_err("the second chunk fails");
    assert_eq!(session.io().output(), b"\x1b[?20\x1b[?2026l");
}

#[test]
fn failed_frame_flush_resets_output_before_close() {
    let mut io = FakeTerminalIo::default();
    io.fail_flush(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write_frame(b"cell output").expect_err("frame flush fails");
    assert_eq!(session.io().output(), b"cell output\x1b[0m");
    session.restore().expect("terminal modes restore after flush failure");
}

#[test]
fn failed_cleanup_of_partial_sync_retries_the_sync_close() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(5));
    io.queue_write_result(Err(TerminalIoError::Failed));
    io.fail_flush(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session
        .write_frame_with_policy(b"\x1b[?2026hframe", WritePolicy::new(13, 13))
        .expect_err("the frame stops inside synchronized-output setup");
    session.restore().expect("the retry closes synchronized output");
    assert_eq!(session.io().output(), b"\x1b[?20\x1b[?2026l\x1b[?2026l");
}

#[test]
fn failed_interrupted_output_cleanup_fences_following_frames() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(8));
    io.queue_write_result(Err(TerminalIoError::Failed));
    io.queue_write_result(Err(TerminalIoError::Failed));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let frame = b"\x1b[?2026hpartial";

    session
        .write_frame(frame)
        .expect_err("the frame is interrupted after opening synchronized output");
    assert_eq!(session.io().output(), b"\x1b[?2026h");

    session.write_frame(b"later").expect_err("a failed cleanup must reject caller output");
    assert_eq!(session.io().output(), b"\x1b[?2026h");

    session.write_frame(b"later").expect("cleanup recovery permits the next frame");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026llater");
}

#[test]
fn invalid_write_count_observes_and_cleans_the_offered_control() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(usize::MAX));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write(b"\x1b[?2026h").expect_err("an invalid accepted count is rejected");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026l");
}
