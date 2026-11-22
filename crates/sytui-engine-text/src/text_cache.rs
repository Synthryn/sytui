//! Bounded, profile-aware caches for Unicode text materialization.
//!
//! Cache keys retain the exact admitted source bytes and profile identity, so
//! digest or hash collisions cannot authorize a stale value.  A small explicit
//! LRU order makes eviction deterministic without exposing a cache dependency.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;

use crate::{
    TextRun, TextRunBuffer, TextRunError, UnicodeInputError, UnicodeProfile, UnicodeText,
    try_segment_utf8,
};

/// Maximum resident cache weight used by the default constructor.
pub const DEFAULT_TEXT_CACHE_WEIGHT: usize = 4 * 1024 * 1024;
/// Maximum resident cache entries used by the default constructor.
pub const DEFAULT_TEXT_CACHE_ENTRIES: usize = 256;

/// Cache operation counters and current resident usage.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TextCacheStats {
    /// Number of lookups that returned a resident value.
    pub hits: usize,
    /// Number of lookups that required materialization.
    pub misses: usize,
    /// Number of resident entries evicted by the bounds.
    pub evictions: usize,
    /// Number of values too large to admit into the cache.
    pub rejected: usize,
    /// Current resident entry count.
    pub entries: usize,
    /// Current weighted resident cost.
    pub weight: usize,
}

/// Errors returned by bounded cache operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum TextCacheError {
    /// The cache budget is zero or otherwise invalid.
    InvalidBudget {
        /// Requested entry budget.
        entries: usize,
        /// Requested weight budget.
        weight: usize,
    },
    /// The source exceeded the Unicode admission bound.
    Input(UnicodeInputError),
    /// Run materialization failed at the text-run boundary.
    Runs(TextRunError),
}

