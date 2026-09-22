use super::common::*;
use super::*;

#[test]
fn snapshots_are_rust_owned_and_dispatcher_backed() {
    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage and the
    // returned owners remain live until the final release calls.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }
    let mut session_id = 0_u64;
    // SAFETY: The session and output/error pointers refer to live local
    // storage for the duration of this call.
    assert_eq!(unsafe { sytui_session_id(session, &mut session_id, &mut error) }, SYTUI_STATUS_OK);
    let bytes = observability_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
    let mut receipt = SytuiCommitReceipt::default();
    // SAFETY: The batch is borrowed for this synchronous call and output
    // and error pointers refer to local storage.
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                bytes.as_ptr(),
                u64::try_from(bytes.len()).unwrap_or_else(|_| unreachable!()),
                &mut receipt,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    let mut snapshot = SytuiSnapshot::default();
    // SAFETY: The session is live and the snapshot/error descriptors are
    // writable local storage.
    assert_eq!(
        unsafe { sytui_session_snapshot(session, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    let snapshot_bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
    assert_eq!(value["focus"]["focusedNodeId"], serde_json::Value::Null);
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], serde_json::Value::Null);
    assert_eq!(value["semanticSnapshot"]["nodes"][0]["role"], "button");
    // SAFETY: The descriptor was returned by the preceding snapshot call
    // and is released exactly once.
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    assert_eq!(
        unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    let snapshot_bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
    assert_eq!(value["focus"]["focusedNodeId"], "2");
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], "2");
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    let key = b"Enter";
    assert_eq!(
        unsafe {
            sytui_session_dispatch_key(
                session,
                key.as_ptr(),
                u64::try_from(key.len()).unwrap_or_else(|_| unreachable!()),
                0,
                &mut snapshot,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    let snapshot_bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
    assert_eq!(value["input"]["outcome"], "completed");
    assert_eq!(value["events"].as_array().unwrap().len(), 2);
    assert_eq!(value["events"][0]["sequence"], "2");
    assert_eq!(value["events"][1]["sequence"], "3");
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    let second =
        add_second_status_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                second.as_ptr(),
                u64::try_from(second.len()).unwrap_or_else(|_| unreachable!()),
                &mut receipt,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    let mut drained = SytuiEventDrain::default();
    assert_eq!(
        unsafe { sytui_session_drain_events(session, 1, &mut drained, &mut error) },
        SYTUI_STATUS_OK
    );
    assert_eq!(unsafe { sytui_event_drain_release(&mut drained, &mut error) }, SYTUI_STATUS_OK);
    assert_eq!(
        unsafe { sytui_session_dispatch_focus(session, 3, 1, 1, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    let snapshot_bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
    assert_eq!(value["focus"]["focusedNodeId"], "3");
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], "3");
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    assert_eq!(
        unsafe { sytui_session_dispatch_focus(session, 0, 0, 0, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    let snapshot_bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
    assert_eq!(value["focus"]["focusedNodeId"], serde_json::Value::Null);
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], serde_json::Value::Null);
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    assert_eq!(
        unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);
    let removal =
        remove_status_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                removal.as_ptr(),
                u64::try_from(removal.len()).unwrap_or_else(|_| unreachable!()),
                &mut receipt,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    let mut drained = SytuiEventDrain::default();
    assert_eq!(
        unsafe { sytui_session_drain_events(session, 1, &mut drained, &mut error) },
        SYTUI_STATUS_OK
    );
    assert_eq!(unsafe { sytui_event_drain_release(&mut drained, &mut error) }, SYTUI_STATUS_OK);
    assert_eq!(
        unsafe { sytui_session_snapshot(session, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    let snapshot_bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
    assert_eq!(value["focus"]["focusedNodeId"], serde_json::Value::Null);
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], serde_json::Value::Null);
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);
    assert_eq!(
        unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );

    // SAFETY: Both slots contain owners returned by this crate.
    unsafe {
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }
}
#[test]
fn transient_focus_registrations_do_not_exhaust_callback_bound() {
    let session = SessionId::new(1).unwrap_or_else(|_| unreachable!());
    let dispatcher = DispatcherState::new(session);
    for node in 1..=5_000 {
        let target = HostHandle::new(
            session,
            NodeId::new(node).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        let registration =
            dispatcher.transient_focus_registration(target).unwrap_or_else(|_| unreachable!());
        assert!(registration.is_active());
        drop(registration);
    }
}
#[test]
fn accepted_mutations_prune_superseded_dispatch_targets() {
    let session = SessionId::new(1).unwrap_or_else(|_| unreachable!());
    let target = HostHandle::new(
        session,
        NodeId::new(2).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    let initial =
        MutationBatch::decode(&observability_batch(session)).unwrap_or_else(|_| unreachable!());
    let mut engine = Engine::new();
    engine.apply_batch(&initial).unwrap_or_else(|_| unreachable!());
    let mut dispatcher = DispatcherState::new(session);
    let first = sytui_protocol::CallbackToken::new(1).unwrap_or_else(|_| unreachable!());
    dispatcher.register_target(target, first).unwrap_or_else(|_| unreachable!());
    assert_eq!(dispatcher.dispatcher.callbacks().len(), 1);

    let replacement = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CallbackToken {
                handle: target,
                token: sytui_protocol::CallbackToken::new(2).unwrap_or_else(|_| unreachable!()),
            },
            Mutation::Commit {
                transaction: TransactionId::new(2).unwrap_or_else(|_| unreachable!()),
            },
        ],
    )
    .unwrap_or_else(|_| unreachable!());
    engine.apply_batch(&replacement).unwrap_or_else(|_| unreachable!());
    dispatcher.prune_targets(&engine);

    assert!(dispatcher.dispatcher.callbacks().is_empty());
    assert!(dispatcher.registrations.is_empty());
    assert!(dispatcher.registration_targets.is_empty());
}
#[test]
fn concurrent_focus_and_removal_preserve_the_actual_current_target() {
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::{Arc, Barrier};

    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage, and the
    // owners remain allocated until every worker has returned.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }
    let mut session_id = 0_u64;
    // SAFETY: The live session and local output/error storage remain
    // valid for this synchronous call.
    assert_eq!(unsafe { sytui_session_id(session, &mut session_id, &mut error) }, SYTUI_STATUS_OK);
    let session_id = SessionId::new(session_id).unwrap_or_else(|_| unreachable!());
    let mut receipt = SytuiCommitReceipt::default();
    let scene = observability_batch(session_id);
    // SAFETY: The encoded batch remains borrowed for the synchronous
    // submission and all output pointers are writable locals.
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                scene.as_ptr(),
                u64::try_from(scene.len()).unwrap_or_else(|_| unreachable!()),
                &mut receipt,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    let second = add_second_status_batch(session_id);
    // SAFETY: The encoded batch remains borrowed for the synchronous
    // submission and all output pointers are writable locals.
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                second.as_ptr(),
                u64::try_from(second.len()).unwrap_or_else(|_| unreachable!()),
                &mut receipt,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    let mut snapshot = SytuiSnapshot::default();
    // SAFETY: The snapshot descriptor and error storage are writable
    // locals, and the session remains live until cleanup below.
    assert_eq!(
        unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    // SAFETY: The descriptor was returned by the preceding dispatch.
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    let start = Arc::new(Barrier::new(3));
    let shared_session = Arc::new(AtomicPtr::new(session));
    let (focus_status, removal_status) = std::thread::scope(|scope| {
        let focus_barrier = Arc::clone(&start);
        let focus_session = Arc::clone(&shared_session);
        let focus = scope.spawn(move || {
            let mut snapshot = SytuiSnapshot::default();
            let mut error = SytuiError::default();
            focus_barrier.wait();
            // SAFETY: The owner remains allocated until the enclosing
            // scope joins this worker.
            let status = unsafe {
                sytui_session_dispatch_focus(
                    focus_session.load(Ordering::Acquire),
                    3,
                    1,
                    1,
                    &mut snapshot,
                    &mut error,
                )
            };
            if status == SYTUI_STATUS_OK {
                // SAFETY: The descriptor was returned by this worker's
                // successful focus dispatch.
                assert_eq!(
                    unsafe { sytui_snapshot_release(&mut snapshot, &mut error) },
                    SYTUI_STATUS_OK
                );
            }
            status
        });

        let removal_barrier = Arc::clone(&start);
        let removal_session = Arc::clone(&shared_session);
        let removal = scope.spawn(move || {
            removal_barrier.wait();
            let removal_batch = remove_status_batch(session_id);
            let mut receipt = SytuiCommitReceipt::default();
            let mut error = SytuiError::default();
            // SAFETY: The owner remains allocated until the enclosing
            // scope joins this worker; the batch remains borrowed for
            // this synchronous submission.
            unsafe {
                sytui_session_submit(
                    removal_session.load(Ordering::Acquire),
                    removal_batch.as_ptr(),
                    u64::try_from(removal_batch.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            }
        });

        // Both operations start from the same barrier. Whichever obtains
        // the focus/runtime critical section first must leave node 3
        // focused: removal clears only the deleted node, and focus routes
        // only against the post-removal engine.
        start.wait();
        (
            focus.join().unwrap_or_else(|_| unreachable!()),
            removal.join().unwrap_or_else(|_| unreachable!()),
        )
    });
    assert_eq!(focus_status, SYTUI_STATUS_OK);
    assert_eq!(removal_status, SYTUI_STATUS_OK);

    // SAFETY: The session remains live and output/error storage is local.
    assert_eq!(
        unsafe { sytui_session_snapshot(session, &mut snapshot, &mut error) },
        SYTUI_STATUS_OK
    );
    let bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    let value: serde_json::Value = serde_json::from_slice(bytes).unwrap();
    assert_eq!(value["focus"]["focusedNodeId"], "3");
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], "3");
    // SAFETY: The descriptor was returned by the preceding snapshot.
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

    // SAFETY: Both slots contain owners returned by this crate.
    unsafe {
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }
}
