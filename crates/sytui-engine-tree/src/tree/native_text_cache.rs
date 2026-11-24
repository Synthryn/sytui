use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

use sytui_protocol::NodeId;

use crate::NativeTextSource;

/// Shards of the cache. A fork of the engine copies the shard table, and a change to the cache
/// copies one shard, so neither costs a pass over every cached source.
const SHARDS: usize = 64;
const SHARD_MASK: u64 = 63;

type Shard = Arc<BTreeMap<NodeId, Arc<NativeTextSource>>>;

/// Per-node native text sources shared between frames. Paint construction
/// borrows the engine immutably, so the cache synchronises its own interior;
/// mutations hold `&mut` and bypass the lock.
#[derive(Debug)]
pub(crate) struct NativeTextSourceCache {
    sources: Mutex<[Shard; SHARDS]>,
}

impl Default for NativeTextSourceCache {
    fn default() -> Self {
        Self { sources: Mutex::new(std::array::from_fn(|_| Shard::default())) }
    }
}

fn shard_of(node: NodeId) -> usize {
    usize::try_from(node.get() & SHARD_MASK).unwrap_or(0)
}

impl NativeTextSourceCache {
    /// Returns the cached source for `node`, building and retaining it on a miss.
    pub(crate) fn get_or_build<E>(
        &self,
        node: NodeId,
        build: impl FnOnce() -> Result<NativeTextSource, E>,
    ) -> Result<Arc<NativeTextSource>, E> {
        let mut shards = self.sources.lock().unwrap_or_else(PoisonError::into_inner);
        let shard = &mut shards[shard_of(node)];
        if let Some(source) = shard.get(&node) {
            return Ok(Arc::clone(source));
        }
        let source = Arc::new(build()?);
        Arc::make_mut(shard).insert(node, Arc::clone(&source));
        Ok(source)
    }

    pub(crate) fn forget(&mut self, node: NodeId) {
        let shards = self.sources.get_mut().unwrap_or_else(PoisonError::into_inner);
        let shard = &mut shards[shard_of(node)];
        if shard.contains_key(&node) {
            Arc::make_mut(shard).remove(&node);
        }
    }
}

impl Clone for NativeTextSourceCache {
    fn clone(&self) -> Self {
        let shards = self.sources.lock().unwrap_or_else(PoisonError::into_inner);
        Self { sources: Mutex::new(std::array::from_fn(|index| Arc::clone(&shards[index]))) }
    }
}
