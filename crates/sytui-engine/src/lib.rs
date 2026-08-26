//! Framework-neutral retained UI engine entry surface.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, CallbackToken, HostHandle, Limits, Mutation, MutationBatch, NodeId,
    PropertyValue, ProtocolError, SessionId,
};

mod handles;
mod render;
pub use handles::HandleArena;
pub use render::AnsiFrame;

/// Result type returned by engine operations.
pub type EngineResult<T> = Result<T, EngineError>;

/// Classification for an engine operation failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EngineErrorKind {
    /// The requested operation contains invalid input.
    InvalidInput,
    /// The operation is not valid for the current engine state.
    InvalidState,
    /// The requested operation is not available.
    Unsupported,
    /// The operation failed for an otherwise unspecified internal reason.
    Internal,
}

/// Structured error returned by the engine boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EngineError {
    kind: EngineErrorKind,
    message: String,
}

impl EngineError {
    /// Creates an error with the supplied classification and message.
    pub fn new(kind: EngineErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Creates an invalid-input error.
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::InvalidInput, message)
    }

    /// Creates an invalid-state error.
    pub fn invalid_state(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::InvalidState, message)
    }

    /// Creates an unsupported-operation error.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::Unsupported, message)
    }

    /// Creates an internal error.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::Internal, message)
    }

    /// Returns the classification of this error.
    pub const fn kind(&self) -> EngineErrorKind {
        self.kind
    }

    /// Returns the human-readable error message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for EngineError {}

/// The type of a retained node in the minimal slice tree.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NodeKind {
    /// A root created by [`Mutation::CreateRoot`].
    Root,
    /// A container created by [`Mutation::CreateView`].
    View,
    /// A text-bearing node created by [`Mutation::CreateText`].
    Text,
}

/// An immutable view of one retained node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NodeSnapshot {
    handle: HostHandle,
    kind: NodeKind,
    parent: Option<HostHandle>,
    children: Vec<HostHandle>,
    text: Option<String>,
    callback: Option<CallbackToken>,
    properties: BTreeMap<String, PropertyValue>,
    styles: BTreeMap<String, PropertyValue>,
}

impl NodeSnapshot {
    /// Returns the node's generation-checked host handle.
    pub const fn handle(&self) -> HostHandle {
        self.handle
    }

    /// Returns the node kind.
    pub const fn kind(&self) -> NodeKind {
        self.kind
    }

    /// Returns the parent handle, or `None` for a top-level retained node.
    pub const fn parent(&self) -> Option<HostHandle> {
        self.parent
    }

    /// Returns children in deterministic retained order.
    pub fn children(&self) -> &[HostHandle] {
        &self.children
    }

    /// Returns the optional text property.
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }

    /// Returns the optional callback token.
    pub const fn callback_token(&self) -> Option<CallbackToken> {
        self.callback
    }

    /// Returns the retained typed host properties in deterministic key order.
    pub fn properties(&self) -> &BTreeMap<String, PropertyValue> {
        &self.properties
    }

    /// Returns the retained typed style values in deterministic key order.
    pub fn styles(&self) -> &BTreeMap<String, PropertyValue> {
        &self.styles
    }
}

/// Opaque retained engine state.
#[derive(Clone, Debug, Default)]
pub struct Engine {
    state: EngineState,
}

impl Engine {
    /// Creates an empty engine with the protocol's default bounds.
    pub fn new() -> Self {
        Self::with_limits(Limits::default())
    }

    /// Creates an empty engine with explicit retained-tree bounds.
    pub fn with_limits(limits: Limits) -> Self {
        Self { state: EngineState::new(limits) }
    }

    /// Applies a validated mutation batch atomically.
    ///
    /// A failed operation is applied only to a cloned candidate state. The
    /// current tree, session, and committed transaction therefore remain
    /// unchanged when validation fails.
    pub fn apply_batch(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        let mut candidate = self.state.clone();
        candidate.apply_batch(batch)?;
        self.state = candidate;
        Ok(())
    }

    /// Alias for [`Self::apply_batch`].
    pub fn apply(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        self.apply_batch(batch)
    }

    /// Returns whether the engine has no retained nodes.
    pub fn is_empty(&self) -> bool {
        self.state.nodes.is_empty()
    }

