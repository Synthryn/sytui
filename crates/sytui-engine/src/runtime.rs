//! Direct Rust runtime facade for bounded mutation batches and frame events.
//!
//! The facade owns domains and sessions, while [`Engine`] remains the only
//! retained-scene implementation.  It deliberately has no terminal, binding,
//! or framework dependency; callers submit the same revisioned protocol
//! batches used by the existing native boundary, or a bounded external cell
//! panel through the separate frame queue.
//!
//! ```
//! use sytui_engine::{Runtime, RuntimeResult};
//!
//! # fn example() -> RuntimeResult<()> {
//! let mut runtime = Runtime::new();
//! let domain = runtime.create_domain()?;
//! let session = runtime.create_session(domain)?;
//! runtime.close_session(session)?;
//! runtime.close_domain(domain)?;
//! # Ok(())
//! # }
//! ```

use std::{
    collections::{BTreeMap, VecDeque},
    fmt,
    mem::size_of,
    num::NonZeroU64,
    sync::atomic::{AtomicU64, Ordering},
};

use sytui_protocol::{
    CodecError, HostHandle, Limits, Mutation, MutationBatch, ProtocolError, SessionId,
    TransactionId,
};

use crate::{
    CommittedFrame, Engine, EngineError, FramePipelineError, FramePipelineOptions, LayoutError,
    LayoutViewport,
};

/// Maximum bytes retained by one session's output queue.
pub const MAX_RUNTIME_OUTPUT_BYTES: usize = sytui_protocol::MAX_BATCH_BYTES as usize;

/// Default width used by a newly created runtime session.
pub const DEFAULT_RUNTIME_COLUMNS: u16 = 80;

/// Default height used by a newly created runtime session's layout viewport.
pub const DEFAULT_RUNTIME_ROWS: u16 = 24;

static NEXT_RUNTIME_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

/// Classification for a direct-runtime failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuntimeErrorKind {
    /// A domain or session handle is unknown or stale.
    InvalidHandle,
    /// The caller supplied an invalid runtime value.
    InvalidInput,
    /// A protocol batch failed validation or decoding.
    Protocol,
    /// The retained engine rejected a valid protocol value for its state.
    Engine,
    /// Frame assembly failed after a batch was admitted to a candidate state.
    Frame,
    /// A bounded runtime queue cannot accept more work.
    QueueFull,
    /// A runtime identifier cannot be allocated.
    IdentifierExhausted,
}

impl RuntimeErrorKind {
    /// Return the stable category code for this error.
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidHandle => "runtime.invalid_handle",
            Self::InvalidInput => "runtime.invalid_input",
            Self::Protocol => "runtime.protocol",
            Self::Engine => "runtime.engine",
            Self::Frame => "runtime.frame",
            Self::QueueFull => "runtime.queue_full",
            Self::IdentifierExhausted => "runtime.identifier_exhausted",
        }
    }
}

/// Identifier kind that exhausted its non-zero `u64` space.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuntimeIdentifierKind {
    /// Domain identity space.
    Domain,
    /// Session identity space.
    Session,
}

/// Errors returned by the direct Rust runtime facade.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RuntimeError {
    /// The supplied domain handle is not live.
    InvalidDomain(DomainHandle),
    /// The supplied session handle is not live.
    InvalidSession(SessionHandle),
    /// A mutation handle belongs to another runtime session.
    ForeignSession { expected: SessionId, actual: SessionId },
    /// A runtime identifier could not be allocated.
    IdentifierExhausted(RuntimeIdentifierKind),
    /// The submitted batch or its configured limits failed protocol checks.
    Protocol(ProtocolError),
    /// The retained engine rejected the batch.
    Engine(EngineError),
    /// The frame pipeline could not build the batch result.
    Frame(FramePipelineError),
    /// The retained layout could not be solved for the batch result.
    Layout(LayoutError),
    /// The completed-event queue reached its configured protocol bound.
    EventQueueFull { maximum: usize },
    /// The output queue reached its byte bound.
    OutputQueueFull { actual: usize, maximum: usize },
    /// A batch invariant that protocol validation normally guarantees was absent.
    InvalidInput(&'static str),
}

impl RuntimeError {
    /// Return the structured category for this error.
    pub const fn kind(&self) -> RuntimeErrorKind {
        match self {
            Self::InvalidDomain(_) | Self::InvalidSession(_) | Self::ForeignSession { .. } => {
                RuntimeErrorKind::InvalidHandle
            }
            Self::IdentifierExhausted(_) => RuntimeErrorKind::IdentifierExhausted,
            Self::Protocol(_) => RuntimeErrorKind::Protocol,
            Self::Engine(_) => RuntimeErrorKind::Engine,
            Self::Frame(_) | Self::Layout(_) => RuntimeErrorKind::Frame,
            Self::EventQueueFull { .. } | Self::OutputQueueFull { .. } => {
                RuntimeErrorKind::QueueFull
            }
            Self::InvalidInput(_) => RuntimeErrorKind::InvalidInput,
        }
    }

