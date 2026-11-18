use alloc::vec::Vec;

use super::model::{
    MUTATION_HEADER_BYTES, MUTATION_MAGIC, MUTATION_TAG_APPEND, MUTATION_TAG_CALLBACK_TOKEN,
    MUTATION_TAG_COMMIT, MUTATION_TAG_CREATE_ROOT, MUTATION_TAG_CREATE_TEXT,
    MUTATION_TAG_CREATE_VIEW, MUTATION_TAG_DELETE, MUTATION_TAG_DELETE_TEXT,
    MUTATION_TAG_INSERT_BEFORE, MUTATION_TAG_INSERT_TEXT, MUTATION_TAG_REMOVE,
    MUTATION_TAG_REMOVE_PROPERTY, MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_SET_CUSTOM_PAINT,
    MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE, MUTATION_TAG_SET_STYLE_AUTHORING,
    MUTATION_TAG_SET_STYLE_AUTHORING_THEME, MUTATION_TAG_SET_STYLE_CLASSES,
    MUTATION_TAG_SET_STYLE_PARAMETER, MUTATION_TAG_SET_TEXT, Mutation, MutationBatch,
    PropertyValue, U64_BYTES,
};
use super::validation::{usize_from_u32, validate_operations};
use crate::{
    BoundedText, CodecError, CustomPaintNodeValue, HostHandle, Limits, ProtocolError,
    StyleParameterId, StyleParameterLength, StyleParameterSemanticColor, StyleParameterValue,
};

impl MutationBatch {
    /// Encode the batch with little-endian fixed-width identifiers and bounded text.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch exceeds protocol limits or cannot be encoded.
    pub fn encode(&self) -> Result<Vec<u8>, ProtocolError> {
        self.encode_with_limits(Limits::default())
    }

    /// Encode the batch using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch exceeds `limits` or cannot be encoded.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn encode_with_limits(&self, limits: Limits) -> Result<Vec<u8>, ProtocolError> {
        limits.validate()?;
        validate_operations(self.revision, &self.operations)?;
        let (text_bytes, media_bytes) = payload_bytes(&self.operations, limits)?;
        let encoded_size = encoded_size(&self.operations)?;
        limits.validate_batch(encoded_size, self.operations.len(), 1, text_bytes, media_bytes)?;
        let count = u16::try_from(self.operations.len()).map_err(|_| CodecError::LengthOverflow)?;
        let mut bytes = Vec::with_capacity(encoded_size);
        bytes.extend_from_slice(&MUTATION_MAGIC);
        put_u16(&mut bytes, self.revision.major());
        put_u16(&mut bytes, self.revision.minor());
        put_u16(&mut bytes, count);
        for operation in &self.operations {
            encode_operation(&mut bytes, operation)?;
        }
        Ok(bytes)
    }
}

/// Split the admitted payload into the text budget and the binary media budget.
fn payload_bytes(operations: &[Mutation], limits: Limits) -> Result<(usize, usize), ProtocolError> {
    let mut text_total = 0_usize;
    let mut media_total = 0_usize;
    for operation in operations {
        let (text, media) = match operation {
            Mutation::CreateText { text, .. }
            | Mutation::SetText { text, .. }
            | Mutation::InsertText { text, .. } => (text.len(), 0),
            Mutation::SetProperty { name, value, .. } | Mutation::SetStyle { name, value, .. } => {
                match value {
                    PropertyValue::Bytes(bytes) => {
                        if bytes.len() > usize_from_u32(limits.max_media_bytes())? {
                            return Err(crate::LimitError::Exceeded {
                                kind: crate::LimitKind::Bytes,
                                actual: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
                                maximum: u64::from(limits.max_media_bytes()),
                            }
                            .into());
                        }
                        (name.len(), bytes.len())
                    }
                    PropertyValue::Text(text) => {
                        (name.len().checked_add(text.len()).ok_or(CodecError::LengthOverflow)?, 0)
                    }
                    _ => (name.len(), 0),
                }
            }
            Mutation::RemoveProperty { name, .. } | Mutation::RemoveStyle { name, .. } => {
                (name.len(), 0)
            }
            Mutation::SetStyleParameter { value, .. } => (value.encoded_bytes(), 0),
            Mutation::SetStyleClasses { source, .. } => (source.len(), 0),
            Mutation::SetThemeScope { .. } => (super::programs::text_bytes(operation), 0),
            Mutation::SetCustomPaint { value, .. } => {
                (value.as_ref().map_or(0, CustomPaintNodeValue::text_bytes), 0)
            }
            _ => (0, 0),
        };
        text_total = text_total.checked_add(text).ok_or(CodecError::LengthOverflow)?;
        media_total = media_total.checked_add(media).ok_or(CodecError::LengthOverflow)?;
    }
    Ok((text_total, media_total))
}

