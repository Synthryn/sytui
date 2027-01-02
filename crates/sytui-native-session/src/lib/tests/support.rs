use super::prelude::*;

pub(crate) trait TestValueExt<T> {
    #[track_caller]
    fn assert_value(self, message: &str) -> T;
}

impl<T, E: std::fmt::Debug> TestValueExt<T> for Result<T, E> {
    #[track_caller]
    fn assert_value(self, message: &str) -> T {
        match self {
            Ok(value) => value,
            Err(error) => unreachable!("{message}: {error:?}"),
        }
    }
}

impl<T> TestValueExt<T> for Option<T> {
    #[track_caller]
    fn assert_value(self, message: &str) -> T {
        match self {
            Some(value) => value,
            None => unreachable!("{message}"),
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
        match self {
            Err(error) => error,
            Ok(value) => unreachable!("{message}: {value:?}"),
        }
    }
}

pub(super) fn bounded_text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("bounded text")
}

/// Encodes `operations` as one batch committed by `transaction`.
pub(super) fn wire(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("encoded batch")
}

pub(super) fn batch(transaction: u64) -> Vec<u8> {
    wire(transaction, Vec::new())
}

/// Settlement is bounded by time, not by yield count: instrumented builds
/// (`AddressSanitizer`) run the worker several times slower.
const WORKER_SETTLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[expect(
    clippy::disallowed_methods,
    reason = "Test synchronization bounds worker settlement by wall-clock time, not by scheduler yields."
)]
pub(super) fn worker_settles(mut condition: impl FnMut() -> bool) -> bool {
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

/// A session whose worker misses the shutdown deadline stays undisposed until a later dispose.
#[track_caller]
#[expect(
    clippy::disallowed_methods,
    reason = "Test synchronization bounds the documented disposal retry by wall-clock time."
)]
pub(super) fn dispose_with_retry(session: &NativeSession) {
    const INCOMPLETE: &str =
        "native session shutdown did not complete before the shutdown deadline";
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

/// Waits for the wake of an outcome that is already visible: the worker publishes the outcome first
/// and sends its wake after, both under this lock.
#[track_caller]
pub(super) fn wait_for_sent_wakes(session: &NativeSession) {
    drop(session.wake_dispatch.lock().assert_value("wake dispatch lock"));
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
    wire(transaction, vec![Mutation::CreateRoot { handle: handle(1) }])
}

pub(super) fn replacement_root_batch(transaction: u64, generation: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![
            Mutation::Delete { handle: handle_with_generation(1, generation - 1) },
            Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
        ],
    )
}

pub(super) fn invalid_batch(transaction: u64) -> Vec<u8> {
    wire(transaction, vec![Mutation::CreateView { handle: handle(2), parent: handle(1) }])
}

pub(super) fn invalid_after_root_batch(transaction: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![
            Mutation::CreateView { handle: handle(2), parent: handle(99) },
            Mutation::Append { parent: handle(1), child: handle(2) },
        ],
    )
}

pub(super) fn child_batch(transaction: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: bounded_text("ready"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
        ],
    )
}

pub(super) fn update_child_batch(transaction: u64) -> Vec<u8> {
    set_child_text_batch(transaction, "updated")
}

pub(super) fn set_child_text_batch(transaction: u64, text: &str) -> Vec<u8> {
    wire(transaction, vec![Mutation::SetText { handle: handle(2), text: bounded_text(text) }])
}

pub(super) fn replacement_child_batch(transaction: u64, generation: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![
            Mutation::Delete { handle: handle_with_generation(2, generation - 1) },
            Mutation::CreateText {
                handle: handle_with_generation(2, generation),
                parent: handle(1),
                text: bounded_text("replacement"),
            },
            Mutation::Append { parent: handle(1), child: handle_with_generation(2, generation) },
        ],
    )
}

pub(super) fn recovery_child_batch(transaction: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![
            Mutation::CreateText {
                handle: handle_with_generation(3, 2),
                parent: handle(1),
                text: bounded_text("recovered"),
            },
            Mutation::Append { parent: handle(1), child: handle_with_generation(3, 2) },
        ],
    )
}

/// Session 1 at the given geometry with every optional field unset.
pub(super) fn commit_context(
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
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        selection: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        delta: None,
    }
}

/// A full-frame recovery of transaction 2.
pub(super) fn full_frame_context(
    scene_revision: &str,
    root_epoch: &str,
    columns: u32,
    rows: u32,
) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        full_frame: Some(true),
        recovery_of_transaction: Some(String::from("2")),
        ..commit_context(scene_revision, root_epoch, columns, rows)
    }
}

/// `context` with an ANSI output profile and a plain cursor.
pub(super) fn with_ansi_output(context: crate::NativeCommitContext) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        profile: Some(crate::NativeOutputProfile {
            kind: String::from("ansi"),
            name: None,
            color_depth: None,
            no_color: None,
            osc8: None,
            text_sizing: None,
        }),
        modes: Some(crate::NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: true,
            mouse: false,
        }),
        ..context
    }
}

pub(super) fn target_binding(
    public_node: u64,
    native_node: u64,
    generation: u64,
) -> crate::NativeTargetBinding {
    crate::NativeTargetBinding {
        public_node: public_node.to_string(),
        native_node: native_node.to_string(),
        generation: generation.to_string(),
    }
}

