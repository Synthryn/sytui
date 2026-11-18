use alloc::vec::Vec;

use super::validation::validate_events;
use crate::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, EventSequence, HostHandle,
    Limits, PointerId, ProtocolError, ProtocolRevision, Revision, SessionId, ValueError, ValueKind,
};

/// Magic bytes reserved for a semantic event batch.
pub const EVENT_MAGIC: [u8; 4] = *b"SYTE";
/// Bytes in an event batch header before the first event record.
pub const EVENT_HEADER_BYTES: usize = 10;
pub const EVENT_TAG_KEY: u8 = 1;
pub const EVENT_TAG_POINTER: u8 = 2;
pub const EVENT_TAG_RESIZE: u8 = 3;
pub const EVENT_TAG_FOCUS: u8 = 4;
pub const EVENT_TAG_COMMAND: u8 = 5;
pub const EVENT_TAG_DIAGNOSTIC: u8 = 6;
pub const EVENT_TAG_LIFECYCLE: u8 = 7;

/// Maximum coordinate accepted from a terminal pointer report.
pub const MAX_POINTER_COORDINATE: i32 = 1_000_000;
/// Maximum absolute pointer movement accepted in one report.
pub const MAX_POINTER_DELTA: i32 = 1_000_000;
/// Maximum viewport dimension represented by a resize event.
pub const MAX_VIEWPORT_DIMENSION: u16 = u16::MAX;

/// The discriminant carried by an event record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum EventKind {
    Key,
    Pointer,
    Resize,
    Focus,
    Command,
    Diagnostic,
    Lifecycle,
}

impl EventKind {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Key => EVENT_TAG_KEY,
            Self::Pointer => EVENT_TAG_POINTER,
            Self::Resize => EVENT_TAG_RESIZE,
            Self::Focus => EVENT_TAG_FOCUS,
            Self::Command => EVENT_TAG_COMMAND,
            Self::Diagnostic => EVENT_TAG_DIAGNOSTIC,
            Self::Lifecycle => EVENT_TAG_LIFECYCLE,
        }
    }

    /// Decode an event kind from its wire tag.
    ///
    /// # Errors
    ///
    /// Returns an error when `tag` is not a known event kind.
    pub fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            EVENT_TAG_KEY => Ok(Self::Key),
            EVENT_TAG_POINTER => Ok(Self::Pointer),
            EVENT_TAG_RESIZE => Ok(Self::Resize),
            EVENT_TAG_FOCUS => Ok(Self::Focus),
            EVENT_TAG_COMMAND => Ok(Self::Command),
            EVENT_TAG_DIAGNOSTIC => Ok(Self::Diagnostic),
            EVENT_TAG_LIFECYCLE => Ok(Self::Lifecycle),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// Keyboard phase reported by the terminal boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyPhase {
    Press,
    Repeat,
    Release,
}

impl KeyPhase {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Press => 0,
            Self::Repeat => 1,
            Self::Release => 2,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::Press),
            1 => Ok(Self::Repeat),
            2 => Ok(Self::Release),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// Pointer phase reported by the terminal boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerPhase {
    Cancel,
    Move,
    Press,
    Release,
    Wheel,
}

impl PointerPhase {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Cancel => 0,
            Self::Move => 1,
            Self::Press => 2,
            Self::Release => 3,
            Self::Wheel => 4,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::Cancel),
            1 => Ok(Self::Move),
            2 => Ok(Self::Press),
            3 => Ok(Self::Release),
            4 => Ok(Self::Wheel),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// Pointer button associated with a pointer phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerButton {
    None,
    Primary,
    Middle,
    Secondary,
}

impl PointerButton {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Primary => 1,
            Self::Middle => 2,
            Self::Secondary => 3,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::None),
            1 => Ok(Self::Primary),
            2 => Ok(Self::Middle),
            3 => Ok(Self::Secondary),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// Modifier bits on a key or pointer event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Modifiers(u16);

impl Modifiers {
    pub const SHIFT: u16 = 1 << 0;
    pub const ALT: u16 = 1 << 1;
    pub const CONTROL: u16 = 1 << 2;
    pub const META: u16 = 1 << 3;
    /// The Kitty super (Windows/Command) modifier.
    pub const SUPER: u16 = 1 << 4;
    /// The Kitty hyper modifier.
    pub const HYPER: u16 = 1 << 5;
    const LEGACY_KNOWN: u16 = Self::SHIFT | Self::ALT | Self::CONTROL | Self::META;
    const KNOWN: u16 = Self::LEGACY_KNOWN | Self::SUPER | Self::HYPER;

