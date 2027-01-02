use super::{prelude::*, support::*};

#[test]
fn disposal_cancels_input_output_and_rejects_late_native_work() {
    let session = NativeSession::with_event_limit(3);
    session.commit_handle(&root_batch(1)).expect("commit accepted");
    session.feed_input_handle(b"x").expect("input accepted");
    session.dispose_handle().expect("dispose");

    assert_eq!(session.wake_count_handle(), 0);
    session.commit_handle(&batch(2)).unwrap_err();
    session.feed_input_handle(b"y").unwrap_err();
    session.drain_output_handle(10).unwrap_err();
}

#[test]
fn deferred_execution_preserves_admission_order() {
    let session = NativeSession::with_event_limit(3);

    session.commit_handle(&root_batch(1)).expect("root accepted");
    session.commit_handle(&child_batch(2)).expect("child accepted");
    wait_for_ready_events_count(&session, 2);
    let events = session.drain_events_handle(2).expect("ordered drain");

    assert_eq!(
        events.iter().map(|event| event.transaction.as_str()).collect::<Vec<_>>(),
        ["1", "2"]
    );
    assert_eq!(events[0].node_count, 1);
    assert_eq!(events[1].node_count, 2);
}

#[test]
fn failed_execution_keeps_later_admitted_work_draining() {
    let session = NativeSession::with_event_limit(2);

    session.commit_handle(&invalid_batch(1)).expect("invalid engine batch admitted");
    session.commit_handle(&root_batch(2)).expect("valid batch admitted");

    wait_for_ready_events(&session);
    let error = session.drain_events_handle(1).expect_err("invalid batch fails during execution");
    assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
    assert!(
        !session
            .failed_commit_requires_recovery_handle()
            .expect("execution failure does not require output recovery")
    );
    assert_eq!(
        session.failed_commit_transaction_handle().expect("failed execution transaction witness"),
        Some(String::from("1"))
    );
    assert_eq!(session.pending_events_handle().expect("remaining queue"), 1);

    let events = drain_ready_events(&session, 1);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].transaction, "2");
    assert_eq!(events[0].node_count, 1);
    assert_eq!(session.pending_events_handle().expect("empty queue"), 0);
}

#[test]
fn multi_event_drain_preserves_completion_order_when_later_execution_fails() {
    let session = NativeSession::with_event_limit(2);

    session.commit_handle(&root_batch(1)).expect("valid batch admitted");
    session.commit_handle(&invalid_after_root_batch(2)).expect("invalid engine batch admitted");

    wait_for_ready_events_count(&session, 2);
    let events =
        session.drain_events_handle(2).expect("successful completion drains before a later error");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].transaction, "1");
    assert_eq!(session.pending_events_handle().expect("later error remains queued"), 1);
    assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(1));

    assert_eq!(
        session.drain_events_handle(1).expect_err("invalid batch still fails").kind(),
        BindingErrorKind::InvalidInput
    );
    assert_eq!(session.pending_ready_events_handle().expect("error is consumed once"), 0);
}

#[test]
fn bounded_queue_rejects_before_engine_mutation() {
    let session = NativeSession::with_event_limit(1);

    session.commit_handle(&batch(1)).expect("first commit accepted");
    let error = session.commit_handle(&batch(2)).expect_err("full queue rejects");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(drain_ready_events(&session, 1).len(), 1);
    session.commit_handle(&batch(2)).unwrap();
}

