use super::{ChildPtyError, HostHandle, TerminalSize, fmt};

/// Errors returned while routing semantic input to a child PTY.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChildPtyInputError {
    /// The child PTY rejected a write, resize, or lifecycle operation.
    Child(ChildPtyError),
    /// The child route is not mounted.
    Unmounted,
    /// The child route is mounted but does not currently own focus.
    Unfocused,
    /// A record belongs to a different session generation.
    StaleSession { expected: u64, actual: u64 },
    /// A record belongs to a different route generation.
    StaleRoute { expected: String, actual: String },
    /// A resize record is older than the latest admitted resize.
    StaleResize { expected: u64, actual: u64 },
    /// A same-generation resize conflicts with the already-admitted size.
    ResizeConflict { generation: u64, expected: TerminalSize, actual: TerminalSize },
    /// A public resize record omitted its ordering generation.
    MissingResizeGeneration,
    /// No newer resize generation can be represented.
    ResizeGenerationExhausted,
    /// The encoded record exceeds the bridge's input budget.
    InputLimit { actual: usize, maximum: usize },
    /// A pointer identity is zero and cannot be captured.
    InvalidPointer,
    /// The input record targets another focused child.
    TargetMismatch { expected: Option<HostHandle>, actual: Option<HostHandle> },
    /// The child route cannot be mounted because its owner is not running.
    ChildNotRunning,
    /// No child owner is bound to this route.
    ChildNotMounted,
    /// The operation was presented with another child owner.
    ChildIdentityMismatch { expected: u64, actual: u64 },
    /// A paste record is not safe without child bracketed-paste mode.
    PasteUnavailable,
    /// A paste payload contains the child parser's end delimiter.
    PasteDelimiter,
    /// A semantic key does not have trustworthy associated-text provenance.
    AssociatedTextMismatch,
    /// A pointer event did not belong to an active capture.
    PointerNotCaptured,
    /// The bounded pointer-capture table is full.
    CaptureLimit { actual: usize, maximum: usize },
    /// The child has not enabled a compatible mouse-report mode.
    MouseUnavailable,
    /// Pixel mouse coordinates cannot be safely projected to child cells.
    UnsupportedMouseCoordinates,
    /// The selected mouse encoding cannot represent the supplied coordinates.
    MouseCoordinateLimit,
    /// The child requested a mouse encoding this bridge cannot provide.
    UnsupportedMouseEncoding,
    /// The semantic record is not a child input operation.
    UnsupportedEvent(&'static str),
    /// The logical key has no admitted VT representation.
    UnsupportedKey,
    /// A text record contains an unproven C0, DEL, or escape control.
    UnprovenControl,
}

impl fmt::Display for ChildPtyInputError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Child(error) => error.fmt(formatter),
            Self::Unmounted => formatter.write_str("child PTY input route is unmounted"),
            Self::Unfocused => formatter.write_str("child PTY input route is not focused"),
            Self::StaleSession { expected, actual } => {
                write!(formatter, "stale child PTY input session {actual}; expected {expected}")
            }
            Self::StaleRoute { expected, actual } => {
                write!(formatter, "stale child PTY input route {actual}; expected {expected}")
            }
            Self::StaleResize { expected, actual } => {
                write!(formatter, "stale child PTY resize {actual}; latest is {expected}")
            }
            Self::ResizeConflict { generation, expected, actual } => write!(
                formatter,
                "child PTY resize generation {generation} conflicts: {}x{} vs {}x{}",
                actual.columns, actual.rows, expected.columns, expected.rows
            ),
            Self::MissingResizeGeneration => {
                formatter.write_str("child PTY resize record is missing its generation")
            }
            Self::ResizeGenerationExhausted => {
                formatter.write_str("child PTY resize generation is exhausted")
            }
            Self::InputLimit { actual, maximum } => {
                write!(formatter, "child PTY input exceeded {maximum} bytes (got {actual})")
            }
            Self::InvalidPointer => {
                formatter.write_str("child PTY pointer identity must be non-zero")
            }
            Self::TargetMismatch { expected, actual } => {
                write!(formatter, "child PTY input target {actual:?} does not match {expected:?}")
            }
            Self::ChildNotRunning => formatter.write_str("child PTY owner is not running"),
            Self::ChildNotMounted => formatter.write_str("child PTY owner is not mounted"),
            Self::ChildIdentityMismatch { expected, actual } => {
                write!(formatter, "child PTY owner {actual} does not match {expected}")
            }
            Self::PasteUnavailable => {
                formatter.write_str("child PTY has not enabled bracketed paste")
            }
            Self::PasteDelimiter => {
                formatter.write_str("child PTY paste contains its end delimiter")
            }
            Self::AssociatedTextMismatch => {
                formatter.write_str("child PTY key text does not agree with its provenance")
            }
            Self::PointerNotCaptured => {
                formatter.write_str("child PTY pointer event is outside the active capture")
            }
            Self::CaptureLimit { actual, maximum } => {
                write!(formatter, "child PTY captures exceed {maximum} entries (got {actual})")
            }
            Self::MouseUnavailable => {
                formatter.write_str("child PTY has not enabled a compatible mouse mode")
            }
            Self::UnsupportedMouseCoordinates => {
                formatter.write_str("pixel mouse coordinates are not admitted by child PTY input")
            }
            Self::MouseCoordinateLimit => {
                formatter.write_str("mouse coordinates exceed the selected child PTY encoding")
            }
            Self::UnsupportedMouseEncoding => {
                formatter.write_str("child PTY requested an unsupported mouse encoding")
            }
            Self::UnsupportedEvent(kind) => {
                write!(formatter, "child PTY input does not accept {kind} records")
            }
            Self::UnsupportedKey => {
                formatter.write_str("child PTY key has no admitted VT encoding")
            }
            Self::UnprovenControl => {
                formatter.write_str("child PTY text contains an unproven control")
            }
        }
    }
}

impl std::error::Error for ChildPtyInputError {}

impl From<ChildPtyError> for ChildPtyInputError {
    fn from(error: ChildPtyError) -> Self {
        Self::Child(error)
    }
}
