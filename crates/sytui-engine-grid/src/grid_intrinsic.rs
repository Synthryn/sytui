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

mod cache;
mod lengths;
pub use cache::*;
use lengths::{
    ExpandedTrack, depends_on_auto, expand_tracks, map_items, resolve_length, validate_constraints,
    validate_item,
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
#[non_exhaustive]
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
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
