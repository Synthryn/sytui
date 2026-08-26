//! Private Node-API entry surface for the SyTUI native session.
//!
//! This crate owns only the JavaScript-facing handle and error conversion. The
//! engine and terminal state remain behind that handle; protocol bytes are not
//! exposed here.

use std::collections::VecDeque;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};

use napi::{
    Error as NapiError, Status,
    bindgen_prelude::{Buffer, Function},
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;
use sytui_engine::Engine;
use sytui_protocol::{MAX_PENDING_COMMITS, Mutation, MutationBatch};

const DEFAULT_EVENT_LIMIT: usize = MAX_PENDING_COMMITS as usize;
type WakeHandler = Arc<ThreadsafeFunction<(), (), (), Status>>;

/// Result returned by binding-internal operations before Node-API conversion.
pub type BindingResult<T> = Result<T, BindingError>;

/// Stable categories used when converting native failures to Node-API errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingErrorKind {
    /// The caller supplied an invalid argument or batch.
    InvalidInput,
    /// The operation is not valid for the handle's lifecycle state.
    InvalidState,
    /// The requested native capability is not available.
    Unsupported,
    /// The binding encountered an unexpected internal failure.
    Internal,
}

impl BindingErrorKind {
    const fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "SYTUI_NAPI_INVALID_INPUT",
            Self::InvalidState => "SYTUI_NAPI_INVALID_STATE",
            Self::Unsupported => "SYTUI_NAPI_UNSUPPORTED",
            Self::Internal => "SYTUI_NAPI_INTERNAL",
        }
    }

    const fn status(self) -> Status {
        match self {
            Self::InvalidInput | Self::InvalidState => Status::InvalidArg,
            Self::Unsupported | Self::Internal => Status::GenericFailure,
        }
    }
}

/// Typed error produced by the private binding boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BindingError {
    kind: BindingErrorKind,
    message: String,
}

impl BindingError {
    /// Creates a typed binding error.
    pub fn new(kind: BindingErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Creates an invalid-input error.
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::InvalidInput, message)
    }

    /// Creates an invalid-state error.
    pub fn invalid_state(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::InvalidState, message)
    }

    /// Creates an unsupported-operation error.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::Unsupported, message)
    }

    /// Creates an internal error.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::Internal, message)
    }

    /// Returns the typed category of this error.
    pub const fn kind(&self) -> BindingErrorKind {
        self.kind
    }

    /// Returns the diagnostic detail before Node-API conversion.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl From<BindingError> for NapiError {
    fn from(error: BindingError) -> Self {
        let reason = format!("{}: {}", error.kind.code(), error.message);
        Self::new(error.kind.status(), reason)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SemanticEvent {
    transaction: u64,
    node_count: usize,
}

#[derive(Debug)]
struct SessionState {
    disposed: bool,
    engine: Engine,
    pending: VecDeque<MutationBatch>,
    event_limit: usize,
}

impl Default for SessionState {
    fn default() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }
}

impl SessionState {
    fn with_event_limit(event_limit: usize) -> Self {
        Self {
            disposed: false,
            engine: Engine::new(),
            pending: VecDeque::new(),
            event_limit: event_limit.max(1),
        }
    }
}

impl SessionState {
    fn dispose(&mut self) -> BindingResult<()> {
        if self.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }

        self.disposed = true;
        self.pending = VecDeque::new();
        self.engine = Engine::new();
        Ok(())
    }
}

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
#[napi]
pub struct NativeSession {
    state: Arc<Mutex<SessionState>>,
    wake_count: Arc<AtomicU64>,
    wake_handler: Arc<Mutex<Option<WakeHandler>>>,
    wake_dispatch: Arc<Mutex<()>>,
}

