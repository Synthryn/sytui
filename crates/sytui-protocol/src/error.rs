//! Typed codec, limit and value errors with the categories they report.

use core::fmt;

use crate::Revision;

/// The bounded value category that rejected an input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum LimitKind {
    /// Encoded batch size.
    BatchBytes,
    /// Record count.
    Records,
    /// Depth of nested records.
    NestingDepth,
    /// Text length.
    TextBytes,
    /// Media payload size.
    MediaBytes,
    /// Encoded event batch size.
    EventBytes,
    /// Diagnostic payload size.
    DiagnosticBytes,
    /// Commits awaiting acknowledgement.
    PendingCommits,
    /// Byte-string length.
    Bytes,
    /// Style-parameter payload.
    StyleParameter,
    /// Style-paint payload.
    StylePaint,
}

impl fmt::Display for LimitKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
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
        f.write_str(name)
    }
}

/// The kind of value that failed a value-level invariant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ValueKind {
    /// A byte string.
    Bytes,
    /// A text string.
    Text,
    /// A session identifier.
    SessionId,
    /// A node identifier.
    NodeId,
    /// A generation counter that identifies one lifetime of a node.
    NodeGeneration,
    /// A transaction identifier.
    TransactionId,
    /// A token that identifies a registered callback.
    CallbackToken,
    /// An event sequence number.
    EventSequence,
    /// A pointer identifier.
    PointerId,
    /// A modifier bit set.
    Modifiers,
    /// A pointer coordinate.
    Coordinate,
    /// A viewport dimension.
    Viewport,
    /// A style program identifier.
    StyleProgramId,
    /// The program or theme that owns a style slot.
    StyleSlotOwner,
    /// A style-parameter fraction denominator.
    StyleParameterDenominator,
    /// A style-parameter theme token.
    StyleParameterToken,
    /// A color accepted by a style paint value.
    StylePaintColor,
    /// A gradient accepted by a style paint value.
    StyleGradient,
    /// A gradient stop position.
    StyleGradientPosition,
    /// The offset, blur or spread of a shadow.
    StyleShadowGeometry,
}

impl fmt::Display for ValueKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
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
        f.write_str(name)
    }
}

/// A malformed mutation batch representation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum CodecError {
    /// The batch does not start with the expected magic bytes.
    InvalidMagic,
    /// The input ended inside a record.
    Truncated {
        /// Byte offset.
        offset: usize,
        /// Bytes needed.
        needed: usize,
        /// Bytes left.
        remaining: usize,
    },
    /// A mutation tag is not defined.
    UnknownOperation {
        /// The unrecognized tag.
        tag: u8,
    },
    /// Bytes follow the last record.
    TrailingBytes {
        /// Byte offset.
        offset: usize,
        /// Bytes left.
        remaining: usize,
    },
    /// The batch has no records.
    EmptyBatch,
    /// The batch has no commit record.
    CommitMissing,
    /// The commit record is not the last.
    CommitNotLast {
        /// Record index.
        index: usize,
    },
    /// The batch has more than one commit.
    MultipleCommits {
        /// Record index.
        index: usize,
    },
    /// A record is not valid at its position.
    InvalidOperation {
        /// The unrecognized tag.
        tag: u8,
    },
    /// A length does not fit the address space.
    LengthOverflow,
    /// An event tag is not defined.
    UnknownEvent {
        /// The unrecognized tag.
        tag: u8,
    },
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMagic => f.write_str("mutation batch magic is invalid"),
            Self::Truncated { offset, needed, remaining } => write!(
                f,
                "mutation batch is truncated at {offset}: need {needed} bytes, have {remaining}"
            ),
            Self::UnknownOperation { tag } => {
                write!(f, "mutation operation tag {tag} is unknown")
            }
            Self::TrailingBytes { offset, remaining } => {
                write!(f, "mutation batch has {remaining} trailing bytes at offset {offset}")
            }
            Self::EmptyBatch => f.write_str("mutation batch must contain an operation"),
            Self::CommitMissing => f.write_str("mutation batch must end with a commit"),
            Self::CommitNotLast { index } => {
                write!(f, "commit operation at index {index} is not last")
            }
            Self::MultipleCommits { index } => {
                write!(f, "mutation batch has a second commit at index {index}")
            }
            Self::InvalidOperation { tag } => {
                write!(f, "mutation operation tag {tag} has invalid fields")
            }
            Self::LengthOverflow => f.write_str("mutation batch length overflows usize"),
            Self::UnknownEvent { tag } => write!(f, "semantic event tag {tag} is unknown"),
        }
    }
}

