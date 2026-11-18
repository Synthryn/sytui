use super::*;

#[cfg(unix)]
#[test]
fn local_posix_child_output_enters_only_the_child_model() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
    options.command.args = vec![String::from("-c"), String::from("printf 'child\\n'")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    let snapshot = child.wait().expect("child PTY wait");
    assert_eq!(snapshot.state, ChildPtyState::Exited);
    assert_eq!(snapshot.exit, Some(ChildPtyExit { code: Some(0), signal: None }));
    assert!(!snapshot.child_active);
    assert!(!snapshot.reader_active);
    assert!(!snapshot.cleanup_pending);
    assert!(child.model().text().contains("child"));
    assert!(child.parser().is_empty());
}

#[cfg(unix)]
#[test]
fn local_nonzero_exit_is_failed_and_reaped() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
    options.command.args = vec![String::from("-c"), String::from("exit 7")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    let snapshot = child.wait().expect("child PTY wait");
    assert_eq!(snapshot.state, ChildPtyState::Failed);
    assert_eq!(snapshot.exit.map(|exit| exit.code), Some(Some(7)));
    assert!(
        matches!(snapshot.error, Some(ChildPtyError::ProcessExit(exit)) if exit.code == Some(7))
    );
    assert!(!snapshot.child_active);
    assert!(!snapshot.reader_active);
    assert!(!snapshot.cleanup_pending);
}

#[cfg(unix)]
#[test]
fn signal_exit_is_reported_as_a_child_failure() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
    options.command.args = vec![String::from("-c"), String::from("kill -TERM $$")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    let snapshot = child.wait().expect("child PTY wait");
    assert_eq!(snapshot.state, ChildPtyState::Failed);
    assert_eq!(snapshot.exit.map(|exit| exit.signal), Some(Some(15)));
    assert!(matches!(snapshot.error, Some(ChildPtyError::ProcessExit(_))));
    assert!(!snapshot.cleanup_pending);
}

#[cfg(unix)]
#[test]
fn cancel_closes_a_running_child_and_all_tasks() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
    options.command.args = vec![String::from("-c"), String::from("sleep 60")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    let snapshot = child.cancel().expect("cancel child PTY");
    assert_eq!(snapshot.state, ChildPtyState::Exited);
    assert_eq!(snapshot.stop_reason, Some(ChildPtyStopReason::Cancelled));
    assert!(snapshot.exit.is_some());
    assert!(!snapshot.child_active);
    assert!(!snapshot.reader_active);
    assert!(!snapshot.cleanup_pending);
    child.close().expect("close cancelled child PTY");
}

