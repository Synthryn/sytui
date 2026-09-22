use alloc::vec::Vec;

use super::model::U64_BYTES;
use super::model::{
    MUTATION_HEADER_BYTES, MUTATION_MAGIC, MUTATION_TAG_APPEND, MUTATION_TAG_CALLBACK_TOKEN,
    MUTATION_TAG_COMMIT, MUTATION_TAG_CREATE_ROOT, MUTATION_TAG_CREATE_TEXT,
    MUTATION_TAG_CREATE_VIEW, MUTATION_TAG_DELETE, MUTATION_TAG_DELETE_TEXT,
    MUTATION_TAG_INSERT_BEFORE, MUTATION_TAG_INSERT_TEXT, MUTATION_TAG_REMOVE,
    MUTATION_TAG_REMOVE_PROPERTY, MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_SET_CUSTOM_PAINT,
    MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE, MUTATION_TAG_SET_STYLE_CLASSES,
    MUTATION_TAG_SET_STYLE_PARAMETER, MUTATION_TAG_SET_TEXT, Mutation, MutationBatch,
    PropertyValue,
};
use super::validation::{
    require_custom_paint_revision, require_style_classes_revision,
    require_style_parameter_revision, usize_from_u32, validate_operations,
};
use crate::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, HostHandle,
    Limits, MAX_RECORDS, NodeGeneration, NodeId, ProtocolError, ProtocolRevision, Revision,
    SessionId, StyleParameterId, StyleParameterLength, StyleParameterSemanticColor,
    StyleParameterValue, TransactionId,
};

impl MutationBatch {
    /// Decode a bounded batch without allocating for an untrusted text length.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed, incompatible, or exceeds the limits.
    pub fn decode(bytes: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_with_limits(bytes, Limits::default())
    }

