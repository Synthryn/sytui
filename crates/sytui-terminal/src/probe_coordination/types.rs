//! Probe matchers, specifications, events and coordination errors.

use super::{
    InputReplyKind, MAX_MATCHER_BYTES, MAX_PROBE_NAME_BYTES, ProbeGeneration, ProbeLimitError,
    ProbeRequest, ProbeToken, TerminalSize, fmt,
};

/// The bounded reply identity used to correlate an input record to a probe.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeMatcher {
    pub(super) kind: InputReplyKind,
    pub(super) command: String,
    pub(super) payload_prefix: Option<String>,
}

impl ProbeMatcher {
    /// Construct a matcher for a reply family and command.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::InvalidMatcher`] when the command is
    /// empty or too large.
    pub fn new(
        kind: InputReplyKind,
        command: impl Into<String>,
    ) -> Result<Self, ProbeCoordinationError> {
        let command = command.into();
        if command.is_empty() || command.len() > MAX_MATCHER_BYTES {
            return Err(ProbeCoordinationError::InvalidMatcher);
        }
        Ok(Self { kind, command, payload_prefix: None })
    }

    /// Restrict matches to replies whose payload starts with `prefix`.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::InvalidMatcher`] when the prefix is
    /// too large.
    pub fn with_payload_prefix(
        mut self,
        prefix: impl Into<String>,
    ) -> Result<Self, ProbeCoordinationError> {
        let prefix = prefix.into();
        if prefix.len() > MAX_MATCHER_BYTES {
            return Err(ProbeCoordinationError::InvalidMatcher);
        }
        self.payload_prefix = Some(prefix);
        Ok(self)
    }

    /// Return the reply family.
    #[must_use]
    pub const fn kind(&self) -> InputReplyKind {
        self.kind
    }

    /// Return the command string.
    #[must_use]
    pub fn command(&self) -> &str {
        &self.command
    }

    pub(super) fn matches(&self, kind: InputReplyKind, command: &str, payload: &str) -> bool {
        self.kind == kind
            && self.command == command
            && self.payload_prefix.as_ref().is_none_or(|prefix| payload.starts_with(prefix))
    }

    pub(super) fn overlaps(&self, other: &Self) -> bool {
        if self.kind != other.kind || self.command != other.command {
            return false;
        }
        match (&self.payload_prefix, &other.payload_prefix) {
            (None, _) | (_, None) => true,
            (Some(left), Some(right)) => left.starts_with(right) || right.starts_with(left),
        }
    }
}

/// Metadata and resource request for one independent probe.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeSpec {
    /// Capability key retained in completion events.
    pub name: String,
    /// Resource limits for this probe.
    pub request: ProbeRequest,
    /// Reply identity used for correlation.
    pub matcher: ProbeMatcher,
}

impl ProbeSpec {
    /// Construct one probe specification.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::InvalidProbeName`] when the name is
    /// empty or exceeds the bounded diagnostic size.
    pub fn new(
        name: impl Into<String>,
        request: ProbeRequest,
        matcher: ProbeMatcher,
    ) -> Result<Self, ProbeCoordinationError> {
        let name = name.into();
        if name.is_empty() || name.len() > MAX_PROBE_NAME_BYTES {
            return Err(ProbeCoordinationError::InvalidProbeName);
        }
        Ok(Self { name, request, matcher })
    }
}

/// Work returned after a probe is admitted. The caller can write `query`
/// without making the first cell frame wait for a reply.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeStart {
    /// Opaque bounded-resource token.
    pub token: ProbeToken,
    /// Capability name from the submitted specification.
    pub name: String,
    /// Generation captured at admission.
    pub generation: ProbeGeneration,
    /// Query bytes to write to the terminal.
    pub query: Vec<u8>,
}

