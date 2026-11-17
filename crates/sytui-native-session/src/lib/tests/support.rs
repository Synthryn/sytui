use super::prelude::*;

pub(crate) trait TestValueExt<T> {
    #[track_caller]
    fn assert_value(self, message: &str) -> T;
}

impl<T, E: std::fmt::Debug> TestValueExt<T> for Result<T, E> {
    #[track_caller]
    fn assert_value(self, message: &str) -> T {
        if let Err(error) = &self {
            assert!(self.is_ok(), "{message}: {error:?}");
        }
        match self {
            Ok(value) => value,
            Err(_) => unreachable!(),
        }
    }
}

impl<T> TestValueExt<T> for Option<T> {
    #[track_caller]
    fn assert_value(self, message: &str) -> T {
        if self.is_none() {
            assert!(self.is_some(), "{message}");
        }
        match self {
            Some(value) => value,
            None => unreachable!(),
        }
    }
}

pub(crate) trait TestErrorExt<E> {
    #[track_caller]
    fn assert_error(self, message: &str) -> E;
}

impl<T: std::fmt::Debug, E> TestErrorExt<E> for Result<T, E> {
    #[track_caller]
    fn assert_error(self, message: &str) -> E {
        if let Ok(value) = &self {
            assert!(self.is_err(), "{message}: {value:?}");
        }
        match self {
            Err(error) => error,
            Ok(_) => unreachable!(),
        }
    }
}

pub(super) fn batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit {
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        }],
    )
    .assert_value("valid batch")
    .encode()
    .assert_value("encoded batch")
}

/// Wall-clock bound for the worker to publish an observable state under load.
///
/// Instrumented builds (`AddressSanitizer`) run the worker several times slower
/// than a yield-count budget assumes, so settlement is bounded by time instead.
const WORKER_SETTLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[expect(
    clippy::disallowed_methods,
    reason = "Test synchronization bounds worker settlement by wall-clock time, not by scheduler yields."
)]
fn worker_settles(mut condition: impl FnMut() -> bool) -> bool {
    let deadline = std::time::Instant::now() + WORKER_SETTLE_TIMEOUT;
    loop {
        if condition() {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::yield_now();
    }
}

/// Dispose through the documented retry contract: a session whose worker has
/// not quiesced inside the shutdown deadline reports that incomplete state and
/// is not marked disposed, and a later dispose completes it.
#[track_caller]
#[expect(
    clippy::disallowed_methods,
    reason = "Test synchronization bounds the documented disposal retry by wall-clock time."
)]
pub(super) fn dispose_with_retry(session: &NativeSession) {
    const INCOMPLETE: &str = "native session worker did not quiesce before the shutdown deadline";
    let deadline = std::time::Instant::now() + WORKER_SETTLE_TIMEOUT;
    loop {
        match session.dispose_handle() {
            Ok(()) => return,
            Err(error) => {
                assert_eq!(error.message(), INCOMPLETE, "dispose failed for another reason");
                assert!(
                    !session.is_disposed_handle().assert_value("incomplete disposal state"),
                    "an incomplete disposal must not report disposed"
                );
                assert!(
                    std::time::Instant::now() < deadline,
                    "disposal never completed after the documented retry"
                );
            }
        }
    }
}

#[track_caller]
pub(super) fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<crate::NativeEvent> {
    wait_for_ready_events(session);
    session.drain_events_handle(maximum).assert_value("ready event drain")
}

#[track_caller]
pub(super) fn wait_for_ready_events(session: &NativeSession) {
    wait_for_ready_events_count(session, 1);
}

#[track_caller]
pub(super) fn wait_for_ready_events_count(session: &NativeSession, count: usize) {
    let completed = worker_settles(|| {
        session.pending_ready_events_handle().assert_value("ready event query") >= count
    });
    assert!(completed, "native worker did not publish commit completion");
}

#[track_caller]
pub(super) fn wait_for_output_capacity_backpressure(session: &NativeSession) {
    let completed =
        worker_settles(|| session.state.lock().assert_value("state lock").output_capacity_waiting);
    assert!(completed, "native output worker did not wait for queue capacity");
}

