use super::common::*;
use super::*;

fn submit_batch(
    session: *mut SytuiSession,
    batch: &[u8],
    receipt: &mut SytuiCommitReceipt,
    error: &mut SytuiError,
) {
    // SAFETY: The batch is borrowed for this synchronous call and output and
    // error pointers refer to writable local storage.
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                batch.as_ptr(),
                u64::try_from(batch.len()).unwrap_or_else(|_| unreachable!()),
                receipt,
                error,
            )
        },
        SYTUI_STATUS_OK
    );
}

fn drain_and_release_events(session: *mut SytuiSession, maximum: u32, error: &mut SytuiError) {
    let mut events = SytuiEventDrain::default();
    // SAFETY: The descriptor and error pointers are writable local storage;
    // the session remains live for the duration of the call.
    assert_eq!(
        unsafe { sytui_session_drain_events(session, maximum, &mut events, error) },
        SYTUI_STATUS_OK
    );
    // SAFETY: The descriptor was returned by the preceding drain and is
    // released exactly once.
    assert_eq!(unsafe { sytui_event_drain_release(&mut events, error) }, SYTUI_STATUS_OK);
}

fn session_snapshot(session: *mut SytuiSession, error: &mut SytuiError) -> SytuiSnapshot {
    let mut snapshot = SytuiSnapshot::default();
    // SAFETY: The session is live and snapshot/error descriptors are writable
    // local storage.
    assert_eq!(unsafe { sytui_session_snapshot(session, &mut snapshot, error) }, SYTUI_STATUS_OK);
    snapshot
}

fn dispatch_focus(
    session: *mut SytuiSession,
    node: u64,
    generation: u64,
    focused: u8,
    error: &mut SytuiError,
) -> SytuiSnapshot {
    let mut snapshot = SytuiSnapshot::default();
    // SAFETY: The session is live and snapshot/error descriptors are writable
    // local storage.
    assert_eq!(
        unsafe {
            sytui_session_dispatch_focus(session, node, generation, focused, &mut snapshot, error)
        },
        SYTUI_STATUS_OK
    );
    snapshot
}

fn snapshot_value(snapshot: &SytuiSnapshot) -> serde_json::Value {
    // SAFETY: The live snapshot descriptor owns this byte range until released.
    let bytes = unsafe {
        std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
    };
    serde_json::from_slice(bytes).unwrap()
}

fn assert_snapshot_focus(value: &serde_json::Value, expected: Option<&str>) {
    let expected =
        expected.map_or(serde_json::Value::Null, |node| serde_json::Value::String(node.to_owned()));
    assert_eq!(value["focus"]["focusedNodeId"], expected);
    assert_eq!(value["semanticSnapshot"]["focusedNodeId"], expected);
}

fn release_snapshot(snapshot: &mut SytuiSnapshot, error: &mut SytuiError) {
    // SAFETY: The descriptor was returned by a successful snapshot call.
    assert_eq!(unsafe { sytui_snapshot_release(snapshot, error) }, SYTUI_STATUS_OK);
}