fn encoded_size(operations: &[Mutation]) -> Result<usize, ProtocolError> {
    let mut size = MUTATION_HEADER_BYTES;
    for operation in operations {
        let operation_size = match operation {
            Mutation::CreateRoot { .. } | Mutation::Delete { .. } => 1 + handle_size(),
            Mutation::CreateView { .. } | Mutation::Append { .. } | Mutation::Remove { .. } => {
                1 + 2 * handle_size()
            }
            Mutation::CreateText { text, .. } => 1 + 2 * handle_size() + text_size(text),
            Mutation::SetText { text, .. } => 1 + handle_size() + text_size(text),
            Mutation::CallbackToken { .. } => 1 + handle_size() + U64_BYTES,
            Mutation::InsertBefore { .. } => 1 + 3 * handle_size(),
            Mutation::SetProperty { name, value, .. } | Mutation::SetStyle { name, value, .. } => {
                1 + handle_size() + text_size(name) + property_value_size(value)
            }
            Mutation::RemoveProperty { name, .. } | Mutation::RemoveStyle { name, .. } => {
                1 + handle_size() + text_size(name)
            }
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
                    + value
                        .as_ref()
                        .map(CustomPaintNodeValue::encoded_size)
                        .transpose()?
                        .unwrap_or(0)
            }
            Mutation::InsertText { text, .. } => 1 + handle_size() + U32_BYTES + text_size(text),
            Mutation::DeleteText { .. } => 1 + handle_size() + 2 * U32_BYTES,
            Mutation::RegisterPrograms { .. }
            | Mutation::AttachPrograms { .. }
            | Mutation::RetirePrograms { .. }
            | Mutation::SetThemeScope { .. }
            | Mutation::RemoveThemeScope { .. } => super::programs::encoded_size(operation),
            Mutation::Commit { .. } => 1 + U64_BYTES,
        };
        size = size.checked_add(operation_size).ok_or(CodecError::LengthOverflow)?;
    }
    Ok(size)
}

fn property_value_size(value: &PropertyValue) -> usize {
    1 + match value {
        PropertyValue::Bool(_) => 1,
        PropertyValue::Integer(_) => core::mem::size_of::<i64>(),
        PropertyValue::Text(value) => text_size(value),
        PropertyValue::Bytes(value) => U32_BYTES + value.len(),
        PropertyValue::Gradient(value) => super::paint_value::gradient_size(value.as_ref()),
        PropertyValue::Shadow(value) => super::paint_value::shadow_size(*value),
    }
}

pub(super) const U32_BYTES: usize = 4;

