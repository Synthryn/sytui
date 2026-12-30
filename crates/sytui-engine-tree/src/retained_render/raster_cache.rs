//! Rasterized groups kept across frames, bounded by bytes and entries, and how far the ink of a
//! text reaches.

use std::collections::BTreeMap;

use super::raster_key::RasterKey;
use super::text::Outset;
use crate::{CacheCounters, GraphicsFrameResource};

/// Decoded bytes the cache may retain across frames.
pub(crate) const RASTER_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;
/// Groups the cache may retain across frames, including blank ones.
pub(crate) const RASTER_CACHE_MAX_ENTRIES: usize = 512;
/// Texts whose ink the cache remembers before it starts over.
const MAX_OUTSETS: usize = 4_096;

/// Raster cache counters and current residency.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RasterCacheStats {
    /// Groups served from the cache without rasterizing.
    pub hits: usize,
    /// Groups rasterized because no cached output matched their content.
    pub rasters: usize,
    /// Cached groups dropped to satisfy the entry or byte bounds.
    pub evictions: usize,
    /// Groups currently resident.
    pub entries: usize,
    /// Decoded RGBA bytes currently resident.
    pub bytes: usize,
}

/// The counters of the caches that text and surfaces drawn as pixels go through.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PixelCacheStats {
    /// Lines of text already shaped.
    pub lines: CacheCounters,
    /// Glyphs already rasterized.
    pub glyphs: CacheCounters,
    /// Surfaces already rasterized.
    pub rasters: CacheCounters,
}

/// What rasterizing one group produced.
#[derive(Clone, Debug)]
pub(super) enum RasterOutput {
    /// Visible pixels, shared with every frame that places them, and a digest of them.
    Surface { resource: GraphicsFrameResource, digest: u64 },
    /// The group paints nothing visible.
    Blank,
}

impl RasterOutput {
    /// A surface output, digesting its pixels once so equal surfaces can be told apart cheaply.
    pub(super) fn surface(resource: GraphicsFrameResource) -> Self {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        resource.rgba().hash(&mut hasher);
        Self::Surface { digest: hasher.finish(), resource }
    }

    fn bytes(&self) -> usize {
        match self {
            Self::Surface { resource, .. } => resource.byte_len(),
            Self::Blank => 0,
        }
    }
}

#[derive(Debug)]
struct Slot {
    output: RasterOutput,
    tick: u64,
}

/// LRU cache bounded by entry count and decoded bytes.
#[derive(Debug)]
pub(crate) struct RasterCache {
    slots: BTreeMap<RasterKey, Slot>,
    recency: BTreeMap<u64, RasterKey>,
    /// How far the ink of texts reaches past their boxes, by what they draw.
    outsets: BTreeMap<RasterKey, Outset>,
    tick: u64,
    max_bytes: usize,
    max_entries: usize,
    stats: RasterCacheStats,
}

impl Default for RasterCache {
    fn default() -> Self {
        Self::with_bounds(RASTER_CACHE_MAX_BYTES, RASTER_CACHE_MAX_ENTRIES)
    }
}

impl RasterCache {
    pub(crate) fn with_bounds(max_bytes: usize, max_entries: usize) -> Self {
        Self {
            slots: BTreeMap::new(),
            recency: BTreeMap::new(),
            outsets: BTreeMap::new(),
            tick: 0,
            max_bytes,
            max_entries,
            stats: RasterCacheStats::default(),
        }
    }

    pub(crate) const fn stats(&self) -> RasterCacheStats {
        self.stats
    }

    pub(super) fn outset(&self, text: RasterKey) -> Option<Outset> {
        self.outsets.get(&text).copied()
    }

    pub(super) fn keep_outset(&mut self, text: RasterKey, outset: Outset) {
        if self.outsets.len() >= MAX_OUTSETS {
            self.outsets.clear();
        }
        self.outsets.insert(text, outset);
    }

    /// Return the cached output for `key` and mark it most recently used.
    pub(super) fn get(&mut self, key: RasterKey) -> Option<RasterOutput> {
        let tick = self.next_tick();
        let slot = self.slots.get_mut(&key)?;
        self.recency.remove(&slot.tick);
        slot.tick = tick;
        self.recency.insert(tick, key);
        self.stats.hits = self.stats.hits.saturating_add(1);
        Some(slot.output.clone())
    }

    /// Retain a freshly rasterized output, then evict least-recently-used
    /// groups until the bounds hold. Groups touched this frame are the newest
    /// and are dropped last.
    pub(super) fn insert(&mut self, key: RasterKey, output: RasterOutput) {
        self.stats.rasters = self.stats.rasters.saturating_add(1);
        let tick = self.next_tick();
        self.stats.bytes = self.stats.bytes.saturating_add(output.bytes());
        if let Some(old) = self.slots.insert(key, Slot { output, tick }) {
            self.recency.remove(&old.tick);
            self.stats.bytes = self.stats.bytes.saturating_sub(old.output.bytes());
        }
        self.recency.insert(tick, key);
        while self.slots.len() > self.max_entries || self.stats.bytes > self.max_bytes {
            let Some((_, oldest)) = self.recency.pop_first() else { break };
            if let Some(slot) = self.slots.remove(&oldest) {
                self.stats.bytes = self.stats.bytes.saturating_sub(slot.output.bytes());
                self.stats.evictions = self.stats.evictions.saturating_add(1);
            }
        }
        self.stats.entries = self.slots.len();
    }

    fn next_tick(&mut self) -> u64 {
        self.tick = self.tick.saturating_add(1);
        self.tick
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PaintResourceRef;

    fn key(value: u64) -> RasterKey {
        RasterKey::from_parts(value, value)
    }

    fn surface(id: u64, side: u32) -> RasterOutput {
        let bytes = vec![255; usize::try_from(side * side * 4).expect("size")];
        let resource = PaintResourceRef::image(id, id).expect("resource");
        RasterOutput::surface(
            GraphicsFrameResource::new(resource, side, side, bytes).expect("surface"),
        )
    }

    #[test]
    fn least_recently_used_group_is_evicted_when_bytes_are_exceeded() {
        // Three 4x4 surfaces are 64 bytes each; two fit.
        let mut cache = RasterCache::with_bounds(128, 16);
        cache.insert(key(1), surface(1, 4));
        cache.insert(key(2), surface(2, 4));
        assert!(cache.get(key(1)).is_some(), "touching key 1 makes key 2 the oldest");
        cache.insert(key(3), surface(3, 4));
        assert!(cache.get(key(2)).is_none(), "the untouched group was evicted");
        assert!(cache.get(key(1)).is_some());
        assert!(cache.get(key(3)).is_some());
        let stats = cache.stats();
        assert_eq!((stats.entries, stats.bytes, stats.evictions), (2, 128, 1));
    }

    #[test]
    fn entry_bound_applies_to_blank_groups_and_replacement_keeps_bytes_exact() {
        let mut cache = RasterCache::with_bounds(1 << 20, 2);
        cache.insert(key(1), RasterOutput::Blank);
        cache.insert(key(2), RasterOutput::Blank);
        cache.insert(key(3), RasterOutput::Blank);
        assert!(cache.get(key(1)).is_none());
        assert_eq!(cache.stats().entries, 2);
        cache.insert(key(2), surface(2, 4));
        cache.insert(key(2), surface(2, 4));
        assert_eq!(cache.stats().bytes, 64, "replacing an entry does not double count it");
    }
}
