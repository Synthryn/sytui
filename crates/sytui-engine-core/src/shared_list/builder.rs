//! A list put together from stretches of another one.

use std::{fmt, ops::Range, sync::Arc};

use super::{Block, SHARED_BLOCK, SharedList};

/// A [`SharedList`] under construction.
///
/// Stretches that follow each other in another list, and stand at the same place in this one,
/// share its blocks even where a block ends in the middle of a stretch.
pub struct SharedListBuilder<T, C = ()> {
    list: SharedList<T, C>,
    /// A block of another list and how many of its entries, from the first on, come after `list`,
    /// which then ends with a whole block.
    taken: Option<(Arc<Block<T, C>>, usize)>,
}

impl<T: fmt::Debug, C> fmt::Debug for SharedListBuilder<T, C> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries((0..self.len()).filter_map(|index| self.get(index))).finish()
    }
}

impl<T, C> Default for SharedListBuilder<T, C> {
    fn default() -> Self {
        Self { list: SharedList::default(), taken: None }
    }
}

impl<T, C> SharedListBuilder<T, C> {
    /// The number of entries so far.
    #[must_use]
    pub fn len(&self) -> usize {
        self.list.len + self.taken.as_ref().map_or(0, |(_, count)| *count)
    }

    /// Whether there is no entry yet.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The entry at `index`.
    #[must_use]
    pub fn get(&self, index: usize) -> Option<&T> {
        let Some(at) = index.checked_sub(self.list.len) else { return self.list.get(index) };
        let (block, count) = self.taken.as_ref()?;
        block.entries[..*count].get(at)
    }
}

impl<T: Clone, C: Default> SharedListBuilder<T, C> {
    /// The entry at `index`, un-shared from every other list so it may be edited.
    pub fn get_mut(&mut self, index: usize) -> Option<&mut T> {
        if index >= self.list.len {
            self.settle();
        }
        self.list.get_mut(index)
    }

    /// Append `value`.
    pub fn push(&mut self, value: T) {
        self.settle();
        self.list.push(value);
    }

    /// Append `value`, sharing what `other` has at the same place where that is the same.
    pub fn push_shared(&mut self, value: T, other: &SharedList<T, C>)
    where
        T: PartialEq,
    {
        let at = self.len();
        if other.get(at) == Some(&value) {
            self.extend_from(other, at..at + 1);
        } else {
            self.push(value);
        }
    }

    /// Append the entries of `other` at `range`.
    pub fn extend_from(&mut self, other: &SharedList<T, C>, range: Range<usize>) {
        let mut at = range.start;
        let end = range.end.min(other.len);
        while at < end {
            let (Some(block), from) = (other.blocks.get(at / SHARED_BLOCK), at % SHARED_BLOCK)
            else {
                return;
            };
            let held = (block.entries.len() - from).min(end - at);
            match &mut self.taken {
                Some((taken, count)) if Arc::ptr_eq(taken, block) && *count == from => {
                    *count += held;
                }
                _ => {
                    self.settle();
                    if from == 0 && self.list.len.is_multiple_of(SHARED_BLOCK) {
                        self.taken = Some((Arc::clone(block), held));
                    } else {
                        self.list.extend_from(other, at..at + held);
                    }
                }
            }
            if self.taken.as_ref().is_some_and(|(_, count)| *count == SHARED_BLOCK) {
                self.settle();
            }
            at += held;
        }
    }

    /// The list.
    #[must_use]
    pub fn finish(mut self) -> SharedList<T, C> {
        self.settle();
        self.list
    }

    /// Append what was taken of a block: the block itself where that is all of it.
    fn settle(&mut self) {
        let Some((block, count)) = self.taken.take() else { return };
        self.list.len += count;
        self.list.blocks.push(if count == block.entries.len() {
            block
        } else {
            let mut entries = Vec::with_capacity(SHARED_BLOCK);
            entries.extend_from_slice(&block.entries[..count]);
            Arc::new(Block { entries, facts: C::default() })
        });
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, OnceLock};

