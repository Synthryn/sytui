use super::prelude::*;

pub(super) fn batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        }],
    )
    .expect("valid batch")
    .encode()
    .expect("encoded batch")
}

pub(super) const MAX_WORKER_YIELDS: usize = 100_000;

pub(super) fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<crate::NativeEvent> {
    wait_for_ready_events(session);
    session.drain_events_handle(maximum).expect("ready event drain")
}

pub(super) fn wait_for_ready_events(session: &NativeSession) {
    wait_for_ready_events_count(session, 1);
}

pub(super) fn wait_for_ready_events_count(session: &NativeSession, count: usize) {
    for _ in 0..MAX_WORKER_YIELDS {
        if session.pending_ready_events_handle().expect("ready event query") >= count {
            return;
        }
        std::thread::yield_now();
    }
    panic!("native worker did not publish commit completion");
}

pub(super) fn wait_for_output_capacity_backpressure(session: &NativeSession) {
    for _ in 0..MAX_WORKER_YIELDS {
        if session.state.lock().expect("state lock").output_capacity_waiting {
            return;
        }
        std::thread::yield_now();
    }
    panic!("native output worker did not wait for queue capacity");
}

pub(super) fn drain_ready_input(
    session: &NativeSession,
    maximum: u32,
) -> crate::session::InputDrain {
    let count = usize::try_from(maximum).unwrap_or(usize::MAX);
    if count > 0 {
        wait_for_ready_input_count(session, count);
    }
    session.drain_input_events_with_provenance_handle(maximum).expect("ready input drain")
}

pub(super) fn wait_for_ready_input_count(session: &NativeSession, count: usize) {
    for _ in 0..MAX_WORKER_YIELDS {
        if session.pending_ready_input_events_handle().expect("ready input query") >= count {
            return;
        }
        std::thread::yield_now();
    }
    panic!(
        "native worker did not publish input completion (ready={}, pending={})",
        session.pending_ready_input_events_handle().unwrap_or(usize::MAX),
        session.pending_input_events_handle().unwrap_or(usize::MAX)
    );
}

pub(super) fn wait_for_wake_count(wake_count: &AtomicU64, count: u64) {
    for _ in 0..MAX_WORKER_YIELDS {
        if wake_count.load(Ordering::Acquire) >= count {
            return;
        }
        std::thread::yield_now();
    }
    panic!(
        "native worker did not dispatch wake (actual={}, expected={count})",
        wake_count.load(Ordering::Acquire)
    );
}

pub(super) fn handle(node: u64) -> HostHandle {
    handle_with_generation(node, 1)
}

pub(super) fn handle_with_generation(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

pub(super) fn root_batch(transaction: u64) -> Vec<u8> {
    root_batch_with_generation(transaction, 1)
}

pub(super) fn root_batch_with_generation(transaction: u64, generation: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid root batch")
    .encode()
    .expect("encoded root batch")
}

pub(super) fn replacement_root_batch(transaction: u64, generation: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Delete { handle: handle_with_generation(1, generation - 1) },
            Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid replacement root batch")
    .encode()
    .expect("encoded replacement root batch")
}

pub(super) fn invalid_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid protocol batch")
    .encode()
    .expect("encoded batch")
}

pub(super) fn invalid_after_root_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateView { handle: handle(2), parent: handle(99) },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid protocol batch")
    .encode()
    .expect("encoded batch")
}

pub(super) fn child_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid child batch")
    .encode()
    .expect("encoded child batch")
}

pub(super) fn update_child_batch(transaction: u64) -> Vec<u8> {
    set_child_text_batch(transaction, "updated")
}

pub(super) fn set_child_text_batch(transaction: u64, text: &str) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText {
                handle: handle(2),
                text: BoundedText::try_from_str(text, sytui_protocol::MAX_TEXT_BYTES)
                    .expect("child text"),
            },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid update batch")
    .encode()
    .expect("encoded update batch")
}