    #[must_use]
    pub const fn empty() -> Self {
        Self(0)
    }

    /// Construct a modifier set from validated current-protocol bits.
    ///
    /// # Errors
    ///
    /// Returns an error when `bits` contains an unknown modifier.
    pub fn new(bits: u16) -> Result<Self, ProtocolError> {
        Self::new_for_revision(bits, CURRENT_PROTOCOL_REVISION)
    }

    /// Construct a modifier set using the mask defined by `revision`.
    ///
    /// # Errors
    ///
    /// Returns an error when `bits` contains a modifier unavailable in the
    /// requested protocol revision.
    pub fn new_for_revision(bits: u16, revision: ProtocolRevision) -> Result<Self, ProtocolError> {
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        let known =
            if revision.major() == CURRENT_PROTOCOL_REVISION.major() && revision.minor() >= 5 {
                Self::KNOWN
            } else {
                Self::LEGACY_KNOWN
            };
        if bits & !known != 0 {
            return Err(ValueError::OutOfRange {
                kind: ValueKind::Modifiers,
                actual: i64::from(bits),
            }
            .into());
        }
        Ok(Self(bits))
    }

    #[must_use]
    pub const fn bits(self) -> u16 {
        self.0
    }

    #[must_use]
    pub const fn contains(self, modifier: u16) -> bool {
        self.0 & modifier == modifier
    }
}

/// Outcome of a command routed by the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum CommandOutcome {
    Accepted,
    Rejected,
    Cancelled,
}

impl CommandOutcome {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Accepted => 0,
            Self::Rejected => 1,
            Self::Cancelled => 2,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::Accepted),
            1 => Ok(Self::Rejected),
            2 => Ok(Self::Cancelled),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// Severity attached to a bounded diagnostic.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiagnosticSeverity {
    Info,
    Warning,
    Error,
}

impl DiagnosticSeverity {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::Info => 0,
            Self::Warning => 1,
            Self::Error => 2,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::Info),
            1 => Ok(Self::Warning),
            2 => Ok(Self::Error),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// Lifecycle result that does not carry a user callback or component key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum LifecycleOutcome {
    OpenStarted,
    OpenCompleted,
    CloseStarted,
    CloseCompleted,
    Desynchronized,
    Disposed,
}

impl LifecycleOutcome {
    #[must_use]
    pub const fn tag(self) -> u8 {
        match self {
            Self::OpenStarted => 0,
            Self::OpenCompleted => 1,
            Self::CloseStarted => 2,
            Self::CloseCompleted => 3,
            Self::Desynchronized => 4,
            Self::Disposed => 5,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
        match tag {
            0 => Ok(Self::OpenStarted),
            1 => Ok(Self::OpenCompleted),
            2 => Ok(Self::CloseStarted),
            3 => Ok(Self::CloseCompleted),
            4 => Ok(Self::Desynchronized),
            5 => Ok(Self::Disposed),
            _ => Err(CodecError::UnknownEvent { tag }.into()),
        }
    }
}

/// One bounded event produced by terminal, retained-tree, or lifecycle work.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum SemanticEvent {
    Key {
        sequence: EventSequence,
        target: Option<HostHandle>,
        token: Option<CallbackToken>,
        key: BoundedText,
        text: Option<BoundedText>,
        modifiers: Modifiers,
        phase: KeyPhase,
    },
    Pointer {
        sequence: EventSequence,
        target: Option<HostHandle>,
        pointer: PointerId,
        phase: PointerPhase,
        button: PointerButton,
        column: i32,
        row: i32,
        delta_column: i32,
        delta_row: i32,
        modifiers: Modifiers,
    },
    Resize {
        sequence: EventSequence,
        columns: u16,
        rows: u16,
    },
    Focus {
        sequence: EventSequence,
        target: Option<HostHandle>,
        focused: bool,
    },
    Command {
        sequence: EventSequence,
        target: Option<HostHandle>,
        token: CallbackToken,
        command: BoundedText,
        outcome: CommandOutcome,
    },
    Diagnostic {
        sequence: EventSequence,
        target: Option<HostHandle>,
        severity: DiagnosticSeverity,
        code: BoundedText,
        detail: BoundedText,
    },
    Lifecycle {
        sequence: EventSequence,
        session: SessionId,
        outcome: LifecycleOutcome,
        detail: Option<BoundedText>,
    },
}

