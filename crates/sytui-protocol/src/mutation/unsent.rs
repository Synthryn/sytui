//! Wire handling of the mutations no product host sends: callback tokens, style removal, text
//! insertion and deletion, style parameters, class sources, style authoring and custom paint.

use alloc::vec::Vec;

use super::decode_value::read_style_parameter_value;
use super::decoding::{ScannedOperation, scan_text};
use super::encoding::{
    U32_BYTES, handle_size, put_handle, put_tagged_handle_text, put_tagged_handles, put_text,
    put_u32, put_u64, text_size,
};
use super::model::{
    MUTATION_TAG_CALLBACK_TOKEN, MUTATION_TAG_DELETE_TEXT, MUTATION_TAG_INSERT_TEXT,
    MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_SET_CUSTOM_PAINT, MUTATION_TAG_SET_STYLE_AUTHORING,
    MUTATION_TAG_SET_STYLE_AUTHORING_THEME, MUTATION_TAG_SET_STYLE_CLASSES,
    MUTATION_TAG_SET_STYLE_PARAMETER, Mutation, U64_BYTES,
};
use super::validation::usize_from_u32;
use super::wire_read::{read_handle, read_i64, read_text, read_u32, read_u64, take};
use crate::{
    CallbackToken, CodecError, CustomPaintNodeValue, ProtocolError, SessionId, StyleAuthoringKind,
    StyleParameterId, StyleParameterLength, StyleParameterSemanticColor, StyleParameterValue,
};

/// Whether `tag` is one of the mutations this module reads.
pub(super) const fn handles(tag: u8) -> bool {
    matches!(
        tag,
        MUTATION_TAG_CALLBACK_TOKEN
            | MUTATION_TAG_REMOVE_STYLE
            | MUTATION_TAG_INSERT_TEXT
            | MUTATION_TAG_DELETE_TEXT
            | MUTATION_TAG_SET_STYLE_PARAMETER
            | MUTATION_TAG_SET_STYLE_CLASSES
            | MUTATION_TAG_SET_CUSTOM_PAINT
            | MUTATION_TAG_SET_STYLE_AUTHORING
            | MUTATION_TAG_SET_STYLE_AUTHORING_THEME
    )
}

