//! Encoding of mutation batches and their exact wire sizes.

use alloc::vec::Vec;

use super::model::{
    MUTATION_HEADER_BYTES, MUTATION_MAGIC, MUTATION_TAG_APPEND, MUTATION_TAG_COMMIT,
    MUTATION_TAG_CREATE_ROOT, MUTATION_TAG_CREATE_TEXT, MUTATION_TAG_CREATE_VIEW,
    MUTATION_TAG_DELETE, MUTATION_TAG_INSERT_BEFORE, MUTATION_TAG_REMOVE,
    MUTATION_TAG_REMOVE_PROPERTY, MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE,
    MUTATION_TAG_SET_TEXT, Mutation, MutationBatch, PropertyValue, U64_BYTES,
};
use super::validation::{usize_from_u32, validate_operations};
use crate::{BoundedText, CodecError, HostHandle, Limits, ProtocolError};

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
    pub fn encode_with_limits(&self, limits: Limits) -> Result<Vec<u8>, ProtocolError> {
        limits.validate()?;
        validate_operations(&self.operations)?;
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
            Mutation::CreateText { text, .. } | Mutation::SetText { text, .. } => (text.len(), 0),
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
            Mutation::RemoveProperty { name, .. } => (name.len(), 0),
            Mutation::SetThemeScope { .. } => (super::programs::text_bytes(operation), 0),
            #[cfg(feature = "unsent-mutations")]
            Mutation::RemoveStyle { .. }
            | Mutation::InsertText { .. }
            | Mutation::SetStyleParameter { .. }
            | Mutation::SetStyleClasses { .. }
            | Mutation::SetCustomPaint { .. } => (super::unsent::text_bytes(operation), 0),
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
            Mutation::InsertBefore { .. } => 1 + 3 * handle_size(),
            Mutation::SetProperty { name, value, .. } | Mutation::SetStyle { name, value, .. } => {
                1 + handle_size() + text_size(name) + property_value_size(value)
            }
            Mutation::RemoveProperty { name, .. } => 1 + handle_size() + text_size(name),
            #[cfg(feature = "unsent-mutations")]
            Mutation::CallbackToken { .. }
            | Mutation::RemoveStyle { .. }
            | Mutation::InsertText { .. }
            | Mutation::DeleteText { .. }
            | Mutation::SetStyleParameter { .. }
            | Mutation::SetStyleClasses { .. }
            | Mutation::SetStyleAuthoring { .. }
            | Mutation::SetStyleAuthoringTheme { .. }
            | Mutation::SetCustomPaint { .. } => super::unsent::encoded_size(operation)?,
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
        #[cfg(feature = "unsent-mutations")]
        PropertyValue::Gradient(value) => super::paint_value::gradient_size(value.as_ref()),
        #[cfg(feature = "unsent-mutations")]
        PropertyValue::Shadow(value) => super::paint_value::shadow_size(*value),
        // Refused by `put_property_value`, so nothing is reserved for them.
        #[cfg(not(feature = "unsent-mutations"))]
        PropertyValue::Gradient(_) | PropertyValue::Shadow(_) => 0,
    }
}

pub(super) const U32_BYTES: usize = 4;

pub(super) fn handle_size() -> usize {
    3 * U64_BYTES
}

pub(super) fn text_size(value: &BoundedText) -> usize {
    U32_BYTES + value.len()
}

