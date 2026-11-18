//! Bounded retained-frame cache with logarithmic lookups and eviction.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use crate::{CompositeFrame, UnicodeProfile};

/// Default maximum number of retained render results.
pub const DEFAULT_RENDER_CACHE_ENTRIES: usize = 8;
/// Default weighted resident-byte budget for retained render results.
pub const DEFAULT_RENDER_CACHE_WEIGHT: usize = 16 * 1024 * 1024;

/// Stable key for one revision/profile/viewport render result.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct RenderCacheKey {
    revision: u64,
    columns: u16,
    profile_hash: &'static str,
    graphics_layer: bool,
    color_depth: u8,
}

impl RenderCacheKey {
    /// Construct a key from the accepted revision and frame options.
    #[must_use]
    pub const fn new(revision: u64, columns: u16, profile: UnicodeProfile) -> Self {
        Self {
            revision,
            columns,
            profile_hash: profile.hash,
            graphics_layer: false,
            color_depth: 0,
        }
    }

    /// Distinguish a cell layer composed under Kitty graphics, which omits
    /// surfaces the graphics backend paints.
    #[must_use]
    pub const fn with_graphics_layer(mut self, graphics_layer: bool) -> Self {
        self.graphics_layer = graphics_layer;
        self
    }

    /// Distinguish composites lowered for different color depths: the cell
    /// layer quantizes sampled and composited colors to the depth it targets,
    /// and a composite without colors cannot composite group opacity.
    #[must_use]
    pub const fn with_color_depth(mut self, depth: crate::AnsiColorDepth) -> Self {
        self.color_depth = match depth {
            crate::AnsiColorDepth::Monochrome => 0,
            crate::AnsiColorDepth::Ansi16 => 1,
            crate::AnsiColorDepth::Ansi256 => 2,
            crate::AnsiColorDepth::TrueColor => 3,
        };
        self
    }

    /// Return the accepted revision represented by this key.
    #[must_use]
    pub const fn revision(self) -> u64 {
        self.revision
    }

    /// Return the target viewport width.
    #[must_use]
    pub const fn columns(self) -> u16 {
        self.columns
    }

    /// Return the profile hash used by this key.
    #[must_use]
    pub const fn profile_hash(self) -> &'static str {
        self.profile_hash
    }
}

/// Cache counters and current bounded residency.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RenderCacheStats {
    /// Number of key lookups that returned a resident value.
    pub hits: usize,
    /// Number of key lookups that missed.
    pub misses: usize,
    /// Number of values removed to satisfy entry or weight limits.
    pub evictions: usize,
    /// Number of values rejected because they exceeded the weight limit.
    pub rejected: usize,
    /// Number of resident values.
    pub entries: usize,
    /// Current weighted resident bytes.
    pub weight: usize,
}

/// Errors returned by cache construction.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum RenderCacheError {
    /// A zero entry or byte budget cannot admit any value.
    InvalidBudget {
        /// Requested entry budget.
        entries: usize,
        /// Requested weight budget.
        weight: usize,
    },
}

impl fmt::Display for RenderCacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBudget { entries, weight } => {
                write!(
                    f,
                    "render cache budget must be non-zero (entries={entries}, weight={weight})"
                )
            }
        }
    }
}

impl std::error::Error for RenderCacheError {}

#[derive(Clone, Debug)]
struct CacheEntry {
    value: CompositeFrame,
    weight: usize,
    stamp: u64,
}

/// Bounded LRU cache for composed native frames.
#[derive(Clone, Debug)]
pub struct RenderCache {
    max_entries: usize,
    max_weight: usize,
    entries: BTreeMap<RenderCacheKey, CacheEntry>,
    lru: BTreeSet<(u64, RenderCacheKey)>,
    next_stamp: u64,
    resident_weight: usize,
    stats: RenderCacheStats,
}

impl Default for RenderCache {
    fn default() -> Self {
        Self {
            max_entries: DEFAULT_RENDER_CACHE_ENTRIES,
            max_weight: DEFAULT_RENDER_CACHE_WEIGHT,
            entries: BTreeMap::new(),
            lru: BTreeSet::new(),
            next_stamp: 0,
            resident_weight: 0,
            stats: RenderCacheStats::default(),
        }
    }
}

impl RenderCache {
    /// Construct a cache with explicit entry and weighted-byte limits.
    ///
    /// # Errors
    ///
    /// Returns an error when either configured budget is zero.
    pub fn new(max_entries: usize, max_weight: usize) -> Result<Self, RenderCacheError> {
        if max_entries == 0 || max_weight == 0 {
            return Err(RenderCacheError::InvalidBudget {
                entries: max_entries,
                weight: max_weight,
            });
        }
        Ok(Self { max_entries, max_weight, ..Self::default() })
    }

    /// Return the maximum resident entry count.
    #[must_use]
    pub const fn max_entries(&self) -> usize {
        self.max_entries
    }

    /// Return the weighted resident-byte limit.
    #[must_use]
    pub const fn max_weight(&self) -> usize {
        self.max_weight
    }

    /// Return bounded counters and current residency.
    #[must_use]
    pub fn stats(&self) -> RenderCacheStats {
        let mut stats = self.stats;
        stats.entries = self.entries.len();
        stats.weight = self.resident_weight;
        stats
    }

    /// Return and retain a cloned composed frame for one key.
    pub fn get(&mut self, key: RenderCacheKey) -> Option<CompositeFrame> {
        let value = self.entries.get(&key).map(|entry| entry.value.clone());
        if value.is_some() {
            self.stats.hits = self.stats.hits.saturating_add(1);
            self.touch(key);
        } else {
            self.stats.misses = self.stats.misses.saturating_add(1);
        }
        value
    }

    /// Admit a composed frame if it fits the configured limits.
    pub fn insert(&mut self, key: RenderCacheKey, value: CompositeFrame) -> bool {
        let weight = value.screen().memory_bytes();
        if weight > self.max_weight {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return false;
        }
        self.remove(key);
        while self.entries.len() >= self.max_entries
            || self.resident_weight.saturating_add(weight) > self.max_weight
        {
            let Some((stamp, oldest)) = self.lru.pop_first() else { break };
            if let Some(entry) = self.entries.remove(&oldest) {
                self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                self.stats.evictions = self.stats.evictions.saturating_add(1);
                debug_assert_eq!(entry.stamp, stamp);
            }
        }
        let stamp = self.allocate_stamp();
        self.lru.insert((stamp, key));
        self.resident_weight = self.resident_weight.saturating_add(weight);
        self.entries.insert(key, CacheEntry { value, weight, stamp });
        true
    }

    /// Remove all values while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.lru.clear();
        self.resident_weight = 0;
    }

    /// Remove all values from revisions older than `revision`.
    pub fn invalidate_before(&mut self, revision: u64) {
        let keys =
            self.entries.keys().copied().filter(|key| key.revision < revision).collect::<Vec<_>>();
        for key in keys {
            self.remove(key);
        }
    }

    fn touch(&mut self, key: RenderCacheKey) {
        let Some(old_stamp) = self.entries.get(&key).map(|entry| entry.stamp) else { return };
        self.lru.remove(&(old_stamp, key));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.stamp = stamp;
        }
        self.lru.insert((stamp, key));
    }

    fn remove(&mut self, key: RenderCacheKey) {
        if let Some(entry) = self.entries.remove(&key) {
            self.lru.remove(&(entry.stamp, key));
            self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
        }
    }

    fn allocate_stamp(&mut self) -> u64 {
        let stamp = self.next_stamp;
        self.next_stamp = self.next_stamp.wrapping_add(1);
        stamp
    }
}
