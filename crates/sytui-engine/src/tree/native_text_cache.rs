use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

use sytui_protocol::NodeId;

use crate::NativeTextSource;

/// Per-node native text sources shared between frames. Paint construction
/// borrows the engine immutably, so the cache synchronises its own interior;
/// mutations hold `&mut` and bypass the lock.
#[derive(Debug, Default)]
pub(crate) struct NativeTextSourceCache {
    sources: Mutex<BTreeMap<NodeId, Arc<NativeTextSource>>>,
}

impl NativeTextSourceCache {
    /// Returns the cached source for `node`, building and retaining it on a miss.
    pub(crate) fn get_or_build<E>(
        &self,
        node: NodeId,
        build: impl FnOnce() -> Result<NativeTextSource, E>,
    ) -> Result<Arc<NativeTextSource>, E> {
        let mut sources = self.sources.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(source) = sources.get(&node) {
            return Ok(Arc::clone(source));
        }
        let source = Arc::new(build()?);
        sources.insert(node, Arc::clone(&source));
        Ok(source)
    }

    pub(crate) fn forget(&mut self, node: NodeId) {
        self.sources.get_mut().unwrap_or_else(PoisonError::into_inner).remove(&node);
    }
}

impl Clone for NativeTextSourceCache {
    fn clone(&self) -> Self {
        let sources = self.sources.lock().unwrap_or_else(PoisonError::into_inner).clone();
        Self { sources: Mutex::new(sources) }
    }
}