    /// Decode a bounded batch using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed, incompatible, or exceeds `limits`.
    pub fn decode_with_limits(bytes: &[u8], limits: Limits) -> Result<Self, ProtocolError> {
        limits.validate()?;
        if bytes.len() > usize_from_u32(limits.max_batch_bytes())? {
            return Err(crate::LimitError::Exceeded {
                kind: crate::LimitKind::BatchBytes,
                actual: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
                maximum: u64::from(limits.max_batch_bytes()),
            }
            .into());
        }
        if bytes.len() < MUTATION_HEADER_BYTES {
            return Err(CodecError::Truncated {
                offset: 0,
                needed: MUTATION_HEADER_BYTES,
                remaining: bytes.len(),
            }
            .into());
        }
        if bytes[..4] != MUTATION_MAGIC {
            return Err(CodecError::InvalidMagic.into());
        }
        let mut cursor = MUTATION_MAGIC.len();
        let revision = Revision::new(read_u16(bytes, &mut cursor)?, read_u16(bytes, &mut cursor)?);
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        let count = usize::from(read_u16(bytes, &mut cursor)?);
        limits.validate_batch(bytes.len(), count, 1, 0)?;
        if count > usize_from_u32(MAX_RECORDS)? {
            return Err(crate::LimitError::Exceeded {
                kind: crate::LimitKind::Records,
                actual: u64::try_from(count).unwrap_or(u64::MAX),
                maximum: u64::from(MAX_RECORDS),
            }
            .into());
        }
        if count == 0 {
            return Err(CodecError::EmptyBatch.into());
        }
        let minimum_records = count
            .checked_mul(1)
            .and_then(|value| MUTATION_HEADER_BYTES.checked_add(value))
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
        let mut commit_index = None;
        for index in 0..count {
            let tag = scan_operation(bytes, &mut scan_cursor, limits.max_text_bytes(), revision)?;
            text_bytes = text_bytes.checked_add(tag.1).ok_or(CodecError::LengthOverflow)?;
            if tag.0 == MUTATION_TAG_COMMIT {
                if commit_index.is_some() {
                    return Err(CodecError::MultipleCommits { index }.into());
                }
                commit_index = Some(index);
            }
            if text_bytes > usize_from_u32(limits.max_text_bytes())? {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::TextBytes,
                    actual: u64::try_from(text_bytes).unwrap_or(u64::MAX),
                    maximum: u64::from(limits.max_text_bytes()),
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
        match commit_index {
            None => return Err(CodecError::CommitMissing.into()),
            Some(index) if index + 1 != count => {
                return Err(CodecError::CommitNotLast { index }.into());
            }
            Some(_) => {}
        }
        let mut operations = Vec::with_capacity(count);
        for _ in 0..count {
            operations.push(decode_operation(bytes, &mut cursor, limits.max_text_bytes())?);
        }
        validate_operations(revision, &operations)?;
        Ok(Self { revision, operations })
    }
}

fn decode_operation(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<Mutation, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    match tag {
        MUTATION_TAG_CREATE_ROOT => {
            Ok(Mutation::CreateRoot { handle: read_handle(bytes, cursor)? })
        }
        MUTATION_TAG_CREATE_VIEW => Ok(Mutation::CreateView {
            handle: read_handle(bytes, cursor)?,
            parent: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_CREATE_TEXT => Ok(Mutation::CreateText {
            handle: read_handle(bytes, cursor)?,
            parent: read_handle(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_TEXT => Ok(Mutation::SetText {
            handle: read_handle(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_APPEND => Ok(Mutation::Append {
            parent: read_handle(bytes, cursor)?,
            child: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_CALLBACK_TOKEN => Ok(Mutation::CallbackToken {
            handle: read_handle(bytes, cursor)?,
            token: CallbackToken::new(read_u64(bytes, cursor)?)?,
        }),
        MUTATION_TAG_REMOVE => Ok(Mutation::Remove {
            parent: read_handle(bytes, cursor)?,
            child: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_DELETE => Ok(Mutation::Delete { handle: read_handle(bytes, cursor)? }),
        MUTATION_TAG_INSERT_BEFORE => Ok(Mutation::InsertBefore {
            parent: read_handle(bytes, cursor)?,
            child: read_handle(bytes, cursor)?,
            before: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_SET_PROPERTY => Ok(Mutation::SetProperty {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
            value: read_property_value(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_REMOVE_PROPERTY => Ok(Mutation::RemoveProperty {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_STYLE => Ok(Mutation::SetStyle {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
            value: read_property_value(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_REMOVE_STYLE => Ok(Mutation::RemoveStyle {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_INSERT_TEXT => Ok(Mutation::InsertText {
            handle: read_handle(bytes, cursor)?,
            offset: read_u32(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_DELETE_TEXT => Ok(Mutation::DeleteText {
            handle: read_handle(bytes, cursor)?,
            offset: read_u32(bytes, cursor)?,
            length: read_u32(bytes, cursor)?,
        }),
        MUTATION_TAG_SET_STYLE_PARAMETER => Ok(Mutation::SetStyleParameter {
            parameter: read_style_parameter_id(bytes, cursor)?,
            value: read_style_parameter_value(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_STYLE_CLASSES => Ok(Mutation::SetStyleClasses {
            handle: read_handle(bytes, cursor)?,
            source: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_CUSTOM_PAINT => {
            let handle = read_handle(bytes, cursor)?;
            let value = match take(bytes, cursor, 1)?[0] {
                0 => None,
                1 => Some(crate::custom_paint::decode_value(bytes, cursor, maximum_text_bytes)?),
                tag => return Err(CodecError::InvalidOperation { tag }.into()),
            };
            Ok(Mutation::SetCustomPaint { handle, value })
        }
        MUTATION_TAG_COMMIT => {
            Ok(Mutation::Commit { transaction: TransactionId::new(read_u64(bytes, cursor)?)? })
        }
        _ => Err(CodecError::UnknownOperation { tag }.into()),
    }
}

/// Validate one encoded operation without creating any owned values.
///
/// The decoder runs this pass before reserving the operation vector. Besides
/// making malformed frames fail atomically, it keeps attacker-controlled
/// length prefixes away from `Vec` and `String` allocation.
#[expect(
    clippy::too_many_lines,
    reason = "The scanner mirrors the closed mutation operation grammar before allocation."
)]
pub(super) fn scan_operation(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    revision: ProtocolRevision,
) -> Result<(u8, usize), ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    if tag == MUTATION_TAG_SET_STYLE_PARAMETER {
        require_style_parameter_revision(revision)?;
    }
    if tag == MUTATION_TAG_SET_STYLE_CLASSES {
        require_style_classes_revision(revision)?;
    }
    if tag == MUTATION_TAG_SET_CUSTOM_PAINT {
        require_custom_paint_revision(revision)?;
    }
    let text_bytes = match tag {
        MUTATION_TAG_CREATE_ROOT => {
            scan_handle(bytes, cursor)?;
            0
        }
        MUTATION_TAG_CREATE_VIEW => {
            scan_handle(bytes, cursor)?;
            scan_handle(bytes, cursor)?;
            0
        }
        MUTATION_TAG_APPEND | MUTATION_TAG_REMOVE => {
            let parent = read_handle(bytes, cursor)?;
            let child = read_handle(bytes, cursor)?;
            if parent == child {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_CREATE_TEXT => {
            scan_handle(bytes, cursor)?;
            scan_handle(bytes, cursor)?;
            scan_text(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_SET_TEXT => {
            scan_handle(bytes, cursor)?;
            scan_text(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_CALLBACK_TOKEN => {
            scan_handle(bytes, cursor)?;
            CallbackToken::new(read_u64(bytes, cursor)?)?;
            0
        }
        MUTATION_TAG_DELETE => {
            scan_handle(bytes, cursor)?;
            0
        }
        MUTATION_TAG_INSERT_BEFORE => {
            let parent = read_handle(bytes, cursor)?;
            let child = read_handle(bytes, cursor)?;
            let before = read_handle(bytes, cursor)?;
            if parent == child || parent == before || child == before {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_SET_PROPERTY | MUTATION_TAG_SET_STYLE => {
            scan_handle(bytes, cursor)?;
            let name_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if name_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            let value_bytes = scan_property_value(bytes, cursor, maximum_text_bytes, tag)?;
            name_bytes.checked_add(value_bytes).ok_or(CodecError::LengthOverflow)?
        }
        MUTATION_TAG_REMOVE_PROPERTY | MUTATION_TAG_REMOVE_STYLE => {
            scan_handle(bytes, cursor)?;
            let name_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if name_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            name_bytes
        }
        MUTATION_TAG_INSERT_TEXT => {
            scan_handle(bytes, cursor)?;
            read_u32(bytes, cursor)?;
            let text_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if text_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            text_bytes
        }
        MUTATION_TAG_DELETE_TEXT => {
            scan_handle(bytes, cursor)?;
            read_u32(bytes, cursor)?;
            if read_u32(bytes, cursor)? == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_SET_STYLE_PARAMETER => {
            let parameter = read_style_parameter_id(bytes, cursor)?;
            parameter.validate()?;
            scan_style_parameter_value(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_SET_STYLE_CLASSES => {
            scan_handle(bytes, cursor)?;
            scan_text(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_SET_CUSTOM_PAINT => {
            scan_handle(bytes, cursor)?;
            match take(bytes, cursor, 1)?[0] {
                0 => 0,
                1 => crate::custom_paint::scan_value(bytes, cursor, maximum_text_bytes)?,
                tag => return Err(CodecError::InvalidOperation { tag }.into()),
            }
        }
        MUTATION_TAG_COMMIT => {
            TransactionId::new(read_u64(bytes, cursor)?)?;
            0
        }
        _ => return Err(CodecError::UnknownOperation { tag }.into()),
    };
    Ok((tag, text_bytes))
}

fn scan_handle(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    read_handle(bytes, cursor).map(|_| ())
}

fn scan_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<usize, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let length = usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?;
    let text_bytes = take(bytes, cursor, length)?;
    core::str::from_utf8(text_bytes).map_err(|_| crate::ValueError::InvalidUtf8)?;
    Ok(length)
}

fn scan_nonempty_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
    kind: crate::ValueKind,
) -> Result<usize, ProtocolError> {
    let length = scan_text(bytes, cursor, maximum)?;
    if length == 0 {
        return Err(crate::ValueError::Empty { kind }.into());
    }
    Ok(length)
}

fn scan_property_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
    tag: u8,
) -> Result<usize, ProtocolError> {
    let kind = take(bytes, cursor, 1)?[0];
    match kind {
        0 => match take(bytes, cursor, 1)?[0] {
            0 | 1 => Ok(0),
            _ => Err(CodecError::InvalidOperation { tag }.into()),
        },
        1 => {
            read_i64(bytes, cursor)?;
            Ok(0)
        }
        2 => scan_text(bytes, cursor, maximum),
        3 => {
            let length = read_u32(bytes, cursor)?;
            if length > maximum {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::Bytes,
                    actual: u64::from(length),
                    maximum: u64::from(maximum),
                }
                .into());
            }
            let length = usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?;
            take(bytes, cursor, length)?;
            Ok(length)
        }
        _ => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

pub(super) fn scan_style_parameter_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    let text_limit = maximum_text_bytes.min(crate::MAX_STYLE_PARAMETER_VALUE_BYTES);
    let text_bytes = match tag {
        crate::STYLE_PARAMETER_VALUE_TAG_BOOL => {
            let value = take(bytes, cursor, 1)?[0];
            if value > 1 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_INTEGER => {
            read_i64(bytes, cursor)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_FIXED_POINT => {
            read_i64(bytes, cursor)?;
            take(bytes, cursor, 1)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_FRACTION => {
            read_i64(bytes, cursor)?;
            let denominator = read_u64(bytes, cursor)?;
            if denominator == 0 {
                return Err(crate::ValueError::Zero {
                    kind: crate::ValueKind::StyleParameterDenominator,
                }
                .into());
            }
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_LENGTH => {
            let kind = take(bytes, cursor, 1)?[0];
            match kind {
                crate::STYLE_PARAMETER_LENGTH_TAG_AUTO => 0,
                crate::STYLE_PARAMETER_LENGTH_TAG_FIXED
                | crate::STYLE_PARAMETER_LENGTH_TAG_PERCENT => {
                    read_u32(bytes, cursor)?;
                    0
                }
                crate::STYLE_PARAMETER_LENGTH_TAG_FLEX => {
                    read_u32(bytes, cursor)?;
                    read_u32(bytes, cursor)?;
                    0
                }
                _ => return Err(CodecError::InvalidOperation { tag }.into()),
            }
        }
        crate::STYLE_PARAMETER_VALUE_TAG_COLOR => {
            take(bytes, cursor, 4)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR => {
            let kind = take(bytes, cursor, 1)?[0];
            match kind {
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT => 0,
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN => scan_nonempty_text(
                    bytes,
                    cursor,
                    text_limit,
                    crate::ValueKind::StyleParameterToken,
                )?,
                _ => return Err(CodecError::InvalidOperation { tag }.into()),
            }
        }
        crate::STYLE_PARAMETER_VALUE_TAG_TEXT => scan_text(bytes, cursor, text_limit)?,
        crate::STYLE_PARAMETER_VALUE_TAG_ENUM => {
            scan_nonempty_text(bytes, cursor, text_limit, crate::ValueKind::Text)?
        }
        crate::STYLE_PARAMETER_VALUE_TAG_BYTES => {
            let length = read_u32(bytes, cursor)?;
            if length > crate::MAX_STYLE_PARAMETER_VALUE_BYTES {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::StyleParameter,
                    actual: u64::from(length),
                    maximum: u64::from(crate::MAX_STYLE_PARAMETER_VALUE_BYTES),
                }
                .into());
            }
            let length = usize_from_u32(length)?;
            take(bytes, cursor, length)?;
            length
        }
        _ => return Err(CodecError::InvalidOperation { tag }.into()),
    };
    Ok(text_bytes)
}

fn read_style_parameter_id(
    bytes: &[u8],
    cursor: &mut usize,
) -> Result<StyleParameterId, ProtocolError> {
    StyleParameterId::new(
        read_u64(bytes, cursor)?,
        read_u64(bytes, cursor)?,
        read_u32(bytes, cursor)?,
        read_u32(bytes, cursor)?,
    )
}

fn read_style_parameter_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<StyleParameterValue, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    let text_limit = maximum_text_bytes.min(crate::MAX_STYLE_PARAMETER_VALUE_BYTES);
    let value = match tag {
        crate::STYLE_PARAMETER_VALUE_TAG_BOOL => match take(bytes, cursor, 1)?[0] {
            0 => StyleParameterValue::Bool(false),
            1 => StyleParameterValue::Bool(true),
            _ => return Err(CodecError::InvalidOperation { tag }.into()),
        },
        crate::STYLE_PARAMETER_VALUE_TAG_INTEGER => {
            StyleParameterValue::Integer(read_i64(bytes, cursor)?)
        }
        crate::STYLE_PARAMETER_VALUE_TAG_FIXED_POINT => StyleParameterValue::FixedPoint {
            raw: read_i64(bytes, cursor)?,
            scale: take(bytes, cursor, 1)?[0],
        },
        crate::STYLE_PARAMETER_VALUE_TAG_FRACTION => StyleParameterValue::Fraction {
            numerator: read_i64(bytes, cursor)?,
            denominator: read_u64(bytes, cursor)?,
        },
        crate::STYLE_PARAMETER_VALUE_TAG_LENGTH => {
            let kind = take(bytes, cursor, 1)?[0];
            let length = match kind {
                crate::STYLE_PARAMETER_LENGTH_TAG_AUTO => StyleParameterLength::Auto,
                crate::STYLE_PARAMETER_LENGTH_TAG_FIXED => {
                    StyleParameterLength::Fixed(read_u32(bytes, cursor)?)
                }
                crate::STYLE_PARAMETER_LENGTH_TAG_PERCENT => {
                    StyleParameterLength::Percent(read_u32(bytes, cursor)?)
                }
                crate::STYLE_PARAMETER_LENGTH_TAG_FLEX => StyleParameterLength::Flex {
                    grow: read_u32(bytes, cursor)?,
                    shrink: read_u32(bytes, cursor)?,
                },
                _ => return Err(CodecError::InvalidOperation { tag }.into()),
            };
            StyleParameterValue::Length(length)
        }
        crate::STYLE_PARAMETER_VALUE_TAG_COLOR => {
            let channels = take(bytes, cursor, 4)?;
            StyleParameterValue::Color {
                red: channels[0],
                green: channels[1],
                blue: channels[2],
                alpha: channels[3],
            }
        }
        crate::STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR => {
            let kind = take(bytes, cursor, 1)?[0];
            let color = match kind {
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT => {
                    StyleParameterSemanticColor::TerminalDefault
                }
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN => {
                    StyleParameterSemanticColor::Token(read_text(bytes, cursor, text_limit)?)
                }
                _ => return Err(CodecError::InvalidOperation { tag }.into()),
            };
            StyleParameterValue::SemanticColor(color)
        }
        crate::STYLE_PARAMETER_VALUE_TAG_TEXT => {
            StyleParameterValue::Text(read_text(bytes, cursor, text_limit)?)
        }
        crate::STYLE_PARAMETER_VALUE_TAG_BYTES => {
            let length = read_u32(bytes, cursor)?;
            if length > crate::MAX_STYLE_PARAMETER_VALUE_BYTES {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::StyleParameter,
                    actual: u64::from(length),
                    maximum: u64::from(crate::MAX_STYLE_PARAMETER_VALUE_BYTES),
                }
                .into());
            }
            let payload = take(bytes, cursor, usize_from_u32(length)?)?;
            StyleParameterValue::Bytes(BoundedBytes::try_from_slice(
                payload,
                crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
            )?)
        }
        crate::STYLE_PARAMETER_VALUE_TAG_ENUM => {
            StyleParameterValue::Enum(read_text(bytes, cursor, text_limit)?)
        }
        _ => return Err(CodecError::InvalidOperation { tag }.into()),
    };
    value.validate()?;
    Ok(value)
}

fn read_property_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<PropertyValue, ProtocolError> {
    let kind = take(bytes, cursor, 1)?[0];
    match kind {
        0 => match take(bytes, cursor, 1)?[0] {
            0 => Ok(PropertyValue::Bool(false)),
            1 => Ok(PropertyValue::Bool(true)),
            _ => Err(CodecError::InvalidOperation { tag: MUTATION_TAG_SET_PROPERTY }.into()),
        },
        1 => Ok(PropertyValue::Integer(read_i64(bytes, cursor)?)),
        2 => Ok(PropertyValue::Text(read_text(bytes, cursor, maximum_text_bytes)?)),
        3 => {
            let length = read_u32(bytes, cursor)?;
            if length > maximum_text_bytes {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::Bytes,
                    actual: u64::from(length),
                    maximum: u64::from(maximum_text_bytes),
                }
                .into());
            }
            let payload = take(
                bytes,
                cursor,
                usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?,
            )?;
            Ok(PropertyValue::Bytes(BoundedBytes::try_from_slice(payload, maximum_text_bytes)?))
        }
        _ => Err(CodecError::InvalidOperation { tag: kind }.into()),
    }
}

fn read_handle(bytes: &[u8], cursor: &mut usize) -> Result<HostHandle, ProtocolError> {
    let session = SessionId::new(read_u64(bytes, cursor)?)?;
    let node = NodeId::new(read_u64(bytes, cursor)?)?;
    let generation = NodeGeneration::new(read_u64(bytes, cursor)?)?;
    Ok(HostHandle::new(session, node, generation))
}

fn read_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<BoundedText, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let text_bytes =
        take(bytes, cursor, usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?)?;
    BoundedText::try_from_bytes(text_bytes, maximum)
}

fn read_u16(bytes: &[u8], cursor: &mut usize) -> Result<u16, ProtocolError> {
    let value = take(bytes, cursor, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

fn read_u32(bytes: &[u8], cursor: &mut usize) -> Result<u32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_u64(bytes: &[u8], cursor: &mut usize) -> Result<u64, ProtocolError> {
    let value = take(bytes, cursor, U64_BYTES)?;
    Ok(u64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

fn read_i64(bytes: &[u8], cursor: &mut usize) -> Result<i64, ProtocolError> {
    let value = take(bytes, cursor, U64_BYTES)?;
    Ok(i64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

fn take<'a>(bytes: &'a [u8], cursor: &mut usize, count: usize) -> Result<&'a [u8], ProtocolError> {
    let remaining = bytes.len().saturating_sub(*cursor);
    if remaining < count {
        return Err(CodecError::Truncated { offset: *cursor, needed: count, remaining }.into());
    }
    let start = *cursor;
    *cursor += count;
    Ok(&bytes[start..*cursor])
}
