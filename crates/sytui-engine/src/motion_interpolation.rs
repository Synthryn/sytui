//! Pure, deterministic sampling for compiled motion declarations.
//!
//! The scheduler owns the monotonic clock and supplies elapsed milliseconds.
//! This module only maps that value to a typed keyframe value. It never reads
//! time, mutates a scene, or lowers a value to a terminal protocol.

use std::fmt;

use crate::{
    CompiledKeyframes, CompiledMotionProperty, CompiledMotionValue, DirtyFlags, LayoutLength,
    MAX_LAYOUT_DIMENSION, MotionDirection, MotionEasing, MotionFill, MotionPlayState, MotionRepeat,
    MotionTiming, PaintColor, PaintRect, PaintTransform, StyleInvalidation, StyleValue,
    StyleValueKind, StyleValueType,
};

/// The inclusive progress domain used by motion sampling.
pub const MOTION_PROGRESS_MAX: u16 = crate::MAX_MOTION_OFFSET;
const PROGRESS_DENOMINATOR: i128 = 10_000;

/// Stable classification for a failed interpolation or sample.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionInterpolationErrorKind {
    /// Progress was outside the normalized motion domain.
    InvalidProgress,
    /// The two values do not share one typed interpolation family.
    ValueKindMismatch,
    /// Values belong to different registered properties.
    PropertyMismatch,
    /// The value family has no continuous interpolation contract.
    UnsupportedValue,
    /// Timing metadata cannot describe a bounded timeline.
    InvalidTiming,
    /// Checked arithmetic could not represent an intermediate value.
    ArithmeticOverflow,
    /// A sampled value or transformed damage bounds are outside the engine contract.
    BoundsExceeded,
    /// A keyframe property has no value to sample.
    MissingValue,
}

impl MotionInterpolationErrorKind {
    /// Return the stable diagnostic code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidProgress => "SYTUI_MOTION_INTERPOLATION_INVALID_PROGRESS",
            Self::ValueKindMismatch => "SYTUI_MOTION_INTERPOLATION_VALUE_KIND_MISMATCH",
            Self::PropertyMismatch => "SYTUI_MOTION_INTERPOLATION_PROPERTY_MISMATCH",
            Self::UnsupportedValue => "SYTUI_MOTION_INTERPOLATION_UNSUPPORTED_VALUE",
            Self::InvalidTiming => "SYTUI_MOTION_INTERPOLATION_INVALID_TIMING",
            Self::ArithmeticOverflow => "SYTUI_MOTION_INTERPOLATION_ARITHMETIC_OVERFLOW",
            Self::BoundsExceeded => "SYTUI_MOTION_INTERPOLATION_BOUNDS_EXCEEDED",
            Self::MissingValue => "SYTUI_MOTION_INTERPOLATION_MISSING_VALUE",
        }
    }

    /// Alias for [`Self::as_str`].
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// Error returned when a motion sample cannot be represented safely.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionInterpolationError {
    kind: MotionInterpolationErrorKind,
    message: String,
}

impl MotionInterpolationError {
    fn new(kind: MotionInterpolationErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn invalid_progress(progress: u16) -> Self {
        Self::new(
            MotionInterpolationErrorKind::InvalidProgress,
            format!("motion progress {progress} exceeds {MOTION_PROGRESS_MAX}"),
        )
    }

    fn arithmetic(message: impl Into<String>) -> Self {
        Self::new(MotionInterpolationErrorKind::ArithmeticOverflow, message)
    }

    fn bounds(message: impl Into<String>) -> Self {
        Self::new(MotionInterpolationErrorKind::BoundsExceeded, message)
    }

    /// Return the stable classification.
    pub const fn kind(&self) -> MotionInterpolationErrorKind {
        self.kind
    }

    /// Return the stable diagnostic code.
    pub const fn code(&self) -> &'static str {
        self.kind.code()
    }

    /// Return the actionable detail.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for MotionInterpolationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message)
    }
}

impl std::error::Error for MotionInterpolationError {}

/// How one sampled value was selected.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionSampleKind {
    /// The value was continuously interpolated.
    Interpolated,
    /// The value changed only at a keyframe boundary.
    Discrete,
    /// The property is retained as a discrete value because its rich form is unsupported.
    Unsupported,
}

/// One sampled compiled property value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionSampledValue {
    property: CompiledMotionProperty,
    value: StyleValue,
    kind: MotionSampleKind,
}

impl MotionSampledValue {
    fn new(property: &CompiledMotionProperty, value: StyleValue, kind: MotionSampleKind) -> Self {
        Self { property: property.clone(), value, kind }
    }

    /// Return the compiled property contract.
    pub const fn property(&self) -> &CompiledMotionProperty {
        &self.property
    }

    /// Return the sampled typed value.
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }

    /// Return how the value was selected.
    pub const fn kind(&self) -> MotionSampleKind {
        self.kind
    }

    /// Return the property's invalidation class.
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.property.invalidation()
    }

    /// Return all retained dirty flags for this sampled value.
    pub const fn dirty_flags(&self) -> DirtyFlags {
        self.invalidation().flags()
    }
}

/// The phase of a sampled motion timeline.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionTimelinePhase {
    /// The timeline is still inside its delay.
    #[default]
    BeforeDelay,
    /// The timeline is running an iteration.
    Active,
    /// The finite timeline has completed.
    After,
    /// Sampling was explicitly cancelled.
    Cancelled,
}

/// Stateless result of applying scheduler elapsed time to motion timing.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The sample exposes independent scheduler pause, direction, and terminal facts."
)]
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct MotionTimingSample {
    phase: MotionTimelinePhase,
    iteration: u64,
    progress: u16,
    eased_progress: u16,
    reversed: bool,
    paused: bool,
    has_iteration: bool,
    terminal: bool,
}

impl MotionTimingSample {
    /// Return the timeline phase.
    pub const fn phase(self) -> MotionTimelinePhase {
        self.phase
    }

    /// Return the zero-based iteration index, saturated at `u32::MAX`.
    ///
    /// Infinite timelines retain their exact `u64` iteration internally so
    /// direction parity remains correct, while this accessor preserves the
    /// original public result representation.
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the explicit upper-bound check makes this narrowing cast safe"
    )]
    pub const fn iteration(self) -> u32 {
        if self.iteration > u32::MAX as u64 { u32::MAX } else { self.iteration as u32 }
    }

    /// Return direction-adjusted progress before easing.
    pub const fn progress(self) -> u16 {
        self.progress
    }

    /// Return direction-adjusted progress after easing.
    pub const fn eased_progress(self) -> u16 {
        self.eased_progress
    }

    /// Return whether the direction reverses this iteration.
    pub const fn is_reversed(self) -> bool {
        self.reversed
    }

    /// Return whether the owning scheduler has paused this timeline.
    pub const fn is_paused(self) -> bool {
        self.paused
    }

    /// Return whether a real iteration exists (a zero-repeat timeline has none).
    pub const fn has_iteration(self) -> bool {
        self.has_iteration
    }

    /// Return whether the scheduler can retire this timeline after the sample.
    pub const fn is_terminal(self) -> bool {
        self.terminal || matches!(self.phase, MotionTimelinePhase::After)
    }

    /// Return whether a value should be applied under the supplied fill mode.
    pub const fn should_apply(self, fill: MotionFill) -> bool {
        if !self.has_iteration || matches!(self.phase, MotionTimelinePhase::Cancelled) {
            return false;
        }
        match self.phase {
            MotionTimelinePhase::BeforeDelay => {
                matches!(fill, MotionFill::Backwards | MotionFill::Both)
            }
            MotionTimelinePhase::Active => true,
            MotionTimelinePhase::After => matches!(fill, MotionFill::Forwards | MotionFill::Both),
            MotionTimelinePhase::Cancelled => false,
        }
    }

    /// Return whether this sample represents the finite end of a timeline.
    pub const fn is_complete(self) -> bool {
        self.is_terminal()
    }
}

