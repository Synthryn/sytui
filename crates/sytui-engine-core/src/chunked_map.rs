//! A persistent ordered map keyed by node identity.
//!
//! Entries live in fixed-width id ranges ("chunks") that clones share, so copying the map costs
//! one pointer per chunk and an edit copies only the chunk it touches. Each chunk carries a
//! cache value `C` that is reset whenever the chunk is edited, so a caller can keep per-chunk
//! summaries (the newest dirty revision, byte totals) that are recomputed only for edited chunks.

use std::{collections::BTreeMap, sync::Arc};

use sytui_protocol::NodeId;

/// Ids per chunk, as a power of two.
const CHUNK_BITS: u32 = 5;

/// One id range of a [`ChunkedMap`]: its entries in id order and its cache.
#[derive(Clone, Debug)]
pub struct Chunk<V, C> {
    entries: Vec<(NodeId, V)>,
    cache: C,
}

impl<V, C: Default> Default for Chunk<V, C> {
    fn default() -> Self {
        Self { entries: Vec::new(), cache: C::default() }
    }
}

impl<V, C> Chunk<V, C> {
    /// The chunk's entries in id order.
    #[must_use]
    pub fn entries(&self) -> &[(NodeId, V)] {
        &self.entries
    }

    /// The chunk's cache; reset to its default after every edit of the chunk.
    #[must_use]
    pub const fn cache(&self) -> &C {
        &self.cache
    }

    fn position(&self, id: NodeId) -> Result<usize, usize> {
        self.entries.binary_search_by(|(key, _)| key.cmp(&id))
    }
}

/// An ordered `NodeId` map with cheap whole-map clones.
#[derive(Clone, Debug)]
pub struct ChunkedMap<V, C = ()> {
    chunks: BTreeMap<u64, Arc<Chunk<V, C>>>,
    len: usize,
}

impl<V, C> Default for ChunkedMap<V, C> {
    fn default() -> Self {
        Self { chunks: BTreeMap::new(), len: 0 }
    }
}

const fn chunk_key(id: NodeId) -> u64 {
    id.get() >> CHUNK_BITS
}

impl<V, C> ChunkedMap<V, C> {
    /// The number of entries.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Whether the map holds no entry.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The value under `id`.
    #[must_use]
    pub fn get(&self, id: &NodeId) -> Option<&V> {
        let chunk = self.chunks.get(&chunk_key(*id))?;
        chunk.position(*id).ok().map(|index| &chunk.entries[index].1)
    }

    /// Whether `id` has a value.
    #[must_use]
    pub fn contains_key(&self, id: &NodeId) -> bool {
        self.get(id).is_some()
    }

    /// Every entry in id order.
    pub fn iter(&self) -> impl Iterator<Item = (&NodeId, &V)> {
        self.chunks.values().flat_map(|chunk| chunk.entries.iter().map(|(id, value)| (id, value)))
    }

    /// Every value in id order.
    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.iter().map(|(_, value)| value)
    }

    /// The chunks in id order.
    pub fn chunks(&self) -> impl Iterator<Item = &Chunk<V, C>> {
        self.chunks.values().map(|chunk| &**chunk)
    }

    /// Remove every entry.
    pub fn clear(&mut self) {
        self.chunks.clear();
        self.len = 0;
    }
}

impl<V: Clone, C: Clone + Default> ChunkedMap<V, C> {
    /// The value under `id`, un-shared from every clone so it may be edited.
    pub fn get_mut(&mut self, id: &NodeId) -> Option<&mut V> {
        let key = chunk_key(*id);
        let index = self.chunks.get(&key)?.position(*id).ok()?;
        let chunk = Arc::make_mut(self.chunks.get_mut(&key)?);
        chunk.cache = C::default();
        Some(&mut chunk.entries[index].1)
    }

    /// Set the value under `id`, returning the one it replaced.
    pub fn insert(&mut self, id: NodeId, value: V) -> Option<V> {
        let chunk = Arc::make_mut(self.chunks.entry(chunk_key(id)).or_default());
        chunk.cache = C::default();
        match chunk.position(id) {
            Ok(index) => Some(std::mem::replace(&mut chunk.entries[index].1, value)),
            Err(index) => {
                chunk.entries.insert(index, (id, value));
                self.len += 1;
                None
            }
        }
    }

    /// Remove and return the value under `id`.
    pub fn remove(&mut self, id: &NodeId) -> Option<V> {
        let key = chunk_key(*id);
        let index = self.chunks.get(&key)?.position(*id).ok()?;
        let chunk = Arc::make_mut(self.chunks.get_mut(&key)?);
        chunk.cache = C::default();
        let (_, value) = chunk.entries.remove(index);
        if chunk.entries.is_empty() {
            self.chunks.remove(&key);
        }
        self.len -= 1;
        Some(value)
    }

    /// Edit every value of each chunk `select` accepts, un-sharing only those chunks.
    pub fn edit_chunks(
        &mut self,
        select: impl Fn(&Chunk<V, C>) -> bool,
        mut edit: impl FnMut(&mut V),
    ) {
        for chunk in self.chunks.values_mut() {
            if !select(chunk) {
                continue;
            }
            let chunk = Arc::make_mut(chunk);
            chunk.cache = C::default();
            for (_, value) in &mut chunk.entries {
                edit(value);
            }
        }
    }
}

impl<V, C> std::ops::Index<&NodeId> for ChunkedMap<V, C> {
    type Output = V;

    fn index(&self, index: &NodeId) -> &Self::Output {
        #[expect(clippy::expect_used, reason = "indexing is for entries the caller knows exist")]
        self.get(index).expect("entry exists")
    }
}

impl<'a, V, C> IntoIterator for &'a ChunkedMap<V, C> {
    type Item = (&'a NodeId, &'a V);
    type IntoIter = Box<dyn Iterator<Item = Self::Item> + 'a>;

    fn into_iter(self) -> Self::IntoIter {
        Box::new(self.iter())
    }
}
