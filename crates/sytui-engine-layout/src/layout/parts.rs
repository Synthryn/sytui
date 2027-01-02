//! Facts of the few nodes that have them, kept from one layout to the next.

use std::sync::OnceLock;

use sytui_engine_core::ChunkedMap;
use sytui_protocol::NodeId;

use super::helpers::fingerprint_hashed;

/// A value for some of the nodes, by id. A copy and a digest cost what was edited since the last.
#[derive(Clone, Debug)]
pub(crate) struct NodeParts<T>(ChunkedMap<T, OnceLock<u64>>);

impl<T> Default for NodeParts<T> {
    fn default() -> Self {
        Self(ChunkedMap::default())
    }
}

impl<T> NodeParts<T> {
    pub(crate) const fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn get(&self, id: u64) -> Option<&T> {
        self.0.get(&NodeId::new(id).ok()?)
    }

    pub(crate) fn contains(&self, id: u64) -> bool {
        self.get(id).is_some()
    }
}

impl<T: Clone> NodeParts<T> {
    pub(crate) fn insert(&mut self, id: u64, value: T) {
        // A solve refuses a node without an id.
        if let Ok(id) = NodeId::new(id) {
            self.0.insert(id, value);
        }
    }

    pub(crate) fn remove(&mut self, id: u64) {
        if let Ok(id) = NodeId::new(id) {
            self.0.remove(&id);
        }
    }
}

impl<T: std::hash::Hash> NodeParts<T> {
    pub(crate) fn digest(&self) -> u64 {
        let of_chunk = |entries: &[(NodeId, T)]| {
            let mut hash = 14_695_981_039_346_656_037_u64;
            for (id, value) in entries {
                fingerprint_hashed(&mut hash, &(id.get(), value));
            }
            hash
        };
        self.0.chunks().fold(0, |mut hash, chunk| {
            let digest = chunk.cache().get_or_init(|| of_chunk(chunk.entries()));
            fingerprint_hashed(&mut hash, digest);
            hash
        })
    }
}

impl<T: PartialEq> PartialEq for NodeParts<T> {
    fn eq(&self, other: &Self) -> bool {
        let mut is_same = self.0.len() == other.0.len();
        if is_same {
            self.0.changes_to(&other.0, |_, _| is_same = false);
        }
        is_same
    }
}