/// One complete sampled keyframe state and its invalidation closure.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionSample {
    timing: MotionTimingSample,
    values: Vec<MotionSampledValue>,
    invalidation: DirtyFlags,
}

impl MotionSample {
    fn new(timing: MotionTimingSample, values: Vec<MotionSampledValue>) -> Self {
        let invalidation =
            values.iter().fold(DirtyFlags::NONE, |flags, value| flags | value.dirty_flags());
        Self { timing, values, invalidation }
    }

    /// Return timing metadata for this sample.
    pub const fn timing(&self) -> MotionTimingSample {
        self.timing
    }

    /// Return sampled values in compiled property order.
    pub fn values(&self) -> &[MotionSampledValue] {
        &self.values
    }

    /// Return the invalidation closure for all sampled properties.
    pub const fn invalidation(&self) -> DirtyFlags {
        self.invalidation
    }

    /// Return whether any sampled property requires layout work.
    pub const fn affects_layout(&self) -> bool {
        self.invalidation.contains(DirtyFlags::LAYOUT)
    }

    /// Return whether this sample only requires paint work.
    pub const fn is_paint_only(&self) -> bool {
        self.invalidation.contains(DirtyFlags::PAINT)
            && !self.invalidation.contains(DirtyFlags::LAYOUT)
    }
}

/// Apply scheduler elapsed time to one timing contract.
///
/// `elapsed_ms` is supplied by the owning scheduler; this function does not
/// read a clock. A paused scheduler should pass the elapsed value at which it
/// stopped. Cancellation always produces a non-applying cancelled sample.
///
/// # Errors
///
/// Returns an error when timing metadata exceeds the bounded scheduler
/// contract, easing metadata is malformed, or checked arithmetic overflows.
pub fn sample_motion_timing(
    timing: MotionTiming,
    elapsed_ms: u64,
    cancelled: bool,
) -> Result<MotionTimingSample, MotionInterpolationError> {
    if timing.duration_ms() > crate::MAX_MOTION_DURATION_MS
        || timing.delay_ms() > crate::MAX_MOTION_DELAY_MS
        || matches!(timing.repeat(), MotionRepeat::Count(value) if value > crate::MAX_MOTION_REPEAT)
    {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::InvalidTiming,
            "motion timing exceeds the bounded scheduler contract",
        ));
    }
    let paused = matches!(timing.play_state(), MotionPlayState::Paused);
    if cancelled {
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::Cancelled,
            paused,
            ..MotionTimingSample::default()
        });
    }

    let delay = u64::from(timing.delay_ms());
    if elapsed_ms < delay {
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::BeforeDelay,
            progress: direction_progress(timing.direction(), 0, 0),
            eased_progress: direction_progress(timing.direction(), 0, 0),
            paused,
            has_iteration: !matches!(timing.repeat(), MotionRepeat::Count(0)),
            ..MotionTimingSample::default()
        });
    }

    let Some(iterations) = timing.repeat().count_value() else {
        if timing.duration_ms() == 0 {
            let phase = if elapsed_ms == delay {
                MotionTimelinePhase::Active
            } else {
                MotionTimelinePhase::After
            };
            return sample_instant(timing, 0, paused, phase, true);
        }
        return sample_running_timeline(timing, elapsed_ms - delay, None, paused);
    };
    if iterations == 0 {
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::After,
            paused,
            ..MotionTimingSample::default()
        });
    }

    let duration = u64::from(timing.duration_ms());
    if duration == 0 {
        let iteration = u64::from(iterations - 1);
        let phase = if elapsed_ms == delay {
            MotionTimelinePhase::Active
        } else {
            MotionTimelinePhase::After
        };
        return sample_instant(timing, iteration, paused, phase, true);
    }
    let total = duration.checked_mul(u64::from(iterations)).ok_or_else(|| {
        MotionInterpolationError::arithmetic("motion timeline duration overflowed")
    })?;
    let active_ms = elapsed_ms - delay;
    if active_ms >= total {
        let iteration = u64::from(iterations - 1);
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::After,
            iteration,
            progress: direction_progress(timing.direction(), iteration, MOTION_PROGRESS_MAX),
            eased_progress: ease_motion_progress(
                timing.easing(),
                direction_progress(timing.direction(), iteration, MOTION_PROGRESS_MAX),
            )?,
            reversed: reverses(timing.direction(), iteration),
            paused,
            has_iteration: true,
            terminal: true,
        });
    }
    sample_running_timeline(timing, active_ms, Some(duration), paused)
}

fn sample_running_timeline(
    timing: MotionTiming,
    active_ms: u64,
    duration: Option<u64>,
    paused: bool,
) -> Result<MotionTimingSample, MotionInterpolationError> {
    let duration = duration.unwrap_or_else(|| u64::from(timing.duration_ms()));
    if duration == 0 {
        return sample_instant(timing, 0, paused, MotionTimelinePhase::Active, false);
    }
    let iteration = active_ms / duration;
    let remainder = active_ms % duration;
    let raw = u16::try_from(
        remainder
            .checked_mul(u64::from(MOTION_PROGRESS_MAX))
            .ok_or_else(|| MotionInterpolationError::arithmetic("motion progress overflowed"))?
            / duration,
    )
    .map_err(|_| MotionInterpolationError::arithmetic("motion progress was not representable"))?;
    let progress = direction_progress(timing.direction(), iteration, raw);
    Ok(MotionTimingSample {
        phase: MotionTimelinePhase::Active,
        iteration,
        progress,
        eased_progress: ease_motion_progress(timing.easing(), progress)?,
        reversed: reverses(timing.direction(), iteration),
        paused,
        has_iteration: true,
        terminal: false,
    })
}

fn sample_instant(
    timing: MotionTiming,
    iteration: u64,
    paused: bool,
    phase: MotionTimelinePhase,
    terminal: bool,
) -> Result<MotionTimingSample, MotionInterpolationError> {
    let progress = direction_progress(timing.direction(), iteration, MOTION_PROGRESS_MAX);
    Ok(MotionTimingSample {
        phase,
        iteration,
        progress,
        eased_progress: ease_motion_progress(timing.easing(), progress)?,
        reversed: reverses(timing.direction(), iteration),
        paused,
        has_iteration: true,
        terminal,
    })
}