    /// Return the stable category code for this error.
    pub const fn code(&self) -> &'static str {
        self.kind().code()
    }
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDomain(_) => formatter.write_str("runtime domain handle is stale"),
            Self::InvalidSession(_) => formatter.write_str("runtime session handle is stale"),
            Self::ForeignSession { expected, actual } => write!(
                formatter,
                "mutation handle belongs to session {}, expected session {}",
                actual.get(),
                expected.get()
            ),
            Self::IdentifierExhausted(kind) => {
                write!(formatter, "runtime {kind:?} identifier space is exhausted")
            }
            Self::Protocol(error) => error.fmt(formatter),
            Self::Engine(error) => error.fmt(formatter),
            Self::Frame(error) => error.fmt(formatter),
            Self::Layout(error) => error.fmt(formatter),
            Self::EventQueueFull { maximum } => {
                write!(formatter, "runtime event queue is full at {maximum} records")
            }
            Self::OutputQueueFull { actual, maximum } => {
                write!(formatter, "runtime output queue exceeds {maximum} bytes (got {actual})")
            }
            Self::InvalidInput(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for RuntimeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Protocol(error) => Some(error),
            Self::Engine(error) => Some(error),
            Self::Frame(error) => Some(error),
            Self::Layout(error) => Some(error),
            _ => None,
        }
    }
}

impl From<ProtocolError> for RuntimeError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl From<EngineError> for RuntimeError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}

impl From<FramePipelineError> for RuntimeError {
    fn from(error: FramePipelineError) -> Self {
        Self::Frame(error)
    }
}

impl From<LayoutError> for RuntimeError {
    fn from(error: LayoutError) -> Self {
        Self::Layout(error)
    }
}

/// Result returned by direct runtime operations.
pub type RuntimeResult<T> = Result<T, RuntimeError>;

/// Globally unique identity for one live [`Runtime`].
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct RuntimeId(NonZeroU64);

impl RuntimeId {
    /// Return the opaque numeric runtime identity.
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// Opaque identity for one runtime domain.
///
/// A handle can only be obtained from [`Runtime::create_domain`].  Its private
/// generation prevents callers from fabricating a valid identity, while the
/// runtime's generation check rejects retained values after close.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct DomainHandle {
    runtime: RuntimeId,
    id: NonZeroU64,
    generation: u64,
}

impl DomainHandle {
    /// Return the opaque numeric identity for diagnostics or external maps.
    pub const fn id(self) -> u64 {
        self.id.get()
    }

    /// Return the generation used for stale-handle checks.
    pub const fn generation(self) -> u64 {
        self.generation
    }
}

/// Opaque identity for one session owned by a runtime domain.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct SessionHandle {
    runtime: RuntimeId,
    domain: DomainHandle,
    id: NonZeroU64,
    generation: u64,
    session_id: SessionId,
}

impl SessionHandle {
    /// Return the owning domain handle.
    pub const fn domain(self) -> DomainHandle {
        self.domain
    }

    /// Return the opaque runtime identity for diagnostics or external maps.
    pub const fn id(self) -> u64 {
        self.id.get()
    }

    /// Return the generation used for stale-handle checks.
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return the protocol session identity used in [`HostHandle`] values.
    pub const fn session_id(self) -> SessionId {
        self.session_id
    }
}

/// Immutable configuration for a new direct runtime session.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimeSessionOptions {
    frame: FramePipelineOptions,
    rows: u16,
    limits: Limits,
    maximum_output_bytes: usize,
}

impl RuntimeSessionOptions {
    /// Construct options for one terminal-cell width using default bounds.
    #[must_use]
    pub fn new(columns: u16) -> Self {
        Self {
            frame: FramePipelineOptions::new(columns),
            rows: DEFAULT_RUNTIME_ROWS,
            limits: Limits::default(),
            maximum_output_bytes: MAX_RUNTIME_OUTPUT_BYTES,
        }
    }

    /// Replace frame options for subsequent commits.
    #[must_use]
    pub fn with_frame_options(mut self, options: FramePipelineOptions) -> Self {
        self.frame = options;
        self
    }

    /// Replace the layout viewport height used for each committed frame.
    #[must_use]
    pub const fn with_rows(mut self, rows: u16) -> Self {
        self.rows = rows;
        self
    }

    /// Replace protocol and retained-engine bounds.
    #[must_use]
    pub fn with_limits(mut self, limits: Limits) -> Self {
        self.limits = limits;
        self
    }

    /// Replace the resident output byte bound, capped at
    /// [`MAX_RUNTIME_OUTPUT_BYTES`].
    #[must_use]
    pub fn with_maximum_output_bytes(mut self, maximum: usize) -> Self {
        self.maximum_output_bytes = maximum.min(MAX_RUNTIME_OUTPUT_BYTES);
        self
    }

    /// Return frame options used by this session.
    #[must_use]
    pub const fn frame_options(&self) -> &FramePipelineOptions {
        &self.frame
    }

    /// Return the layout viewport width used by this session.
    #[must_use]
    pub const fn columns(&self) -> u16 {
        self.frame.columns
    }

    /// Return protocol and engine bounds used by this session.
    #[must_use]
    pub const fn limits(&self) -> Limits {
        self.limits
    }

    /// Return the layout viewport height used by this session.
    #[must_use]
    pub const fn rows(&self) -> u16 {
        self.rows
    }

