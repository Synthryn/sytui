//! An append-only list whose clones share their storage in fixed-size chunks.
//!
//! Geometry tables hold thousands of entries and every commit derives the next table from the
//! previous one by changing a few of them. Cloning a plain `Vec` copies, and later drops, every
//! entry; here a clone copies one pointer per chunk and an edit copies only the chunk it touches.

use std::{
    ops::{Index, IndexMut},
    sync::Arc,
};

/// Entries per chunk, as a power of two.
const CHUNK_BITS: usize = 8;
const CHUNK: usize = 1 << CHUNK_BITS;

/// A list of `T` stored in shared chunks of [`CHUNK`] entries.
#[derive(Debug, Clone)]
pub struct ChunkedList<T> {
    chunks: Vec<Arc<Vec<T>>>,
    len: usize,
}

impl<T> Default for ChunkedList<T> {
    fn default() -> Self {
        Self { chunks: Vec::new(), len: 0 }
    }
}

impl<T> ChunkedList<T> {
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
        self.chunks.get(index >> CHUNK_BITS)?.get(index & (CHUNK - 1))
    }

    /// The first entry.
    #[must_use]
    pub fn first(&self) -> Option<&T> {
        self.get(0)
    }

    /// Every entry in order.
    #[must_use]
    pub fn iter(&self) -> Iter<'_, T> {
        Iter { chunks: self.chunks.iter(), current: [].iter(), remaining: self.len }
    }

    /// The memory the entries reserve, in entries.
    #[must_use]
    pub fn capacity(&self) -> usize {
        self.chunks.iter().map(|chunk| chunk.capacity()).sum()
    }

    /// The chunks in order, each a slice of entries.
    pub fn chunks(&self) -> impl Iterator<Item = &[T]> {
        self.chunks.iter().map(|chunk| chunk.as_slice())
    }

    /// Whether both lists share every chunk, so they hold the same entries.
    #[must_use]
    pub fn shares_all_with(&self, other: &Self) -> bool {
        self.len == other.len
            && self.chunks.iter().zip(&other.chunks).all(|(left, right)| Arc::ptr_eq(left, right))
    }
}

impl<T: Clone> ChunkedList<T> {
    /// The entry at `index`, un-shared from every clone so it may be edited.
    pub fn get_mut(&mut self, index: usize) -> Option<&mut T> {
        let chunk = Arc::make_mut(self.chunks.get_mut(index >> CHUNK_BITS)?);
        chunk.get_mut(index & (CHUNK - 1))
    }

    /// Append `value`.
    pub fn push(&mut self, value: T) {
        match self.chunks.last_mut().filter(|chunk| chunk.len() < CHUNK) {
            Some(chunk) => Arc::make_mut(chunk).push(value),
            None => self.chunks.push(Arc::new(vec![value])),
        }
        self.len += 1;
    }

    /// The entries as one vector.
    #[must_use]
    pub fn to_vec(&self) -> Vec<T> {
        self.iter().cloned().collect()
    }
}

impl<T: Clone> From<Vec<T>> for ChunkedList<T> {
    fn from(entries: Vec<T>) -> Self {
        let len = entries.len();
        Self { chunks: entries.chunks(CHUNK).map(|chunk| Arc::new(chunk.to_vec())).collect(), len }
    }
}

impl<T: Clone> FromIterator<T> for ChunkedList<T> {
    fn from_iter<I: IntoIterator<Item = T>>(entries: I) -> Self {
        let mut list = Self::default();
        for entry in entries {
            list.push(entry);
        }
        list
    }
}

impl<T: Clone> IndexMut<usize> for ChunkedList<T> {
    fn index_mut(&mut self, index: usize) -> &mut T {
        let len = self.len;
        self.get_mut(index).unwrap_or_else(|| {
            panic!("chunked list index {index} is out of range for length {len}")
        })
    }
}

impl<T> Index<usize> for ChunkedList<T> {
    type Output = T;

    fn index(&self, index: usize) -> &T {
        self.get(index).unwrap_or_else(|| {
            panic!("chunked list index {index} is out of range for length {}", self.len)
        })
    }
}

/// The entries of a [`ChunkedList`] in order.
#[derive(Debug, Clone)]
pub struct Iter<'a, T> {
    chunks: std::slice::Iter<'a, Arc<Vec<T>>>,
    current: std::slice::Iter<'a, T>,
    remaining: usize,
}

impl<'a, T> Iterator for Iter<'a, T> {
    type Item = &'a T;

    fn next(&mut self) -> Option<&'a T> {
        loop {
            if let Some(entry) = self.current.next() {
                self.remaining -= 1;
                return Some(entry);
            }
            self.current = self.chunks.next()?.iter();
        }
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        (self.remaining, Some(self.remaining))
    }
}

impl<T> ExactSizeIterator for Iter<'_, T> {}

impl<'a, T> IntoIterator for &'a ChunkedList<T> {
    type Item = &'a T;
    type IntoIter = Iter<'a, T>;

    fn into_iter(self) -> Iter<'a, T> {
        self.iter()
    }
}

impl<T: PartialEq> PartialEq for ChunkedList<T> {
    fn eq(&self, other: &Self) -> bool {
        self.len == other.len
            && self
                .chunks
                .iter()
                .zip(&other.chunks)
                .all(|(left, right)| Arc::ptr_eq(left, right) || left == right)
    }
}

impl<T: Eq> Eq for ChunkedList<T> {}

#[cfg(test)]
mod tests {
    use super::{CHUNK, ChunkedList};

    #[test]
    fn clones_share_and_edits_copy_one_chunk() {
        let base = (0..CHUNK * 3 + 5).collect::<ChunkedList<usize>>();
        let mut edited = base.clone();
        assert!(edited.shares_all_with(&base));
        *edited.get_mut(CHUNK + 1).expect("entry") = 7;
        assert_eq!(base[CHUNK + 1], CHUNK + 1);
        assert_eq!(edited[CHUNK + 1], 7);
        assert!(!edited.shares_all_with(&base));
        let shared = edited
            .chunks
            .iter()
            .zip(&base.chunks)
            .filter(|(left, right)| std::sync::Arc::ptr_eq(left, right))
            .count();
        assert_eq!(shared, 3);
        assert_ne!(edited, base);
        assert_eq!(edited.len(), CHUNK * 3 + 5);
        assert_eq!(edited.iter().count(), edited.len());
    }

    #[test]
    fn push_fills_chunks_in_order() {
        let mut list = ChunkedList::default();
        for value in 0..CHUNK + 2 {
            list.push(value);
        }
        assert_eq!(list.to_vec(), (0..CHUNK + 2).collect::<Vec<_>>());
        assert_eq!(list.get(CHUNK + 2), None);
        assert_eq!(ChunkedList::from((0..CHUNK + 2).collect::<Vec<_>>()), list);
    }
}
