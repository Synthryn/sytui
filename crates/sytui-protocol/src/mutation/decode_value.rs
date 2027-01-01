use super::model::{MUTATION_TAG_SET_PROPERTY, PropertyValue};
#[cfg(feature = "unsent-mutations")]
use super::validation::usize_from_u32;
#[cfg(feature = "unsent-mutations")]
use super::wire_read::read_u64;
use super::wire_read::{read_i64, read_text, read_u32, take};
use crate::{BoundedBytes, CodecError, ProtocolError};
#[cfg(feature = "unsent-mutations")]
use crate::{StyleParameterLength, StyleParameterSemanticColor, StyleParameterValue};

#[cfg(feature = "unsent-mutations")]
pub(super) fn read_style_parameter_value(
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
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16 => {
                    StyleParameterSemanticColor::Ansi16(take(bytes, cursor, 1)?[0])
                }
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI256 => {
                    StyleParameterSemanticColor::Ansi256(take(bytes, cursor, 1)?[0])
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

pub(super) fn read_property_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    maximum_media_bytes: u32,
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
            if length > maximum_media_bytes {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::Bytes,
                    actual: u64::from(length),
                    maximum: u64::from(maximum_media_bytes),
                }
                .into());
            }
            let payload = take(
                bytes,
                cursor,
                usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?,
            )?;
            Ok(PropertyValue::Bytes(BoundedBytes::try_from_slice(payload, maximum_media_bytes)?))
        }
        #[cfg(feature = "unsent-mutations")]
        4 => Ok(PropertyValue::Gradient(super::paint_value::read_gradient(bytes, cursor)?)),
        #[cfg(feature = "unsent-mutations")]
        5 => Ok(PropertyValue::Shadow(super::paint_value::read_shadow(bytes, cursor)?)),
        _ => Err(CodecError::InvalidOperation { tag: kind }.into()),
    }
}