    /// Return the resident output byte bound.
    #[must_use]
    pub const fn maximum_output_bytes(&self) -> usize {
        self.maximum_output_bytes
    }
}

impl Default for RuntimeSessionOptions {
    fn default() -> Self {
        Self::new(DEFAULT_RUNTIME_COLUMNS)
    }
}

/// Lightweight metadata for a frame produced by one mutation batch.
///
/// The runtime keeps full frame data in the engine's current baseline and
/// exposes encoded bytes through its output queue. Completion queues retain
/// only this bounded metadata instead of one deep [`CommittedFrame`] per
/// pending event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RuntimeFrame {
    revision: u64,
    columns: u16,
    rows: u16,
    output_bytes: usize,
    noop: bool,
}

impl RuntimeFrame {
    /// Return the retained revision represented by this frame.
    #[must_use]
    pub const fn revision(self) -> u64 {
        self.revision
    }

    /// Return the frame width in terminal cells.
    #[must_use]
    pub const fn columns(self) -> u16 {
        self.columns
    }

    /// Return the frame height in terminal cells.
    #[must_use]
    pub const fn rows(self) -> u16 {
        self.rows
    }

    /// Return the encoded output byte count for this frame.
    #[must_use]
    pub const fn output_bytes(self) -> usize {
        self.output_bytes
    }

    /// Return whether this frame changed no screen cells.
    #[must_use]
    pub const fn is_noop(self) -> bool {
        self.noop
    }
}

/// A completed mutation batch and lightweight metadata for its frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimeEvent {
    transaction: TransactionId,
    node_count: usize,
    frame: RuntimeFrame,
}

/// Maximum event payload bytes retained by one session's completion queue.
pub const MAX_RUNTIME_EVENT_MEMORY_BYTES: usize =
    size_of::<RuntimeEvent>() * sytui_protocol::MAX_PENDING_COMMITS as usize;

impl RuntimeEvent {
    /// Return the transaction acknowledged by this event.
    #[must_use]
    pub const fn transaction(&self) -> TransactionId {
        self.transaction
    }

    /// Return the retained node count after this transaction.
    #[must_use]
    pub const fn node_count(&self) -> usize {
        self.node_count
    }

    /// Return the immutable frame produced by the transaction.
    #[must_use]
    pub const fn frame(&self) -> RuntimeFrame {
        self.frame
    }
}

/// A bounded output chunk with transaction provenance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimeOutputChunk {
    bytes: Vec<u8>,
    transaction: TransactionId,
    offset: usize,
    total: usize,
}

impl RuntimeOutputChunk {
    /// Return the output bytes in this chunk.
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Return the transaction that produced this output record.
    #[must_use]
    pub const fn transaction(&self) -> TransactionId {
        self.transaction
    }

    /// Return the offset of this chunk in the complete output record.
    #[must_use]
    pub const fn offset(&self) -> usize {
        self.offset
    }

    /// Return the complete output record length.
    #[must_use]
    pub const fn total(&self) -> usize {
        self.total
    }

    /// Consume the chunk and return its bytes.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

/// Receipt returned after a mutation batch is admitted and rendered.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RuntimeCommitReceipt {
    /// Always `true` for a successful result.
    pub accepted: bool,
    /// Transaction acknowledged by the runtime.
    pub transaction: TransactionId,
    /// Number of completed events waiting after this admission.
    pub queued: usize,
    /// Whether this admission changed the event queue from empty to non-empty.
    pub woke: bool,
}

impl RuntimeCommitReceipt {
    /// Return the number of completed events waiting after this admission.
    #[must_use]
    pub const fn queued_events(self) -> usize {
        self.queued
    }
}

#[derive(Debug)]
struct DomainState {
    sessions: BTreeMap<SessionHandle, SessionState>,
}

#[derive(Debug)]
struct SessionState {
    session_id: SessionId,
    engine: Engine,
    options: RuntimeSessionOptions,
    last_frame: Option<RuntimeFrame>,
    events: VecDeque<RuntimeEvent>,
    output: VecDeque<QueuedOutput>,
    output_bytes: usize,
    cell_frames: VecDeque<QueuedCellFrame>,
    cell_frame_bytes: usize,
    last_transaction: Option<TransactionId>,
}

impl SessionState {
    fn new(session_id: SessionId, options: RuntimeSessionOptions) -> Self {
        Self {
            session_id,
            engine: Engine::with_limits(options.limits),
            options,
            last_frame: None,
            events: VecDeque::new(),
            output: VecDeque::new(),
            output_bytes: 0,
            cell_frames: VecDeque::new(),
            cell_frame_bytes: 0,
            last_transaction: None,
        }
    }
}

#[derive(Debug)]
struct QueuedOutput {
    bytes: Vec<u8>,
    transaction: TransactionId,
    offset: usize,
}

#[derive(Debug)]
struct QueuedCellFrame {
    bytes: Vec<u8>,
    transaction: TransactionId,
}

