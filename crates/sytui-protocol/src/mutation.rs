use alloc::vec::Vec;

use crate::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError,
    CustomPaintNodeValue, HostHandle, Limits, MAX_RECORDS, NodeGeneration, NodeId, ProtocolError,
    ProtocolRevision, Revision, RevisionError, SessionId, StyleParameterId, StyleParameterLength,
    StyleParameterSemanticColor, StyleParameterValue, TransactionId,
};

/// Magic bytes identifying a minimal mutation batch.
pub const MUTATION_MAGIC: [u8; 4] = *b"SYTM";
/// Bytes in the batch header before the first operation.
pub const MUTATION_HEADER_BYTES: usize = 10;
pub const MUTATION_TAG_CREATE_ROOT: u8 = 1;
pub const MUTATION_TAG_CREATE_VIEW: u8 = 2;
pub const MUTATION_TAG_CREATE_TEXT: u8 = 3;
pub const MUTATION_TAG_SET_TEXT: u8 = 4;
pub const MUTATION_TAG_APPEND: u8 = 5;
pub const MUTATION_TAG_CALLBACK_TOKEN: u8 = 6;
pub const MUTATION_TAG_COMMIT: u8 = 7;
/// Remove a child relationship while retaining the node and its descendants.
pub const MUTATION_TAG_REMOVE: u8 = 8;
/// Remove a retained node and its descendants.
pub const MUTATION_TAG_DELETE: u8 = 9;
/// Insert a child before another child in the same parent.
pub const MUTATION_TAG_INSERT_BEFORE: u8 = 10;
/// Set a bounded typed host property.
pub const MUTATION_TAG_SET_PROPERTY: u8 = 11;
/// Remove a host property.
pub const MUTATION_TAG_REMOVE_PROPERTY: u8 = 12;
/// Set one named style value.
pub const MUTATION_TAG_SET_STYLE: u8 = 13;
/// Remove one named style value.
pub const MUTATION_TAG_REMOVE_STYLE: u8 = 14;
/// Insert bounded text at a UTF-8 byte offset.
pub const MUTATION_TAG_INSERT_TEXT: u8 = 15;
/// Delete bounded text at a UTF-8 byte offset.
pub const MUTATION_TAG_DELETE_TEXT: u8 = 16;
/// Update one program-owned typed style parameter.
pub const MUTATION_TAG_SET_STYLE_PARAMETER: u8 = 17;
/// Replace one node's complete utility class-list source.
pub const MUTATION_TAG_SET_STYLE_CLASSES: u8 = 18;
/// Attach, replace, or remove one retained custom-paint node.
pub const MUTATION_TAG_SET_CUSTOM_PAINT: u8 = 19;

const U64_BYTES: usize = 8;

/// A typed value carried by a property or style mutation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropertyValue {
    Bool(bool),
    Integer(i64),
    Text(BoundedText),
    Bytes(BoundedBytes),
}

/// Every retained host change is represented by one bounded operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mutation {
    CreateRoot { handle: HostHandle },
    CreateView { handle: HostHandle, parent: HostHandle },
    CreateText { handle: HostHandle, parent: HostHandle, text: BoundedText },
    SetText { handle: HostHandle, text: BoundedText },
    Append { parent: HostHandle, child: HostHandle },
    CallbackToken { handle: HostHandle, token: CallbackToken },
    Remove { parent: HostHandle, child: HostHandle },
    Delete { handle: HostHandle },
    InsertBefore { parent: HostHandle, child: HostHandle, before: HostHandle },
    SetProperty { handle: HostHandle, name: BoundedText, value: PropertyValue },
    RemoveProperty { handle: HostHandle, name: BoundedText },
    SetStyle { handle: HostHandle, name: BoundedText, value: PropertyValue },
    RemoveStyle { handle: HostHandle, name: BoundedText },
    InsertText { handle: HostHandle, offset: u32, text: BoundedText },
    DeleteText { handle: HostHandle, offset: u32, length: u32 },
    SetStyleParameter { parameter: StyleParameterId, value: StyleParameterValue },
    SetStyleClasses { handle: HostHandle, source: BoundedText },
    SetCustomPaint { handle: HostHandle, value: Option<CustomPaintNodeValue> },
    Commit { transaction: TransactionId },
}

