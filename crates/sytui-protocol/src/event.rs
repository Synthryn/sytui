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
    pub const fn tag(self) -> u8 {
        match self {
            Self::Press => 0,
            Self::Repeat => 1,
            Self::Release => 2,
        }
    }

    fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::Cancel => 0,
            Self::Move => 1,
            Self::Press => 2,
            Self::Release => 3,
            Self::Wheel => 4,
        }
    }

    fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Primary => 1,
            Self::Middle => 2,
            Self::Secondary => 3,
        }
    }

    fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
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

    fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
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
    pub const fn tag(self) -> u8 {
        match self {
            Self::Info => 0,
            Self::Warning => 1,
            Self::Error => 2,
        }
    }

    fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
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

    fn from_tag(tag: u8) -> Result<Self, ProtocolError> {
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

    fn validate(&self, revision: ProtocolRevision, limits: Limits) -> Result<(), ProtocolError> {
        match self {
            Self::Key { key, text, modifiers, .. } => {
                non_empty(key, ValueKind::Text)?;
                if let Some(text) = text {
                    limits.validate_batch(0, 0, 0, text.len())?;
                }
                Modifiers::new_for_revision(modifiers.bits(), revision)?;
            }
            Self::Pointer { column, row, delta_column, delta_row, modifiers, .. } => {
                coordinate(*column)?;
                coordinate(*row)?;
                delta(*delta_column)?;
                delta(*delta_row)?;
                Modifiers::new_for_revision(modifiers.bits(), revision)?;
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

    /// Encode all semantic events with little-endian fixed-width values and
    /// length-prefixed UTF-8 text.
    ///
    /// # Errors
    ///
    /// Returns an error when an event violates the protocol limits.
    pub fn encode(&self) -> Result<Vec<u8>, ProtocolError> {
        self.encode_with_limits(Limits::default())
    }

    /// Encode all semantic events using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when an event violates `limits` or the encoded size overflows.
    pub fn encode_with_limits(&self, limits: Limits) -> Result<Vec<u8>, ProtocolError> {
        let encoded_size = validate_events(self.revision, &self.events, limits)?;
        let count = u16::try_from(self.events.len()).map_err(|_| CodecError::LengthOverflow)?;
        let mut bytes = Vec::with_capacity(encoded_size);
        bytes.extend_from_slice(&EVENT_MAGIC);
        put_u16(&mut bytes, self.revision.major());
        put_u16(&mut bytes, self.revision.minor());
        put_u16(&mut bytes, count);
        for event in &self.events {
            encode_event(&mut bytes, event)?;
        }
        Ok(bytes)
    }

    /// Decode a complete semantic event batch after validating all lengths.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed, incompatible, or exceeds the limits.
    pub fn decode(bytes: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_with_limits(bytes, Limits::default())
    }

    /// Decode a complete semantic event batch using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed, incompatible, or exceeds `limits`.
    pub fn decode_with_limits(bytes: &[u8], limits: Limits) -> Result<Self, ProtocolError> {
        limits.validate()?;
        if bytes.len() > usize_from_u32(limits.max_event_bytes())? {
            return Err(crate::LimitError::Exceeded {
                kind: LimitKind::EventBytes,
                actual: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
                maximum: u64::from(limits.max_event_bytes()),
            }
            .into());
        }
        if bytes.len() < EVENT_HEADER_BYTES {
            return Err(CodecError::Truncated {
                offset: 0,
                needed: EVENT_HEADER_BYTES,
                remaining: bytes.len(),
            }
            .into());
        }
        if bytes[..EVENT_MAGIC.len()] != EVENT_MAGIC {
            return Err(CodecError::InvalidMagic.into());
        }
        let mut cursor = EVENT_MAGIC.len();
        let revision = Revision::new(read_u16(bytes, &mut cursor)?, read_u16(bytes, &mut cursor)?);
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        let count = usize::from(read_u16(bytes, &mut cursor)?);
        limits.validate_batch(0, count, 1, 0)?;
        if count > usize_from_u32(MAX_RECORDS)? {
            return Err(crate::LimitError::Exceeded {
                kind: LimitKind::Records,
                actual: u64::try_from(count).unwrap_or(u64::MAX),
                maximum: u64::from(MAX_RECORDS),
            }
            .into());
        }
        let minimum_records = count
            .checked_mul(1 + core::mem::size_of::<u64>())
            .and_then(|value| EVENT_HEADER_BYTES.checked_add(value))
            .ok_or(CodecError::LengthOverflow)?;
        if bytes.len() < minimum_records {
            return Err(CodecError::Truncated {
                offset: cursor,
                needed: minimum_records - cursor,
                remaining: bytes.len() - cursor,
            }
            .into());
        }

        let mut scan_cursor = cursor;
        let mut text_bytes = 0_usize;
        let mut diagnostic_bytes = 0_usize;
        for _ in 0..count {
            let (_tag, event_text, event_diagnostic) =
                scan_event(bytes, &mut scan_cursor, limits.max_text_bytes(), revision)?;
            text_bytes = text_bytes.checked_add(event_text).ok_or(CodecError::LengthOverflow)?;
            diagnostic_bytes =
                diagnostic_bytes.checked_add(event_diagnostic).ok_or(CodecError::LengthOverflow)?;
            if text_bytes > usize_from_u32(limits.max_text_bytes())? {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::TextBytes,
                    actual: u64::try_from(text_bytes).unwrap_or(u64::MAX),
                    maximum: u64::from(limits.max_text_bytes()),
                }
                .into());
            }
            if diagnostic_bytes > usize_from_u32(limits.max_diagnostic_bytes())? {
                return Err(crate::LimitError::Exceeded {
                    kind: LimitKind::DiagnosticBytes,
                    actual: u64::try_from(diagnostic_bytes).unwrap_or(u64::MAX),
                    maximum: u64::from(limits.max_diagnostic_bytes()),
                }
                .into());
            }
        }
        if scan_cursor != bytes.len() {
            return Err(CodecError::TrailingBytes {
                offset: scan_cursor,
                remaining: bytes.len() - scan_cursor,
            }
            .into());
        }

        let mut events = Vec::with_capacity(count);
        for _ in 0..count {
            events.push(decode_event(bytes, &mut cursor, limits.max_text_bytes(), revision)?);
        }
        validate_events(revision, &events, limits)?;
        Ok(Self { revision, events })
    }
}

fn validate_events(
    revision: ProtocolRevision,
    events: &[SemanticEvent],
    limits: Limits,
) -> Result<usize, ProtocolError> {
    limits.validate()?;
    CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
    if events.len() > usize_from_u32(MAX_RECORDS)? {
        return Err(crate::LimitError::Exceeded {
            kind: LimitKind::Records,
            actual: u64::try_from(events.len()).unwrap_or(u64::MAX),
            maximum: u64::from(MAX_RECORDS),
        }
        .into());
    }

    let mut encoded_size = EVENT_HEADER_BYTES;
    let mut text_bytes = 0_usize;
    let mut diagnostic_bytes = 0_usize;
    for event in events {
        event.validate(revision, limits)?;
        encoded_size = encoded_size
            .checked_add(event.encoded_size())
            .ok_or(crate::CodecError::LengthOverflow)?;
        text_bytes =
            text_bytes.checked_add(event.text_bytes()).ok_or(crate::CodecError::LengthOverflow)?;
        diagnostic_bytes = diagnostic_bytes
            .checked_add(event.diagnostic_bytes())
            .ok_or(crate::CodecError::LengthOverflow)?;
    }
    limits.validate_event_bytes(encoded_size)?;
    limits.validate_batch(0, events.len(), 0, text_bytes)?;
    limits.validate_diagnostic_bytes(diagnostic_bytes)?;
    Ok(encoded_size)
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

fn encode_event(bytes: &mut Vec<u8>, event: &SemanticEvent) -> Result<(), ProtocolError> {
    bytes.push(event.kind().tag());
    put_u64(bytes, event.sequence().get());
    match event {
        SemanticEvent::Key { target, token, key, text, modifiers, phase, .. } => {
            put_optional_handle(bytes, *target);
            put_optional_token(bytes, *token);
            put_text(bytes, key)?;
            put_optional_text(bytes, text.as_ref())?;
            put_u16(bytes, modifiers.bits());
            bytes.push(phase.tag());
        }
        SemanticEvent::Pointer {
            target,
            pointer,
            phase,
            button,
            column,
            row,
            delta_column,
            delta_row,
            modifiers,
            ..
        } => {
            put_optional_handle(bytes, *target);
            put_u64(bytes, pointer.get());
            bytes.push(phase.tag());
            bytes.push(button.tag());
            put_i32(bytes, *column);
            put_i32(bytes, *row);
            put_i32(bytes, *delta_column);
            put_i32(bytes, *delta_row);
            put_u16(bytes, modifiers.bits());
        }
        SemanticEvent::Resize { columns, rows, .. } => {
            put_u16(bytes, *columns);
            put_u16(bytes, *rows);
        }
        SemanticEvent::Focus { target, focused, .. } => {
            put_optional_handle(bytes, *target);
            bytes.push(u8::from(*focused));
        }
        SemanticEvent::Command { target, token, command, outcome, .. } => {
            put_optional_handle(bytes, *target);
            put_u64(bytes, token.get());
            put_text(bytes, command)?;
            bytes.push(outcome.tag());
        }
        SemanticEvent::Diagnostic { target, severity, code, detail, .. } => {
            put_optional_handle(bytes, *target);
            bytes.push(severity.tag());
            put_text(bytes, code)?;
            put_text(bytes, detail)?;
        }
        SemanticEvent::Lifecycle { session, outcome, detail, .. } => {
            put_u64(bytes, session.get());
            bytes.push(outcome.tag());
            put_optional_text(bytes, detail.as_ref())?;
        }
    }
    Ok(())
}

fn decode_event(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    revision: ProtocolRevision,
) -> Result<SemanticEvent, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    let sequence = EventSequence::new(read_u64(bytes, cursor)?)?;
    match tag {
        EVENT_TAG_KEY => Ok(SemanticEvent::Key {
            sequence,
            target: read_optional_handle(bytes, cursor, tag)?,
            token: read_optional_token(bytes, cursor, tag)?,
            key: read_text(bytes, cursor, maximum_text_bytes)?,
            text: read_optional_text(bytes, cursor, maximum_text_bytes, tag)?,
            modifiers: Modifiers::new_for_revision(read_u16(bytes, cursor)?, revision)?,
            phase: KeyPhase::from_tag(take(bytes, cursor, 1)?[0])?,
        }),
        EVENT_TAG_POINTER => Ok(SemanticEvent::Pointer {
            sequence,
            target: read_optional_handle(bytes, cursor, tag)?,
            pointer: PointerId::new(read_u64(bytes, cursor)?)?,
            phase: PointerPhase::from_tag(take(bytes, cursor, 1)?[0])?,
            button: PointerButton::from_tag(take(bytes, cursor, 1)?[0])?,
            column: read_i32(bytes, cursor)?,
            row: read_i32(bytes, cursor)?,
            delta_column: read_i32(bytes, cursor)?,
            delta_row: read_i32(bytes, cursor)?,
            modifiers: Modifiers::new_for_revision(read_u16(bytes, cursor)?, revision)?,
        }),
        EVENT_TAG_RESIZE => Ok(SemanticEvent::Resize {
            sequence,
            columns: read_u16(bytes, cursor)?,
            rows: read_u16(bytes, cursor)?,
        }),
        EVENT_TAG_FOCUS => Ok(SemanticEvent::Focus {
            sequence,
            target: read_optional_handle(bytes, cursor, tag)?,
            focused: read_bool(bytes, cursor, tag)?,
        }),
        EVENT_TAG_COMMAND => Ok(SemanticEvent::Command {
            sequence,
            target: read_optional_handle(bytes, cursor, tag)?,
            token: CallbackToken::new(read_u64(bytes, cursor)?)?,
            command: read_text(bytes, cursor, maximum_text_bytes)?,
            outcome: CommandOutcome::from_tag(take(bytes, cursor, 1)?[0])?,
        }),
        EVENT_TAG_DIAGNOSTIC => Ok(SemanticEvent::Diagnostic {
            sequence,
            target: read_optional_handle(bytes, cursor, tag)?,
            severity: DiagnosticSeverity::from_tag(take(bytes, cursor, 1)?[0])?,
            code: read_text(bytes, cursor, maximum_text_bytes)?,
            detail: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        EVENT_TAG_LIFECYCLE => Ok(SemanticEvent::Lifecycle {
            sequence,
            session: SessionId::new(read_u64(bytes, cursor)?)?,
            outcome: LifecycleOutcome::from_tag(take(bytes, cursor, 1)?[0])?,
            detail: read_optional_text(bytes, cursor, maximum_text_bytes, tag)?,
        }),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

/// Validate one event and all of its length prefixes without allocating.
fn scan_event(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    revision: ProtocolRevision,
) -> Result<(u8, usize, usize), ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    let sequence = EventSequence::new(read_u64(bytes, cursor)?)?;
    let (text_bytes, diagnostic_bytes) = match tag {
        EVENT_TAG_KEY => {
            scan_optional_handle(bytes, cursor, tag)?;
            scan_optional_token(bytes, cursor, tag)?;
            let key_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if key_bytes == 0 {
                return Err(ValueError::Empty { kind: ValueKind::Text }.into());
            }
            let optional_text = scan_optional_text(bytes, cursor, maximum_text_bytes, tag)?;
            Modifiers::new_for_revision(read_u16(bytes, cursor)?, revision)?;
            KeyPhase::from_tag(take(bytes, cursor, 1)?[0])?;
            (key_bytes.checked_add(optional_text).ok_or(CodecError::LengthOverflow)?, 0)
        }
        EVENT_TAG_POINTER => {
            scan_optional_handle(bytes, cursor, tag)?;
            PointerId::new(read_u64(bytes, cursor)?)?;
            PointerPhase::from_tag(take(bytes, cursor, 1)?[0])?;
            PointerButton::from_tag(take(bytes, cursor, 1)?[0])?;
            coordinate(read_i32(bytes, cursor)?)?;
            coordinate(read_i32(bytes, cursor)?)?;
            delta(read_i32(bytes, cursor)?)?;
            delta(read_i32(bytes, cursor)?)?;
            Modifiers::new_for_revision(read_u16(bytes, cursor)?, revision)?;
            (0, 0)
        }
        EVENT_TAG_RESIZE => {
            let columns = read_u16(bytes, cursor)?;
            let rows = read_u16(bytes, cursor)?;
            if columns == 0 || rows == 0 {
                return Err(ValueError::Zero { kind: ValueKind::Viewport }.into());
            }
            (0, 0)
        }
        EVENT_TAG_FOCUS => {
            scan_optional_handle(bytes, cursor, tag)?;
            read_bool(bytes, cursor, tag)?;
            (0, 0)
        }
        EVENT_TAG_COMMAND => {
            scan_optional_handle(bytes, cursor, tag)?;
            CallbackToken::new(read_u64(bytes, cursor)?)?;
            let command_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if command_bytes == 0 {
                return Err(ValueError::Empty { kind: ValueKind::Text }.into());
            }
            CommandOutcome::from_tag(take(bytes, cursor, 1)?[0])?;
            (command_bytes, 0)
        }
        EVENT_TAG_DIAGNOSTIC => {
            scan_optional_handle(bytes, cursor, tag)?;
            DiagnosticSeverity::from_tag(take(bytes, cursor, 1)?[0])?;
            let code_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if code_bytes == 0 {
                return Err(ValueError::Empty { kind: ValueKind::Text }.into());
            }
            let detail_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            let total = code_bytes.checked_add(detail_bytes).ok_or(CodecError::LengthOverflow)?;
            (total, total)
        }
        EVENT_TAG_LIFECYCLE => {
            SessionId::new(read_u64(bytes, cursor)?)?;
            LifecycleOutcome::from_tag(take(bytes, cursor, 1)?[0])?;
            (scan_optional_text(bytes, cursor, maximum_text_bytes, tag)?, 0)
        }
        _ => return Err(CodecError::UnknownEvent { tag }.into()),
    };
    let _ = sequence;
    Ok((tag, text_bytes, diagnostic_bytes))
}

fn scan_optional_handle(bytes: &[u8], cursor: &mut usize, tag: u8) -> Result<(), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(()),
        1 => read_handle(bytes, cursor).map(|_| ()),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn scan_optional_token(bytes: &[u8], cursor: &mut usize, tag: u8) -> Result<(), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(()),
        1 => {
            CallbackToken::new(read_u64(bytes, cursor)?)?;
            Ok(())
        }
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn scan_optional_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
    tag: u8,
) -> Result<usize, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(0),
        1 => scan_text(bytes, cursor, maximum),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn usize_from_u32(value: u32) -> Result<usize, ProtocolError> {
    usize::try_from(value).map_err(|_| CodecError::LengthOverflow.into())
}

fn scan_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<usize, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(crate::LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let length = usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?;
    let payload = take(bytes, cursor, length)?;
    core::str::from_utf8(payload).map_err(|_| ValueError::InvalidUtf8)?;
    Ok(length)
}

fn put_optional_handle(bytes: &mut Vec<u8>, handle: Option<HostHandle>) {
    match handle {
        None => bytes.push(0),
        Some(handle) => {
            bytes.push(1);
            put_handle(bytes, handle);
        }
    }
}

fn put_optional_token(bytes: &mut Vec<u8>, token: Option<CallbackToken>) {
    match token {
        None => bytes.push(0),
        Some(token) => {
            bytes.push(1);
            put_u64(bytes, token.get());
        }
    }
}

fn put_optional_text(bytes: &mut Vec<u8>, text: Option<&BoundedText>) -> Result<(), ProtocolError> {
    match text {
        None => bytes.push(0),
        Some(text) => {
            bytes.push(1);
            put_text(bytes, text)?;
        }
    }
    Ok(())
}

fn read_optional_handle(
    bytes: &[u8],
    cursor: &mut usize,
    tag: u8,
) -> Result<Option<HostHandle>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_handle(bytes, cursor)?)),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn read_optional_token(
    bytes: &[u8],
    cursor: &mut usize,
    tag: u8,
) -> Result<Option<CallbackToken>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(CallbackToken::new(read_u64(bytes, cursor)?)?)),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn read_optional_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
    tag: u8,
) -> Result<Option<BoundedText>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_text(bytes, cursor, maximum)?)),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn read_bool(bytes: &[u8], cursor: &mut usize, tag: u8) -> Result<bool, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(CodecError::UnknownEvent { tag }.into()),
    }
}