#[test]
fn first_task_spawn_failure_keeps_ineffectively_killed_process_owned() {
    let _serial = hold_test_construction_serial();
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process =
        FakeProcess::waiting_without_release(ChildPtyExit { code: None, signal: Some(9) }, true);
    let spawner = WouldBlockSpawner { process: process.clone() };
    let error = spawn_with_injected_task_failure(options, spawner, 1, &process);
    assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
    assert_eq!(process.kill_count(), 1);
    assert!(!process.reaped());

    process.release.store(true, Ordering::Release);
    for _ in 0..128 {
        if process.reaped() {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    assert!(process.reaped());
}

#[test]
fn second_task_spawn_failure_bounds_cleanup_without_dropping_the_waiter() {
    let _serial = hold_test_construction_serial();
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process =
        FakeProcess::waiting_without_release(ChildPtyExit { code: None, signal: Some(9) }, true);
    let spawner = WouldBlockSpawner { process: process.clone() };
    let error = spawn_with_injected_task_failure(options, spawner, 2, &process);
    assert_eq!(error, ChildPtyError::Cleanup("reader-task"));
    assert_eq!(process.kill_count(), 1);
    assert!(!process.reaped());

    process.release.store(true, Ordering::Release);
    for _ in 0..128 {
        if process.reaped() {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    assert!(process.reaped());
}

#[test]
fn cleanup_thread_spawn_failure_is_retried_and_reaped() {
    let _serial = hold_test_construction_serial();
    wait_for_pending_construction_cleanup(&[]);
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process =
        FakeProcess::waiting_without_release(ChildPtyExit { code: None, signal: Some(9) }, true);
    let spawner = WouldBlockSpawner { process: process.clone() };
    let error = spawn_with_injected_task_failures_current(options, spawner, 1, 1);
    assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
    assert_eq!(pending_construction_cleanup_len(), 1);
    assert!(!process.reaped());

    prune_pending_construction_cleanup();
    assert_eq!(pending_construction_cleanup_len(), 1);
    assert_eq!(process.kill_count(), 2);
    process.release.store(true, Ordering::Release);
    wait_for_pending_construction_cleanup(std::slice::from_ref(&process));
}

#[test]
fn successful_kill_reaps_construction_cleanup_without_registry_residue() {
    let _serial = hold_test_construction_serial();
    wait_for_pending_construction_cleanup(&[]);
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = WouldBlockSpawner { process: process.clone() };
    let error = spawn_with_injected_task_failures_current(options, spawner, 1, 0);
    assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
    assert!(process.reaped());
    assert_eq!(pending_construction_cleanup_len(), 0);
}

#[test]
fn construction_cleanup_registry_is_bounded_and_recovers_after_release() {
    let _serial = hold_test_construction_serial();
    wait_for_pending_construction_cleanup(&[]);
    let mut processes = Vec::new();
    for _ in 0..MAX_PENDING_CONSTRUCTION_CLEANUP {
        let process = FakeProcess::waiting_without_release(
            ChildPtyExit { code: None, signal: Some(9) },
            true,
        );
        let spawner = WouldBlockSpawner { process: process.clone() };
        let error = spawn_with_injected_task_failures_current(
            ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
            spawner,
            1,
            0,
        );
        assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
        processes.push(process);
    }
    assert_eq!(pending_construction_cleanup_len(), MAX_PENDING_CONSTRUCTION_CLEANUP);

    let probe = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let rejected = ChildPty::spawn_with(
        ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
        &WouldBlockSpawner { process: probe.clone() },
    );
    assert!(matches!(rejected, Err(ChildPtyError::Cleanup("construction-cleanup-capacity"))));
    assert_eq!(probe.kill_count(), 0);

    for process in &processes {
        process.release.store(true, Ordering::Release);
    }
    wait_for_pending_construction_cleanup(&processes);

    let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
    let spawner = FakeSpawner::new(Vec::new(), process);
    let mut child =
        ChildPty::spawn_with(ChildPtyOptions::new("fake", TerminalSize::new(12, 3)), &spawner)
            .expect("construction cleanup capacity should recover");
    assert_eq!(child.wait().expect("recovered child").state, ChildPtyState::Exited);
}

#[test]
fn concurrent_construction_does_not_wait_on_a_slow_spawner() {
    let _serial = hold_test_construction_serial();
    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let first_spawner = SlowSpawner {
        entered: Arc::clone(&entered),
        release: Arc::clone(&release),
        process: FakeProcess::new(ChildPtyExit { code: Some(0), signal: None }),
    };
    let (first_sender, first_receiver) = mpsc::channel();
    let first = thread::spawn(move || {
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
        let result = ChildPty::spawn_with(
            ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
            &first_spawner,
        )
        .and_then(|mut child| child.wait().map(|_| ()));
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the peer may already have exited; the outcome is asserted elsewhere"
        )]
        let _ = first_sender.send(result);
    });
    entered.wait();

    let (second_sender, second_receiver) = mpsc::channel();
    let second = thread::spawn(move || {
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
        let spawner = FakeSpawner::new(
            Vec::new(),
            FakeProcess::new(ChildPtyExit { code: Some(0), signal: None }),
        );
        let result =
            ChildPty::spawn_with(ChildPtyOptions::new("fake", TerminalSize::new(12, 3)), &spawner)
                .and_then(|mut child| child.wait().map(|_| ()));
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the peer may already have exited; the outcome is asserted elsewhere"
        )]
        let _ = second_sender.send(result);
    });
    let second_result = second_receiver
        .recv_timeout(Duration::from_millis(250))
        .expect("a slow spawner must not block another construction");
    second_result.unwrap();
    release.wait();
    first_receiver.recv_timeout(Duration::from_secs(1)).expect("slow construction result").unwrap();
    first.join().expect("slow construction thread");
    second.join().expect("concurrent construction thread");
}

#[test]
fn reentrant_spawner_can_construct_a_nested_child() {
    let _serial = hold_test_construction_serial();
    TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
    let nested_done = Arc::new(AtomicBool::new(false));
    let spawner = ReentrantSpawner {
        process: FakeProcess::new(ChildPtyExit { code: Some(0), signal: None }),
        nested_done: Arc::clone(&nested_done),
    };
    let result =
        ChildPty::spawn_with(ChildPtyOptions::new("fake", TerminalSize::new(12, 3)), &spawner)
            .and_then(|mut child| child.wait().map(|_| ()));
    TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(false));
    assert!(result.is_ok(), "reentrant construction failed: {result:?}");
    assert!(nested_done.load(Ordering::Acquire));
}

#[cfg(unix)]
#[test]
fn close_does_not_wait_for_a_detached_slave_holder() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
    options.command.args =
        vec![String::from("-c"), String::from("setsid sh -c 'sleep 1' & exit 0")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    for _ in 0..128 {
        child.poll().expect("poll detached child");
        if !child.snapshot().child_active {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    assert!(!child.snapshot().child_active);
    let snapshot = child.close().expect("close detached child");
    assert_eq!(snapshot.state, ChildPtyState::Closed);
    assert!(!snapshot.reader_active);
    assert!(!snapshot.cleanup_pending);
}