impl NativeSession {
    fn new_handle() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }

    fn with_event_limit(event_limit: usize) -> Self {
        Self {
            state: Arc::new(Mutex::new(SessionState::with_event_limit(event_limit))),
            wake_count: Arc::new(AtomicU64::new(0)),
            wake_handler: Arc::new(Mutex::new(None)),
            wake_dispatch: Arc::new(Mutex::new(())),
        }
    }

    fn dispatch_wake(&self) -> BindingResult<()> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        self.dispatch_wake_locked()
    }

    fn dispatch_wake_locked(&self) -> BindingResult<()> {
        let wake_handler = {
            let handler = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler.as_ref().cloned()
        };
        if let Some(wake_handler) = wake_handler {
            let _ = wake_handler.call(Ok(()), ThreadsafeFunctionCallMode::NonBlocking);
        }
        Ok(())
    }

    fn dispose_handle(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        state.dispose()?;
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let mut wake_handler = self
            .wake_handler
            .lock()
            .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
        if let Some(wake_handler) = wake_handler.take() {
            abort_wake_handler(wake_handler)?;
        }
        self.wake_count.store(0, Ordering::Release);
        Ok(())
    }

    fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed)
    }

    fn commit_handle(&self, bytes: &[u8]) -> BindingResult<CommitAck> {
        let batch = MutationBatch::decode(bytes).map_err(|error| {
            BindingError::invalid_input(format!("invalid mutation batch: {error}"))
        })?;
        let transaction = batch
            .operations()
            .iter()
            .find_map(|operation| match operation {
                Mutation::Commit { transaction } => Some(transaction.get()),
                _ => None,
            })
            .ok_or_else(|| BindingError::invalid_input("mutation batch has no commit"))?;

        let (queued, should_wake) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            if state.pending.len() >= state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let was_empty = state.pending.is_empty();
            state.pending.push_back(batch);
            (state.pending.len(), was_empty)
        };

        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake()?;
        }

        Ok(CommitAck {
            accepted: true,
            transaction: transaction.to_string(),
            queued: queued as u32,
            woke: should_wake,
        })
    }

    fn drain_events_handle(&self, maximum: u32) -> BindingResult<Vec<NativeEvent>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("event drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let count = maximum.min(state.pending.len());
        let mut events = Vec::with_capacity(count);
        for _ in 0..count {
            let batch = state
                .pending
                .pop_front()
                .ok_or_else(|| BindingError::internal("native session pending queue changed"))?;
            let transaction = batch
                .operations()
                .iter()
                .find_map(|operation| match operation {
                    Mutation::Commit { transaction } => Some(transaction.get()),
                    _ => None,
                })
                .ok_or_else(|| BindingError::internal("admitted mutation batch has no commit"))?;
            state.engine.apply_batch(&batch).map_err(|error| {
                BindingError::invalid_input(format!(
                    "mutation batch rejected during execution: {error}"
                ))
            })?;
            let node_count = state.engine.node_count();
            events.push(NativeEvent::from(SemanticEvent { transaction, node_count }));
        }
        Ok(events)
    }

    fn wake_count_handle(&self) -> u64 {
        self.wake_count.load(Ordering::Acquire)
    }

    fn pending_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending.len())
    }

    fn set_wake_handler_handle(&self, function: Option<Function<'_, (), ()>>) -> napi::Result<()> {
        let wake_handler: Option<WakeHandler> = function
            .map(|function| {
                function
                    .build_threadsafe_function::<()>()
                    .callee_handled::<true>()
                    .build_callback(|_| Ok(()))
            })
            .transpose()?
            .map(Arc::new);
        let state = self
            .state
            .lock()
            .map_err(|_| NapiError::from_reason("native session state lock is poisoned"))?;
        if state.disposed && wake_handler.is_some() {
            return Err(BindingError::invalid_state(
                "cannot install a wake handler on a disposed native session",
            )
            .into());
        }
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| NapiError::from_reason("native session wake dispatch lock is poisoned"))?;
        let mut handler = self
            .wake_handler
            .lock()
            .map_err(|_| NapiError::from_reason("native session wake lock is poisoned"))?;
        if let Some(previous) = handler.take() {
            abort_wake_handler(previous).map_err(NapiError::from)?;
        }
        *handler = wake_handler;
        let should_rearm = !state.pending.is_empty() && handler.is_some();
        drop(handler);
        drop(state);
        if should_rearm {
            self.dispatch_wake_locked().map_err(NapiError::from)?;
        }
        Ok(())
    }
}