#[track_caller]
pub(super) fn drain_ready_input(
    session: &NativeSession,
    maximum: u32,
) -> crate::session::InputDrain {
    let count = usize::try_from(maximum).unwrap_or(usize::MAX);
    if count > 0 {
        wait_for_ready_input_count(session, count);
    }
    session.drain_input_events_with_provenance_handle(maximum).assert_value("ready input drain")
}

#[track_caller]
pub(super) fn wait_for_ready_input_count(session: &NativeSession, count: usize) {
    let completed = worker_settles(|| {
        session.pending_ready_input_events_handle().assert_value("ready input query") >= count
    });
    assert!(
        completed,
        "native worker did not publish input completion (ready={}, pending={})",
        session.pending_ready_input_events_handle().unwrap_or(usize::MAX),
        session.pending_input_events_handle().unwrap_or(usize::MAX)
    );
}

#[track_caller]
pub(super) fn wait_for_wake_count(wake_count: &AtomicU64, count: u64) {
    let completed = worker_settles(|| wake_count.load(Ordering::Acquire) >= count);
    assert!(
        completed,
        "native worker did not dispatch wake (actual={}, expected={count})",
        wake_count.load(Ordering::Acquire)
    );
}

pub(super) fn handle(node: u64) -> HostHandle {
    handle_with_generation(node, 1)
}

pub(super) fn handle_with_generation(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).assert_value("session"),
        NodeId::new(node).assert_value("node"),
        NodeGeneration::new(generation).assert_value("generation"),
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
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid root batch")
    .encode()
    .assert_value("encoded root batch")
}

pub(super) fn replacement_root_batch(transaction: u64, generation: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Delete { handle: handle_with_generation(1, generation - 1) },
            Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid replacement root batch")
    .encode()
    .assert_value("encoded replacement root batch")
}

pub(super) fn invalid_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid protocol batch")
    .encode()
    .assert_value("encoded batch")
}

pub(super) fn invalid_after_root_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateView { handle: handle(2), parent: handle(99) },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid protocol batch")
    .encode()
    .assert_value("encoded batch")
}

pub(super) fn child_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid child batch")
    .encode()
    .assert_value("encoded child batch")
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
                    .assert_value("child text"),
            },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid update batch")
    .encode()
    .assert_value("encoded update batch")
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
                    .assert_value("replacement text"),
            },
            Mutation::Append { parent: handle(1), child: handle_with_generation(2, generation) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("replacement child batch")
    .encode()
    .assert_value("encoded replacement child batch")
}