pub(super) fn assert_recovery_rejects_input_and_controls(session: &NativeSession) {
    let expected = crate::BindingError::output_recovering(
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
    wire(
        transaction,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded_text("width"),
                value: PropertyValue::Text(bounded_text("cells:8")),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded_text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: bounded_text("ready"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
        ],
    )
}

#[derive(Clone, Copy)]
enum InterleavingOperation {
    Commit,
    Drain,
    ReplaceA,
    ReplaceB,
    Dispose,
}

fn bounded_interleaving(sequence: usize) -> [InterleavingOperation; 5] {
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

struct InterleavingOracle {
    session: NativeSession,
    wake_a: Arc<AtomicU64>,
    wake_b: Arc<AtomicU64>,
    disposed: bool,
    pending: Vec<u64>,
    expected_wakes: u64,
    expected_handler: usize,
    expected_handler_wakes: [u64; 2],
}

impl InterleavingOracle {
    fn new() -> Self {
        let session = NativeSession::with_event_limit(3);
        let wake_a = Arc::new(AtomicU64::new(0));
        let wake_b = Arc::new(AtomicU64::new(0));
        session
            .replace_test_wake_handler(Arc::clone(&wake_a))
            .assert_value("initial test wake handler");
        Self {
            session,
            wake_a,
            wake_b,
            disposed: false,
            pending: Vec::new(),
            expected_wakes: 0,
            expected_handler: 0,
            expected_handler_wakes: [0_u64, 0_u64],
        }
    }

    fn commit(&mut self, transaction: u64) {
        let result = self.session.commit_handle(&batch(transaction));
        if self.disposed {
            assert_eq!(
                result.assert_error("disposed commit must fail").kind(),
                BindingErrorKind::InvalidState
            );
        } else if self.pending.len() == 3 {
            assert_eq!(
                result.assert_error("full queue commit must fail").kind(),
                BindingErrorKind::InvalidState
            );
        } else {
            let acknowledgement = result.assert_value("commit accepted");
            let woke = self.pending.is_empty();
            assert!(acknowledgement.accepted);
            assert_eq!(acknowledgement.transaction, transaction.to_string());
            assert_eq!(
                usize::try_from(acknowledgement.queued).unwrap_or(usize::MAX),
                self.pending.len() + 1
            );
            assert_eq!(acknowledgement.woke, woke);
            self.pending.push(transaction);
            if woke {
                self.expected_wakes += 1;
                self.expected_handler_wakes[self.expected_handler] += 1;
            }
        }
    }

    fn drain(&mut self, step: usize) {
        let maximum = u32::try_from(step % 3).unwrap_or(0);
        if self.disposed {
            let result = self.session.drain_events_handle(maximum);
            assert_eq!(
                result.assert_error("disposed drain must fail").kind(),
                BindingErrorKind::InvalidState
            );
        } else {
            let count = usize::try_from(maximum).unwrap_or(usize::MAX).min(self.pending.len());
            if count > 0 {
                wait_for_ready_events_count(&self.session, count);
            }
            let mut events =
                self.session.drain_events_handle(maximum).assert_value("drain accepted");
            assert_eq!(events.len(), count);
            for expected_transaction in self.pending.drain(..count) {
                let event = events.remove(0);
                assert_eq!(event.transaction, expected_transaction.to_string());
                assert_eq!(event.node_count, 0);
            }
        }
    }

    fn replace(&mut self, operation: InterleavingOperation) {
        let (replacement, replacement_index) = match operation {
            InterleavingOperation::ReplaceA => (Arc::clone(&self.wake_a), 0),
            InterleavingOperation::ReplaceB => (Arc::clone(&self.wake_b), 1),
            InterleavingOperation::Commit
            | InterleavingOperation::Drain
            | InterleavingOperation::Dispose => unreachable!(),
        };
        let result = self.session.replace_test_wake_handler(replacement);
        if self.disposed {
            assert_eq!(
                result.assert_error("disposed replacement must fail").kind(),
                BindingErrorKind::InvalidState
            );
        } else {
            result.assert_value("wake handler replacement");
            self.expected_handler = replacement_index;
            if self.session.pending_ready_events_handle().assert_value("ready event query") > 0 {
                self.expected_handler_wakes[self.expected_handler] += 1;
            }
        }
    }

    fn dispose(&mut self) {
        if self.disposed {
            self.session.dispose_handle().assert_value("repeated dispose is a no-op");
        } else {
            dispose_with_retry(&self.session);
            self.disposed = true;
            self.pending.clear();
            self.expected_wakes = 0;
        }
    }

    fn check_state(&self) {
        if self.disposed {
            assert_eq!(self.session.wake_count_handle(), 0);
            assert_eq!(
                self.session
                    .pending_events_handle()
                    .assert_error("disposed pending query must fail")
                    .kind(),
                BindingErrorKind::InvalidState
            );
        } else {
            assert_eq!(
                self.session.pending_events_handle().assert_value("pending query"),
                self.pending.len()
            );
            assert_eq!(self.session.wake_count_handle(), self.expected_wakes);
        }
        assert!(self.wake_a.load(Ordering::Acquire) >= self.expected_handler_wakes[0]);
        assert!(self.wake_b.load(Ordering::Acquire) >= self.expected_handler_wakes[1]);
    }
}

pub(super) fn run_bounded_interleaving(sequence: usize) {
    let mut oracle = InterleavingOracle::new();
    for (step, operation) in bounded_interleaving(sequence).into_iter().enumerate() {
        match operation {
            InterleavingOperation::Commit => {
                oracle.commit(sequence as u64 * 5 + step as u64 + 1);
            }
            InterleavingOperation::Drain => oracle.drain(step),
            InterleavingOperation::ReplaceA | InterleavingOperation::ReplaceB => {
                oracle.replace(operation);
            }
            InterleavingOperation::Dispose => oracle.dispose(),
        }
        oracle.check_state();
    }
}
