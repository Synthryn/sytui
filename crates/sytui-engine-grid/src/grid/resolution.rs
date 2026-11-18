//! Resolution of grid track sizes: fixed, percent and flex lengths distributed over free space.

use super::{
    GridError, GridLimits, GridTrack, LayoutLength, MAX_GRID_RATIONAL_COMPONENT,
    MAX_STYLE_UNIT_FLEX_WEIGHT, MAX_STYLE_UNIT_PERCENT_BASIS_POINTS,
    PERCENT_BASIS_POINTS_PER_HUNDRED, StyleLength,
};

#[derive(Clone, Copy, Debug)]
pub(super) struct ResolvedTrack {
    pub(super) size: Rational,
    pub(super) maximum: Option<Rational>,
    pub(super) flex: Option<Rational>,
}

pub(super) fn expanded_count(
    track: &GridTrack,
    depth: usize,
    limits: GridLimits,
) -> Result<usize, GridError> {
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

pub(super) fn expand_track(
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

pub(super) fn validate_length(length: &StyleLength, max_dimension: u32) -> Result<(), GridError> {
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

pub(super) fn resolve_track(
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
            if let Some(limit) = maximum.maximum
                && minimum.size.compare(limit)? == std::cmp::Ordering::Greater
            {
                return Err(GridError::invalid("grid minmax minimum exceeds maximum"));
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

pub(super) fn resolve_minimum(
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

pub(super) fn resolve_maximum(
    length: &StyleLength,
    available: Rational,
    max_dimension: u32,
) -> Result<ResolvedTrack, GridError> {
    resolve_track(length, available, max_dimension)
}

pub(super) fn distribute(tracks: &mut [ResolvedTrack], target: Rational) -> Result<(), GridError> {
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
            if let Some(maximum) = track.maximum
                && proposed.compare(maximum)? == std::cmp::Ordering::Greater
            {
                track.size = maximum;
                active[index] = false;
                froze = true;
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

pub(super) fn has_capacity(track: ResolvedTrack) -> Result<bool, GridError> {
    track.maximum.map_or(Ok(false), |maximum| {
        track.size.compare(maximum).map(|ordering| ordering == std::cmp::Ordering::Less)
    })
}

pub(super) fn gap_total_for_one(gap: u32) -> Rational {
    Rational::integer(gap)
}

pub(super) fn quantize(value: Rational) -> Result<u128, GridError> {
    let quotient = value.numerator / value.denominator;
    let remainder = value.numerator % value.denominator;
    let doubled = remainder
        .checked_mul(2)
        .ok_or_else(|| GridError::overflow("grid edge rounding overflowed"))?;
    if doubled < value.denominator {
        Ok(quotient)
    } else {
        quotient.checked_add(1).ok_or_else(|| GridError::overflow("grid edge rounding overflowed"))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Rational {
    pub(super) numerator: u128,
    pub(super) denominator: u128,
}

impl Rational {
    pub(super) const fn zero() -> Self {
        Self { numerator: 0, denominator: 1 }
    }

    pub(super) const fn integer(value: u32) -> Self {
        Self { numerator: value as u128, denominator: 1 }
    }

    pub(super) fn new(numerator: u128, denominator: u128) -> Result<Self, GridError> {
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

    pub(super) fn add(self, other: Self) -> Result<Self, GridError> {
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

    pub(super) fn multiply(self, other: Self) -> Result<Self, GridError> {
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

    pub(super) fn divide(self, other: Self) -> Result<Self, GridError> {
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

    pub(super) fn subtract_nonnegative(self, other: Self) -> Result<Self, GridError> {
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

    pub(super) fn compare(self, other: Self) -> Result<std::cmp::Ordering, GridError> {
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

    pub(super) fn is_zero(self) -> bool {
        self.numerator == 0
    }
}

pub(super) fn gcd(mut left: u128, mut right: u128) -> u128 {
    while right != 0 {
        let remainder = left % right;
        left = right;
        right = remainder;
    }
    left.max(1)
}
