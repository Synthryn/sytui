use super::*;

pub(super) fn worker_panic_session(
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

pub(super) fn assert_worker_panic_settlement(
    operation: crate::WorkerOperationKind,
    point: crate::WorkerPanicPoint,
) {
    let (session, hook) = worker_panic_session(operation, point);
    let Some((mut input_admissions, mut resize_sequences)) =
        submit_active_operation(&session, operation)
    else {
        return;
    };
    hook.entered.wait();

    queue_behind_active_operation(
        &session,
        operation,
        &mut input_admissions,
        &mut resize_sequences,
    );
    hook.release.wait();

    wait_for_ready_events_count(&session, 2);
    assert_commit_outcomes(&session, operation, point);
    assert_input_outcomes(&session, operation, point, input_admissions, resize_sequences);
    assert_later_work_rejected_and_state_settled(&session);
    session.dispose_handle().assert_value("panicked worker releases terminal");
    assert!(session.is_disposed_handle().assert_value("session disposed"));
}

fn submit_active_operation(
    session: &NativeSession,
    operation: crate::WorkerOperationKind,
) -> Option<(Vec<String>, Vec<String>)> {
    let mut input_admissions = Vec::new();
    let mut resize_sequences = Vec::new();
    match operation {
        crate::WorkerOperationKind::Commit => {
            session.commit_handle(&batch(1)).assert_value("active commit accepted");
        }
        crate::WorkerOperationKind::Input => {
            let ack = session
                .feed_input_with_admission_handle(b"x")
                .assert_value("active input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.assert_value("input admission id"));
        }
        crate::WorkerOperationKind::Resize => {
            let ack = session.resize_handle(40, 10).assert_value("active resize accepted");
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
                .assert_value("active host route binding accepted");
        }
        crate::WorkerOperationKind::MouseModeLease
        | crate::WorkerOperationKind::SequenceWrite
        | crate::WorkerOperationKind::Suspend => {
            return None;
        }
    }
    Some((input_admissions, resize_sequences))
}

fn queue_behind_active_operation(
    session: &NativeSession,
    operation: crate::WorkerOperationKind,
    input_admissions: &mut Vec<String>,
    resize_sequences: &mut Vec<String>,
) {
    match operation {
        crate::WorkerOperationKind::Commit => {
            let ack = session
                .feed_input_with_admission_handle(b"x")
                .assert_value("queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.assert_value("input admission id"));
            resize_sequences.push(
                session.resize_handle(50, 12).assert_value("queued resize accepted").sequence,
            );
            session.commit_handle(&batch(2)).assert_value("queued commit accepted");
        }
        crate::WorkerOperationKind::Input => {
            resize_sequences.push(
                session.resize_handle(50, 12).assert_value("queued resize accepted").sequence,
            );
            let ack = session
                .feed_input_with_admission_handle(b"y")
                .assert_value("second queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.assert_value("input admission id"));
            session.commit_handle(&batch(1)).assert_value("first queued commit accepted");
            session.commit_handle(&batch(2)).assert_value("second queued commit accepted");
        }
        crate::WorkerOperationKind::Resize => {
            let ack = session
                .feed_input_with_admission_handle(b"x")
                .assert_value("queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.assert_value("input admission id"));
            resize_sequences.push(
                session
                    .resize_handle(50, 12)
                    .assert_value("second queued resize accepted")
                    .sequence,
            );
            session.commit_handle(&batch(1)).assert_value("first queued commit accepted");
            session.commit_handle(&batch(2)).assert_value("second queued commit accepted");
        }
        crate::WorkerOperationKind::HostRouteBinding => {
            let ack = session
                .feed_input_with_admission_handle(b"x")
                .assert_value("queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.assert_value("input admission id"));
            resize_sequences.push(
                session.resize_handle(50, 12).assert_value("queued resize accepted").sequence,
            );
            let ack = session
                .feed_input_with_admission_handle(b"y")
                .assert_value("second queued input accepted");
            assert_eq!(ack.count, 1);
            input_admissions.push(ack.admission_id.assert_value("input admission id"));
            session.commit_handle(&batch(1)).assert_value("first queued commit accepted");
            session.commit_handle(&batch(2)).assert_value("second queued commit accepted");
        }
        crate::WorkerOperationKind::MouseModeLease
        | crate::WorkerOperationKind::SequenceWrite
        | crate::WorkerOperationKind::Suspend => {
            unreachable!("submit_active_operation returns early for these operations")
        }
    }
}

fn assert_commit_outcomes(
    session: &NativeSession,
    operation: crate::WorkerOperationKind,
    point: crate::WorkerPanicPoint,
) {
    assert_eq!(session.pending_events_handle().assert_value("two commit outcomes"), 2);
    for transaction in 1..=2 {
        let result = session.drain_events_handle(1);
        let committed_active_operation = operation == crate::WorkerOperationKind::Commit
            && transaction == 1
            && point != crate::WorkerPanicPoint::BeforePublication;
        if committed_active_operation {
            let events = result.assert_value("published commit outcome remains successful");
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].transaction, transaction.to_string());
        } else {
            let error = result.assert_error("unsettled or queued commit gets one failure");
            assert_eq!(error.message(), "native session worker panicked");
            assert_eq!(
                session.failed_commit_transaction_handle().assert_value("failed transaction"),
                Some(transaction.to_string())
            );
        }
    }
    assert_eq!(session.pending_events_handle().assert_value("no extra commit outcome"), 0);
}

fn assert_input_outcomes(
    session: &NativeSession,
    operation: crate::WorkerOperationKind,
    point: crate::WorkerPanicPoint,
    input_admissions: Vec<String>,
    resize_sequences: Vec<String>,
) {
    let (input_count, input_limit) = match operation {
        crate::WorkerOperationKind::Commit => (2_usize, 2_u32),
        crate::WorkerOperationKind::Input
        | crate::WorkerOperationKind::Resize
        | crate::WorkerOperationKind::HostRouteBinding => (3_usize, 3_u32),
        crate::WorkerOperationKind::MouseModeLease
        | crate::WorkerOperationKind::SequenceWrite
        | crate::WorkerOperationKind::Suspend => {
            unreachable!("submit_active_operation returns early for these operations")
        }
    };
    wait_for_ready_input_count(session, input_count);
    let input = session
        .drain_input_events_with_provenance_handle(input_limit)
        .assert_value("every input admission has one outcome");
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
            .assert_value("sequence parses")
            < admissions[1].sequence.parse::<u64>().assert_value("sequence parses"))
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
}

fn assert_later_work_rejected_and_state_settled(session: &NativeSession) {
    assert_eq!(
        session.commit_handle(&batch(3)).assert_error("later commit rejected").message(),
        "native session worker panicked"
    );
    assert_eq!(
        session.feed_input_handle(b"z").assert_error("later input rejected").message(),
        "native session worker panicked"
    );
    assert_eq!(
        session.resize_handle(60, 14).assert_error("later resize rejected").message(),
        "native session worker panicked"
    );
    let state = session.state.lock().assert_value("settled worker state");
    assert_eq!(state.in_flight, 0);
    assert_eq!(state.in_flight_commits, 0);
    assert_eq!(state.in_flight_input, 0);
    assert!(state.in_flight_work.is_none());
    assert!(state.work.is_empty());
    assert_eq!(state.pending_work_bytes, 0);
}

#[test]
pub(super) fn worker_panics_at_each_publication_phase_settle_exact_commit_input_and_resize_identity()
 {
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
pub(super) fn disposal_reports_incomplete_while_worker_is_waiting_on_render() {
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
        "native session shutdown did not complete before the shutdown deadline"
    );
    assert!(!session.is_disposed_handle().expect("incomplete disposal state"));

    hook.release.wait();
    disposer.join().expect("disposal thread does not panic");
    session.dispose_handle().expect("retry after worker quiescence");
    assert!(session.is_disposed_handle().expect("disposed state"));
}
