use std::fmt;

use crate::{CompiledMotionProperty, DirtyFlags, MotionFill, StyleInvalidation, StyleValue};

/// The inclusive progress domain used by motion sampling.
pub const MOTION_PROGRESS_MAX: u16 = crate::MAX_MOTION_OFFSET;

/// Stable classification for a failed interpolation or sample.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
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
    #[must_use]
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
    #[must_use]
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
    pub(super) fn new(kind: MotionInterpolationErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn invalid_progress(progress: u16) -> Self {
        Self::new(
            MotionInterpolationErrorKind::InvalidProgress,
            format!("motion progress {progress} exceeds {MOTION_PROGRESS_MAX}"),
        )
    }

    pub(super) fn arithmetic(message: impl Into<String>) -> Self {
        Self::new(MotionInterpolationErrorKind::ArithmeticOverflow, message)
    }

    pub(super) fn bounds(message: impl Into<String>) -> Self {
        Self::new(MotionInterpolationErrorKind::BoundsExceeded, message)
    }

    /// Return the stable classification.
    #[must_use]
    pub const fn kind(&self) -> MotionInterpolationErrorKind {
        self.kind
    }

    /// Return the stable diagnostic code.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.kind.code()
    }

    /// Return the actionable detail.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for MotionInterpolationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code(), self.message)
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
    pub(super) fn new(
        property: &CompiledMotionProperty,
        value: StyleValue,
        kind: MotionSampleKind,
    ) -> Self {
        Self { property: property.clone(), value, kind }
    }

    /// Return the compiled property contract.
    #[must_use]
    pub const fn property(&self) -> &CompiledMotionProperty {
        &self.property
    }

    /// Return the sampled typed value.
    #[must_use]
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }

    /// Return how the value was selected.
    #[must_use]
    pub const fn kind(&self) -> MotionSampleKind {
        self.kind
    }

    /// Return the property's invalidation class.
    #[must_use]
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.property.invalidation()
    }

    /// Return all retained dirty flags for this sampled value.
    #[must_use]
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
    pub(super) phase: MotionTimelinePhase,
    pub(super) iteration: u64,
    pub(super) progress: u16,
    pub(super) eased_progress: u16,
    pub(super) reversed: bool,
    pub(super) paused: bool,
    pub(super) has_iteration: bool,
    pub(super) terminal: bool,
}

impl MotionTimingSample {
    /// Return the timeline phase.
    #[must_use]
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
    #[must_use]
    pub const fn iteration(self) -> u32 {
        if self.iteration > u32::MAX as u64 { u32::MAX } else { self.iteration as u32 }
    }

    /// Return direction-adjusted progress before easing.
    #[must_use]
    pub const fn progress(self) -> u16 {
        self.progress
    }

    /// Return direction-adjusted progress after easing.
    #[must_use]
    pub const fn eased_progress(self) -> u16 {
        self.eased_progress
    }

    /// Return whether the direction reverses this iteration.
    #[must_use]
    pub const fn is_reversed(self) -> bool {
        self.reversed
    }

    /// Return whether the owning scheduler has paused this timeline.
    #[must_use]
    pub const fn is_paused(self) -> bool {
        self.paused
    }

    /// Return whether a real iteration exists (a zero-repeat timeline has none).
    #[must_use]
    pub const fn has_iteration(self) -> bool {
        self.has_iteration
    }

    /// Return whether the scheduler can retire this timeline after the sample.
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        self.terminal || matches!(self.phase, MotionTimelinePhase::After)
    }

    /// Return whether a value should be applied under the supplied fill mode.
    #[must_use]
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
    #[must_use]
    pub const fn is_complete(self) -> bool {
        self.is_terminal()
    }
}

/// One complete sampled keyframe state and its invalidation closure.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionSample {
    pub(super) timing: MotionTimingSample,
    values: Vec<MotionSampledValue>,
    invalidation: DirtyFlags,
}

impl MotionSample {
    pub(super) fn new(timing: MotionTimingSample, values: Vec<MotionSampledValue>) -> Self {
        let invalidation =
            values.iter().fold(DirtyFlags::NONE, |flags, value| flags | value.dirty_flags());
        Self { timing, values, invalidation }
    }

    /// Return timing metadata for this sample.
    #[must_use]
    pub const fn timing(&self) -> MotionTimingSample {
        self.timing
    }

    /// Return sampled values in compiled property order.
    #[must_use]
    pub fn values(&self) -> &[MotionSampledValue] {
        &self.values
    }

    /// Return the invalidation closure for all sampled properties.
    #[must_use]
    pub const fn invalidation(&self) -> DirtyFlags {
        self.invalidation
    }

    /// Return whether any sampled property requires layout work.
    #[must_use]
    pub const fn affects_layout(&self) -> bool {
        self.invalidation.contains(DirtyFlags::LAYOUT)
    }

    /// Return whether this sample only requires paint work.
    #[must_use]
    pub const fn is_paint_only(&self) -> bool {
        self.invalidation.contains(DirtyFlags::PAINT)
            && !self.invalidation.contains(DirtyFlags::LAYOUT)
    }
}