pub(super) fn replacement_child_batch(transaction: u64, generation: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Delete { handle: handle_with_generation(2, generation - 1) },
            Mutation::CreateText {
                handle: handle_with_generation(2, generation),
                parent: handle(1),
                text: BoundedText::try_from_str("replacement", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("replacement text"),
            },
            Mutation::Append { parent: handle(1), child: handle_with_generation(2, generation) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("replacement child batch")
    .encode()
    .expect("encoded replacement child batch")
}

pub(super) fn recovery_child_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText {
                handle: handle_with_generation(3, 2),
                parent: handle(1),
                text: BoundedText::try_from_str("recovered", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("recovery text"),
            },
            Mutation::Append { parent: handle(1), child: handle_with_generation(3, 2) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("recovery child batch")
    .encode()
    .expect("encoded recovery child batch")
}

pub(super) fn full_frame_context(
    scene_revision: &str,
    root_epoch: &str,
    columns: u32,
    rows: u32,
) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from(scene_revision),
        root_epoch: String::from(root_epoch),
        columns,
        rows,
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
        selection: None,
    }
}

pub(super) fn custom_paint_context() -> crate::session::CommitContext {
    crate::session::CommitContext::from_napi(crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("0"),
        root_epoch: String::from("0"),
        columns: 80,
        rows: 24,
        frame: None,
        style_states: None,
        target_bindings: None,
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        reduced_motion: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        selection: None,
    })
    .expect("custom paint context")
}

pub(super) fn assert_recovery_rejects_input_and_controls(session: &NativeSession) {
    let expected = crate::BindingError::invalid_state(
        "native terminal output is desynchronized; submit a full-frame recovery commit",
    );
    assert_eq!(session.feed_input_handle(b"control").expect_err("input is rejected"), expected);
    assert_eq!(session.eof_handle().expect_err("EOF is rejected"), expected);
    assert_eq!(session.signal_handle("interrupt").expect_err("signal is rejected"), expected);
    assert_eq!(
        session
            .composition_handle("start", String::from("draft"), 0)
            .expect_err("composition is rejected"),
        expected
    );
    assert_eq!(session.resize_handle(60, 20).expect_err("resize is rejected"), expected);
    assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
    assert_eq!(session.pending_ready_input_events_handle().expect("input remains hidden"), 0);
    assert!(session.drain_input_events_with_provenance_handle(2).is_err());
}

pub(super) fn interactive_root_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("width style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("width value"),
                ),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("height", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("height style"),
                value: PropertyValue::Integer(4),
            },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("valid interactive root batch")
    .encode()
    .expect("encoded interactive root batch")
}

#[derive(Clone, Copy)]
pub(super) enum InterleavingOperation {
    Commit,
    Drain,
    ReplaceA,
    ReplaceB,
    Dispose,
}

pub(super) fn bounded_interleaving(sequence: usize) -> [InterleavingOperation; 5] {
    let mut value = sequence;
    std::array::from_fn(|_| {
        let operation = value % 5;
        value /= 5;
        match operation {
            0 => InterleavingOperation::Commit,
            1 => InterleavingOperation::Drain,
            2 => InterleavingOperation::ReplaceA,
            3 => InterleavingOperation::ReplaceB,
            _ => InterleavingOperation::Dispose,
        }
    })
}

