//! A list whose versions share what they have in common, with facts kept beside each stretch of it.
//!
//! A commit derives its list of boxes from the one before by changing a few entries. A plain `Vec`
//! copies, reads and drops every entry for that; here a version copies one pointer per block and
//! an edit one block. What a reader works out from the entries of a block alone it keeps with the
//! block, so it is worked out again only for blocks that changed.

use std::{
    fmt,
    ops::{Index, Range},
    sync::Arc,
};

const BLOCK_BITS: usize = 8;

/// Entries per block.
pub const SHARED_BLOCK: usize = 1 << BLOCK_BITS;

/// A list of `T` in shared blocks of [`SHARED_BLOCK`] entries, each with facts `C` about them.
///
/// Facts are values filled on first use, such as `OnceLock`s. An edit of a block starts them anew.
pub struct SharedList<T, C = ()> {
    blocks: Vec<Arc<Block<T, C>>>,
    len: usize,
}

struct Block<T, C> {
    entries: Vec<T>,
    facts: C,
}

impl<T: Clone, C: Default> Clone for Block<T, C> {
    fn clone(&self) -> Self {
        Self { entries: self.entries.clone(), facts: C::default() }
    }
}

impl<T, C> Clone for SharedList<T, C> {
    fn clone(&self) -> Self {
        Self { blocks: self.blocks.clone(), len: self.len }
    }
}

impl<T, C> Default for SharedList<T, C> {
    fn default() -> Self {
        Self { blocks: Vec::new(), len: 0 }
    }
}

impl<T: fmt::Debug, C> fmt::Debug for SharedList<T, C> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.iter()).finish()
    }
}

impl<T, C> SharedList<T, C> {
    /// The number of entries.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Whether the list holds no entry.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The entry at `index`.
    #[must_use]
    pub fn get(&self, index: usize) -> Option<&T> {
        self.blocks.get(index >> BLOCK_BITS)?.entries.get(index & (SHARED_BLOCK - 1))
    }

    /// Every entry in order.
    pub fn iter(&self) -> impl Iterator<Item = &T> {
        self.blocks.iter().flat_map(|block| &block.entries)
    }

    /// The entries of `range` in order.
    pub fn range(&self, range: Range<usize>) -> impl Iterator<Item = &T> {
        range.map_while(|index| self.get(index))
    }

    /// The blocks in order, each with the position of its first entry and its facts.
    pub fn blocks(&self) -> impl Iterator<Item = (usize, &[T], &C)> {
        self.blocks
            .iter()
            .enumerate()
            .map(|(block, held)| (block << BLOCK_BITS, held.entries.as_slice(), &held.facts))
    }

    /// Whether both lists are the same blocks.
    #[must_use]
    pub fn shares_blocks_with(&self, other: &Self) -> bool {
        self.len == other.len
            && self.blocks.iter().zip(&other.blocks).all(|(left, right)| Arc::ptr_eq(left, right))
    }
}

impl<T: Clone, C: Default> SharedList<T, C> {
    /// The entry at `index`, un-shared from every clone so it may be edited.
    pub fn get_mut(&mut self, index: usize) -> Option<&mut T> {
        let block = Arc::make_mut(self.blocks.get_mut(index >> BLOCK_BITS)?);
        block.facts = C::default();
        block.entries.get_mut(index & (SHARED_BLOCK - 1))
    }

    /// Append `value`.
    pub fn push(&mut self, value: T) {
        let first = self.blocks.is_empty();
        match self.blocks.last_mut().filter(|block| block.entries.len() < SHARED_BLOCK) {
            Some(block) => {
                let block = Arc::make_mut(block);
                block.facts = C::default();
                block.entries.push(value);
            }
            None => {
                // A short list stays small; a longer one fills its blocks.
                let mut entries = Vec::with_capacity(if first { 1 } else { SHARED_BLOCK });
                entries.push(value);
                self.blocks.push(Arc::new(Block { entries, facts: C::default() }));
            }
        }
        self.len += 1;
    }