/// A probe lifecycle observation emitted by `ProbeReplyCoordinator`.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ProbeEvent {
    /// A reply was accepted and the probe is complete.
    Completed {
        /// Completed probe token.
        token: ProbeToken,
        /// Capability name.
        name: String,
        /// Generation that produced the reply.
        generation: ProbeGeneration,
        /// Bounded reply payload.
        payload: String,
    },
    /// The deadline elapsed before a reply arrived.
    TimedOut {
        /// Expired probe token.
        token: ProbeToken,
        /// Capability name.
        name: String,
        /// Generation that owned the probe.
        generation: ProbeGeneration,
    },
    /// Work was explicitly cancelled.
    Cancelled {
        /// Cancelled probe token.
        token: ProbeToken,
        /// Capability name.
        name: String,
        /// Generation that owned the probe.
        generation: ProbeGeneration,
    },
    /// Work was cancelled while closing its session.
    Closed {
        /// Closed probe token.
        token: ProbeToken,
        /// Capability name.
        name: String,
        /// Generation that owned the probe.
        generation: ProbeGeneration,
    },
    /// A reply matched active work but carried a different route generation.
    StaleGeneration {
        /// Still-active probe token.
        token: ProbeToken,
        /// Expected full generation.
        expected: ProbeGeneration,
        /// Received full generation.
        received: ProbeGeneration,
    },
    /// A reply repeated a completed probe.
    Duplicate {
        /// Previously completed probe token.
        token: ProbeToken,
        /// Full generation on the duplicate record.
        generation: ProbeGeneration,
    },
    /// A reply arrived after timeout, cancellation, or close.
    Late {
        /// Previously retired probe token.
        token: ProbeToken,
        /// Full generation on the late record.
        generation: ProbeGeneration,
        /// Payload of the late reply, for a probe whose answer is still worth applying.
        payload: String,
    },
    /// The reply exceeded a bounded resource before parsing or publication.
    Rejected {
        /// Probe token whose reply was rejected.
        token: ProbeToken,
        /// Resource reason.
        error: ProbeLimitError,
    },
}

/// Errors returned while admitting or polling asynchronous probes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ProbeCoordinationError {
    /// Existing bounded resource admission rejected the operation.
    Limits(ProbeLimitError),
    /// A generation route is invalid or moved backwards.
    InvalidGeneration,
    /// A matcher command or prefix is over its bound.
    InvalidMatcher,
    /// A probe name is empty or over its bound.
    InvalidProbeName,
    /// A second active probe uses the same matcher and cannot be correlated.
    DuplicateMatcher,
    /// A timestamp moved backwards.
    InvalidTimestamp,
    /// A token does not identify active work.
    UnknownProbe,
    /// The coordinator is closed.
    Closed,
    /// A write acknowledgement exceeds the admitted query bytes.
    InvalidWriteAcknowledgement,
    /// A probe owner is not present in the sink set or claimed the wrong kind.
    InvalidOwnership,
    /// A resize record carries an unusable terminal size.
    InvalidSize(TerminalSize),
}

impl fmt::Display for ProbeCoordinationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Limits(error) => error.fmt(f),
            Self::InvalidGeneration => f.write_str("probe generation is invalid"),
            Self::InvalidMatcher => f.write_str("probe reply matcher is invalid"),
            Self::InvalidProbeName => f.write_str("probe name is invalid"),
            Self::DuplicateMatcher => f.write_str("probe reply matcher is already active"),
            Self::InvalidTimestamp => f.write_str("probe timestamp moved backwards"),
            Self::UnknownProbe => f.write_str("probe token is not active"),
            Self::Closed => f.write_str("probe coordinator is closed"),
            Self::InvalidWriteAcknowledgement => {
                f.write_str("probe write acknowledgement is invalid")
            }
            Self::InvalidOwnership => f.write_str("probe owner is invalid"),
            Self::InvalidSize(size) => write!(f, "probe resize size is invalid: {size:?}"),
        }
    }
}

impl std::error::Error for ProbeCoordinationError {}

impl From<ProbeLimitError> for ProbeCoordinationError {
    fn from(error: ProbeLimitError) -> Self {
        match error {
            ProbeLimitError::Closed => Self::Closed,
            ProbeLimitError::UnknownProbe => Self::UnknownProbe,
            ProbeLimitError::InvalidTimestamp => Self::InvalidTimestamp,
            other => Self::Limits(other),
        }
    }
}