fn put_handle(bytes: &mut Vec<u8>, handle: HostHandle) {
    put_u64(bytes, handle.session().get());
    put_u64(bytes, handle.node().get());
    put_u64(bytes, handle.generation().get());
}

fn read_handle(bytes: &[u8], cursor: &mut usize) -> Result<HostHandle, ProtocolError> {
    let session = SessionId::new(read_u64(bytes, cursor)?)?;
    let node = crate::NodeId::new(read_u64(bytes, cursor)?)?;
    let generation = crate::NodeGeneration::new(read_u64(bytes, cursor)?)?;
    Ok(HostHandle::new(session, node, generation))
}

fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    let payload = text.as_bytes();
    let length = u32::try_from(payload.len()).map_err(|_| CodecError::LengthOverflow)?;
    put_u32(bytes, length);
    bytes.extend_from_slice(payload);
    Ok(())
}

fn read_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<BoundedText, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(crate::LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let length = usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?;
    BoundedText::try_from_bytes(take(bytes, cursor, length)?, maximum)
}

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_i32(bytes: &mut Vec<u8>, value: i32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u64(bytes: &mut Vec<u8>, value: u64) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn read_u16(bytes: &[u8], cursor: &mut usize) -> Result<u16, ProtocolError> {
    let value = take(bytes, cursor, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

fn read_i32(bytes: &[u8], cursor: &mut usize) -> Result<i32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(i32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_u32(bytes: &[u8], cursor: &mut usize) -> Result<u32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_u64(bytes: &[u8], cursor: &mut usize) -> Result<u64, ProtocolError> {
    let value = take(bytes, cursor, core::mem::size_of::<u64>())?;
    Ok(u64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

fn take<'a>(bytes: &'a [u8], cursor: &mut usize, count: usize) -> Result<&'a [u8], ProtocolError> {
    let remaining = bytes.len().saturating_sub(*cursor);
    if remaining < count {
        return Err(CodecError::Truncated { offset: *cursor, needed: count, remaining }.into());
    }
    let start = *cursor;
    *cursor = cursor.checked_add(count).ok_or(CodecError::LengthOverflow)?;
    Ok(&bytes[start..*cursor])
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
        assert!(
            batch.encoded_size() < usize::try_from(crate::MAX_EVENT_BYTES).unwrap_or(usize::MAX)
        );

        let encoded = batch.encode().expect("encode");
        assert_eq!(&encoded[..EVENT_MAGIC.len()], &EVENT_MAGIC);
        assert_eq!(EventBatch::decode(&encoded).expect("decode"), batch);
        assert_eq!(batch.encoded_size(), encoded.len());
    }

    #[test]
    fn event_codec_rejects_every_truncated_prefix() {
        let event = SemanticEvent::Lifecycle {
            sequence: sequence(1),
            session: SessionId::new(7).expect("session"),
            outcome: LifecycleOutcome::OpenCompleted,
            detail: Some(text("ready")),
        };
        let encoded = EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![event])
            .expect("batch")
            .encode()
            .expect("encode");

        for end in 0..encoded.len() {
            assert!(EventBatch::decode(&encoded[..end]).is_err(), "accepted prefix {end}");
        }
    }

    #[test]
    fn event_codec_checks_little_endian_header_and_sequence() {
        let encoded = EventBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![SemanticEvent::Resize {
                sequence: sequence(0x0102),
                columns: 0x0304,
                rows: 0x0506,
            }],
        )
        .expect("batch")
        .encode()
        .expect("encode");

        assert_eq!(&encoded[4..10], &[0, 0, 5, 0, 1, 0]);
        assert_eq!(encoded[10], EVENT_TAG_RESIZE);
        assert_eq!(&encoded[11..19], &0x0102_u64.to_le_bytes());
        assert_eq!(&encoded[19..21], &0x0304_u16.to_le_bytes());
        assert_eq!(&encoded[21..23], &0x0506_u16.to_le_bytes());
        assert_eq!(EventBatch::decode(&encoded).expect("decode").events().len(), 1);
    }

    #[test]
    fn event_codec_rejects_unknown_tags_lengths_and_revisions() {
        let mut unknown = vec![0; EVENT_HEADER_BYTES + 1 + core::mem::size_of::<u64>()];
        unknown[..EVENT_MAGIC.len()].copy_from_slice(&EVENT_MAGIC);
        unknown[4..6].copy_from_slice(&0_u16.to_le_bytes());
        unknown[6..8].copy_from_slice(&1_u16.to_le_bytes());
        unknown[8..10].copy_from_slice(&1_u16.to_le_bytes());
        unknown[10] = 0xff;
        unknown[11..19].copy_from_slice(&1_u64.to_le_bytes());
        assert!(matches!(
            EventBatch::decode(&unknown),
            Err(ProtocolError::Codec(CodecError::UnknownEvent { tag: 0xff }))
        ));

        let mut huge_text = vec![0; EVENT_HEADER_BYTES + 1 + 8 + 1 + 1 + 4];
        huge_text[..EVENT_MAGIC.len()].copy_from_slice(&EVENT_MAGIC);
        huge_text[4..6].copy_from_slice(&0_u16.to_le_bytes());
        huge_text[6..8].copy_from_slice(&1_u16.to_le_bytes());
        huge_text[8..10].copy_from_slice(&1_u16.to_le_bytes());
        huge_text[10] = EVENT_TAG_KEY;
        huge_text[11..19].copy_from_slice(&1_u64.to_le_bytes());
        huge_text[19] = 0;
        huge_text[20] = 0;
        huge_text[21..25].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(matches!(
            EventBatch::decode(&huge_text),
            Err(ProtocolError::Limit(crate::LimitError::Exceeded {
                kind: LimitKind::TextBytes,
                ..
            }))
        ));

        huge_text[4..6].copy_from_slice(&1_u16.to_le_bytes());
        huge_text[6..8].copy_from_slice(&0_u16.to_le_bytes());
        assert!(matches!(EventBatch::decode(&huge_text), Err(ProtocolError::Revision(_))));
    }

    #[test]
    fn future_revision_and_unknown_event_tag_fail_closed() {
        assert!(matches!(
            EventBatch::new(Revision::new(0, 6), Vec::new()),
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
        assert!(Modifiers::new(Modifiers::SHIFT | Modifiers::SUPER | Modifiers::HYPER).is_ok());
        assert_eq!(Modifiers::empty().bits(), 0);
    }

    #[test]
    fn extended_modifier_bits_follow_event_protocol_revision() {
        let modifiers = Modifiers::new(Modifiers::SUPER | Modifiers::HYPER).expect("modifiers");
        assert!(Modifiers::new_for_revision(modifiers.bits(), Revision::new(0, 4)).is_err());
        assert!(Modifiers::new_for_revision(modifiers.bits(), Revision::new(0, 5)).is_ok());

        let key = SemanticEvent::Key {
            sequence: sequence(1),
            target: None,
            token: None,
            key: text("a"),
            text: None,
            modifiers,
            phase: KeyPhase::Press,
        };
        assert!(EventBatch::new(Revision::new(0, 4), vec![key.clone()]).is_err());
        let current = EventBatch::new(Revision::new(0, 5), vec![key]).expect("current batch");
        let encoded = current.encode().expect("encode");
        assert_eq!(EventBatch::decode(&encoded).expect("decode"), current);

        let mut legacy = encoded;
        legacy[6..8].copy_from_slice(&4_u16.to_le_bytes());
        assert!(EventBatch::decode(&legacy).is_err());
    }
}