/// A revisioned, atomic mutation batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MutationBatch {
    revision: ProtocolRevision,
    operations: Vec<Mutation>,
}

impl MutationBatch {
    /// Validate and construct a batch. A commit is required and must be last.
    ///
    /// # Errors
    ///
    /// Returns an error when the revision or operations are invalid.
    pub fn new(
        revision: ProtocolRevision,
        operations: Vec<Mutation>,
    ) -> Result<Self, ProtocolError> {
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        validate_operations(revision, &operations)?;
        Ok(Self { revision, operations })
    }

    pub fn revision(&self) -> ProtocolRevision {
        self.revision
    }

    pub fn operations(&self) -> &[Mutation] {
        &self.operations
    }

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
        validate_operations(self.revision, &self.operations)?;
        let text_bytes = text_bytes(&self.operations)?;
        let encoded_size = encoded_size(&self.operations)?;
        limits.validate_batch(encoded_size, self.operations.len(), 1, text_bytes)?;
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

fn validate_operations(
    revision: ProtocolRevision,
    operations: &[Mutation],
) -> Result<(), ProtocolError> {
    if operations.is_empty() {
        return Err(CodecError::EmptyBatch.into());
    }
    if operations.len() > usize_from_u32(MAX_RECORDS)? {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::Records,
            actual: u64::try_from(operations.len()).unwrap_or(u64::MAX),
            maximum: u64::from(MAX_RECORDS),
        }
        .into());
    }
    let mut commit_index = None;
    for (index, operation) in operations.iter().enumerate() {
        if matches!(operation, Mutation::SetStyleParameter { .. }) {
            require_style_parameter_revision(revision)?;
        }
        if matches!(operation, Mutation::SetStyleClasses { .. }) {
            require_style_classes_revision(revision)?;
        }
        if matches!(operation, Mutation::SetCustomPaint { .. }) {
            require_custom_paint_revision(revision)?;
        }
        validate_operation(operation)?;
        if matches!(operation, Mutation::Commit { .. }) {
            if commit_index.is_some() {
                return Err(CodecError::MultipleCommits { index }.into());
            }
            commit_index = Some(index);
        }
    }
    match commit_index {
        None => Err(CodecError::CommitMissing.into()),
        Some(index) if index + 1 != operations.len() => {
            Err(CodecError::CommitNotLast { index }.into())
        }
        Some(_) => Ok(()),
    }
}

