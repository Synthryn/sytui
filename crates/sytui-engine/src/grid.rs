//! Bounded, renderer-neutral grid track sizing.
//!
//! This module deliberately stops at one-dimensional explicit track sizing.
//! It consumes the typed style-unit vocabulary, expands only an admitted
//! bounded repeat grammar, and returns integer edges that both cell and pixel
//! paths can consume. Node placement, intrinsic measurement, parsing, and
//! implicit tracks belong to later boundaries.

use std::fmt;

use crate::{
    LayoutLength, MAX_LAYOUT_DIMENSION, MAX_STYLE_UNIT_FLEX_WEIGHT,
    MAX_STYLE_UNIT_PERCENT_BASIS_POINTS, PERCENT_BASIS_POINTS_PER_HUNDRED, StyleLength,
    StyleUnitError, StyleUnitErrorKind,
};

/// Maximum expanded tracks retained by one grid template.
pub const MAX_GRID_TRACKS: usize = 64;
/// Maximum repeat count admitted by one grid definition.
pub const MAX_GRID_REPEAT: usize = MAX_GRID_TRACKS;
/// Maximum nested repeat depth admitted by one grid definition.
pub const MAX_GRID_NESTING: usize = 4;

/// Maximum number of rational units retained by one grid calculation.
const MAX_GRID_RATIONAL_COMPONENT: u128 = 1_000_000_000_000_000_000;

/// Limits applied before grid sizing allocates or performs arithmetic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GridLimits {
    /// Maximum expanded track count.
    pub max_tracks: usize,
    /// Maximum count in one repeat expression.
    pub max_repeat: usize,
    /// Maximum nested repeat depth.
    pub max_nesting: usize,
    /// Maximum available size, gap, or fixed track dimension.
    pub max_dimension: u32,
}

impl GridLimits {
    /// Construct and validate grid limits.
    ///
    /// # Errors
    ///
    /// Returns a limit error when a count or dimension is zero, or a value
    /// exceeds the canonical grid bound. A zero nesting limit intentionally
    /// permits only top-level repeats.
    pub fn new(
        max_tracks: usize,
        max_repeat: usize,
        max_nesting: usize,
        max_dimension: u32,
    ) -> Result<Self, GridError> {
        let limits = Self { max_tracks, max_repeat, max_nesting, max_dimension };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate configured bounds without doing any sizing work.
    ///
    /// # Errors
    ///
    /// Returns a limit error when a count or dimension is zero, or a value
    /// exceeds the canonical grid bound. A zero nesting limit intentionally
    /// permits only top-level repeats.
    pub fn validate(self) -> Result<(), GridError> {
        if self.max_tracks == 0 || self.max_tracks > MAX_GRID_TRACKS {
            return Err(GridError::limit(format!(
                "grid track limit must be in 1..={MAX_GRID_TRACKS}"
            )));
        }
        if self.max_repeat == 0 || self.max_repeat > MAX_GRID_REPEAT {
            return Err(GridError::limit(format!(
                "grid repeat limit must be in 1..={MAX_GRID_REPEAT}"
            )));
        }
        if self.max_nesting > MAX_GRID_NESTING {
            return Err(GridError::limit(format!(
                "grid nesting limit exceeds maximum {MAX_GRID_NESTING}"
            )));
        }
        if self.max_dimension == 0 || self.max_dimension > MAX_LAYOUT_DIMENSION {
            return Err(GridError::limit(format!(
                "grid dimension limit must be in 1..={MAX_LAYOUT_DIMENSION}"
            )));
        }
        Ok(())
    }
}

impl Default for GridLimits {
    fn default() -> Self {
        Self {
            max_tracks: MAX_GRID_TRACKS,
            max_repeat: MAX_GRID_REPEAT,
            max_nesting: MAX_GRID_NESTING,
            max_dimension: MAX_LAYOUT_DIMENSION,
        }
    }
}

/// A typed explicit grid track or a bounded repeated template fragment.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum GridTrack {
    /// One canonical typed style length.
    Size(StyleLength),
    /// Repeat a non-empty fragment a bounded number of times.
    Repeat {
        /// Number of repetitions.
        count: usize,
        /// Fragment to repeat in source order.
        tracks: Vec<Self>,
    },
}