fn encode_operation(bytes: &mut Vec<u8>, operation: &Mutation) -> Result<(), ProtocolError> {
    match operation {
        Mutation::CreateRoot { handle } => {
            put_tagged_handles(bytes, MUTATION_TAG_CREATE_ROOT, &[*handle]);
        }
        Mutation::CreateView { handle, parent } => {
            put_tagged_handles(bytes, MUTATION_TAG_CREATE_VIEW, &[*handle, *parent]);
        }
        Mutation::CreateText { handle, parent, text } => {
            put_tagged_handles(bytes, MUTATION_TAG_CREATE_TEXT, &[*handle, *parent]);
            put_text(bytes, text)?;
        }
        Mutation::SetText { handle, text } => {
            put_tagged_handle_text(bytes, MUTATION_TAG_SET_TEXT, *handle, text)?;
        }
        Mutation::Append { parent, child } => {
            put_tagged_handles(bytes, MUTATION_TAG_APPEND, &[*parent, *child]);
        }
        Mutation::Remove { parent, child } => {
            put_tagged_handles(bytes, MUTATION_TAG_REMOVE, &[*parent, *child]);
        }
        Mutation::Delete { handle } => put_tagged_handles(bytes, MUTATION_TAG_DELETE, &[*handle]),
        Mutation::InsertBefore { parent, child, before } => {
            put_tagged_handles(bytes, MUTATION_TAG_INSERT_BEFORE, &[*parent, *child, *before]);
        }
        Mutation::SetProperty { handle, name, value } => {
            put_tagged_handle_text(bytes, MUTATION_TAG_SET_PROPERTY, *handle, name)?;
            put_property_value(bytes, value)?;
        }
        Mutation::RemoveProperty { handle, name } => {
            put_tagged_handle_text(bytes, MUTATION_TAG_REMOVE_PROPERTY, *handle, name)?;
        }
        Mutation::SetStyle { handle, name, value } => {
            put_tagged_handle_text(bytes, MUTATION_TAG_SET_STYLE, *handle, name)?;
            put_property_value(bytes, value)?;
        }
        #[cfg(feature = "unsent-mutations")]
        Mutation::CallbackToken { .. }
        | Mutation::RemoveStyle { .. }
        | Mutation::InsertText { .. }
        | Mutation::DeleteText { .. }
        | Mutation::SetStyleParameter { .. }
        | Mutation::SetStyleClasses { .. }
        | Mutation::SetStyleAuthoring { .. }
        | Mutation::SetStyleAuthoringTheme { .. }
        | Mutation::SetCustomPaint { .. } => super::unsent::encode(bytes, operation)?,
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

pub(super) fn put_tagged_handles(bytes: &mut Vec<u8>, tag: u8, handles: &[HostHandle]) {
    bytes.push(tag);
    for handle in handles {
        put_handle(bytes, *handle);
    }
}

pub(super) fn put_tagged_handle_text(
    bytes: &mut Vec<u8>,
    tag: u8,
    handle: HostHandle,
    text: &BoundedText,
) -> Result<(), ProtocolError> {
    put_tagged_handles(bytes, tag, &[handle]);
    put_text(bytes, text)
}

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
        #[cfg(feature = "unsent-mutations")]
        PropertyValue::Gradient(value) => {
            bytes.push(4);
            super::paint_value::put_gradient(bytes, value.as_ref())?;
        }
        #[cfg(feature = "unsent-mutations")]
        PropertyValue::Shadow(value) => {
            bytes.push(5);
            super::paint_value::put_shadow(bytes, *value);
        }
        #[cfg(not(feature = "unsent-mutations"))]
        PropertyValue::Gradient(_) => return Err(CodecError::InvalidOperation { tag: 4 }.into()),
        #[cfg(not(feature = "unsent-mutations"))]
        PropertyValue::Shadow(_) => return Err(CodecError::InvalidOperation { tag: 5 }.into()),
    }
    Ok(())
}

pub(super) fn put_handle(bytes: &mut Vec<u8>, handle: HostHandle) {
    put_u64(bytes, handle.session().get());
    put_u64(bytes, handle.node().get());
    put_u64(bytes, handle.generation().get());
}

pub(super) fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    let text_bytes = text.as_bytes();
    let length = u32::try_from(text_bytes.len()).map_err(|_| CodecError::LengthOverflow)?;
    put_u32(bytes, length);
    bytes.extend_from_slice(text_bytes);
    Ok(())
}

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

pub(super) fn put_u64(bytes: &mut Vec<u8>, value: u64) {
    bytes.extend_from_slice(&value.to_le_bytes());
}
