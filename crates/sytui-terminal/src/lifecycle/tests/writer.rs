use super::*;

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
    let started = super::super::model::now();
    let receipt = session
        .write_frame_with_policy(b"abcdefgh", policy)
        .expect("each stall stays within the renewed deadline");
    assert_eq!(receipt, WriteReceipt { bytes: 8, writes: 16 });
    assert!(
        super::super::model::now().duration_since(started) > std::time::Duration::from_millis(3),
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

/// A terminal that stops draining for far longer than any fixed window, with the write budget
/// already smaller than the stall, as a frame behind a starved reader.
fn session_behind_a_long_stall(
    then: Result<usize, TerminalIoError>,
) -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(1));
    for _ in 0..600 {
        io.queue_write_result(Ok(0));
    }
    io.queue_write_result(then);
    TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens")
}

#[test]
fn a_fixed_stall_window_gives_up_on_a_slow_reader() {
    let mut session = session_behind_a_long_stall(Ok(7));
    let policy = WritePolicy::new(8, 8).with_retry_deadline_ms(250);
    let error = session.write_frame_with_policy(b"abcdefgh", policy).expect_err("window elapsed");
    assert_eq!(error, SessionError::Io(TerminalIoError::WouldBlock));
}

#[test]
fn an_unbounded_stall_waits_for_a_slow_reader_and_delivers_the_frame() {
    let mut session = session_behind_a_long_stall(Ok(7));
    let policy = WritePolicy::new(8, 8).with_retry_deadline_ms(WritePolicy::UNBOUNDED_RETRY);
    let receipt = session
        .write_frame_with_policy(b"abcdefgh", policy)
        .expect("a slow reader applies backpressure, it does not fail the write");
    assert_eq!(receipt, WriteReceipt { bytes: 8, writes: 2 });
    session.close().expect("close after the frame drained");
}

#[test]
fn an_unbounded_stall_still_fails_when_the_terminal_breaks() {
    let mut session = session_behind_a_long_stall(Err(TerminalIoError::Failed));
    let policy = WritePolicy::new(8, 8).with_retry_deadline_ms(WritePolicy::UNBOUNDED_RETRY);
    let error = session.write_frame_with_policy(b"abcdefgh", policy).expect_err("terminal broke");
    assert_eq!(error, SessionError::Io(TerminalIoError::Failed));
}

#[test]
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
    let retry_started = super::super::model::now();
    let receipt = session
        .write_frame_with_policy(b"abcdef", policy)
        .expect("deadline policy retries the transient WouldBlock");
    assert_eq!(receipt, WriteReceipt { bytes: 6, writes: 2 });
    assert!(
        super::super::model::now().duration_since(retry_started)
            >= std::time::Duration::from_millis(1),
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
    let started = super::super::model::now();
    let receipt = session
        .write_frame_with_policy(b"abcdef", policy)
        .expect("a blocked write resumes once the output is writable");
    assert_eq!(receipt.bytes, 6);
    assert_eq!(session.io().output(), b"abcdef");
    assert_eq!(session.io().writable_waits(), 2, "one readiness wait per blocked attempt");
    assert_eq!(
        super::super::model::now().duration_since(started),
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

/// A mouse lease behind a stall far longer than the default setup window.
fn lease_behind_a_long_stall() -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
    let mut io = FakeTerminalIo::default();
    for _ in 0..2_500 {
        io.queue_write_result(Ok(0));
    }
    TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens")
}

#[test]
fn an_unbounded_setup_write_waits_out_a_stall_longer_than_the_default_window() {
    let mut session = lease_behind_a_long_stall();
    session.set_control_retry_deadline_ms(WritePolicy::UNBOUNDED_RETRY);
    session
        .acquire_mouse_mode_lease()
        .expect("a slow reader delays the lease, it does not fail it");
    assert!(session.mouse_tracking);
    session.close().expect("close after the lease drained");
}

#[test]
fn the_default_setup_window_gives_up_on_a_stall_longer_than_it() {
    let mut session = lease_behind_a_long_stall();
    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
}

#[test]
fn disposal_ends_a_setup_write_that_waits_for_a_stalled_terminal() {
    let mut session = lease_behind_a_long_stall();
    let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
    session.set_control_retry_deadline_ms(WritePolicy::UNBOUNDED_RETRY);
    session.set_control_cancel(cancel);
    assert_eq!(
        session.acquire_mouse_mode_lease(),
        Err(SessionError::Io(TerminalIoError::WouldBlock))
    );
}