    use super::{SHARED_BLOCK, SharedList, SharedListBuilder};

    type List = SharedList<usize, OnceLock<usize>>;

    /// The list of `stretches` of `base`, with a new entry where one is empty.
    fn built(base: &List, stretches: &[(usize, usize)]) -> List {
        let mut builder = SharedListBuilder::default();
        let mut expected = Vec::new();
        for (from, to) in stretches {
            if from == to {
                builder.push(usize::MAX);
                expected.push(usize::MAX);
            } else {
                builder.extend_from(base, *from..*to);
                expected.extend(*from..*to);
            }
            assert_eq!(builder.len(), expected.len());
            assert_eq!(builder.get(expected.len() - 1), expected.last());
            assert_eq!(builder.get(expected.len()), None);
        }
        let list = builder.finish();
        assert_eq!(list, List::from(expected), "{stretches:?}");
        list
    }

    fn shared(left: &List, right: &List) -> usize {
        let pairs = left.blocks.iter().zip(&right.blocks);
        pairs.filter(|(left, right)| Arc::ptr_eq(left, right)).count()
    }

    #[test]
    fn short_stretches_in_a_row_share_the_blocks_they_cover() {
        let len = SHARED_BLOCK * 3 + 20;
        let base: List = (0..len).collect();
        let row = |from: usize, to: usize| -> Vec<(usize, usize)> {
            (from..to).step_by(37).map(|at| (at, (at + 37).min(to))).collect()
        };
        assert_eq!(shared(&built(&base, &row(0, len)), &base), 4);
        // One more at the end copies the last block alone.
        let appended = [row(0, len), vec![(0, 0)]].concat();
        assert_eq!(shared(&built(&base, &appended), &base), 3);
        // One in place of another copies the block it is in.
        let edited = [row(0, 300), vec![(0, 0)], row(301, len)].concat();
        assert_eq!(shared(&built(&base, &edited), &base), 3);
        // Behind one that is new or gone all stand at other places.
        let inserted = [row(0, 300), vec![(0, 0)], row(300, len)].concat();
        assert_eq!(shared(&built(&base, &inserted), &base), 1);
        let removed = [row(0, 300), row(301, len)].concat();
        assert_eq!(shared(&built(&base, &removed), &base), 1);
        assert_eq!(base, (0..len).collect());
    }

    #[test]
    fn entries_that_stay_the_same_share_their_block() {
        let base: List = (0..SHARED_BLOCK * 2 + 9).collect();
        let built = |changed: usize| {
            let mut builder = SharedListBuilder::default();
            for at in 0..3 {
                builder.push_shared(if at == changed { 7 } else { at }, &base);
            }
            builder.extend_from(&base, 3..base.len());
            builder.push_shared(base.len(), &base);
            let list = builder.finish();
            let told = |at: usize| if at == changed { 7 } else { at };
            assert_eq!(list, (0..=base.len()).map(told).collect::<List>());
            shared(&list, &base)
        };
        assert_eq!((built(usize::MAX), built(0), built(2)), (2, 1, 1));
        assert_eq!(base, (0..base.len()).collect());
    }

    #[test]
    fn an_edit_of_what_was_taken_leaves_the_other_list_alone() {
        let base: List = (0..SHARED_BLOCK + 9).collect();
        let mut builder = SharedListBuilder::default();
        builder.extend_from(&base, 0..SHARED_BLOCK + 4);
        *builder.get_mut(SHARED_BLOCK + 2).expect("entry") = 7;
        assert_eq!(builder.get_mut(SHARED_BLOCK + 4), None);
        *builder.get_mut(1).expect("entry") = 8;
        builder.extend_from(&base, SHARED_BLOCK + 4..base.len());
        let list = builder.finish();
        assert_eq!((list[SHARED_BLOCK + 2], list[1], list.len()), (7, 8, base.len()));
        assert_eq!((base[SHARED_BLOCK + 2], base[1]), (SHARED_BLOCK + 2, 1));
    }
}