impl GridTrack {
    /// Wrap a typed style length without re-encoding it.
    #[must_use]
    pub const fn size(length: StyleLength) -> Self {
        Self::Size(length)
    }

    /// Construct a fixed cell track.
    #[must_use]
    pub const fn fixed(value: u32) -> Self {
        Self::size(StyleLength::cells(value))
    }

    /// Construct a basis-point percentage track.
    #[must_use]
    pub const fn percent(basis_points: u32) -> Self {
        Self::size(StyleLength::percent(basis_points))
    }

    /// Construct an intrinsic/automatic track.
    #[must_use]
    pub const fn auto() -> Self {
        Self::size(StyleLength::auto())
    }

    /// Construct a positive fractional track.
    #[must_use]
    pub const fn fr(weight: u32) -> Self {
        Self::size(StyleLength::fraction(weight))
    }

    /// Compatibility spelling for [`Self::fr`].
    #[must_use]
    pub const fn fraction(weight: u32) -> Self {
        Self::fr(weight)
    }

    /// Construct a canonical flex track with explicit grow and shrink data.
    #[must_use]
    pub const fn flex(grow: u32, shrink: u32) -> Self {
        Self::size(StyleLength::from_layout(LayoutLength::flex(grow, shrink)))
    }

    /// Construct a typed min/max track.
    #[must_use]
    pub fn minmax(minimum: impl Into<StyleLength>, maximum: impl Into<StyleLength>) -> Self {
        Self::size(StyleLength::minmax(minimum.into(), maximum.into()))
    }

    /// Construct a one-track repeat expression.
    #[must_use]
    pub fn repeat(count: usize, track: impl Into<Self>) -> Self {
        Self::Repeat { count, tracks: vec![track.into()] }
    }

    /// Construct a repeat expression from a source-order fragment.
    #[must_use]
    pub fn repeat_many<I>(count: usize, tracks: I) -> Self
    where
        I: IntoIterator<Item = Self>,
    {
        Self::Repeat { count, tracks: tracks.into_iter().collect() }
    }

    /// Return the typed size when this is not a repeat expression.
    #[must_use]
    pub fn size_value(&self) -> Option<&StyleLength> {
        match self {
            Self::Size(value) => Some(value),
            Self::Repeat { .. } => None,
        }
    }
}

impl From<StyleLength> for GridTrack {
    fn from(value: StyleLength) -> Self {
        Self::size(value)
    }
}

impl From<LayoutLength> for GridTrack {
    fn from(value: LayoutLength) -> Self {
        Self::from(StyleLength::from_layout(value))
    }
}

/// One integer, edge-conserving track box.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GridTrackBox {
    /// Inclusive start edge in cell coordinates.
    pub start: u32,
    /// Exclusive end edge in cell coordinates.
    pub end: u32,
    /// Quantized width (`end - start`).
    pub size: u32,
}

impl GridTrackBox {
    /// Return the inclusive start edge.
    #[must_use]
    pub const fn start(self) -> u32 {
        self.start
    }

    /// Return the exclusive end edge.
    #[must_use]
    pub const fn end(self) -> u32 {
        self.end
    }

    /// Return the quantized width.
    #[must_use]
    pub const fn size(self) -> u32 {
        self.size
    }

    /// Compatibility spelling for the quantized width.
    #[must_use]
    pub const fn length(self) -> u32 {
        self.size
    }
}

/// The result of one bounded one-dimensional grid solve.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GridPlan {
    available: u32,
    gap: u32,
    tracks: Vec<GridTrackBox>,
}

impl GridPlan {
    /// Return the requested available size.
    #[must_use]
    pub const fn available(&self) -> u32 {
        self.available
    }

    /// Return the gap between adjacent tracks.
    #[must_use]
    pub const fn gap(&self) -> u32 {
        self.gap
    }

    /// Return computed tracks in source order.
    #[must_use]
    pub fn tracks(&self) -> &[GridTrackBox] {
        &self.tracks
    }

    /// Return computed boxes in source order.
    #[must_use]
    pub fn boxes(&self) -> &[GridTrackBox] {
        self.tracks()
    }

    /// Return the exclusive end of the last track, or zero for no tracks.
    #[must_use]
    pub fn extent(&self) -> u32 {
        self.tracks.last().map_or(0, |track| track.end)
    }
}