#[test]
fn stalled_output_backpressures_on_record_count_and_resumes_fifo() {
    let session = NativeSession::with_event_limit(3);
    session.state.lock().expect("state lock").maximum_output_records = 2;

    for (transaction, bytes) in
        [(1, interactive_root_batch(1)), (2, set_child_text_batch(2, "frame two"))]
    {
        session.commit_handle(&bytes).expect("commit accepted");
        let event = drain_ready_events(&session, 1);
        assert_eq!(event[0].transaction, transaction.to_string());
    }

    session.commit_handle(&set_child_text_batch(3, "frame three")).expect("commit accepted");
    wait_for_output_capacity_backpressure(&session);
    {
        let state = session.state.lock().expect("state lock");
        assert_eq!(state.output.len(), 2);
        assert!(state.pending_output_bytes() <= state.maximum_output);
        assert!(state.output_capacity_waiting);
        assert!(state.completed.is_empty());
    };
    assert_eq!(session.pending_ready_events_handle().expect("ready events"), 0);

    let first = session
        .drain_output_with_provenance_handle(u32::MAX)
        .expect("first output drain")
        .expect("first output record");
    assert_eq!(first.transaction, "1");
    assert_eq!(first.offset, 0);
    assert_ne!(first.bytes, [] as [u8; 0]);
    assert_eq!(first.total as usize, first.bytes.len());

    let event = drain_ready_events(&session, 1);
    assert_eq!(event[0].transaction, "3");
    for transaction in ["2", "3"] {
        let output = session
            .drain_output_with_provenance_handle(u32::MAX)
            .expect("FIFO output drain")
            .expect("queued output record");
        assert_eq!(output.transaction, transaction);
        assert_eq!(output.offset, 0);
        assert_ne!(output.bytes, [] as [u8; 0]);
        assert_eq!(output.total as usize, output.bytes.len());
    }
    assert_eq!(session.pending_output_handle().expect("empty output queue"), 0);
    session.dispose_handle().expect("dispose");
}

#[test]
fn concurrent_admissions_are_serialized_and_bounded() {
    let render_hook = crate::RenderDelayHook::new();
    let session =
        Arc::new(NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&render_hook)));
    session.commit_handle(&batch(1)).expect("initial commit accepted");
    render_hook.entered.wait();

    let start = Arc::new(Barrier::new(9));
    let outcomes = Arc::new(Mutex::new(Vec::new()));
    let mut workers = Vec::new();
    for transaction in 2..=9 {
        let session = Arc::clone(&session);
        let start = Arc::clone(&start);
        let outcomes = Arc::clone(&outcomes);
        workers.push(std::thread::spawn(move || {
            start.wait();
            let outcome = session
                .commit_handle(&batch(transaction))
                .map(|acknowledgement| acknowledgement.transaction)
                .map_err(|error| error.kind());
            outcomes.lock().expect("outcome lock").push(outcome);
        }));
    }
    start.wait();
    for worker in workers {
        worker.join().expect("admission worker does not panic");
    }

    let outcomes = outcomes.lock().expect("outcomes lock").clone();
    let accepted =
        outcomes.iter().filter_map(|result| result.as_ref().ok()).cloned().collect::<Vec<_>>();
    assert_eq!(accepted.len(), 3);
    assert!(
        outcomes
            .iter()
            .filter_map(|result| result.as_ref().err())
            .all(|kind| *kind == BindingErrorKind::InvalidState)
    );

    render_hook.release.wait();
    wait_for_ready_events_count(&session, accepted.len() + 1);
    let mut events = Vec::new();
    let mut canceled = Vec::new();
    for _ in 0..=accepted.len() {
        wait_for_ready_events(&session);
        match session.drain_events_handle(1) {
            Ok(mut completed) => events.append(&mut completed),
            Err(error) => {
                assert_eq!(error.kind(), BindingErrorKind::InvalidState);
                canceled.push(
                    session
                        .failed_commit_transaction_handle()
                        .expect("canceled transaction witness")
                        .expect("canceled commit transaction"),
                );
            }
        }
    }
    assert_eq!(events[0].transaction, "1");
    let mut completed =
        events.iter().skip(1).map(|event| event.transaction.clone()).collect::<Vec<_>>();
    completed.extend(canceled);
    let mut expected = accepted;
    expected.sort_unstable();
    completed.sort_unstable();
    assert_eq!(completed, expected);
}