/// Decode the operation whose tag [`handles`] accepted.
pub(super) fn decode(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    tag: u8,
) -> Result<Mutation, ProtocolError> {
    Ok(match tag {
        MUTATION_TAG_CALLBACK_TOKEN => Mutation::CallbackToken {
            handle: read_handle(bytes, cursor)?,
            token: CallbackToken::new(read_u64(bytes, cursor)?)?,
        },
        MUTATION_TAG_REMOVE_STYLE => Mutation::RemoveStyle {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
        },
        MUTATION_TAG_INSERT_TEXT => Mutation::InsertText {
            handle: read_handle(bytes, cursor)?,
            offset: read_u32(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        },
        MUTATION_TAG_DELETE_TEXT => Mutation::DeleteText {
            handle: read_handle(bytes, cursor)?,
            offset: read_u32(bytes, cursor)?,
            length: read_u32(bytes, cursor)?,
        },
        MUTATION_TAG_SET_STYLE_PARAMETER => Mutation::SetStyleParameter {
            parameter: read_style_parameter_id(bytes, cursor)?,
            value: read_style_parameter_value(bytes, cursor, maximum_text_bytes)?,
        },
        MUTATION_TAG_SET_STYLE_CLASSES => Mutation::SetStyleClasses {
            handle: read_handle(bytes, cursor)?,
            source: read_text(bytes, cursor, maximum_text_bytes)?,
        },
        MUTATION_TAG_SET_STYLE_AUTHORING => Mutation::SetStyleAuthoring {
            handle: read_handle(bytes, cursor)?,
            source: super::authoring::decode(bytes, cursor, tag)?,
        },
        MUTATION_TAG_SET_STYLE_AUTHORING_THEME => {
            super::authoring::decode_theme(bytes, cursor, tag)?
        }
        MUTATION_TAG_SET_CUSTOM_PAINT => {
            let handle = read_handle(bytes, cursor)?;
            let value = match take(bytes, cursor, 1)?[0] {
                0 => None,
                1 => Some(crate::custom_paint::decode_value(bytes, cursor, maximum_text_bytes)?),
                tag => return Err(CodecError::InvalidOperation { tag }.into()),
            };
            Mutation::SetCustomPaint { handle, value }
        }
        _ => return Err(CodecError::UnknownOperation { tag }.into()),
    })
}

/// Validate the encoded operation whose tag [`handles`] accepted.
pub(super) fn scan(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    tag: u8,
    scanned: &mut ScannedOperation,
) -> Result<(), ProtocolError> {
    match tag {
        MUTATION_TAG_CALLBACK_TOKEN => {
            read_handle(bytes, cursor)?;
            CallbackToken::new(read_u64(bytes, cursor)?)?;
        }
        MUTATION_TAG_REMOVE_STYLE => {
            read_handle(bytes, cursor)?;
            scanned.text_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if scanned.text_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
        }
        MUTATION_TAG_DELETE_TEXT => {
            read_handle(bytes, cursor)?;
            read_u32(bytes, cursor)?;
            if read_u32(bytes, cursor)? == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
        }
        MUTATION_TAG_SET_STYLE_PARAMETER => {
            read_style_parameter_id(bytes, cursor)?.validate()?;
            scanned.text_bytes = scan_style_parameter_value(bytes, cursor, maximum_text_bytes)?;
        }
        MUTATION_TAG_SET_STYLE_CLASSES => {
            read_handle(bytes, cursor)?;
            scanned.text_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
        }
        MUTATION_TAG_SET_STYLE_AUTHORING => {
            read_handle(bytes, cursor)?;
            (scanned.rich_queue_bytes, scanned.rich_wire_bytes) =
                super::authoring::scan(bytes, cursor, StyleAuthoringKind::Node, tag)?;
        }
        MUTATION_TAG_SET_STYLE_AUTHORING_THEME => {
            SessionId::new(read_u64(bytes, cursor)?)?;
            let flags = take(bytes, cursor, 1)?[0];
            if flags > 3 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            (scanned.rich_queue_bytes, scanned.rich_wire_bytes) =
                super::authoring::scan(bytes, cursor, StyleAuthoringKind::Theme, tag)?;
            if scanned.rich_wire_bytes == 0 && flags != 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
        }
        MUTATION_TAG_INSERT_TEXT => {
            read_handle(bytes, cursor)?;
            read_u32(bytes, cursor)?;
            scanned.text_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if scanned.text_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
        }
        MUTATION_TAG_SET_CUSTOM_PAINT => {
            read_handle(bytes, cursor)?;
            scanned.text_bytes = match take(bytes, cursor, 1)?[0] {
                0 => 0,
                1 => crate::custom_paint::scan_value(bytes, cursor, maximum_text_bytes)?,
                tag => return Err(CodecError::InvalidOperation { tag }.into()),
            };
        }
        _ => return Err(CodecError::UnknownOperation { tag }.into()),
    }
    Ok(())
}

/// Check the value rules of one of these operations.
pub(super) fn validate(operation: &Mutation) -> Result<(), ProtocolError> {
    let invalid = |tag| Err(CodecError::InvalidOperation { tag }.into());
    match operation {
        Mutation::RemoveStyle { name, .. } if name.is_empty() => invalid(MUTATION_TAG_REMOVE_STYLE),
        Mutation::InsertText { text, .. } if text.is_empty() => invalid(MUTATION_TAG_INSERT_TEXT),
        Mutation::DeleteText { length: 0, .. } => invalid(MUTATION_TAG_DELETE_TEXT),
        Mutation::SetStyleParameter { parameter, value } => {
            parameter.validate()?;
            value.validate()?;
            Ok(())
        }
        Mutation::SetStyleAuthoring { source, .. } => super::authoring::validate_kind(
            source.as_ref(),
            StyleAuthoringKind::Node,
            MUTATION_TAG_SET_STYLE_AUTHORING,
        ),
        Mutation::SetStyleAuthoringTheme { source, light, ascii, .. } => {
            if source.is_none() && (*light || *ascii) {
                return invalid(MUTATION_TAG_SET_STYLE_AUTHORING_THEME);
            }
            super::authoring::validate_kind(
                source.as_ref(),
                StyleAuthoringKind::Theme,
                MUTATION_TAG_SET_STYLE_AUTHORING_THEME,
            )
        }
        Mutation::SetCustomPaint { value: Some(value), .. } => value.validate(),
        _ => Ok(()),
    }
}

/// Text bytes one of these operations charges against the batch text budget.
pub(super) fn text_bytes(operation: &Mutation) -> usize {
    match operation {
        Mutation::RemoveStyle { name, .. } => name.len(),
        Mutation::InsertText { text, .. } => text.len(),
        Mutation::SetStyleParameter { value, .. } => value.encoded_bytes(),
        Mutation::SetStyleClasses { source, .. } => source.len(),
        Mutation::SetCustomPaint { value, .. } => {
            value.as_ref().map_or(0, CustomPaintNodeValue::text_bytes)
        }
        _ => 0,
    }
}

/// Exact wire size of one of these operations.
pub(super) fn encoded_size(operation: &Mutation) -> Result<usize, ProtocolError> {
    Ok(match operation {
        Mutation::CallbackToken { .. } => 1 + handle_size() + U64_BYTES,
        Mutation::RemoveStyle { name, .. } => 1 + handle_size() + text_size(name),
        Mutation::InsertText { text, .. } => 1 + handle_size() + U32_BYTES + text_size(text),
        Mutation::DeleteText { .. } => 1 + handle_size() + 2 * U32_BYTES,
        Mutation::SetStyleParameter { value, .. } => {
            1 + style_parameter_id_size() + style_parameter_value_size(value)?
        }
        Mutation::SetStyleClasses { source, .. } => 1 + handle_size() + text_size(source),
        Mutation::SetStyleAuthoring { source, .. } => {
            1 + handle_size() + super::authoring::encoded_size(source.as_ref())
        }
        Mutation::SetStyleAuthoringTheme { source, .. } => {
            1 + U64_BYTES + 1 + super::authoring::encoded_size(source.as_ref())
        }
        Mutation::SetCustomPaint { value, .. } => {
            1 + handle_size()
                + 1
                + value.as_ref().map(CustomPaintNodeValue::encoded_size).transpose()?.unwrap_or(0)
        }
        _ => 0,
    })
}

/// Append the wire form of one of these operations.
pub(super) fn encode(bytes: &mut Vec<u8>, operation: &Mutation) -> Result<(), ProtocolError> {
    match operation {
        Mutation::CallbackToken { handle, token } => {
            put_tagged_handles(bytes, MUTATION_TAG_CALLBACK_TOKEN, &[*handle]);
            put_u64(bytes, token.get());
        }
        Mutation::RemoveStyle { handle, name } => {
            put_tagged_handle_text(bytes, MUTATION_TAG_REMOVE_STYLE, *handle, name)?;
        }
        Mutation::InsertText { handle, offset, text } => {
            put_tagged_handles(bytes, MUTATION_TAG_INSERT_TEXT, &[*handle]);
            put_u32(bytes, *offset);
            put_text(bytes, text)?;
        }
        Mutation::DeleteText { handle, offset, length } => {
            put_tagged_handles(bytes, MUTATION_TAG_DELETE_TEXT, &[*handle]);
            put_u32(bytes, *offset);
            put_u32(bytes, *length);
        }
        Mutation::SetStyleParameter { parameter, value } => {
            bytes.push(MUTATION_TAG_SET_STYLE_PARAMETER);
            put_style_parameter_id(bytes, *parameter);
            put_style_parameter_value(bytes, value)?;
        }
        Mutation::SetStyleClasses { handle, source } => {
            put_tagged_handle_text(bytes, MUTATION_TAG_SET_STYLE_CLASSES, *handle, source)?;
        }
        Mutation::SetStyleAuthoring { handle, source } => {
            bytes.push(MUTATION_TAG_SET_STYLE_AUTHORING);
            put_handle(bytes, *handle);
            super::authoring::encode(bytes, source.as_ref())?;
        }
        Mutation::SetStyleAuthoringTheme { session, source, light, ascii } => {
            bytes.push(MUTATION_TAG_SET_STYLE_AUTHORING_THEME);
            put_u64(bytes, session.get());
            bytes.push(u8::from(*light) | (u8::from(*ascii) << 1));
            super::authoring::encode(bytes, source.as_ref())?;
        }
        Mutation::SetCustomPaint { handle, value } => {
            put_tagged_handles(bytes, MUTATION_TAG_SET_CUSTOM_PAINT, &[*handle]);
            match value {
                Some(value) => {
                    bytes.push(1);
                    crate::custom_paint::encode_value(bytes, value)?;
                }
                None => bytes.push(0),
            }
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn style_parameter_id_size() -> usize {
    U64_BYTES + U64_BYTES + U32_BYTES + U32_BYTES
}

fn style_parameter_value_size(value: &StyleParameterValue) -> Result<usize, ProtocolError> {
    value.validate()?;
    let size = match value {
        StyleParameterValue::Bool(_)
        | StyleParameterValue::Length(StyleParameterLength::Auto)
        | StyleParameterValue::SemanticColor(StyleParameterSemanticColor::TerminalDefault) => 1 + 1,
        StyleParameterValue::SemanticColor(
            StyleParameterSemanticColor::Ansi16(_) | StyleParameterSemanticColor::Ansi256(_),
        ) => 3,
        StyleParameterValue::Integer(_) => 1 + U64_BYTES,
        StyleParameterValue::FixedPoint { .. } => 1 + U64_BYTES + 1,
        StyleParameterValue::Fraction { .. } => 1 + U64_BYTES + U64_BYTES,
        StyleParameterValue::Length(
            StyleParameterLength::Fixed(_) | StyleParameterLength::Percent(_),
        ) => 1 + 1 + U32_BYTES,
        StyleParameterValue::Length(StyleParameterLength::Flex { .. }) => 1 + 1 + 2 * U32_BYTES,
        StyleParameterValue::Color { .. } => 1 + 4,
        StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Token(value))
        | StyleParameterValue::Text(value)
        | StyleParameterValue::Enum(value) => 1 + 1 + text_size(value),
        StyleParameterValue::Bytes(value) => 1 + U32_BYTES + value.len(),
    };
    Ok(size)
}

fn put_style_parameter_id(bytes: &mut Vec<u8>, parameter: StyleParameterId) {
    put_u64(bytes, parameter.program());
    put_u64(bytes, parameter.slot_owner());
    put_u32(bytes, parameter.slot_generation());
    put_u32(bytes, parameter.slot_index());
}

fn put_style_parameter_value(
    bytes: &mut Vec<u8>,
    value: &StyleParameterValue,
) -> Result<(), ProtocolError> {
    value.validate()?;
    bytes.push(value.tag());
    match value {
        StyleParameterValue::Bool(value) => bytes.push(u8::from(*value)),
        StyleParameterValue::Integer(value) => bytes.extend_from_slice(&value.to_le_bytes()),
        StyleParameterValue::FixedPoint { raw, scale } => {
            bytes.extend_from_slice(&raw.to_le_bytes());
            bytes.push(*scale);
        }
        StyleParameterValue::Fraction { numerator, denominator } => {
            bytes.extend_from_slice(&numerator.to_le_bytes());
            put_u64(bytes, *denominator);
        }
        StyleParameterValue::Length(value) => match value {
            StyleParameterLength::Auto => bytes.push(crate::STYLE_PARAMETER_LENGTH_TAG_AUTO),
            StyleParameterLength::Fixed(value) => {
                bytes.push(crate::STYLE_PARAMETER_LENGTH_TAG_FIXED);
                put_u32(bytes, *value);
            }
            StyleParameterLength::Percent(value) => {
                bytes.push(crate::STYLE_PARAMETER_LENGTH_TAG_PERCENT);
                put_u32(bytes, *value);
            }
            StyleParameterLength::Flex { grow, shrink } => {
                bytes.push(crate::STYLE_PARAMETER_LENGTH_TAG_FLEX);
                put_u32(bytes, *grow);
                put_u32(bytes, *shrink);
            }
        },
        StyleParameterValue::Color { red, green, blue, alpha } => {
            bytes.extend_from_slice(&[*red, *green, *blue, *alpha]);
        }
        StyleParameterValue::SemanticColor(value) => match value {
            StyleParameterSemanticColor::TerminalDefault => {
                bytes.push(crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT);
            }
            StyleParameterSemanticColor::Ansi16(index) => {
                bytes
                    .extend_from_slice(&[crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16, *index]);
            }
            StyleParameterSemanticColor::Ansi256(index) => bytes
                .extend_from_slice(&[crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI256, *index]),
            StyleParameterSemanticColor::Token(value) => {
                bytes.push(crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN);
                put_text(bytes, value)?;
            }
        },
        StyleParameterValue::Text(value) | StyleParameterValue::Enum(value) => {
            put_text(bytes, value)?;
        }
        StyleParameterValue::Bytes(value) => {
            let length = u32::try_from(value.len()).map_err(|_| CodecError::LengthOverflow)?;
            put_u32(bytes, length);
            bytes.extend_from_slice(value.as_bytes());
        }
    }
    Ok(())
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
            StyleParameterValue::Length(length).validate()?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_COLOR => {
            take(bytes, cursor, 4)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR => {
            let kind = take(bytes, cursor, 1)?[0];
            match kind {
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT => 0,
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16
                | crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI256 => {
                    let index = take(bytes, cursor, 1)?[0];
                    let color = if kind == crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16 {
                        StyleParameterSemanticColor::Ansi16(index)
                    } else {
                        StyleParameterSemanticColor::Ansi256(index)
                    };
                    StyleParameterValue::SemanticColor(color).validate()?;
                    0
                }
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