fn validate_operation(operation: &Mutation) -> Result<(), ProtocolError> {
    let invalid = |tag| Err(CodecError::InvalidOperation { tag }.into());
    match operation {
        Mutation::Append { parent, child } if parent == child => invalid(MUTATION_TAG_APPEND),
        Mutation::Remove { parent, child } if parent == child => invalid(MUTATION_TAG_REMOVE),
        Mutation::InsertBefore { parent, child, before }
            if parent == child || parent == before || child == before =>
        {
            invalid(MUTATION_TAG_INSERT_BEFORE)
        }
        Mutation::SetProperty { name, .. } if name.is_empty() => invalid(MUTATION_TAG_SET_PROPERTY),
        Mutation::RemoveProperty { name, .. } if name.is_empty() => {
            invalid(MUTATION_TAG_REMOVE_PROPERTY)
        }
        Mutation::SetStyle { name, .. } if name.is_empty() => invalid(MUTATION_TAG_SET_STYLE),
        Mutation::RemoveStyle { name, .. } if name.is_empty() => invalid(MUTATION_TAG_REMOVE_STYLE),
        Mutation::InsertText { text, .. } if text.is_empty() => invalid(MUTATION_TAG_INSERT_TEXT),
        Mutation::DeleteText { length: 0, .. } => invalid(MUTATION_TAG_DELETE_TEXT),
        Mutation::SetStyleParameter { parameter, value } => {
            parameter.validate()?;
            value.validate()?;
            Ok(())
        }
        Mutation::SetCustomPaint { value, .. } => {
            if let Some(value) = value {
                value.validate()?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn text_bytes(operations: &[Mutation]) -> Result<usize, ProtocolError> {
    operations.iter().try_fold(0_usize, |total, operation| {
        let operation_bytes = match operation {
            Mutation::CreateText { text, .. }
            | Mutation::SetText { text, .. }
            | Mutation::InsertText { text, .. } => text.len(),
            Mutation::SetProperty { name, value, .. } | Mutation::SetStyle { name, value, .. } => {
                name.len()
                    .checked_add(property_value_bytes(value))
                    .ok_or(CodecError::LengthOverflow)?
            }
            Mutation::RemoveProperty { name, .. } | Mutation::RemoveStyle { name, .. } => {
                name.len()
            }
            Mutation::SetStyleParameter { value, .. } => value.encoded_bytes(),
            Mutation::SetStyleClasses { source, .. } => source.len(),
            Mutation::SetCustomPaint { value, .. } => {
                value.as_ref().map_or(0, CustomPaintNodeValue::text_bytes)
            }
            _ => 0,
        };
        total.checked_add(operation_bytes).ok_or(CodecError::LengthOverflow.into())
    })
}

fn property_value_bytes(value: &PropertyValue) -> usize {
    match value {
        PropertyValue::Bool(_) | PropertyValue::Integer(_) => 0,
        PropertyValue::Text(text) => text.len(),
        PropertyValue::Bytes(bytes) => bytes.len(),
    }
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
    }
}

const U32_BYTES: usize = 4;

fn handle_size() -> usize {
    3 * U64_BYTES
}

fn style_parameter_id_size() -> usize {
    U64_BYTES + U64_BYTES + U32_BYTES + U32_BYTES
}

fn style_parameter_value_size(value: &StyleParameterValue) -> Result<usize, ProtocolError> {
    value.validate()?;
    let size = match value {
        StyleParameterValue::Bool(_)
        | StyleParameterValue::Length(StyleParameterLength::Auto)
        | StyleParameterValue::SemanticColor(StyleParameterSemanticColor::TerminalDefault) => 1 + 1,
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
        Mutation::Commit { transaction } => {
            bytes.push(MUTATION_TAG_COMMIT);
            put_u64(bytes, transaction.get());
        }
    }
    Ok(())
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
fn scan_operation(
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

fn require_style_classes_revision(revision: ProtocolRevision) -> Result<(), ProtocolError> {
    if revision.minor() < 3 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 3),
        }
        .into());
    }
    Ok(())
}

fn require_style_parameter_revision(revision: ProtocolRevision) -> Result<(), ProtocolError> {
    if revision.minor() < 2 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 2),
        }
        .into());
    }
    Ok(())
}

fn require_custom_paint_revision(revision: ProtocolRevision) -> Result<(), ProtocolError> {
    if revision.minor() < 4 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 4),
        }
        .into());
    }
    Ok(())
}

fn scan_handle(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    read_handle(bytes, cursor).map(|_| ())
}

fn usize_from_u32(value: u32) -> Result<usize, ProtocolError> {
    usize::try_from(value).map_err(|_| CodecError::LengthOverflow.into())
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

fn scan_style_parameter_value(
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
    }
    Ok(())
}

