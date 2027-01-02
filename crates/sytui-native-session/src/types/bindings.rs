//! What the host calls the nodes it binds.

use std::collections::HashSet;
use std::sync::Arc;

use sytui_engine::{ChunkedMap, IdMap};
use sytui_protocol::NodeId;

use super::TargetBinding;
use crate::error::{BindingError, BindingResult};

/// The bindings of a commit by native node. Those of the next one share what a delta leaves alone,
/// so taking a delta over, and telling what it changed, costs what it names.
#[derive(Clone, Debug, Default)]
pub(crate) struct TargetBindings {
    by_native: ChunkedMap<TargetBinding>,
    /// The native node behind each public one with another number.
    renamed: IdMap<u64, u64>,
}

impl TargetBindings {
    pub(crate) const fn len(&self) -> usize {
        self.by_native.len()
    }

    pub(crate) const fn is_empty(&self) -> bool {
        self.by_native.is_empty()
    }

    #[cfg(test)]
    pub(crate) fn iter(&self) -> impl Iterator<Item = &TargetBinding> {
        self.by_native.values()
    }

    /// Whether the host calls a node anything but its native number.
    pub(crate) fn are_renamed(&self) -> bool {
        !self.renamed.is_empty()
    }

    pub(crate) fn of_native(&self, node: u64) -> Option<&TargetBinding> {
        self.by_native.get(&NodeId::new(node).ok()?)
    }

    pub(crate) fn of_public(&self, node: u64) -> Option<&TargetBinding> {
        let native = self.renamed.get(&node).copied().unwrap_or(node);
        self.of_native(native).filter(|binding| binding.public_node == node)
    }

    /// The native nodes that `next` binds otherwise than these bindings do.
    pub(crate) fn changed_in(&self, next: &Self) -> Vec<u64> {
        let mut changed = Vec::new();
        self.by_native.changes_to(&next.by_native, |node, _| changed.push(node.get()));
        changed
    }

    /// Whether both bind the same.
    pub(crate) fn are_those_of(self: &Arc<Self>, other: &Arc<Self>) -> bool {
        Arc::ptr_eq(self, other) || self.changed_in(other).is_empty()
    }

    /// `base` without the `removed` public nodes and with `changed`, whose public nodes are
    /// distinct; a delta that changes nothing shares it.
    pub(crate) fn merged(
        base: &Arc<Self>,
        changed: Vec<TargetBinding>,
        removed: &[u64],
    ) -> BindingResult<Arc<Self>> {
        if changed.is_empty() && removed.is_empty() {
            return Ok(Arc::clone(base));
        }
        let refused =
            |reason: &str| BindingError::invalid_input(format!("commit context {reason}"));
        let gone: HashSet<u64> = removed.iter().copied().collect();
        if gone.len() != removed.len() {
            return Err(refused("removes a target binding more than once"));
        }
        if changed.iter().any(|binding| gone.contains(&binding.public_node)) {
            return Err(refused("both removes and changes a target binding"));
        }
        let mut merged = Self::clone(base);
        for node in removed {
            if !merged.remove(*node) {
                return Err(refused("removes a target binding that is not in the base"));
            }
        }
        // Two nodes can take each other's place, so all that change leave first.
        for binding in &changed {
            merged.remove(binding.public_node);
        }
        for binding in changed {
            if !merged.insert(binding)? {
                return Err(refused("target bindings contain duplicate native nodes"));
            }
        }
        Ok(Arc::new(merged))
    }

    fn remove(&mut self, public: u64) -> bool {
        let Some(native) = self.of_public(public).map(|binding| binding.native_node) else {
            return false;
        };
        self.renamed.remove(&public);
        NodeId::new(native).is_ok_and(|native| self.by_native.remove(&native).is_some())
    }

    /// Whether the native node was free.
    fn insert(&mut self, binding: TargetBinding) -> BindingResult<bool> {
        let node = NodeId::new(binding.native_node).map_err(|cause| {
            BindingError::invalid_input("native target node is invalid").with_source(&cause)
        })?;
        if self.by_native.contains_key(&node) {
            return Ok(false);
        }
        if binding.public_node != binding.native_node {
            self.renamed.insert(binding.public_node, binding.native_node);
        }
        self.by_native.insert(node, binding);
        Ok(true)
    }

    /// The memory the bindings take, which other commits can share.
    pub(crate) fn resident_bytes(&self) -> usize {
        self.bytes_of(self.len())
    }

    /// The part of it that `base` does not share.
    pub(crate) fn bytes_beyond(&self, base: &Self) -> usize {
        self.bytes_of(self.by_native.unshared_with(&base.by_native))
    }

    fn bytes_of(&self, bindings: usize) -> usize {
        bindings
            .saturating_mul(size_of::<(NodeId, TargetBinding)>())
            .saturating_add(self.renamed.capacity().saturating_mul(size_of::<(u64, u64)>()))
    }
}

#[cfg(test)]
impl FromIterator<TargetBinding> for TargetBindings {
    fn from_iter<I: IntoIterator<Item = TargetBinding>>(iter: I) -> Self {
        let mut all = Self::default();
        for binding in iter {
            assert!(all.insert(binding).is_ok_and(|free| free), "a native node is bound twice");
        }
        all
    }
}
