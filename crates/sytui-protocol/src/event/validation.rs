use super::model::{EVENT_HEADER_BYTES, MAX_POINTER_COORDINATE, MAX_POINTER_DELTA, SemanticEvent};
use crate::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CodecError, LimitKind, Limits, MAX_RECORDS,
    ProtocolError, ProtocolRevision, ValueError, ValueKind,
};

impl SemanticEvent {
    fn validate(&self, limits: Limits) -> Result<(), ProtocolError> {
        match self {
            Self::Key { key, text, .. } => {
                non_empty(key, ValueKind::Text)?;
                if let Some(text) = text {
                    limits.validate_batch(0, 0, 0, text.len(), 0)?;
                }
            }
            Self::Pointer { column, row, delta_column, delta_row, .. } => {
                coordinate(*column)?;
                coordinate(*row)?;
                delta(*delta_column)?;
                delta(*delta_row)?;
            }
            Self::Resize { columns, rows, .. } => {
                if *columns == 0 || *rows == 0 {
                    return Err(ValueError::Zero { kind: ValueKind::Viewport }.into());
                }
            }
            Self::Command { command, .. } => non_empty(command, ValueKind::Text)?,
            #[cfg(feature = "unsent-mutations")]
            Self::Diagnostic { code, .. } => non_empty(code, ValueKind::Text)?,
            #[cfg(feature = "unsent-mutations")]
            Self::Lifecycle { detail, .. } => {
                if let Some(detail) = detail {
                    limits.validate_batch(0, 0, 0, detail.len(), 0)?;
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
            #[cfg(feature = "unsent-mutations")]
            Self::Diagnostic { code, detail, .. } => code.len() + detail.len(),
            #[cfg(feature = "unsent-mutations")]
            Self::Lifecycle { detail, .. } => detail.as_ref().map_or(0, BoundedText::len),
            Self::Pointer { .. } | Self::Resize { .. } | Self::Focus { .. } => 0,
        }
    }

    #[cfg(feature = "unsent-mutations")]
    fn diagnostic_bytes(&self) -> usize {
        match self {
            Self::Diagnostic { code, detail, .. } => code.len() + detail.len(),
            _ => 0,
        }
    }
}

pub(super) fn validate_events(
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
    #[cfg(feature = "unsent-mutations")]
    let mut diagnostic_bytes = 0_usize;
    for event in events {
        event.validate(limits)?;
        encoded_size = encoded_size
            .checked_add(event.encoded_size())
            .ok_or(crate::CodecError::LengthOverflow)?;
        text_bytes =
            text_bytes.checked_add(event.text_bytes()).ok_or(crate::CodecError::LengthOverflow)?;
        #[cfg(feature = "unsent-mutations")]
        {
            diagnostic_bytes = diagnostic_bytes
                .checked_add(event.diagnostic_bytes())
                .ok_or(crate::CodecError::LengthOverflow)?;
        }
    }
    limits.validate_event_bytes(encoded_size)?;
    limits.validate_batch(0, events.len(), 0, text_bytes, 0)?;
    #[cfg(feature = "unsent-mutations")]
    limits.validate_diagnostic_bytes(diagnostic_bytes)?;
    Ok(encoded_size)
}

fn non_empty(value: &BoundedText, kind: ValueKind) -> Result<(), ProtocolError> {
    if value.is_empty() { Err(ValueError::Empty { kind }.into()) } else { Ok(()) }
}

pub(super) fn coordinate(value: i32) -> Result<(), ProtocolError> {
    if !(0..=MAX_POINTER_COORDINATE).contains(&value) {
        return Err(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(value),
        }
        .into());
    }
    Ok(())
}

pub(super) fn delta(value: i32) -> Result<(), ProtocolError> {
    if !(-MAX_POINTER_DELTA..=MAX_POINTER_DELTA).contains(&value) {
        return Err(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(value),
        }
        .into());
    }
    Ok(())
}

pub(super) fn usize_from_u32(value: u32) -> Result<usize, ProtocolError> {
    usize::try_from(value).map_err(|_| CodecError::LengthOverflow.into())
}
