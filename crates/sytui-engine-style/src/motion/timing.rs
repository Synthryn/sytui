//! Motion policy, easing, repeat, fill, direction and play-state values.

use std::str::FromStr;

use super::scheduling::MotionCompiler;
use super::validation::{
    MAX_MOTION_PROPERTIES, MAX_MOTION_REPEAT, MotionCompileError, MotionDiagnostic,
    MotionDiagnosticCode,
};

/// Policy selected by the host for motion declarations.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionPolicy {
    /// Preserve the declared timing and values.
    #[default]
    Full,
    /// Keep the declaration but collapse it to one immediate state change.
    Reduced,
    /// Disable the motion timeline while preserving the application values.
    Disabled,
}

impl MotionPolicy {
    /// Return the stable policy spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Reduced => "reduced",
            Self::Disabled => "disabled",
        }
    }
}

/// Resulting state of one compiled transition or animation.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionStatus {
    /// The declaration remains continuously playable.
    #[default]
    Enabled,
    /// The declaration remains available but is reduced to an immediate pass.
    Simplified,
    /// The declaration is retained for diagnostics but cannot play.
    Disabled,
}

/// Easing function retained as typed data for the interpolation phase.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd, Default)]
pub enum MotionEasing {
    /// Constant progress.
    Linear,
    /// Standard ease curve.
    #[default]
    Ease,
    /// Accelerating curve.
    EaseIn,
    /// Decelerating curve.
    EaseOut,
    /// Accelerate then decelerate.
    EaseInOut,
    /// Jump to the first step.
    StepStart,
    /// Jump to the final step.
    StepEnd,
    /// A cubic-bezier curve in signed basis points.
    CubicBezier {
        /// First control point x, in signed basis points.
        x1: i16,
        /// First control point y, in signed basis points.
        y1: i16,
        /// Second control point x, in signed basis points.
        x2: i16,
        /// Second control point y, in signed basis points.
        y2: i16,
    },
    /// A bounded steps curve.
    Steps {
        /// Number of steps.
        count: u16,
        /// Whether the jump happens at the start of each step.
        start: bool,
    },
}

impl MotionEasing {
    /// Construct and validate a cubic-bezier curve.
    ///
    /// # Errors
    ///
    /// Returns an error when control points exceed the bounded curve domain.
    pub fn cubic_bezier(x1: i16, y1: i16, x2: i16, y2: i16) -> Result<Self, MotionCompileError> {
        if !(0..=10_000).contains(&x1) || !(0..=10_000).contains(&x2) {
            return Err(MotionCompileError::invalid(
                "motion cubic-bezier x coordinates must be in 0..=10000",
            ));
        }
        if !(-10_000..=20_000).contains(&y1) || !(-10_000..=20_000).contains(&y2) {
            return Err(MotionCompileError::invalid(
                "motion cubic-bezier y coordinates exceed the bounded range",
            ));
        }
        Ok(Self::CubicBezier { x1, y1, x2, y2 })
    }

    /// Construct and validate a steps easing function.
    ///
    /// # Errors
    ///
    /// Returns an error when the step count is zero or exceeds the bound.
    pub fn steps(count: u16, start: bool) -> Result<Self, MotionCompileError> {
        if count == 0 || usize::from(count) > MAX_MOTION_PROPERTIES * 256 {
            return Err(MotionCompileError::invalid("motion steps count must be in 1..=4096"));
        }
        Ok(Self::Steps { count, start })
    }

    /// Return the stable source spelling for built-in curves.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::Ease => "ease",
            Self::EaseIn => "ease-in",
            Self::EaseOut => "ease-out",
            Self::EaseInOut => "ease-in-out",
            Self::StepStart => "step-start",
            Self::StepEnd => "step-end",
            Self::CubicBezier { .. } => "cubic-bezier",
            Self::Steps { .. } => "steps",
        }
    }
}

impl FromStr for MotionEasing {
    type Err = MotionCompileError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value.trim() {
            "linear" => Ok(Self::Linear),
            "ease" => Ok(Self::Ease),
            "ease-in" => Ok(Self::EaseIn),
            "ease-out" => Ok(Self::EaseOut),
            "ease-in-out" => Ok(Self::EaseInOut),
            "step-start" => Ok(Self::StepStart),
            "step-end" => Ok(Self::StepEnd),
            _ => Err(MotionCompileError::invalid("motion easing must use a bounded named easing")),
        }
    }
}

/// Repeat count for an animation timeline.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionRepeat {
    /// Run a finite number of iterations, including zero.
    Count(u32),
    /// Continue until the owning scheduler cancels the timeline.
    Infinite,
}

impl Default for MotionRepeat {
    fn default() -> Self {
        Self::Count(1)
    }
}

impl MotionRepeat {
    /// Construct a finite repeat count.
    #[must_use]
    pub const fn count(value: u32) -> Self {
        Self::Count(value)
    }

    /// Construct and validate a finite repeat count.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the canonical repeat bound.
    pub fn try_count(value: u32) -> Result<Self, MotionCompileError> {
        if value > MAX_MOTION_REPEAT {
            return Err(MotionCompileError::limit(format!(
                "motion repeat {value} exceeds maximum {MAX_MOTION_REPEAT}"
            )));
        }
        Ok(Self::Count(value))
    }

    /// Return the finite count, or `None` for an infinite timeline.
    #[must_use]
    pub const fn count_value(self) -> Option<u32> {
        match self {
            Self::Count(value) => Some(value),
            Self::Infinite => None,
        }
    }
}

