use alloc::vec::Vec;

use crate::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, EventSequence, HostHandle,
    LimitKind, Limits, MAX_RECORDS, PointerId, ProtocolError, ProtocolRevision, Revision,
    SessionId, ValueError, ValueKind,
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::Press => 0,
            Self::Repeat => 1,
            Self::Release => 2,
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::Cancel => 0,
            Self::Move => 1,
            Self::Press => 2,
            Self::Release => 3,
            Self::Wheel => 4,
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Primary => 1,
            Self::Middle => 2,
            Self::Secondary => 3,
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
    const KNOWN: u16 = Self::SHIFT | Self::ALT | Self::CONTROL | Self::META;

    pub const fn empty() -> Self {
        Self(0)
    }

    pub fn new(bits: u16) -> Result<Self, ProtocolError> {
        if bits & !Self::KNOWN != 0 {
            return Err(ValueError::OutOfRange {
                kind: ValueKind::Modifiers,
                actual: i64::from(bits),
            }
            .into());
        }
        Ok(Self(bits))
    }

    pub const fn bits(self) -> u16 {
        self.0
    }

    pub const fn contains(self, modifier: u16) -> bool {
        self.0 & modifier == modifier
    }
}

/// Outcome of a command routed by the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandOutcome {
    Accepted,
    Rejected,
    Cancelled,
}

impl CommandOutcome {
    pub const fn tag(self) -> u8 {
        match self {
            Self::Accepted => 0,
            Self::Rejected => 1,
            Self::Cancelled => 2,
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::Info => 0,
            Self::Warning => 1,
            Self::Error => 2,
        }
    }
}

/// Lifecycle result that does not carry a user callback or component key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleOutcome {
    OpenStarted,
    OpenCompleted,
    CloseStarted,
    CloseCompleted,
    Desynchronized,
    Disposed,
}

impl LifecycleOutcome {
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
}