    /// Append the entries of `other` at `range`, sharing the blocks that stand whole at the same
    /// place of a block in both.
    pub fn extend_from(&mut self, other: &Self, range: Range<usize>) {
        let mut at = range.start;
        let end = range.end.min(other.len);
        while at < end {
            let Some(block) = other.blocks.get(at >> BLOCK_BITS) else { return };
            let from = at & (SHARED_BLOCK - 1);
            let free = SHARED_BLOCK - (self.len & (SHARED_BLOCK - 1));
            let held = (block.entries.len() - from).min(end - at);
            if from == 0 && free == SHARED_BLOCK && held == block.entries.len() {
                self.blocks.push(Arc::clone(block));
                self.len += held;
                at += held;
                continue;
            }
            let count = held.min(free);
            let entries = &block.entries[from..from + count];
            if free == SHARED_BLOCK {
                let mut started = Vec::with_capacity(SHARED_BLOCK);
                started.extend_from_slice(entries);
                self.blocks.push(Arc::new(Block { entries: started, facts: C::default() }));
            } else if let Some(last) = self.blocks.last_mut() {
                let last = Arc::make_mut(last);
                last.facts = C::default();
                last.entries.extend_from_slice(entries);
            }
            self.len += count;
            at += count;
        }
    }
}

impl<T: Clone, C: Default> From<Vec<T>> for SharedList<T, C> {
    fn from(entries: Vec<T>) -> Self {
        let block = |entries: &[T]| Block { entries: entries.to_vec(), facts: C::default() };
        Self {
            len: entries.len(),
            blocks: entries.chunks(SHARED_BLOCK).map(|entries| Arc::new(block(entries))).collect(),
        }
    }
}

impl<T: Clone, C: Default> FromIterator<T> for SharedList<T, C> {
    fn from_iter<I: IntoIterator<Item = T>>(iter: I) -> Self {
        let mut list = Self::default();
        for entry in iter {
            list.push(entry);
        }
        list
    }
}

impl<T, C> Index<usize> for SharedList<T, C> {
    type Output = T;

    #[expect(clippy::expect_used, reason = "indexing is for entries the caller knows exist")]
    fn index(&self, index: usize) -> &T {
        self.get(index).expect("entry exists")
    }
}

impl<T: PartialEq, C> PartialEq for SharedList<T, C> {
    fn eq(&self, other: &Self) -> bool {
        self.len == other.len
            && self
                .blocks
                .iter()
                .zip(&other.blocks)
                .all(|(left, right)| Arc::ptr_eq(left, right) || left.entries == right.entries)
    }
}

impl<T: Eq, C> Eq for SharedList<T, C> {}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, OnceLock};

    use super::{SHARED_BLOCK, SharedList};

    type List = SharedList<usize, OnceLock<usize>>;

    fn shared(left: &List, right: &List) -> usize {
        left.blocks
            .iter()
            .zip(&right.blocks)
            .filter(|(left, right)| Arc::ptr_eq(left, right))
            .count()
    }

    fn sums(list: &List) -> Vec<usize> {
        list.blocks()
            .map(|(_, entries, sum)| *sum.get_or_init(|| entries.iter().sum::<usize>()))
            .collect()
    }

    #[test]
    fn an_edit_copies_one_block_and_forgets_its_facts_alone() {
        let base: List = (0..SHARED_BLOCK * 3 + 5).collect();
        let before = sums(&base);
        let mut edited = base.clone();
        *edited.get_mut(SHARED_BLOCK + 1).expect("entry") += 7;
        assert_eq!((base[SHARED_BLOCK + 1], shared(&edited, &base)), (SHARED_BLOCK + 1, 3));
        let mut expected = before.clone();
        expected[1] += 7;
        assert_eq!((sums(&edited), sums(&base)), (expected, before));
        edited.push(1);
        assert_eq!(shared(&edited, &base), 2);
        assert_eq!(edited.len(), base.len() + 1);
    }

    #[test]
    fn a_copied_range_shares_the_blocks_that_keep_their_place() {
        let base: List = (0..SHARED_BLOCK * 4 + 9).collect();
        for (from, to) in [
            (0, base.len()),
            (3, base.len()),
            (3, SHARED_BLOCK * 3),
            (SHARED_BLOCK, SHARED_BLOCK * 2 + 1),
            (SHARED_BLOCK * 4, base.len()),
            (5, 5),
        ] {
            for lead in [from, 0, 1] {
                let mut list: List = (0..lead).collect();
                list.extend_from(&base, from..to);
                let expected: Vec<usize> = (0..lead).chain(from..to).collect();
                assert_eq!(list.iter().copied().collect::<Vec<_>>(), expected, "{from}..{to}");
                assert_eq!(list, List::from(expected));
                if lead == from && to == base.len() {
                    assert_eq!(shared(&list, &base), 5 - from.div_ceil(SHARED_BLOCK));
                }
                // The tail is no longer shared once it grows.
                list.push(1);
                assert_eq!(base.len(), SHARED_BLOCK * 4 + 9);
                assert_eq!(base.iter().count(), base.len());
            }
        }
    }
}