#[test]
fn default_queue_capacity_matches_protocol_limit() {
    let session = NativeSession::new_headless_handle();

    for transaction in 1..=u64::from(MAX_PENDING_COMMITS) {
        session.commit_handle(&batch(transaction)).expect("protocol limit is admitted");
    }
    let error = session
        .commit_handle(&batch(u64::from(MAX_PENDING_COMMITS) + 1))
        .expect_err("commits beyond the protocol limit are rejected");

    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        session.pending_events_handle().expect("pending events"),
        usize::from(MAX_PENDING_COMMITS)
    );
}

#[test]
fn pending_work_byte_budget_rejects_stalled_large_input_before_count_limit() {
    let render_hook = crate::RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(
        usize::from(MAX_PENDING_COMMITS),
        Arc::clone(&render_hook),
    );
    session.commit_handle(&batch(1)).expect("initial commit accepted");
    render_hook.entered.wait();

    let payload = vec![b'x'; 60_000];
    let mut input = Vec::with_capacity(payload.len() + 12);
    input.extend_from_slice(b"\x1b[200~");
    input.extend_from_slice(&payload);
    input.extend_from_slice(b"\x1b[201~");

    let mut accepted = 0usize;
    let error = loop {
        match session.feed_input_handle(&input) {
            Ok(count) => {
                assert_eq!(count, 1);
                accepted = accepted.saturating_add(1);
                assert!(accepted < usize::from(MAX_PENDING_COMMITS));
            }
            Err(error) => break error,
        }
    };
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("pending work"));
    assert!(accepted > 0);
    assert!(accepted < usize::from(MAX_PENDING_COMMITS));
    assert_eq!(session.pending_input_events_handle().expect("pending input count"), accepted);

    render_hook.release.wait();
    let drained = drain_ready_input(
        &session,
        u32::try_from(accepted).expect("accepted input count fits Node-API range"),
    );
    assert_eq!(drained.events.len(), accepted);
    assert_eq!(session.pending_input_events_handle().expect("input budget released"), 0);
    assert_eq!(session.feed_input_handle(&input).expect("released input budget"), 1);
}

#[test]
fn rejected_paste_completion_keeps_the_parser_snapshot_unmodified() {
    let render_hook = crate::RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(1, Arc::clone(&render_hook));
    session.commit_handle(&batch(1)).expect("queue capacity occupied");
    render_hook.entered.wait();

    assert_eq!(session.feed_input_handle(b"\x1b[200~draft").expect("partial paste"), 0);
    let error =
        session.feed_input_handle(b"\x1b[201~").expect_err("full queue rejects complete paste");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);

    render_hook.release.wait();
    wait_for_ready_events_count(&session, 1);
    session.drain_events_handle(1).expect("release queue capacity");
    assert_eq!(session.feed_input_handle(b"\x1b[201~").expect("retry paste completion"), 1);

    let drain = drain_ready_input(&session, 1);
    assert_eq!(drain.events[0].kind, "paste");
    assert_eq!(drain.events[0].text.as_deref(), Some("draft"));
}

#[test]
fn pending_work_byte_budget_rejects_oversized_commit_context_without_admission() {
    let session = NativeSession::new_headless_handle();
    let context = crate::NativeCommitContext {
        frame: Some("x".repeat(crate::session::DEFAULT_PENDING_WORK_BYTES + 1)),
        ..commit_context("0", "0", 80, 24)
    };

    // A non-empty queue: a lone oversized item is admitted, so refusal needs queued work.
    session.state.lock().assert_value("state").pending_work_bytes = 1;
    let error = session
        .commit_with_context_handle(&batch(1), context)
        .expect_err("oversized context must fail closed");
    session.state.lock().assert_value("state").pending_work_bytes = 0;
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("pending work"));
    assert_eq!(session.pending_events_handle().expect("no context admission"), 0);
}