impl SemanticEvent {
    #[must_use]
    pub const fn kind(&self) -> EventKind {
        match self {
            Self::Key { .. } => EventKind::Key,
            Self::Pointer { .. } => EventKind::Pointer,
            Self::Resize { .. } => EventKind::Resize,
            Self::Focus { .. } => EventKind::Focus,
            Self::Command { .. } => EventKind::Command,
            Self::Diagnostic { .. } => EventKind::Diagnostic,
            Self::Lifecycle { .. } => EventKind::Lifecycle,
        }
    }

    #[must_use]
    pub const fn sequence(&self) -> EventSequence {
        match self {
            Self::Key { sequence, .. }
            | Self::Pointer { sequence, .. }
            | Self::Resize { sequence, .. }
            | Self::Focus { sequence, .. }
            | Self::Command { sequence, .. }
            | Self::Diagnostic { sequence, .. }
            | Self::Lifecycle { sequence, .. } => *sequence,
        }
    }

    /// Return the conservative encoded size used for event queue admission.
    #[must_use]
    pub fn encoded_size(&self) -> usize {
        let base = 1 + core::mem::size_of::<u64>();
        match self {
            Self::Key { target, token, key, text, .. } => {
                base + option_handle_size(*target)
                    + option_token_size(*token)
                    + text_size(key)
                    + option_text_size(text.as_ref())
                    + core::mem::size_of::<u16>()
                    + 1
            }
            Self::Pointer { target, .. } => {
                base + option_handle_size(*target)
                    + core::mem::size_of::<u64>()
                    + 2
                    + 4 * core::mem::size_of::<i32>()
                    + core::mem::size_of::<u16>()
            }
            Self::Resize { .. } => base + 2 * core::mem::size_of::<u16>(),
            Self::Focus { target, .. } => base + option_handle_size(*target) + 1,
            Self::Command { target, command, .. } => {
                base + option_handle_size(*target)
                    + core::mem::size_of::<u64>()
                    + text_size(command)
                    + 1
            }
            Self::Diagnostic { target, code, detail, .. } => {
                base + option_handle_size(*target) + 1 + text_size(code) + text_size(detail)
            }
            Self::Lifecycle { detail, .. } => {
                base + core::mem::size_of::<u64>() + 1 + option_text_size(detail.as_ref())
            }
        }
    }
}

fn text_size(value: &BoundedText) -> usize {
    core::mem::size_of::<u32>() + value.len()
}

fn option_text_size(value: Option<&BoundedText>) -> usize {
    1 + value.map_or(0, text_size)
}

fn option_handle_size(value: Option<HostHandle>) -> usize {
    1 + value.map_or(0, |_| 3 * core::mem::size_of::<u64>())
}

fn option_token_size(value: Option<CallbackToken>) -> usize {
    1 + value.map_or(0, |_| core::mem::size_of::<u64>())
}

/// A revisioned, size-bounded sequence of semantic events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventBatch {
    pub(super) revision: ProtocolRevision,
    pub(super) events: Vec<SemanticEvent>,
}

impl EventBatch {
    /// Validate and construct a batch using the default protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when an event is invalid or exceeds the protocol limits.
    pub fn new(
        revision: ProtocolRevision,
        events: Vec<SemanticEvent>,
    ) -> Result<Self, ProtocolError> {
        Self::new_with_limits(revision, events, Limits::default())
    }

    /// Validate and construct a batch using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when an event is invalid or exceeds `limits`.
    pub fn new_with_limits(
        revision: ProtocolRevision,
        events: Vec<SemanticEvent>,
        limits: Limits,
    ) -> Result<Self, ProtocolError> {
        validate_events(revision, &events, limits)?;
        Ok(Self { revision, events })
    }

    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    #[must_use]
    pub fn events(&self) -> &[SemanticEvent] {
        &self.events
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    pub fn encoded_size(&self) -> usize {
        EVENT_HEADER_BYTES + self.events.iter().map(SemanticEvent::encoded_size).sum::<usize>()
    }
}
