//! Bounded cache of intrinsic grid measurements with residency counters.

use super::{
    BTreeMap, GridIntrinsicCacheKey, GridIntrinsicConstraints, GridIntrinsicContribution,
    GridIntrinsicError, GridIntrinsicItem, GridIntrinsicLimits, GridIntrinsicMeasurer,
    validate_constraints, validate_item,
};

/// Counters and current residency for intrinsic measurements.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct GridIntrinsicCacheStats {
    /// Current resident entry count.
    pub entries: usize,
    /// Successful cache lookups.
    pub hits: usize,
    /// Failed cache lookups.
    pub misses: usize,
    /// Entries evicted to satisfy the bound.
    pub evictions: usize,
    /// Entries removed by selective invalidation.
    pub invalidations: usize,
    /// Hook calls performed after cache misses.
    pub measurements: usize,
}

#[derive(Clone, Copy, Debug)]
struct CacheEntry {
    value: GridIntrinsicContribution,
    stamp: u64,
}

/// Bounded deterministic cache for grid intrinsic measurements.
#[derive(Clone, Debug)]
pub struct GridIntrinsicCache {
    limits: GridIntrinsicLimits,
    entries: BTreeMap<GridIntrinsicCacheKey, CacheEntry>,
    latest: BTreeMap<u64, (u64, u64, u64)>,
    next_stamp: u64,
    stats: GridIntrinsicCacheStats,
}

impl GridIntrinsicCache {
    /// Construct an empty cache with canonical limits.
    #[must_use]
    pub fn new() -> Self {
        Self::unvalidated(GridIntrinsicLimits::default())
    }

    /// Construct an empty cache with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` contains an unsupported bound.
    pub fn with_limits(limits: GridIntrinsicLimits) -> Result<Self, GridIntrinsicError> {
        limits.validate()?;
        Ok(Self::unvalidated(limits))
    }

    pub(super) fn unvalidated(limits: GridIntrinsicLimits) -> Self {
        Self {
            limits,
            entries: BTreeMap::new(),
            latest: BTreeMap::new(),
            next_stamp: 0,
            stats: GridIntrinsicCacheStats::default(),
        }
    }

    /// Return the configured cache limits.
    #[must_use]
    pub const fn limits(&self) -> GridIntrinsicLimits {
        self.limits
    }

    /// Return counters and current bounded residency.
    #[must_use]
    pub fn stats(&self) -> GridIntrinsicCacheStats {
        let mut stats = self.stats;
        stats.entries = self.entries.len();
        stats
    }

