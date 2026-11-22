//! Bounded cache of intrinsic leaf measurements keyed by node revision and content shape.

use std::collections::{BTreeMap, BTreeSet};

use super::limits::{IntrinsicMeasurementLimits, IntrinsicMeasurementStats, LayoutError};
use super::model::LayoutSize;

/// Identity of one leaf measurement: the node revision, the measured content shape, and
/// the sizing constraints the layout runtime asked under.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub(crate) struct IntrinsicMeasurementKey {
    node_id: u64,
    generation: u64,
    content_revision: u64,
    profile: u64,
    shape: u64,
    known: [u64; 2],
    available: [u64; 2],
}

impl IntrinsicMeasurementKey {
    pub(crate) const fn leaf(
        node_id: u64,
        generation: u64,
        content_revision: u64,
        profile: u64,
        shape: u64,
        known: [u64; 2],
        available: [u64; 2],
    ) -> Self {
        Self { node_id, generation, content_revision, profile, shape, known, available }
    }
}

#[derive(Clone, Copy, Debug)]
struct IntrinsicCacheEntry {
    value: LayoutSize,
    weight: usize,
    last_used: u64,
}

/// A bounded deterministic cache for native intrinsic measurements.
#[derive(Clone, Debug)]
pub struct IntrinsicMeasurementCache {
    limits: IntrinsicMeasurementLimits,
    entries: BTreeMap<IntrinsicMeasurementKey, IntrinsicCacheEntry>,
    // Keep the common non-evicting path map-only; materialize the index on the first bound hit.
    eviction_order: Option<BTreeSet<(u64, IntrinsicMeasurementKey)>>,
    // Keys per node id, so invalidating one node costs its own entries, not the whole cache.
    by_node: BTreeMap<u64, BTreeSet<IntrinsicMeasurementKey>>,
    weight: usize,
    tick: u64,
    hits: usize,
    misses: usize,
    evictions: usize,
    visits: usize,
}

impl IntrinsicMeasurementCache {
    /// Construct an empty cache with default protocol-aligned budgets.
    #[must_use]
    pub fn new() -> Self {
        Self {
            limits: IntrinsicMeasurementLimits::default(),
            entries: BTreeMap::new(),
            eviction_order: None,
            by_node: BTreeMap::new(),
            weight: 0,
            tick: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
            visits: 0,
        }
    }

    /// Construct an empty cache with injected budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` contains an unsupported budget.
    pub fn with_limits(limits: IntrinsicMeasurementLimits) -> Result<Self, LayoutError> {
        limits.validate()?;
        Ok(Self::unvalidated(limits))
    }

    /// Create a cache with the supplied limits without checking them.
    #[must_use]
    pub fn unvalidated(limits: IntrinsicMeasurementLimits) -> Self {
        Self {
            limits,
            entries: BTreeMap::new(),
            eviction_order: None,
            by_node: BTreeMap::new(),
            weight: 0,
            tick: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
            visits: 0,
        }
    }

    /// Return the budgets enforced by this cache.
    #[must_use]
    pub const fn limits(&self) -> IntrinsicMeasurementLimits {
        self.limits
    }

    /// Return current resident size and cumulative counters.
    #[must_use]
    pub fn stats(&self) -> IntrinsicMeasurementStats {
        IntrinsicMeasurementStats {
            entries: self.entries.len(),
            weight: self.weight,
            hits: self.hits,
            misses: self.misses,
            evictions: self.evictions,
            visits: self.visits,
        }
    }

    /// Move every entry out to the returned cache, leaving this one empty with the same budgets
    /// and cumulative counters. The memo is keyed by its inputs, so an empty one is correct.
    #[must_use]
    pub fn take_entries(&mut self) -> Self {
        let rest = Self {
            limits: self.limits,
            entries: BTreeMap::new(),
            eviction_order: None,
            by_node: BTreeMap::new(),
            weight: 0,
            tick: self.tick,
            hits: self.hits,
            misses: self.misses,
            evictions: self.evictions,
            visits: self.visits,
        };
        std::mem::replace(self, rest)
    }

