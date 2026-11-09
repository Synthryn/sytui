use alloc::vec::Vec;

use crate::{
    BoundedBytes, BoundedText, CallbackToken, CustomPaintNodeValue, HostHandle,
    OwnedStyleAuthoring, ProtocolRevision, SessionId, StyleParameterId, StyleParameterValue,
    TransactionId,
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
/// Replace or remove original node styling for native compilation.
pub const MUTATION_TAG_SET_STYLE_AUTHORING: u8 = 20;
/// Replace or remove the owning session's original authoring theme.
pub const MUTATION_TAG_SET_STYLE_AUTHORING_THEME: u8 = 21;

pub(super) const U64_BYTES: usize = 8;

/// A typed value carried by a property or style mutation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropertyValue {
    Bool(bool),
    Integer(i64),
    Text(BoundedText),
    Bytes(BoundedBytes),
    Gradient(Option<crate::StyleGradientValue>),
    Shadow(Option<crate::StyleShadowValue>),
}

/// Every retained host change is represented by one bounded operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mutation {
    CreateRoot {
        handle: HostHandle,
    },
    CreateView {
        handle: HostHandle,
        parent: HostHandle,
    },
    CreateText {
        handle: HostHandle,
        parent: HostHandle,
        text: BoundedText,
    },
    SetText {
        handle: HostHandle,
        text: BoundedText,
    },
    Append {
        parent: HostHandle,
        child: HostHandle,
    },
    CallbackToken {
        handle: HostHandle,
        token: CallbackToken,
    },
    Remove {
        parent: HostHandle,
        child: HostHandle,
    },
    Delete {
        handle: HostHandle,
    },
    InsertBefore {
        parent: HostHandle,
        child: HostHandle,
        before: HostHandle,
    },
    SetProperty {
        handle: HostHandle,
        name: BoundedText,
        value: PropertyValue,
    },
    RemoveProperty {
        handle: HostHandle,
        name: BoundedText,
    },
    SetStyle {
        handle: HostHandle,
        name: BoundedText,
        value: PropertyValue,
    },
    RemoveStyle {
        handle: HostHandle,
        name: BoundedText,
    },
    InsertText {
        handle: HostHandle,
        offset: u32,
        text: BoundedText,
    },
    DeleteText {
        handle: HostHandle,
        offset: u32,
        length: u32,
    },
    SetStyleParameter {
        parameter: StyleParameterId,
        value: StyleParameterValue,
    },
    SetStyleClasses {
        handle: HostHandle,
        source: BoundedText,
    },
    SetCustomPaint {
        handle: HostHandle,
        value: Option<CustomPaintNodeValue>,
    },
    SetStyleAuthoring {
        handle: HostHandle,
        source: Option<OwnedStyleAuthoring>,
    },
    SetStyleAuthoringTheme {
        session: SessionId,
        source: Option<OwnedStyleAuthoring>,
        light: bool,
        ascii: bool,
    },
    Commit {
        transaction: TransactionId,
    },
}

/// A revisioned, atomic mutation batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MutationBatch {
    pub(super) revision: ProtocolRevision,
    pub(super) operations: Vec<Mutation>,
}

impl MutationBatch {
    pub fn revision(&self) -> ProtocolRevision {
        self.revision
    }

    pub fn operations(&self) -> &[Mutation] {
        &self.operations
    }

    /// Join independently validated batches into an in-memory logical commit.
    /// Encoding still enforces wire bounds; callers must bound aggregate residency.
    ///
    /// # Errors
    /// Rejects empty input or batches carrying different transactions or revisions.
    pub fn join(batches: Vec<Self>) -> Result<Self, crate::ProtocolError> {
        let mut batches = batches.into_iter();
        let mut joined = batches.next().ok_or(crate::CodecError::EmptyBatch)?;
        let commit = joined.operations.pop().ok_or(crate::CodecError::CommitMissing)?;
        for batch in batches {
            if batch.revision != joined.revision || batch.operations.last() != Some(&commit) {
                return Err(
                    crate::CodecError::MultipleCommits { index: joined.operations.len() }.into()
                );
            }
            let mut operations = batch.operations;
            operations.pop();
            joined.operations.extend(operations);
        }
        joined.operations.push(commit);
        Ok(joined)
    }
}