fn put_style_parameter_id(bytes: &mut Vec<u8>, parameter: StyleParameterId) {
    put_u64(bytes, parameter.program());
    put_u64(bytes, parameter.slot_owner());
    put_u32(bytes, parameter.slot_generation());
    put_u32(bytes, parameter.slot_index());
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

fn put_handle(bytes: &mut Vec<u8>, handle: HostHandle) {
    put_u64(bytes, handle.session().get());
    put_u64(bytes, handle.node().get());
    put_u64(bytes, handle.generation().get());
}

fn read_handle(bytes: &[u8], cursor: &mut usize) -> Result<HostHandle, ProtocolError> {
    let session = SessionId::new(read_u64(bytes, cursor)?)?;
    let node = NodeId::new(read_u64(bytes, cursor)?)?;
    let generation = NodeGeneration::new(read_u64(bytes, cursor)?)?;
    Ok(HostHandle::new(session, node, generation))
}

fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    let text_bytes = text.as_bytes();
    let length = u32::try_from(text_bytes.len()).map_err(|_| CodecError::LengthOverflow)?;
    put_u32(bytes, length);
    bytes.extend_from_slice(text_bytes);
    Ok(())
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

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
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

#[cfg(test)]
mod tests {
    use alloc::vec;

    use super::*;

    fn handle(node: u64, generation: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, crate::MAX_TEXT_BYTES).expect("text")
    }

    fn bytes(value: &[u8]) -> BoundedBytes {
        BoundedBytes::try_from_slice(value, crate::MAX_TEXT_BYTES).expect("bytes")
    }

    fn custom_paint_value() -> CustomPaintNodeValue {
        CustomPaintNodeValue::new(
            text("charts.sparkline"),
            crate::CURRENT_CUSTOM_PAINT_REVISION,
            crate::CustomPaintPayload::Path {
                commands: vec![
                    crate::CustomPaintPathCommand::MoveTo(crate::CustomPaintPoint { x: 0, y: 1 }),
                    crate::CustomPaintPathCommand::LineTo(crate::CustomPaintPoint { x: 3, y: 0 }),
                ],
                fill: crate::CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
            },
            crate::ClipRect::new(0, 0, 4, 2),
            Some(crate::ClipRect::new(0, 0, 4, 2)),
            crate::ClipRect::new(0, 0, 4, 2),
            crate::CustomPaintSemantics {
                role: crate::CustomPaintSemanticRole::Graphic,
                label: text("sparkline"),
                value: Some(text("42")),
                description: None,
            },
            Some(crate::CustomPaintFallback::Cell(crate::CustomPaintCellFallback::Solid {
                color: crate::CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
            })),
        )
        .expect("custom paint value")
    }

    #[test]
    fn first_frame_round_trips() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let text_node = handle(3, 1);
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("ready") },
                Mutation::Append { parent: view, child: text_node },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("valid first frame");

        let encoded = batch.encode().expect("encode");
        assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
    }

    #[test]
    fn second_frame_updates_text_and_callback() {
        let view = handle(2, 1);
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText { handle: view, text: text("updated") },
                Mutation::CallbackToken {
                    handle: view,
                    token: CallbackToken::new(9).expect("callback token"),
                },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ],
        )
        .expect("valid second frame");
        assert_eq!(MutationBatch::decode(&batch.encode().expect("encode")).expect("decode"), batch);
    }

    #[test]
    fn complete_mutation_schema_round_trips_canonical_operations() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let text_node = handle(3, 1);
        let sibling = handle(4, 1);
        let operations = vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            Mutation::CreateText { handle: text_node, parent: view, text: text("hello") },
            Mutation::Append { parent: view, child: text_node },
            Mutation::InsertBefore { parent: view, child: text_node, before: sibling },
            Mutation::Remove { parent: view, child: text_node },
            Mutation::Delete { handle: sibling },
            Mutation::SetProperty {
                handle: view,
                name: text("enabled"),
                value: PropertyValue::Bool(true),
            },
            Mutation::RemoveProperty { handle: view, name: text("enabled") },
            Mutation::SetStyle {
                handle: view,
                name: text("foreground"),
                value: PropertyValue::Integer(0x0000_ff00),
            },
            Mutation::RemoveStyle { handle: view, name: text("foreground") },
            Mutation::InsertText { handle: text_node, offset: 2, text: text("i") },
            Mutation::DeleteText { handle: text_node, offset: 3, length: 1 },
            Mutation::SetProperty {
                handle: view,
                name: text("payload"),
                value: PropertyValue::Bytes(bytes(&[1, 2, 3])),
            },
            Mutation::SetStyle {
                handle: view,
                name: text("label"),
                value: PropertyValue::Text(text("primary")),
            },
            Mutation::Commit { transaction: TransactionId::new(9).expect("transaction") },
        ];
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        let encoded = batch.encode().expect("encode");

        assert_eq!(encoded[0..4], MUTATION_MAGIC);
        assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
    }

    #[test]
    fn custom_paint_attach_replace_and_remove_round_trip() {
        let target = handle(2, 1);
        let value = custom_paint_value();
        let operations = vec![
            Mutation::SetCustomPaint { handle: target, value: Some(value.clone()) },
            Mutation::SetCustomPaint { handle: target, value: Some(value) },
            Mutation::SetCustomPaint { handle: target, value: None },
            Mutation::Commit { transaction: TransactionId::new(9).expect("transaction") },
        ];
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        assert_eq!(MutationBatch::decode(&batch.encode().expect("encode")).expect("decode"), batch);
    }

    #[test]
    fn custom_paint_operations_require_protocol_revision_four() {
        let operation =
            Mutation::SetCustomPaint { handle: handle(2, 1), value: Some(custom_paint_value()) };
        assert!(matches!(
            MutationBatch::new(
                Revision::new(0, 3),
                vec![
                    operation.clone(),
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ]
            ),
            Err(ProtocolError::Revision(_))
        ));
        let mut encoded = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                operation,
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("current batch")
        .encode()
        .expect("current bytes");
        encoded[6..8].copy_from_slice(&3_u16.to_le_bytes());
        assert!(matches!(MutationBatch::decode(&encoded), Err(ProtocolError::Revision(_))));
    }

    #[test]
    fn custom_paint_scanner_rejects_old_revision_before_payload_fields() {
        let mut bytes = vec![MUTATION_TAG_SET_CUSTOM_PAINT];
        bytes.extend_from_slice(&u64::MAX.to_le_bytes());
        let mut cursor = 0;
        assert!(matches!(
            scan_operation(&bytes, &mut cursor, crate::MAX_TEXT_BYTES, Revision::new(0, 3)),
            Err(ProtocolError::Revision(_))
        ));
        assert_eq!(cursor, 1);
    }

    #[test]
    fn style_parameter_update_round_trips_every_typed_value_kind() {
        let parameter = StyleParameterId::new(9, 11, 2, 3).expect("parameter identity");
        let text = |value: &str| {
            BoundedText::try_from_str(value, crate::MAX_STYLE_PARAMETER_VALUE_BYTES)
                .expect("parameter text")
        };
        let bytes = |value: &[u8]| {
            BoundedBytes::try_from_slice(value, crate::MAX_STYLE_PARAMETER_VALUE_BYTES)
                .expect("parameter bytes")
        };
        let values = vec![
            StyleParameterValue::Bool(true),
            StyleParameterValue::Integer(-7),
            StyleParameterValue::FixedPoint { raw: 500, scale: 3 },
            StyleParameterValue::Fraction { numerator: 16, denominator: 9 },
            StyleParameterValue::Length(StyleParameterLength::Auto),
            StyleParameterValue::Length(StyleParameterLength::Fixed(4)),
            StyleParameterValue::Length(StyleParameterLength::Percent(2_500)),
            StyleParameterValue::Length(StyleParameterLength::Flex { grow: 2, shrink: 1 }),
            StyleParameterValue::Color { red: 1, green: 2, blue: 3, alpha: 4 },
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::TerminalDefault),
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Token(text("accent"))),
            StyleParameterValue::Text(text("")),
            StyleParameterValue::Text(text("label")),
            StyleParameterValue::Bytes(bytes(&[1, 2, 3])),
            StyleParameterValue::Enum(text("center")),
        ];
        let operations = values
            .iter()
            .cloned()
            .map(|value| Mutation::SetStyleParameter { parameter, value })
            .chain(core::iter::once(Mutation::Commit {
                transaction: TransactionId::new(1).expect("transaction"),
            }))
            .collect();
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        let encoded = batch.encode().expect("encode");
        assert!(encoded.contains(&MUTATION_TAG_SET_STYLE_PARAMETER));
        assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
    }

    #[test]
    fn style_parameter_empty_text_vector_rejects_empty_enum_and_token() {
        let parameter = StyleParameterId::new(1, 2, 0, 0).expect("parameter identity");
        let empty_text = BoundedText::try_from_str("", crate::MAX_STYLE_PARAMETER_VALUE_BYTES)
            .expect("empty text");
        assert!(StyleParameterValue::Text(empty_text.clone()).validate().is_ok());
        assert_eq!(
            StyleParameterValue::Enum(empty_text.clone()).validate(),
            Err(ProtocolError::Value(crate::ValueError::Empty { kind: crate::ValueKind::Text }))
        );
        assert_eq!(
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Token(
                empty_text.clone()
            ))
            .validate(),
            Err(ProtocolError::Value(crate::ValueError::Empty {
                kind: crate::ValueKind::StyleParameterToken,
            }))
        );
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetStyleParameter {
                    parameter,
                    value: StyleParameterValue::Text(empty_text),
                },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("empty text batch");
        let text_vector = batch.encode().expect("empty text bytes");
        assert_eq!(
            text_vector,
            vec![
                0x53, 0x59, 0x54, 0x4d, 0x00, 0x00, 0x05, 0x00, 0x02, 0x00, 0x11, 0x01, 0x00, 0x00,
                0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00, 0x07, 0x01,
                0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            ]
        );
        assert_eq!(MutationBatch::decode(&text_vector).expect("decode empty text"), batch);

        let value_offset = MUTATION_HEADER_BYTES + 1 + style_parameter_id_size();
        let mut enum_vector = text_vector.clone();
        enum_vector[value_offset] = crate::STYLE_PARAMETER_VALUE_TAG_ENUM;
        assert_eq!(
            MutationBatch::decode(&enum_vector),
            Err(ProtocolError::Value(crate::ValueError::Empty { kind: crate::ValueKind::Text }))
        );
        let mut cursor = 0;
        assert_eq!(
            scan_style_parameter_value(
                &enum_vector[value_offset..value_offset + 5],
                &mut cursor,
                crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
            ),
            Err(ProtocolError::Value(crate::ValueError::Empty { kind: crate::ValueKind::Text }))
        );

        let mut token_vector = text_vector;
        token_vector[value_offset] = crate::STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR;
        token_vector.insert(value_offset + 1, crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN);
        assert_eq!(
            MutationBatch::decode(&token_vector),
            Err(ProtocolError::Value(crate::ValueError::Empty {
                kind: crate::ValueKind::StyleParameterToken,
            }))
        );
        let mut cursor = 0;
        assert_eq!(
            scan_style_parameter_value(
                &token_vector[value_offset..value_offset + 6],
                &mut cursor,
                crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
            ),
            Err(ProtocolError::Value(crate::ValueError::Empty {
                kind: crate::ValueKind::StyleParameterToken,
            }))
        );
    }

    #[test]
    fn style_parameter_operations_require_protocol_revision_two() {
        let operation = Mutation::SetStyleParameter {
            parameter: StyleParameterId::new(9, 11, 2, 3).expect("parameter identity"),
            value: StyleParameterValue::Bool(true),
        };
        let commit = Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") };
        assert!(matches!(
            MutationBatch::new(Revision::new(0, 1), vec![operation.clone(), commit.clone()]),
            Err(ProtocolError::Revision(_))
        ));

        for revision in [Revision::new(0, 2), CURRENT_PROTOCOL_REVISION] {
            let batch = MutationBatch::new(revision, vec![operation.clone(), commit.clone()])
                .expect("compatible style parameter revision");
            assert_eq!(
                MutationBatch::decode(&batch.encode().expect("encode")).expect("decode"),
                batch
            );
        }

        let mut encoded = MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![operation, commit])
            .expect("current batch")
            .encode()
            .expect("current bytes");
        encoded[6..8].copy_from_slice(&1_u16.to_le_bytes());
        assert!(matches!(MutationBatch::decode(&encoded), Err(ProtocolError::Revision(_))));
    }

    #[test]
    fn style_parameter_scanner_rejects_old_revision_before_payload_fields() {
        let mut bytes = vec![MUTATION_TAG_SET_STYLE_PARAMETER];
        bytes.extend_from_slice(&u64::MAX.to_le_bytes());
        let mut cursor = 0;
        assert!(matches!(
            scan_operation(&bytes, &mut cursor, crate::MAX_TEXT_BYTES, Revision::new(0, 1)),
            Err(ProtocolError::Revision(_))
        ));
        assert_eq!(cursor, 1);
    }

    #[test]
    fn invalid_operation_combinations_are_rejected_before_batch_creation() {
        let node = handle(1, 1);
        let commit = Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") };
        for operation in [
            Mutation::Append { parent: node, child: node },
            Mutation::InsertBefore { parent: node, child: node, before: handle(2, 1) },
            Mutation::SetProperty {
                handle: node,
                name: text(""),
                value: PropertyValue::Bool(true),
            },
            Mutation::RemoveStyle { handle: node, name: text("") },
            Mutation::InsertText { handle: node, offset: 0, text: text("") },
            Mutation::DeleteText { handle: node, offset: 0, length: 0 },
        ] {
            let result =
                MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![operation, commit.clone()]);
            assert!(matches!(
                result,
                Err(ProtocolError::Codec(CodecError::InvalidOperation { .. }))
            ));
        }
    }

    #[test]
    fn complete_schema_obeys_aggregate_text_and_record_limits() {
        let node = handle(1, 1);
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetProperty {
                    handle: node,
                    name: text("name"),
                    value: PropertyValue::Text(text("value")),
                },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        let limits = Limits::new(crate::MAX_BATCH_BYTES, 2, 1, 8, 1, 1, 1).expect("limits");
        assert!(matches!(batch.encode_with_limits(limits), Err(ProtocolError::Limit(_))));

        let too_many = (0..3)
            .map(|index| Mutation::Delete { handle: handle(index + 1, 1) })
            .chain(core::iter::once(Mutation::Commit {
                transaction: TransactionId::new(1).expect("transaction"),
            }))
            .collect();
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, too_many).expect("batch");
        let limits = Limits::new(crate::MAX_BATCH_BYTES, 2, 1, 8, 1, 1, 1).expect("limits");
        assert!(matches!(batch.encode_with_limits(limits), Err(ProtocolError::Limit(_))));
    }

    #[test]
    fn malformed_batches_fail_closed() {
        assert_eq!(
            MutationBatch::decode(b"bad"),
            Err(CodecError::Truncated { offset: 0, needed: MUTATION_HEADER_BYTES, remaining: 3 }
                .into())
        );
        let mut bytes = vec![0; MUTATION_HEADER_BYTES];
        bytes[..4].copy_from_slice(&MUTATION_MAGIC);
        assert!(matches!(
            MutationBatch::decode(&bytes),
            Err(ProtocolError::Codec(CodecError::EmptyBatch))
        ));
        bytes[8..10].copy_from_slice(&1_u16.to_le_bytes());
        assert!(matches!(
            MutationBatch::decode(&bytes),
            Err(ProtocolError::Codec(CodecError::Truncated { .. }))
        ));
    }

    #[test]
    fn future_and_major_revisions_are_rejected() {
        let mut bytes = vec![0; MUTATION_HEADER_BYTES];
        bytes[..4].copy_from_slice(&MUTATION_MAGIC);
        bytes[4..6].copy_from_slice(&0_u16.to_le_bytes());
        bytes[6..8].copy_from_slice(&6_u16.to_le_bytes());
        assert!(matches!(MutationBatch::decode(&bytes), Err(ProtocolError::Revision(_))));
        bytes[4..6].copy_from_slice(&1_u16.to_le_bytes());
        bytes[6..8].copy_from_slice(&0_u16.to_le_bytes());
        assert!(matches!(MutationBatch::decode(&bytes), Err(ProtocolError::Revision(_))));
    }

    #[test]
    fn text_limit_is_checked_before_allocation() {
        let root = handle(1, 1);
        let operation =
            Mutation::CreateText { handle: handle(2, 1), parent: root, text: text("too-long") };
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                operation,
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        let limits =
            Limits::new(crate::MAX_BATCH_BYTES, MAX_RECORDS, 64, 2, 1, 1, 1).expect("limits");
        assert!(matches!(batch.encode_with_limits(limits), Err(ProtocolError::Limit(_))));
    }

    #[test]
    fn mutation_codec_rejects_every_truncated_prefix() {
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText { handle: handle(1, 1), text: text("updated") },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ],
        )
        .expect("batch");
        let encoded = batch.encode().expect("encode");

        for end in 0..encoded.len() {
            assert!(MutationBatch::decode(&encoded[..end]).is_err(), "accepted prefix {end}");
        }
    }

    #[test]
    fn mutation_codec_checks_little_endian_fields() {
        let encoded = MutationBatch::new(
            Revision::new(0, 1),
            vec![
                Mutation::CreateRoot { handle: handle(0x0102, 0x0304) },
                Mutation::Commit { transaction: TransactionId::new(0x0506).expect("transaction") },
            ],
        )
        .expect("batch")
        .encode()
        .expect("encode");

        assert_eq!(&encoded[4..10], &[0, 0, 1, 0, 2, 0]);
        assert_eq!(encoded[10], MUTATION_TAG_CREATE_ROOT);
        assert_eq!(&encoded[11..19], &1_u64.to_le_bytes());
        assert_eq!(&encoded[19..27], &0x0102_u64.to_le_bytes());
        assert_eq!(&encoded[27..35], &0x0304_u64.to_le_bytes());
        assert_eq!(encoded[35], MUTATION_TAG_COMMIT);
        assert_eq!(&encoded[36..44], &0x0506_u64.to_le_bytes());
        assert_eq!(MutationBatch::decode(&encoded).expect("decode").operations().len(), 2);
    }

    #[test]
    fn mutation_codec_rejects_unknown_tags_property_kinds_and_lengths() {
        let mut unknown = vec![0; MUTATION_HEADER_BYTES + 1];
        unknown[..MUTATION_MAGIC.len()].copy_from_slice(&MUTATION_MAGIC);
        unknown[4..6].copy_from_slice(&0_u16.to_le_bytes());
        unknown[6..8].copy_from_slice(&1_u16.to_le_bytes());
        unknown[8..10].copy_from_slice(&1_u16.to_le_bytes());
        unknown[10] = 0xff;
        assert!(matches!(
            MutationBatch::decode(&unknown),
            Err(ProtocolError::Codec(CodecError::UnknownOperation { tag: 0xff }))
        ));

        let node = handle(1, 1);
        let mut property = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetProperty {
                    handle: node,
                    name: text("enabled"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch")
        .encode()
        .expect("encode");
        let property_kind = MUTATION_HEADER_BYTES + 1 + handle_size() + U32_BYTES + "enabled".len();
        property[property_kind] = 0xff;
        assert!(matches!(
            MutationBatch::decode(&property),
            Err(ProtocolError::Codec(CodecError::InvalidOperation { .. }))
        ));

        let mut text_batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText { handle: node, parent: node, text: text("bounded") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch")
        .encode()
        .expect("encode");
        let text_length = MUTATION_HEADER_BYTES + 1 + 2 * handle_size();
        text_batch[text_length..text_length + U32_BYTES].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(matches!(
            MutationBatch::decode(&text_batch),
            Err(ProtocolError::Limit(crate::LimitError::Exceeded {
                kind: crate::LimitKind::TextBytes,
                ..
            }))
        ));
    }
}