fn reverses(direction: MotionDirection, iteration: u64) -> bool {
    match direction {
        MotionDirection::Normal => false,
        MotionDirection::Reverse => true,
        MotionDirection::Alternate => iteration % 2 == 1,
        MotionDirection::AlternateReverse => iteration % 2 == 0,
    }
}

fn direction_progress(direction: MotionDirection, iteration: u64, progress: u16) -> u16 {
    if reverses(direction, iteration) { MOTION_PROGRESS_MAX - progress } else { progress }
}

/// Apply one bounded easing function to normalized progress.
///
/// # Errors
///
/// Returns an error when progress or easing metadata is outside the bounded
/// motion contract.
pub fn ease_motion_progress(
    easing: MotionEasing,
    progress: u16,
) -> Result<u16, MotionInterpolationError> {
    validate_progress(progress)?;
    match easing {
        MotionEasing::Linear => Ok(progress),
        MotionEasing::Ease => cubic_bezier_progress(progress, 2_500, 1_000, 2_500, 10_000),
        MotionEasing::EaseIn => cubic_bezier_progress(progress, 4_200, 0, 10_000, 10_000),
        MotionEasing::EaseOut => cubic_bezier_progress(progress, 0, 0, 5_800, 10_000),
        MotionEasing::EaseInOut => cubic_bezier_progress(progress, 4_200, 0, 5_800, 10_000),
        MotionEasing::StepStart => step_progress(progress, 1, true),
        MotionEasing::StepEnd => step_progress(progress, 1, false),
        MotionEasing::CubicBezier { x1, y1, x2, y2 } => {
            if !(0..=10_000).contains(&x1)
                || !(0..=10_000).contains(&x2)
                || !(-10_000..=20_000).contains(&y1)
                || !(-10_000..=20_000).contains(&y2)
            {
                return Err(MotionInterpolationError::new(
                    MotionInterpolationErrorKind::InvalidTiming,
                    "motion cubic-bezier control points exceed the bounded domain",
                ));
            }
            cubic_bezier_progress(
                progress,
                i128::from(x1),
                i128::from(y1),
                i128::from(x2),
                i128::from(y2),
            )
        }
        MotionEasing::Steps { count, start } => step_progress(progress, count, start),
    }
}

fn step_progress(progress: u16, count: u16, start: bool) -> Result<u16, MotionInterpolationError> {
    validate_progress(progress)?;
    if count == 0 {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::InvalidTiming,
            "motion steps count must be non-zero",
        ));
    }
    if usize::from(count) > crate::MAX_MOTION_PROPERTIES * 256 {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::InvalidTiming,
            "motion steps count exceeds the bounded motion contract",
        ));
    }
    let count = u32::from(count);
    let progress = u32::from(progress);
    if start && progress == 0 {
        let value = u32::from(MOTION_PROGRESS_MAX) / count;
        return u16::try_from(value).map_err(|_| {
            MotionInterpolationError::arithmetic("motion steps progress was not representable")
        });
    }
    let step = if start {
        progress
            .checked_mul(count)
            .and_then(|value| value.checked_add(u32::from(MOTION_PROGRESS_MAX) - 1))
            .ok_or_else(|| MotionInterpolationError::arithmetic("motion steps overflowed"))?
            / u32::from(MOTION_PROGRESS_MAX)
    } else {
        progress
            .checked_mul(count)
            .ok_or_else(|| MotionInterpolationError::arithmetic("motion steps overflowed"))?
            / u32::from(MOTION_PROGRESS_MAX)
    };
    let value = step
        .checked_mul(u32::from(MOTION_PROGRESS_MAX))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion steps progress overflowed"))?
        / count;
    u16::try_from(value.min(u32::from(MOTION_PROGRESS_MAX))).map_err(|_| {
        MotionInterpolationError::arithmetic("motion steps progress was not representable")
    })
}

fn cubic_bezier_progress(
    progress: u16,
    x1: i128,
    y1: i128,
    x2: i128,
    y2: i128,
) -> Result<u16, MotionInterpolationError> {
    validate_progress(progress)?;
    if progress == 0 || progress == MOTION_PROGRESS_MAX {
        return Ok(progress);
    }
    let mut low = 0_i128;
    let mut high = PROGRESS_DENOMINATOR;
    for _ in 0..16 {
        let middle = (low + high) / 2;
        if cubic_component(middle, x1, x2) < i128::from(progress) * PROGRESS_DENOMINATOR.pow(3) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    let t = (low + high) / 2;
    let value = round_div_signed(cubic_component(t, y1, y2), PROGRESS_DENOMINATOR.pow(3))
        .ok_or_else(|| MotionInterpolationError::arithmetic("cubic-bezier result overflowed"))?;
    u16::try_from(value.clamp(0, PROGRESS_DENOMINATOR)).map_err(|_| {
        MotionInterpolationError::arithmetic("cubic-bezier result was not representable")
    })
}

fn cubic_component(t: i128, first: i128, second: i128) -> i128 {
    let inverse = PROGRESS_DENOMINATOR - t;
    3 * inverse * inverse * t * first
        + 3 * inverse * t * t * second
        + t * t * t * PROGRESS_DENOMINATOR
}

/// Interpolate two values in one supported typed family.
///
/// # Errors
///
/// Returns an error when progress is invalid, values use different families,
/// or the family has no continuous interpolation contract.
pub fn interpolate_style_value(
    from: &StyleValue,
    to: &StyleValue,
    progress: u16,
) -> Result<StyleValue, MotionInterpolationError> {
    validate_progress(progress)?;
    if from.kind() != to.kind() {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            format!("cannot interpolate {} with {}", from.kind().as_str(), to.kind().as_str()),
        ));
    }
    if let (
        StyleValue::Fraction { denominator: from_denominator, .. },
        StyleValue::Fraction { denominator: to_denominator, .. },
    ) = (from, to)
    {
        if *from_denominator == 0 || *to_denominator == 0 {
            return Err(MotionInterpolationError::bounds("fraction denominator must be positive"));
        }
    }
    match (from, to) {
        (StyleValue::Integer(from), StyleValue::Integer(to)) => {
            Ok(StyleValue::Integer(interpolate_signed(*from, *to, progress)?))
        }
        (
            StyleValue::FixedPoint { raw: from, scale: from_scale },
            StyleValue::FixedPoint { raw: to, scale: to_scale },
        ) if from_scale == to_scale => Ok(StyleValue::FixedPoint {
            raw: interpolate_signed(*from, *to, progress)?,
            scale: *from_scale,
        }),
        (
            StyleValue::FixedPoint { scale: from_scale, .. },
            StyleValue::FixedPoint { scale: to_scale, .. },
        ) => Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            format!("fixed-point scales {from_scale} and {to_scale} differ"),
        )),
        (from @ StyleValue::Fraction { .. }, StyleValue::Fraction { .. }) if progress == 0 => {
            Ok(from.clone())
        }
        (StyleValue::Fraction { .. }, to @ StyleValue::Fraction { .. })
            if progress == MOTION_PROGRESS_MAX =>
        {
            Ok(to.clone())
        }
        (
            StyleValue::Fraction { numerator: from_numerator, denominator: from_denominator },
            StyleValue::Fraction { numerator: to_numerator, denominator: to_denominator },
        ) => interpolate_fraction(
            *from_numerator,
            *from_denominator,
            *to_numerator,
            *to_denominator,
            progress,
        ),
        (StyleValue::Length(from), StyleValue::Length(to)) => {
            interpolate_length(*from, *to, progress)
        }
        (StyleValue::Color(from), StyleValue::Color(to)) => {
            Ok(StyleValue::Color(interpolate_color(*from, *to, progress)?))
        }
        (StyleValue::Boolean(_), StyleValue::Boolean(_))
        | (StyleValue::SemanticColor(_), StyleValue::SemanticColor(_))
        | (StyleValue::Text(_), StyleValue::Text(_))
        | (StyleValue::Bytes(_), StyleValue::Bytes(_))
        | (StyleValue::Enum(_), StyleValue::Enum(_)) => Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::UnsupportedValue,
            "value family has no continuous interpolation contract",
        )),
        _ => Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            "value family has no matching interpolation implementation",
        )),
    }
}