/// Direct, synchronous Rust runtime over the retained engine.
///
/// `Runtime` is intentionally synchronous: a successful submission applies
/// one complete protocol batch or admits one complete external cell frame,
/// then publishes one event in order. This gives Rust callers the same commit
/// boundary as the asynchronous Node session without introducing a second
/// renderer or a binding-owned worker.
#[derive(Debug)]
pub struct Runtime {
    identity: RuntimeId,
    live: bool,
    next_domain: u64,
    domains: BTreeMap<DomainHandle, DomainState>,
}

impl Default for Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl Runtime {
    /// Construct an empty runtime with no domains or sessions.
    #[must_use]
    pub fn new() -> Self {
        Self::try_new().unwrap_or_else(|_| Self {
            identity: RuntimeId(NonZeroU64::MAX),
            live: false,
            next_domain: 1,
            domains: BTreeMap::new(),
        })
    }

    /// Construct a runtime or report exhaustion of the process-wide runtime
    /// identity space.
    ///
    /// [`Self::new`] remains a convenient infallible constructor; an
    /// exhausted runtime returned by it is inert and rejects all admissions.
    /// Use this constructor when the caller must distinguish that condition.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::IdentifierExhausted`] after the process-wide
    /// runtime identity space is exhausted.
    pub fn try_new() -> RuntimeResult<Self> {
        Ok(Self {
            identity: next_runtime_id()?,
            live: true,
            next_domain: 1,
            domains: BTreeMap::new(),
        })
    }

    /// Return the globally unique identity bound to this runtime.
    #[must_use]
    pub const fn identity(&self) -> RuntimeId {
        self.identity
    }

    /// Return whether this runtime owns a live global identity.
    #[must_use]
    pub const fn is_live(&self) -> bool {
        self.live
    }