pub(super) fn recovery_child_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText {
                handle: handle_with_generation(3, 2),
                parent: handle(1),
                text: BoundedText::try_from_str("recovered", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("recovery text"),
            },
            Mutation::Append { parent: handle(1), child: handle_with_generation(3, 2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("recovery child batch")
    .encode()
    .assert_value("encoded recovery child batch")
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
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        delta: None,
    }
}

pub(super) fn assert_recovery_rejects_input_and_controls(session: &NativeSession) {
    let expected = crate::BindingError::invalid_state(
        "native terminal output is desynchronized; submit a full-frame recovery commit",
    );
    assert_eq!(session.feed_input_handle(b"control").assert_error("input is rejected"), expected);
    assert_eq!(session.eof_handle().assert_error("EOF is rejected"), expected);
    assert_eq!(session.signal_handle("interrupt").assert_error("signal is rejected"), expected);
    assert_eq!(
        session
            .composition_handle("start", String::from("draft"), 0)
            .assert_error("composition is rejected"),
        expected
    );
    assert_eq!(session.resize_handle(60, 20).assert_error("resize is rejected"), expected);
    assert_eq!(session.pending_input_events_handle().assert_value("queued input count"), 2);
    assert_eq!(session.pending_ready_input_events_handle().assert_value("input remains hidden"), 0);
    session.drain_input_events_with_provenance_handle(2).assert_error("drain is rejected");
}

pub(super) fn interactive_root_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("width style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                        .assert_value("width value"),
                ),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("height", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("height style"),
                value: PropertyValue::Integer(4),
            },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("valid interactive root batch")
    .encode()
    .assert_value("encoded interactive root batch")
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
    session
        .replace_test_wake_handler(Arc::clone(&wake_a))
        .assert_value("initial test wake handler");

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
                        result.assert_error("disposed commit must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else if pending.len() == 3 {
                    assert_eq!(
                        result.assert_error("full queue commit must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else {
                    let acknowledgement = result.assert_value("commit accepted");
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
                        result.assert_error("disposed drain must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else {
                    let count = usize::try_from(maximum).unwrap_or(usize::MAX).min(pending.len());
                    if count > 0 {
                        wait_for_ready_events_count(&session, count);
                    }
                    let mut events =
                        session.drain_events_handle(maximum).assert_value("drain accepted");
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
                        result.assert_error("disposed replacement must fail").kind(),
                        BindingErrorKind::InvalidState
                    );
                } else {
                    result.assert_value("wake handler replacement");
                    expected_handler = replacement_index;
                    if session.pending_ready_events_handle().assert_value("ready event query") > 0 {
                        expected_handler_wakes[expected_handler] += 1;
                    }
                }
            }
            InterleavingOperation::Dispose => {
                if disposed {
                    session.dispose_handle().assert_value("repeated dispose is a no-op");
                } else {
                    dispose_with_retry(&session);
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
                    .assert_error("disposed pending query must fail")
                    .kind(),
                BindingErrorKind::InvalidState
            );
        } else {
            assert_eq!(
                session.pending_events_handle().assert_value("pending query"),
                pending.len()
            );
            assert_eq!(session.wake_count_handle(), expected_wakes);
        }
        assert!(wake_a.load(Ordering::Acquire) >= expected_handler_wakes[0]);
        assert!(wake_b.load(Ordering::Acquire) >= expected_handler_wakes[1]);
    }
}

#[test]
fn assertion_failure_reports_the_call_site() {
    use std::{
        panic::{self},
        sync::{Arc, Mutex},
        thread,
    };

    type PanicHook = Box<dyn Fn(&panic::PanicHookInfo<'_>) + Send + Sync + 'static>;
    static PANIC_HOOK_LOCK: Mutex<()> = Mutex::new(());

    let _hook_guard = PANIC_HOOK_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let previous_hook: Arc<Mutex<Option<PanicHook>>> =
        Arc::new(Mutex::new(Some(panic::take_hook())));
    let hook_for_other_threads = Arc::clone(&previous_hook);
    let panic_record = Arc::new(Mutex::new(None));
    let record_for_hook = Arc::clone(&panic_record);
    let test_thread = thread::current().id();

    panic::set_hook(Box::new(move |info| {
        if thread::current().id() == test_thread {
            if let Some(location) = info.location() {
                let payload = info
                    .payload()
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| {
                        info.payload().downcast_ref::<&str>().map(|message| (*message).to_owned())
                    })
                    .unwrap_or_else(|| "<non-string panic payload>".to_owned());
                *record_for_hook.lock().unwrap_or_else(std::sync::PoisonError::into_inner) =
                    Some((location.file().to_owned(), location.line(), payload));
            }
        } else if let Some(previous_hook) = hook_for_other_threads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
        {
            previous_hook(info);
        }
    }));

    let expected_file = file!();
    let expected_line = line!() + 2;
    let outcome = panic::catch_unwind(|| {
        Result::<(), &str>::Err("forced debug value").assert_value("forced assertion failure");
    });

    drop(panic::take_hook());
    let previous_hook =
        previous_hook.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
    let hook_restored = if let Some(previous_hook) = previous_hook {
        panic::set_hook(previous_hook);
        true
    } else {
        false
    };

    assert!(outcome.is_err(), "forced assertion should panic");
    assert!(hook_restored, "previous panic hook should be restored");
    let record = panic_record.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
    assert!(record.is_some(), "assertion panic should report a source location");
    let (file, line, message) = record.unwrap_or_default();
    assert!(file.ends_with(expected_file), "unexpected panic file: {file}");
    assert_eq!(line, expected_line, "panic should point to the assertion call");
    assert!(message.contains("forced assertion failure"));
    assert!(message.contains("forced debug value"));
}
