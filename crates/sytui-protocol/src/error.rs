use core::fmt;

use crate::Revision;

/// The bounded value category that rejected an input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitKind {
    BatchBytes,
    Records,
    NestingDepth,
    TextBytes,
    EventBytes,
    DiagnosticBytes,
    PendingCommits,
    Bytes,
}

impl fmt::Display for LimitKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            Self::BatchBytes => "batch bytes",
            Self::Records => "records",
            Self::NestingDepth => "nesting depth",
            Self::TextBytes => "text bytes",
            Self::EventBytes => "event bytes",
            Self::DiagnosticBytes => "diagnostic bytes",
            Self::PendingCommits => "pending commits",
            Self::Bytes => "bytes",
        };
        formatter.write_str(name)
    }
}

/// The kind of value that failed a value-level invariant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueKind {
    Bytes,
    Text,
    SessionId,
    NodeId,
    NodeGeneration,
    TransactionId,
    CallbackToken,
    EventSequence,
}

impl fmt::Display for ValueKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            Self::Bytes => "bytes",
            Self::Text => "text",
            Self::SessionId => "session id",
            Self::NodeId => "node id",
            Self::NodeGeneration => "node generation",
            Self::TransactionId => "transaction id",
            Self::CallbackToken => "callback token",
            Self::EventSequence => "event sequence",
        };
        formatter.write_str(name)
    }
}

/// An input exceeded one of the protocol's explicit bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitError {
    Invalid { kind: LimitKind, maximum: u64 },
    Exceeded { kind: LimitKind, actual: u64, maximum: u64 },
}

impl fmt::Display for LimitError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid { kind, maximum } => {
                write!(formatter, "{kind} limit must be greater than zero (was {maximum})")
            }
            Self::Exceeded { kind, actual, maximum } => {
                write!(formatter, "{kind} limit exceeded: {actual} > {maximum}")
            }
        }
    }
}

impl core::error::Error for LimitError {}

/// A bounded value violated a representation invariant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueError {
    Empty { kind: ValueKind },
    Zero { kind: ValueKind },
    InvalidUtf8,
}

impl fmt::Display for ValueError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty { kind } => write!(formatter, "{kind} must not be empty"),
            Self::Zero { kind } => write!(formatter, "{kind} must not be zero"),
            Self::InvalidUtf8 => formatter.write_str("text is not valid UTF-8"),
        }
    }
}

impl core::error::Error for ValueError {}

/// A revision string or compatibility check was invalid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevisionError {
    Empty,
    InvalidFormat,
    LeadingZero,
    ComponentOverflow,
    Incompatible { supported: Revision, requested: Revision },
}

impl fmt::Display for RevisionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => formatter.write_str("revision must not be empty"),
            Self::InvalidFormat => formatter.write_str("revision must be major.minor"),
            Self::LeadingZero => formatter.write_str("revision components must be canonical"),
            Self::ComponentOverflow => formatter.write_str("revision component is too large"),
            Self::Incompatible { supported, requested } => {
                write!(formatter, "revision {requested} is not supported by {supported}")
            }
        }
    }
}

impl core::error::Error for RevisionError {}

/// The common error type for validation at the protocol boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtocolError {
    Limit(LimitError),
    Value(ValueError),
    Revision(RevisionError),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Limit(error) => error.fmt(formatter),
            Self::Value(error) => error.fmt(formatter),
            Self::Revision(error) => error.fmt(formatter),
        }
    }
}

impl core::error::Error for ProtocolError {}

impl From<LimitError> for ProtocolError {
    fn from(error: LimitError) -> Self {
        Self::Limit(error)
    }
}

impl From<ValueError> for ProtocolError {
    fn from(error: ValueError) -> Self {
        Self::Value(error)
    }
}

impl From<RevisionError> for ProtocolError {
    fn from(error: RevisionError) -> Self {
        Self::Revision(error)
    }
}

/// A result returned by a protocol value constructor or validator.
pub type ProtocolResult<T> = Result<T, ProtocolError>;