/// Sample two compiled values, selecting discrete values at the segment end.
///
/// # Errors
///
/// Returns an error when progress is invalid, properties differ, or a
/// compiled interpolated value violates its typed family.
pub fn sample_compiled_values(
    from: &CompiledMotionValue,
    to: &CompiledMotionValue,
    progress: u16,
) -> Result<MotionSampledValue, MotionInterpolationError> {
    validate_progress(progress)?;
    if from.property().id() != to.property().id() {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::PropertyMismatch,
            "compiled motion values belong to different properties",
        ));
    }
    let property = from.property();
    if property.mode().is_interpolated() && to.property().mode().is_interpolated() {
        let value = interpolate_style_value(from.value(), to.value(), progress)?;
        validate_sampled_value(property.value_type(), &value)?;
        Ok(MotionSampledValue::new(property, value, MotionSampleKind::Interpolated))
    } else {
        let value =
            if progress == MOTION_PROGRESS_MAX { to.value().clone() } else { from.value().clone() };
        let kind = if property.value_kind() == StyleValueKind::Text {
            MotionSampleKind::Unsupported
        } else {
            MotionSampleKind::Discrete
        };
        Ok(MotionSampledValue::new(property, value, kind))
    }
}

/// Sample one transition value against a compiled property contract.
///
/// Transition declarations carry property metadata but not values. This
/// helper keeps the value validation and interpolation on the engine side so
/// native playback owners do not need to reconstruct the interpolation rules.
/// Discrete properties retain the source value until the terminal sample.
///
/// # Errors
///
/// Returns an error when either value violates the property's schema, the
/// values cannot be interpolated, or the requested progress is invalid.
pub fn sample_compiled_transition_value(
    property: &CompiledMotionProperty,
    from: &StyleValue,
    to: &StyleValue,
    progress: u16,
) -> Result<MotionSampledValue, MotionInterpolationError> {
    validate_progress(progress)?;
    validate_transition_value(property, from)?;
    validate_transition_value(property, to)?;
    if property.is_interpolated() {
        let value = interpolate_style_value(from, to, progress)?;
        validate_sampled_value(property.value_type(), &value)?;
        return Ok(MotionSampledValue::new(property, value, MotionSampleKind::Interpolated));
    }
    let value = if progress == MOTION_PROGRESS_MAX { to.clone() } else { from.clone() };
    Ok(MotionSampledValue::new(property, value, MotionSampleKind::Discrete))
}

fn validate_transition_value(
    property: &CompiledMotionProperty,
    value: &StyleValue,
) -> Result<(), MotionInterpolationError> {
    property.value_type().validate_value(value).map_err(|error| {
        MotionInterpolationError::new(
            MotionInterpolationErrorKind::BoundsExceeded,
            format!("motion property {} rejected a transition value: {error}", property.name()),
        )
    })
}

/// Sample a compiled keyframe set at a direction/easing-adjusted progress.
///
/// # Errors
///
/// Returns an error when progress is invalid or a compiled property has no
/// value to sample.
pub fn sample_compiled_keyframes_at(
    keyframes: &CompiledKeyframes,
    progress: u16,
) -> Result<MotionSample, MotionInterpolationError> {
    validate_progress(progress)?;
    let mut values = Vec::with_capacity(keyframes.properties().len());
    for property in keyframes.properties() {
        let property_values = keyframes
            .frames()
            .iter()
            .flat_map(|frame| {
                frame
                    .declarations()
                    .iter()
                    .filter(|value| value.property().id() == property.id())
                    .map(move |value| (frame.offset(), value))
            })
            .collect::<Vec<_>>();
        let sampled = sample_property(property, &property_values, progress)?;
        values.push(sampled);
    }
    Ok(MotionSample::new(
        MotionTimingSample {
            phase: MotionTimelinePhase::Active,
            progress,
            eased_progress: progress,
            has_iteration: true,
            ..MotionTimingSample::default()
        },
        values,
    ))
}

/// Sample a compiled keyframe set using a scheduler-owned elapsed timestamp.
///
/// # Errors
///
/// Returns an error when timing, easing, value, or arithmetic bounds cannot
/// be represented safely.
pub fn sample_compiled_keyframes(
    keyframes: &CompiledKeyframes,
    timing: MotionTiming,
    elapsed_ms: u64,
    cancelled: bool,
) -> Result<Option<MotionSample>, MotionInterpolationError> {
    let timing_sample = sample_motion_timing(timing, elapsed_ms, cancelled)?;
    if !timing_sample.should_apply(timing.fill()) {
        return Ok(None);
    }
    let mut sample = sample_compiled_keyframes_at(keyframes, timing_sample.eased_progress())?;
    sample.timing = timing_sample;
    Ok(Some(sample))
}