    /// Create one domain that can own independent sessions.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::IdentifierExhausted`] when the domain identity
    /// space is exhausted.
    pub fn create_domain(&mut self) -> RuntimeResult<DomainHandle> {
        if !self.live {
            return Err(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Domain));
        }
        let id = allocate_identifier(&mut self.next_domain, RuntimeIdentifierKind::Domain)?;
        let handle = DomainHandle { runtime: self.identity, id, generation: 1 };
        self.domains.insert(handle, DomainState { sessions: BTreeMap::new() });
        Ok(handle)
    }

    /// Close one domain and all sessions it owns.
    ///
    /// Closing invalidates every retained session handle.  Queued events and
    /// output are deliberately discarded with the closed domain.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidDomain`] for a stale or unknown handle.
    pub fn close_domain(&mut self, domain: DomainHandle) -> RuntimeResult<()> {
        self.domains.remove(&domain).map(|_| ()).ok_or(RuntimeError::InvalidDomain(domain))
    }

    /// Return whether a domain handle is currently live.
    #[must_use]
    pub fn is_domain_open(&self, domain: DomainHandle) -> bool {
        self.domains.contains_key(&domain)
    }

    /// Create a session using default frame and protocol options.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidDomain`] for a stale domain or
    /// [`RuntimeError::IdentifierExhausted`] when the session identity space
    /// is exhausted.
    pub fn create_session(&mut self, domain: DomainHandle) -> RuntimeResult<SessionHandle> {
        self.create_session_with_options(domain, RuntimeSessionOptions::default())
    }

    /// Create a session with explicit frame and protocol options.
    ///
    /// # Errors
    ///
    /// Returns a structured runtime error when the domain is stale or the
    /// session identity space is exhausted.
    pub fn create_session_with_options(
        &mut self,
        domain: DomainHandle,
        options: RuntimeSessionOptions,
    ) -> RuntimeResult<SessionHandle> {
        if !self.live {
            return Err(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session));
        }
        if !self.domains.contains_key(&domain) {
            return Err(RuntimeError::InvalidDomain(domain));
        }
        let session_id = next_session_id()?;
        let id = NonZeroU64::new(session_id.get())
            .ok_or(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session))?;
        let handle =
            SessionHandle { runtime: self.identity, domain, id, generation: 1, session_id };
        let state = SessionState::new(session_id, options);
        let domain_state =
            self.domains.get_mut(&domain).ok_or(RuntimeError::InvalidDomain(domain))?;
        domain_state.sessions.insert(handle, state);
        Ok(handle)
    }

    /// Alias for [`Self::create_session`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::create_session`].
    pub fn open_session(&mut self, domain: DomainHandle) -> RuntimeResult<SessionHandle> {
        self.create_session(domain)
    }

    /// Close one session and discard its pending event/output records.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn close_session(&mut self, session: SessionHandle) -> RuntimeResult<()> {
        let domain =
            self.domains.get_mut(&session.domain).ok_or(RuntimeError::InvalidSession(session))?;
        domain.sessions.remove(&session).map(|_| ()).ok_or(RuntimeError::InvalidSession(session))
    }

    /// Return whether a session handle is currently live.
    #[must_use]
    pub fn is_session_open(&self, session: SessionHandle) -> bool {
        self.domains
            .get(&session.domain)
            .is_some_and(|domain| domain.sessions.contains_key(&session))
    }

    /// Return the protocol identity used by a session's retained handles.
    ///
    /// This method validates the handle so a closed session cannot be used to
    /// fabricate fresh protocol identities.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn session_id(&self, session: SessionHandle) -> RuntimeResult<SessionId> {
        Ok(self.session(session)?.session_id)
    }

    /// Apply and render one validated semantic mutation batch.
    ///
    /// The candidate engine and output are built before any session state is
    /// replaced, so protocol, engine, frame, and output-queue failures leave
    /// the previous scene and queues unchanged.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the session is stale, the batch is
    /// foreign or invalid, the frame cannot be built, or a bounded queue is
    /// full.
    pub fn submit_batch(
        &mut self,
        session: SessionHandle,
        batch: &MutationBatch,
    ) -> RuntimeResult<RuntimeCommitReceipt> {
        let state = self.session_mut(session)?;
        batch.encode_with_limits(state.options.limits).map_err(RuntimeError::Protocol)?;
        validate_batch_session(batch, state.session_id)?;
        let transaction = batch_transaction(batch)?;
        if state.last_transaction.is_some_and(|last| last >= transaction) {
            return Err(RuntimeError::InvalidInput("commit transaction must increase"));
        }
        let maximum_events = usize::from(state.options.limits.max_pending_commits());
        if state.events.len() >= maximum_events {
            return Err(RuntimeError::EventQueueFull { maximum: maximum_events });
        }

        let mut candidate = state.engine.clone();
        candidate.apply_batch(batch).map_err(RuntimeError::Engine)?;
        let (frame, bytes) = if is_commit_only(batch) {
            let previous = state.last_frame.unwrap_or(RuntimeFrame {
                revision: 0,
                columns: state.options.frame.columns,
                rows: state.options.rows,
                output_bytes: 0,
                noop: true,
            });
            (
                RuntimeFrame {
                    revision: candidate.revision(),
                    columns: previous.columns,
                    rows: previous.rows,
                    output_bytes: 0,
                    noop: true,
                },
                Vec::new(),
            )
        } else {
            candidate
                .layout(LayoutViewport {
                    columns: u32::from(state.options.frame.columns),
                    rows: u32::from(state.options.rows),
                })
                .map_err(RuntimeError::Layout)?;
            let frame = candidate
                .commit_frame_with_options(state.options.frame.clone())
                .map_err(RuntimeError::Frame)?;
            let bytes = frame.ansi().bytes().to_vec();
            (runtime_frame(&frame, bytes.len()), bytes)
        };
        let actual = state.output_bytes.checked_add(bytes.len()).unwrap_or(usize::MAX);
        if actual > state.options.maximum_output_bytes {
            return Err(RuntimeError::OutputQueueFull {
                actual,
                maximum: state.options.maximum_output_bytes,
            });
        }

        let woke = state.events.is_empty();
        let node_count = candidate.node_count();
        state.engine = candidate;
        state.last_transaction = Some(transaction);
        state.events.push_back(RuntimeEvent { transaction, node_count, frame });
        state.last_frame = Some(frame);
        if !bytes.is_empty() {
            state.output_bytes = actual;
            state.output.push_back(QueuedOutput { bytes, transaction, offset: 0 });
        }
        Ok(RuntimeCommitReceipt { accepted: true, transaction, queued: state.events.len(), woke })
    }

    /// Decode and submit one bounded semantic mutation batch.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::Protocol`] before engine state changes when
    /// `bytes` is malformed or over the session's configured protocol bounds.
    pub fn submit_bytes(
        &mut self,
        session: SessionHandle,
        bytes: &[u8],
    ) -> RuntimeResult<RuntimeCommitReceipt> {
        let limits = self.session(session)?.options.limits;
        let batch =
            MutationBatch::decode_with_limits(bytes, limits).map_err(RuntimeError::Protocol)?;
        self.submit_batch(session, &batch)
    }

    /// Admit one complete external cell-panel frame without applying it to
    /// the retained semantic scene.
    ///
    /// The caller validates the frame wire before this method is reached. The
    /// runtime still owns bounded queue admission, transaction ordering, and
    /// completion metadata so external panels observe the same commit
    /// boundary as semantic mutation batches.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the session is stale, the transaction
    /// is not increasing, the event queue is full, or retained frame bytes
    /// exceed the output-memory bound.
    pub fn submit_cell_frame(
        &mut self,
        session: SessionHandle,
        transaction: TransactionId,
        revision: u64,
        columns: u16,
        rows: u16,
        bytes: &[u8],
    ) -> RuntimeResult<RuntimeCommitReceipt> {
        if columns == 0 || rows == 0 {
            return Err(RuntimeError::InvalidInput("cell frame dimensions must be positive"));
        }
        if bytes.is_empty() || bytes.len() > MAX_RUNTIME_OUTPUT_BYTES {
            return Err(RuntimeError::InvalidInput(
                "cell frame bytes are outside the runtime bound",
            ));
        }
        let state = self.session_mut(session)?;
        if state.last_transaction.is_some_and(|last| last >= transaction) {
            return Err(RuntimeError::InvalidInput("commit transaction must increase"));
        }
        let maximum_events = usize::from(state.options.limits.max_pending_commits());
        if state.events.len() >= maximum_events {
            return Err(RuntimeError::EventQueueFull { maximum: maximum_events });
        }
        let actual = state.cell_frame_bytes.checked_add(bytes.len()).unwrap_or(usize::MAX);
        if actual > MAX_RUNTIME_OUTPUT_BYTES {
            return Err(RuntimeError::OutputQueueFull {
                actual,
                maximum: MAX_RUNTIME_OUTPUT_BYTES,
            });
        }
        let frame_bytes = bytes.to_vec();
        let woke = state.events.is_empty();
        let frame = RuntimeFrame { revision, columns, rows, output_bytes: 0, noop: false };
        state.cell_frame_bytes = actual;
        state.cell_frames.push_back(QueuedCellFrame { bytes: frame_bytes, transaction });
        state.last_transaction = Some(transaction);
        state.events.push_back(RuntimeEvent {
            transaction,
            node_count: state.engine.node_count(),
            frame,
        });
        Ok(RuntimeCommitReceipt { accepted: true, transaction, queued: state.events.len(), woke })
    }

    /// Drain at most `maximum` completed commit events in submission order.
    ///
    /// A zero maximum is a non-consuming empty drain, matching the native
    /// session boundary.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_events(
        &mut self,
        session: SessionHandle,
        maximum: usize,
    ) -> RuntimeResult<Vec<RuntimeEvent>> {
        let state = self.session_mut(session)?;
        Ok(state.events.drain(..maximum.min(state.events.len())).collect())
    }

    /// Drain one complete external cell-panel frame in submission order.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_cell_frame(
        &mut self,
        session: SessionHandle,
    ) -> RuntimeResult<Option<RuntimeOutputChunk>> {
        let state = self.session_mut(session)?;
        let Some(frame) = state.cell_frames.pop_front() else { return Ok(None) };
        state.cell_frame_bytes = state.cell_frame_bytes.saturating_sub(frame.bytes.len());
        let total = frame.bytes.len();
        Ok(Some(RuntimeOutputChunk {
            bytes: frame.bytes,
            transaction: frame.transaction,
            offset: 0,
            total,
        }))
    }

    /// Drain at most `maximum` output bytes in transaction order.
    ///
    /// A zero maximum is a non-consuming empty drain.  Use
    /// [`Self::drain_output_with_provenance`] when transaction and offset
    /// metadata are needed.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_output(
        &mut self,
        session: SessionHandle,
        maximum: usize,
    ) -> RuntimeResult<Vec<u8>> {
        let state = self.session_mut(session)?;
        if maximum == 0 {
            return Ok(Vec::new());
        }
        let mut output = Vec::new();
        while output.len() < maximum {
            let Some(record) = state.output.front_mut() else { break };
            let available = record.bytes.len().saturating_sub(record.offset);
            if available == 0 {
                let _ = state.output.pop_front();
                continue;
            }
            let count = (maximum - output.len()).min(available);
            output.extend_from_slice(&record.bytes[record.offset..record.offset + count]);
            record.offset += count;
            state.output_bytes = state.output_bytes.saturating_sub(count);
            if record.offset == record.bytes.len() {
                let _ = state.output.pop_front();
            }
        }
        Ok(output)
    }

    /// Drain one bounded output chunk while retaining transaction provenance.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_output_with_provenance(
        &mut self,
        session: SessionHandle,
        maximum: usize,
    ) -> RuntimeResult<Option<RuntimeOutputChunk>> {
        let state = self.session_mut(session)?;
        if maximum == 0 {
            return Ok(None);
        }
        let Some(record) = state.output.front_mut() else { return Ok(None) };
        let available = record.bytes.len().saturating_sub(record.offset);
        if available == 0 {
            let _ = state.output.pop_front();
            return Ok(None);
        }
        let count = maximum.min(available);
        let chunk = RuntimeOutputChunk {
            bytes: record.bytes[record.offset..record.offset + count].to_vec(),
            transaction: record.transaction,
            offset: record.offset,
            total: record.bytes.len(),
        };
        record.offset += count;
        state.output_bytes = state.output_bytes.saturating_sub(count);
        if record.offset == record.bytes.len() {
            let _ = state.output.pop_front();
        }
        Ok(Some(chunk))
    }

    /// Return the number of completed events waiting for the caller.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn pending_events(&self, session: SessionHandle) -> RuntimeResult<usize> {
        Ok(self.session(session)?.events.len())
    }

    /// Return the number of output bytes waiting for the caller.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn pending_output(&self, session: SessionHandle) -> RuntimeResult<usize> {
        Ok(self.session(session)?.output_bytes)
    }

    /// Return the most recently accepted mutation transaction, if any.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn last_transaction(&self, session: SessionHandle) -> RuntimeResult<Option<TransactionId>> {
        Ok(self.session(session)?.last_transaction)
    }

    /// Return the retained engine through a read-only reference.
    ///
    /// Mutable scene internals are never exposed; callers that need to change
    /// the scene must submit a protocol mutation batch.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn engine(&self, session: SessionHandle) -> RuntimeResult<&Engine> {
        Ok(&self.session(session)?.engine)
    }

    /// Reserve one generation-checked handle for an owner-thread transaction.
    ///
    /// The reservation is authoritative immediately, but remains invalid to
    /// ordinary engine lookups until the transaction commits it. Dropping or
    /// rejecting the transaction advances the slot generation before it can
    /// be allocated again.
    ///
    /// # Errors
    ///
    /// Returns a runtime error when the session is stale or the handle space
    /// is exhausted.
    pub fn reserve_host_handle(&mut self, session: SessionHandle) -> RuntimeResult<HostHandle> {
        let state = self.session_mut(session)?;
        state.engine.reserve_host_handle(state.session_id).map_err(RuntimeError::Engine)
    }

    /// Abandon handles reserved by an owner-thread transaction.
    ///
    /// # Errors
    ///
    /// Returns a runtime error when the session is stale or a reservation is
    /// no longer pending.
    pub fn abandon_host_handles(
        &mut self,
        session: SessionHandle,
        handles: &[HostHandle],
    ) -> RuntimeResult<()> {
        let state = self.session_mut(session)?;
        state.engine.abandon_host_handles(state.session_id, handles).map_err(RuntimeError::Engine)
    }

    fn session(&self, handle: SessionHandle) -> RuntimeResult<&SessionState> {
        self.domains
            .get(&handle.domain)
            .and_then(|domain| domain.sessions.get(&handle))
            .ok_or(RuntimeError::InvalidSession(handle))
    }

    fn session_mut(&mut self, handle: SessionHandle) -> RuntimeResult<&mut SessionState> {
        self.domains
            .get_mut(&handle.domain)
            .and_then(|domain| domain.sessions.get_mut(&handle))
            .ok_or(RuntimeError::InvalidSession(handle))
    }
}

