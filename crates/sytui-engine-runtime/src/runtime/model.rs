//! Runtime limits, defaults and the typed errors the runtime reports.

use std::{
    collections::{BTreeMap, VecDeque},
    fmt,
    num::NonZeroU64,
};

#[expect(unused_imports, reason = "preserve the existing HostHandle intra-doc link")]
use sytui_protocol::HostHandle;
use sytui_protocol::{Limits, ProtocolError, SessionId, TransactionId};

#[expect(unused_imports, reason = "preserve the existing CommittedFrame intra-doc link")]
use crate::CommittedFrame;
use crate::{Engine, EngineError, FramePipelineError, FramePipelineOptions, LayoutError};

#[expect(unused_imports, reason = "preserve the existing Runtime intra-doc links")]
use super::Runtime;

/// Maximum bytes retained by one session's output queue.
pub const MAX_RUNTIME_OUTPUT_BYTES: usize = sytui_protocol::MAX_BATCH_BYTES as usize;

/// Default width used by a newly created runtime session.
pub const DEFAULT_RUNTIME_COLUMNS: u16 = 80;

/// Default height used by a newly created runtime session's layout viewport.
pub const DEFAULT_RUNTIME_ROWS: u16 = 24;

/// Classification for a direct-runtime failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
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
    #[must_use]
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
#[non_exhaustive]
pub enum RuntimeError {
    /// The supplied domain handle is not live.
    InvalidDomain(DomainHandle),
    /// The supplied session handle is not live.
    InvalidSession(SessionHandle),
    /// A mutation handle belongs to another runtime session.
    ForeignSession {
        /// The session that owns the runtime.
        expected: SessionId,
        /// The session the handle names.
        actual: SessionId,
    },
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
    EventQueueFull {
        /// The event limit.
        maximum: usize,
    },
    /// The output queue reached its byte bound.
    OutputQueueFull {
        /// The queued bytes after the rejected frame.
        actual: usize,
        /// The byte limit.
        maximum: usize,
    },
    /// A batch invariant that protocol validation normally guarantees was absent.
    InvalidInput(&'static str),
}

impl RuntimeError {
    /// Return the structured category for this error.
    #[must_use]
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
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.kind().code()
    }
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDomain(_) => f.write_str("runtime domain handle is stale"),
            Self::InvalidSession(_) => f.write_str("runtime session handle is stale"),
            Self::ForeignSession { expected, actual } => write!(
                f,
                "mutation handle belongs to session {}, expected session {}",
                actual.get(),
                expected.get()
            ),
            Self::IdentifierExhausted(kind) => {
                write!(f, "runtime {kind:?} identifier space is exhausted")
            }
            Self::Protocol(error) => error.fmt(f),
            Self::Engine(error) => error.fmt(f),
            Self::Frame(error) => error.fmt(f),
            Self::Layout(error) => error.fmt(f),
            Self::EventQueueFull { maximum } => {
                write!(f, "runtime event queue is full at {maximum} records")
            }
            Self::OutputQueueFull { actual, maximum } => {
                write!(f, "runtime output queue exceeds {maximum} bytes (got {actual})")
            }
            Self::InvalidInput(message) => f.write_str(message),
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
pub struct RuntimeId(pub(super) NonZeroU64);

impl RuntimeId {
    /// Return the opaque numeric runtime identity.
    #[must_use]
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
    pub(super) runtime: RuntimeId,
    pub(super) id: NonZeroU64,
    pub(super) generation: u64,
}

impl DomainHandle {
    /// Return the opaque numeric identity for diagnostics or external maps.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id.get()
    }

    /// Return the generation used for stale-handle checks.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }
}

/// Opaque identity for one session owned by a runtime domain.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct SessionHandle {
    pub(super) runtime: RuntimeId,
    pub(super) domain: DomainHandle,
    pub(super) id: NonZeroU64,
    pub(super) generation: u64,
    pub(super) session_id: SessionId,
}

impl SessionHandle {
    /// Return the owning domain handle.
    #[must_use]
    pub const fn domain(self) -> DomainHandle {
        self.domain
    }

    /// Return the opaque runtime identity for diagnostics or external maps.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id.get()
    }

    /// Return the generation used for stale-handle checks.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return the protocol session identity used in [`HostHandle`] values.
    #[must_use]
    pub const fn session_id(self) -> SessionId {
        self.session_id
    }
}

/// Immutable configuration for a new direct runtime session.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimeSessionOptions {
    pub(super) frame: FramePipelineOptions,
    pub(super) rows: u16,
    pub(super) limits: Limits,
    pub(super) maximum_output_bytes: usize,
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
    pub(super) revision: u64,
    pub(super) columns: u16,
    pub(super) rows: u16,
    pub(super) output_bytes: usize,
    pub(super) noop: bool,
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
    pub(super) transaction: TransactionId,
    pub(super) node_count: usize,
    pub(super) frame: RuntimeFrame,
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
    pub(super) bytes: Vec<u8>,
    pub(super) transaction: TransactionId,
    pub(super) offset: usize,
    pub(super) total: usize,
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
pub(super) struct DomainState {
    pub(super) sessions: BTreeMap<SessionHandle, SessionState>,
}

#[derive(Debug)]
pub(super) struct SessionState {
    pub(super) session_id: SessionId,
    pub(super) engine: Engine,
    pub(super) options: RuntimeSessionOptions,
    pub(super) last_frame: Option<RuntimeFrame>,
    pub(super) events: VecDeque<RuntimeEvent>,
    pub(super) output: VecDeque<QueuedOutput>,
    pub(super) output_bytes: usize,
    pub(super) cell_frames: VecDeque<QueuedCellFrame>,
    pub(super) cell_frame_bytes: usize,
    pub(super) last_transaction: Option<TransactionId>,
}

impl SessionState {
    pub(super) fn new(session_id: SessionId, options: RuntimeSessionOptions) -> Self {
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
pub(super) struct QueuedOutput {
    pub(super) bytes: Vec<u8>,
    pub(super) transaction: TransactionId,
    pub(super) offset: usize,
}

#[derive(Debug)]
pub(super) struct QueuedCellFrame {
    pub(super) bytes: Vec<u8>,
    pub(super) transaction: TransactionId,
}