fn sample_property(
    property: &CompiledMotionProperty,
    values: &[(u16, &CompiledMotionValue)],
    progress: u16,
) -> Result<MotionSampledValue, MotionInterpolationError> {
    let Some((first_offset, first)) = values.first() else {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::MissingValue,
            format!("keyframe property {} has no value", property.name()),
        ));
    };
    if let Some((_, value)) = values.iter().rev().find(|(offset, _)| *offset == progress) {
        return Ok(MotionSampledValue::new(
            property,
            value.value().clone(),
            if property.is_interpolated() {
                MotionSampleKind::Interpolated
            } else {
                MotionSampleKind::Discrete
            },
        ));
    }
    if values.len() == 1 {
        return Ok(MotionSampledValue::new(
            property,
            first.value().clone(),
            MotionSampleKind::Discrete,
        ));
    }
    if progress <= *first_offset {
        let (_, first) =
            values.iter().take_while(|(offset, _)| *offset == *first_offset).last().ok_or_else(
                || {
                    MotionInterpolationError::new(
                        MotionInterpolationErrorKind::MissingValue,
                        format!("keyframe property {} has no value", property.name()),
                    )
                },
            )?;
        return Ok(MotionSampledValue::new(
            property,
            first.value().clone(),
            if property.is_interpolated() {
                MotionSampleKind::Interpolated
            } else {
                MotionSampleKind::Discrete
            },
        ));
    }
    let Some((last_offset, last)) = values.last() else {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::MissingValue,
            format!("keyframe property {} has no value", property.name()),
        ));
    };
    if progress >= *last_offset {
        return Ok(MotionSampledValue::new(
            property,
            last.value().clone(),
            if property.is_interpolated() {
                MotionSampleKind::Interpolated
            } else {
                MotionSampleKind::Discrete
            },
        ));
    }
    for pair in values.windows(2) {
        let (left_offset, left) = pair[0];
        let (right_offset, right) = pair[1];
        if progress > right_offset {
            continue;
        }
        let span = u32::from(right_offset - left_offset);
        if span == 0 {
            return Ok(MotionSampledValue::new(
                property,
                right.value().clone(),
                MotionSampleKind::Discrete,
            ));
        }
        let local = u32::from(progress - left_offset) * u32::from(MOTION_PROGRESS_MAX) / span;
        let local = u16::try_from(local).map_err(|_| {
            MotionInterpolationError::arithmetic("keyframe segment progress was not representable")
        })?;
        return sample_compiled_values(left, right, local);
    }
    Ok(MotionSampledValue::new(property, last.value().clone(), MotionSampleKind::Discrete))
}

fn interpolate_signed(from: i64, to: i64, progress: u16) -> Result<i64, MotionInterpolationError> {
    let delta = i128::from(to)
        .checked_sub(i128::from(from))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value delta overflowed"))?;
    let scaled = delta
        .checked_mul(i128::from(progress))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value scale overflowed"))?;
    let numerator = i128::from(from)
        .checked_mul(PROGRESS_DENOMINATOR)
        .and_then(|value| value.checked_add(scaled))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value numerator overflowed"))?;
    let value = round_div_signed(numerator, PROGRESS_DENOMINATOR)
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value division overflowed"))?;
    i64::try_from(value).map_err(|_| {
        MotionInterpolationError::arithmetic("motion value result was not representable")
    })
}

fn interpolate_fraction(
    from_numerator: i64,
    from_denominator: u64,
    to_numerator: i64,
    to_denominator: u64,
    progress: u16,
) -> Result<StyleValue, MotionInterpolationError> {
    if from_denominator == 0 || to_denominator == 0 {
        return Err(MotionInterpolationError::bounds("fraction denominator must be positive"));
    }
    let (from_numerator, from_denominator) = reduce_fraction(from_numerator, from_denominator)?;
    let (to_numerator, to_denominator) = reduce_fraction(to_numerator, to_denominator)?;
    let left = from_numerator
        .checked_mul(to_denominator)
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction numerator overflowed"))?;
    let right = to_numerator
        .checked_mul(from_denominator)
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction numerator overflowed"))?;
    let denominator = from_denominator
        .checked_mul(to_denominator)
        .and_then(|value| value.checked_mul(PROGRESS_DENOMINATOR))
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction denominator overflowed"))?;
    let numerator = left
        .checked_mul(PROGRESS_DENOMINATOR - i128::from(progress))
        .and_then(|value| value.checked_add(right.checked_mul(i128::from(progress))?))
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction interpolation overflowed"))?;
    let divisor = i128::try_from(gcd_i128(numerator.unsigned_abs(), denominator.unsigned_abs()))
        .map_err(|_| {
            MotionInterpolationError::arithmetic("fraction divisor was not representable")
        })?;
    let numerator = numerator / divisor;
    let denominator = denominator / divisor;
    Ok(StyleValue::Fraction {
        numerator: i64::try_from(numerator).map_err(|_| {
            MotionInterpolationError::arithmetic("fraction numerator was not representable")
        })?,
        denominator: u64::try_from(denominator).map_err(|_| {
            MotionInterpolationError::arithmetic("fraction denominator was not representable")
        })?,
    })
}

fn reduce_fraction(
    numerator: i64,
    denominator: u64,
) -> Result<(i128, i128), MotionInterpolationError> {
    if denominator == 0 {
        return Err(MotionInterpolationError::bounds("fraction denominator must be positive"));
    }
    let divisor =
        i128::try_from(gcd_i128(u128::from(numerator.unsigned_abs()), u128::from(denominator)))
            .map_err(|_| {
                MotionInterpolationError::arithmetic("fraction divisor was not representable")
            })?;
    Ok((i128::from(numerator) / divisor, i128::from(denominator) / divisor))
}

fn validate_sampled_value(
    schema: &StyleValueType,
    value: &StyleValue,
) -> Result<(), MotionInterpolationError> {
    let StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } = schema else {
        return Ok(());
    };
    let StyleValue::Fraction { numerator, denominator } = value else {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            "fraction schema received a non-fraction sample",
        ));
    };
    if *denominator == 0
        || *denominator > *max_denominator
        || *numerator < *min_numerator
        || *numerator > *max_numerator
    {
        return Err(MotionInterpolationError::bounds(
            "sampled fraction exceeded the resolved property schema",
        ));
    }
    Ok(())
}

fn interpolate_length(
    from: LayoutLength,
    to: LayoutLength,
    progress: u16,
) -> Result<StyleValue, MotionInterpolationError> {
    let value = match (from, to) {
        (LayoutLength::Fixed(from), LayoutLength::Fixed(to)) => LayoutLength::Fixed(
            u32::try_from(interpolate_unsigned(u64::from(from), u64::from(to), progress)?)
                .map_err(|_| MotionInterpolationError::bounds("fixed length exceeded bounds"))?,
        ),
        (LayoutLength::Percent(from), LayoutLength::Percent(to)) => LayoutLength::Percent(
            u32::try_from(interpolate_unsigned(u64::from(from), u64::from(to), progress)?)
                .map_err(|_| {
                    MotionInterpolationError::bounds("percentage length exceeded bounds")
                })?,
        ),
        (
            LayoutLength::Flex { grow: from_grow, shrink: from_shrink },
            LayoutLength::Flex { grow: to_grow, shrink: to_shrink },
        ) => LayoutLength::Flex {
            grow: u32::try_from(interpolate_unsigned(
                u64::from(from_grow),
                u64::from(to_grow),
                progress,
            )?)
            .map_err(|_| MotionInterpolationError::bounds("flex grow exceeded bounds"))?,
            shrink: u32::try_from(interpolate_unsigned(
                u64::from(from_shrink),
                u64::from(to_shrink),
                progress,
            )?)
            .map_err(|_| MotionInterpolationError::bounds("flex shrink exceeded bounds"))?,
        },
        (LayoutLength::Auto, LayoutLength::Auto) => {
            return Err(MotionInterpolationError::new(
                MotionInterpolationErrorKind::UnsupportedValue,
                "automatic lengths have no continuous interpolation contract",
            ));
        }
        _ => {
            return Err(MotionInterpolationError::new(
                MotionInterpolationErrorKind::ValueKindMismatch,
                "length values must share one layout family",
            ));
        }
    };
    validate_length(value)?;
    Ok(StyleValue::Length(value))
}