/// One bounded event produced by terminal, retained-tree, or lifecycle work.
#[derive(Debug, Clone, PartialEq, Eq)]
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
    pub fn encoded_size(&self) -> usize {
        let base = 1 + core::mem::size_of::<u64>();
        match self {
            Self::Key { target, token, key, text, .. } => {
                base + option_handle_size(*target)
                    + option_token_size(*token)
                    + text_size(key)
                    + option_text_size(text.as_ref())
                    + core::mem::size_of::<u16>()
                    + 2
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

    fn validate(&self, limits: Limits) -> Result<(), ProtocolError> {
        match self {
            Self::Key { key, text, modifiers, .. } => {
                non_empty(key, ValueKind::Text)?;
                if let Some(text) = text {
                    limits.validate_batch(0, 0, 0, text.len())?;
                }
                Modifiers::new(modifiers.bits())?;
            }
            Self::Pointer { column, row, delta_column, delta_row, modifiers, .. } => {
                coordinate(*column)?;
                coordinate(*row)?;
                delta(*delta_column)?;
                delta(*delta_row)?;
                Modifiers::new(modifiers.bits())?;
            }
            Self::Resize { columns, rows, .. } => {
                if *columns == 0 || *rows == 0 {
                    return Err(ValueError::Zero { kind: ValueKind::Viewport }.into());
                }
            }
            Self::Command { command, .. } => non_empty(command, ValueKind::Text)?,
            Self::Diagnostic { code, .. } => non_empty(code, ValueKind::Text)?,
            Self::Lifecycle { detail, .. } => {
                if let Some(detail) = detail {
                    limits.validate_batch(0, 0, 0, detail.len())?;
                }
            }
            Self::Focus { .. } => {}
        }
        Ok(())
    }

    fn text_bytes(&self) -> usize {
        match self {
            Self::Key { key, text, .. } => key.len() + text.as_ref().map_or(0, BoundedText::len),
            Self::Command { command, .. } => command.len(),
            Self::Diagnostic { code, detail, .. } => code.len() + detail.len(),
            Self::Lifecycle { detail, .. } => detail.as_ref().map_or(0, BoundedText::len),
            Self::Pointer { .. } | Self::Resize { .. } | Self::Focus { .. } => 0,
        }
    }

    fn diagnostic_bytes(&self) -> usize {
        match self {
            Self::Diagnostic { code, detail, .. } => code.len() + detail.len(),
            _ => 0,
        }
    }
}

/// A revisioned, size-bounded sequence of semantic events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventBatch {
    revision: ProtocolRevision,
    events: Vec<SemanticEvent>,
}

impl EventBatch {
    pub fn new(
        revision: ProtocolRevision,
        events: Vec<SemanticEvent>,
    ) -> Result<Self, ProtocolError> {
        Self::new_with_limits(revision, events, Limits::default())
    }

    pub fn new_with_limits(
        revision: ProtocolRevision,
        events: Vec<SemanticEvent>,
        limits: Limits,
    ) -> Result<Self, ProtocolError> {
        limits.validate()?;
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        if events.len() > MAX_RECORDS as usize {
            return Err(crate::LimitError::Exceeded {
                kind: LimitKind::Records,
                actual: events.len() as u64,
                maximum: MAX_RECORDS as u64,
            }
            .into());
        }

        let mut encoded_size = EVENT_HEADER_BYTES;
        let mut text_bytes = 0_usize;
        let mut diagnostic_bytes = 0_usize;
        for event in &events {
            event.validate(limits)?;
            encoded_size = encoded_size
                .checked_add(event.encoded_size())
                .ok_or(crate::CodecError::LengthOverflow)?;
            text_bytes = text_bytes
                .checked_add(event.text_bytes())
                .ok_or(crate::CodecError::LengthOverflow)?;
            diagnostic_bytes = diagnostic_bytes
                .checked_add(event.diagnostic_bytes())
                .ok_or(crate::CodecError::LengthOverflow)?;
        }
        limits.validate_event_bytes(encoded_size)?;
        limits.validate_batch(0, events.len(), 0, text_bytes)?;
        limits.validate_diagnostic_bytes(diagnostic_bytes)?;
        Ok(Self { revision, events })
    }

    pub const fn revision(&self) -> Revision {
        self.revision
    }

    pub fn events(&self) -> &[SemanticEvent] {
        &self.events
    }

    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    pub fn encoded_size(&self) -> usize {
        EVENT_HEADER_BYTES + self.events.iter().map(SemanticEvent::encoded_size).sum::<usize>()
    }
}

fn non_empty(value: &BoundedText, kind: ValueKind) -> Result<(), ProtocolError> {
    if value.is_empty() { Err(ValueError::Empty { kind }.into()) } else { Ok(()) }
}

fn coordinate(value: i32) -> Result<(), ProtocolError> {
    if !(0..=MAX_POINTER_COORDINATE).contains(&value) {
        return Err(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(value),
        }
        .into());
    }
    Ok(())
}