#[test]
fn a_lone_oversized_commit_is_admitted_and_drains_to_zero() {
    let session = NativeSession::new_headless_handle();
    let context = crate::NativeCommitContext {
        frame: Some("x".repeat(crate::session::DEFAULT_PENDING_WORK_BYTES + 1)),
        ..commit_context("1", "1", 80, 24)
    };

    session
        .commit_with_context_handle(&root_batch(1), context)
        .expect("a lone oversized item is admitted");
    wait_for_ready_events(&session);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the outcome is asserted separately; this only drains pending state"
    )]
    let _ = session.drain_events_handle(1);
    assert!(
        crate::test_wait::wait_until(|| {
            let state = session.state.lock().assert_value("state");
            state.work.is_empty() && state.in_flight == 0 && state.pending_work_bytes == 0
        }),
        "the oversized commit must release every admitted byte once drained"
    );
}

#[test]
fn permanent_resident_refusal_is_distinct_from_the_drainable_queue_refusal() {
    let session = NativeSession::new_headless_handle();
    {
        let mut state = session.state.lock().assert_value("state");
        state.rich_presented_bytes = state.maximum_resident_work_bytes;
    };
    // Hosts retry the drainable refusal and fail fast on the resident one, so the texts differ.
    let error = session.feed_input_handle(b"x").expect_err("resident limit refuses input");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("exceeds shared resident limit"), "{}", error.message());
    assert!(!error.message().contains("queue is full"));
    assert_eq!(session.pending_input_events_handle().expect("nothing admitted"), 0);

    {
        let mut state = session.state.lock().assert_value("state");
        state.rich_presented_bytes = 0;
        state.pending_work_bytes = state.maximum_pending_work_bytes;
    };
    let error = session.feed_input_handle(b"x").expect_err("full queue refuses input");
    session.state.lock().assert_value("state").pending_work_bytes = 0;
    assert!(error.message().contains("queue is full"), "{}", error.message());
    assert!(!error.message().contains("resident limit"));
}

#[test]
fn an_event_count_overflow_is_the_drainable_refusal_and_later_wheel_input_is_admitted() {
    let session = NativeSession::with_event_limit(4);
    let replies: Vec<u8> = b"\x1b_Gi=48,p=25;OK\x1b\\".repeat(4);
    assert_eq!(session.feed_input_handle(&replies).expect("burst fills the queue"), 4);

    // The host retries only what carries the drainable text; a differently worded refusal is
    // a hard error, so the 12-byte wheel report that follows would be dropped.
    let wheel = b"\x1b[<65;90;25M";
    let error = session.feed_input_handle(wheel).expect_err("full queue refuses the wheel report");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains(crate::messages::QUEUE_FULL_REFUSAL), "{}", error.message());
    assert_eq!(session.pending_input_events_handle().expect("refusal admitted nothing"), 4);

    drain_ready_input(&session, 4);
    assert_eq!(session.feed_input_handle(wheel).expect("wheel admitted after the drain"), 1);
    let drain = drain_ready_input(&session, 1);
    assert_eq!(drain.events[0].kind, "mouse");
}

#[test]
fn control_signals_are_admitted_past_the_queue_byte_bound() {
    let session = NativeSession::new_headless_handle();
    {
        let mut state = session.state.lock().assert_value("state");
        state.pending_work_bytes = state.maximum_pending_work_bytes + 1;
    };
    let error = session.signal_handle("suspend").expect_err("ordinary input is refused");
    assert!(error.message().contains("queue is full"), "{}", error.message());
    for signal in ["interrupt", "terminate", "quit", "hangup"] {
        assert_eq!(session.signal_handle(signal).expect("control signal admitted").count, 1);
    }
    assert!(
        crate::test_wait::wait_until(|| session
            .pending_input_events_handle()
            .is_ok_and(|n| n == 4)),
        "admitted control signals must reach the input queue"
    );
}

/// States of so many nodes that they alone are more than the queue takes.
fn many_style_states() -> Vec<crate::NativeStyleStateEvidence> {
    (1..=8_192)
        .map(|node| crate::NativeStyleStateEvidence {
            node: node.to_string(),
            generation: String::from("1"),
            hover: None,
            focus: None,
            focus_visible: None,
            focus_within: None,
            active: None,
            selected: None,
            disabled: None,
            checked: None,
            expanded: None,
            aria: None,
            groups: None,
            peers: None,
            container: None,
            dir: None,
            data_states: Some(vec![crate::NativeStyleDataState {
                key: String::from("k"),
                value: String::from("v"),
            }]),
        })
        .collect()
}