fn interpolate_unsigned(
    from: u64,
    to: u64,
    progress: u16,
) -> Result<u64, MotionInterpolationError> {
    let from = i128::from(from);
    let to = i128::from(to);
    let delta = to
        .checked_sub(from)
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned delta overflowed"))?;
    let scaled = delta
        .checked_mul(i128::from(progress))
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned scale overflowed"))?;
    let numerator = from
        .checked_mul(PROGRESS_DENOMINATOR)
        .and_then(|value| value.checked_add(scaled))
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned numerator overflowed"))?;
    let value = round_div_signed(numerator, PROGRESS_DENOMINATOR)
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned division overflowed"))?;
    u64::try_from(value)
        .map_err(|_| MotionInterpolationError::bounds("unsigned interpolation became negative"))
}

fn interpolate_color(
    from: PaintColor,
    to: PaintColor,
    progress: u16,
) -> Result<PaintColor, MotionInterpolationError> {
    Ok(PaintColor::rgba(
        interpolate_channel(from.red, to.red, progress)?,
        interpolate_channel(from.green, to.green, progress)?,
        interpolate_channel(from.blue, to.blue, progress)?,
        interpolate_channel(from.alpha, to.alpha, progress)?,
    ))
}

fn interpolate_channel(from: u8, to: u8, progress: u16) -> Result<u8, MotionInterpolationError> {
    let value = interpolate_signed(i64::from(from), i64::from(to), progress)?;
    u8::try_from(value)
        .map_err(|_| MotionInterpolationError::bounds("color channel exceeded bounds"))
}

/// Interpolate the accepted integer-coefficient [`PaintTransform`] form.
///
/// # Errors
///
/// Returns an error when progress, transform coefficients, or intermediate
/// values exceed the bounded paint contract.
pub fn interpolate_paint_transform(
    from: PaintTransform,
    to: PaintTransform,
    progress: u16,
) -> Result<PaintTransform, MotionInterpolationError> {
    validate_progress(progress)?;
    from.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    to.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    let result = PaintTransform::new(
        interpolate_signed_i32(from.m11, to.m11, progress)?,
        interpolate_signed_i32(from.m12, to.m12, progress)?,
        interpolate_signed_i32(from.m21, to.m21, progress)?,
        interpolate_signed_i32(from.m22, to.m22, progress)?,
        interpolate_signed_i32(from.tx, to.tx, progress)?,
        interpolate_signed_i32(from.ty, to.ty, progress)?,
    );
    result.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    Ok(result)
}

/// Interpolate a paint transform while requiring its transformed damage bounds to fit.
///
/// # Errors
///
/// Returns an error when the source or transformed damage rectangle is empty,
/// outside the bounded paint domain, or overflows checked geometry arithmetic.
pub fn interpolate_paint_transform_with_bounds(
    from: PaintTransform,
    to: PaintTransform,
    progress: u16,
    bounds: PaintRect,
) -> Result<PaintTransform, MotionInterpolationError> {
    bounds.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    validate_transformed_bounds(bounds, from)?;
    validate_transformed_bounds(bounds, to)?;
    let result = interpolate_paint_transform(from, to, progress)?;
    validate_transformed_bounds(bounds, result)?;
    Ok(result)
}

fn interpolate_signed_i32(
    from: i32,
    to: i32,
    progress: u16,
) -> Result<i32, MotionInterpolationError> {
    let value = interpolate_signed(i64::from(from), i64::from(to), progress)?;
    i32::try_from(value)
        .map_err(|_| MotionInterpolationError::bounds("transform component exceeded bounds"))
}

fn validate_transformed_bounds(
    bounds: PaintRect,
    transform: PaintTransform,
) -> Result<(), MotionInterpolationError> {
    let right = i64::from(bounds.x)
        .checked_add(i64::from(bounds.width))
        .ok_or_else(|| MotionInterpolationError::arithmetic("damage bounds overflowed"))?;
    let bottom = i64::from(bounds.y)
        .checked_add(i64::from(bounds.height))
        .ok_or_else(|| MotionInterpolationError::arithmetic("damage bounds overflowed"))?;
    let points = [
        (bounds.x, bounds.y),
        (
            i32::try_from(right)
                .map_err(|_| MotionInterpolationError::bounds("damage x exceeded bounds"))?,
            bounds.y,
        ),
        (
            bounds.x,
            i32::try_from(bottom)
                .map_err(|_| MotionInterpolationError::bounds("damage y exceeded bounds"))?,
        ),
        (
            i32::try_from(right)
                .map_err(|_| MotionInterpolationError::bounds("damage x exceeded bounds"))?,
            i32::try_from(bottom)
                .map_err(|_| MotionInterpolationError::bounds("damage y exceeded bounds"))?,
        ),
    ];
    let mut transformed = points.into_iter().map(|(x, y)| {
        transform
            .apply(crate::PaintPoint::new(x, y))
            .map_err(|error| MotionInterpolationError::bounds(error.to_string()))
    });
    let first = transformed
        .next()
        .ok_or_else(|| MotionInterpolationError::bounds("damage bounds have no corners"))??;
    let mut min_x = first.x;
    let mut min_y = first.y;
    let mut max_x = first.x;
    let mut max_y = first.y;
    for point in transformed {
        let point = point?;
        min_x = min_x.min(point.x);
        min_y = min_y.min(point.y);
        max_x = max_x.max(point.x);
        max_y = max_y.max(point.y);
    }
    let width = u32::try_from(i64::from(max_x) - i64::from(min_x)).map_err(|_| {
        MotionInterpolationError::bounds("transformed damage width exceeded bounds")
    })?;
    let height = u32::try_from(i64::from(max_y) - i64::from(min_y)).map_err(|_| {
        MotionInterpolationError::bounds("transformed damage height exceeded bounds")
    })?;
    PaintRect::try_new(min_x, min_y, width, height)
        .map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    Ok(())
}

