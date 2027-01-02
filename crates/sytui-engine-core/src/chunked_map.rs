//! An ordered map by node id, stored in shared chunks of neighbouring ids: clones are cheap, and two
//! clones are compared at the cost of what was edited between them.

use std::{collections::BTreeMap, sync::Arc};

use sytui_protocol::NodeId;

/// Ids per chunk, as a power of two.
const CHUNK_BITS: u32 = 5;
/// Chunks per group, as a power of two.
const GROUP_BITS: u32 = 5;
const GROUP: usize = 1 << GROUP_BITS;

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

    fn get(&self, id: NodeId) -> Option<&V> {
        self.position(id).ok().map(|index| &self.entries[index].1)
    }
}

/// The chunks of neighbouring id ranges, each at the place its range has among them.
type Group<V, C> = [Option<Arc<Chunk<V, C>>>; GROUP];

/// An ordered `NodeId` map with cheap whole-map clones.
///
/// Entries live in fixed-width id ranges that clones share, so an edit copies only the chunk it
/// touches. Clones share groups of chunks too: a commit forks many such maps, each of which would
/// otherwise cost a pointer per chunk. Each chunk carries a cache `C`, reset on every edit of the chunk, for per-chunk
/// summaries (newest dirty revision, byte totals).
#[derive(Clone, Debug)]
pub struct ChunkedMap<V, C = ()> {
    groups: BTreeMap<u64, Arc<Group<V, C>>>,
    len: usize,
}

impl<V, C> Default for ChunkedMap<V, C> {
    fn default() -> Self {
        Self { groups: BTreeMap::new(), len: 0 }
    }
}

const fn group_key(id: NodeId) -> u64 {
    id.get() >> (CHUNK_BITS + GROUP_BITS)
}

/// The place of the chunk of `id` in its group.
const fn place(id: NodeId) -> usize {
    (id.get() >> CHUNK_BITS) as usize % GROUP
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
        self.chunk(*id)?.get(*id)
    }

    /// The value under `id`, and the chunk it is in.
    #[must_use]
    pub fn get_in_chunk(&self, id: &NodeId) -> Option<(&V, &Chunk<V, C>)> {
        let chunk = self.chunk(*id)?;
        Some((chunk.get(*id)?, chunk))
    }

    fn chunk(&self, id: NodeId) -> Option<&Arc<Chunk<V, C>>> {
        self.groups.get(&group_key(id))?[place(id)].as_ref()
    }

    /// Whether `id` has a value.
    #[must_use]
    pub fn contains_key(&self, id: &NodeId) -> bool {
        self.get(id).is_some()
    }

    /// Every entry in id order.
    pub fn iter(&self) -> impl Iterator<Item = (&NodeId, &V)> {
        self.chunks().flat_map(|chunk| chunk.entries.iter().map(|(id, value)| (id, value)))
    }

    /// Every value in id order.
    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.iter().map(|(_, value)| value)
    }

    /// The chunks in id order.
    pub fn chunks(&self) -> impl Iterator<Item = &Chunk<V, C>> {
        self.groups.values().flat_map(|group| group.iter().flatten()).map(|chunk| &**chunk)
    }

    /// Visit each id whose value in `next` differs from the one held here, with the value it has
    /// there, and return how many entries were compared. Ranges the two maps share are skipped, so
    /// between clones the cost is that of the edits.
    pub fn changes_to<'a>(
        &self,
        next: &'a Self,
        mut visit: impl FnMut(NodeId, Option<&'a V>),
    ) -> usize
    where
        V: PartialEq,
    {
        let mut compared = 0;
        let mut kept_groups = 0;
        for (key, group) in &next.groups {
            let held = self.groups.get(key);
            kept_groups += usize::from(held.is_some());
            if held.is_some_and(|held| Arc::ptr_eq(held, group)) {
                continue;
            }
            for (at, chunk) in group.iter().enumerate() {
                let held = held.and_then(|held| held[at].as_ref());
                compared += chunk_changes(held, chunk.as_ref(), &mut visit);
            }
        }
        if kept_groups < self.groups.len() {
            let gone = self.groups.iter().filter(|(key, _)| !next.groups.contains_key(key));
            for chunk in gone.flat_map(|(_, group)| group.iter()) {
                compared += chunk_changes(chunk.as_ref(), None, &mut visit);
            }
        }
        compared
    }

    /// How many entries stand in memory that `base` does not share.
    #[must_use]
    pub fn unshared_with(&self, base: &Self) -> usize {
        let mut unshared = 0;
        for (key, group) in &self.groups {
            let held = base.groups.get(key);
            if held.is_some_and(|held| Arc::ptr_eq(held, group)) {
                continue;
            }
            for (at, chunk) in group.iter().enumerate() {
                let Some(chunk) = chunk else { continue };
                let held = held.and_then(|held| held[at].as_ref());
                if held.is_none_or(|held| !Arc::ptr_eq(held, chunk)) {
                    unshared += chunk.entries().len();
                }
            }
        }
        unshared
    }

    /// Remove every entry.
    pub fn clear(&mut self) {
        self.groups.clear();
        self.len = 0;
    }
}