    /// Returns the number of retained nodes.
    pub fn node_count(&self) -> usize {
        self.state.nodes.len()
    }

    /// Returns the session currently owning this tree.
    pub const fn session(&self) -> Option<SessionId> {
        self.state.session
    }

    /// Returns the most recently accepted transaction, if any.
    pub const fn last_transaction(&self) -> Option<sytui_protocol::TransactionId> {
        self.state.last_transaction
    }

    /// Returns root handles in retained creation order.
    pub fn roots(&self) -> Vec<HostHandle> {
        self.state
            .roots
            .iter()
            .filter_map(|id| self.state.nodes.get(id).map(|node| node.handle))
            .collect()
    }

    /// Returns an immutable snapshot for a current-generation handle.
    pub fn node(&self, handle: HostHandle) -> EngineResult<NodeSnapshot> {
        let id = self.state.require_handle(handle)?;
        self.state.snapshot(id)
    }

    /// Render retained text nodes into a bounded fixed-column ANSI frame.
    pub fn render_ansi(&self, columns: u16) -> EngineResult<AnsiFrame> {
        render::render(&self.state, columns)
    }
}

#[derive(Clone, Debug)]
struct EngineState {
    limits: Limits,
    session: Option<SessionId>,
    handles: Option<HandleArena>,
    nodes: BTreeMap<NodeId, RetainedNode>,
    roots: Vec<NodeId>,
    detached: BTreeSet<NodeId>,
    last_transaction: Option<sytui_protocol::TransactionId>,
}

impl Default for EngineState {
    fn default() -> Self {
        Self::new(Limits::default())
    }
}

impl EngineState {
    fn new(limits: Limits) -> Self {
        Self {
            limits,
            session: None,
            handles: None,
            nodes: BTreeMap::new(),
            roots: Vec::new(),
            detached: BTreeSet::new(),
            last_transaction: None,
        }
    }

    fn apply_batch(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        CURRENT_PROTOCOL_REVISION.require_compatible(batch.revision()).map_err(protocol_error)?;
        let operations = batch.operations();
        if operations.is_empty() {
            return Err(EngineError::invalid_input("mutation batch must not be empty"));
        }

        let mut commit = None;
        for (index, operation) in operations.iter().enumerate() {
            if matches!(operation, Mutation::Commit { .. }) {
                if index + 1 != operations.len() || commit.is_some() {
                    return Err(EngineError::invalid_input(
                        "mutation commit must occur exactly once and be last",
                    ));
                }
                if let Mutation::Commit { transaction } = operation {
                    commit = Some(*transaction);
                }
                continue;
            }
            if commit.is_some() {
                return Err(EngineError::invalid_input("mutation occurs after commit"));
            }
            self.apply_operation(operation)?;
        }

        let Some(transaction) = commit else {
            return Err(EngineError::invalid_input("mutation batch is missing commit"));
        };
        self.last_transaction = Some(transaction);
        self.validate_invariants()
    }

    fn apply_operation(&mut self, operation: &Mutation) -> EngineResult<()> {
        match operation {
            Mutation::CreateRoot { handle } => self.create_root(*handle),
            Mutation::CreateView { handle, parent } => {
                self.create_child(*handle, *parent, NodeKind::View, None)
            }
            Mutation::CreateText { handle, parent, text } => {
                self.create_child(*handle, *parent, NodeKind::Text, Some(text.as_str()))
            }
            Mutation::SetText { handle, text } => self.set_text(*handle, text.as_str()),
            Mutation::Append { parent, child } => self.append(*parent, *child),
            Mutation::CallbackToken { handle, token } => self.set_callback(*handle, *token),
            Mutation::Remove { parent, child } => self.remove(*parent, *child),
            Mutation::Delete { handle } => self.delete(*handle),
            Mutation::InsertBefore { parent, child, before } => {
                self.insert_before(*parent, *child, *before)
            }
            Mutation::SetProperty { handle, name, value } => {
                self.set_property(*handle, name.as_str(), value)
            }
            Mutation::RemoveProperty { handle, name } => {
                self.remove_property(*handle, name.as_str())
            }
            Mutation::SetStyle { handle, name, value } => {
                self.set_style(*handle, name.as_str(), value)
            }
            Mutation::RemoveStyle { handle, name } => self.remove_style(*handle, name.as_str()),
            Mutation::InsertText { handle, offset, text } => {
                self.insert_text(*handle, *offset, text.as_str())
            }
            Mutation::DeleteText { handle, offset, length } => {
                self.delete_text(*handle, *offset, *length)
            }
            Mutation::Commit { .. } => {
                Err(EngineError::invalid_input("commit is not an apply operation"))
            }
        }
    }