fn validate_length(value: LayoutLength) -> Result<(), MotionInterpolationError> {
    match value {
        LayoutLength::Fixed(value) if value <= MAX_LAYOUT_DIMENSION => Ok(()),
        LayoutLength::Percent(value)
            if value <= crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS =>
        {
            Ok(())
        }
        LayoutLength::Flex { grow, shrink }
            if grow <= crate::style_ir::MAX_STYLE_FLEX_WEIGHT
                && shrink <= crate::style_ir::MAX_STYLE_FLEX_WEIGHT =>
        {
            Ok(())
        }
        LayoutLength::Auto => Ok(()),
        LayoutLength::Fixed(_) => {
            Err(MotionInterpolationError::bounds("fixed length exceeded layout bounds"))
        }
        LayoutLength::Percent(_) => {
            Err(MotionInterpolationError::bounds("percentage length exceeded layout bounds"))
        }
        LayoutLength::Flex { .. } => {
            Err(MotionInterpolationError::bounds("flex length exceeded layout bounds"))
        }
    }
}

fn validate_progress(progress: u16) -> Result<(), MotionInterpolationError> {
    if progress > MOTION_PROGRESS_MAX {
        Err(MotionInterpolationError::invalid_progress(progress))
    } else {
        Ok(())
    }
}

fn round_div_signed(numerator: i128, denominator: i128) -> Option<i128> {
    if denominator <= 0 {
        return None;
    }
    let sign = if numerator < 0 { -1 } else { 1 };
    let magnitude = numerator.checked_abs()?;
    let quotient = magnitude / denominator;
    let remainder = magnitude % denominator;
    let rounded = quotient.checked_add(i128::from(remainder * 2 >= denominator))?;
    rounded.checked_mul(sign)
}

