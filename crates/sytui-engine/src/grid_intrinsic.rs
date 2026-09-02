//! Bounded intrinsic measurement for explicit grid tracks.
//!
//! This is the small measurement seam that sits in front of [`GridPlanner`].
//! It measures one explicitly associated item per track, replaces admitted
//! automatic bounds with those measurements, and lets the existing planner
//! perform the final edge arithmetic.  Placement, auto-flow, spans, and
//! implicit tracks intentionally remain outside this module.

use std::collections::BTreeMap;
use std::fmt;

use crate::{
    GridError, GridErrorKind, GridLimits, GridPlan, GridPlanner, GridTrack, LayoutSize,
    MAX_GRID_NESTING, MAX_GRID_TRACKS, MAX_LAYOUT_DIMENSION, StyleLength,
};

/// Maximum explicit items admitted by the intrinsic grid boundary.
pub const MAX_GRID_INTRINSIC_ITEMS: usize = MAX_GRID_TRACKS;
/// Maximum retained measurements in the intrinsic grid cache.
pub const MAX_GRID_INTRINSIC_ENTRIES: usize = MAX_GRID_INTRINSIC_ITEMS * 8;
/// Maximum measurement iterations for one intrinsic grid solve.
pub const MAX_GRID_INTRINSIC_ITERATIONS: usize = 8;

/// Stable identity for one retained grid item.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridIntrinsicIdentity {
    /// Stable item identity.
    pub id: u64,
    /// Current generation for the identity.
    pub generation: u64,
}

impl GridIntrinsicIdentity {
    /// Construct an item identity.
    #[must_use]
    pub const fn new(id: u64, generation: u64) -> Self {
        Self { id, generation }
    }
}

/// Inputs that participate in one intrinsic measurement cache key.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridIntrinsicItem {
    /// Stable item identity.
    pub id: u64,
    /// Current generation for the identity.
    pub generation: u64,
    /// Monotonic content revision.
    pub content_revision: u64,
    /// Host measurement/profile revision.
    pub profile: u64,
}

impl GridIntrinsicItem {
    /// Construct a cacheable intrinsic item descriptor.
    #[must_use]
    pub const fn new(id: u64, generation: u64, content_revision: u64, profile: u64) -> Self {
        Self { id, generation, content_revision, profile }
    }

    /// Return the stable identity represented by this descriptor.
    #[must_use]
    pub const fn identity(self) -> GridIntrinsicIdentity {
        GridIntrinsicIdentity::new(self.id, self.generation)
    }
}

/// Two-dimensional constraints supplied to an intrinsic measurement hook.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridIntrinsicConstraints {
    /// Available inline width in cells.
    pub width: u32,
    /// Available block height in cells.
    pub height: u32,
}

impl GridIntrinsicConstraints {
    /// Construct two-dimensional cell constraints.
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    /// Construct constraints from an existing size.
    #[must_use]
    pub const fn from_size(size: LayoutSize) -> Self {
        Self::new(size.width, size.height)
    }

    /// Return the constraints as a layout size.
    #[must_use]
    pub const fn size(self) -> LayoutSize {
        LayoutSize { width: self.width, height: self.height }
    }
}

/// Bounded minimum and maximum content contributions for one item.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridIntrinsicContribution {
    /// Minimum content contribution in each dimension.
    pub min_content: LayoutSize,
    /// Maximum content contribution in each dimension.
    pub max_content: LayoutSize,
}

impl GridIntrinsicContribution {
    /// Construct a contribution pair; bounds are checked when it is used.
    #[must_use]
    pub const fn new(min_content: LayoutSize, max_content: LayoutSize) -> Self {
        Self { min_content, max_content }
    }

    /// Construct equal minimum and maximum contributions.
    #[must_use]
    pub const fn from_size(size: LayoutSize) -> Self {
        Self::new(size, size)
    }

    /// Validate contribution ordering and dimensions.
    ///
    /// # Errors
    ///
    /// Returns an error when a minimum exceeds a maximum or a dimension is
    /// greater than `max_dimension`.
    pub fn validate(self, max_dimension: u32) -> Result<(), GridIntrinsicError> {
        if self.min_content.width > self.max_content.width
            || self.min_content.height > self.max_content.height
        {
            return Err(GridIntrinsicError::invalid(
                "grid intrinsic minimum content exceeds maximum content",
            ));
        }
        for value in [
            self.min_content.width,
            self.min_content.height,
            self.max_content.width,
            self.max_content.height,
        ] {
            if value > max_dimension {
                return Err(GridIntrinsicError::limit(format!(
                    "grid intrinsic contribution {value} exceeds maximum {max_dimension}"
                )));
            }
        }
        Ok(())
    }
}