pub(super) fn handle_size() -> usize {
    3 * U64_BYTES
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

fn text_size(value: &BoundedText) -> usize {
    U32_BYTES + value.len()
}

#[expect(
    clippy::too_many_lines,
    reason = "The closed mutation codec keeps operation tags and field order together."
)]
fn encode_operation(bytes: &mut Vec<u8>, operation: &Mutation) -> Result<(), ProtocolError> {
    match operation {
        Mutation::CreateRoot { handle } => {
            bytes.push(MUTATION_TAG_CREATE_ROOT);
            put_handle(bytes, *handle);
        }
        Mutation::CreateView { handle, parent } => {
            bytes.push(MUTATION_TAG_CREATE_VIEW);
            put_handle(bytes, *handle);
            put_handle(bytes, *parent);
        }
        Mutation::CreateText { handle, parent, text } => {
            bytes.push(MUTATION_TAG_CREATE_TEXT);
            put_handle(bytes, *handle);
            put_handle(bytes, *parent);
            put_text(bytes, text)?;
        }
        Mutation::SetText { handle, text } => {
            bytes.push(MUTATION_TAG_SET_TEXT);
            put_handle(bytes, *handle);
            put_text(bytes, text)?;
        }
        Mutation::Append { parent, child } => {
            bytes.push(MUTATION_TAG_APPEND);
            put_handle(bytes, *parent);
            put_handle(bytes, *child);
        }
        Mutation::CallbackToken { handle, token } => {
            bytes.push(MUTATION_TAG_CALLBACK_TOKEN);
            put_handle(bytes, *handle);
            put_u64(bytes, token.get());
        }
        Mutation::Remove { parent, child } => {
            bytes.push(MUTATION_TAG_REMOVE);
            put_handle(bytes, *parent);
            put_handle(bytes, *child);
        }
        Mutation::Delete { handle } => {
            bytes.push(MUTATION_TAG_DELETE);
            put_handle(bytes, *handle);
        }
        Mutation::InsertBefore { parent, child, before } => {
            bytes.push(MUTATION_TAG_INSERT_BEFORE);
            put_handle(bytes, *parent);
            put_handle(bytes, *child);
            put_handle(bytes, *before);
        }
        Mutation::SetProperty { handle, name, value } => {
            bytes.push(MUTATION_TAG_SET_PROPERTY);
            put_handle(bytes, *handle);
            put_text(bytes, name)?;
            put_property_value(bytes, value)?;
        }
        Mutation::RemoveProperty { handle, name } => {
            bytes.push(MUTATION_TAG_REMOVE_PROPERTY);
            put_handle(bytes, *handle);
            put_text(bytes, name)?;
        }
        Mutation::SetStyle { handle, name, value } => {
            bytes.push(MUTATION_TAG_SET_STYLE);
            put_handle(bytes, *handle);
            put_text(bytes, name)?;
            put_property_value(bytes, value)?;
        }
        Mutation::RemoveStyle { handle, name } => {
            bytes.push(MUTATION_TAG_REMOVE_STYLE);
            put_handle(bytes, *handle);
            put_text(bytes, name)?;
        }
        Mutation::InsertText { handle, offset, text } => {
            bytes.push(MUTATION_TAG_INSERT_TEXT);
            put_handle(bytes, *handle);
            put_u32(bytes, *offset);
            put_text(bytes, text)?;
        }
        Mutation::DeleteText { handle, offset, length } => {
            bytes.push(MUTATION_TAG_DELETE_TEXT);
            put_handle(bytes, *handle);
            put_u32(bytes, *offset);
            put_u32(bytes, *length);
        }
        Mutation::SetStyleParameter { parameter, value } => {
            bytes.push(MUTATION_TAG_SET_STYLE_PARAMETER);
            put_style_parameter_id(bytes, *parameter);
            put_style_parameter_value(bytes, value)?;
        }
        Mutation::SetStyleClasses { handle, source } => {
            bytes.push(MUTATION_TAG_SET_STYLE_CLASSES);
            put_handle(bytes, *handle);
            put_text(bytes, source)?;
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
            bytes.push(MUTATION_TAG_SET_CUSTOM_PAINT);
            put_handle(bytes, *handle);
            match value {
                Some(value) => {
                    bytes.push(1);
                    crate::custom_paint::encode_value(bytes, value)?;
                }
                None => bytes.push(0),
            }
        }
        Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::RetirePrograms { .. }
        | Mutation::SetThemeScope { .. }
        | Mutation::RemoveThemeScope { .. } => super::programs::encode(bytes, operation)?,
        Mutation::Commit { transaction } => {
            bytes.push(MUTATION_TAG_COMMIT);
            put_u64(bytes, transaction.get());
        }
    }
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn put_property_value(bytes: &mut Vec<u8>, value: &PropertyValue) -> Result<(), ProtocolError> {
    match value {
        PropertyValue::Bool(value) => {
            bytes.push(0);
            bytes.push(u8::from(*value));
        }
        PropertyValue::Integer(value) => {
            bytes.push(1);
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        PropertyValue::Text(value) => {
            bytes.push(2);
            put_text(bytes, value)?;
        }
        PropertyValue::Bytes(value) => {
            bytes.push(3);
            let length = u32::try_from(value.len()).map_err(|_| CodecError::LengthOverflow)?;
            put_u32(bytes, length);
            bytes.extend_from_slice(value.as_bytes());
        }
        PropertyValue::Gradient(value) => {
            bytes.push(4);
            super::paint_value::put_gradient(bytes, value.as_ref())?;
        }
        PropertyValue::Shadow(value) => {
            bytes.push(5);
            super::paint_value::put_shadow(bytes, *value);
        }
    }
    Ok(())
}

fn put_style_parameter_id(bytes: &mut Vec<u8>, parameter: StyleParameterId) {
    put_u64(bytes, parameter.program());
    put_u64(bytes, parameter.slot_owner());
    put_u32(bytes, parameter.slot_generation());
    put_u32(bytes, parameter.slot_index());
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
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

pub(super) fn put_handle(bytes: &mut Vec<u8>, handle: HostHandle) {
    put_u64(bytes, handle.session().get());
    put_u64(bytes, handle.node().get());
    put_u64(bytes, handle.generation().get());
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    let text_bytes = text.as_bytes();
    let length = u32::try_from(text_bytes.len()).map_err(|_| CodecError::LengthOverflow)?;
    put_u32(bytes, length);
    bytes.extend_from_slice(text_bytes);
    Ok(())
}

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u64(bytes: &mut Vec<u8>, value: u64) {
    bytes.extend_from_slice(&value.to_le_bytes());
}