#[allow(deprecated)]
fn abort_wake_handler(wake_handler: WakeHandler) -> BindingResult<()> {
    Arc::try_unwrap(wake_handler)
        .map_err(|_| BindingError::internal("native session wake handler is still in use"))?
        .abort()
        .map_err(|error| {
            BindingError::internal(format!("failed to abort native wake handler: {error}"))
        })
}

/// Synchronous acknowledgement returned after a mutation batch is accepted.
#[derive(Debug)]
#[napi(object)]
pub struct CommitAck {
    pub accepted: bool,
    pub transaction: String,
    pub queued: u32,
    pub woke: bool,
}

/// A semantic native event awaiting host-side callback routing.
#[derive(Debug)]
#[napi(object)]
pub struct NativeEvent {
    pub kind: String,
    pub transaction: String,
    pub node_count: u32,
}

impl From<SemanticEvent> for NativeEvent {
    fn from(event: SemanticEvent) -> Self {
        Self {
            kind: String::from("commit"),
            transaction: event.transaction.to_string(),
            node_count: event.node_count as u32,
        }
    }
}

impl Default for NativeSession {
    fn default() -> Self {
        Self::new_handle()
    }
}

#[napi]
impl NativeSession {
    /// Creates an empty native session handle.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::new_handle()
    }

    /// Releases the native session exactly once.
    #[napi]
    pub fn dispose(&self) -> napi::Result<()> {
        self.dispose_handle().map_err(Into::into)
    }

    /// Reports whether this handle has completed disposal.
    #[napi]
    pub fn is_disposed(&self) -> napi::Result<bool> {
        self.is_disposed_handle().map_err(Into::into)
    }

    /// Accepts a bounded mutation batch without waiting for rendering.
    #[napi]
    pub fn commit(&self, bytes: Buffer) -> napi::Result<CommitAck> {
        self.commit_handle(bytes.as_ref()).map_err(Into::into)
    }

    /// Drains at most the requested number of semantic events.
    #[napi]
    pub fn drain_events(&self, maximum: u32) -> napi::Result<Vec<NativeEvent>> {
        self.drain_events_handle(maximum).map_err(Into::into)
    }

    /// Returns the number of empty-to-nonempty queue wake transitions.
    #[napi]
    pub fn wake_count(&self) -> i64 {
        i64::try_from(self.wake_count_handle()).unwrap_or(i64::MAX)
    }

    /// Reports the number of semantic events waiting for the host.
    #[napi]
    pub fn pending_events(&self) -> napi::Result<u32> {
        self.pending_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Installs or clears the payload-free event-loop wake handler.
    #[napi]
    pub fn set_wake_handler(&self, function: Option<Function<'_, (), ()>>) -> napi::Result<()> {
        self.set_wake_handler_handle(function)
    }
}

