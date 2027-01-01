//! Mutation model: wire tags and the operations a batch carries.

use alloc::vec::Vec;

use crate::{BoundedBytes, BoundedText, HostHandle, ProtocolRevision, TransactionId};
#[cfg(feature = "unsent-mutations")]
use crate::{
    CallbackToken, CustomPaintNodeValue, OwnedStyleAuthoring, SessionId, StyleParameterId,
    StyleParameterValue,
};

/// Magic bytes identifying a mutation batch.
pub const MUTATION_MAGIC: [u8; 4] = *b"SYTM";
/// Bytes in the batch header before the first operation.
pub const MUTATION_HEADER_BYTES: usize = 10;
/// Wire tag of the `CreateRoot` mutation.
pub const MUTATION_TAG_CREATE_ROOT: u8 = 1;
/// Wire tag of the `CreateView` mutation.
pub const MUTATION_TAG_CREATE_VIEW: u8 = 2;
/// Wire tag of the `CreateText` mutation.
pub const MUTATION_TAG_CREATE_TEXT: u8 = 3;
/// Wire tag of the `SetText` mutation.
pub const MUTATION_TAG_SET_TEXT: u8 = 4;
/// Wire tag of the `Append` mutation.
pub const MUTATION_TAG_APPEND: u8 = 5;
/// Wire tag of the `CallbackToken` mutation.
pub const MUTATION_TAG_CALLBACK_TOKEN: u8 = 6;
/// Wire tag of the `Commit` mutation.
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
/// Register (or atomically replace) official Tailwind program records.
pub const MUTATION_TAG_REGISTER_PROGRAMS: u8 = 22;
/// Replace one node's attached program set and theme scope.
pub const MUTATION_TAG_ATTACH_PROGRAMS: u8 = 23;
/// Retire unattached registered programs.
pub const MUTATION_TAG_RETIRE_PROGRAMS: u8 = 24;
/// Create or replace one scoped theme variable map.
pub const MUTATION_TAG_SET_THEME_SCOPE: u8 = 25;
/// Remove one leaf theme scope.
pub const MUTATION_TAG_REMOVE_THEME_SCOPE: u8 = 26;
/// Maximum program records or program identities carried by one program operation.
pub const MAX_PROGRAM_OPERATION_ITEMS: usize = 256;
/// Maximum bytes of one encoded program record packet.
pub const MAX_PROGRAM_PACKET_BYTES: usize = 262_144;
/// Maximum variables carried by one theme scope operation.
pub const MAX_THEME_SCOPE_OPERATION_VARIABLES: usize = 1024;
/// Packet magic every program record begins with.
pub const PROGRAM_PACKET_MAGIC: [u8; 4] = *b"SYTP";

pub(super) const U64_BYTES: usize = 8;

/// A typed value carried by a property or style mutation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropertyValue {
    /// A boolean.
    Bool(bool),
    /// A signed integer.
    Integer(i64),
    /// Bounded text.
    Text(BoundedText),
    /// Bounded bytes.
    Bytes(BoundedBytes),
    /// A gradient, or `None` to clear it.
    Gradient(Option<crate::StyleGradientValue>),
    /// A shadow, or `None` to clear it.
    Shadow(Option<crate::StyleShadowValue>),
}