/// Compatibility spelling for a content contribution.
pub type GridContentContribution = GridIntrinsicContribution;
/// Compatibility spelling for a track contribution.
pub type GridTrackContribution = GridIntrinsicContribution;
/// Compatibility spelling for an intrinsic measurement result.
pub type GridIntrinsicMeasurement = GridIntrinsicContribution;

/// Stable key used by [`GridIntrinsicCache`].
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridIntrinsicCacheKey {
    /// Item identity, content revision, and measurement profile.
    pub item: GridIntrinsicItem,
    /// Two-dimensional constraints used for the measurement.
    pub constraints: GridIntrinsicConstraints,
}

impl GridIntrinsicCacheKey {
    /// Construct a cache key.
    #[must_use]
    pub const fn new(item: GridIntrinsicItem, constraints: GridIntrinsicConstraints) -> Self {
        Self { item, constraints }
    }
}

/// Compatibility spelling for the intrinsic cache key.
pub type GridIntrinsicKey = GridIntrinsicCacheKey;

/// Limits enforced before intrinsic measurement or grid arithmetic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GridIntrinsicLimits {
    /// Maximum item descriptors accepted by one solve.
    pub max_items: usize,
    /// Maximum retained measurement entries.
    pub max_entries: usize,
    /// Maximum iterations admitted by one solve.
    pub max_iterations: usize,
    /// Maximum constraint, contribution, or track dimension.
    pub max_dimension: u32,
}

impl GridIntrinsicLimits {
    /// Construct and validate intrinsic grid limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds its supported bound.
    pub fn new(
        max_items: usize,
        max_entries: usize,
        max_iterations: usize,
        max_dimension: u32,
    ) -> Result<Self, GridIntrinsicError> {
        let limits = Self { max_items, max_entries, max_iterations, max_dimension };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate limits without performing a solve.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds its supported bound.
    pub fn validate(self) -> Result<(), GridIntrinsicError> {
        if self.max_items == 0 || self.max_items > MAX_GRID_INTRINSIC_ITEMS {
            return Err(GridIntrinsicError::limit(format!(
                "grid intrinsic item limit must be in 1..={MAX_GRID_INTRINSIC_ITEMS}"
            )));
        }
        if self.max_entries == 0 || self.max_entries > MAX_GRID_INTRINSIC_ENTRIES {
            return Err(GridIntrinsicError::limit(format!(
                "grid intrinsic cache entry limit must be in 1..={MAX_GRID_INTRINSIC_ENTRIES}"
            )));
        }
        if self.max_iterations == 0 || self.max_iterations > MAX_GRID_INTRINSIC_ITERATIONS {
            return Err(GridIntrinsicError::limit(format!(
                "grid intrinsic iteration limit must be in 1..={MAX_GRID_INTRINSIC_ITERATIONS}"
            )));
        }
        if self.max_dimension == 0 || self.max_dimension > MAX_LAYOUT_DIMENSION {
            return Err(GridIntrinsicError::limit(format!(
                "grid intrinsic dimension limit must be in 1..={MAX_LAYOUT_DIMENSION}"
            )));
        }
        Ok(())
    }
}

impl Default for GridIntrinsicLimits {
    fn default() -> Self {
        Self {
            max_items: MAX_GRID_INTRINSIC_ITEMS,
            max_entries: MAX_GRID_INTRINSIC_ENTRIES,
            max_iterations: MAX_GRID_INTRINSIC_ITERATIONS,
            max_dimension: MAX_LAYOUT_DIMENSION,
        }
    }
}

/// Stable classification for an intrinsic grid failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GridIntrinsicErrorKind {
    /// An item, contribution, or relationship is invalid.
    InvalidInput,
    /// A configured or authored value exceeds a bounded limit.
    LimitExceeded,
    /// Checked arithmetic or conversion failed.
    ArithmeticOverflow,
    /// The underlying explicit planner rejected a unit or definition.
    UnsupportedUnit,
    /// The measurement hook did not converge within its iteration budget.
    NonConvergent,
    /// The measurement hook returned a failure.
    MeasurementFailed,
}

/// Error returned by intrinsic grid measurement and solving.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GridIntrinsicError {
    kind: GridIntrinsicErrorKind,
    message: String,
}