fn gcd_i128(mut left: u128, mut right: u128) -> u128 {
    while right != 0 {
        let remainder = left % right;
        left = right;
        right = remainder;
    }
    left.max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    const _: fn(MotionTimingSample) -> u32 = MotionTimingSample::iteration;
    use crate::{KeyframeSet, MotionKeyframe, StyleValue, canonical_style_catalog};

    fn catalog() -> &'static crate::StyleCatalog {
        canonical_style_catalog().expect("canonical catalog")
    }

    fn compiled(name: &str, frames: [MotionKeyframe; 2]) -> CompiledKeyframes {
        crate::compile_keyframes(catalog(), &KeyframeSet::new(name, frames).expect("keyframes"))
            .expect("compiled keyframes")
    }

    #[test]
    fn transition_sampling_uses_the_compiled_property_contract() {
        let declaration =
            crate::TransitionDeclaration::new(["opacity"], 100).expect("transition declaration");
        let transition =
            crate::compile_transition(catalog(), &declaration).expect("compiled transition");
        let property = &transition.properties()[0];
        let sample = sample_compiled_transition_value(
            property,
            &StyleValue::fixed_point(0, 3),
            &StyleValue::fixed_point(1_000, 3),
            5_000,
        )
        .expect("transition sample");
        assert_eq!(sample.value(), &StyleValue::fixed_point(500, 3));
        assert_eq!(sample.kind(), MotionSampleKind::Interpolated);
    }

    #[test]
    fn integer_fixed_fraction_color_and_lengths_are_deterministic() {
        assert_eq!(
            interpolate_style_value(&StyleValue::Integer(0), &StyleValue::Integer(9), 5_000)
                .expect("integer"),
            StyleValue::Integer(5)
        );
        assert_eq!(
            interpolate_style_value(
                &StyleValue::fixed_point(0, 3),
                &StyleValue::fixed_point(1_000, 3),
                5_000,
            )
            .expect("fixed point"),
            StyleValue::fixed_point(500, 3)
        );
        assert_eq!(
            interpolate_style_value(
                &StyleValue::fraction(1, 2),
                &StyleValue::fraction(3, 4),
                5_000,
            )
            .expect("fraction"),
            StyleValue::fraction(5, 8)
        );
        assert_eq!(
            interpolate_style_value(
                &StyleValue::Color(PaintColor::rgb(0, 0, 0)),
                &StyleValue::Color(PaintColor::rgba(255, 100, 1, 200)),
                5_000,
            )
            .expect("color"),
            StyleValue::Color(PaintColor::rgba(128, 50, 1, 228))
        );
        assert_eq!(
            interpolate_style_value(
                &StyleValue::Length(LayoutLength::Fixed(0)),
                &StyleValue::Length(LayoutLength::Fixed(10)),
                5_000,
            )
            .expect("length"),
            StyleValue::Length(LayoutLength::Fixed(5))
        );
    }

    #[test]
    fn mismatched_and_unsupported_values_fail_closed() {
        let error =
            interpolate_style_value(&StyleValue::Integer(0), &StyleValue::Text("x".into()), 5_000)
                .expect_err("kind mismatch");
        assert_eq!(error.kind(), MotionInterpolationErrorKind::ValueKindMismatch);
        let error =
            interpolate_style_value(&StyleValue::Boolean(false), &StyleValue::Boolean(true), 5_000)
                .expect_err("discrete value");
        assert_eq!(error.kind(), MotionInterpolationErrorKind::UnsupportedValue);
        let error = interpolate_style_value(
            &StyleValue::Length(LayoutLength::Fixed(1)),
            &StyleValue::Length(LayoutLength::Percent(1)),
            5_000,
        )
        .expect_err("mixed length families");
        assert_eq!(error.kind(), MotionInterpolationErrorKind::ValueKindMismatch);
    }

    #[test]
    fn easing_and_timing_cover_delay_repeat_direction_fill_and_cancel() {
        assert_eq!(ease_motion_progress(MotionEasing::Linear, 2_500).expect("linear"), 2_500);
        assert_eq!(ease_motion_progress(MotionEasing::StepStart, 0).expect("step start"), 10_000);
        assert_eq!(ease_motion_progress(MotionEasing::StepEnd, 0).expect("step end"), 0);
        let timing = MotionTiming::new(100)
            .with_delay(20)
            .with_repeat(MotionRepeat::count(2))
            .with_direction(MotionDirection::Alternate)
            .with_fill(MotionFill::Both);
        let before = sample_motion_timing(timing, 10, false).expect("before");
        assert_eq!(before.phase(), MotionTimelinePhase::BeforeDelay);
        assert!(before.should_apply(timing.fill()));
        let second = sample_motion_timing(timing, 120, false).expect("second iteration");
        assert_eq!(second.iteration(), 1);
        assert!(second.is_reversed());
        let after = sample_motion_timing(timing, 220, false).expect("after");
        assert_eq!(after.phase(), MotionTimelinePhase::After);
        assert!(after.should_apply(timing.fill()));
        let cancelled = sample_motion_timing(timing, 50, true).expect("cancelled");
        assert_eq!(cancelled.phase(), MotionTimelinePhase::Cancelled);
        assert!(!cancelled.should_apply(timing.fill()));
    }

    #[test]
    fn infinite_alternating_motion_preserves_iteration_parity_past_u32() {
        let timing = MotionTiming::new(1)
            .with_repeat(MotionRepeat::Infinite)
            .with_direction(MotionDirection::Alternate);
        let last_u32_iteration = u64::from(u32::MAX);

        let odd = sample_motion_timing(timing, last_u32_iteration, false).expect("odd iteration");
        assert_eq!(odd.iteration(), u32::MAX);
        assert!(odd.is_reversed());
        assert_eq!(odd.progress(), MOTION_PROGRESS_MAX);

        let even = sample_motion_timing(timing, last_u32_iteration + 1, false)
            .expect("first iteration past u32");
        assert_eq!(even.iteration(), u32::MAX);
        assert!(!even.is_reversed());
        assert_eq!(even.progress(), 0);
    }

    #[test]
    fn zero_duration_is_one_terminal_sample_and_honors_fill() {
        let keyframes = compiled(
            "instant",
            [
                MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                    .expect("first"),
                MotionKeyframe::from_values(
                    MOTION_PROGRESS_MAX,
                    [("opacity", StyleValue::fixed_point(1_000, 3))],
                )
                .expect("last"),
            ],
        );
        for (fill, retains_after) in [
            (MotionFill::None, false),
            (MotionFill::Backwards, false),
            (MotionFill::Forwards, true),
            (MotionFill::Both, true),
        ] {
            let timing = MotionTiming::new(0).with_fill(fill);
            let initial = sample_compiled_keyframes(&keyframes, timing, 0, false)
                .expect("initial sample")
                .expect("zero-duration sample");
            assert_eq!(initial.timing().phase(), MotionTimelinePhase::Active);
            assert!(initial.timing().is_terminal());
            assert_eq!(initial.values()[0].value(), &StyleValue::fixed_point(1_000, 3));
            let later =
                sample_compiled_keyframes(&keyframes, timing, 1, false).expect("terminal sample");
            assert_eq!(later.as_ref().is_some(), retains_after);
            assert!(later.as_ref().is_none_or(|sample| sample.timing().is_complete()));
        }
    }

    #[test]
    fn keyframe_sampling_preserves_discrete_values_and_invalidation() {
        let keyframes = compiled(
            "fade",
            [
                MotionKeyframe::from_values(
                    0,
                    [
                        ("opacity", StyleValue::fixed_point(0, 3)),
                        ("display", StyleValue::enum_member("block")),
                    ],
                )
                .expect("first"),
                MotionKeyframe::from_values(
                    MOTION_PROGRESS_MAX,
                    [
                        ("opacity", StyleValue::fixed_point(1_000, 3)),
                        ("display", StyleValue::enum_member("grid")),
                    ],
                )
                .expect("last"),
            ],
        );
        let sample = sample_compiled_keyframes_at(&keyframes, 5_000).expect("sample");
        assert_eq!(sample.values().len(), 2);
        let opacity = sample
            .values()
            .iter()
            .find(|value| value.property().name() == "opacity")
            .expect("opacity");
        assert_eq!(opacity.value(), &StyleValue::fixed_point(500, 3));
        assert_eq!(opacity.kind(), MotionSampleKind::Interpolated);
        let display = sample
            .values()
            .iter()
            .find(|value| value.property().name() == "display")
            .expect("display");
        assert_eq!(display.value(), &StyleValue::enum_member("block"));
        assert_eq!(display.kind(), MotionSampleKind::Discrete);
        assert!(!sample.affects_layout());
        assert!(sample.is_paint_only());
    }

    #[test]
    fn duplicate_keyframe_offsets_choose_the_last_source_value() {
        let frames = KeyframeSet::new(
            "duplicates",
            [
                MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                    .expect("zero first"),
                MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(100, 3))])
                    .expect("zero last"),
                MotionKeyframe::from_values(5_000, [("opacity", StyleValue::fixed_point(200, 3))])
                    .expect("internal first"),
                MotionKeyframe::from_values(5_000, [("opacity", StyleValue::fixed_point(300, 3))])
                    .expect("internal last"),
                MotionKeyframe::from_values(
                    MOTION_PROGRESS_MAX,
                    [("opacity", StyleValue::fixed_point(400, 3))],
                )
                .expect("final first"),
                MotionKeyframe::from_values(
                    MOTION_PROGRESS_MAX,
                    [("opacity", StyleValue::fixed_point(500, 3))],
                )
                .expect("final last"),
            ],
        )
        .expect("keyframes");
        let compiled = crate::compile_keyframes(catalog(), &frames).expect("compiled keyframes");
        for (progress, expected) in [(0, 100), (5_000, 300), (MOTION_PROGRESS_MAX, 500)] {
            let sample = sample_compiled_keyframes_at(&compiled, progress).expect("sample");
            assert_eq!(sample.values()[0].value(), &StyleValue::fixed_point(expected, 3));
        }
    }

    #[test]
    fn transforms_require_valid_damage_bounds() {
        let from = PaintTransform::translation(0, 0);
        let to = PaintTransform::translation(10, 0);
        assert_eq!(
            interpolate_paint_transform_with_bounds(from, to, 5_000, PaintRect::new(0, 0, 2, 2))
                .expect("transform"),
            PaintTransform::translation(5, 0)
        );
        let error = interpolate_paint_transform_with_bounds(
            from,
            PaintTransform::translation(1_000_000, 0),
            5_000,
            PaintRect::new(32_768, 0, 1, 1),
        )
        .expect_err("damage bounds");
        assert_eq!(error.kind(), MotionInterpolationErrorKind::BoundsExceeded);
    }

    #[test]
    fn reduced_motion_zero_duration_samples_immediately() {
        let keyframes = compiled(
            "reduced",
            [
                MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                    .expect("first"),
                MotionKeyframe::from_values(
                    MOTION_PROGRESS_MAX,
                    [("opacity", StyleValue::fixed_point(1_000, 3))],
                )
                .expect("last"),
            ],
        );
        let timing = MotionTiming::new(0).with_fill(MotionFill::None);
        let sample = sample_compiled_keyframes(&keyframes, timing, 0, false)
            .expect("reduced sample")
            .expect("immediate value");
        assert_eq!(sample.values()[0].value(), &StyleValue::fixed_point(1_000, 3));
    }

    #[test]
    fn fractions_preserve_endpoints_reduce_large_operands_and_respect_schema_bounds() {
        let from = StyleValue::fraction(2, 4);
        let to = StyleValue::fraction(6, 8);
        assert_eq!(interpolate_style_value(&from, &to, 0).expect("first endpoint"), from);
        assert_eq!(
            interpolate_style_value(&from, &to, MOTION_PROGRESS_MAX).expect("last endpoint"),
            to
        );

        let factor = 1_u64 << 32;
        let from = StyleValue::fraction(
            i64::try_from(1_000_000_000_u64 * factor).expect("large numerator"),
            2_000_000_000_u64 * factor,
        );
        let to = StyleValue::fraction(
            i64::try_from(2_000_000_000_u64 * factor).expect("large numerator"),
            3_000_000_000_u64 * factor,
        );
        assert_eq!(
            interpolate_style_value(&from, &to, 5_000).expect("reduced large fractions"),
            StyleValue::fraction(7, 12)
        );
        assert!(
            validate_sampled_value(
                &StyleValueType::fraction(10, 0, 10).expect("fraction schema"),
                &StyleValue::fraction(7, 12),
            )
            .is_err()
        );
    }
}
