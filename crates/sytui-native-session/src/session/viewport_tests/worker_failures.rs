use super::*;

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn output_desynchronization_cancels_queued_mouse_mode_command() {
    let render = RenderDelayHook::new();
    let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
    let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
        4,
        Arc::clone(&render),
        failure,
    );
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    render.entered.wait();

    let generation = mark_test_terminal_physical(&session);
    let completion = session
        .submit_mouse_mode_lease_command_handle(&NativeMouseModeLeaseCommand::Release(generation))
        .expect("mouse release queued");
    render.release.wait();

    let error = completion.wait_handle().expect_err("output failure cancels the command");
    assert_eq!(
        error.message(),
        "native terminal output is desynchronized; submit a full-frame recovery commit",
    );
    let state = session.state.lock().expect("session state");
    assert!(state.work.is_empty());
    assert_eq!(state.pending_work_bytes, 0);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn queued_mouse_mode_command_gets_worker_failure_when_prior_work_panics() {
    let (session, hook) =
        session_with_worker_panic(WorkerOperationKind::Commit, WorkerPanicPoint::BeforePublication);
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();

    let generation = mark_test_terminal_physical(&session);
    let completion = session
        .submit_mouse_mode_lease_command_handle(&NativeMouseModeLeaseCommand::Release(generation))
        .expect("mouse release queued behind commit");
    hook.release.wait();

    let error = completion.wait_handle().expect_err("worker panic cancels queued command");
    assert_eq!(error.message(), "native session worker panicked");
    let state = session.state.lock().expect("session state");
    assert!(state.work.is_empty());
    assert_eq!(state.pending_work_bytes, 0);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn in_flight_mouse_mode_panic_releases_queue_accounting_and_fails_ack() {
    let (session, hook) = session_with_worker_panic(
        WorkerOperationKind::MouseModeLease,
        WorkerPanicPoint::BeforePublication,
    );
    let generation = mark_test_terminal_physical(&session);
    let completion = session
        .submit_mouse_mode_lease_command_handle(&NativeMouseModeLeaseCommand::Release(generation))
        .expect("mouse release queued");
    hook.entered.wait();
    hook.release.wait();

    let error = completion.wait_handle().expect_err("worker panic prevents success ack");
    assert_eq!(error.message(), "native session worker panicked");
    let state = session.state.lock().expect("session state");
    assert_eq!(state.pending_work_bytes, 0);
    assert_eq!(state.in_flight, 0);
    assert!(state.in_flight_work.is_none());
}

#[test]
fn out_of_order_recovery_waits_for_older_resize_and_input_execution() {
    let hook = RenderDelayHook::new();
    let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
    let session =
        NativeSession::with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&hook),
            failure,
        );
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();
    session.resize_handle(40, 10).expect("queued resize");
    assert_eq!(session.feed_input_handle(b"x").expect("queued input"), 1);
    hook.release.wait();

    assert!(
        crate::test_wait::wait_until(|| session
            .pending_ready_events_handle()
            .expect("failure query")
            > 0),
        "native worker did not publish the output failure"
    );
    let error = session.drain_events_handle(1).expect_err("output failure");
    assert_eq!(error.kind(), crate::BindingErrorKind::InvalidState);
    assert_eq!(
        session.output_recovery_transaction_handle().expect("recovery transaction"),
        Some(String::from("1"))
    );

    hook.armed.store(true, Ordering::Release);
    let mut recovery = context(2);
    recovery.columns = 40;
    recovery.rows = 10;
    recovery.full_frame = Some(true);
    recovery.recovery_of_transaction = Some(String::from("1"));
    session.commit_with_context_handle(&root_batch(2), recovery).expect("recovery accepted");
    hook.entered.wait();

    assert_eq!(session.state.lock().expect("session state").work.len(), 2);
    hook.release.wait();

    let recovery_settled = crate::test_wait::wait_until(|| {
        session.pending_ready_input_events_handle().expect("input query") >= 2
            && session.pending_ready_events_handle().expect("recovery query") > 0
    });
    assert!(recovery_settled, "recovery completions did not settle");
    assert_eq!(session.drain_events_handle(1).expect("recovery completion").len(), 1);
    assert_eq!(
        session
            .drain_input_events_with_provenance_handle(2)
            .expect("input completions")
            .admissions
            .len(),
        2
    );
}

#[test]
fn synchronous_completion_wait_observes_the_exact_worker_transaction() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    session
        .commit_with_context_handle(&long_child_batch(2), context(2))
        .expect("second commit accepted");

    hook.entered.wait();
    let release = Arc::clone(&hook.release);
    let releaser = std::thread::spawn(move || {
        release.wait();
    });

    assert!(session.wait_for_commit_handle("2").expect("completion wait should succeed"));
    releaser.join().expect("completion release should join");
    let events = session.drain_events_handle(2).expect("completion drain");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].transaction, "1");
    assert_eq!(events[1].transaction, "2");
}