impl fmt::Display for TextCacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBudget { entries, weight } => {
                write!(f, "text cache budget must be non-zero (entries={entries}, weight={weight})")
            }
            Self::Input(error) => error.fmt(f),
            Self::Runs(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for TextCacheError {}

impl From<UnicodeInputError> for TextCacheError {
    fn from(error: UnicodeInputError) -> Self {
        Self::Input(error)
    }
}

impl From<TextRunError> for TextCacheError {
    fn from(error: TextRunError) -> Self {
        Self::Runs(error)
    }
}

/// A bounded cache shared by Unicode segmentation, width, and text-run work.
#[derive(Clone, Debug)]
pub struct TextCache {
    max_entries: usize,
    max_weight: usize,
    entries: BTreeMap<CacheKey, CacheEntry>,
    order: VecDeque<CacheEntryId>,
    next_entry_id: CacheEntryId,
    stats: TextCacheStats,
}

impl Default for TextCache {
    fn default() -> Self {
        Self {
            max_entries: DEFAULT_TEXT_CACHE_ENTRIES,
            max_weight: DEFAULT_TEXT_CACHE_WEIGHT,
            entries: BTreeMap::new(),
            order: VecDeque::new(),
            next_entry_id: CacheEntryId(0),
            stats: TextCacheStats::default(),
        }
    }
}

impl TextCache {
    /// Construct a cache with explicit entry and weighted-byte bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either configured budget is zero.
    pub fn new(max_entries: usize, max_weight: usize) -> Result<Self, TextCacheError> {
        if max_entries == 0 || max_weight == 0 {
            return Err(TextCacheError::InvalidBudget { entries: max_entries, weight: max_weight });
        }
        Ok(Self {
            max_entries,
            max_weight,
            entries: BTreeMap::new(),
            order: VecDeque::new(),
            next_entry_id: CacheEntryId(0),
            stats: TextCacheStats::default(),
        })
    }

    /// Return the configured entry bound.
    #[must_use]
    pub const fn max_entries(&self) -> usize {
        self.max_entries
    }

    /// Return the configured weighted-byte bound.
    #[must_use]
    pub const fn max_weight(&self) -> usize {
        self.max_weight
    }

    /// Return a snapshot of counters and current resident usage.
    #[must_use]
    pub fn stats(&self) -> TextCacheStats {
        let mut stats = self.stats;
        stats.entries = self.entries.len();
        stats.weight = self.resident_weight();
        stats
    }

    /// Segment and cache a bounded source using one Unicode profile.
    ///
    /// # Errors
    ///
    /// Returns an error when the source or Unicode profile is invalid.
    pub fn segment(
        &mut self,
        input: &[u8],
        profile: UnicodeProfile,
    ) -> Result<UnicodeText, TextCacheError> {
        validate_input(input)?;
        let key = CacheKey::source(CacheKind::Segmentation, input, profile);
        if let Some(CacheValue::Segmentation(value)) = self.get(&key) {
            return Ok(value);
        }
        let value = try_segment_utf8(input, profile)?;
        self.insert(key, CacheValue::Segmentation(value.clone()));
        Ok(value)
    }

    /// Measure the maximum logical-line width and cache the result.
    ///
    /// # Errors
    ///
    /// Returns an error when the source or Unicode profile is invalid.
    pub fn width(
        &mut self,
        input: &[u8],
        profile: UnicodeProfile,
    ) -> Result<usize, TextCacheError> {
        validate_input(input)?;
        let key = CacheKey::source(CacheKind::Width, input, profile);
        if let Some(CacheValue::Width(value)) = self.get(&key) {
            return Ok(value);
        }
        let segmented = self.segment(input, profile)?;
        let mut width = 0usize;
        let mut maximum = 0usize;
        for cluster in segmented.clusters() {
            if cluster.kind == crate::UnicodeClusterKind::HardBreak {
                maximum = maximum.max(width);
                width = 0;
            } else {
                width = width.saturating_add(cluster.width);
            }
        }
        let value = maximum.max(width);
        self.insert(key, CacheValue::Width(value));
        Ok(value)
    }

    /// Materialize and cache immutable styled runs for later frame layouts.
    ///
    /// # Errors
    ///
    /// Returns an error when the runs or Unicode profile exceed configured bounds.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn runs(
        &mut self,
        runs: &[TextRun],
        profile: UnicodeProfile,
    ) -> Result<TextRunBuffer, TextCacheError> {
        crate::unicode::validate_unicode_profile(profile)
            .map_err(|_| TextCacheError::Runs(TextRunError::InvalidProfile))?;
        validate_runs(runs)?;
        let payload = run_payload(runs);
        let key = CacheKey::payload(CacheKind::Runs, payload, profile);
        if let Some(CacheValue::Runs(value)) = self.get(&key) {
            return Ok(value);
        }
        let value = TextRunBuffer::new(runs, profile)?;
        self.insert(key, CacheValue::Runs(value.clone()));
        Ok(value)
    }

    /// Remove all cached values while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
    }

    /// Remove cached values belonging to one profile revision.
    pub fn invalidate_profile(&mut self, profile: UnicodeProfile) {
        let profile_key = ProfileKey::from(profile);
        let keys = self
            .entries
            .keys()
            .filter(|key| key.profile == profile_key)
            .cloned()
            .collect::<Vec<_>>();
        for key in keys {
            self.remove(&key);
        }
    }

    /// Remove segmentation and width values for one exact source/profile pair.
    pub fn invalidate_source(&mut self, input: &[u8], profile: UnicodeProfile) {
        for kind in [CacheKind::Segmentation, CacheKind::Width] {
            self.remove(&CacheKey::source(kind, input, profile));
        }
    }

    fn get(&mut self, key: &CacheKey) -> Option<CacheValue> {
        let value = self.entries.get(key).map(|entry| (entry.id, entry.value.clone()));
        if let Some((id, value)) = value {
            self.touch(id);
            self.stats.hits = self.stats.hits.saturating_add(1);
            Some(value)
        } else {
            self.stats.misses = self.stats.misses.saturating_add(1);
            None
        }
    }

    fn insert(&mut self, key: CacheKey, value: CacheValue) {
        let weight = key.weight().saturating_add(value.weight());
        if weight > self.max_weight {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return;
        }
        self.remove(&key);
        while self.entries.len() >= self.max_entries
            || self.resident_weight().saturating_add(weight) > self.max_weight
        {
            let Some(oldest) = self.order.pop_front() else { break };
            let oldest_key = self
                .entries
                .iter()
                .find(|(_, entry)| entry.id == oldest)
                .map(|(key, _)| key.clone());
            if let Some(oldest_key) = oldest_key {
                self.entries.remove(&oldest_key);
                self.stats.evictions = self.stats.evictions.saturating_add(1);
            }
        }
        let id = self.allocate_entry_id();
        self.order.push_back(id);
        self.entries.insert(key, CacheEntry { id, value });
    }

    fn resident_weight(&self) -> usize {
        self.entries.iter().fold(0usize, |total, (key, entry)| {
            total.saturating_add(key.weight().saturating_add(entry.value.weight()))
        })
    }

    fn touch(&mut self, id: CacheEntryId) {
        if let Some(index) = self.order.iter().position(|candidate| *candidate == id) {
            self.order.remove(index);
        }
        self.order.push_back(id);
    }

    fn remove(&mut self, key: &CacheKey) {
        if let Some(entry) = self.entries.remove(key)
            && let Some(index) = self.order.iter().position(|candidate| *candidate == entry.id)
        {
            self.order.remove(index);
        }
    }

    fn allocate_entry_id(&mut self) -> CacheEntryId {
        loop {
            let id = self.next_entry_id;
            self.next_entry_id = CacheEntryId(self.next_entry_id.0.wrapping_add(1));
            if !self.order.contains(&id) {
                return id;
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CacheEntryId(u64);

#[derive(Clone, Debug)]
struct CacheEntry {
    id: CacheEntryId,
    value: CacheValue,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct ProfileKey {
    id: &'static str,
    hash: &'static str,
    unicode_version: &'static str,
    grapheme_revision: &'static str,
    line_break_revision: &'static str,
    east_asian_width_revision: &'static str,
    ambiguous_width: u8,
    tab_size: usize,
}

impl From<UnicodeProfile> for ProfileKey {
    fn from(profile: UnicodeProfile) -> Self {
        Self {
            id: profile.id,
            hash: profile.hash,
            unicode_version: profile.unicode_version,
            grapheme_revision: profile.grapheme_revision,
            line_break_revision: profile.line_break_revision,
            east_asian_width_revision: profile.east_asian_width_revision,
            ambiguous_width: profile.ambiguous_width,
            tab_size: profile.tab_size,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum CacheKind {
    Segmentation,
    Width,
    Runs,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct CacheKey {
    kind: CacheKind,
    profile: ProfileKey,
    payload: Vec<u8>,
}

impl CacheKey {
    fn source(kind: CacheKind, input: &[u8], profile: UnicodeProfile) -> Self {
        Self::payload(kind, input.to_vec(), profile)
    }

    fn payload(kind: CacheKind, payload: Vec<u8>, profile: UnicodeProfile) -> Self {
        Self { kind, profile: ProfileKey::from(profile), payload }
    }

    fn weight(&self) -> usize {
        64usize.saturating_add(self.payload.len())
    }
}

#[derive(Clone, Debug)]
enum CacheValue {
    Segmentation(UnicodeText),
    Width(usize),
    Runs(TextRunBuffer),
}

impl CacheValue {
    fn weight(&self) -> usize {
        match self {
            Self::Segmentation(value) => {
                64usize.saturating_add(value.source_length()).saturating_add(
                    value.clusters().iter().fold(0usize, |total, cluster| {
                        total.saturating_add(cluster_weight(cluster))
                    }),
                )
            }
            Self::Width(_) => 32,
            Self::Runs(value) => std::mem::size_of::<Self>().saturating_add(value.cache_weight()),
        }
    }
}

fn cluster_weight(cluster: &crate::UnicodeCluster) -> usize {
    48usize.saturating_add(cluster.text.len())
}

fn run_payload(runs: &[TextRun]) -> Vec<u8> {
    let mut payload = Vec::new();
    for run in runs {
        payload.extend_from_slice(&run.style().id().to_le_bytes());
        payload.extend_from_slice(&run.style().link().to_le_bytes());
        payload.extend_from_slice(&(run.bytes().len() as u64).to_le_bytes());
        payload.extend_from_slice(run.bytes());
        run.append_cache_key(&mut payload);
    }
    payload
}

fn validate_input(input: &[u8]) -> Result<(), TextCacheError> {
    if input.len() > crate::MAX_UNICODE_INPUT_BYTES {
        return Err(TextCacheError::Input(UnicodeInputError::new(
            input.len(),
            crate::MAX_UNICODE_INPUT_BYTES,
        )));
    }
    Ok(())
}

fn validate_runs(runs: &[TextRun]) -> Result<(), TextCacheError> {
    if runs.len() > crate::MAX_TEXT_RUNS {
        return Err(TextCacheError::Runs(TextRunError::RunLimitExceeded {
            actual: runs.len(),
            maximum: crate::MAX_TEXT_RUNS,
        }));
    }
    for total in [
        runs.iter().try_fold(0usize, |total, run| {
            total.checked_add(run.source_bytes().len()).ok_or(TextCacheError::Runs(
                TextRunError::InputTooLarge {
                    actual: usize::MAX,
                    maximum: crate::MAX_TEXT_BUFFER_BYTES,
                },
            ))
        })?,
        runs.iter().try_fold(0usize, |total, run| {
            total.checked_add(run.bytes().len()).ok_or(TextCacheError::Runs(
                TextRunError::InputTooLarge {
                    actual: usize::MAX,
                    maximum: crate::MAX_TEXT_BUFFER_BYTES,
                },
            ))
        })?,
    ] {
        if total > crate::MAX_TEXT_BUFFER_BYTES {
            return Err(TextCacheError::Runs(TextRunError::InputTooLarge {
                actual: total,
                maximum: crate::MAX_TEXT_BUFFER_BYTES,
            }));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_TEXT_CACHE_ENTRIES, TextCache, TextCacheError};
    use crate::{
        CJK_WIDE_UNICODE_PROFILE, TextRun, TextStyle, UnicodeProfile, default_unicode_profile,
    };

    #[test]
    fn segmentation_and_width_hits_reuse_profiled_values() {
        let mut cache = TextCache::new(8, 16 * 1024).expect("cache");
        let profile = default_unicode_profile();
        let first = cache.segment("a界".as_bytes(), profile).expect("segment");
        let second = cache.segment("a界".as_bytes(), profile).expect("segment hit");
        assert_eq!(first, second);
        assert_eq!(cache.width("a界".as_bytes(), profile).expect("width"), 3);
        assert_eq!(cache.width("a界".as_bytes(), profile).expect("width hit"), 3);
        let stats = cache.stats();
        assert!(stats.hits >= 3);
        assert!(stats.misses >= 2);
    }

    #[test]
    fn profile_identity_and_payload_prevent_cross_profile_reuse() {
        let mut cache = TextCache::new(8, 16 * 1024).expect("cache");
        assert_eq!(cache.width("·".as_bytes(), default_unicode_profile()).expect("narrow"), 1);
        assert_eq!(cache.width("·".as_bytes(), CJK_WIDE_UNICODE_PROFILE).expect("wide"), 2);
        assert_eq!(cache.stats().entries, 4);
    }

    #[test]
    fn profile_revisions_are_keyed_and_forged_profiles_fail_closed() {
        let mut cache = TextCache::new(8, 16 * 1024).expect("cache");
        let profile = default_unicode_profile();
        let revised = UnicodeProfile { grapheme_revision: "48", ..profile };

        assert_ne!(super::ProfileKey::from(profile), super::ProfileKey::from(revised));
        assert!(matches!(
            cache.segment(b"a", revised),
            Err(TextCacheError::Input(error)) if error.is_profile_invalid()
        ));

        cache.segment(b"a", profile).expect("base profile");
        cache.segment(b"a", CJK_WIDE_UNICODE_PROFILE).expect("canonical profile");
        assert_eq!(cache.stats().entries, 2);

        cache.invalidate_profile(CJK_WIDE_UNICODE_PROFILE);
        assert_eq!(cache.stats().entries, 1);
        cache.invalidate_profile(profile);
        assert_eq!(cache.stats().entries, 0);
    }

    #[test]
    fn weighted_lru_eviction_and_clear_are_deterministic() {
        let mut cache = TextCache::new(2, 512).expect("cache");
        let profile = default_unicode_profile();
        cache.segment(b"one", profile).expect("one");
        cache.segment(b"two", profile).expect("two");
        let before = cache.stats();
        cache.segment(b"three", profile).expect("three");
        assert!(cache.stats().evictions > before.evictions);
        cache.clear();
        assert_eq!(cache.stats().entries, 0);
        assert_eq!(cache.stats().weight, 0);
    }

    #[test]
    fn run_cache_and_profile_invalidation_are_bounded() {
        let mut cache = TextCache::new(DEFAULT_TEXT_CACHE_ENTRIES, 32 * 1024).expect("cache");
        let profile = default_unicode_profile();
        let runs = [TextRun::new("abc", TextStyle::new(7)).expect("run")];
        let first = cache.runs(&runs, profile).expect("runs");
        let second = cache.runs(&runs, profile).expect("run hit");
        assert_eq!(first, second);
        cache.invalidate_profile(profile);
        assert_eq!(cache.stats().entries, 0);
    }

    #[test]
    fn run_cache_key_retains_source_mapping_metadata() {
        let profile = default_unicode_profile();
        let tracked = [TextRun::new("x", TextStyle::new(7)).expect("tracked run")];
        let mapped = [TextRun::new_with_source_map(
            "x",
            "界",
            vec![crate::text_runs::SourceMapRange {
                display_start: 0,
                display_end: 1,
                source_start: 0,
                source_end: 3,
            }],
            TextStyle::new(7),
        )
        .expect("mapped run")];
        let mut cache = TextCache::new(4, 64 * 1024).expect("cache");

        cache.runs(&tracked, profile).expect("tracked cache entry");
        cache.runs(&mapped, profile).expect("mapped cache entry");

        assert_eq!(cache.stats().entries, 2);
    }

    #[test]
    fn run_cache_weight_includes_materialized_atom_amplification() {
        let input = "a".repeat(128);
        let runs = [TextRun::new(&input, TextStyle::new(7)).expect("run")];
        let mut cache = TextCache::new(8, 64 * 1024).expect("cache");

        cache.runs(&runs, default_unicode_profile()).expect("runs");
        let stats = cache.stats();

        assert_eq!(stats.entries, 1);
        assert!(stats.weight > input.len().saturating_mul(4));
    }

    #[test]
    fn run_cache_materialized_weight_drives_bounded_eviction() {
        let input = "a".repeat(64);
        let first = [TextRun::new(&input, TextStyle::new(1)).expect("first run")];
        let second = [TextRun::new(&input, TextStyle::new(2)).expect("second run")];
        let profile = default_unicode_profile();

        let mut probe = TextCache::new(8, 64 * 1024).expect("probe cache");
        probe.runs(&first, profile).expect("probe run");
        let one_entry_weight = probe.stats().weight;
        let max_weight = one_entry_weight.saturating_mul(2).saturating_sub(1);
        let mut cache = TextCache::new(8, max_weight).expect("bounded cache");

        cache.runs(&first, profile).expect("first run");
        cache.runs(&second, profile).expect("second run");
        let stats = cache.stats();

        assert_eq!(stats.entries, 1);
        assert!(stats.evictions >= 1);
        assert!(stats.weight <= max_weight);
    }

    #[test]
    fn large_payload_lru_order_does_not_exceed_weight_budget() {
        let first = vec![b'a'; 8 * 1024];
        let second = vec![b'b'; first.len()];
        let profile = default_unicode_profile();
        let mut probe = TextCache::new(4, 1024 * 1024).expect("probe cache");
        probe.segment(&first, profile).expect("probe segment");
        let max_weight = probe.stats().weight;
        let mut cache = TextCache::new(4, max_weight).expect("bounded cache");

        cache.segment(&first, profile).expect("first segment");
        let first_stats = cache.stats();
        assert_eq!(first_stats.entries, 1);
        assert_eq!(first_stats.weight, max_weight);
        assert!(first_stats.weight <= cache.max_weight());
        assert_eq!(cache.order.len(), first_stats.entries);
        assert!(std::mem::size_of::<super::CacheEntryId>() < first.len());

        cache.segment(&second, profile).expect("second segment");
        let second_stats = cache.stats();
        assert_eq!(second_stats.entries, 1);
        assert!(second_stats.weight <= cache.max_weight());
        assert!(second_stats.evictions >= 1);
    }

    #[test]
    fn invalid_budgets_fail_before_allocation() {
        assert!(matches!(TextCache::new(0, 1), Err(TextCacheError::InvalidBudget { .. })));
        assert!(matches!(TextCache::new(1, 0), Err(TextCacheError::InvalidBudget { .. })));
    }

    #[test]
    fn oversized_sources_fail_before_cache_admission() {
        let mut cache = TextCache::default();
        let input = vec![b'x'; crate::MAX_UNICODE_INPUT_BYTES + 1];
        assert!(matches!(
            cache.segment(&input, default_unicode_profile()),
            Err(TextCacheError::Input(_))
        ));
        assert_eq!(cache.stats().entries, 0);
        assert_eq!(cache.stats().misses, 0);
    }
}
