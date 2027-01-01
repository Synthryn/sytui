//! The committed style evidence of the nodes that have any, and which of it is still to be read.

use std::collections::BTreeSet;

use sytui_engine_core::ChunkedMap;

use super::style_states::{StyleState, StyleStates};
use super::{NodeId, StyleLocalVariantContext};
use crate::{VisitStage, count_visits};

/// Evidence by node with the generation it was reported for.
#[derive(Clone, Debug, Default)]
pub(super) struct StyleEvidence {
    entries: ChunkedMap<StyleState>,
    /// The nodes whose evidence names a container.
    containers: BTreeSet<NodeId>,
    /// Entries written since the last prune. Deleting a node drops its own entry, so only a
    /// newly written entry can name a node the tree lacks.
    unchecked: Vec<NodeId>,
    /// Nodes whose evidence, or whose place in the tree, changed since the condition engine
    /// last read it.
    unfed: BTreeSet<NodeId>,
    /// Whether any node was ever right to left; until then no node looks for its direction.
    mirrors: bool,
    /// Nodes whose `dir` changed since the styles last followed it.
    redirected: BTreeSet<NodeId>,
}

impl StyleEvidence {
    #[cfg(test)]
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

    /// Take over `states`; whether they differ from the evidence held. What differs is looked for
    /// only in the id ranges that are not shared with the last ones taken over.
    pub(super) fn follow(&mut self, states: &StyleStates) -> bool {
        let mut changed = Vec::new();
        let compared =
            self.entries.changes_to(states.entries(), |id, state| changed.push((id, state)));
        count_visits(VisitStage::Evidence, compared);
        for (id, state) in &changed {
            match state {
                Some((_, context)) => self.note_written(*id, context),
                None => self.note_removed(*id),
            }
        }
        // Also where nothing differs: the next ones are compared by the ranges they share.
        self.entries = states.entries().clone();
        !changed.is_empty()
    }

    fn note_written(&mut self, id: NodeId, context: &StyleLocalVariantContext) {
        if context.container().is_some() {
            self.containers.insert(id);
        } else {
            self.containers.remove(&id);
        }
        let (before, rtl) = (self.rtl(id), context.rtl());
        self.mirrors |= rtl == Some(true);
        if self.mirrors && before != rtl {
            self.redirected.insert(id);
        }
        self.unchecked.push(id);
        self.unfed.insert(id);
    }

    fn note_removed(&mut self, id: NodeId) {
        if self.rtl(id).is_some() && self.mirrors {
            self.redirected.insert(id);
        }
        self.containers.remove(&id);
        self.unfed.insert(id);
    }

    /// Whether the node's own `dir` is `rtl`; `None` without one.
    pub(super) fn rtl(&self, id: NodeId) -> Option<bool> {
        self.entries.get(&id).and_then(|(_, context)| context.rtl())
    }

    pub(super) const fn mirrors(&self) -> bool {
        self.mirrors
    }

    /// Note a node whose CSS `direction` is `rtl`.
    pub(super) const fn note_rtl(&mut self) {
        self.mirrors = true;
    }

    pub(super) fn take_redirected(&mut self) -> BTreeSet<NodeId> {
        std::mem::take(&mut self.redirected)
    }

    pub(super) fn remove(&mut self, id: NodeId) {
        if self.entries.contains_key(&id) {
            self.note_removed(id);
            self.entries.remove(&id);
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
