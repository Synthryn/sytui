use super::{prelude::*, support::*};

fn worker_panic_session(
    operation: crate::WorkerOperationKind,
    point: crate::WorkerPanicPoint,
) -> (NativeSession, Arc<crate::WorkerPanicHook>) {
    let worker_panic = crate::WorkerPanicHook::new(operation, point);
    let wake_hook = Arc::new(crate::WakeDispatchHook {
        armed: AtomicBool::new(false),
        entered: Arc::new(Barrier::new(2)),
        release: Arc::new(Barrier::new(2)),
        worker_panic: Some(Arc::clone(&worker_panic)),
    });
    (NativeSession::with_event_limit_and_wake_hook(8, wake_hook), worker_panic)
}

#[expect(
    clippy::expect_used,
    clippy::unwrap_used,
    clippy::too_many_lines,
    reason = "The fault matrix keeps settlement assertions together for each injected operation and phase."
)]
fn assert_worker_panic_settlement(
    operation: crate::WorkerOperationKind,
    point: crate::WorkerPanicPoint,
) {
    let (session, hook) = worker_panic_session(operation, point);
    let mut input_admissions = Vec::new();
    let mut resize_sequences = Vec::new();
    match operation {
        crate::WorkerOperationKind::Commit => {
            session.commit_handle(&batch(1)).expect("active commit accepted");
        }
        crate::WorkerOperationKind::Input => {
            let ack =
                session.feed_input_with_admission_handle(b"x").expect("active input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.expect("input admission id"));
        }
        crate::WorkerOperationKind::Resize => {
            let ack = session.resize_handle(40, 10).expect("active resize accepted");
            resize_sequences.push(ack.sequence);
        }
        crate::WorkerOperationKind::HostRouteBinding => {
            let witness = crate::NativeHostRouteWitness {
                route: String::from("host-route"),
                route_generation: String::from("1"),
                epoch: String::from("1"),
            };
            session
                .bind_host_route_witness_handle(Some(witness))
                .expect("active host route binding accepted");
        }
        crate::WorkerOperationKind::MouseModeLease | crate::WorkerOperationKind::ClipboardWrite => {
            return;
        }
    }
    hook.entered.wait();

    match operation {
        crate::WorkerOperationKind::Commit => {
            let ack =
                session.feed_input_with_admission_handle(b"x").expect("queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.expect("input admission id"));
            resize_sequences
                .push(session.resize_handle(50, 12).expect("queued resize accepted").sequence);
            session.commit_handle(&batch(2)).expect("queued commit accepted");
        }
        crate::WorkerOperationKind::Input => {
            resize_sequences
                .push(session.resize_handle(50, 12).expect("queued resize accepted").sequence);
            let ack = session
                .feed_input_with_admission_handle(b"y")
                .expect("second queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.expect("input admission id"));
            session.commit_handle(&batch(1)).expect("first queued commit accepted");
            session.commit_handle(&batch(2)).expect("second queued commit accepted");
        }
        crate::WorkerOperationKind::Resize => {
            let ack =
                session.feed_input_with_admission_handle(b"x").expect("queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.expect("input admission id"));
            resize_sequences.push(
                session.resize_handle(50, 12).expect("second queued resize accepted").sequence,
            );
            session.commit_handle(&batch(1)).expect("first queued commit accepted");
            session.commit_handle(&batch(2)).expect("second queued commit accepted");
        }
        crate::WorkerOperationKind::HostRouteBinding => {
            let ack =
                session.feed_input_with_admission_handle(b"x").expect("queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.expect("input admission id"));
            resize_sequences
                .push(session.resize_handle(50, 12).expect("queued resize accepted").sequence);
            let ack = session
                .feed_input_with_admission_handle(b"y")
                .expect("second queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.expect("input admission id"));
            session.commit_handle(&batch(1)).expect("first queued commit accepted");
            session.commit_handle(&batch(2)).expect("second queued commit accepted");
        }
        crate::WorkerOperationKind::MouseModeLease | crate::WorkerOperationKind::ClipboardWrite => {
            return;
        }
    }
    hook.release.wait();

    wait_for_ready_events_count(&session, 2);
    assert_eq!(session.pending_events_handle().expect("two commit outcomes"), 2);
    for transaction in 1..=2 {
        let result = session.drain_events_handle(1);
        let committed_active_operation = operation == crate::WorkerOperationKind::Commit
            && transaction == 1
            && point != crate::WorkerPanicPoint::BeforePublication;
        if committed_active_operation {
            let events = result.expect("published commit outcome remains successful");
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].transaction, transaction.to_string());
        } else {
            let error = result.expect_err("unsettled or queued commit gets one failure");
            assert_eq!(error.message(), "native session worker panicked");
            assert_eq!(
                session.failed_commit_transaction_handle().expect("failed transaction"),
                Some(transaction.to_string())
            );
        }
    }
    assert_eq!(session.pending_events_handle().expect("no extra commit outcome"), 0);

    let (input_count, input_limit) = match operation {
        crate::WorkerOperationKind::Commit => (2_usize, 2_u32),
        crate::WorkerOperationKind::Input
        | crate::WorkerOperationKind::Resize
        | crate::WorkerOperationKind::HostRouteBinding => (3_usize, 3_u32),
        crate::WorkerOperationKind::MouseModeLease | crate::WorkerOperationKind::ClipboardWrite => {
            return;
        }
    };
    wait_for_ready_input_count(&session, input_count);
    let input = session
        .drain_input_events_with_provenance_handle(input_limit)
        .expect("every input admission has one outcome");
    assert_eq!(input.events.len(), input_count);
    assert_eq!(input.admissions.len(), input_count);
    let unavailable_count = match (operation, point) {
        (crate::WorkerOperationKind::Commit, _) => 2,
        (crate::WorkerOperationKind::HostRouteBinding, _)
        | (_, crate::WorkerPanicPoint::BeforePublication) => 3,
        (_, crate::WorkerPanicPoint::AfterPublication | crate::WorkerPanicPoint::DuringWake) => 2,
    };
    assert_eq!(
        input
            .events
            .iter()
            .filter(|event| event.terminal_outcome.as_deref() == Some("unavailable"))
            .count(),
        unavailable_count
    );
    assert!(
        input.admissions.windows(2).all(|admissions| admissions[0]
            .sequence
            .parse::<u64>()
            .unwrap()
            < admissions[1].sequence.parse::<u64>().unwrap())
    );
    for admission_id in input_admissions {
        assert_eq!(
            input
                .admissions
                .iter()
                .filter(|admission| {
                    admission.admission_id.as_deref() == Some(admission_id.as_str())
                })
                .count(),
            1,
            "input admission {admission_id} is settled exactly once"
        );
    }
    for sequence in resize_sequences {
        assert_eq!(
            input.admissions.iter().filter(|admission| admission.sequence == sequence).count(),
            1,
            "resize sequence {sequence} is settled exactly once"
        );
    }

    assert_eq!(
        session.commit_handle(&batch(3)).expect_err("later commit rejected").message(),
        "native session worker panicked"
    );
    assert_eq!(
        session.feed_input_handle(b"z").expect_err("later input rejected").message(),
        "native session worker panicked"
    );
    assert_eq!(
        session.resize_handle(60, 14).expect_err("later resize rejected").message(),
        "native session worker panicked"
    );
    {
        let state = session.state.lock().expect("settled worker state");
        assert_eq!(state.in_flight, 0);
        assert_eq!(state.in_flight_commits, 0);
        assert_eq!(state.in_flight_input, 0);
        assert!(state.in_flight_work.is_none());
        assert!(state.work.is_empty());
        assert_eq!(state.pending_work_bytes, 0);
    }
    session.dispose_handle().expect("panicked worker releases terminal");
    assert!(session.is_disposed_handle().expect("session disposed"));
}

#[test]
fn worker_panics_at_each_publication_phase_settle_exact_commit_input_and_resize_identity() {
    for operation in [
        crate::WorkerOperationKind::Commit,
        crate::WorkerOperationKind::Input,
        crate::WorkerOperationKind::Resize,
        crate::WorkerOperationKind::HostRouteBinding,
    ] {
        for point in [
            crate::WorkerPanicPoint::BeforePublication,
            crate::WorkerPanicPoint::AfterPublication,
            crate::WorkerPanicPoint::DuringWake,
        ] {
            if operation == crate::WorkerOperationKind::HostRouteBinding
                && point == crate::WorkerPanicPoint::DuringWake
            {
                continue;
            }
            assert_worker_panic_settlement(operation, point);
        }
    }
}

#[test]
fn disposal_reports_incomplete_while_worker_is_waiting_on_render() {
    let hook = crate::RenderDelayHook::new();
    let session = Arc::new(NativeSession::with_event_limit_and_render_hook(2, Arc::clone(&hook)));
    session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
    hook.entered.wait();

    let (finished_sender, finished_receiver) = std::sync::mpsc::sync_channel(1);
    let dispose_session = Arc::clone(&session);
    let disposer = std::thread::spawn(move || {
        finished_sender.send(dispose_session.dispose_handle()).expect("disposal completion");
    });
    let error = finished_receiver
        .recv()
        .expect("bounded disposal result")
        .expect_err("disposal must report incomplete worker quiescence");
    assert_eq!(
        error.message(),
        "native session worker did not quiesce before the shutdown deadline"
    );
    assert!(!session.is_disposed_handle().expect("incomplete disposal state"));

    hook.release.wait();
    disposer.join().expect("disposal thread does not panic");
    session.dispose_handle().expect("retry after worker quiescence");
    assert!(session.is_disposed_handle().expect("disposed state"));
}

#[test]
fn stalled_output_orders_restoration_and_replacement_without_late_output() {
    let _physical_terminal = NativeSession::lock_physical_terminal_test();
    let output_hook = crate::OutputDelayHook::new();
    let restoration_hook = crate::RestorationHook::new();
    let session = Arc::new(NativeSession::with_event_limit_and_stalled_output(
        2,
        Arc::clone(&output_hook),
        Arc::clone(&restoration_hook),
    ));
    session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
    output_hook.entered.wait();

    let (finished_sender, finished_receiver) = std::sync::mpsc::sync_channel(1);
    let dispose_session = Arc::clone(&session);
    let disposer = std::thread::spawn(move || {
        finished_sender.send(dispose_session.dispose_handle()).expect("disposal completion");
    });
    let error = finished_receiver
        .recv()
        .expect("bounded disposal result")
        .expect_err("stalled output must defer disposal completion");
    assert_eq!(
        error.message(),
        "native session worker did not quiesce before the shutdown deadline"
    );
    assert!(!session.is_disposed_handle().expect("incomplete disposal state"));
    assert!(
        restoration_hook.armed.load(Ordering::Acquire),
        "restoration must not begin while the output writer is stalled"
    );
    assert!(!restoration_hook.requested.load(Ordering::Acquire));
    let attempted_output = output_hook.transcript();
    assert!(!attempted_output.is_empty(), "the stalled frame should have a write attempt");
    assert!(!attempted_output[0].is_empty(), "the stalled frame should contain bytes");

    output_hook.release.wait();
    let (retry_sender, retry_receiver) = std::sync::mpsc::sync_channel(1);
    let retry_session = Arc::clone(&session);
    let retry = std::thread::spawn(move || {
        retry_sender.send(retry_session.dispose_handle()).expect("retry completion");
    });
    restoration_hook.entered.wait();
    assert!(restoration_hook.requested.load(Ordering::Acquire));
    assert!(!session.is_disposed_handle().expect("restoration is still pending"));
    let quiesced_output = output_hook.transcript();
    assert!(quiesced_output.len() >= attempted_output.len());
    let error = retry_receiver
        .recv()
        .expect("restoration timeout result")
        .expect_err("restoration timeout must remain observable");
    assert_eq!(
        error.message(),
        "native terminal restoration did not complete before the shutdown deadline"
    );
    restoration_hook.release.wait();
    retry.join().expect("retry thread does not panic");
    assert_eq!(output_hook.transcript(), quiesced_output);

    session.dispose_handle().expect("retry after restoration completion");
    assert!(session.is_disposed_handle().expect("disposed state"));
    let replacement = NativeSession::with_event_limit_and_physical_terminal(2);
    replacement
        .commit_handle(&root_batch(2))
        .expect("terminal ownership hands off after restoration");
    replacement.dispose_handle().expect("replacement disposal");
    assert_eq!(output_hook.transcript(), quiesced_output);
    disposer.join().expect("disposal thread does not panic");
}

#[test]
fn partial_output_failure_requires_a_full_repaint_before_incremental_work() {
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_output_failure_hook(
        2,
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&root_batch(1)).expect("root commit accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).expect("root output");

    output_failure_hook.armed.store(true, Ordering::Release);
    session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
    wait_for_ready_events(&session);

    let error = session.drain_events_handle(1).expect_err("partial output must be reported");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        session.failed_commit_transaction_handle().expect("failed transaction witness"),
        Some(String::from("2"))
    );
    assert_eq!(
        session.output_recovery_transaction_handle().expect("live recovery transaction witness"),
        Some(String::from("2"))
    );
    assert_eq!(
        session.failed_commit_transaction_handle().expect("failed transaction witness is one-shot"),
        None
    );
    assert!(session.output_desynchronized_for_test());
    assert_eq!(
        session.commit_handle(&batch(2)).expect_err("desynchronized session fails closed"),
        BindingError::invalid_state(
            "native terminal output is desynchronized; submit a full-frame recovery commit",
        )
    );
    assert!(session.drain_output_handle(1).is_err());

    session
        .commit_with_context_handle(
            &child_batch(3),
            crate::NativeCommitContext {
                session_generation: String::from("1"),
                scene_revision: String::from("3"),
                root_epoch: String::from("0"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: Some(crate::NativeOutputProfile {
                    kind: String::from("ansi"),
                    name: None,
                    color_depth: None,
                    no_color: None,
                    osc8: None,
                }),
                capability_snapshot: None,
                reduced_motion: None,
                modes: Some(crate::NativeTerminalModes {
                    alternate_screen: false,
                    bracketed_paste: false,
                    cursor: true,
                    mouse: false,
                }),
                full_frame: Some(true),
                recovery_of_transaction: Some(String::from("2")),
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("full-frame recovery commit accepted");
    let recovered = drain_ready_events(&session, 1);
    assert_eq!(recovered[0].transaction, "3");
    assert_eq!(
        session
            .output_recovery_transaction_handle()
            .expect("recovery transaction clears after apply"),
        None
    );
    assert!(!session.output_desynchronized_for_test());
    assert!(
        session
            .drain_output_handle(u32::MAX)
            .expect("recovery output")
            .starts_with(b"\x1b[2J\x1b[H")
    );

    session.commit_handle(&update_child_batch(4)).expect("incremental work resumes");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
}

#[test]
fn output_queue_backpressure_recovers_after_the_stalled_record_drains() {
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_output_failure_hook(
        3,
        Arc::clone(&output_failure_hook),
    );
    session.state.lock().expect("state lock").maximum_output_records = 1;

    session.commit_handle(&interactive_root_batch(1)).expect("root commit accepted");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    session.commit_handle(&set_child_text_batch(2, "frame two")).expect("child commit accepted");
    wait_for_output_capacity_backpressure(&session);
    let root_output = session
        .drain_output_with_provenance_handle(u32::MAX)
        .expect("root output drain")
        .expect("root output record");
    assert_eq!(root_output.transaction, "1");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");

    output_failure_hook.armed.store(true, Ordering::Release);
    session
        .commit_handle(&set_child_text_batch(3, "frame three"))
        .expect("failing commit accepted");
    wait_for_ready_events(&session);
    assert_eq!(
        session.drain_events_handle(1).expect_err("output failure is surfaced").kind(),
        BindingErrorKind::InvalidState
    );
    assert!(session.output_desynchronized_for_test());
    assert_eq!(session.pending_output_handle().expect("failed queue is cleared"), 0);

    let mut context = full_frame_context("4", "0", 80, 24);
    context.recovery_of_transaction = Some(String::from("3"));
    session
        .commit_with_context_handle(&set_child_text_batch(4, "frame four"), context)
        .expect("full-frame recovery accepted");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
    assert!(!session.output_desynchronized_for_test());
    assert_eq!(session.output_recovery_transaction_handle().expect("recovery clears"), None);
    let recovery_output = session
        .drain_output_with_provenance_handle(u32::MAX)
        .expect("recovery output drain")
        .expect("recovery output record");
    assert_eq!(recovery_output.transaction, "4");
    assert!(!recovery_output.bytes.is_empty());
    session.dispose_handle().expect("dispose");
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "Recovery ordering assertions keep the terminal and completion transitions visible."
)]
fn recovery_is_linked_to_the_failed_transaction_and_skips_unlinked_queued_frames() {
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
        8,
        Arc::clone(&render_delay_hook),
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&root_batch(1)).expect("root commit accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).expect("root output");

    render_delay_hook.armed.store(true, Ordering::Release);
    output_failure_hook.armed.store(true, Ordering::Release);
    session.commit_handle(&child_batch(2)).expect("failing commit accepted");
    render_delay_hook.entered.wait();
    session
        .commit_with_context_handle(
            &update_child_batch(3),
            crate::NativeCommitContext {
                session_generation: String::from("1"),
                scene_revision: String::from("3"),
                root_epoch: String::from("0"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: Some(true),
                recovery_of_transaction: None,
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("queued full frame accepted before failure");
    render_delay_hook.release.wait();

    wait_for_ready_events(&session);
    session.drain_events_handle(1).expect_err("partial output failure");
    assert_eq!(session.pending_ready_events_handle().expect("ready events"), 0);
    assert_eq!(session.pending_events_handle().expect("queued frame"), 1);

    let wrong_recovery = session
        .commit_with_context_handle(
            &child_batch(4),
            crate::NativeCommitContext {
                session_generation: String::from("1"),
                scene_revision: String::from("4"),
                root_epoch: String::from("0"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: Some(true),
                recovery_of_transaction: Some(String::from("999")),
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect_err("recovery must name the failed transaction");
    assert_eq!(
        wrong_recovery,
        BindingError::invalid_state(
            "native terminal output is desynchronized; submit a full-frame recovery commit",
        )
    );

    session
        .commit_with_context_handle(
            &child_batch(4),
            crate::NativeCommitContext {
                session_generation: String::from("1"),
                scene_revision: String::from("4"),
                root_epoch: String::from("0"),
                columns: 80,
                rows: 24,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: Some(true),
                recovery_of_transaction: Some(String::from("2")),
                reveal_focus: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("linked recovery accepted");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
    session.drain_output_handle(u32::MAX).expect("recovery output");
    assert!(!session.output_desynchronized_for_test());

    wait_for_ready_events(&session);
    let stale_error = session.drain_events_handle(1).expect_err("stale queued frame is cancelled");
    assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        session.failed_commit_transaction_handle().expect("stale transaction witness"),
        Some(String::from("3"))
    );
}

#[test]
fn output_failure_keeps_queued_controls_behind_the_recovery_barrier() {
    let render_delay_hook = crate::RenderDelayHook::new();
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
        4,
        Arc::clone(&render_delay_hook),
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&root_batch(1)).expect("root commit accepted");
    render_delay_hook.entered.wait();
    render_delay_hook.release.wait();
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).expect("root output");

    render_delay_hook.armed.store(true, Ordering::Release);
    output_failure_hook.armed.store(true, Ordering::Release);
    session.commit_handle(&child_batch(2)).expect("failing commit accepted");
    render_delay_hook.entered.wait();

    session.feed_input_handle(b"x").expect("queued input accepted");
    session.resize_handle(40, 10).expect("queued resize accepted");
    session.commit_handle(&batch(3)).expect("queued commit accepted");
    render_delay_hook.release.wait();

    wait_for_ready_events(&session);
    assert_eq!(
        session.drain_events_handle(1).expect_err("output failure remains observable").kind(),
        BindingErrorKind::InvalidState
    );
    assert_eq!(session.pending_events_handle().expect("queued commit count"), 1);
    assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
    assert_eq!(
        session.pending_ready_input_events_handle().expect("recovery hides input completions"),
        0
    );

    assert_recovery_rejects_input_and_controls(&session);

    session
        .commit_with_context_handle(&child_batch(4), full_frame_context("4", "1", 40, 10))
        .expect("full-frame recovery accepted");
    let recovery = drain_ready_events(&session, 1);
    assert_eq!(recovery[0].transaction, "4");
    assert_eq!(
        recovery[0].applied.as_ref().map(|applied| (
            applied.transaction.as_str(),
            applied.columns,
            applied.rows
        )),
        Some(("4", 40, 10))
    );
    assert!(!session.output_desynchronized_for_test());
    session.drain_output_handle(u32::MAX).expect("recovery output");

    wait_for_ready_events(&session);
    let queued_error =
        session.drain_events_handle(1).expect_err("stale queued commit is cancelled");
    assert_eq!(queued_error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        session.failed_commit_transaction_handle().expect("queued failure transaction"),
        Some(String::from("3"))
    );
    let input = drain_ready_input(&session, 2);
    assert_eq!(
        input.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["text", "resize"]
    );
    assert!(input.admissions.iter().all(|admission| {
        admission.transaction == "4"
            && admission.scene_revision == "4"
            && admission.root_epoch == "1"
    }));
    assert_eq!(session.feed_input_handle(b"y").expect("input resumes after recovery"), 1);
}

#[test]
fn recovery_successor_batch_refreshes_later_input_provenance_and_targets() {
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
        8,
        Arc::clone(&render_delay_hook),
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&interactive_root_batch(1)).expect("initial interactive root accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).expect("initial output");

    render_delay_hook.armed.store(true, Ordering::Release);
    output_failure_hook.armed.store(true, Ordering::Release);
    session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
    render_delay_hook.entered.wait();

    let mut successor_context = full_frame_context("3", "1", 40, 10);
    successor_context.full_frame = None;
    successor_context.recovery_of_transaction = None;
    successor_context.target_bindings = Some(vec![crate::NativeTargetBinding {
        public_node: String::from("9001"),
        native_node: String::from("2"),
        generation: String::from("2"),
    }]);
    session
        .commit_with_context_handle(&replacement_child_batch(3, 2), successor_context)
        .expect("successor commit accepted");
    session.feed_input_handle(b"\x1b[<0;2;1M").expect("queued pointer input accepted");
    session.resize_handle(40, 10).expect("queued resize accepted");
    render_delay_hook.release.wait();

    wait_for_ready_events(&session);
    session.drain_events_handle(1).expect_err("failing output remains observable");
    let mut recovery_context = full_frame_context("4", "1", 40, 10);
    recovery_context.target_bindings = Some(vec![crate::NativeTargetBinding {
        public_node: String::from("9001"),
        native_node: String::from("2"),
        generation: String::from("1"),
    }]);
    session
        .commit_with_context_handle(&update_child_batch(4), recovery_context)
        .expect("recovery commit accepted");

    let recovery = drain_ready_events(&session, 1);
    assert_eq!(recovery[0].transaction, "4");
    wait_for_ready_events(&session);
    let stale_error = session.drain_events_handle(1).expect_err("stale successor is cancelled");
    assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        session.failed_commit_transaction_handle().expect("stale transaction witness"),
        Some(String::from("3"))
    );

    let input = drain_ready_input(&session, 2);
    assert_eq!(
        input.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["mouse", "resize"]
    );
    assert!(input.admissions.iter().all(|admission| {
        admission.transaction == "4"
            && admission.scene_revision == "4"
            && admission.root_epoch == "1"
    }));
    assert_eq!(input.events[0].target.as_ref().map(|target| target.generation.as_str()), Some("1"));
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "Stale successor assertions keep output, runtime, and recovery evidence together."
)]
fn stale_successor_is_cancelled_before_output_engine_or_input_target_mutation() {
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_headless_render_and_output_failure_hooks(
        8,
        Arc::clone(&render_delay_hook),
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&interactive_root_batch(1)).expect("initial interactive root accepted");
    drain_ready_events(&session, 1);
    assert!(
        !session.drain_output_handle(u32::MAX).expect("initial output").is_empty(),
        "initial commit should emit output"
    );

    render_delay_hook.armed.store(true, Ordering::Release);
    output_failure_hook.armed.store(true, Ordering::Release);
    session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
    render_delay_hook.entered.wait();

    let mut successor_context = full_frame_context("3", "1", 40, 10);
    successor_context.full_frame = None;
    successor_context.recovery_of_transaction = None;
    session
        .commit_with_context_handle(&replacement_child_batch(3, 2), successor_context)
        .expect("successor commit accepted");
    render_delay_hook.release.wait();

    wait_for_ready_events(&session);
    session.drain_events_handle(1).expect_err("failing output remains observable");
    assert_eq!(session.pending_output_handle().expect("failed output is drained"), 0);

    output_failure_hook.armed.store(false, Ordering::Release);
    let mut recovery_context = full_frame_context("4", "1", 40, 10);
    recovery_context.target_bindings = Some(vec![
        crate::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("2"),
            generation: String::from("1"),
        },
        crate::NativeTargetBinding {
            public_node: String::from("9003"),
            native_node: String::from("3"),
            generation: String::from("2"),
        },
    ]);
    session
        .commit_with_context_handle(&recovery_child_batch(4), recovery_context)
        .expect("linked recovery accepted");

    let recovery = drain_ready_events(&session, 1);
    assert_eq!(recovery[0].transaction, "4");
    let applied = session
        .last_applied_commit_handle()
        .expect("recovered commit witness")
        .expect("recovered commit");
    assert_eq!(applied.transaction, "4");
    assert_eq!(applied.scene_revision, "4");
    assert_eq!(applied.geometry.witness.transaction, "4");
    assert_eq!(applied.geometry.witness.scene_revision, "4");
    let recovered_target = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9003")
        .expect("recovered target geometry");
    assert_eq!(recovered_target.generation, "2");
    assert_eq!(session.last_frame_revision_handle().expect("recovery revision"), Some(2));
    let recovery_output = session.drain_output_handle(u32::MAX).expect("recovery output");
    assert!(
        String::from_utf8_lossy(&recovery_output).contains("recover"),
        "recovery should emit the recovered frame"
    );

    wait_for_ready_events(&session);
    let stale_error = session.drain_events_handle(1).expect_err("stale successor is cancelled");
    assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        stale_error.message(),
        "native commit is stale after a newer commit was applied; submit a new commit"
    );
    assert_eq!(
        session.failed_commit_transaction_handle().expect("stale transaction witness"),
        Some(String::from("3"))
    );
    assert_eq!(session.last_frame_revision_handle().expect("stale revision"), Some(2));
    assert_eq!(session.pending_output_handle().expect("stale output is absent"), 0);

    session.feed_input_handle(b"\x1b[<0;2;1M").expect("input admitted after stale cancellation");
    let input = drain_ready_input(&session, 1);
    assert_eq!(input.events[0].kind, "mouse");
    let target = input.events[0].target.as_ref().expect("recovered runtime target");
    assert_eq!(target.node, "9001");
    assert_eq!(target.generation, "1");

    let mut next_context = full_frame_context("5", "1", 40, 10);
    next_context.full_frame = None;
    next_context.recovery_of_transaction = None;
    session
        .commit_with_context_handle(&update_child_batch(5), next_context)
        .expect("next commit uses the recovered engine");
    let next = drain_ready_events(&session, 1);
    assert_eq!(next[0].transaction, "5");
    let applied = session
        .last_applied_commit_handle()
        .expect("next commit witness")
        .expect("next commit applied");
    assert_eq!(applied.transaction, "5");
    assert_eq!(applied.scene_revision, "5");
    assert_eq!(session.last_frame_revision_handle().expect("next revision"), Some(3));
    let next_output = session.drain_output_handle(u32::MAX).expect("next output");
    assert!(String::from_utf8_lossy(&next_output).contains("updated"));
}
