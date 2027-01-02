//! What the host last reported of each node its styles react to: hover, focus, attributes.

use std::collections::BTreeSet;

use super::{EngineError, EngineResult, NodeId, StyleCacheNodeIdentity, StyleLocalVariantContext};
use crate::{BTREE_NODE_ALLOCATION_FLOOR, ChunkedMap};

/// The generation a state was reported for, and the state.
pub(super) type StyleState = (u64, StyleLocalVariantContext);

/// Style states by node. A clone shares them, so a list that differs from another in a few nodes
/// costs those nodes, to make and to compare. What a commit asks of all of them is kept as they
/// change.
#[derive(Clone, Debug, Default)]
pub struct StyleStates {
    entries: ChunkedMap<StyleState>,
    focused: BTreeSet<NodeId>,
    active: usize,
    data_bytes: usize,
}

impl StyleStates {
    /// The states of `evidence`.
    ///
    /// # Errors
    ///
    /// Returns an error when an identity is zero or a node is named twice.
    pub fn from_evidence(
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<Self> {
        let mut states = Self::default();
        for (identity, state) in evidence {
            let node = NodeId::new(identity.id)
                .ok()
                .filter(|_| identity.generation != 0)
                .ok_or_else(|| {
                    EngineError::invalid_input("style state evidence identities must be non-zero")
                })?;
            if states.insert(node, identity.generation, state.clone()) {
                return Err(EngineError::invalid_input(
                    "style state evidence contains duplicate node identities",
                ));
            }
        }
        Ok(states)
    }

    /// The number of nodes with a state.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether no node has a state.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The state of `node` and the generation it was reported for.
    #[must_use]
    pub fn get(&self, node: NodeId) -> Option<(u64, &StyleLocalVariantContext)> {
        self.entries.get(&node).map(|(generation, state)| (*generation, state))
    }

    /// Every node with its generation and state, in id order.
    pub fn iter(&self) -> impl Iterator<Item = (NodeId, u64, &StyleLocalVariantContext)> {
        self.entries.iter().map(|(node, (generation, state))| (*node, *generation, state))
    }

    /// Set the state of `node`; whether it replaced one.
    pub fn insert(
        &mut self,
        node: NodeId,
        generation: u64,
        state: StyleLocalVariantContext,
    ) -> bool {
        if state.focus == Some(true) {
            self.focused.insert(node);
        } else {
            self.focused.remove(&node);
        }
        self.active += usize::from(state.active == Some(true));
        self.data_bytes = self.data_bytes.saturating_add(data_bytes(&state));
        let replaced = self.entries.insert(node, (generation, state));
        self.uncount(replaced.as_ref());
        replaced.is_some()
    }

    /// Drop the state of `node`; whether it had one.
    pub fn remove(&mut self, node: NodeId) -> bool {
        self.focused.remove(&node);
        let removed = self.entries.remove(&node);
        self.uncount(removed.as_ref());
        removed.is_some()
    }

    fn uncount(&mut self, gone: Option<&StyleState>) {
        if let Some((_, state)) = gone {
            self.active -= usize::from(state.active == Some(true));
            self.data_bytes = self.data_bytes.saturating_sub(data_bytes(state));
        }
    }

    /// The nodes reported as focused, each with its generation.
    pub fn focused(&self) -> impl Iterator<Item = (NodeId, u64)> {
        self.focused.iter().filter_map(|node| Some((*node, self.entries.get(node)?.0)))
    }

    /// Whether a node is reported as pressed.
    #[must_use]
    pub const fn any_active(&self) -> bool {
        self.active > 0
    }

    /// Bytes the states hold.
    #[must_use]
    pub const fn resident_bytes(&self) -> usize {
        self.len().saturating_mul(size_of::<(NodeId, StyleState)>()).saturating_add(self.data_bytes)
    }

    /// Bytes the states hold that `base` does not share, about: states of a kind are as large.
    #[must_use]
    pub fn bytes_beyond(&self, base: &Self) -> usize {
        let entry = self.resident_bytes().div_ceil(self.len().max(1));
        self.entries.unshared_with(&base.entries).saturating_mul(entry)
    }

    pub(super) const fn entries(&self) -> &ChunkedMap<StyleState> {
        &self.entries
    }
}

fn data_bytes(state: &StyleLocalVariantContext) -> usize {
    let entry = BTREE_NODE_ALLOCATION_FLOOR + size_of::<(String, String)>();
    let bytes = |(key, value): (&String, &String)| entry + key.capacity() + value.capacity();
    state.data_states().iter().map(bytes).sum()
}