#[test]
fn a_waiting_key_leaves_room_for_the_next_commit_of_a_large_page() {
    let session = NativeSession::new_headless_handle();
    let delta = |serial: u64, base: Option<u64>| {
        Some(crate::NativeCommitContextDelta {
            serial: serial.to_string(),
            base_serial: base.map(|base| base.to_string()),
            removed_target_bindings: None,
            removed_style_states: None,
        })
    };
    let whole = crate::NativeCommitContext {
        style_states: Some(many_style_states()),
        target_bindings: Some(Vec::new()),
        delta: delta(1, None),
        ..commit_context("1", "1", 80, 24)
    };
    session.commit_with_context_handle(&root_batch(1), whole).expect("the page");
    drain_ready_events(&session, 1);

    // Nobody takes the key, so it waits with the context it arrived in.
    assert_eq!(session.feed_input_handle(b"x").expect("key"), 1);
    let next = crate::NativeCommitContext {
        style_states: Some(Vec::new()),
        target_bindings: Some(Vec::new()),
        delta: delta(2, Some(1)),
        ..commit_context("2", "1", 80, 24)
    };
    session.commit_with_context_handle(&child_batch(2), next).expect("the page is there already");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    assert_eq!(drain_ready_input(&session, 1).events.len(), 1);
}

#[test]
fn pending_work_byte_budget_rejects_many_sparse_style_state_maps() {
    let session = NativeSession::new_headless_handle();
    let context = crate::NativeCommitContext {
        style_states: Some(many_style_states()),
        ..commit_context("0", "0", 80, 24)
    };

    session.state.lock().assert_value("state").pending_work_bytes = 1;
    let error = session
        .commit_with_context_handle(&batch(1), context)
        .expect_err("sparse style-state maps must fail closed before admission");
    session.state.lock().assert_value("state").pending_work_bytes = 0;
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("pending work"));
    assert_eq!(session.pending_events_handle().expect("no style-state admission"), 0);
}

#[test]
fn pending_work_byte_budget_rejects_maximum_batches_before_count_limit() {
    let render_hook = crate::RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(
        usize::from(MAX_PENDING_COMMITS),
        Arc::clone(&render_hook),
    );
    session.commit_handle(&batch(1)).expect("initial commit accepted");
    render_hook.entered.wait();

    let large_batch = |transaction| {
        let source = bounded_text(&"x".repeat(60_000));
        let mut operations = vec![Mutation::SetStyleClasses { handle: handle(1), source }];
        operations.extend((0..3_500).map(|_| Mutation::Delete { handle: handle(1) }));
        wire(transaction, operations)
    };

    let mut accepted = 0usize;
    let error = loop {
        match session.commit_handle(&large_batch(accepted as u64 + 2)) {
            Ok(_) => {
                accepted = accepted.saturating_add(1);
                assert!(accepted < usize::from(MAX_PENDING_COMMITS));
            }
            Err(error) => break error,
        }
    };
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("pending work"));
    assert!(accepted > 0);
    assert!(accepted < usize::from(MAX_PENDING_COMMITS));

    render_hook.release.wait();
}

#[test]
fn disposal_releases_queued_events_and_wake_state() {
    let session = NativeSession::with_event_limit(2);
    session.commit_handle(&batch(1)).expect("commit accepted");
    assert_eq!(session.pending_events_handle().expect("pending events"), 1);
    assert_eq!(session.wake_count_handle(), 1);

    session.dispose_handle().expect("dispose");
    assert_eq!(session.wake_count_handle(), 0);
    assert_eq!(
        session.pending_events_handle().expect_err("disposed pending query"),
        BindingError::invalid_state("native session is already disposed")
    );
}