fn delta(value: i32) -> Result<(), ProtocolError> {
    if !(-MAX_POINTER_DELTA..=MAX_POINTER_DELTA).contains(&value) {
        return Err(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(value),
        }
        .into());
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use alloc::vec;

    use super::*;
    use crate::{NodeId, SessionId};

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(7).expect("session"),
            NodeId::new(node).expect("node"),
            crate::NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, crate::MAX_TEXT_BYTES).expect("text")
    }

    fn sequence(value: u64) -> EventSequence {
        EventSequence::new(value).expect("sequence")
    }

    #[test]
    fn canonical_event_vector_preserves_discriminants_and_handles() {
        let events = vec![
            SemanticEvent::Key {
                sequence: sequence(1),
                target: Some(handle(3)),
                token: Some(CallbackToken::new(4).expect("token")),
                key: text("Enter"),
                text: None,
                modifiers: Modifiers::new(Modifiers::CONTROL).expect("modifiers"),
                phase: KeyPhase::Press,
            },
            SemanticEvent::Pointer {
                sequence: sequence(2),
                target: Some(handle(3)),
                pointer: PointerId::new(9).expect("pointer"),
                phase: PointerPhase::Release,
                button: PointerButton::Primary,
                column: 4,
                row: 5,
                delta_column: 0,
                delta_row: -1,
                modifiers: Modifiers::empty(),
            },
            SemanticEvent::Resize { sequence: sequence(3), columns: 80, rows: 24 },
            SemanticEvent::Focus { sequence: sequence(4), target: Some(handle(3)), focused: true },
            SemanticEvent::Command {
                sequence: sequence(5),
                target: Some(handle(3)),
                token: CallbackToken::new(10).expect("token"),
                command: text("submit"),
                outcome: CommandOutcome::Accepted,
            },
            SemanticEvent::Diagnostic {
                sequence: sequence(6),
                target: None,
                severity: DiagnosticSeverity::Warning,
                code: text("SYTUI_LIMIT"),
                detail: text("bounded"),
            },
            SemanticEvent::Lifecycle {
                sequence: sequence(7),
                session: SessionId::new(7).expect("session"),
                outcome: LifecycleOutcome::OpenCompleted,
                detail: Some(text("ready")),
            },
        ];
        let batch = EventBatch::new(CURRENT_PROTOCOL_REVISION, events.clone()).expect("batch");

        assert_eq!(batch.revision(), CURRENT_PROTOCOL_REVISION);
        assert_eq!(batch.events(), events.as_slice());
        assert_eq!(batch.events()[0].kind().tag(), EVENT_TAG_KEY);
        assert_eq!(batch.events()[6].kind().tag(), EVENT_TAG_LIFECYCLE);
        assert!(batch.encoded_size() < crate::MAX_EVENT_BYTES as usize);
    }

    #[test]
    fn future_revision_and_unknown_event_tag_fail_closed() {
        assert!(matches!(
            EventBatch::new(Revision::new(0, 2), Vec::new()),
            Err(ProtocolError::Revision(_))
        ));
        assert!(matches!(
            EventKind::from_tag(0xff),
            Err(ProtocolError::Codec(CodecError::UnknownEvent { tag: 0xff }))
        ));
    }

    #[test]
    fn hostile_events_are_rejected_before_queue_admission() {
        let key = SemanticEvent::Key {
            sequence: sequence(1),
            target: None,
            token: None,
            key: text(""),
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        };
        assert!(matches!(
            EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![key]),
            Err(ProtocolError::Value(ValueError::Empty { kind: ValueKind::Text }))
        ));

        let pointer = SemanticEvent::Pointer {
            sequence: sequence(2),
            target: None,
            pointer: PointerId::new(9).expect("pointer"),
            phase: PointerPhase::Move,
            button: PointerButton::None,
            column: -1,
            row: 0,
            delta_column: 0,
            delta_row: 0,
            modifiers: Modifiers::empty(),
        };
        assert!(matches!(
            EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![pointer]),
            Err(ProtocolError::Value(ValueError::OutOfRange { kind: ValueKind::Coordinate, .. }))
        ));
    }

    #[test]
    fn event_and_diagnostic_limits_are_independent() {
        let diagnostic = SemanticEvent::Diagnostic {
            sequence: sequence(1),
            target: Some(handle(1)),
            severity: DiagnosticSeverity::Error,
            code: text("code"),
            detail: text("detail"),
        };
        let limits = Limits::new(1024, 8, 4, 64, 1024, 4, 8).expect("limits");
        assert!(matches!(
            EventBatch::new_with_limits(CURRENT_PROTOCOL_REVISION, vec![diagnostic], limits),
            Err(ProtocolError::Limit(crate::LimitError::Exceeded {
                kind: LimitKind::DiagnosticBytes,
                ..
            }))
        ));

        let limits = Limits::new(1024, 8, 4, 64, 16, 64, 8).expect("limits");
        let event = SemanticEvent::Resize { sequence: sequence(2), columns: 80, rows: 24 };
        assert!(matches!(
            EventBatch::new_with_limits(CURRENT_PROTOCOL_REVISION, vec![event], limits),
            Err(ProtocolError::Limit(crate::LimitError::Exceeded {
                kind: LimitKind::EventBytes,
                ..
            }))
        ));
    }

    #[test]
    fn modifiers_reject_unknown_bits() {
        assert!(matches!(
            Modifiers::new(0x8000),
            Err(ProtocolError::Value(ValueError::OutOfRange { kind: ValueKind::Modifiers, .. }))
        ));
        assert_eq!(Modifiers::empty().bits(), 0);
    }
}