impl GridIntrinsicError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: GridIntrinsicErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: GridIntrinsicErrorKind::LimitExceeded, message: message.into() }
    }

    /// Construct an error for a measurement hook that cannot provide content.
    #[must_use]
    pub fn measurement(message: impl Into<String>) -> Self {
        Self { kind: GridIntrinsicErrorKind::MeasurementFailed, message: message.into() }
    }

    fn non_convergent(iterations: usize) -> Self {
        Self {
            kind: GridIntrinsicErrorKind::NonConvergent,
            message: format!(
                "grid intrinsic measurement did not converge in {iterations} iterations"
            ),
        }
    }

    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(&self) -> GridIntrinsicErrorKind {
        self.kind
    }

    /// Return the actionable diagnostic text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for GridIntrinsicError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for GridIntrinsicError {}

impl From<GridError> for GridIntrinsicError {
    fn from(error: GridError) -> Self {
        let kind = match error.kind() {
            GridErrorKind::InvalidInput => GridIntrinsicErrorKind::InvalidInput,
            GridErrorKind::LimitExceeded => GridIntrinsicErrorKind::LimitExceeded,
            GridErrorKind::ArithmeticOverflow => GridIntrinsicErrorKind::ArithmeticOverflow,
            GridErrorKind::UnsupportedUnit => GridIntrinsicErrorKind::UnsupportedUnit,
        };
        Self { kind, message: error.message().to_owned() }
    }
}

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

    fn unvalidated(limits: GridIntrinsicLimits) -> Self {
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

/// Hook used to obtain bounded min/max-content contributions.
pub trait GridIntrinsicMeasurer {
    /// Measure one item under two-dimensional constraints.
    ///
    /// # Errors
    ///
    /// Implementations return an error when content cannot be measured.
    fn measure(
        &mut self,
        item: &GridIntrinsicItem,
        constraints: GridIntrinsicConstraints,
    ) -> Result<GridIntrinsicContribution, GridIntrinsicError>;
}

impl<F> GridIntrinsicMeasurer for F
where
    F: FnMut(
        &GridIntrinsicItem,
        GridIntrinsicConstraints,
    ) -> Result<GridIntrinsicContribution, GridIntrinsicError>,
{
    fn measure(
        &mut self,
        item: &GridIntrinsicItem,
        constraints: GridIntrinsicConstraints,
    ) -> Result<GridIntrinsicContribution, GridIntrinsicError> {
        self(item, constraints)
    }
}

/// Compatibility spelling for the measurement hook.
pub use GridIntrinsicMeasurer as GridIntrinsicMeasure;

/// Observable result counters for the latest solve.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct GridIntrinsicSolveStats {
    /// Number of measurement iterations performed.
    pub iterations: usize,
    /// Number of track/item pairs measured by the hook.
    pub measured_tracks: usize,
}

/// Planner that resolves automatic tracks using a bounded measurement hook.
#[derive(Clone, Debug)]
pub struct GridIntrinsicPlanner {
    limits: GridIntrinsicLimits,
    cache: GridIntrinsicCache,
    solve_stats: GridIntrinsicSolveStats,
}