impl core::error::Error for CodecError {}

/// An input exceeded one of the protocol's explicit bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum LimitError {
    /// A configured limit is zero or otherwise unusable.
    Invalid {
        /// The limit or value category.
        kind: LimitKind,
        /// The limit.
        maximum: u64,
    },
    /// A value is larger than its limit.
    Exceeded {
        /// The limit or value category.
        kind: LimitKind,
        /// The observed value.
        actual: u64,
        /// The limit.
        maximum: u64,
    },
}

impl fmt::Display for LimitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid { kind, maximum } => {
                write!(f, "{kind} limit must be greater than zero (was {maximum})")
            }
            Self::Exceeded { kind, actual, maximum } => {
                write!(f, "{kind} limit exceeded: {actual} > {maximum}")
            }
        }
    }
}

impl core::error::Error for LimitError {}

/// A bounded value violated a representation invariant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ValueError {
    /// The value must not be empty.
    Empty {
        /// The limit or value category.
        kind: ValueKind,
    },
    /// The value must not be zero.
    Zero {
        /// The limit or value category.
        kind: ValueKind,
    },
    /// The value is outside its range.
    OutOfRange {
        /// The limit or value category.
        kind: ValueKind,
        /// The observed value.
        actual: i64,
    },
    /// The bytes are not UTF-8.
    InvalidUtf8,
    /// Values are not in the required order.
    InvalidOrder {
        /// The limit or value category.
        kind: ValueKind,
    },
}

impl fmt::Display for ValueError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty { kind } => write!(f, "{kind} must not be empty"),
            Self::Zero { kind } => write!(f, "{kind} must not be zero"),
            Self::OutOfRange { kind, actual } => {
                write!(f, "{kind} is out of range (was {actual})")
            }
            Self::InvalidUtf8 => f.write_str("text is not valid UTF-8"),
            Self::InvalidOrder { kind } => write!(f, "{kind} is not ordered"),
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
#[non_exhaustive]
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl core::error::Error for CellSurfaceError {}

/// A revision string or compatibility check was invalid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum RevisionError {
    /// The string is empty.
    Empty,
    /// The string is not `major.minor`.
    InvalidFormat,
    /// A component has a leading zero.
    LeadingZero,
    /// A component does not fit its integer type.
    ComponentOverflow,
    /// The requested revision is newer than the supported one.
    Incompatible {
        /// The newest supported revision.
        supported: Revision,
        /// The revision asked for.
        requested: Revision,
    },
}

impl fmt::Display for RevisionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("revision must not be empty"),
            Self::InvalidFormat => f.write_str("revision must be major.minor"),
            Self::LeadingZero => f.write_str("revision components must be canonical"),
            Self::ComponentOverflow => f.write_str("revision component is too large"),
            Self::Incompatible { supported, requested } => {
                write!(f, "revision {requested} is not supported by {supported}")
            }
        }
    }
}

impl core::error::Error for RevisionError {}

/// The common error type for validation at the protocol boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ProtocolError {
    /// A configured limit was violated.
    Limit(LimitError),
    /// A value invariant failed.
    Value(ValueError),
    /// A revision is malformed or unsupported.
    Revision(RevisionError),
    /// A batch is malformed.
    Codec(CodecError),
    /// A cell surface is invalid.
    CellSurface(CellSurfaceError),
    /// A style-authoring packet is invalid.
    StyleAuthoring(crate::StyleAuthoringError),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Limit(error) => error.fmt(f),
            Self::Value(error) => error.fmt(f),
            Self::Revision(error) => error.fmt(f),
            Self::Codec(error) => error.fmt(f),
            Self::CellSurface(error) => error.fmt(f),
            Self::StyleAuthoring(error) => error.fmt(f),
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