#[expect(
    clippy::too_many_lines,
    reason = "The deterministic interleaving oracle keeps each state transition visible in one test."
)]
pub(super) fn run_bounded_interleaving(sequence: usize) {
    let session = NativeSession::with_event_limit(3);
    let wake_a = Arc::new(AtomicU64::new(0));
    let wake_b = Arc::new(AtomicU64::new(0));
    session.replace_test_wake_handler(Arc::clone(&wake_a)).expect("initial test wake handler");

    let mut disposed = false;
    let mut pending = Vec::new();
    let mut expected_wakes = 0;
    let mut expected_handler = 0;
    let mut expected_handler_wakes = [0_u64, 0_u64];

    for (step, operation) in bounded_interleaving(sequence).into_iter().enumerate() {
        match operation {
            InterleavingOperation::Commit => {
                let transaction = sequence as u64 * 5 + step as u64 + 1;
                let result = session.commit_handle(&batch(transaction));
                if disposed {
                    assert_eq!(
                        result.expect_err("disposed commit must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else if pending.len() == 3 {
                    assert_eq!(
                        result.expect_err("full queue commit must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else {
                    let acknowledgement = result.expect("commit accepted");
                    let woke = pending.is_empty();
                    assert!(acknowledgement.accepted);
                    assert_eq!(acknowledgement.transaction, transaction.to_string());
                    assert_eq!(
                        usize::try_from(acknowledgement.queued).unwrap_or(usize::MAX),
                        pending.len() + 1
                    );
                    assert_eq!(acknowledgement.woke, woke);
                    pending.push(transaction);
                    if woke {
                        expected_wakes += 1;
                        expected_handler_wakes[expected_handler] += 1;
                    }
                }
            }
            InterleavingOperation::Drain => {
                let maximum = u32::try_from(step % 3).unwrap_or(0);
                if disposed {
                    let result = session.drain_events_handle(maximum);
                    assert_eq!(
                        result.expect_err("disposed drain must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else {
                    let count = usize::try_from(maximum).unwrap_or(usize::MAX).min(pending.len());
                    if count > 0 {
                        wait_for_ready_events_count(&session, count);
                    }
                    let mut events = session.drain_events_handle(maximum).expect("drain accepted");
                    assert_eq!(events.len(), count);
                    for expected_transaction in pending.drain(..count) {
                        let event = events.remove(0);
                        assert_eq!(event.transaction, expected_transaction.to_string());
                        assert_eq!(event.node_count, 0);
                    }
                }
            }
            InterleavingOperation::ReplaceA | InterleavingOperation::ReplaceB => {
                let replacement = match operation {
                    InterleavingOperation::ReplaceA => Arc::clone(&wake_a),
                    InterleavingOperation::ReplaceB => Arc::clone(&wake_b),
                    InterleavingOperation::Commit
                    | InterleavingOperation::Drain
                    | InterleavingOperation::Dispose => unreachable!(),
                };
                let replacement_index = match operation {
                    InterleavingOperation::ReplaceA => 0,
                    InterleavingOperation::ReplaceB => 1,
                    InterleavingOperation::Commit
                    | InterleavingOperation::Drain
                    | InterleavingOperation::Dispose => unreachable!(),
                };
                let result = session.replace_test_wake_handler(replacement);
                if disposed {
                    assert_eq!(
                        result.expect_err("disposed replacement must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else {
                    result.expect("wake handler replacement");
                    expected_handler = replacement_index;
                    if session.pending_ready_events_handle().expect("ready event query") > 0 {
                        expected_handler_wakes[expected_handler] += 1;
                    }
                }
            }
            InterleavingOperation::Dispose => {
                let result = session.dispose_handle();
                if disposed {
                    result.expect("repeated dispose is a no-op");
                } else {
                    result.expect("dispose succeeds");
                    disposed = true;
                    pending.clear();
                    expected_wakes = 0;
                }
            }
        }

        if disposed {
            assert_eq!(session.wake_count_handle(), 0);
            assert_eq!(
                session
                    .pending_events_handle()
                    .expect_err("disposed pending query must fail")
                    .kind(),
                BindingErrorKind::InvalidState
            );
        } else {
            assert_eq!(session.pending_events_handle().expect("pending query"), pending.len());
            assert_eq!(session.wake_count_handle(), expected_wakes);
        }
        assert!(wake_a.load(Ordering::Acquire) >= expected_handler_wakes[0]);
        assert!(wake_b.load(Ordering::Acquire) >= expected_handler_wakes[1]);
    }
}