#[test]
fn disposal_retries_after_a_referenced_wake_handler_is_released() {
    let session = NativeSession::with_event_limit(2);
    session.replace_test_wake_handler(Arc::new(AtomicU64::new(0))).expect("wake handler installs");
    let retained = session
        .wake_handler
        .lock()
        .expect("wake handler lock")
        .as_ref()
        .cloned()
        .expect("wake handler retained");

    let error =
        session.dispose_handle().expect_err("referenced wake handler defers disposal completion");
    assert_eq!(error.kind(), BindingErrorKind::Internal);
    assert!(!session.is_disposed_handle().expect("cleanup is not complete"));

    drop(retained);
    session.dispose_handle().expect("disposal retries after the handler reference is released");
    assert!(session.wake_handler.lock().expect("wake handler lock").is_none());
    session.dispose_handle().expect("completed disposal is a no-op");
}

fn blocked_dispatch_hook() -> Arc<crate::WakeDispatchHook> {
    Arc::new(crate::WakeDispatchHook {
        armed: AtomicBool::new(true),
        entered: Arc::new(Barrier::new(2)),
        release: Arc::new(Barrier::new(2)),
        worker_panic: None,
    })
}

#[test]
fn commit_admission_serializes_with_wake_handler_replacement() {
    let hook = blocked_dispatch_hook();
    let session = Arc::new(NativeSession::with_event_limit_and_wake_hook(2, Arc::clone(&hook)));
    let old_wake_count = Arc::new(AtomicU64::new(0));
    session
        .replace_test_wake_handler(Arc::clone(&old_wake_count))
        .expect("initial wake handler installs");
    drop(old_wake_count);

    let commit_session = Arc::clone(&session);
    let commit = std::thread::spawn(move || commit_session.commit_handle(&batch(1)));
    hook.entered.wait();

    let replacement_started = Arc::new(Barrier::new(2));
    let replacement_session = Arc::clone(&session);
    let replacement_wake_count = Arc::new(AtomicU64::new(0));
    let replacement_wake_count_for_thread = Arc::clone(&replacement_wake_count);
    let replacement_started_for_thread = Arc::clone(&replacement_started);
    let replacement = std::thread::spawn(move || {
        replacement_started_for_thread.wait();
        replacement_session.replace_test_wake_handler(replacement_wake_count_for_thread)
    });
    replacement_started.wait();

    hook.release.wait();
    let acknowledgement =
        commit.join().expect("commit thread does not panic").expect("commit succeeds");
    assert!(acknowledgement.accepted);
    assert!(acknowledgement.woke);
    replacement
        .join()
        .expect("replacement thread does not panic")
        .expect("replacement succeeds after admission");
    wait_for_wake_count(&replacement_wake_count, 1);
    assert_eq!(session.pending_events_handle().expect("pending event"), 1);
    assert_eq!(session.wake_count_handle(), 1);
    assert_eq!(replacement_wake_count.load(Ordering::Acquire), 1);

    drop(replacement_wake_count);
    session.dispose_handle().expect("cleanup succeeds");
    assert!(session.is_disposed_handle().expect("cleanup completed"));
    assert_eq!(session.wake_count_handle(), 0);
}

#[test]
fn commit_admission_serializes_with_disposal_cleanup() {
    let hook = blocked_dispatch_hook();
    let session = Arc::new(NativeSession::with_event_limit_and_wake_hook(2, Arc::clone(&hook)));
    let wake_count = Arc::new(AtomicU64::new(0));
    session.replace_test_wake_handler(wake_count).expect("wake handler installs");

    let commit_session = Arc::clone(&session);
    let commit = std::thread::spawn(move || commit_session.commit_handle(&batch(1)));
    hook.entered.wait();

    let dispose_started = Arc::new(Barrier::new(2));
    let dispose_session = Arc::clone(&session);
    let dispose_started_for_thread = Arc::clone(&dispose_started);
    let dispose = std::thread::spawn(move || {
        dispose_started_for_thread.wait();
        dispose_session.dispose_handle()
    });
    dispose_started.wait();

    hook.release.wait();
    let acknowledgement =
        commit.join().expect("commit thread does not panic").expect("commit succeeds");
    assert!(acknowledgement.accepted);
    assert!(acknowledgement.woke);
    dispose
        .join()
        .expect("dispose thread does not panic")
        .expect("dispose succeeds after admission");
    assert!(session.is_disposed_handle().expect("cleanup completed"));
    assert_eq!(session.wake_count_handle(), 0);
    assert_eq!(
        session.pending_events_handle().expect_err("disposed queue is inaccessible").kind(),
        BindingErrorKind::InvalidState
    );
}