fn allocate_identifier(next: &mut u64, kind: RuntimeIdentifierKind) -> RuntimeResult<NonZeroU64> {
    let id = NonZeroU64::new(*next).ok_or(RuntimeError::IdentifierExhausted(kind))?;
    *next = next.checked_add(1).unwrap_or(0);
    Ok(id)
}

fn next_runtime_id() -> RuntimeResult<RuntimeId> {
    let value = NEXT_RUNTIME_ID
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| value.checked_add(1))
        .map_err(|_| RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Domain))?;
    let id = NonZeroU64::new(value)
        .ok_or(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Domain))?;
    Ok(RuntimeId(id))
}

fn next_session_id() -> RuntimeResult<SessionId> {
    let value = NEXT_SESSION_ID
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| value.checked_add(1))
        .map_err(|_| RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session))?;
    SessionId::new(value)
        .map_err(|_| RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session))
}

fn is_commit_only(batch: &MutationBatch) -> bool {
    batch.operations().iter().all(|operation| matches!(operation, Mutation::Commit { .. }))
}

fn runtime_frame(frame: &CommittedFrame, output_bytes: usize) -> RuntimeFrame {
    RuntimeFrame {
        revision: frame.revision(),
        columns: frame.ansi().columns(),
        rows: frame.ansi().rows(),
        output_bytes,
        noop: frame.is_noop(),
    }
}