    fn create_root(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.check_or_set_session(handle.session())?;
        self.ensure_capacity()?;
        if self.nodes.contains_key(&handle.node()) {
            return Err(EngineError::invalid_state("retained node already exists"));
        }
        self.admit_new_handle(handle)?;
        self.nodes.insert(handle.node(), RetainedNode::new(handle, NodeKind::Root, None));
        self.roots.push(handle.node());
        Ok(())
    }

    fn create_child(
        &mut self,
        handle: HostHandle,
        parent: HostHandle,
        kind: NodeKind,
        text: Option<&str>,
    ) -> EngineResult<()> {
        self.check_or_set_session(handle.session())?;
        self.check_session(parent)?;
        if self.nodes.contains_key(&handle.node()) {
            return Err(EngineError::invalid_state("retained node already exists"));
        }
        let parent_id = self.require_handle(parent)?;
        self.ensure_container(parent_id)?;
        let parent_depth = self.depth(parent_id)?;
        if parent_depth >= usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
        }
        self.ensure_capacity()?;
        if let Some(text) = text {
            self.ensure_text_limit(text)?;
        }
        self.admit_new_handle(handle)?;

        let mut node = RetainedNode::new(handle, kind, text.map(str::to_owned));
        node.parent = Some(parent_id);
        self.nodes.insert(handle.node(), node);
        self.nodes
            .get_mut(&parent.node())
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .push(handle.node());
        Ok(())
    }

    fn set_text(&mut self, handle: HostHandle, text: &str) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        self.nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .text = Some(text.to_owned());
        Ok(())
    }

    fn set_callback(&mut self, handle: HostHandle, callback: CallbackToken) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .callback = Some(callback);
        Ok(())
    }

    fn append(&mut self, parent: HostHandle, child: HostHandle) -> EngineResult<()> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        if parent_id == child_id {
            return Err(EngineError::invalid_state("retained tree cannot contain a self-child"));
        }
        self.ensure_container(parent_id)?;
        if self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .kind
            == NodeKind::Root
        {
            return Err(EngineError::invalid_state("a root cannot be appended"));
        }
        self.ensure_not_descendant(parent_id, child_id)?;
        self.ensure_reparent_depth(parent_id, child_id)?;

        let old_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if let Some(old_parent) = old_parent {
            self.nodes
                .get_mut(&old_parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|id| *id != child_id);
        } else {
            self.detached.remove(&child_id);
        }
        self.nodes
            .get_mut(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = Some(parent_id);
        self.nodes
            .get_mut(&parent_id)
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .push(child_id);
        Ok(())
    }

    fn remove(&mut self, parent: HostHandle, child: HostHandle) -> EngineResult<()> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        self.ensure_container(parent_id)?;
        if parent_id == child_id {
            return Err(EngineError::invalid_state("retained tree cannot contain a self-child"));
        }
        let child_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if child_parent != Some(parent_id) {
            return Err(EngineError::invalid_state("retained child is not attached to parent"));
        }
        self.nodes
            .get_mut(&parent_id)
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .retain(|id| *id != child_id);
        self.nodes
            .get_mut(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = None;
        self.detached.insert(child_id);
        Ok(())
    }

    fn delete(&mut self, handle: HostHandle) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        let parent = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .parent;
        if let Some(parent) = parent {
            self.nodes
                .get_mut(&parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|child| *child != id);
        }
        self.roots.retain(|root| *root != id);
        self.detached.remove(&id);
        let mut subtree = Vec::new();
        self.collect_subtree(id, &mut subtree)?;
        for child in subtree.iter().rev() {
            let node = self
                .nodes
                .remove(child)
                .ok_or_else(|| EngineError::internal("retained subtree node disappeared"))?;
            self.handles
                .as_mut()
                .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
                .release(node.handle)?;
        }
        Ok(())
    }

    fn collect_subtree(&self, id: NodeId, output: &mut Vec<NodeId>) -> EngineResult<()> {
        output.push(id);
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        for child in &node.children {
            self.collect_subtree(*child, output)?;
        }
        Ok(())
    }

    fn insert_before(
        &mut self,
        parent: HostHandle,
        child: HostHandle,
        before: HostHandle,
    ) -> EngineResult<()> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        let before_id = self.require_handle(before)?;
        self.ensure_container(parent_id)?;
        if parent_id == child_id || parent_id == before_id || child_id == before_id {
            return Err(EngineError::invalid_state("insert-before handles must be distinct"));
        }
        if self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .kind
            == NodeKind::Root
        {
            return Err(EngineError::invalid_state("a root cannot be inserted as a child"));
        }
        self.ensure_not_descendant(parent_id, child_id)?;
        self.ensure_reparent_depth(parent_id, child_id)?;
        let before_parent = self
            .nodes
            .get(&before_id)
            .ok_or_else(|| EngineError::internal("validated before node disappeared"))?
            .parent;
        if before_parent != Some(parent_id) {
            return Err(EngineError::invalid_state("before node is not attached to parent"));
        }
        let old_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if let Some(old_parent) = old_parent {
            self.nodes
                .get_mut(&old_parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|id| *id != child_id);
        } else {
            self.detached.remove(&child_id);
        }
        let before_index = self
            .nodes
            .get(&parent_id)
            .and_then(|node| node.children.iter().position(|id| *id == before_id))
            .ok_or_else(|| EngineError::internal("before node disappeared from parent"))?;
        self.nodes
            .get_mut(&parent_id)
            .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
            .children
            .insert(before_index, child_id);
        self.nodes
            .get_mut(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = Some(parent_id);
        Ok(())
    }

    fn set_property(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        self.nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .properties
            .insert(name.to_owned(), value.clone());
        Ok(())
    }

    fn remove_property(&mut self, handle: HostHandle, name: &str) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .properties
            .remove(name);
        Ok(())
    }

    fn set_style(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        self.nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .styles
            .insert(name.to_owned(), value.clone());
        Ok(())
    }

    fn remove_style(&mut self, handle: HostHandle, name: &str) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .styles
            .remove(name);
        Ok(())
    }

    fn ensure_property_limit(&self, name: &str, value: &PropertyValue) -> EngineResult<()> {
        let value_bytes = match value {
            PropertyValue::Bool(_) | PropertyValue::Integer(_) => 0,
            PropertyValue::Text(text) => text.len(),
            PropertyValue::Bytes(bytes) => bytes.len(),
        };
        let total = name
            .len()
            .checked_add(value_bytes)
            .ok_or_else(|| EngineError::invalid_input("retained property size overflow"))?;
        if total > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained property limit exceeded"));
        }
        Ok(())
    }

    fn insert_text(&mut self, handle: HostHandle, offset: u32, text: &str) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let offset = usize::try_from(offset).unwrap_or(usize::MAX);
        if offset > current.len() || !current.is_char_boundary(offset) {
            return Err(EngineError::invalid_input(
                "text insertion offset is not a UTF-8 boundary",
            ));
        }
        if current.len().saturating_add(text.len())
            > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX)
        {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        current.insert_str(offset, text);
        Ok(())
    }

    fn delete_text(&mut self, handle: HostHandle, offset: u32, length: u32) -> EngineResult<()> {
        let id = self.require_handle(handle)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let start = usize::try_from(offset).unwrap_or(usize::MAX);
        let end = start.saturating_add(usize::try_from(length).unwrap_or(usize::MAX));
        if start >= end
            || end > current.len()
            || !current.is_char_boundary(start)
            || !current.is_char_boundary(end)
        {
            return Err(EngineError::invalid_input("text deletion range is not a UTF-8 boundary"));
        }
        current.replace_range(start..end, "");
        Ok(())
    }

    fn ensure_capacity(&self) -> EngineResult<()> {
        if self.nodes.len() >= usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_state("retained tree node limit exceeded"));
        }
        Ok(())
    }

    fn ensure_text_limit(&self, text: &str) -> EngineResult<()> {
        if text.len() > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        Ok(())
    }

    fn check_or_set_session(&mut self, session: SessionId) -> EngineResult<()> {
        if let Some(current) = self.session {
            if current != session {
                return Err(EngineError::invalid_state("mutation belongs to another session"));
            }
        } else {
            self.session = Some(session);
            self.handles = Some(HandleArena::new(session));
        }
        Ok(())
    }

    fn check_session(&self, handle: HostHandle) -> EngineResult<()> {
        match self.session {
            Some(session) if session != handle.session() => {
                Err(EngineError::invalid_state("mutation belongs to another session"))
            }
            None => Err(EngineError::invalid_state("retained tree has no session")),
            Some(_) => Ok(()),
        }
    }

    fn require_handle(&self, handle: HostHandle) -> EngineResult<NodeId> {
        self.check_session(handle)?;
        let node = self
            .nodes
            .get(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("retained node does not exist"))?;
        if node.handle.generation() != handle.generation() {
            return Err(EngineError::invalid_state("retained node generation is stale"));
        }
        self.handles
            .as_ref()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .validate(handle)?;
        Ok(handle.node())
    }

    fn admit_new_handle(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .register(handle)
    }

    fn ensure_container(&self, id: NodeId) -> EngineResult<()> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.kind == NodeKind::Text {
            return Err(EngineError::invalid_state("text nodes cannot contain children"));
        }
        Ok(())
    }

    fn depth(&self, id: NodeId) -> EngineResult<usize> {
        let mut depth = 1_usize;
        let mut current = id;
        while let Some(parent) = self
            .nodes
            .get(&current)
            .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
            .parent
        {
            depth = depth.saturating_add(1);
            if depth > usize::from(self.limits.max_nesting_depth()) {
                return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
            }
            current = parent;
        }
        Ok(depth)
    }

    fn ensure_not_descendant(&self, parent: NodeId, child: NodeId) -> EngineResult<()> {
        let mut current = Some(parent);
        while let Some(id) = current {
            if id == child {
                return Err(EngineError::invalid_state(
                    "retained tree append would create a cycle",
                ));
            }
            current = self
                .nodes
                .get(&id)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .parent;
        }
        Ok(())
    }

    fn ensure_reparent_depth(&self, parent: NodeId, child: NodeId) -> EngineResult<()> {
        let parent_depth = self.depth(parent)?;
        let child_height = self.subtree_height(child)?;
        if parent_depth.saturating_add(child_height) > usize::from(self.limits.max_nesting_depth())
        {
            return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
        }
        Ok(())
    }

    fn subtree_height(&self, id: NodeId) -> EngineResult<usize> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        let child_height = node
            .children
            .iter()
            .map(|child| self.subtree_height(*child))
            .collect::<EngineResult<Vec<_>>>()?
            .into_iter()
            .max()
            .unwrap_or(0);
        Ok(child_height.saturating_add(1))
    }

    fn snapshot(&self, id: NodeId) -> EngineResult<NodeSnapshot> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let parent = match node.parent {
            Some(parent) => Some(
                self.nodes
                    .get(&parent)
                    .map(|parent_node| parent_node.handle)
                    .ok_or_else(|| EngineError::internal("retained parent disappeared"))?,
            ),
            None => None,
        };
        let children = node
            .children
            .iter()
            .map(|child| {
                self.nodes
                    .get(child)
                    .map(|child_node| child_node.handle)
                    .ok_or_else(|| EngineError::internal("retained child disappeared"))
            })
            .collect::<EngineResult<Vec<_>>>()?;
        Ok(NodeSnapshot {
            handle: node.handle,
            kind: node.kind,
            parent,
            children,
            text: node.text.clone(),
            callback: node.callback,
            properties: node.properties.clone(),
            styles: node.styles.clone(),
        })
    }

    fn validate_invariants(&self) -> EngineResult<()> {
        let mut reachable = BTreeMap::new();
        for root in &self.roots {
            let root_node = self
                .nodes
                .get(root)
                .ok_or_else(|| EngineError::internal("retained root disappeared"))?;
            if root_node.parent.is_some() || root_node.kind != NodeKind::Root {
                return Err(EngineError::internal("retained root invariant is broken"));
            }
            self.walk_reachable(*root, &mut reachable)?;
            self.validate_depth(*root, 1)?;
        }
        for detached in &self.detached {
            let detached_node = self
                .nodes
                .get(detached)
                .ok_or_else(|| EngineError::internal("retained detached node disappeared"))?;
            if detached_node.parent.is_some() || detached_node.kind == NodeKind::Root {
                return Err(EngineError::internal("retained detached invariant is broken"));
            }
            self.walk_reachable(*detached, &mut reachable)?;
            self.validate_depth(*detached, 1)?;
        }
        if self.nodes.values().any(|node| {
            node.parent.is_none()
                && !self.roots.contains(&node.handle.node())
                && !self.detached.contains(&node.handle.node())
        }) {
            return Err(EngineError::internal("retained top-level node is not indexed"));
        }
        if reachable.len() != self.nodes.len() {
            return Err(EngineError::internal("retained tree contains an unreachable node"));
        }
        Ok(())
    }

    fn walk_reachable(&self, id: NodeId, reachable: &mut BTreeMap<NodeId, ()>) -> EngineResult<()> {
        if reachable.insert(id, ()).is_some() {
            return Err(EngineError::internal("retained tree contains a cycle or duplicate child"));
        }
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained child disappeared"))?;
        if node.kind == NodeKind::Text && !node.children.is_empty() {
            return Err(EngineError::internal("text node has retained children"));
        }
        for child in &node.children {
            let child_node = self
                .nodes
                .get(child)
                .ok_or_else(|| EngineError::internal("retained child disappeared"))?;
            if child_node.parent != Some(id) {
                return Err(EngineError::internal("retained parent link is broken"));
            }
            self.walk_reachable(*child, reachable)?;
        }
        Ok(())
    }

    fn validate_depth(&self, id: NodeId, depth: usize) -> EngineResult<()> {
        if depth > usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::internal("retained tree nesting depth exceeded"));
        }
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        for child in &node.children {
            self.validate_depth(*child, depth.saturating_add(1))?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
struct RetainedNode {
    handle: HostHandle,
    kind: NodeKind,
    parent: Option<NodeId>,
    children: Vec<NodeId>,
    text: Option<String>,
    callback: Option<CallbackToken>,
    properties: BTreeMap<String, PropertyValue>,
    styles: BTreeMap<String, PropertyValue>,
}

impl RetainedNode {
    fn new(handle: HostHandle, kind: NodeKind, text: Option<String>) -> Self {
        Self {
            handle,
            kind,
            parent: None,
            children: Vec::new(),
            text,
            callback: None,
            properties: BTreeMap::new(),
            styles: BTreeMap::new(),
        }
    }
}

fn protocol_error(error: sytui_protocol::RevisionError) -> EngineError {
    EngineError::invalid_input(ProtocolError::from(error).to_string())
}

#[cfg(test)]
mod tests {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, Limits, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    use super::{Engine, EngineErrorKind, NodeKind};

    fn handle(node: u64, generation: u64) -> sytui_protocol::HostHandle {
        sytui_protocol::HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }

    fn batch(operations: Vec<Mutation>) -> MutationBatch {
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
    }

    #[test]
    fn first_frame_builds_one_ordered_tree() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let text_node = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("ready") },
                Mutation::Append { parent: view, child: text_node },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("first frame applies");

        assert_eq!(engine.node_count(), 3);
        assert_eq!(engine.roots(), vec![root]);
        let root_snapshot = engine.node(root).expect("root snapshot");
        assert_eq!(root_snapshot.kind(), NodeKind::Root);
        assert_eq!(root_snapshot.children(), &[view]);
        let view_snapshot = engine.node(view).expect("view snapshot");
        assert_eq!(view_snapshot.children(), &[text_node]);
        assert_eq!(engine.node(text_node).expect("text snapshot").text(), Some("ready"));
    }

    #[test]
    fn multiple_roots_and_typed_storage_are_deterministic() {
        let first = handle(1, 1);
        let second = handle(2, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: first },
                Mutation::CreateRoot { handle: second },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("multiple roots apply");

        assert_eq!(engine.roots(), vec![first, second]);
        let snapshot = engine.node(first).expect("root snapshot");
        assert!(snapshot.properties().is_empty());
        assert!(snapshot.styles().is_empty());
    }

    #[test]
    fn second_frame_updates_text_and_callback() {
        let view = handle(2, 1);
        let root = handle(1, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("first frame applies");
        engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: view, text: text("updated") },
                Mutation::CallbackToken {
                    handle: view,
                    token: CallbackToken::new(9).expect("callback"),
                },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("second frame applies");

        let snapshot = engine.node(view).expect("view snapshot");
        assert_eq!(snapshot.text(), Some("updated"));
        assert_eq!(snapshot.callback_token().map(CallbackToken::get), Some(9));
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(2));
    }

    #[test]
    fn stale_and_cross_session_handles_are_rejected() {
        let root = handle(1, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("root applies");

        let stale = handle(1, 2);
        let error = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: stale, text: text("stale") },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("stale generation must fail");
        assert_eq!(error.kind(), EngineErrorKind::InvalidState);
        assert!(error.message().contains("generation"));

        let foreign = sytui_protocol::HostHandle::new(
            SessionId::new(2).expect("session"),
            NodeId::new(1).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        let error = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: foreign, text: text("foreign") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("cross-session handle must fail");
        assert!(error.message().contains("another session"));
    }

    #[test]
    fn cycle_and_failed_batch_leave_state_unchanged() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let child = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateView { handle: child, parent: view },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");
        let before = engine.node(view).expect("view snapshot");
        let before_count = engine.node_count();

        let cycle = engine
            .apply_batch(&batch(vec![
                Mutation::Append { parent: child, child: view },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("cycle must fail");
        assert!(cycle.message().contains("cycle"));
        assert_eq!(engine.node(view).expect("view snapshot"), before);

        let rollback = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: view, text: text("temporary") },
                Mutation::SetText { handle: handle(99, 1), text: text("fail") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("missing node must roll back");
        assert!(rollback.message().contains("does not exist"));
        assert_eq!(engine.node_count(), before_count);
        assert_eq!(engine.node(view).expect("view snapshot"), before);
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));
    }

    #[test]
    fn limits_bound_nodes_depth_and_text_without_partial_state() {
        let limits = Limits::new(1024, 2, 2, 3, 1024, 1024, 1).expect("limits");
        let root = handle(1, 1);
        let view = handle(2, 1);
        let mut engine = Engine::with_limits(limits);
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("bounded first frame applies");

        let too_deep = engine
            .apply_batch(&batch(vec![
                Mutation::CreateText { handle: handle(3, 1), parent: view, text: text("ok") },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("node limit must reject a third node");
        assert!(too_deep.message().contains("nesting depth"));
        assert_eq!(engine.node_count(), 2);

        let too_long = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: view, text: text("long") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("text limit must reject oversized text");
        assert!(too_long.message().contains("text limit"));
        assert_eq!(engine.node(view).expect("view snapshot").text(), None);

        let node_limited = Limits::new(1024, 2, 3, 3, 1024, 1024, 1).expect("limits");
        let mut node_engine = Engine::with_limits(node_limited);
        node_engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::Commit { transaction: TransactionId::new(4).expect("transaction") },
            ]))
            .expect("node-limited first frame applies");
        let too_many = node_engine
            .apply_batch(&batch(vec![
                Mutation::CreateText { handle: handle(3, 1), parent: view, text: text("ok") },
                Mutation::Commit { transaction: TransactionId::new(5).expect("transaction") },
            ]))
            .expect_err("node limit must reject a third node");
        assert!(too_many.message().contains("node limit"));
        assert_eq!(node_engine.node_count(), 2);

        let property_limits = Limits::new(1024, 8, 3, 8, 1024, 1024, 1).expect("limits");
        let mut property_engine = Engine::with_limits(property_limits);
        property_engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::Commit { transaction: TransactionId::new(6).expect("transaction") },
            ]))
            .expect("property root applies");
        let property_error = property_engine
            .apply_batch(&batch(vec![
                Mutation::SetProperty {
                    handle: root,
                    name: text("name"),
                    value: PropertyValue::Text(text("value")),
                },
                Mutation::Commit { transaction: TransactionId::new(7).expect("transaction") },
            ]))
            .expect_err("property name and value share the text budget");
        assert!(property_error.message().contains("property limit"));
        assert!(property_engine.node(root).expect("property root").properties().is_empty());
    }

    #[test]
    fn complete_mutation_batch_reparents_orders_and_updates_typed_state() {
        let root = handle(1, 1);
        let first = handle(2, 1);
        let second = handle(3, 1);
        let text_node = handle(4, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: first, parent: root },
                Mutation::CreateView { handle: second, parent: root },
                Mutation::CreateText { handle: text_node, parent: first, text: text("hello") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");

        engine
            .apply_batch(&batch(vec![
                Mutation::SetProperty {
                    handle: first,
                    name: text("label"),
                    value: PropertyValue::Text(text("one")),
                },
                Mutation::SetStyle {
                    handle: first,
                    name: text("weight"),
                    value: PropertyValue::Integer(7),
                },
                Mutation::InsertText { handle: text_node, offset: 5, text: text("!") },
                Mutation::DeleteText { handle: text_node, offset: 0, length: 1 },
                Mutation::Remove { parent: first, child: text_node },
                Mutation::Append { parent: second, child: text_node },
                Mutation::InsertBefore { parent: root, child: second, before: first },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("complete mutation batch applies");

        assert_eq!(engine.node(root).expect("root").children(), &[second, first]);
        assert!(engine.node(first).expect("first").children().is_empty());
        assert_eq!(engine.node(second).expect("second").children(), &[text_node]);
        assert_eq!(engine.node(text_node).expect("text").text(), Some("ello!"));
        assert_eq!(
            engine.node(first).expect("first").properties().get("label"),
            Some(&PropertyValue::Text(text("one")))
        );
        assert_eq!(
            engine.node(first).expect("first").styles().get("weight"),
            Some(&PropertyValue::Integer(7))
        );
    }

    #[test]
    fn remove_retains_top_level_and_delete_releases_subtree_handles() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let child = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: child, parent: view, text: text("kept") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");

        engine
            .apply_batch(&batch(vec![
                Mutation::Remove { parent: root, child: view },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("remove retains detached subtree");
        assert_eq!(engine.roots(), vec![root]);
        assert_eq!(engine.node(view).expect("view").parent(), None);
        assert_eq!(engine.node(child).expect("child").parent(), Some(view));
        assert!(!engine.render_ansi(20).expect("detached render").as_str().contains("kept"));

        engine
            .apply_batch(&batch(vec![
                Mutation::Delete { handle: view },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect("delete removes detached subtree");
        assert_eq!(engine.node_count(), 1);
        assert_eq!(engine.roots(), vec![root]);
        assert!(engine.node(view).is_err());
        assert!(engine.node(child).is_err());

        let reused = handle(2, 2);
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateView { handle: reused, parent: root },
                Mutation::Commit { transaction: TransactionId::new(4).expect("transaction") },
            ]))
            .expect("released slot can be reused at next generation");
        assert!(engine.node(view).is_err());
        assert_eq!(engine.node(reused).expect("reused").parent(), Some(root));
    }

    #[test]
    fn failed_complete_mutation_batch_is_byte_equivalent() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let text_node = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("stable") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");
        let before_root = engine.node(root).expect("root");
        let before_view = engine.node(view).expect("view");
        let before_text = engine.node(text_node).expect("text");

        let error = engine
            .apply_batch(&batch(vec![
                Mutation::SetProperty {
                    handle: view,
                    name: text("temporary"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::InsertText { handle: text_node, offset: 6, text: text("!") },
                Mutation::DeleteText { handle: text_node, offset: 1, length: 99 },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("invalid text range must reject the whole batch");
        assert!(error.message().contains("UTF-8 boundary"));
        assert_eq!(engine.node(root).expect("root"), before_root);
        assert_eq!(engine.node(view).expect("view"), before_view);
        assert_eq!(engine.node(text_node).expect("text"), before_text);
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));
    }

    #[test]
    fn reparent_rejects_subtrees_that_would_exceed_depth() {
        let limits = Limits::new(1024, 8, 3, 1024, 1024, 1024, 1).expect("limits");
        let root = handle(1, 1);
        let left = handle(2, 1);
        let right = handle(3, 1);
        let leaf = handle(4, 1);
        let mut engine = Engine::with_limits(limits);
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: left, parent: root },
                Mutation::CreateView { handle: right, parent: root },
                Mutation::CreateText { handle: leaf, parent: right, text: text("leaf") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");

        let error = engine
            .apply_batch(&batch(vec![
                Mutation::Append { parent: left, child: right },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("deep reparent must fail");
        assert!(error.message().contains("nesting depth"));
        assert_eq!(engine.node(root).expect("root").children(), &[left, right]);
        assert_eq!(engine.node(right).expect("right").parent(), Some(root));
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));
    }
}