/// Stable classification for a grid admission or sizing failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GridErrorKind {
    /// A value or relationship is invalid.
    InvalidInput,
    /// A configured or authored value exceeds a bound.
    LimitExceeded,
    /// Checked arithmetic could not represent an intermediate or output.
    ArithmeticOverflow,
    /// A typed value needs a context this one-dimensional cell planner does
    /// not own.
    UnsupportedUnit,
}

/// Error returned when a grid definition cannot be admitted or sized.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GridError {
    kind: GridErrorKind,
    message: String,
}

impl GridError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: GridErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: GridErrorKind::LimitExceeded, message: message.into() }
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self { kind: GridErrorKind::ArithmeticOverflow, message: message.into() }
    }

    fn unsupported(message: impl Into<String>) -> Self {
        Self { kind: GridErrorKind::UnsupportedUnit, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> GridErrorKind {
        self.kind
    }

    /// Return the canonical diagnostic text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for GridError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for GridError {}

impl From<StyleUnitError> for GridError {
    fn from(error: StyleUnitError) -> Self {
        match error.kind() {
            StyleUnitErrorKind::LimitExceeded => Self::limit(error.message()),
            StyleUnitErrorKind::ArithmeticOverflow => Self::overflow(error.message()),
            StyleUnitErrorKind::UnsupportedUnit => Self::unsupported(error.message()),
            StyleUnitErrorKind::InvalidValue | StyleUnitErrorKind::InvalidContext => {
                Self::invalid(error.message())
            }
        }
    }
}

/// Bounded planner for explicit one-dimensional grid tracks.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GridPlanner {
    limits: GridLimits,
}

impl GridPlanner {
    /// Construct a planner with canonical bounds.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            limits: GridLimits {
                max_tracks: MAX_GRID_TRACKS,
                max_repeat: MAX_GRID_REPEAT,
                max_nesting: MAX_GRID_NESTING,
                max_dimension: MAX_LAYOUT_DIMENSION,
            },
        }
    }

    /// Construct a planner with caller-owned lower bounds.
    #[must_use]
    pub const fn with_limits(limits: GridLimits) -> Self {
        Self { limits }
    }

    /// Return bounds used by this planner.
    #[must_use]
    pub const fn limits(self) -> GridLimits {
        self.limits
    }

    /// Resolve explicit tracks into integer edge boxes.
    ///
    /// Percentages use the available content size before gaps. Fractional
    /// tracks share the remaining size by weight. Automatic tracks have no
    /// intrinsic input at this boundary and therefore contribute zero. A
    /// minmax track starts at its minimum and grows up to a definite maximum
    /// or participates in flexible distribution when its maximum is a
    /// fraction.
    ///
    /// # Errors
    ///
    /// Returns an error before sizing work for malformed tracks, unsupported
    /// context-dependent units, bounds, or checked arithmetic failures.
    pub fn plan(
        &self,
        tracks: &[GridTrack],
        available: u32,
        gap: u32,
    ) -> Result<GridPlan, GridError> {
        self.limits.validate()?;
        if available > self.limits.max_dimension {
            return Err(GridError::limit(format!(
                "grid available size {available} exceeds maximum {}",
                self.limits.max_dimension
            )));
        }
        if gap > self.limits.max_dimension {
            return Err(GridError::limit(format!(
                "grid gap {gap} exceeds maximum {}",
                self.limits.max_dimension
            )));
        }
        if tracks.is_empty() {
            return Err(GridError::invalid("grid track list must not be empty"));
        }
        if tracks.len() > self.limits.max_tracks {
            return Err(GridError::limit(format!(
                "grid track list exceeds maximum {} tracks",
                self.limits.max_tracks
            )));
        }

        let expanded_count = tracks.iter().try_fold(0_usize, |count, track| {
            let nested = expanded_count(track, 0, self.limits)?;
            let count = count.checked_add(nested).ok_or_else(|| {
                GridError::overflow("grid expanded track count arithmetic overflowed")
            })?;
            if count > self.limits.max_tracks {
                return Err(GridError::limit(format!(
                    "grid expanded track list exceeds maximum {} tracks",
                    self.limits.max_tracks
                )));
            }
            Ok(count)
        })?;
        if expanded_count > self.limits.max_tracks {
            return Err(GridError::limit(format!(
                "grid expanded track list exceeds maximum {} tracks",
                self.limits.max_tracks
            )));
        }

        let mut expanded = Vec::with_capacity(expanded_count);
        for track in tracks {
            expand_track(track, 0, self.limits, &mut expanded)?;
        }

        let gap_count = expanded.len().saturating_sub(1);
        let gap_total = gap
            .checked_mul(u32::try_from(gap_count).map_err(|_| {
                GridError::overflow("grid gap count does not fit in a bounded integer")
            })?)
            .ok_or_else(|| GridError::overflow("grid gap arithmetic overflowed"))?;
        let gap_total = Rational::integer(gap_total);
        let available = Rational::integer(available);
        let mut resolved = expanded
            .iter()
            .map(|length| resolve_track(length, available, self.limits.max_dimension))
            .collect::<Result<Vec<_>, _>>()?;
        let target = available.subtract_nonnegative(gap_total)?;
        distribute(&mut resolved, target)?;

        let mut cursor = Rational::zero();
        let mut boxes = Vec::with_capacity(resolved.len());
        for (index, track) in resolved.iter().enumerate() {
            let start = quantize(cursor)?;
            let end = quantize(cursor.add(track.size)?)?;
            let size = end
                .checked_sub(start)
                .ok_or_else(|| GridError::overflow("grid track edge order overflowed"))?;
            boxes.push(GridTrackBox {
                start: u32::try_from(start)
                    .map_err(|_| GridError::overflow("grid track start exceeds u32"))?,
                end: u32::try_from(end)
                    .map_err(|_| GridError::overflow("grid track end exceeds u32"))?,
                size: u32::try_from(size)
                    .map_err(|_| GridError::overflow("grid track size exceeds u32"))?,
            });
            cursor = cursor.add(track.size)?;
            if index + 1 < resolved.len() {
                cursor = cursor.add(gap_total_for_one(gap))?;
            }
        }
        Ok(GridPlan {
            available: u32::try_from(available.numerator)
                .map_err(|_| GridError::overflow("grid available size exceeds u32"))?,
            gap,
            tracks: boxes,
        })
    }

    /// Alias with the conventional available-size-first argument order.
    ///
    /// # Errors
    ///
    /// Returns the same validation or arithmetic error as [`Self::plan`].
    pub fn solve(
        &self,
        available: u32,
        tracks: &[GridTrack],
        gap: u32,
    ) -> Result<GridPlan, GridError> {
        self.plan(tracks, available, gap)
    }
}

