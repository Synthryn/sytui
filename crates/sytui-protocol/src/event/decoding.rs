use alloc::vec::Vec;

use super::model::{
    CommandOutcome, DiagnosticSeverity, EVENT_HEADER_BYTES, EVENT_MAGIC, EVENT_TAG_COMMAND,
    EVENT_TAG_DIAGNOSTIC, EVENT_TAG_FOCUS, EVENT_TAG_KEY, EVENT_TAG_LIFECYCLE, EVENT_TAG_POINTER,
    EVENT_TAG_RESIZE, EventBatch, KeyPhase, LifecycleOutcome, Modifiers, PointerButton,
    PointerPhase, SemanticEvent,
};
use super::validation::{coordinate, delta, usize_from_u32, validate_events};
use crate::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, EventSequence, HostHandle,
    LimitKind, Limits, MAX_RECORDS, PointerId, ProtocolError, ProtocolRevision, Revision,
    SessionId, ValueError, ValueKind,
};

impl EventBatch {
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
        limits.validate_batch(0, count, 1, 0, 0)?;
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

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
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

fn read_handle(bytes: &[u8], cursor: &mut usize) -> Result<HostHandle, ProtocolError> {
    let session = SessionId::new(read_u64(bytes, cursor)?)?;
    let node = crate::NodeId::new(read_u64(bytes, cursor)?)?;
    let generation = crate::NodeGeneration::new(read_u64(bytes, cursor)?)?;
    Ok(HostHandle::new(session, node, generation))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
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
