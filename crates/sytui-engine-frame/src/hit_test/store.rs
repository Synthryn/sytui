use std::sync::Arc;

use super::HitRegion;

/// Regions per chunk. A clone copies the chunk table, and a replaced region copies one chunk, so
/// neither costs a pass over every region of a long document.
const CHUNK: usize = 128;

/// Regions in retained order. Clones share every chunk until one of them replaces a region.
#[derive(Clone, Debug, Default)]
pub(super) struct RegionStore {
    chunks: Vec<Arc<Vec<HitRegion>>>,
    len: usize,
}

impl RegionStore {
    pub(super) fn from_vec(regions: Vec<HitRegion>) -> Self {
        let len = regions.len();
        let mut chunks = Vec::with_capacity(len.div_ceil(CHUNK));
        let mut rest = regions.into_iter();
        loop {
            let chunk: Vec<HitRegion> = rest.by_ref().take(CHUNK).collect();
            if chunk.is_empty() {
                break;
            }
            chunks.push(Arc::new(chunk));
        }
        Self { chunks, len }
    }

    pub(super) const fn len(&self) -> usize {
        self.len
    }

    pub(super) fn get(&self, index: usize) -> Option<&HitRegion> {
        self.chunks.get(index / CHUNK)?.get(index % CHUNK)
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = &HitRegion> {
        self.chunks.iter().flat_map(|chunk| chunk.iter())
    }

    /// Copies only the region's chunk, and only when another clone shares it.
    pub(super) fn region_mut(&mut self, index: usize) -> Option<&mut HitRegion> {
        let chunk = self.chunks.get_mut(index / CHUNK)?;
        Arc::make_mut(chunk).get_mut(index % CHUNK)
    }

    /// Replaces the region at each position given. A chunk whose every region follows in order is
    /// built from them instead of copied first.
    pub(super) fn replace_at(&mut self, updates: Vec<(usize, HitRegion)>) {
        let mut rest = updates.into_iter();
        while let Some((index, _)) = rest.as_slice().first() {
            let index = *index;
            let Some(chunk) = self.chunks.get_mut(index / CHUNK) else { return };
            let whole = index.is_multiple_of(CHUNK)
                && rest.as_slice().get(..chunk.len()).is_some_and(|next| {
                    next.iter().zip(index..).all(|((position, _), expected)| *position == expected)
                });
            if whole {
                let count = chunk.len();
                *chunk = Arc::new(rest.by_ref().take(count).map(|(_, region)| region).collect());
            } else if let Some((_, region)) = rest.next()
                && let Some(slot) = Arc::make_mut(chunk).get_mut(index % CHUNK)
            {
                *slot = region;
            }
        }
    }

    /// Replaces the regions from `index` on, sharing the chunks before it.
    pub(super) fn replace_from(&mut self, index: usize, regions: Vec<HitRegion>) {
        let whole = index / CHUNK;
        let mut rest = match self.chunks.get(whole) {
            Some(chunk) => chunk[..index % CHUNK].to_vec(),
            None => Vec::new(),
        };
        rest.extend(regions);
        self.chunks.truncate(whole);
        let Self { chunks, len } = Self::from_vec(rest);
        self.chunks.extend(chunks);
        self.len = whole * CHUNK + len;
    }

    /// Keeps the regions `keep` accepts, in order; nothing is copied when it accepts all.
    pub(super) fn retain(&mut self, mut keep: impl FnMut(&HitRegion) -> bool) {
        if self.iter().all(&mut keep) {
            return;
        }
        let kept: Vec<HitRegion> = self.iter().filter(|region| keep(region)).cloned().collect();
        *self = Self::from_vec(kept);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

    use super::{CHUNK, RegionStore};
    use crate::{HitRegion, InteractionRect};

    fn region(node: u64) -> HitRegion {
        let handle = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        HitRegion::new(handle, handle, InteractionRect::new(0, 0, 1, 1))
    }

    fn store(count: u64) -> RegionStore {
        RegionStore::from_vec((1..=count).map(region).collect())
    }

    fn nodes(store: &RegionStore) -> Vec<u64> {
        store.iter().map(|region| region.target.node().get()).collect()
    }

    #[test]
    fn keeps_every_region_in_order_across_chunks() {
        let count = u64::try_from(CHUNK * 2 + 5).expect("count");
        let regions = store(count);
        assert_eq!(regions.len(), CHUNK * 2 + 5);
        assert_eq!(nodes(&regions), (1..=count).collect::<Vec<_>>());
        assert_eq!(regions.get(CHUNK).map(|region| region.target.node().get()), Some(129));
        assert!(regions.get(CHUNK * 2 + 5).is_none());
    }

    #[test]
    fn a_replaced_region_copies_only_its_chunk() {
        let original = store(u64::try_from(CHUNK * 3).expect("count"));
        let mut edited = original.clone();
        edited.replace_at(vec![(CHUNK + 2, region(9_999))]);
        assert_eq!(edited.get(CHUNK + 2).map(|region| region.target.node().get()), Some(9_999));
        assert_eq!(original.get(CHUNK + 2).map(|region| region.target.node().get()), Some(131));
        let shared = original
            .chunks
            .iter()
            .zip(&edited.chunks)
            .map(|(before, after)| Arc::ptr_eq(before, after))
            .collect::<Vec<_>>();
        assert_eq!(shared, [true, false, true]);
    }

    #[test]
    fn regions_replaced_in_any_order_stand_where_they_were_put() {
        let count = CHUNK * 2 + 5;
        let original = store(u64::try_from(count).expect("count"));
        let named = |index: usize| region(10_000 + u64::try_from(index).expect("index"));
        for positions in [
            (0..count).collect::<Vec<_>>(),
            (CHUNK - 3..count).chain([2, 1]).collect(),
            (0..count).rev().collect(),
            (CHUNK..CHUNK + 9).chain(CHUNK + 11..count).collect(),
        ] {
            let mut edited = original.clone();
            edited.replace_at(positions.iter().map(|index| (*index, named(*index))).collect());
            for index in 0..count {
                let region = if positions.contains(&index) {
                    Some(named(index))
                } else {
                    original.get(index).cloned()
                };
                assert_eq!(edited.get(index), region.as_ref());
            }
        }
    }

    #[test]
    fn retain_drops_regions_and_keeps_the_rest_in_order() {
        let mut regions = store(u64::try_from(CHUNK + 10).expect("count"));
        let before = regions.chunks.clone();
        regions.retain(|_| true);
        assert!(regions.chunks.iter().zip(&before).all(|(a, b)| Arc::ptr_eq(a, b)));
        regions.retain(|region| region.target.node().get() % 2 == 0);
        assert_eq!(regions.len(), usize::midpoint(CHUNK, 10));
        assert!(nodes(&regions).windows(2).all(|pair| pair[0] < pair[1]));
        assert!(nodes(&regions).iter().all(|node| node % 2 == 0));
    }
}