impl Default for GridPlanner {
    fn default() -> Self {
        Self::new()
    }
}

/// Compatibility spelling for a planner result.
pub type GridTrackPlan = GridPlan;
/// Compatibility spelling for one computed track box.
pub type GridBox = GridTrackBox;
/// Compatibility spelling for the explicit track definition.
pub type GridTrackDefinition = GridTrack;
/// Compatibility spelling for a planner.
pub type GridTrackPlanner = GridPlanner;

/// Resolve explicit grid tracks with canonical limits.
///
/// # Errors
///
/// Returns a [`GridError`] when the track definitions or available size are
/// invalid, exceed a bound, or overflow checked arithmetic.
pub fn plan_grid(tracks: &[GridTrack], available: u32, gap: u32) -> Result<GridPlan, GridError> {
    GridPlanner::new().plan(tracks, available, gap)
}

/// Resolve explicit grid tracks with available-size-first arguments.
///
/// # Errors
///
/// Returns the same validation or arithmetic error as [`plan_grid`].
pub fn plan_grid_tracks(
    available: u32,
    tracks: &[GridTrack],
    gap: u32,
) -> Result<GridPlan, GridError> {
    plan_grid(tracks, available, gap)
}

#[derive(Clone, Copy, Debug)]
struct ResolvedTrack {
    size: Rational,
    maximum: Option<Rational>,
    flex: Option<Rational>,
}