impl GridIntrinsicPlanner {
    /// Construct a planner with canonical intrinsic limits.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits(GridIntrinsicLimits::default())
    }

    /// Construct a planner with caller-owned intrinsic limits.
    #[must_use]
    pub fn with_limits(limits: GridIntrinsicLimits) -> Self {
        let cache = GridIntrinsicCache::unvalidated(limits);
        Self { limits, cache, solve_stats: GridIntrinsicSolveStats::default() }
    }

    /// Return the limits used by this planner.
    #[must_use]
    pub const fn limits(&self) -> GridIntrinsicLimits {
        self.limits
    }

    /// Return the retained measurement cache.
    #[must_use]
    pub const fn cache(&self) -> &GridIntrinsicCache {
        &self.cache
    }

    /// Return cache counters for this planner.
    #[must_use]
    pub fn cache_stats(&self) -> GridIntrinsicCacheStats {
        self.cache.stats()
    }

    /// Return counters from the latest solve.
    #[must_use]
    pub const fn solve_stats(&self) -> GridIntrinsicSolveStats {
        self.solve_stats
    }

    /// Clear retained measurements.
    pub fn clear_cache(&mut self) {
        self.cache.clear();
    }

    /// Invalidate all measurements for one stable item identity.
    pub fn invalidate_identity(&mut self, id: u64) {
        self.cache.invalidate_identity(id);
    }

    /// Invalidate all constraints for one item generation.
    pub fn invalidate_item(&mut self, item: GridIntrinsicItem) {
        self.cache.invalidate_item(item);
    }

    /// Resolve explicit tracks using measured item contributions.
    ///
    /// # Errors
    ///
    /// Returns an error when definitions, measurements, limits, or the
    /// convergence budget cannot be satisfied.
    pub fn plan<M: GridIntrinsicMeasurer + ?Sized>(
        &mut self,
        tracks: &[GridTrack],
        available: u32,
        gap: u32,
        items: &[GridIntrinsicItem],
        measurer: &mut M,
    ) -> Result<GridPlan, GridIntrinsicError> {
        self.plan_with_constraints(
            tracks,
            available,
            gap,
            GridIntrinsicConstraints::new(available, available),
            items,
            measurer,
        )
    }

    /// Resolve explicit tracks under caller-supplied two-dimensional bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when definitions, measurements, limits, or the
    /// convergence budget cannot be satisfied.
    pub fn plan_with_constraints<M: GridIntrinsicMeasurer + ?Sized>(
        &mut self,
        tracks: &[GridTrack],
        available: u32,
        gap: u32,
        initial_constraints: GridIntrinsicConstraints,
        items: &[GridIntrinsicItem],
        measurer: &mut M,
    ) -> Result<GridPlan, GridIntrinsicError> {
        self.limits.validate()?;
        validate_constraints(initial_constraints, self.limits.max_dimension)?;
        if available > self.limits.max_dimension || gap > self.limits.max_dimension {
            return Err(GridIntrinsicError::limit(format!(
                "grid intrinsic available size and gap must not exceed {}",
                self.limits.max_dimension
            )));
        }
        if items.len() > self.limits.max_items {
            return Err(GridIntrinsicError::limit(format!(
                "grid intrinsic item list exceeds maximum {} items",
                self.limits.max_items
            )));
        }
        for item in items {
            validate_item(*item)?;
        }

        let expanded = expand_tracks(tracks)?;
        let mapped_items = map_items(&expanded, items)?;
        if items.is_empty() {
            self.solve_stats = GridIntrinsicSolveStats { iterations: 1, measured_tracks: 0 };
            return self.resolve_plan(&expanded, &[], available, gap);
        }
        if !expanded.iter().any(|track| depends_on_auto(&track.length)) {
            self.solve_stats = GridIntrinsicSolveStats { iterations: 1, measured_tracks: 0 };
            return self.resolve_plan(&expanded, &[], available, gap);
        }

        let mut constraints = vec![initial_constraints; expanded.len()];
        let mut previous_plan: Option<GridPlan> = None;
        let mut previous_contributions: Option<Vec<GridIntrinsicContribution>> = None;
        for iteration in 1..=self.limits.max_iterations {
            let mut contributions = Vec::with_capacity(expanded.len());
            let mut measured_tracks = 0_usize;
            for (index, item) in mapped_items.iter().enumerate() {
                let contribution = match (item, depends_on_auto(&expanded[index].length)) {
                    (Some(item), true) => {
                        measured_tracks = measured_tracks.saturating_add(1);
                        self.cache.get_or_measure(*item, constraints[index], measurer)?
                    }
                    (None, _) | (Some(_), false) => GridIntrinsicContribution::default(),
                };
                contributions.push(contribution);
            }
            let plan = self.resolve_plan(&expanded, &contributions, available, gap)?;
            let next_constraints = expanded
                .iter()
                .enumerate()
                .map(|(index, _)| {
                    let width = plan.tracks().get(index).map_or(0, |track| track.size);
                    GridIntrinsicConstraints::new(width, initial_constraints.height)
                })
                .collect::<Vec<_>>();
            let converged = previous_plan.as_ref().is_some_and(|previous| previous == &plan)
                && previous_contributions
                    .as_ref()
                    .is_some_and(|previous| previous == &contributions)
                && next_constraints == constraints;
            self.solve_stats = GridIntrinsicSolveStats { iterations: iteration, measured_tracks };
            if converged || next_constraints == constraints {
                return Ok(plan);
            }
            previous_plan = Some(plan);
            previous_contributions = Some(contributions);
            constraints = next_constraints;
        }
        Err(GridIntrinsicError::non_convergent(self.limits.max_iterations))
    }

    /// Resolve explicit tracks from already measured contributions.
    ///
    /// # Errors
    ///
    /// Returns an error when definitions, contributions, or limits are
    /// invalid.
    pub fn plan_with_contributions(
        &mut self,
        tracks: &[GridTrack],
        available: u32,
        gap: u32,
        contributions: &[GridIntrinsicContribution],
    ) -> Result<GridPlan, GridIntrinsicError> {
        self.limits.validate()?;
        for contribution in contributions {
            contribution.validate(self.limits.max_dimension)?;
        }
        let expanded = expand_tracks(tracks)?;
        if !contributions.is_empty() && contributions.len() != expanded.len() {
            return Err(GridIntrinsicError::invalid(
                "grid intrinsic contributions must match expanded tracks",
            ));
        }
        self.solve_stats = GridIntrinsicSolveStats { iterations: 1, measured_tracks: 0 };
        self.resolve_plan(&expanded, contributions, available, gap)
    }

    /// Alias for [`Self::plan`] using the conventional solver spelling.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::plan`].
    pub fn solve<M: GridIntrinsicMeasurer + ?Sized>(
        &mut self,
        tracks: &[GridTrack],
        available: u32,
        gap: u32,
        items: &[GridIntrinsicItem],
        measurer: &mut M,
    ) -> Result<GridPlan, GridIntrinsicError> {
        self.plan(tracks, available, gap, items, measurer)
    }

    fn resolve_plan(
        &self,
        expanded: &[ExpandedTrack],
        contributions: &[GridIntrinsicContribution],
        available: u32,
        gap: u32,
    ) -> Result<GridPlan, GridIntrinsicError> {
        let resolved = expanded
            .iter()
            .enumerate()
            .map(|(index, track)| {
                let contribution = contributions.get(index).copied().unwrap_or_default();
                contribution.validate(self.limits.max_dimension)?;
                resolve_length(&track.length, contribution)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let planner = GridPlanner::with_limits(GridLimits {
            max_tracks: MAX_GRID_TRACKS,
            max_repeat: MAX_GRID_TRACKS,
            max_nesting: MAX_GRID_NESTING,
            max_dimension: self.limits.max_dimension,
        });
        planner
            .plan(&resolved.into_iter().map(GridTrack::size).collect::<Vec<_>>(), available, gap)
            .map_err(GridIntrinsicError::from)
    }
}

impl Default for GridIntrinsicPlanner {
    fn default() -> Self {
        Self::new()
    }
}

/// Compatibility spelling for an intrinsic plan result.
pub type GridIntrinsicPlan = GridPlan;

/// Resolve explicit tracks with a fresh intrinsic planner.
///
/// # Errors
///
/// Returns an error when definitions, measurements, limits, or the
/// convergence budget cannot be satisfied.
pub fn plan_grid_intrinsic<M: GridIntrinsicMeasurer + ?Sized>(
    tracks: &[GridTrack],
    available: u32,
    gap: u32,
    items: &[GridIntrinsicItem],
    measurer: &mut M,
) -> Result<GridPlan, GridIntrinsicError> {
    GridIntrinsicPlanner::new().plan(tracks, available, gap, items, measurer)
}

/// Resolve explicit tracks from already measured contributions.
///
/// # Errors
///
/// Returns an error when definitions, contributions, or limits are invalid.
pub fn plan_grid_intrinsic_with_contributions(
    tracks: &[GridTrack],
    available: u32,
    gap: u32,
    contributions: &[GridIntrinsicContribution],
) -> Result<GridPlan, GridIntrinsicError> {
    GridIntrinsicPlanner::new().plan_with_contributions(tracks, available, gap, contributions)
}

#[derive(Clone, Debug)]
struct ExpandedTrack {
    length: StyleLength,
}

fn expand_tracks(tracks: &[GridTrack]) -> Result<Vec<ExpandedTrack>, GridIntrinsicError> {
    if tracks.is_empty() {
        return Err(GridIntrinsicError::invalid("grid track list must not be empty"));
    }
    if tracks.len() > MAX_GRID_TRACKS {
        return Err(GridIntrinsicError::limit(format!(
            "grid track list exceeds maximum {MAX_GRID_TRACKS} tracks"
        )));
    }
    let mut expanded = Vec::new();
    for track in tracks {
        expand_track(track, 0, &mut expanded)?;
    }
    if expanded.len() > MAX_GRID_TRACKS {
        return Err(GridIntrinsicError::limit(format!(
            "grid expanded track list exceeds maximum {MAX_GRID_TRACKS} tracks"
        )));
    }
    Ok(expanded)
}

fn expand_track(
    track: &GridTrack,
    depth: usize,
    output: &mut Vec<ExpandedTrack>,
) -> Result<(), GridIntrinsicError> {
    match track {
        GridTrack::Size(length) => {
            output.push(ExpandedTrack { length: length.clone() });
            Ok(())
        }
        GridTrack::Repeat { count, tracks } => {
            if *count == 0 || *count > MAX_GRID_TRACKS {
                return Err(GridIntrinsicError::limit(format!(
                    "grid repeat count must be in 1..={MAX_GRID_TRACKS}"
                )));
            }
            if tracks.is_empty() {
                return Err(GridIntrinsicError::invalid("grid repeat fragment must not be empty"));
            }
            if depth > MAX_GRID_NESTING {
                return Err(GridIntrinsicError::limit(format!(
                    "grid repeat nesting exceeds maximum {MAX_GRID_NESTING}"
                )));
            }
            for _ in 0..*count {
                for nested in tracks {
                    expand_track(nested, depth.saturating_add(1), output)?;
                    if output.len() > MAX_GRID_TRACKS {
                        return Err(GridIntrinsicError::limit(format!(
                            "grid expanded track list exceeds maximum {MAX_GRID_TRACKS} tracks"
                        )));
                    }
                }
            }
            Ok(())
        }
    }
}

fn map_items(
    expanded: &[ExpandedTrack],
    items: &[GridIntrinsicItem],
) -> Result<Vec<Option<GridIntrinsicItem>>, GridIntrinsicError> {
    if items.is_empty() {
        return Ok(vec![None; expanded.len()]);
    }
    if !items.is_empty() && items.len() != expanded.len() {
        return Err(GridIntrinsicError::invalid(
            "grid intrinsic item list must be empty or match expanded tracks",
        ));
    }
    Ok(items.iter().copied().map(Some).collect())
}

fn validate_item(item: GridIntrinsicItem) -> Result<(), GridIntrinsicError> {
    if item.id == 0 {
        return Err(GridIntrinsicError::invalid("grid intrinsic item IDs must be non-zero"));
    }
    if item.generation == 0 {
        return Err(GridIntrinsicError::invalid(
            "grid intrinsic item generations must be non-zero",
        ));
    }
    Ok(())
}

fn validate_constraints(
    constraints: GridIntrinsicConstraints,
    max_dimension: u32,
) -> Result<(), GridIntrinsicError> {
    if constraints.width > max_dimension || constraints.height > max_dimension {
        return Err(GridIntrinsicError::limit(format!(
            "grid intrinsic constraints exceed maximum {max_dimension}"
        )));
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum IntrinsicEdge {
    Minimum,
    Maximum,
}

fn resolve_length(
    length: &StyleLength,
    contribution: GridIntrinsicContribution,
) -> Result<StyleLength, GridIntrinsicError> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Auto) => Ok(StyleLength::minmax(
            StyleLength::cells(contribution.min_content.width),
            StyleLength::cells(contribution.max_content.width),
        )),
        StyleLength::MinMax { minimum, maximum } => Ok(StyleLength::minmax(
            resolve_length_at(minimum, contribution, IntrinsicEdge::Minimum)?,
            resolve_length_at(maximum, contribution, IntrinsicEdge::Maximum)?,
        )),
        _ => Ok(length.clone()),
    }
}

fn depends_on_auto(length: &StyleLength) -> bool {
    match length {
        StyleLength::Layout(crate::LayoutLength::Auto) => true,
        StyleLength::MinMax { minimum, maximum } => {
            depends_on_auto(minimum) || depends_on_auto(maximum)
        }
        _ => false,
    }
}

fn resolve_length_at(
    length: &StyleLength,
    contribution: GridIntrinsicContribution,
    edge: IntrinsicEdge,
) -> Result<StyleLength, GridIntrinsicError> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Auto) => {
            let width = match edge {
                IntrinsicEdge::Minimum => contribution.min_content.width,
                IntrinsicEdge::Maximum => contribution.max_content.width,
            };
            Ok(StyleLength::cells(width))
        }
        StyleLength::MinMax { minimum, maximum } => Ok(StyleLength::minmax(
            resolve_length_at(minimum, contribution, IntrinsicEdge::Minimum)?,
            resolve_length_at(maximum, contribution, IntrinsicEdge::Maximum)?,
        )),
        _ => Ok(length.clone()),
    }
}
