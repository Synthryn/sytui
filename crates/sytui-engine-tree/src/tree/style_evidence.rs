//! The committed style evidence of the nodes that have any, and which of it is still to be read.

use std::collections::BTreeSet;

use sytui_engine_core::ChunkedMap;

use super::{NodeId, StyleLocalVariantContext};

/// Evidence by node with the generation it was reported for.
#[derive(Clone, Debug, Default)]
pub(super) struct StyleEvidence {
    entries: ChunkedMap<(u64, StyleLocalVariantContext)>,
    /// The nodes whose evidence names a container.
    containers: BTreeSet<NodeId>,
    /// Entries written since the last prune. Deleting a node drops its own entry, so only a
    /// newly written entry can name a node the tree lacks.
    unchecked: Vec<NodeId>,
    /// Nodes whose evidence, or whose place in the tree, changed since the condition engine
    /// last read it.
    unfed: BTreeSet<NodeId>,
}

impl StyleEvidence {
    pub(super) const fn len(&self) -> usize {
        self.entries.len()
    }

    pub(super) fn get(&self, id: NodeId) -> Option<&(u64, StyleLocalVariantContext)> {
        self.entries.get(&id)
    }

    pub(super) fn ids(&self) -> impl Iterator<Item = NodeId> + '_ {
        self.entries.iter().map(|(id, _)| *id)
    }

    pub(super) const fn containers(&self) -> &BTreeSet<NodeId> {
        &self.containers
    }

    pub(super) fn insert(
        &mut self,
        id: NodeId,
        generation: u64,
        context: StyleLocalVariantContext,
    ) {
        if context.container().is_some() {
            self.containers.insert(id);
        } else {
            self.containers.remove(&id);
        }
        self.entries.insert(id, (generation, context));
        self.unchecked.push(id);
        self.unfed.insert(id);
    }

    pub(super) fn remove(&mut self, id: NodeId) {
        if self.entries.remove(&id).is_some() {
            self.containers.remove(&id);
            self.unfed.insert(id);
        }
    }

    pub(super) fn take_unchecked(&mut self) -> Vec<NodeId> {
        std::mem::take(&mut self.unchecked)
    }

    /// Have the condition engine read `id` again.
    pub(super) fn feed_again(&mut self, id: NodeId) {
        self.unfed.insert(id);
    }

    pub(super) fn has_unfed(&self) -> bool {
        !self.unfed.is_empty()
    }

    pub(super) fn take_unfed(&mut self) -> BTreeSet<NodeId> {
        std::mem::take(&mut self.unfed)
    }
}