fn expanded_count(track: &GridTrack, depth: usize, limits: GridLimits) -> Result<usize, GridError> {
    match track {
        GridTrack::Size(length) => {
            validate_length(length, limits.max_dimension)?;
            Ok(1)
        }
        GridTrack::Repeat { count, tracks } => {
            if depth > limits.max_nesting {
                return Err(GridError::limit(format!(
                    "grid repeat nesting exceeds maximum {}",
                    limits.max_nesting
                )));
            }
            if *count == 0 || *count > limits.max_repeat {
                return Err(GridError::limit(format!(
                    "grid repeat count must be in 1..={}",
                    limits.max_repeat
                )));
            }
            if tracks.is_empty() {
                return Err(GridError::invalid("grid repeat fragment must not be empty"));
            }
            if tracks.len() > limits.max_tracks {
                return Err(GridError::limit(format!(
                    "grid repeat fragment exceeds maximum {} tracks",
                    limits.max_tracks
                )));
            }
            let fragment = tracks.iter().try_fold(0_usize, |total, track| {
                let nested = expanded_count(track, depth + 1, limits)?;
                let total = total.checked_add(nested).ok_or_else(|| {
                    GridError::overflow("grid repeat fragment count arithmetic overflowed")
                })?;
                if total > limits.max_tracks {
                    return Err(GridError::limit(format!(
                        "grid repeat fragment exceeds maximum {} tracks",
                        limits.max_tracks
                    )));
                }
                Ok(total)
            })?;
            count
                .checked_mul(fragment)
                .ok_or_else(|| GridError::overflow("grid repeat expansion arithmetic overflowed"))
        }
    }
}

fn expand_track(
    track: &GridTrack,
    depth: usize,
    limits: GridLimits,
    output: &mut Vec<StyleLength>,
) -> Result<(), GridError> {
    match track {
        GridTrack::Size(length) => output.push(length.clone()),
        GridTrack::Repeat { count, tracks } => {
            if depth > limits.max_nesting {
                return Err(GridError::limit(format!(
                    "grid repeat nesting exceeds maximum {}",
                    limits.max_nesting
                )));
            }
            for _ in 0..*count {
                for nested in tracks {
                    expand_track(nested, depth + 1, limits, output)?;
                }
            }
        }
    }
    Ok(())
}

fn validate_length(length: &StyleLength, max_dimension: u32) -> Result<(), GridError> {
    length.validate().map_err(GridError::from)?;
    match length {
        StyleLength::Layout(LayoutLength::Fixed(value)) if *value <= max_dimension => Ok(()),
        StyleLength::Layout(LayoutLength::Fixed(_)) => {
            Err(GridError::limit(format!("grid fixed track exceeds maximum {max_dimension}")))
        }
        StyleLength::Layout(LayoutLength::Percent(value))
            if *value <= MAX_STYLE_UNIT_PERCENT_BASIS_POINTS =>
        {
            Ok(())
        }
        StyleLength::Layout(LayoutLength::Percent(_)) => Err(GridError::limit(format!(
            "grid percentage exceeds maximum {MAX_STYLE_UNIT_PERCENT_BASIS_POINTS} basis points"
        ))),
        StyleLength::Layout(LayoutLength::Auto) => Ok(()),
        StyleLength::Layout(LayoutLength::Flex { grow, .. })
            if (1..=MAX_STYLE_UNIT_FLEX_WEIGHT).contains(grow) =>
        {
            Ok(())
        }
        StyleLength::Layout(LayoutLength::Flex { grow, .. }) if *grow == 0 => {
            Err(GridError::invalid("grid flex weight must be positive"))
        }
        StyleLength::Layout(LayoutLength::Flex { .. }) => Err(GridError::limit(format!(
            "grid flex weight exceeds maximum {MAX_STYLE_UNIT_FLEX_WEIGHT}"
        ))),
        StyleLength::MinMax { minimum, maximum } => {
            validate_length(minimum, max_dimension)?;
            validate_length(maximum, max_dimension)
        }
        StyleLength::PixelLogical(_)
        | StyleLength::Viewport { .. }
        | StyleLength::Container { .. } => Err(GridError::unsupported(
            "grid tracks require canonical cell, percent, flex, auto, or minmax units",
        )),
    }
}