/// Creates an opaque native session handle without exposing native state.
#[napi]
pub fn create() -> NativeSession {
    NativeSession::new_handle()
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Barrier};

    use super::{BindingError, BindingErrorKind, NativeSession};
    use napi::{Error as NapiError, Status};
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_PENDING_COMMITS, Mutation,
        MutationBatch, NodeGeneration, NodeId, SessionId, TransactionId,
    };

    #[test]
    fn creates_an_opaque_handle_in_the_active_state() {
        let session = NativeSession::new();

        assert!(!session.is_disposed_handle().expect("state lock"));
    }

    #[test]
    fn exported_create_and_dispose_surface_round_trips_the_handle() {
        let session = super::create();

        assert!(!session.is_disposed().expect("new handle state is readable"));
        session.dispose().expect("first disposal succeeds");
        assert!(session.is_disposed().expect("disposed handle state is readable"));
    }

    #[test]
    fn disposal_is_explicit_and_repeated_disposal_is_typed() {
        let session = NativeSession::new();

        session.dispose_handle().expect("first dispose succeeds");
        assert!(session.is_disposed_handle().expect("state lock"));

        let error = session.dispose_handle().expect_err("second dispose is rejected");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(error.message(), "native session is already disposed");
    }

    #[test]
    fn maps_typed_errors_to_stable_node_api_status_and_reason() {
        let error: NapiError = BindingError::invalid_input("malformed call").into();

        assert_eq!(error.status, Status::InvalidArg);
        assert_eq!(error.reason, "SYTUI_NAPI_INVALID_INPUT: malformed call");
    }

    #[test]
    fn handle_state_can_be_shared_without_exposing_native_values() {
        fn assert_send_sync<T: Send + Sync>() {}

        assert_send_sync::<NativeSession>();
    }

    fn batch(transaction: u64) -> Vec<u8> {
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

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid root batch")
        .encode()
        .expect("encoded root batch")
    }

    fn child_batch(transaction: u64) -> Vec<u8> {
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
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid child batch")
        .encode()
        .expect("encoded child batch")
    }

    #[test]
    fn commit_ack_is_synchronous_and_wakes_only_at_queue_edge() {
        let session = NativeSession::with_event_limit(4);

        let first = session.commit_handle(&batch(1)).expect("first commit accepted");
        let second = session.commit_handle(&batch(2)).expect("second commit accepted");

        assert!(first.accepted);
        assert!(first.woke);
        assert!(!second.woke);
        assert_eq!(session.wake_count_handle(), 1);
        assert_eq!(session.drain_events_handle(1).expect("drain first").len(), 1);
        assert_eq!(session.drain_events_handle(1).expect("drain second").len(), 1);
    }

    #[test]
    fn admission_ack_does_not_execute_engine_before_drain() {
        let session = NativeSession::with_event_limit(2);

        let acknowledgement = session.commit_handle(&root_batch(1)).expect("commit accepted");
        assert!(acknowledgement.accepted);
        assert_eq!(session.pending_events_handle().expect("pending"), 1);
        assert_eq!(session.state.lock().expect("state lock").engine.node_count(), 0);

        let events = session.drain_events_handle(1).expect("drain executes accepted work");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(events[0].node_count, 1);
        assert_eq!(session.state.lock().expect("state lock").engine.node_count(), 1);
    }

    #[test]
    fn deferred_execution_preserves_admission_order() {
        let session = NativeSession::with_event_limit(3);

        session.commit_handle(&root_batch(1)).expect("root accepted");
        session.commit_handle(&child_batch(2)).expect("child accepted");
        let events = session.drain_events_handle(2).expect("ordered drain");

        assert_eq!(
            events.iter().map(|event| event.transaction.as_str()).collect::<Vec<_>>(),
            ["1", "2"]
        );
        assert_eq!(events[0].node_count, 1);
        assert_eq!(events[1].node_count, 2);
    }

    #[test]
    fn bounded_queue_rejects_before_engine_mutation() {
        let session = NativeSession::with_event_limit(1);

        session.commit_handle(&batch(1)).expect("first commit accepted");
        let error = session.commit_handle(&batch(2)).expect_err("full queue rejects");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(session.drain_events_handle(1).expect("drain").len(), 1);
        assert!(session.commit_handle(&batch(2)).is_ok());
    }

    #[test]
    fn default_queue_capacity_matches_protocol_limit() {
        let session = NativeSession::new();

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
    fn disposal_rejects_commit_and_drain() {
        let session = NativeSession::with_event_limit(2);
        session.dispose_handle().expect("dispose");

        assert_eq!(
            session.commit_handle(&batch(1)).expect_err("commit rejected").kind(),
            BindingErrorKind::InvalidState
        );
        assert_eq!(
            session.drain_events_handle(1).expect_err("drain rejected").kind(),
            BindingErrorKind::InvalidState
        );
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
    fn bounded_commit_close_corpus_has_no_late_wake_or_panic() {
        for transaction in 1..=32 {
            let session = Arc::new(NativeSession::with_event_limit(2));
            let barrier = Arc::new(Barrier::new(2));
            let writer = Arc::clone(&session);
            let ready = Arc::clone(&barrier);
            let bytes = batch(transaction);
            let join = std::thread::spawn(move || {
                ready.wait();
                let _ = writer.commit_handle(&bytes);
            });

            barrier.wait();
            session.dispose_handle().expect("close succeeds");
            join.join().expect("commit/close worker does not panic");
            assert!(session.is_disposed_handle().expect("disposed state"));
            assert_eq!(session.wake_count_handle(), 0);
        }
    }
}
