use alloc::vec::Vec;

use crate::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, HostHandle,
    Limits, MAX_RECORDS, NodeGeneration, NodeId, ProtocolError, ProtocolRevision, Revision,
    SessionId, TransactionId,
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
    pub fn new(
        revision: ProtocolRevision,
        operations: Vec<Mutation>,
    ) -> Result<Self, ProtocolError> {
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        validate_operations(&operations)?;
        Ok(Self { revision, operations })
    }

    pub fn revision(&self) -> ProtocolRevision {
        self.revision
    }

    pub fn operations(&self) -> &[Mutation] {
        &self.operations
    }

    /// Encode the batch with little-endian fixed-width identifiers and bounded text.
    pub fn encode(&self) -> Result<Vec<u8>, ProtocolError> {
        self.encode_with_limits(Limits::default())
    }

    pub fn encode_with_limits(&self, limits: Limits) -> Result<Vec<u8>, ProtocolError> {
        limits.validate_batch(
            MUTATION_HEADER_BYTES,
            self.operations.len(),
            1,
            text_bytes(&self.operations),
        )?;
        let mut bytes = Vec::with_capacity(MUTATION_HEADER_BYTES);
        bytes.extend_from_slice(&MUTATION_MAGIC);
        put_u16(&mut bytes, self.revision.major());
        put_u16(&mut bytes, self.revision.minor());
        let count = u16::try_from(self.operations.len()).map_err(|_| CodecError::LengthOverflow)?;
        put_u16(&mut bytes, count);
        for operation in &self.operations {
            encode_operation(&mut bytes, operation);
            if bytes.len() > limits.max_batch_bytes() as usize {
                return Err(CodecError::LengthOverflow.into());
            }
        }
        Ok(bytes)
    }

    /// Decode a bounded batch without allocating for an untrusted text length.
    pub fn decode(bytes: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_with_limits(bytes, Limits::default())
    }

    pub fn decode_with_limits(bytes: &[u8], limits: Limits) -> Result<Self, ProtocolError> {
        if bytes.len() > limits.max_batch_bytes() as usize {
            return Err(crate::LimitError::Exceeded {
                kind: crate::LimitKind::BatchBytes,
                actual: bytes.len() as u64,
                maximum: limits.max_batch_bytes() as u64,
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
        let mut operations = Vec::with_capacity(count);
        for _ in 0..count {
            operations.push(decode_operation(bytes, &mut cursor, limits.max_text_bytes())?);
        }
        if cursor != bytes.len() {
            return Err(CodecError::TrailingBytes {
                offset: cursor,
                remaining: bytes.len() - cursor,
            }
            .into());
        }
        validate_operations(&operations)?;
        Ok(Self { revision, operations })
    }
}

fn validate_operations(operations: &[Mutation]) -> Result<(), ProtocolError> {
    if operations.is_empty() {
        return Err(CodecError::EmptyBatch.into());
    }
    if operations.len() > MAX_RECORDS as usize {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::Records,
            actual: operations.len() as u64,
            maximum: MAX_RECORDS as u64,
        }
        .into());
    }
    let mut commit_index = None;
    for (index, operation) in operations.iter().enumerate() {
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
        _ => Ok(()),
    }
}

fn text_bytes(operations: &[Mutation]) -> usize {
    operations
        .iter()
        .map(|operation| match operation {
            Mutation::CreateText { text, .. } | Mutation::SetText { text, .. } => text.len(),
            Mutation::SetProperty { name, value, .. } | Mutation::SetStyle { name, value, .. } => {
                name.len() + property_value_bytes(value)
            }
            Mutation::RemoveProperty { name, .. } | Mutation::RemoveStyle { name, .. } => {
                name.len()
            }
            Mutation::InsertText { text, .. } => text.len(),
            _ => 0,
        })
        .sum()
}

fn property_value_bytes(value: &PropertyValue) -> usize {
    match value {
        PropertyValue::Bool(_) | PropertyValue::Integer(_) => 0,
        PropertyValue::Text(text) => text.len(),
        PropertyValue::Bytes(bytes) => bytes.len(),
    }
}

fn encode_operation(bytes: &mut Vec<u8>, operation: &Mutation) {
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
            put_text(bytes, text);
        }
        Mutation::SetText { handle, text } => {
            bytes.push(MUTATION_TAG_SET_TEXT);
            put_handle(bytes, *handle);
            put_text(bytes, text);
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
            put_text(bytes, name);
            put_property_value(bytes, value);
        }
        Mutation::RemoveProperty { handle, name } => {
            bytes.push(MUTATION_TAG_REMOVE_PROPERTY);
            put_handle(bytes, *handle);
            put_text(bytes, name);
        }
        Mutation::SetStyle { handle, name, value } => {
            bytes.push(MUTATION_TAG_SET_STYLE);
            put_handle(bytes, *handle);
            put_text(bytes, name);
            put_property_value(bytes, value);
        }
        Mutation::RemoveStyle { handle, name } => {
            bytes.push(MUTATION_TAG_REMOVE_STYLE);
            put_handle(bytes, *handle);
            put_text(bytes, name);
        }
        Mutation::InsertText { handle, offset, text } => {
            bytes.push(MUTATION_TAG_INSERT_TEXT);
            put_handle(bytes, *handle);
            put_u32(bytes, *offset);
            put_text(bytes, text);
        }
        Mutation::DeleteText { handle, offset, length } => {
            bytes.push(MUTATION_TAG_DELETE_TEXT);
            put_handle(bytes, *handle);
            put_u32(bytes, *offset);
            put_u32(bytes, *length);
        }
        Mutation::Commit { transaction } => {
            bytes.push(MUTATION_TAG_COMMIT);
            put_u64(bytes, transaction.get());
        }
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
        MUTATION_TAG_COMMIT => {
            Ok(Mutation::Commit { transaction: TransactionId::new(read_u64(bytes, cursor)?)? })
        }
        _ => Err(CodecError::UnknownOperation { tag }.into()),
    }
}

fn put_property_value(bytes: &mut Vec<u8>, value: &PropertyValue) {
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
            put_text(bytes, value);
        }
        PropertyValue::Bytes(value) => {
            bytes.push(3);
            put_u32(bytes, value.len() as u32);
            bytes.extend_from_slice(value.as_bytes());
        }
    }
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

fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) {
    let text_bytes = text.as_bytes();
    put_u32(bytes, text_bytes.len() as u32);
    bytes.extend_from_slice(text_bytes);
}

fn read_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<BoundedText, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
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
                value: PropertyValue::Integer(0x00ff00),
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
        bytes[6..8].copy_from_slice(&2_u16.to_le_bytes());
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
}