fn resolve_track(
    length: &StyleLength,
    available: Rational,
    max_dimension: u32,
) -> Result<ResolvedTrack, GridError> {
    validate_length(length, max_dimension)?;
    match length {
        StyleLength::Layout(LayoutLength::Fixed(value)) => Ok(ResolvedTrack {
            size: Rational::integer(*value),
            maximum: Some(Rational::integer(*value)),
            flex: None,
        }),
        StyleLength::Layout(LayoutLength::Percent(basis_points)) => {
            let size = available.multiply(Rational::new(
                u128::from(*basis_points),
                u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED),
            )?)?;
            Ok(ResolvedTrack { size, maximum: Some(size), flex: None })
        }
        StyleLength::Layout(LayoutLength::Auto) => {
            Ok(ResolvedTrack { size: Rational::zero(), maximum: None, flex: None })
        }
        StyleLength::Layout(LayoutLength::Flex { grow, .. }) => Ok(ResolvedTrack {
            size: Rational::zero(),
            maximum: None,
            flex: Some(Rational::integer(*grow)),
        }),
        StyleLength::MinMax { minimum, maximum } => {
            let minimum = resolve_minimum(minimum, available, max_dimension)?;
            let maximum = resolve_maximum(maximum, available, max_dimension)?;
            if let Some(limit) = maximum.maximum {
                if minimum.size.compare(limit)? == std::cmp::Ordering::Greater {
                    return Err(GridError::invalid("grid minmax minimum exceeds maximum"));
                }
            }
            Ok(ResolvedTrack { size: minimum.size, maximum: maximum.maximum, flex: maximum.flex })
        }
        StyleLength::PixelLogical(_)
        | StyleLength::Viewport { .. }
        | StyleLength::Container { .. } => Err(GridError::unsupported(
            "grid tracks require canonical cell, percent, flex, auto, or minmax units",
        )),
    }
}

fn resolve_minimum(
    length: &StyleLength,
    available: Rational,
    max_dimension: u32,
) -> Result<ResolvedTrack, GridError> {
    let resolved = resolve_track(length, available, max_dimension)?;
    if resolved.flex.is_some() {
        return Err(GridError::invalid("grid minmax minimum cannot be flexible"));
    }
    Ok(resolved)
}

fn resolve_maximum(
    length: &StyleLength,
    available: Rational,
    max_dimension: u32,
) -> Result<ResolvedTrack, GridError> {
    resolve_track(length, available, max_dimension)
}

fn distribute(tracks: &mut [ResolvedTrack], target: Rational) -> Result<(), GridError> {
    let mut active = vec![true; tracks.len()];
    loop {
        let mut total_weight = Rational::zero();
        for (index, track) in tracks.iter().enumerate() {
            if active[index] && (track.flex.is_some() || has_capacity(*track)?) {
                total_weight =
                    total_weight.add(track.flex.unwrap_or_else(|| Rational::integer(1)))?;
            }
        }
        if total_weight.is_zero() {
            return Ok(());
        }
        let total_size =
            tracks.iter().try_fold(Rational::zero(), |sum, track| sum.add(track.size))?;
        let current_free = target.subtract_nonnegative(total_size)?;
        if current_free.is_zero() {
            return Ok(());
        }
        let mut froze = false;
        for (index, track) in tracks.iter_mut().enumerate() {
            if !active[index] || (track.flex.is_none() && !has_capacity(*track)?) {
                continue;
            }
            let weight = track.flex.unwrap_or_else(|| Rational::integer(1));
            let share = current_free.multiply(weight)?.divide(total_weight)?;
            let proposed = track.size.add(share)?;
            if let Some(maximum) = track.maximum {
                if proposed.compare(maximum)? == std::cmp::Ordering::Greater {
                    track.size = maximum;
                    active[index] = false;
                    froze = true;
                }
            }
        }
        if froze {
            continue;
        }
        for (index, track) in tracks.iter_mut().enumerate() {
            if !active[index] || (track.flex.is_none() && !has_capacity(*track)?) {
                continue;
            }
            let weight = track.flex.unwrap_or_else(|| Rational::integer(1));
            let share = current_free.multiply(weight)?.divide(total_weight)?;
            track.size = track.size.add(share)?;
        }
        return Ok(());
    }
}

fn has_capacity(track: ResolvedTrack) -> Result<bool, GridError> {
    track.maximum.map_or(Ok(false), |maximum| {
        track.size.compare(maximum).map(|ordering| ordering == std::cmp::Ordering::Less)
    })
}