/// Fill behavior retained for the playback phase.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionFill {
    /// Do not retain a before/after value.
    #[default]
    None,
    /// Retain the first keyframe while delayed.
    Backwards,
    /// Retain the final keyframe after completion.
    Forwards,
    /// Retain both before and after values.
    Both,
}

/// Direction behavior retained for the playback phase.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionDirection {
    /// Play source order on every iteration.
    #[default]
    Normal,
    /// Play reverse source order on every iteration.
    Reverse,
    /// Alternate source order each iteration.
    Alternate,
    /// Alternate reverse source order each iteration.
    AlternateReverse,
}

/// Explicit play state retained for the scheduler.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionPlayState {
    /// The owning scheduler may advance the timeline.
    #[default]
    Running,
    /// The owning scheduler must retain the current position.
    Paused,
}

/// Timing metadata shared by transitions and animations.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct MotionTiming {
    duration_ms: u32,
    delay_ms: u32,
    easing: MotionEasing,
    repeat: MotionRepeat,
    fill: MotionFill,
    direction: MotionDirection,
    play_state: MotionPlayState,
}

impl MotionTiming {
    /// Construct timing with a duration; remaining values use application defaults.
    #[must_use]
    pub const fn new(duration_ms: u32) -> Self {
        Self { duration_ms, ..Self::const_default() }
    }

    const fn const_default() -> Self {
        Self {
            duration_ms: 0,
            delay_ms: 0,
            easing: MotionEasing::Ease,
            repeat: MotionRepeat::Count(1),
            fill: MotionFill::None,
            direction: MotionDirection::Normal,
            play_state: MotionPlayState::Running,
        }
    }

    /// Return duration in milliseconds.
    #[must_use]
    pub const fn duration_ms(self) -> u32 {
        self.duration_ms
    }

    /// Return delay in milliseconds.
    #[must_use]
    pub const fn delay_ms(self) -> u32 {
        self.delay_ms
    }

    /// Return easing metadata.
    #[must_use]
    pub const fn easing(self) -> MotionEasing {
        self.easing
    }

    /// Return repeat metadata.
    #[must_use]
    pub const fn repeat(self) -> MotionRepeat {
        self.repeat
    }

    /// Return fill metadata.
    #[must_use]
    pub const fn fill(self) -> MotionFill {
        self.fill
    }

    /// Return direction metadata.
    #[must_use]
    pub const fn direction(self) -> MotionDirection {
        self.direction
    }

    /// Return play-state metadata.
    #[must_use]
    pub const fn play_state(self) -> MotionPlayState {
        self.play_state
    }

    /// Set duration in milliseconds.
    #[must_use]
    pub const fn with_duration(mut self, value: u32) -> Self {
        self.duration_ms = value;
        self
    }

    /// Set delay in milliseconds.
    #[must_use]
    pub const fn with_delay(mut self, value: u32) -> Self {
        self.delay_ms = value;
        self
    }

    /// Set easing metadata.
    #[must_use]
    pub const fn with_easing(mut self, value: MotionEasing) -> Self {
        self.easing = value;
        self
    }

    /// Set repeat metadata.
    #[must_use]
    pub const fn with_repeat(mut self, value: MotionRepeat) -> Self {
        self.repeat = value;
        self
    }

    /// Set fill metadata.
    #[must_use]
    pub const fn with_fill(mut self, value: MotionFill) -> Self {
        self.fill = value;
        self
    }

    /// Set direction metadata.
    #[must_use]
    pub const fn with_direction(mut self, value: MotionDirection) -> Self {
        self.direction = value;
        self
    }

    /// Set play-state metadata.
    #[must_use]
    pub const fn with_play_state(mut self, value: MotionPlayState) -> Self {
        self.play_state = value;
        self
    }
}

impl MotionCompiler<'_> {
    pub(super) fn apply_timing(
        &self,
        timing: MotionTiming,
    ) -> Result<MotionTiming, MotionCompileError> {
        if timing.duration_ms() > self.limits.max_duration_ms {
            return Err(MotionCompileError::limit("motion duration exceeds configured limit"));
        }
        if timing.delay_ms() > self.limits.max_delay_ms {
            return Err(MotionCompileError::limit("motion delay exceeds configured limit"));
        }
        if let MotionRepeat::Count(value) = timing.repeat()
            && value > self.limits.max_repeat
        {
            return Err(MotionCompileError::limit("motion repeat exceeds configured limit"));
        }
        Ok(timing)
    }

    pub(super) fn policy_timing(
        &self,
        timing: MotionTiming,
        diagnostics: &mut Vec<MotionDiagnostic>,
    ) -> (MotionTiming, MotionStatus) {
        match self.policy {
            MotionPolicy::Full => (timing, MotionStatus::Enabled),
            MotionPolicy::Reduced => {
                diagnostics.push(MotionDiagnostic::new(
                    MotionDiagnosticCode::MotionSimplified,
                    None,
                    None,
                    "reduced-motion policy collapsed duration, delay, and repeats",
                ));
                (
                    MotionTiming::new(0)
                        .with_easing(MotionEasing::Linear)
                        .with_repeat(MotionRepeat::Count(1))
                        .with_delay(0),
                    MotionStatus::Simplified,
                )
            }
            MotionPolicy::Disabled => {
                diagnostics.push(MotionDiagnostic::new(
                    MotionDiagnosticCode::MotionDisabled,
                    None,
                    None,
                    "motion policy disabled this timeline",
                ));
                (
                    MotionTiming::new(0)
                        .with_easing(MotionEasing::Linear)
                        .with_repeat(MotionRepeat::Count(0))
                        .with_delay(0),
                    MotionStatus::Disabled,
                )
            }
        }
    }
}
