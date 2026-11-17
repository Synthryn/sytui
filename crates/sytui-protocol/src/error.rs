use core::fmt;

use crate::Revision;

/// The bounded value category that rejected an input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitKind {
    BatchBytes,
    Records,
    NestingDepth,
    TextBytes,
    MediaBytes,
    EventBytes,
    DiagnosticBytes,
    PendingCommits,
    Bytes,
    StyleParameter,
    StylePaint,
}

impl fmt::Display for LimitKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            Self::BatchBytes => "batch bytes",
            Self::Records => "records",
            Self::NestingDepth => "nesting depth",
            Self::TextBytes => "text bytes",
            Self::MediaBytes => "media bytes",
            Self::EventBytes => "event bytes",
            Self::DiagnosticBytes => "diagnostic bytes",
            Self::PendingCommits => "pending commits",
            Self::Bytes => "bytes",
            Self::StyleParameter => "style parameter",
            Self::StylePaint => "style paint",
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
    PointerId,
    Modifiers,
    Coordinate,
    Viewport,
    StyleProgramId,
    StyleSlotOwner,
    StyleParameterDenominator,
    StyleParameterToken,
    StylePaintColor,
    StyleGradient,
    StyleGradientPosition,
    StyleShadowGeometry,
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
            Self::PointerId => "pointer id",
            Self::Modifiers => "modifiers",
            Self::Coordinate => "coordinate",
            Self::Viewport => "viewport",
            Self::StyleProgramId => "style program id",
            Self::StyleSlotOwner => "style slot owner",
            Self::StyleParameterDenominator => "style parameter denominator",
            Self::StyleParameterToken => "style parameter token",
            Self::StylePaintColor => "style paint color",
            Self::StyleGradient => "style gradient",
            Self::StyleGradientPosition => "style gradient position",
            Self::StyleShadowGeometry => "style shadow geometry",
        };
        formatter.write_str(name)
    }
}

/// A malformed mutation batch representation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodecError {
    InvalidMagic,
    Truncated { offset: usize, needed: usize, remaining: usize },
    UnknownOperation { tag: u8 },
    TrailingBytes { offset: usize, remaining: usize },
    EmptyBatch,
    CommitMissing,
    CommitNotLast { index: usize },
    MultipleCommits { index: usize },
    InvalidOperation { tag: u8 },
    LengthOverflow,
    UnknownEvent { tag: u8 },
}

impl fmt::Display for CodecError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMagic => formatter.write_str("mutation batch magic is invalid"),
            Self::Truncated { offset, needed, remaining } => write!(
                formatter,
                "mutation batch is truncated at {offset}: need {needed} bytes, have {remaining}"
            ),
            Self::UnknownOperation { tag } => {
                write!(formatter, "mutation operation tag {tag} is unknown")
            }
            Self::TrailingBytes { offset, remaining } => write!(
                formatter,
                "mutation batch has {remaining} trailing bytes at offset {offset}"
            ),
            Self::EmptyBatch => formatter.write_str("mutation batch must contain an operation"),
            Self::CommitMissing => formatter.write_str("mutation batch must end with a commit"),
            Self::CommitNotLast { index } => {
                write!(formatter, "commit operation at index {index} is not last")
            }
            Self::MultipleCommits { index } => {
                write!(formatter, "mutation batch has a second commit at index {index}")
            }
            Self::InvalidOperation { tag } => {
                write!(formatter, "mutation operation tag {tag} has invalid fields")
            }
            Self::LengthOverflow => formatter.write_str("mutation batch length overflows usize"),
            Self::UnknownEvent { tag } => write!(formatter, "semantic event tag {tag} is unknown"),
        }
    }
}

impl core::error::Error for CodecError {}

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
    OutOfRange { kind: ValueKind, actual: i64 },
    InvalidUtf8,
    InvalidOrder { kind: ValueKind },
}