#[test]
fn a_disposal_with_a_short_wait_gives_up_while_the_worker_is_busy() {
    let hook = crate::RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_handle(&root_batch(1)).expect("commit accepted");
    hook.entered.wait();
    // The whole shutdown time is too long for a deadline here, so waiting for it would panic.
    let error = crate::session::with_test_shutdown_timeout(std::time::Duration::MAX, || {
        session.dispose_within_handle(std::time::Duration::ZERO)
    })
    .expect_err("the worker still renders");
    assert_eq!(error.message(), crate::messages::INCOMPLETE_DISPOSAL);
    assert!(!session.is_disposed_handle().expect("disposal state"));

    hook.release.wait();
    dispose_with_retry(&session);
    assert!(session.is_disposed_handle().expect("disposal state"));
}

#[test]
fn bounded_commit_close_corpus_has_no_late_wake_or_panic() {
    for transaction in 1..=32 {
        let session = Arc::new(NativeSession::with_event_limit(2));
        let barrier = Arc::new(Barrier::new(2));
        let writer = Arc::clone(&session);
        let ready = Arc::clone(&barrier);
        let bytes = batch(transaction);
        let join = std::thread::spawn(move || {
            ready.wait();
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the commit races disposal, so either outcome is valid"
            )]
            let _ = writer.commit_handle(&bytes);
        });

        barrier.wait();
        dispose_with_retry(&session);
        join.join().expect("commit/close worker does not panic");
        assert!(session.is_disposed_handle().expect("disposed state"));
        assert_eq!(session.wake_count_handle(), 0);
    }
}

#[test]
fn bounded_commit_drain_handler_replacement_dispose_corpus_has_no_panics() {
    for sequence in 0..3_125 {
        let result = catch_unwind(AssertUnwindSafe(|| {
            // Each interleaving disposes a healthy session; a loaded machine can
            // deschedule its worker past the 100 ms production shutdown bound.
            crate::session::with_test_shutdown_timeout(crate::test_wait::WORKER_WAIT, || {
                run_bounded_interleaving(sequence);
            });
        }));
        assert!(result.is_ok(), "interleaving {sequence} panicked");
    }
}

#[test]
fn a_host_that_does_not_drain_is_woken_once_for_all_outcomes() {
    const OUTCOMES: usize = 40;
    let session = NativeSession::with_event_limit(64);
    let wake_count = Arc::new(AtomicU64::new(0));
    session.replace_test_wake_handler(Arc::clone(&wake_count)).expect("wake handler installs");
    // The first work of a session may also announce its drawing route.
    session.commit_handle(&root_batch(1)).expect("root accepted");
    drain_ready_events(&session, 1);
    session.feed_input_handle(b"x").expect("input accepted");
    wait_for_ready_input_count(&session, 1);
    wait_for_sent_wakes(&session);
    let woken = wake_count.load(Ordering::Acquire);
    for _ in 1..OUTCOMES {
        session.feed_input_handle(b"x").expect("input accepted");
    }
    wait_for_ready_input_count(&session, OUTCOMES);
    assert_eq!(wake_count.load(Ordering::Acquire), woken);

    drain_ready_input(&session, 40);
    session.feed_input_handle(b"x").expect("input accepted");
    wait_for_wake_count(&wake_count, woken + 1);
}