fn batch_transaction(batch: &MutationBatch) -> RuntimeResult<TransactionId> {
    match batch.operations().last() {
        Some(Mutation::Commit { transaction }) => Ok(*transaction),
        _ => Err(RuntimeError::Protocol(CodecError::CommitMissing.into())),
    }
}

fn validate_batch_session(batch: &MutationBatch, expected: SessionId) -> RuntimeResult<()> {
    for operation in batch.operations() {
        let validate = |handle: HostHandle| {
            if handle.session() == expected {
                Ok(())
            } else {
                Err(RuntimeError::ForeignSession { expected, actual: handle.session() })
            }
        };
        match operation {
            Mutation::CreateRoot { handle }
            | Mutation::SetText { handle, .. }
            | Mutation::CallbackToken { handle, .. }
            | Mutation::Delete { handle }
            | Mutation::SetProperty { handle, .. }
            | Mutation::RemoveProperty { handle, .. }
            | Mutation::SetStyle { handle, .. }
            | Mutation::RemoveStyle { handle, .. }
            | Mutation::InsertText { handle, .. }
            | Mutation::DeleteText { handle, .. }
            | Mutation::SetStyleClasses { handle, .. }
            | Mutation::SetCustomPaint { handle, .. } => validate(*handle)?,
            Mutation::CreateView { handle, parent }
            | Mutation::CreateText { handle, parent, .. } => {
                validate(*handle)?;
                validate(*parent)?;
            }
            Mutation::Append { parent, child } | Mutation::Remove { parent, child } => {
                validate(*parent)?;
                validate(*child)?;
            }
            Mutation::InsertBefore { parent, child, before } => {
                validate(*parent)?;
                validate(*child)?;
                validate(*before)?;
            }
            Mutation::SetStyleParameter { .. } | Mutation::Commit { .. } => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, NodeGeneration, NodeId,
    };

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
            .expect("test text remains bounded")
    }

    fn batch(session: SessionId, transaction: u64, value: &str) -> MutationBatch {
        let root = HostHandle::new(
            session,
            NodeId::new(1).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        let child = HostHandle::new(
            session,
            NodeId::new(2).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: child, parent: root, text: text(value) },
                Mutation::Append { parent: root, child },
                Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") },
            ],
        )
        .expect("test batch")
    }

    fn commit_only(transaction: u64) -> MutationBatch {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") }],
        )
        .expect("commit-only batch")
    }

    #[test]
    fn submit_and_drain_preserve_one_engine_frame_and_output_order() {
        let mut runtime = Runtime::new();
        let domain = runtime.create_domain().expect("domain");
        let session = runtime.create_session(domain).expect("session");
        let receipt =
            runtime.submit_batch(session, &batch(session.session_id(), 1, "ready")).expect("batch");

        assert_eq!(receipt.transaction.get(), 1);
        assert!(receipt.woke);
        assert_eq!(runtime.pending_events(session).expect("events"), 1);
        assert!(runtime.pending_output(session).expect("output") > 0);
        let events = runtime.drain_events(session, 1).expect("event drain");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction().get(), 1);
        assert_eq!(events[0].node_count(), 2);
        assert_eq!(events[0].frame().columns(), 80);
        assert_eq!(events[0].frame().rows(), 24);
        assert!(!events[0].frame().is_noop());
        let output = runtime.drain_output(session, usize::MAX).expect("output drain");
        assert!(!output.is_empty());
    }

    #[test]
    fn close_rejects_stale_domain_and_session_handles() {
        let mut runtime = Runtime::new();
        let domain = runtime.create_domain().expect("domain");
        let session = runtime.create_session(domain).expect("session");
        runtime.close_session(session).expect("session close");
        assert_eq!(
            runtime.pending_events(session).expect_err("stale session"),
            RuntimeError::InvalidSession(session)
        );
        runtime.close_domain(domain).expect("domain close");
        assert_eq!(
            runtime.create_session(domain).expect_err("stale domain"),
            RuntimeError::InvalidDomain(domain)
        );
    }

    #[test]
    fn foreign_protocol_handles_are_rejected_before_engine_mutation() {
        let mut runtime = Runtime::new();
        let domain = runtime.create_domain().expect("domain");
        let session = runtime.create_session(domain).expect("session");
        let foreign = SessionId::new(session.session_id().get() + 1).expect("foreign session");
        let error = runtime
            .submit_batch(session, &batch(foreign, 1, "foreign"))
            .expect_err("foreign batch");
        assert_eq!(error.kind(), RuntimeErrorKind::InvalidHandle);
        assert_eq!(runtime.pending_events(session).expect("events"), 0);
        assert!(runtime.engine(session).expect("engine").is_empty());
    }

    #[test]
    fn output_provenance_supports_bounded_partial_drains() {
        let mut runtime = Runtime::new();
        let domain = runtime.create_domain().expect("domain");
        let session = runtime.create_session(domain).expect("session");
        runtime.submit_batch(session, &batch(session.session_id(), 1, "ready")).expect("batch");
        let first = runtime
            .drain_output_with_provenance(session, 1)
            .expect("first output")
            .expect("output record");
        assert_eq!(first.transaction().get(), 1);
        assert_eq!(first.offset(), 0);
        assert_eq!(first.total(), runtime.pending_output(session).expect("remaining") + 1);
        let remainder = runtime.drain_output(session, usize::MAX).expect("remainder");
        assert_eq!(first.bytes().len() + remainder.len(), first.total());
    }

    #[test]
    fn semantic_and_external_frames_share_one_transaction_authority() {
        let mut runtime = Runtime::new();
        let domain = runtime.create_domain().expect("domain");
        let session = runtime.create_session(domain).expect("session");
        runtime
            .submit_batch(session, &batch(session.session_id(), 1, "semantic"))
            .expect("semantic transaction");
        runtime
            .submit_cell_frame(
                session,
                TransactionId::new(2).expect("frame transaction"),
                9,
                2,
                1,
                &[0x01, 0x02],
            )
            .expect("external transaction");

        assert_eq!(
            runtime.submit_batch(session, &commit_only(2)).expect_err("semantic duplicate"),
            RuntimeError::InvalidInput("commit transaction must increase")
        );
        assert_eq!(
            runtime
                .submit_cell_frame(
                    session,
                    TransactionId::new(1).expect("old frame transaction"),
                    9,
                    2,
                    1,
                    &[0x03, 0x04],
                )
                .expect_err("external regression"),
            RuntimeError::InvalidInput("commit transaction must increase")
        );
        runtime
            .submit_batch(session, &commit_only(3))
            .expect("semantic transaction after external frame");
        runtime
            .submit_cell_frame(
                session,
                TransactionId::new(4).expect("frame transaction"),
                9,
                2,
                1,
                &[0x05, 0x06],
            )
            .expect("second external transaction");
        assert_eq!(
            runtime.last_transaction(session).expect("last transaction").map(TransactionId::get),
            Some(4)
        );

        let events = runtime.drain_events(session, 4).expect("event drain");
        assert_eq!(
            events.iter().map(|event| event.transaction().get()).collect::<Vec<_>>(),
            [1, 2, 3, 4]
        );
        let first_frame =
            runtime.drain_cell_frame(session).expect("first frame").expect("first frame record");
        assert_eq!(first_frame.transaction().get(), 2);
        let second_frame =
            runtime.drain_cell_frame(session).expect("second frame").expect("second frame record");
        assert_eq!(second_frame.transaction().get(), 4);
    }
}