impl fmt::Display for ValueError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty { kind } => write!(formatter, "{kind} must not be empty"),
            Self::Zero { kind } => write!(formatter, "{kind} must not be zero"),
            Self::OutOfRange { kind, actual } => {
                write!(formatter, "{kind} is out of range (was {actual})")
            }
            Self::InvalidUtf8 => formatter.write_str("text is not valid UTF-8"),
            Self::InvalidOrder { kind } => write!(formatter, "{kind} is not ordered"),
        }
    }
}

impl core::error::Error for ValueError {}

/// The stable category for a raw cell-surface admission failure.
///
/// These categories are deliberately independent of the native language and
/// of the diagnostic text attached by an engine.  Bindings can use the code
/// when they need to branch on an error without parsing human-readable text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellSurfaceErrorKind {
    /// The cell array or its dimensions have an invalid shape.
    InvalidShape,
    /// A coordinate, rectangle, or span exceeds the surface bounds.
    InvalidBounds,
    /// Grapheme or continuation metadata is inconsistent.
    InvalidContinuation,
    /// Style metadata is invalid or unsupported.
    InvalidStyle,
    /// Cursor metadata is outside the admitted surface.
    InvalidCursor,
    /// A configured limit is zero or outside the native limit.
    InvalidLimit,
    /// A valid limit was exceeded by admitted content.
    LimitExceeded,
    /// Checked coordinate or budget arithmetic overflowed.
    ArithmeticOverflow,
}

impl CellSurfaceErrorKind {
    /// Return the stable language-neutral error code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidShape => "cell_surface.invalid_shape",
            Self::InvalidBounds => "cell_surface.invalid_bounds",
            Self::InvalidContinuation => "cell_surface.invalid_continuation",
            Self::InvalidStyle => "cell_surface.invalid_style",
            Self::InvalidCursor => "cell_surface.invalid_cursor",
            Self::InvalidLimit => "cell_surface.invalid_limit",
            Self::LimitExceeded => "cell_surface.limit_exceeded",
            Self::ArithmeticOverflow => "cell_surface.arithmetic_overflow",
        }
    }
}

impl fmt::Display for CellSurfaceErrorKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code())
    }
}

/// A structured raw cell-surface error without native memory-layout details.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CellSurfaceError {
    kind: CellSurfaceErrorKind,
}

impl CellSurfaceError {
    /// Construct an error with the supplied stable category.
    #[must_use]
    pub const fn new(kind: CellSurfaceErrorKind) -> Self {
        Self { kind }
    }

    /// Return the stable category of the error.
    #[must_use]
    pub const fn kind(self) -> CellSurfaceErrorKind {
        self.kind
    }

    /// Return the stable language-neutral error code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        self.kind.code()
    }
}

impl fmt::Display for CellSurfaceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code())
    }
}

impl core::error::Error for CellSurfaceError {}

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
    Codec(CodecError),
    CellSurface(CellSurfaceError),
    StyleAuthoring(crate::StyleAuthoringError),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Limit(error) => error.fmt(formatter),
            Self::Value(error) => error.fmt(formatter),
            Self::Revision(error) => error.fmt(formatter),
            Self::Codec(error) => error.fmt(formatter),
            Self::CellSurface(error) => error.fmt(formatter),
            Self::StyleAuthoring(error) => error.fmt(formatter),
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

impl From<CodecError> for ProtocolError {
    fn from(error: CodecError) -> Self {
        Self::Codec(error)
    }
}

impl From<CellSurfaceError> for ProtocolError {
    fn from(error: CellSurfaceError) -> Self {
        Self::CellSurface(error)
    }
}

impl From<crate::StyleAuthoringError> for ProtocolError {
    fn from(error: crate::StyleAuthoringError) -> Self {
        Self::StyleAuthoring(error)
    }
}

/// A result returned by a protocol value constructor or validator.
pub type ProtocolResult<T> = Result<T, ProtocolError>;