fn gap_total_for_one(gap: u32) -> Rational {
    Rational::integer(gap)
}

fn quantize(value: Rational) -> Result<u128, GridError> {
    let quotient = value.numerator / value.denominator;
    let remainder = value.numerator % value.denominator;
    let doubled = remainder
        .checked_mul(2)
        .ok_or_else(|| GridError::overflow("grid edge rounding overflowed"))?;
    if doubled < value.denominator || (doubled == value.denominator && quotient % 2 == 0) {
        Ok(quotient)
    } else {
        quotient.checked_add(1).ok_or_else(|| GridError::overflow("grid edge rounding overflowed"))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Rational {
    numerator: u128,
    denominator: u128,
}

impl Rational {
    const fn zero() -> Self {
        Self { numerator: 0, denominator: 1 }
    }

    const fn integer(value: u32) -> Self {
        Self { numerator: value as u128, denominator: 1 }
    }

    fn new(numerator: u128, denominator: u128) -> Result<Self, GridError> {
        if denominator == 0 {
            return Err(GridError::invalid("grid rational denominator must be non-zero"));
        }
        let divisor = gcd(numerator, denominator);
        let numerator = numerator / divisor;
        let denominator = denominator / divisor;
        if numerator > MAX_GRID_RATIONAL_COMPONENT || denominator > MAX_GRID_RATIONAL_COMPONENT {
            return Err(GridError::overflow("grid rational component exceeds its bound"));
        }
        Ok(Self { numerator, denominator })
    }

    fn add(self, other: Self) -> Result<Self, GridError> {
        let left = self
            .numerator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational addition overflowed"))?;
        let right = other
            .numerator
            .checked_mul(self.denominator)
            .ok_or_else(|| GridError::overflow("grid rational addition overflowed"))?;
        let numerator = left
            .checked_add(right)
            .ok_or_else(|| GridError::overflow("grid rational addition overflowed"))?;
        let denominator = self
            .denominator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational addition overflowed"))?;
        Self::new(numerator, denominator)
    }

    fn multiply(self, other: Self) -> Result<Self, GridError> {
        let numerator = self
            .numerator
            .checked_mul(other.numerator)
            .ok_or_else(|| GridError::overflow("grid rational multiplication overflowed"))?;
        let denominator = self
            .denominator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational multiplication overflowed"))?;
        Self::new(numerator, denominator)
    }

    fn divide(self, other: Self) -> Result<Self, GridError> {
        if other.numerator == 0 {
            return Err(GridError::invalid("grid rational division by zero"));
        }
        let numerator = self
            .numerator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational division overflowed"))?;
        let denominator = self
            .denominator
            .checked_mul(other.numerator)
            .ok_or_else(|| GridError::overflow("grid rational division overflowed"))?;
        Self::new(numerator, denominator)
    }

    fn subtract_nonnegative(self, other: Self) -> Result<Self, GridError> {
        if self.compare(other)? == std::cmp::Ordering::Less {
            return Ok(Self::zero());
        }
        let left = self
            .numerator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational subtraction overflowed"))?;
        let right = other
            .numerator
            .checked_mul(self.denominator)
            .ok_or_else(|| GridError::overflow("grid rational subtraction overflowed"))?;
        let numerator = left
            .checked_sub(right)
            .ok_or_else(|| GridError::overflow("grid rational subtraction overflowed"))?;
        let denominator = self
            .denominator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational subtraction overflowed"))?;
        Self::new(numerator, denominator)
    }

    fn compare(self, other: Self) -> Result<std::cmp::Ordering, GridError> {
        let left = self
            .numerator
            .checked_mul(other.denominator)
            .ok_or_else(|| GridError::overflow("grid rational comparison overflowed"))?;
        let right = other
            .numerator
            .checked_mul(self.denominator)
            .ok_or_else(|| GridError::overflow("grid rational comparison overflowed"))?;
        Ok(left.cmp(&right))
    }

    fn is_zero(self) -> bool {
        self.numerator == 0
    }
}

fn gcd(mut left: u128, mut right: u128) -> u128 {
    while right != 0 {
        let remainder = left % right;
        left = right;
        right = remainder;
    }
    left.max(1)
}