#[test]
fn release_rejects_inconsistent_descriptor_pointer_and_length() {
    let mut error = SytuiError::default();

    let mut events =
        SytuiEventDrain { events: std::ptr::NonNull::<SytuiEvent>::dangling().as_ptr(), len: 0 };
    // SAFETY: The descriptor and error are writable local storage. A non-null
    // zero-length mismatch is rejected before the event pointer is accessed.
    assert_eq!(
        unsafe { sytui_event_drain_release(&mut events, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert_eq!(events.len, 0);
    assert!(!events.events.is_null());
    events.events = ptr::null_mut();
    events.len = 1;
    // SAFETY: The descriptor and error are writable local storage. A null
    // nonzero-length mismatch is rejected without freeing an allocation.
    assert_eq!(
        unsafe { sytui_event_drain_release(&mut events, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert!(events.events.is_null());
    assert_eq!(events.len, 1);
    events.len = 0;
    // SAFETY: The descriptor is now the empty null/zero representation.
    assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);

    let mut output = SytuiOutput {
        bytes: std::ptr::NonNull::<u8>::dangling().as_ptr(),
        len: 0,
        ..SytuiOutput::default()
    };
    // SAFETY: The descriptor and error are writable local storage. A non-null
    // zero-length mismatch is rejected before the byte pointer is accessed.
    assert_eq!(
        unsafe { sytui_output_release(&mut output, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert_eq!(output.len, 0);
    assert!(!output.bytes.is_null());
    output.bytes = ptr::null_mut();
    output.len = 1;
    // SAFETY: The descriptor and error are writable local storage. A null
    // nonzero-length mismatch is rejected without freeing an allocation.
    assert_eq!(
        unsafe { sytui_output_release(&mut output, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert!(output.bytes.is_null());
    assert_eq!(output.len, 1);
    output.len = 0;
    // SAFETY: The descriptor is now the empty null/zero representation.
    assert_eq!(unsafe { sytui_output_release(&mut output, &mut error) }, SYTUI_STATUS_OK);

    let mut snapshot =
        SytuiSnapshot { bytes: std::ptr::NonNull::<u8>::dangling().as_ptr(), len: 0 };
    // SAFETY: The descriptor and error are writable local storage. A non-null
    // zero-length mismatch is rejected before the byte pointer is accessed.
    assert_eq!(
        unsafe { sytui_snapshot_release(&mut snapshot, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert_eq!(snapshot.len, 0);
    assert!(!snapshot.bytes.is_null());
    snapshot.bytes = ptr::null_mut();
    snapshot.len = 1;
    // SAFETY: The descriptor and error are writable local storage. A null
    // nonzero-length mismatch is rejected without freeing an allocation.
    assert_eq!(
        unsafe { sytui_snapshot_release(&mut snapshot, &mut error) },
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert!(snapshot.bytes.is_null());
    assert_eq!(snapshot.len, 1);
    snapshot.len = 0;
    // SAFETY: The descriptor is now the empty null/zero representation.
    assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);
}

fn assert_session_focus(
    session: *mut SytuiSession,
    expected: Option<&str>,
    error: &mut SytuiError,
) {
    let mut snapshot = session_snapshot(session, error);
    assert_snapshot_focus(&snapshot_value(&snapshot), expected);
    release_snapshot(&mut snapshot, error);
}

fn assert_dispatched_focus(
    session: *mut SytuiSession,
    node: u64,
    generation: u64,
    focused: u8,
    expected: Option<&str>,
    error: &mut SytuiError,
) {
    let mut snapshot = dispatch_focus(session, node, generation, focused, error);
    assert_snapshot_focus(&snapshot_value(&snapshot), expected);
    release_snapshot(&mut snapshot, error);
}

fn assert_key_dispatch(session: *mut SytuiSession, key: &[u8], error: &mut SytuiError) {
    let mut snapshot = SytuiSnapshot::default();
    // SAFETY: `key` remains borrowed for this synchronous call; output and
    // error pointers refer to writable local storage.
    assert_eq!(
        unsafe {
            sytui_session_dispatch_key(
                session,
                key.as_ptr(),
                u64::try_from(key.len()).unwrap_or_else(|_| unreachable!()),
                0,
                &mut snapshot,
                error,
            )
        },
        SYTUI_STATUS_OK
    );
    let value = snapshot_value(&snapshot);
    assert_eq!(value["input"]["outcome"], "completed");
    assert_eq!(value["events"].as_array().unwrap().len(), 2);
    assert_eq!(value["events"][0]["sequence"], "2");
    assert_eq!(value["events"][1]["sequence"], "3");
    release_snapshot(&mut snapshot, error);
}

#[test]
fn snapshots_are_rust_owned_and_dispatcher_backed() {
    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage and the returned
    // owners remain live until the final release calls.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }
    let mut session_id = 0_u64;
    // SAFETY: The session and output/error pointers refer to live local storage
    // for the duration of this call.
    assert_eq!(unsafe { sytui_session_id(session, &mut session_id, &mut error) }, SYTUI_STATUS_OK);
    let batch = observability_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
    let mut receipt = SytuiCommitReceipt::default();
    submit_batch(session, &batch, &mut receipt, &mut error);

    let mut snapshot = session_snapshot(session, &mut error);
    let value = snapshot_value(&snapshot);
    assert_snapshot_focus(&value, None);
    assert_eq!(value["semanticSnapshot"]["spec"]["contractId"], "accessibility");
    assert_eq!(value["semanticSnapshot"]["spec"]["revision"], "0.5");
    assert_eq!(value["semanticSnapshot"]["nodes"][0]["role"], "button");
    release_snapshot(&mut snapshot, &mut error);

    assert_dispatched_focus(session, 2, 1, 1, Some("2"), &mut error);
    assert_key_dispatch(session, b"Enter", &mut error);

    let second =
        add_second_status_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
    submit_batch(session, &second, &mut receipt, &mut error);
    drain_and_release_events(session, 1, &mut error);
    assert_dispatched_focus(session, 3, 1, 1, Some("3"), &mut error);
    assert_dispatched_focus(session, 0, 0, 0, None, &mut error);

    let mut snapshot = dispatch_focus(session, 2, 1, 1, &mut error);
    release_snapshot(&mut snapshot, &mut error);
    let removal =
        remove_status_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
    submit_batch(session, &removal, &mut receipt, &mut error);
    drain_and_release_events(session, 1, &mut error);
    assert_session_focus(session, None, &mut error);

    let mut snapshot = SytuiSnapshot::default();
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
fn concurrent_focus_and_removal(
    session: *mut SytuiSession,
    session_id: SessionId,
) -> (SytuiStatus, SytuiStatus) {
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::{Arc, Barrier};

    let start = Arc::new(Barrier::new(3));
    let shared_session = Arc::new(AtomicPtr::new(session));
    std::thread::scope(|scope| {
        let focus_barrier = Arc::clone(&start);
        let focus_session = Arc::clone(&shared_session);
        let focus = scope.spawn(move || {
            let mut snapshot = SytuiSnapshot::default();
            let mut error = SytuiError::default();
            focus_barrier.wait();
            // SAFETY: The owner remains allocated until the enclosing scope
            // joins this worker.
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
            // SAFETY: The owner remains allocated until the enclosing scope
            // joins this worker; the batch remains borrowed for this call.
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

        // Both operations start from the same barrier. Whichever obtains the
        // focus/runtime critical section first must leave node 3 focused:
        // removal clears only the deleted node, and focus routes only against
        // the post-removal engine.
        start.wait();
        (
            focus.join().unwrap_or_else(|_| unreachable!()),
            removal.join().unwrap_or_else(|_| unreachable!()),
        )
    })
}

#[test]
fn concurrent_focus_and_removal_preserve_the_actual_current_target() {
    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage, and the owners
    // remain allocated until every worker has returned.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }
    let mut session_id = 0_u64;
    // SAFETY: The live session and local output/error storage remain valid for
    // this synchronous call.
    assert_eq!(unsafe { sytui_session_id(session, &mut session_id, &mut error) }, SYTUI_STATUS_OK);
    let session_id = SessionId::new(session_id).unwrap_or_else(|_| unreachable!());
    let mut receipt = SytuiCommitReceipt::default();
    let scene = observability_batch(session_id);
    submit_batch(session, &scene, &mut receipt, &mut error);
    let second = add_second_status_batch(session_id);
    submit_batch(session, &second, &mut receipt, &mut error);
    let mut snapshot = dispatch_focus(session, 2, 1, 1, &mut error);
    release_snapshot(&mut snapshot, &mut error);

    let (focus_status, removal_status) = concurrent_focus_and_removal(session, session_id);
    assert_eq!(focus_status, SYTUI_STATUS_OK);
    assert_eq!(removal_status, SYTUI_STATUS_OK);
    assert_session_focus(session, Some("3"), &mut error);

    // SAFETY: Both slots contain owners returned by this crate.
    unsafe {
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }
}