    /// Remove every cached result while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.eviction_order = None;
        self.by_node.clear();
        self.weight = 0;
    }

    /// Invalidate every generation of one stable node identity.
    pub fn invalidate_identity(&mut self, node_id: u64) {
        let Some(keys) = self.by_node.remove(&node_id) else { return };
        for key in &keys {
            self.remove_indexed(key);
        }
    }

    /// Invalidate one generation-checked node identity.
    pub fn invalidate_node(&mut self, node_id: u64, generation: u64) {
        let Some(keys) = self.by_node.get(&node_id) else { return };
        let doomed: Vec<_> =
            keys.iter().filter(|key| key.generation == generation).copied().collect();
        for key in &doomed {
            self.remove_entry(key);
        }
    }

    /// Remove an entry whose `by_node` slot the caller already took.
    fn remove_indexed(&mut self, key: &IntrinsicMeasurementKey) {
        let Some(entry) = self.entries.remove(key) else { return };
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.remove(&(entry.last_used, *key));
        }
        self.weight = self.weight.saturating_sub(entry.weight);
    }

    fn remove_entry(&mut self, key: &IntrinsicMeasurementKey) -> Option<IntrinsicCacheEntry> {
        let entry = self.entries.remove(key)?;
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.remove(&(entry.last_used, *key));
        }
        if let Some(keys) = self.by_node.get_mut(&key.node_id) {
            keys.remove(key);
            if keys.is_empty() {
                self.by_node.remove(&key.node_id);
            }
        }
        self.weight = self.weight.saturating_sub(entry.weight);
        Some(entry)
    }

    fn ensure_eviction_order(&mut self) {
        if self.eviction_order.is_none() {
            self.eviction_order =
                Some(self.entries.iter().map(|(key, entry)| (entry.last_used, *key)).collect());
        }
    }

    pub(crate) fn record_visit(&mut self) {
        self.visits = self.visits.saturating_add(1);
    }

    pub(crate) fn get(&mut self, key: &IntrinsicMeasurementKey) -> Option<LayoutSize> {
        let next_tick = self.tick.saturating_add(1);
        self.tick = next_tick;
        let Some(entry) = self.entries.get(key).copied() else {
            self.misses = self.misses.saturating_add(1);
            return None;
        };
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.remove(&(entry.last_used, *key));
            if let Some(entry) = self.entries.get_mut(key) {
                entry.last_used = next_tick;
            }
            eviction_order.insert((next_tick, *key));
        } else if let Some(entry) = self.entries.get_mut(key) {
            entry.last_used = next_tick;
        }
        self.hits = self.hits.saturating_add(1);
        Some(entry.value)
    }

    pub(crate) fn insert(
        &mut self,
        key: &IntrinsicMeasurementKey,
        value: LayoutSize,
        weight: usize,
    ) {
        let weight = weight.max(1);
        if weight > self.limits.max_weight {
            return;
        }
        self.remove_entry(key);
        while self.entries.len() >= self.limits.max_entries
            || self.weight.saturating_add(weight) > self.limits.max_weight
        {
            self.ensure_eviction_order();
            let Some((_, oldest_key)) =
                self.eviction_order.as_ref().and_then(|order| order.iter().next().copied())
            else {
                break;
            };
            self.remove_entry(&oldest_key);
            self.evictions = self.evictions.saturating_add(1);
        }
        let last_used = self.tick.saturating_add(1);
        self.tick = last_used;
        self.entries.insert(*key, IntrinsicCacheEntry { value, weight, last_used });
        if let Some(eviction_order) = self.eviction_order.as_mut() {
            eviction_order.insert((last_used, *key));
        }
        self.by_node.entry(key.node_id).or_default().insert(*key);
        self.weight = self.weight.saturating_add(weight);
    }
}

impl Default for IntrinsicMeasurementCache {
    fn default() -> Self {
        Self::new()
    }
}