/// Every retained host change is represented by one bounded operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mutation {
    /// Create the root node.
    CreateRoot {
        /// The node.
        handle: HostHandle,
    },
    /// Create a view under a parent.
    CreateView {
        /// The node.
        handle: HostHandle,
        /// The parent node.
        parent: HostHandle,
    },
    /// Create a text node under a parent.
    CreateText {
        /// The node.
        handle: HostHandle,
        /// The parent node.
        parent: HostHandle,
        /// Content of the text node.
        text: BoundedText,
    },
    /// Replace a text node's content.
    SetText {
        /// The node.
        handle: HostHandle,
        /// New content of the text node.
        text: BoundedText,
    },
    /// Append a child to a parent.
    Append {
        /// The parent node.
        parent: HostHandle,
        /// The child node.
        child: HostHandle,
    },
    /// Attach a callback token to a node.
    #[cfg(feature = "unsent-mutations")]
    CallbackToken {
        /// The node.
        handle: HostHandle,
        /// The callback token.
        token: CallbackToken,
    },
    /// Detach a child from its parent.
    Remove {
        /// The parent node.
        parent: HostHandle,
        /// The child node.
        child: HostHandle,
    },
    /// Delete a detached node.
    Delete {
        /// The node.
        handle: HostHandle,
    },
    /// Insert a child before a sibling.
    InsertBefore {
        /// The parent node.
        parent: HostHandle,
        /// The child node.
        child: HostHandle,
        /// The sibling the child goes before.
        before: HostHandle,
    },
    /// Set a node property.
    SetProperty {
        /// The node.
        handle: HostHandle,
        /// Property name.
        name: BoundedText,
        /// The value.
        value: PropertyValue,
    },
    /// Remove a node property.
    RemoveProperty {
        /// The node.
        handle: HostHandle,
        /// Property name.
        name: BoundedText,
    },
    /// Set a node style.
    SetStyle {
        /// The node.
        handle: HostHandle,
        /// Style property name.
        name: BoundedText,
        /// The value.
        value: PropertyValue,
    },
    /// Remove a node style.
    #[cfg(feature = "unsent-mutations")]
    RemoveStyle {
        /// The node.
        handle: HostHandle,
        /// Style property name.
        name: BoundedText,
    },
    /// Insert text into a text node.
    #[cfg(feature = "unsent-mutations")]
    InsertText {
        /// The node.
        handle: HostHandle,
        /// UTF-8 byte offset into the text.
        offset: u32,
        /// Text to insert.
        text: BoundedText,
    },
    /// Delete a range of a text node.
    #[cfg(feature = "unsent-mutations")]
    DeleteText {
        /// The node.
        handle: HostHandle,
        /// UTF-8 byte offset into the text.
        offset: u32,
        /// Bytes to delete.
        length: u32,
    },
    /// Set the value of a registered style parameter.
    #[cfg(feature = "unsent-mutations")]
    SetStyleParameter {
        /// The style parameter.
        parameter: StyleParameterId,
        /// The value.
        value: StyleParameterValue,
    },
    /// Set a node's style classes.
    #[cfg(feature = "unsent-mutations")]
    SetStyleClasses {
        /// The node.
        handle: HostHandle,
        /// The space-separated class source.
        source: BoundedText,
    },
    /// Set or clear a node's custom paint.
    #[cfg(feature = "unsent-mutations")]
    SetCustomPaint {
        /// The node.
        handle: HostHandle,
        /// The value.
        value: Option<CustomPaintNodeValue>,
    },
    /// Set or clear a node's style-authoring source.
    #[cfg(feature = "unsent-mutations")]
    SetStyleAuthoring {
        /// The node.
        handle: HostHandle,
        /// The authoring source, or `None` to clear it.
        source: Option<OwnedStyleAuthoring>,
    },
    /// Register official program record packets; an existing identity is replaced.
    RegisterPrograms {
        /// Encoded program packets.
        packets: Vec<Vec<u8>>,
    },
    /// Replace one node's complete attached program set; empty detaches.
    AttachPrograms {
        /// The node.
        handle: HostHandle,
        /// Program identifiers.
        program_ids: Vec<u32>,
        /// The theme scope the programs attach under.
        theme_scope_id: u32,
    },
    /// Retire registered programs that are not attached.
    RetirePrograms {
        /// Program identifiers.
        program_ids: Vec<u32>,
    },
    /// Create or replace a theme scope (`parent_scope_id` 0 is the session root scope).
    SetThemeScope {
        /// The theme scope.
        scope_id: u32,
        /// The parent theme scope.
        parent_scope_id: u32,
        /// Scope variables as name and value pairs.
        variables: Vec<(BoundedText, BoundedText)>,
    },
    /// Remove a leaf theme scope.
    RemoveThemeScope {
        /// The theme scope.
        scope_id: u32,
    },
    /// Set the session's style-authoring theme.
    #[cfg(feature = "unsent-mutations")]
    SetStyleAuthoringTheme {
        /// The session the theme belongs to.
        session: SessionId,
        /// The authoring source, or `None` to clear it.
        source: Option<OwnedStyleAuthoring>,
        /// Whether this is the light theme.
        light: bool,
        /// Whether the theme is ASCII-only.
        ascii: bool,
    },
    /// End the batch and commit the transaction.
    Commit {
        /// The transaction being committed.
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
    /// The protocol revision.
    #[must_use]
    pub fn revision(&self) -> ProtocolRevision {
        self.revision
    }

    /// The mutations, in order.
    #[must_use]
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