/// What [`ChunkedMap::changes_to`] does for one id range.
fn chunk_changes<'a, V: PartialEq, C>(
    held: Option<&Arc<Chunk<V, C>>>,
    next: Option<&'a Arc<Chunk<V, C>>>,
    visit: &mut impl FnMut(NodeId, Option<&'a V>),
) -> usize {
    if let (Some(held), Some(next)) = (held, next)
        && Arc::ptr_eq(held, next)
    {
        return 0;
    }
    let held_entries = held.map_or(&[][..], |held| held.entries());
    let next_entries = next.map_or(&[][..], |next| next.entries());
    for (id, value) in next_entries {
        if held.and_then(|held| held.get(*id)) != Some(value) {
            visit(*id, Some(value));
        }
    }
    for (id, _) in held_entries {
        if next.and_then(|next| next.get(*id)).is_none() {
            visit(*id, None);
        }
    }
    if next.is_some() { next_entries.len() } else { held_entries.len() }
}

impl<V: Clone, C: Clone + Default> ChunkedMap<V, C> {
    /// The chunk of `id` and the position of its entry, un-shared from every clone.
    fn entry_mut(&mut self, id: NodeId) -> Option<(&mut Chunk<V, C>, usize)> {
        let index = self.chunk(id)?.position(id).ok()?;
        let group = Arc::make_mut(self.groups.get_mut(&group_key(id))?);
        let chunk = Arc::make_mut(group[place(id)].as_mut()?);
        chunk.cache = C::default();
        Some((chunk, index))
    }

    /// The value under `id`, un-shared from every clone so it may be edited.
    pub fn get_mut(&mut self, id: &NodeId) -> Option<&mut V> {
        let (chunk, index) = self.entry_mut(*id)?;
        Some(&mut chunk.entries[index].1)
    }

    /// Set the value under `id`, returning the one it replaced.
    pub fn insert(&mut self, id: NodeId, value: V) -> Option<V> {
        let group = Arc::make_mut(self.groups.entry(group_key(id)).or_default());
        let chunk = Arc::make_mut(group[place(id)].get_or_insert_default());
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
        let (chunk, index) = self.entry_mut(*id)?;
        let (_, value) = chunk.entries.remove(index);
        let is_gone = chunk.entries.is_empty();
        self.len -= 1;
        if is_gone {
            let key = group_key(*id);
            let group = Arc::make_mut(self.groups.get_mut(&key)?);
            group[place(*id)] = None;
            if group.iter().all(Option::is_none) {
                self.groups.remove(&key);
            }
        }
        Some(value)
    }

    /// Edit every value of each chunk `select` accepts, un-sharing only those chunks.
    pub fn edit_chunks(
        &mut self,
        select: impl Fn(&Chunk<V, C>) -> bool,
        mut edit: impl FnMut(&mut V),
    ) {
        for group in self.groups.values_mut() {
            let selected = |chunk: &Arc<Chunk<V, C>>| select(chunk);
            let Some(first) = group.iter().position(|chunk| chunk.as_ref().is_some_and(selected))
            else {
                continue;
            };
            for chunk in Arc::make_mut(group)[first..].iter_mut().flatten() {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn id(value: u64) -> NodeId {
        NodeId::new(value).expect("id")
    }

    fn changes(from: &ChunkedMap<u64>, to: &ChunkedMap<u64>) -> (usize, Vec<(u64, Option<u64>)>) {
        let mut found = Vec::new();
        let compared = from.changes_to(to, |id, value| found.push((id.get(), value.copied())));
        found.sort_unstable();
        (compared, found)
    }

    #[test]
    fn a_map_holds_what_a_plain_one_does_through_edits_far_apart() {
        let mut base = ChunkedMap::<u64>::default();
        let mut plain = BTreeMap::new();
        for step in 0..4_000_u64 {
            let key = step * 7_919 % 5_003 + 1;
            if step % 3 == 2 {
                assert_eq!(base.remove(&id(key)), plain.remove(&key));
            } else {
                assert_eq!(base.insert(id(key), step), plain.insert(key, step));
            }
        }
        let shared = base.clone();
        let held: Vec<_> = base.iter().map(|(id, value)| (id.get(), *value)).collect();
        assert_eq!(held, plain.clone().into_iter().collect::<Vec<_>>());
        assert_eq!(base.len(), plain.len());
        base.edit_chunks(|chunk| chunk.get(id(held[9].0)).is_some(), |value| *value += 1);
        let (compared, found) = changes(&shared, &base);
        assert!(found.contains(&(held[9].0, Some(held[9].1 + 1))) && compared <= 32, "{found:?}");
        for (key, _) in &held {
            base.remove(&id(*key));
        }
        assert!(base.is_empty() && base.groups.is_empty());
        assert_eq!(changes(&shared, &base).1.len(), held.len());
        assert_eq!(shared.len(), held.len());
    }

    #[test]
    fn changes_between_clones_cost_the_edited_ranges() {
        let mut base = ChunkedMap::<u64>::default();
        for value in 1..=1000 {
            base.insert(id(value), value);
        }
        let mut next = base.clone();
        assert_eq!(changes(&base, &next), (0, vec![]));
        next.insert(id(40), 7);
        next.remove(&id(41));
        next.insert(id(2000), 2000);
        let (compared, found) = changes(&base, &next);
        assert_eq!(found, [(40, Some(7)), (41, None), (2000, Some(2000))]);
        assert!(compared <= 64, "{compared} entries compared");
        let (_, back) = changes(&next, &base);
        assert_eq!(back, [(40, Some(40)), (41, Some(41)), (2000, None)]);
    }
}
