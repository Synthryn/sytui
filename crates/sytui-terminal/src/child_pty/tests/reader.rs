use super::*;

#[test]
fn reader_control_interrupts_a_read_blocked_inside_the_reader() {
    let (mut cancelled, entered, release, cancelled_process) = blocked_child();
    entered.wait();
    let cancelled_snapshot =
        bounded_cleanup(&release, move || cancelled.cancel()).expect("cancel blocked child");
    assert!(!cancelled_snapshot.cleanup_pending);
    assert!(!cancelled_snapshot.reader_active);
    assert!(!cancelled_snapshot.child_active);
    assert_eq!(cancelled_process.kill_count(), 1);
    assert!(cancelled_process.reaped());

    let (mut closed, entered, release, closed_process) = blocked_child();
    entered.wait();
    let closed_snapshot =
        bounded_cleanup(&release, move || closed.close()).expect("close blocked child");
    assert_eq!(closed_snapshot.state, ChildPtyState::Closed);
    assert!(!closed_snapshot.cleanup_pending);
    assert!(!closed_snapshot.reader_active);
    assert!(!closed_snapshot.child_active);
    assert_eq!(closed_process.kill_count(), 1);
    assert!(closed_process.reaped());

    let (dropped, entered, release, dropped_process) = blocked_child();
    entered.wait();
    bounded_cleanup(&release, move || drop(dropped));
    assert_eq!(dropped_process.kill_count(), 1);
    assert!(dropped_process.reaped());
}

#[test]
fn injected_output_is_incrementally_parsed_and_bounded() {
    let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    options.limits =
        ChildPtyLimits { max_output_bytes: 32, max_buffered_output_bytes: 16, max_read_bytes: 8 };
    let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let spawner = FakeSpawner::new(b"hi\n".to_vec(), process.clone());
    let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    let snapshot = child.wait().expect("fake PTY wait");
    assert_eq!(snapshot.state, ChildPtyState::Exited);
    assert_eq!(child.model().text_at(0, 0), Some("h"));
    assert_eq!(child.model().text_at(0, 1), Some("i"));
    assert_eq!(process.kill_count(), 0);
}

#[test]
fn reader_backpressure_stays_bounded_until_owner_drains_or_cancels() {
    let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    options.limits =
        ChildPtyLimits { max_output_bytes: 128, max_buffered_output_bytes: 10, max_read_bytes: 6 };
    let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let spawner = FakeSpawner::new(vec![b'x'; 64], process.clone());
    let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    for _ in 0..256 {
        if child.snapshot().backpressured {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    let pending = child.snapshot();
    assert!(pending.backpressured);
    assert!(pending.buffered_output_bytes <= 10);
    let cancelled = child.cancel().expect("cancel backpressured child");
    assert!(!cancelled.cleanup_pending);
    assert!(!cancelled.reader_active);
    assert!(!cancelled.child_active);
    assert_eq!(cancelled.buffered_output_bytes, 0);
    assert_eq!(process.kill_count(), 1);
}

#[test]
fn cancellation_wakes_a_nonblocking_reader_even_when_kill_fails() {
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, true);
    let spawner = WouldBlockSpawner { process };
    let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    let error = child.cancel().expect_err("kill failure");
    assert!(matches!(error, ChildPtyError::Kill(io::ErrorKind::PermissionDenied)));
    let snapshot = child.snapshot();
    assert_eq!(snapshot.state, ChildPtyState::Failed);
    assert!(!snapshot.reader_active);
    assert!(!snapshot.child_active);
    assert!(!snapshot.cleanup_pending);
    assert_eq!(snapshot.exit, Some(ChildPtyExit { code: None, signal: Some(9) }));
}

#[test]
fn kill_failure_returns_boundedly_and_later_reaps_the_waiter() {
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process =
        FakeProcess::waiting_without_release(ChildPtyExit { code: None, signal: Some(9) }, true);
    let release = Arc::clone(&process.release);
    let spawner = WouldBlockSpawner { process };
    let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    let error = child.cancel().expect_err("kill failure");
    assert!(matches!(error, ChildPtyError::Kill(io::ErrorKind::PermissionDenied)));
    assert!(child.snapshot().cleanup_pending);
    assert!(child.snapshot().child_active);
    release.store(true, Ordering::Release);
    for _ in 0..64 {
        child.poll().expect("reap pending waiter");
        if !child.snapshot().cleanup_pending {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    assert!(!child.snapshot().cleanup_pending);
    assert!(!child.snapshot().child_active);
    assert_eq!(child.snapshot().exit, Some(ChildPtyExit { code: None, signal: Some(9) }));
}

#[test]
fn producer_consumer_races_never_exceed_a_nondivisible_byte_budget() {
    let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    options.limits = ChildPtyLimits {
        max_output_bytes: 2_048,
        max_buffered_output_bytes: 10,
        max_read_bytes: 6,
    };
    let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let spawner = FakeSpawner::new(vec![b'x'; 1_024], process);
    let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    for _ in 0..512 {
        assert!(child.snapshot().buffered_output_bytes <= 10);
        let progress = child.poll().expect("poll output");
        assert!(child.snapshot().buffered_output_bytes <= 10);
        if !child.snapshot().cleanup_pending {
            assert_eq!(progress.state, ChildPtyState::Exited);
            break;
        }
        thread::yield_now();
    }
    let snapshot = child.wait().expect("fake PTY wait");
    assert_eq!(snapshot.state, ChildPtyState::Exited);
    assert_eq!(snapshot.buffered_output_bytes, 0);
}

#[test]
fn output_limit_failure_releases_reader_and_waiter() {
    let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    options.limits =
        ChildPtyLimits { max_output_bytes: 8, max_buffered_output_bytes: 8, max_read_bytes: 4 };
    let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let spawner = FakeSpawner::new(vec![b'x'; 12], process);
    let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    let error = child.wait().expect_err("output limit");
    assert!(matches!(error, ChildPtyError::OutputLimit { .. }));
    assert_eq!(child.snapshot().state, ChildPtyState::Failed);
    assert!(!child.snapshot().cleanup_pending);
}

#[test]
fn dropping_an_active_owner_requests_child_cleanup() {
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let spawner = FakeSpawner::new(Vec::new(), process.clone());
    let child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
    drop(child);
    assert_eq!(process.kill_count(), 1);
}

#[test]
fn unsupported_platform_error_names_the_platform_and_capability() {
    let error = ChildPtyError::UnsupportedPlatform { platform: "windows", capability: "ConPTY" };
    assert_eq!(error.to_string(), "child PTY is unsupported on windows: ConPTY unavailable");
}