    /// Look up a measurement by its complete key.
    pub fn get(&mut self, key: GridIntrinsicCacheKey) -> Option<GridIntrinsicContribution> {
        if self.limits.validate().is_err()
            || validate_item(key.item).is_err()
            || validate_constraints(key.constraints, self.limits.max_dimension).is_err()
        {
            self.stats.misses = self.stats.misses.saturating_add(1);
            return None;
        }
        let stamp = self.allocate_stamp();
        let Some(entry) = self.entries.get(&key).copied() else {
            self.stats.misses = self.stats.misses.saturating_add(1);
            return None;
        };
        if entry.value.validate(self.limits.max_dimension).is_err() {
            self.entries.remove(&key);
            self.stats.misses = self.stats.misses.saturating_add(1);
            return None;
        }
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.stamp = stamp;
        }
        self.stats.hits = self.stats.hits.saturating_add(1);
        Some(entry.value)
    }

    /// Look up a measurement using item and constraint values.
    pub fn get_for(
        &mut self,
        item: GridIntrinsicItem,
        constraints: GridIntrinsicConstraints,
    ) -> Option<GridIntrinsicContribution> {
        self.get(GridIntrinsicCacheKey::new(item, constraints))
    }

    /// Insert a measurement if it fits the cache bound.
    ///
    /// # Errors
    ///
    /// Returns an error when the cache limits, key, or contribution is
    /// invalid.
    pub fn insert(
        &mut self,
        key: GridIntrinsicCacheKey,
        value: GridIntrinsicContribution,
    ) -> Result<(), GridIntrinsicError> {
        self.limits.validate()?;
        validate_item(key.item)?;
        validate_constraints(key.constraints, self.limits.max_dimension)?;
        value.validate(self.limits.max_dimension)?;
        self.entries.remove(&key);
        while self.entries.len() >= self.limits.max_entries {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(candidate, entry)| (entry.stamp, *candidate))
                .map(|(candidate, _)| *candidate)
            else {
                break;
            };
            self.entries.remove(&oldest_key);
            self.stats.evictions = self.stats.evictions.saturating_add(1);
        }
        let stamp = self.allocate_stamp();
        self.entries.insert(key, CacheEntry { value, stamp });
        Ok(())
    }

    /// Insert a measurement using item and constraint values.
    ///
    /// # Errors
    ///
    /// Returns an error when the cache limits, key, or contribution is
    /// invalid.
    pub fn insert_for(
        &mut self,
        item: GridIntrinsicItem,
        constraints: GridIntrinsicConstraints,
        value: GridIntrinsicContribution,
    ) -> Result<(), GridIntrinsicError> {
        self.insert(GridIntrinsicCacheKey::new(item, constraints), value)
    }

    /// Measure or retrieve one item, updating the deterministic cache.
    ///
    /// # Errors
    ///
    /// Returns an error when the item or constraints are invalid, the hook
    /// fails, or the hook returns an invalid contribution.
    pub fn get_or_measure<M: GridIntrinsicMeasurer + ?Sized>(
        &mut self,
        item: GridIntrinsicItem,
        constraints: GridIntrinsicConstraints,
        measurer: &mut M,
    ) -> Result<GridIntrinsicContribution, GridIntrinsicError> {
        validate_item(item)?;
        validate_constraints(constraints, self.limits.max_dimension)?;
        self.prepare_item(item);
        let key = GridIntrinsicCacheKey::new(item, constraints);
        if let Some(value) = self.get(key) {
            return Ok(value);
        }
        let value = measurer.measure(&item, constraints)?;
        value.validate(self.limits.max_dimension)?;
        self.stats.measurements = self.stats.measurements.saturating_add(1);
        self.insert(key, value)?;
        Ok(value)
    }

    /// Remove every retained entry while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.latest.clear();
    }

    /// Invalidate every generation and profile for one stable item identity.
    pub fn invalidate_identity(&mut self, id: u64) {
        let removed = self.retain(|key| key.item.id != id);
        if removed != 0 {
            self.stats.invalidations = self.stats.invalidations.saturating_add(removed);
        }
        self.latest.remove(&id);
    }

    /// Invalidate all constraints for one item generation.
    pub fn invalidate_item(&mut self, item: GridIntrinsicItem) {
        let removed =
            self.retain(|key| key.item.id != item.id || key.item.generation != item.generation);
        if removed != 0 {
            self.stats.invalidations = self.stats.invalidations.saturating_add(removed);
        }
        if self.latest.get(&item.id).is_some_and(|latest| latest.0 == item.generation) {
            self.latest.remove(&item.id);
        }
    }

    /// Invalidate one exact content revision for an item generation.
    pub fn invalidate_content(&mut self, item: GridIntrinsicItem) {
        let removed = self.retain(|key| {
            key.item.id != item.id
                || key.item.generation != item.generation
                || key.item.content_revision != item.content_revision
        });
        if removed != 0 {
            self.stats.invalidations = self.stats.invalidations.saturating_add(removed);
        }
    }

    fn prepare_item(&mut self, item: GridIntrinsicItem) {
        let signature = (item.generation, item.content_revision, item.profile);
        if self.latest.get(&item.id).copied().is_some_and(|latest| latest != signature) {
            let removed = self.retain(|key| key.item.id != item.id);
            if removed != 0 {
                self.stats.invalidations = self.stats.invalidations.saturating_add(removed);
            }
        }
        self.latest.insert(item.id, signature);
    }

    fn retain(&mut self, keep: impl Fn(&GridIntrinsicCacheKey) -> bool) -> usize {
        let before = self.entries.len();
        self.entries.retain(|key, _| keep(key));
        before.saturating_sub(self.entries.len())
    }

    fn allocate_stamp(&mut self) -> u64 {
        let stamp = self.next_stamp;
        self.next_stamp = self.next_stamp.wrapping_add(1);
        stamp
    }
}

impl Default for GridIntrinsicCache {
    fn default() -> Self {
        Self::new()
    }
}
