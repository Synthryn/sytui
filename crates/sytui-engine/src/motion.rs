//! Bounded, application-oriented transition and keyframe declarations.
//!
//! This module owns the typed declaration boundary only.  It does not read a
//! clock, schedule frames, interpolate values, or lower output.  Those
//! responsibilities remain with the later animation and renderer phases.

use std::{fmt, str::FromStr};

use crate::{
    LayoutLength, StyleCatalog, StyleInvalidation, StylePropertyId, StyleValue, StyleValueKind,
    StyleValueType,
};

/// Maximum properties in one transition or keyframe set.
pub const MAX_MOTION_PROPERTIES: usize = 16;
/// Maximum keyframes in one named keyframe set.
pub const MAX_MOTION_KEYFRAMES: usize = 64;
/// Maximum property declarations across one named keyframe set.
pub const MAX_MOTION_KEYFRAME_DECLARATIONS: usize = 256;
/// Maximum transition, animation, or keyframe sets in one declaration list.
pub const MAX_MOTION_TIMELINES: usize = 16;
/// Maximum UTF-8 bytes in a named animation or keyframe set.
pub const MAX_MOTION_NAME_BYTES: usize = 128;
/// Maximum duration admitted by the application timeline.
pub const MAX_MOTION_DURATION_MS: u32 = crate::MAX_LAYOUT_DIMENSION;
/// Maximum delay admitted by the application timeline.
pub const MAX_MOTION_DELAY_MS: u32 = crate::MAX_LAYOUT_DIMENSION;
/// Maximum finite repeat count admitted by the application timeline.
pub const MAX_MOTION_REPEAT: u32 = crate::MAX_LAYOUT_DIMENSION;
/// Maximum keyframe offset in basis points (`10_000` is 100%).
pub const MAX_MOTION_OFFSET: u16 = 10_000;

/// Bounds applied before motion declarations allocate or compile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MotionLimits {
    /// Maximum properties in one declaration.
    pub max_properties: usize,
    /// Maximum keyframes in one named set.
    pub max_keyframes: usize,
    /// Maximum total property declarations in one named set.
    pub max_keyframe_declarations: usize,
    /// Maximum name length in UTF-8 bytes.
    pub max_name_bytes: usize,
    /// Maximum duration in milliseconds.
    pub max_duration_ms: u32,
    /// Maximum delay in milliseconds.
    pub max_delay_ms: u32,
    /// Maximum finite repeat count.
    pub max_repeat: u32,
    /// Maximum transition, animation, and keyframe sets in one input.
    pub max_timelines: usize,
}

impl MotionLimits {
    /// Construct and validate custom motion bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    #[expect(
        clippy::too_many_arguments,
        reason = "The bounded constructor mirrors the independently configurable motion limits."
    )]
    pub fn new(
        max_properties: usize,
        max_keyframes: usize,
        max_keyframe_declarations: usize,
        max_name_bytes: usize,
        max_duration_ms: u32,
        max_delay_ms: u32,
        max_repeat: u32,
        max_timelines: usize,
    ) -> Result<Self, MotionCompileError> {
        let limits = Self {
            max_properties,
            max_keyframes,
            max_keyframe_declarations,
            max_name_bytes,
            max_duration_ms,
            max_delay_ms,
            max_repeat,
            max_timelines,
        };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate custom bounds against the canonical application ceiling.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    pub fn validate(self) -> Result<(), MotionCompileError> {
        if self.max_properties == 0 || self.max_properties > MAX_MOTION_PROPERTIES {
            return Err(MotionCompileError::limit(format!(
                "motion property limit must be in 1..={MAX_MOTION_PROPERTIES}"
            )));
        }
        if self.max_keyframes == 0 || self.max_keyframes > MAX_MOTION_KEYFRAMES {
            return Err(MotionCompileError::limit(format!(
                "motion keyframe limit must be in 1..={MAX_MOTION_KEYFRAMES}"
            )));
        }
        if self.max_keyframe_declarations == 0
            || self.max_keyframe_declarations > MAX_MOTION_KEYFRAME_DECLARATIONS
        {
            return Err(MotionCompileError::limit(format!(
                "motion keyframe declaration limit must be in 1..={MAX_MOTION_KEYFRAME_DECLARATIONS}"
            )));
        }
        if self.max_name_bytes == 0 || self.max_name_bytes > MAX_MOTION_NAME_BYTES {
            return Err(MotionCompileError::limit(format!(
                "motion name limit must be in 1..={MAX_MOTION_NAME_BYTES}"
            )));
        }
        if self.max_duration_ms > MAX_MOTION_DURATION_MS {
            return Err(MotionCompileError::limit(format!(
                "motion duration limit exceeds maximum {MAX_MOTION_DURATION_MS}"
            )));
        }
        if self.max_delay_ms > MAX_MOTION_DELAY_MS {
            return Err(MotionCompileError::limit(format!(
                "motion delay limit exceeds maximum {MAX_MOTION_DELAY_MS}"
            )));
        }
        if self.max_repeat > MAX_MOTION_REPEAT {
            return Err(MotionCompileError::limit(format!(
                "motion repeat limit exceeds maximum {MAX_MOTION_REPEAT}"
            )));
        }
        if self.max_timelines == 0 || self.max_timelines > MAX_MOTION_TIMELINES {
            return Err(MotionCompileError::limit(format!(
                "motion timeline limit must be in 1..={MAX_MOTION_TIMELINES}"
            )));
        }
        Ok(())
    }
}

impl Default for MotionLimits {
    fn default() -> Self {
        Self {
            max_properties: MAX_MOTION_PROPERTIES,
            max_keyframes: MAX_MOTION_KEYFRAMES,
            max_keyframe_declarations: MAX_MOTION_KEYFRAME_DECLARATIONS,
            max_name_bytes: MAX_MOTION_NAME_BYTES,
            max_duration_ms: MAX_MOTION_DURATION_MS,
            max_delay_ms: MAX_MOTION_DELAY_MS,
            max_repeat: MAX_MOTION_REPEAT,
            max_timelines: MAX_MOTION_TIMELINES,
        }
    }
}

/// Stable classification for a failed motion declaration.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionCompileErrorKind {
    /// The declaration shape or value is malformed.
    InvalidValue,
    /// A property/name cannot be resolved in the canonical catalog.
    UnknownProperty,
    /// A property is known but cannot be used by the motion boundary.
    UnsupportedProperty,
    /// A declaration violates a configured bound.
    LimitExceeded,
    /// A property or keyframe name occurs more than once where uniqueness is required.
    Duplicate,
    /// A referenced keyframe set does not exist.
    MissingKeyframes,
}

impl MotionCompileErrorKind {
    /// Return the stable diagnostic code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidValue => "SYTUI_MOTION_INVALID_VALUE",
            Self::UnknownProperty => "SYTUI_MOTION_UNKNOWN_PROPERTY",
            Self::UnsupportedProperty => "SYTUI_MOTION_UNSUPPORTED_PROPERTY",
            Self::LimitExceeded => "SYTUI_MOTION_LIMIT_EXCEEDED",
            Self::Duplicate => "SYTUI_MOTION_DUPLICATE",
            Self::MissingKeyframes => "SYTUI_MOTION_MISSING_KEYFRAMES",
        }
    }

    /// Alias for [`Self::as_str`].
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// Error returned when a typed motion declaration cannot be compiled.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionCompileError {
    kind: MotionCompileErrorKind,
    property: Option<StylePropertyId>,
    name: Option<String>,
    message: String,
}

impl MotionCompileError {
    fn new(
        kind: MotionCompileErrorKind,
        property: Option<StylePropertyId>,
        name: Option<String>,
        message: impl Into<String>,
    ) -> Self {
        Self { kind, property, name, message: message.into() }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(MotionCompileErrorKind::InvalidValue, None, None, message)
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(MotionCompileErrorKind::LimitExceeded, None, None, message)
    }

    /// Return the stable error classification.
    pub const fn kind(&self) -> MotionCompileErrorKind {
        self.kind
    }

    /// Return the stable diagnostic code.
    pub const fn code(&self) -> &'static str {
        self.kind.code()
    }

    /// Return the property identity associated with this error, when known.
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the keyframe or property name associated with this error.
    pub fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    /// Return the stable error detail.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for MotionCompileError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message)
    }
}

impl std::error::Error for MotionCompileError {}

/// Stable non-fatal diagnostic emitted for a discrete or simplified motion.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionDiagnosticCode {
    /// A known property has no typed interpolation contract.
    NonAnimatableProperty,
    /// A keyframe property has incompatible value kinds.
    ValueKindMismatch,
    /// A known property is outside the executable catalog support boundary.
    UnsupportedProperty,
    /// Motion policy intentionally removed continuous motion.
    MotionDisabled,
    /// Motion policy intentionally reduced continuous motion.
    MotionSimplified,
}

impl MotionDiagnosticCode {
    /// Return the stable machine-readable code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NonAnimatableProperty => "SYTUI_MOTION_NON_ANIMATABLE_PROPERTY",
            Self::ValueKindMismatch => "SYTUI_MOTION_VALUE_KIND_MISMATCH",
            Self::UnsupportedProperty => "SYTUI_MOTION_UNSUPPORTED_PROPERTY",
            Self::MotionDisabled => "SYTUI_MOTION_DISABLED",
            Self::MotionSimplified => "SYTUI_MOTION_SIMPLIFIED",
        }
    }

    /// Alias for [`Self::as_str`].
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// One stable non-fatal motion diagnostic.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionDiagnostic {
    code: MotionDiagnosticCode,
    property: Option<StylePropertyId>,
    property_name: Option<String>,
    detail: String,
}

impl MotionDiagnostic {
    fn new(
        code: MotionDiagnosticCode,
        property: Option<StylePropertyId>,
        property_name: Option<&str>,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            code,
            property,
            property_name: property_name.map(str::to_owned),
            detail: detail.into(),
        }
    }

    /// Return the stable diagnostic classification.
    pub const fn kind(&self) -> MotionDiagnosticCode {
        self.code
    }

    /// Return the stable diagnostic code.
    pub const fn code(&self) -> &'static str {
        self.code.code()
    }

    /// Return the associated property identity, when known.
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the associated canonical property name, when known.
    pub fn property_name(&self) -> Option<&str> {
        self.property_name.as_deref()
    }

    /// Return the stable diagnostic detail.
    pub fn detail(&self) -> &str {
        &self.detail
    }

    /// Return a complete stable diagnostic string.
    pub fn message(&self) -> String {
        match self.property_name() {
            Some(name) => format!("{}: {} ({name})", self.code(), self.detail),
            None => format!("{}: {}", self.code(), self.detail),
        }
    }
}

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
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionEasing {
    /// Constant progress.
    Linear,
    /// Standard ease curve.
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
    CubicBezier { x1: i16, y1: i16, x2: i16, y2: i16 },
    /// A bounded steps curve.
    Steps { count: u16, start: bool },
}

impl Default for MotionEasing {
    fn default() -> Self {
        Self::Ease
    }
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
    pub const fn duration_ms(self) -> u32 {
        self.duration_ms
    }

    /// Return delay in milliseconds.
    pub const fn delay_ms(self) -> u32 {
        self.delay_ms
    }

    /// Return easing metadata.
    pub const fn easing(self) -> MotionEasing {
        self.easing
    }

    /// Return repeat metadata.
    pub const fn repeat(self) -> MotionRepeat {
        self.repeat
    }

    /// Return fill metadata.
    pub const fn fill(self) -> MotionFill {
        self.fill
    }

    /// Return direction metadata.
    pub const fn direction(self) -> MotionDirection {
        self.direction
    }

    /// Return play-state metadata.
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

/// A property reference accepted by a transition or keyframe declaration.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionPropertyRef {
    /// A canonical registry property identity.
    Id(StylePropertyId),
    /// A canonical property name resolved during compilation.
    Name(String),
}

impl From<StylePropertyId> for MotionPropertyRef {
    fn from(value: StylePropertyId) -> Self {
        Self::Id(value)
    }
}

impl From<&str> for MotionPropertyRef {
    fn from(value: &str) -> Self {
        Self::Name(value.to_owned())
    }
}

impl From<String> for MotionPropertyRef {
    fn from(value: String) -> Self {
        Self::Name(value)
    }
}

/// One keyframe property value before catalog resolution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionValueDeclaration {
    property: MotionPropertyRef,
    value: StyleValue,
}

impl MotionValueDeclaration {
    /// Construct one typed property value.
    #[must_use]
    pub fn new(property: impl Into<MotionPropertyRef>, value: StyleValue) -> Self {
        Self { property: property.into(), value }
    }

    /// Return the unresolved property reference.
    pub const fn property(&self) -> &MotionPropertyRef {
        &self.property
    }

    /// Return the typed value.
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }
}

/// One keyframe at a normalized offset.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionKeyframe {
    offset: u16,
    declarations: Vec<MotionValueDeclaration>,
}

impl MotionKeyframe {
    /// Construct a keyframe while enforcing the canonical declaration bound.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] declarations. The iterator is consumed only
    /// through the bound plus one element.
    pub fn new<I>(offset: u16, declarations: I) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = MotionValueDeclaration>,
    {
        Ok(Self {
            offset,
            declarations: collect_bounded(
                declarations,
                MAX_MOTION_PROPERTIES,
                "motion keyframe property limit exceeded",
            )?,
        })
    }

    /// Construct a keyframe from property/value pairs.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] declarations.
    pub fn from_values<I, P>(offset: u16, declarations: I) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = (P, StyleValue)>,
        P: Into<MotionPropertyRef>,
    {
        Self::new(
            offset,
            declarations
                .into_iter()
                .map(|(property, value)| MotionValueDeclaration::new(property, value)),
        )
    }

    /// Return the normalized offset in basis points.
    pub const fn offset(&self) -> u16 {
        self.offset
    }

    /// Return property declarations in source order.
    pub fn declarations(&self) -> &[MotionValueDeclaration] {
        &self.declarations
    }
}

/// A named, bounded keyframe declaration set.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyframeSet {
    name: String,
    frames: Vec<MotionKeyframe>,
}

impl KeyframeSet {
    /// Construct a named keyframe set while enforcing the canonical frame bound.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_KEYFRAMES`] frames. The iterator is consumed only through
    /// the bound plus one element.
    pub fn new<I>(name: impl AsRef<str>, frames: I) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = MotionKeyframe>,
    {
        validate_name(name.as_ref(), MAX_MOTION_NAME_BYTES, "keyframe name")?;
        Ok(Self {
            name: name.as_ref().to_owned(),
            frames: collect_bounded(
                frames,
                MAX_MOTION_KEYFRAMES,
                "motion keyframe limit exceeded",
            )?,
        })
    }

    /// Return the keyframe set name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return keyframes in source order.
    pub fn frames(&self) -> &[MotionKeyframe] {
        &self.frames
    }
}

/// A transition declaration before catalog resolution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TransitionDeclaration {
    properties: Vec<MotionPropertyRef>,
    timing: MotionTiming,
}

impl TransitionDeclaration {
    /// Construct a transition declaration with a duration.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] properties.
    pub fn new<I, P>(properties: I, duration_ms: u32) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = P>,
        P: Into<MotionPropertyRef>,
    {
        Ok(Self {
            properties: collect_bounded(
                properties.into_iter().map(Into::into),
                MAX_MOTION_PROPERTIES,
                "motion transition property limit exceeded",
            )?,
            timing: MotionTiming::new(duration_ms),
        })
    }

    /// Construct a transition from complete timing metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] properties.
    pub fn with_timing<I, P>(
        properties: I,
        timing: MotionTiming,
    ) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = P>,
        P: Into<MotionPropertyRef>,
    {
        Ok(Self {
            properties: collect_bounded(
                properties.into_iter().map(Into::into),
                MAX_MOTION_PROPERTIES,
                "motion transition property limit exceeded",
            )?,
            timing,
        })
    }

    /// Return transition properties in source order.
    pub fn properties(&self) -> &[MotionPropertyRef] {
        &self.properties
    }

    /// Return transition timing.
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return a transition with a changed delay.
    #[must_use]
    pub const fn with_delay(mut self, value: u32) -> Self {
        self.timing = self.timing.with_delay(value);
        self
    }

    /// Return a transition with a changed easing.
    #[must_use]
    pub const fn with_easing(mut self, value: MotionEasing) -> Self {
        self.timing = self.timing.with_easing(value);
        self
    }
}

/// An animation declaration referencing a named keyframe set.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnimationDeclaration {
    name: String,
    timing: MotionTiming,
}

impl AnimationDeclaration {
    /// Construct an animation declaration with a duration.
    ///
    /// # Errors
    ///
    /// Returns an error when the animation name is not a bounded identifier.
    pub fn new(name: impl AsRef<str>, duration_ms: u32) -> Result<Self, MotionCompileError> {
        validate_name(name.as_ref(), MAX_MOTION_NAME_BYTES, "animation name")?;
        Ok(Self { name: name.as_ref().to_owned(), timing: MotionTiming::new(duration_ms) })
    }

    /// Construct an animation declaration from complete timing metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the animation name is not a bounded identifier.
    pub fn with_timing(
        name: impl AsRef<str>,
        timing: MotionTiming,
    ) -> Result<Self, MotionCompileError> {
        validate_name(name.as_ref(), MAX_MOTION_NAME_BYTES, "animation name")?;
        Ok(Self { name: name.as_ref().to_owned(), timing })
    }

    /// Return the referenced keyframe set name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return animation timing.
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }
}

/// Complete motion declaration input for one style program.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct MotionDeclarations {
    transitions: Vec<TransitionDeclaration>,
    keyframes: Vec<KeyframeSet>,
    animations: Vec<AnimationDeclaration>,
}

impl MotionDeclarations {
    /// Construct an empty declaration set.
    #[must_use]
    pub const fn new() -> Self {
        Self { transitions: Vec::new(), keyframes: Vec::new(), animations: Vec::new() }
    }

    /// Add a transition declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when this input already contains
    /// [`MAX_MOTION_TIMELINES`] declarations.
    pub fn push_transition(
        &mut self,
        transition: TransitionDeclaration,
    ) -> Result<(), MotionCompileError> {
        self.reserve_timeline()?;
        self.transitions.push(transition);
        Ok(())
    }

    /// Add a keyframe set.
    ///
    /// # Errors
    ///
    /// Returns an error when this input already contains
    /// [`MAX_MOTION_TIMELINES`] declarations.
    pub fn push_keyframes(&mut self, keyframes: KeyframeSet) -> Result<(), MotionCompileError> {
        self.reserve_timeline()?;
        self.keyframes.push(keyframes);
        Ok(())
    }

    /// Add an animation declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when this input already contains
    /// [`MAX_MOTION_TIMELINES`] declarations.
    pub fn push_animation(
        &mut self,
        animation: AnimationDeclaration,
    ) -> Result<(), MotionCompileError> {
        self.reserve_timeline()?;
        self.animations.push(animation);
        Ok(())
    }

    /// Return transitions in source order.
    pub fn transitions(&self) -> &[TransitionDeclaration] {
        &self.transitions
    }

    /// Return keyframe sets in source order.
    pub fn keyframes(&self) -> &[KeyframeSet] {
        &self.keyframes
    }

    /// Return animations in source order.
    pub fn animations(&self) -> &[AnimationDeclaration] {
        &self.animations
    }

    fn reserve_timeline(&self) -> Result<(), MotionCompileError> {
        let count = self
            .transitions
            .len()
            .checked_add(self.keyframes.len())
            .and_then(|count| count.checked_add(self.animations.len()))
            .ok_or_else(|| MotionCompileError::limit("motion timeline count overflow"))?;
        if count >= MAX_MOTION_TIMELINES {
            return Err(MotionCompileError::limit("motion timeline limit exceeded"));
        }
        Ok(())
    }
}

/// Whether a property is continuously interpolable or changes discretely.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionPropertyMode {
    /// The property schema has a typed interpolation contract.
    Interpolated,
    /// The property changes only at a discrete timeline boundary.
    Discrete,
}

impl MotionPropertyMode {
    /// Return whether interpolation is admitted by the declaration compiler.
    pub const fn is_interpolated(self) -> bool {
        matches!(self, Self::Interpolated)
    }
}

/// A resolved property contract retained by a compiled timeline.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionProperty {
    id: StylePropertyId,
    name: String,
    mode: MotionPropertyMode,
    value_kind: StyleValueKind,
    value_type: StyleValueType,
    invalidation: StyleInvalidation,
}

impl CompiledMotionProperty {
    /// Return the canonical property identity.
    pub const fn id(&self) -> StylePropertyId {
        self.id
    }

    /// Return the canonical property name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return interpolation mode.
    pub const fn mode(&self) -> MotionPropertyMode {
        self.mode
    }

    /// Return the value schema kind.
    pub const fn value_kind(&self) -> StyleValueKind {
        self.value_kind
    }

    /// Return the resolved value schema used to validate sampled values.
    pub const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the invalidation class used by the owning style catalog.
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.invalidation
    }

    /// Return whether this property has a typed interpolation contract.
    pub const fn is_interpolated(&self) -> bool {
        self.mode.is_interpolated()
    }
}

/// One compiled keyframe declaration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionValue {
    property: CompiledMotionProperty,
    value: StyleValue,
}

impl CompiledMotionValue {
    /// Return the resolved property contract.
    pub const fn property(&self) -> &CompiledMotionProperty {
        &self.property
    }

    /// Return the typed value.
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }
}

/// One compiled keyframe at a normalized offset.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionKeyframe {
    offset: u16,
    declarations: Vec<CompiledMotionValue>,
}

impl CompiledMotionKeyframe {
    /// Return the normalized offset in basis points.
    pub const fn offset(&self) -> u16 {
        self.offset
    }

    /// Return compiled values in source order.
    pub fn declarations(&self) -> &[CompiledMotionValue] {
        &self.declarations
    }
}

/// Compiled named keyframes retained for the interpolation phase.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledKeyframes {
    name: String,
    frames: Vec<CompiledMotionKeyframe>,
    properties: Vec<CompiledMotionProperty>,
    diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledKeyframes {
    /// Return the canonical keyframe set name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return compiled keyframes in source order.
    pub fn frames(&self) -> &[CompiledMotionKeyframe] {
        &self.frames
    }

    /// Return the union of properties in first-seen order.
    pub fn properties(&self) -> &[CompiledMotionProperty] {
        &self.properties
    }

    /// Return non-fatal diagnostics.
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }

    /// Return whether any property changes discretely.
    pub fn has_discrete_properties(&self) -> bool {
        self.properties.iter().any(|property| !property.is_interpolated())
    }
}

/// Compiled transition declaration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledTransition {
    properties: Vec<CompiledMotionProperty>,
    timing: MotionTiming,
    status: MotionStatus,
    diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledTransition {
    /// Return compiled properties in source order.
    pub fn properties(&self) -> &[CompiledMotionProperty] {
        &self.properties
    }

    /// Return policy-adjusted timing.
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return policy-adjusted status.
    pub const fn status(&self) -> MotionStatus {
        self.status
    }

    /// Return non-fatal diagnostics.
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }
}

/// Compiled animation declaration and its resolved keyframes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledAnimation {
    name: String,
    timing: MotionTiming,
    status: MotionStatus,
    keyframes: CompiledKeyframes,
    diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledAnimation {
    /// Return the referenced keyframe set name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return policy-adjusted timing.
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return policy-adjusted status.
    pub const fn status(&self) -> MotionStatus {
        self.status
    }

    /// Return compiled named keyframes.
    pub const fn keyframes(&self) -> &CompiledKeyframes {
        &self.keyframes
    }

    /// Return non-fatal diagnostics from policy and keyframe compilation.
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }
}

/// Complete compiled motion timeline collection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionTimeline {
    transitions: Vec<CompiledTransition>,
    keyframes: Vec<CompiledKeyframes>,
    animations: Vec<CompiledAnimation>,
    policy: MotionPolicy,
    diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledMotionTimeline {
    /// Return transitions in source order.
    pub fn transitions(&self) -> &[CompiledTransition] {
        &self.transitions
    }

    /// Return named keyframes in source order.
    pub fn keyframes(&self) -> &[CompiledKeyframes] {
        &self.keyframes
    }

    /// Return animations in source order.
    pub fn animations(&self) -> &[CompiledAnimation] {
        &self.animations
    }

    /// Return the policy used during compilation.
    pub const fn policy(&self) -> MotionPolicy {
        self.policy
    }

    /// Return all non-fatal diagnostics in deterministic declaration order.
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }

    /// Return whether this compilation contains no executable timeline.
    pub fn is_empty(&self) -> bool {
        self.transitions.is_empty() && self.animations.is_empty() && self.keyframes.is_empty()
    }
}

/// Typed transition/keyframe compiler over the canonical style catalog.
pub struct MotionCompiler<'a> {
    catalog: &'a StyleCatalog,
    limits: MotionLimits,
    policy: MotionPolicy,
}

impl<'a> MotionCompiler<'a> {
    /// Construct a compiler with canonical bounds and full motion policy.
    #[must_use]
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog, limits: MotionLimits::const_default(), policy: MotionPolicy::Full }
    }

    /// Construct a compiler with custom bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied limits exceed the canonical ceiling.
    pub fn with_limits(
        catalog: &'a StyleCatalog,
        limits: MotionLimits,
    ) -> Result<Self, MotionCompileError> {
        limits.validate()?;
        Ok(Self { catalog, limits, policy: MotionPolicy::Full })
    }

    /// Return the catalog used for property identity and value validation.
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Return configured motion bounds.
    pub const fn limits(&self) -> MotionLimits {
        self.limits
    }

    /// Return the host motion policy.
    pub const fn policy(&self) -> MotionPolicy {
        self.policy
    }

    /// Return a compiler with a host motion policy.
    #[must_use]
    pub const fn with_policy(mut self, policy: MotionPolicy) -> Self {
        self.policy = policy;
        self
    }

    /// Compile one transition declaration transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when timing, property identity, or declaration bounds
    /// are invalid.
    pub fn compile_transition(
        &self,
        declaration: &TransitionDeclaration,
    ) -> Result<CompiledTransition, MotionCompileError> {
        let timing = self.apply_timing(declaration.timing())?;
        if declaration.properties().is_empty() {
            return Err(MotionCompileError::invalid(
                "motion transition must name at least one property",
            ));
        }
        if declaration.properties().len() > self.limits.max_properties {
            return Err(MotionCompileError::limit("motion transition property limit exceeded"));
        }
        let mut properties = Vec::with_capacity(declaration.properties().len());
        let mut diagnostics = Vec::new();
        for property in declaration.properties() {
            let property = self.resolve_property(property)?;
            if properties.iter().any(|item: &CompiledMotionProperty| item.id == property.id) {
                return Err(MotionCompileError::new(
                    MotionCompileErrorKind::Duplicate,
                    Some(property.id),
                    Some(property.name.clone()),
                    "motion transition property occurs more than once",
                ));
            }
            self.record_mode_diagnostic(&property, &mut diagnostics);
            properties.push(property);
        }
        let (timing, status) = self.policy_timing(timing, &mut diagnostics);
        Ok(CompiledTransition { properties, timing, status, diagnostics })
    }

    /// Compile one named keyframe set transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when names, offsets, values, or declaration bounds are
    /// invalid.
    #[expect(
        clippy::too_many_lines,
        reason = "The keyframe admission path validates each bounded declaration before publishing."
    )]
    pub fn compile_keyframes(
        &self,
        declaration: &KeyframeSet,
    ) -> Result<CompiledKeyframes, MotionCompileError> {
        validate_name(declaration.name(), self.limits.max_name_bytes, "keyframe name")?;
        if declaration.frames().len() < 2 {
            return Err(MotionCompileError::invalid(
                "motion keyframe set must contain at least two frames",
            ));
        }
        if declaration.frames().len() > self.limits.max_keyframes {
            return Err(MotionCompileError::limit("motion keyframe limit exceeded"));
        }

        let mut frames = Vec::with_capacity(declaration.frames().len());
        let mut properties: Vec<CompiledMotionProperty> = Vec::new();
        let mut diagnostics = Vec::new();
        let mut previous_offset = None;
        let mut total_declarations = 0_usize;
        for frame in declaration.frames() {
            if frame.offset() > MAX_MOTION_OFFSET {
                return Err(MotionCompileError::invalid(format!(
                    "motion keyframe offset {} exceeds {MAX_MOTION_OFFSET}",
                    frame.offset()
                )));
            }
            if previous_offset.is_some_and(|previous| frame.offset() < previous) {
                return Err(MotionCompileError::invalid(
                    "motion keyframe offsets must be in nondecreasing order",
                ));
            }
            previous_offset = Some(frame.offset());
            total_declarations =
                total_declarations.checked_add(frame.declarations().len()).ok_or_else(|| {
                    MotionCompileError::limit("motion keyframe declaration count overflow")
                })?;
            if total_declarations > self.limits.max_keyframe_declarations {
                return Err(MotionCompileError::limit(
                    "motion keyframe declaration limit exceeded",
                ));
            }
            if frame.declarations().len() > self.limits.max_properties {
                return Err(MotionCompileError::limit("motion keyframe property limit exceeded"));
            }
            let mut compiled = Vec::with_capacity(frame.declarations().len());
            for declaration in frame.declarations() {
                let property = self.resolve_property(declaration.property())?;
                if compiled
                    .iter()
                    .any(|item: &CompiledMotionValue| item.property.id() == property.id)
                {
                    return Err(MotionCompileError::new(
                        MotionCompileErrorKind::Duplicate,
                        Some(property.id),
                        Some(property.name),
                        "motion keyframe property occurs more than once at one offset",
                    ));
                }
                let entry = self.catalog.get(property.id).ok_or_else(|| {
                    MotionCompileError::new(
                        MotionCompileErrorKind::UnknownProperty,
                        Some(property.id),
                        Some(property.name.clone()),
                        "motion property disappeared from the style catalog",
                    )
                })?;
                entry.validate_value(declaration.value()).map_err(|error| {
                    MotionCompileError::new(
                        MotionCompileErrorKind::InvalidValue,
                        Some(property.id),
                        Some(property.name.clone()),
                        error.to_string(),
                    )
                })?;
                compiled.push(CompiledMotionValue { property, value: declaration.value().clone() });
            }
            frames.push(CompiledMotionKeyframe { offset: frame.offset(), declarations: compiled });
        }

        for frame in &frames {
            for value in &frame.declarations {
                if !properties.iter().any(|item| item.id == value.property.id) {
                    if properties.len() >= self.limits.max_properties {
                        return Err(MotionCompileError::limit(
                            "motion keyframe property limit exceeded",
                        ));
                    }
                    properties.push(value.property.clone());
                }
            }
        }
        for property in &mut properties {
            let property_id = property.id;
            let values = frames
                .iter()
                .flat_map(|frame| frame.declarations.iter())
                .filter(|value| value.property.id == property_id)
                .map(|value| &value.value)
                .collect::<Vec<_>>();
            let mode = concrete_mode(property, &values);
            property.mode = mode;
            if mode == MotionPropertyMode::Discrete {
                self.record_keyframe_diagnostic(property, &values, &mut diagnostics);
            }
            for frame in &mut frames {
                for value in &mut frame.declarations {
                    if value.property.id == property_id {
                        value.property.mode = mode;
                    }
                }
            }
        }
        Ok(CompiledKeyframes {
            name: declaration.name().to_owned(),
            frames,
            properties,
            diagnostics,
        })
    }

    /// Compile an animation declaration against a named keyframe set.
    ///
    /// # Errors
    ///
    /// Returns an error when timing, names, or the supplied keyframe set do
    /// not satisfy the typed timeline contract.
    pub fn compile_animation(
        &self,
        declaration: &AnimationDeclaration,
        keyframes: &KeyframeSet,
    ) -> Result<CompiledAnimation, MotionCompileError> {
        validate_name(declaration.name(), self.limits.max_name_bytes, "animation name")?;
        if declaration.name() != keyframes.name() {
            return Err(MotionCompileError::new(
                MotionCompileErrorKind::MissingKeyframes,
                None,
                Some(declaration.name().to_owned()),
                "animation name does not match the supplied keyframe set",
            ));
        }
        let keyframes = self.compile_keyframes(keyframes)?;
        let mut diagnostics = keyframes.diagnostics().to_vec();
        let timing = self.apply_timing(declaration.timing())?;
        let (timing, status) = self.policy_timing(timing, &mut diagnostics);
        Ok(CompiledAnimation {
            name: declaration.name().to_owned(),
            timing,
            status,
            keyframes,
            diagnostics,
        })
    }

    /// Compile complete transitions, keyframes, and animations transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when any child declaration fails validation or a
    /// referenced keyframe set is missing.
    pub fn compile(
        &self,
        declarations: &MotionDeclarations,
    ) -> Result<CompiledMotionTimeline, MotionCompileError> {
        self.limits.validate()?;
        let timeline_count = declarations
            .transitions()
            .len()
            .checked_add(declarations.keyframes().len())
            .and_then(|count| count.checked_add(declarations.animations().len()))
            .ok_or_else(|| MotionCompileError::limit("motion timeline count overflow"))?;
        if timeline_count > self.limits.max_timelines {
            return Err(MotionCompileError::limit("motion timeline limit exceeded"));
        }

        let mut keyframes = Vec::with_capacity(declarations.keyframes().len());
        for declaration in declarations.keyframes() {
            if keyframes.iter().any(|item: &CompiledKeyframes| item.name == declaration.name()) {
                return Err(MotionCompileError::new(
                    MotionCompileErrorKind::Duplicate,
                    None,
                    Some(declaration.name().to_owned()),
                    "motion keyframe name occurs more than once",
                ));
            }
            keyframes.push(self.compile_keyframes(declaration)?);
        }
        let mut transitions = Vec::with_capacity(declarations.transitions().len());
        let mut diagnostics = Vec::new();
        for declaration in declarations.transitions() {
            let transition = self.compile_transition(declaration)?;
            extend_unique(&mut diagnostics, transition.diagnostics());
            transitions.push(transition);
        }
        let mut animations = Vec::with_capacity(declarations.animations().len());
        for declaration in declarations.animations() {
            let source = declarations
                .keyframes()
                .iter()
                .find(|item| item.name() == declaration.name())
                .ok_or_else(|| {
                    MotionCompileError::new(
                        MotionCompileErrorKind::MissingKeyframes,
                        None,
                        Some(declaration.name().to_owned()),
                        "animation references an unknown keyframe set",
                    )
                })?;
            let animation = self.compile_animation(declaration, source)?;
            extend_unique(&mut diagnostics, animation.diagnostics());
            animations.push(animation);
        }
        for item in &keyframes {
            extend_unique(&mut diagnostics, item.diagnostics());
        }
        Ok(CompiledMotionTimeline {
            transitions,
            keyframes,
            animations,
            policy: self.policy,
            diagnostics,
        })
    }

    fn resolve_property(
        &self,
        property: &MotionPropertyRef,
    ) -> Result<CompiledMotionProperty, MotionCompileError> {
        let entry = match property {
            MotionPropertyRef::Id(id) => self.catalog.get(*id),
            MotionPropertyRef::Name(name) => {
                validate_name(name, self.limits.max_name_bytes, "motion property name")?;
                self.catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name)
            }
        }
        .ok_or_else(|| {
            let (property, name) = match property {
                MotionPropertyRef::Id(id) => (Some(*id), None),
                MotionPropertyRef::Name(name) => (None, Some(name.clone())),
            };
            MotionCompileError::new(
                MotionCompileErrorKind::UnknownProperty,
                property,
                name,
                "motion property is absent from the canonical style catalog",
            )
        })?;
        let mode = if entry.is_supported()
            && is_interpolable_schema(entry.name(), entry.value_type().kind())
        {
            MotionPropertyMode::Interpolated
        } else {
            MotionPropertyMode::Discrete
        };
        Ok(CompiledMotionProperty {
            id: entry.id(),
            name: entry.name().to_owned(),
            mode,
            value_kind: entry.value_type().kind(),
            value_type: entry.value_type().clone(),
            invalidation: entry.invalidation(),
        })
    }

    fn record_mode_diagnostic(
        &self,
        property: &CompiledMotionProperty,
        diagnostics: &mut Vec<MotionDiagnostic>,
    ) {
        if !self.catalog.get(property.id).is_some_and(crate::StyleCatalogEntry::is_supported) {
            diagnostics.push(MotionDiagnostic::new(
                MotionDiagnosticCode::UnsupportedProperty,
                Some(property.id),
                Some(&property.name),
                "property is retained as a discrete state change because its catalog support is explicit",
            ));
        } else if !property.is_interpolated() {
            diagnostics.push(MotionDiagnostic::new(
                MotionDiagnosticCode::NonAnimatableProperty,
                Some(property.id),
                Some(&property.name),
                "property changes discretely because no typed interpolation contract exists",
            ));
        }
    }

    fn record_keyframe_diagnostic(
        &self,
        property: &CompiledMotionProperty,
        values: &[&StyleValue],
        diagnostics: &mut Vec<MotionDiagnostic>,
    ) {
        if !self.catalog.get(property.id).is_some_and(crate::StyleCatalogEntry::is_supported)
            || !is_interpolable_schema(property.name(), property.value_kind)
        {
            self.record_mode_diagnostic(property, diagnostics);
        } else if !concrete_values_compatible(property, values) {
            diagnostics.push(MotionDiagnostic::new(
                MotionDiagnosticCode::ValueKindMismatch,
                Some(property.id),
                Some(&property.name),
                "keyframe values do not share one typed interpolation kind",
            ));
        }
    }

    fn apply_timing(&self, timing: MotionTiming) -> Result<MotionTiming, MotionCompileError> {
        if timing.duration_ms() > self.limits.max_duration_ms {
            return Err(MotionCompileError::limit("motion duration exceeds configured limit"));
        }
        if timing.delay_ms() > self.limits.max_delay_ms {
            return Err(MotionCompileError::limit("motion delay exceeds configured limit"));
        }
        if let MotionRepeat::Count(value) = timing.repeat() {
            if value > self.limits.max_repeat {
                return Err(MotionCompileError::limit("motion repeat exceeds configured limit"));
            }
        }
        Ok(timing)
    }

    fn policy_timing(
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

impl MotionLimits {
    const fn const_default() -> Self {
        Self {
            max_properties: MAX_MOTION_PROPERTIES,
            max_keyframes: MAX_MOTION_KEYFRAMES,
            max_keyframe_declarations: MAX_MOTION_KEYFRAME_DECLARATIONS,
            max_name_bytes: MAX_MOTION_NAME_BYTES,
            max_duration_ms: MAX_MOTION_DURATION_MS,
            max_delay_ms: MAX_MOTION_DELAY_MS,
            max_repeat: MAX_MOTION_REPEAT,
            max_timelines: MAX_MOTION_TIMELINES,
        }
    }
}

fn is_interpolable_schema(name: &str, kind: StyleValueKind) -> bool {
    matches!(
        kind,
        StyleValueKind::Integer
            | StyleValueKind::FixedPoint
            | StyleValueKind::Fraction
            | StyleValueKind::Length
            | StyleValueKind::Color
    ) || (matches!(name, "color" | "background-color" | "border-color" | "outline-color")
        && matches!(kind, StyleValueKind::SemanticColor))
}

fn concrete_mode(property: &CompiledMotionProperty, values: &[&StyleValue]) -> MotionPropertyMode {
    if property.mode == MotionPropertyMode::Discrete
        || !is_interpolable_schema(property.name(), property.value_kind())
        || values.is_empty()
        || !concrete_values_compatible(property, values)
    {
        MotionPropertyMode::Discrete
    } else {
        MotionPropertyMode::Interpolated
    }
}

fn concrete_values_compatible(property: &CompiledMotionProperty, values: &[&StyleValue]) -> bool {
    let Some(first) = values.first() else { return false };
    if !schema_accepts_value(property.value_kind(), first.kind()) {
        return false;
    }
    values.iter().all(|value| concrete_values_match(first, value))
}

fn schema_accepts_value(schema: StyleValueKind, value: StyleValueKind) -> bool {
    schema == value || (schema == StyleValueKind::SemanticColor && value == StyleValueKind::Color)
}

fn concrete_values_match(first: &StyleValue, value: &StyleValue) -> bool {
    match (first, value) {
        (StyleValue::Color(_), StyleValue::Color(_)) => true,
        (
            StyleValue::FixedPoint { scale: left, .. },
            StyleValue::FixedPoint { scale: right, .. },
        ) => left == right,
        (StyleValue::Length(left), StyleValue::Length(right)) => {
            length_families_match(*left, *right)
        }
        (left, right)
            if left.kind() == right.kind() && !matches!(left, StyleValue::SemanticColor(_)) =>
        {
            true
        }
        _ => false,
    }
}

fn length_families_match(left: LayoutLength, right: LayoutLength) -> bool {
    matches!(
        (left, right),
        (LayoutLength::Fixed(_), LayoutLength::Fixed(_))
            | (LayoutLength::Percent(_), LayoutLength::Percent(_))
            | (LayoutLength::Flex { .. }, LayoutLength::Flex { .. })
    )
}

fn extend_unique(diagnostics: &mut Vec<MotionDiagnostic>, additions: &[MotionDiagnostic]) {
    for diagnostic in additions {
        if !diagnostics.contains(diagnostic) {
            diagnostics.push(diagnostic.clone());
        }
    }
}

fn collect_bounded<I>(
    values: I,
    maximum: usize,
    message: &str,
) -> Result<Vec<I::Item>, MotionCompileError>
where
    I: IntoIterator,
{
    let mut iterator = values.into_iter();
    let (lower, upper) = iterator.size_hint();
    if lower > maximum || upper.is_some_and(|count| count > maximum) {
        return Err(MotionCompileError::limit(message));
    }
    let mut retained = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { break };
        retained.push(value);
    }
    if iterator.next().is_some() {
        return Err(MotionCompileError::limit(message));
    }
    Ok(retained)
}

fn validate_name(value: &str, maximum: usize, label: &str) -> Result<(), MotionCompileError> {
    if value.is_empty() || value.len() > maximum {
        return Err(MotionCompileError::invalid(format!(
            "{label} must be 1..={maximum} UTF-8 bytes"
        )));
    }
    if value.bytes().next().is_none_or(|byte| !byte.is_ascii_alphabetic() && byte != b'_')
        || !value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(MotionCompileError::invalid(format!("{label} must be an ASCII identifier")));
    }
    Ok(())
}

/// Compile one transition declaration with canonical bounds and full motion policy.
///
/// # Errors
///
/// Returns an error when the declaration is malformed or references an unknown
/// property.
pub fn compile_transition(
    catalog: &StyleCatalog,
    declaration: &TransitionDeclaration,
) -> Result<CompiledTransition, MotionCompileError> {
    MotionCompiler::new(catalog).compile_transition(declaration)
}

/// Compile one named keyframe set with canonical bounds and full motion policy.
///
/// # Errors
///
/// Returns an error when names, offsets, values, or declaration bounds are
/// invalid.
pub fn compile_keyframes(
    catalog: &StyleCatalog,
    declaration: &KeyframeSet,
) -> Result<CompiledKeyframes, MotionCompileError> {
    MotionCompiler::new(catalog).compile_keyframes(declaration)
}

/// Compile a complete motion declaration set with canonical bounds and policy.
///
/// # Errors
///
/// Returns an error when any child declaration fails validation or references a
/// missing keyframe set.
pub fn compile_motion(
    catalog: &StyleCatalog,
    declarations: &MotionDeclarations,
) -> Result<CompiledMotionTimeline, MotionCompileError> {
    MotionCompiler::new(catalog).compile(declarations)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LayoutLength, PaintColor, canonical_style_catalog};

    fn catalog() -> &'static StyleCatalog {
        canonical_style_catalog().expect("canonical catalog")
    }

    #[test]
    fn transition_compilation_is_deterministic_and_typed() {
        let declaration = TransitionDeclaration::with_timing(
            ["opacity", "background-color"],
            MotionTiming::new(150).with_delay(20).with_easing(MotionEasing::EaseInOut),
        )
        .expect("transition declaration");
        let first = compile_transition(catalog(), &declaration).expect("transition");
        let second = compile_transition(catalog(), &declaration).expect("repeat transition");
        assert_eq!(first, second);
        assert_eq!(first.timing().duration_ms(), 150);
        assert_eq!(first.timing().delay_ms(), 20);
        assert!(first.properties().iter().all(CompiledMotionProperty::is_interpolated));
        assert!(first.diagnostics().is_empty());
    }

    #[test]
    fn keyframes_retain_typed_values_and_discrete_diagnostics() {
        let keyframes = KeyframeSet::new(
            "fade",
            [
                MotionKeyframe::from_values(
                    0,
                    [
                        ("opacity", StyleValue::fixed_point(0, 3)),
                        ("display", StyleValue::enum_member("block")),
                    ],
                )
                .expect("first keyframe"),
                MotionKeyframe::from_values(
                    MAX_MOTION_OFFSET,
                    [
                        ("opacity", StyleValue::fixed_point(1_000, 3)),
                        ("display", StyleValue::enum_member("grid")),
                    ],
                )
                .expect("last keyframe"),
            ],
        )
        .expect("keyframe set");
        let compiled = compile_keyframes(catalog(), &keyframes).expect("keyframes");
        assert_eq!(compiled.name(), "fade");
        assert_eq!(compiled.frames().len(), 2);
        assert_eq!(compiled.frames()[0].declarations()[0].value(), &StyleValue::fixed_point(0, 3));
        assert!(compiled.has_discrete_properties());
        assert!(
            compiled
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.code() == "SYTUI_MOTION_NON_ANIMATABLE_PROPERTY")
        );
    }

    #[test]
    fn invalid_and_non_animatable_values_fail_or_report_stably() {
        let invalid = KeyframeSet::new(
            "bad",
            [MotionKeyframe::from_values(
                0,
                [("width", StyleValue::Length(LayoutLength::Fixed(1)))],
            )
            .expect("keyframe")],
        )
        .expect("keyframe set");
        let error = compile_keyframes(catalog(), &invalid).expect_err("missing endpoint");
        assert_eq!(error.kind(), MotionCompileErrorKind::InvalidValue);

        let transition = TransitionDeclaration::new(["display"], 10).expect("transition");
        let compiled = compile_transition(catalog(), &transition).expect("discrete transition");
        assert_eq!(compiled.properties()[0].mode(), MotionPropertyMode::Discrete);
        assert_eq!(compiled.diagnostics()[0].code(), "SYTUI_MOTION_NON_ANIMATABLE_PROPERTY");

        let color = KeyframeSet::new(
            "color",
            [
                MotionKeyframe::from_values(
                    0,
                    [("background-color", StyleValue::Color(PaintColor::rgb(0, 0, 0)))],
                )
                .expect("first keyframe"),
                MotionKeyframe::from_values(
                    MAX_MOTION_OFFSET,
                    [("background-color", StyleValue::Color(PaintColor::rgb(255, 255, 255)))],
                )
                .expect("last keyframe"),
            ],
        )
        .expect("keyframe set");
        assert!(compile_keyframes(catalog(), &color).is_ok());
    }

    #[test]
    fn bounds_and_policy_are_enforced_without_clock_or_output_work() {
        let oversized = TransitionDeclaration::new(["opacity"], MAX_MOTION_DURATION_MS + 1)
            .expect("transition");
        let error = compile_transition(catalog(), &oversized).expect_err("duration bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

        let transition =
            TransitionDeclaration::new(["opacity"], 300).expect("transition").with_delay(80);
        let reduced = MotionCompiler::new(catalog())
            .with_policy(MotionPolicy::Reduced)
            .compile_transition(&transition)
            .expect("reduced transition");
        assert_eq!(reduced.status(), MotionStatus::Simplified);
        assert_eq!(reduced.timing().duration_ms(), 0);
        assert_eq!(reduced.timing().delay_ms(), 0);
        assert_eq!(reduced.diagnostics()[0].code(), "SYTUI_MOTION_SIMPLIFIED");

        let disabled = MotionCompiler::new(catalog())
            .with_policy(MotionPolicy::Disabled)
            .compile_transition(&TransitionDeclaration::new(["opacity"], 300).expect("transition"))
            .expect("disabled transition");
        assert_eq!(disabled.status(), MotionStatus::Disabled);
        assert_eq!(disabled.diagnostics()[0].code(), "SYTUI_MOTION_DISABLED");
    }

    #[test]
    fn complete_input_resolves_named_keyframes_transactionally() {
        let keyframes = KeyframeSet::new(
            "pulse",
            [
                MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                    .expect("first keyframe"),
                MotionKeyframe::from_values(
                    MAX_MOTION_OFFSET,
                    [("opacity", StyleValue::fixed_point(1_000, 3))],
                )
                .expect("last keyframe"),
            ],
        )
        .expect("keyframe set");
        let mut input = MotionDeclarations::new();
        input.push_keyframes(keyframes).expect("keyframes");
        input
            .push_animation(
                AnimationDeclaration::with_timing(
                    "pulse",
                    MotionTiming::new(200).with_repeat(MotionRepeat::Infinite),
                )
                .expect("animation declaration"),
            )
            .expect("animation");
        let compiled = compile_motion(catalog(), &input).expect("motion");
        assert_eq!(compiled.keyframes().len(), 1);
        assert_eq!(compiled.animations().len(), 1);
        assert_eq!(compiled.animations()[0].timing().repeat(), MotionRepeat::Infinite);
    }

    #[test]
    fn constructors_and_insertions_reject_oversized_iterators_without_retaining_them() {
        let error = MotionKeyframe::new(
            0,
            std::iter::repeat_with(|| {
                MotionValueDeclaration::new("opacity", StyleValue::fixed_point(0, 3))
            })
            .take(MAX_MOTION_PROPERTIES + 1),
        )
        .expect_err("keyframe property bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

        let empty_frame = || MotionKeyframe::new(0, std::iter::empty()).expect("empty frame");
        let error = KeyframeSet::new(
            "too-many-frames",
            std::iter::repeat_with(empty_frame).take(MAX_MOTION_KEYFRAMES + 1),
        )
        .expect_err("keyframe bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

        let error = KeyframeSet::new("x".repeat(MAX_MOTION_NAME_BYTES + 1), std::iter::empty())
            .expect_err("keyframe name bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::InvalidValue);

        let error = TransitionDeclaration::new(
            std::iter::repeat("opacity").take(MAX_MOTION_PROPERTIES + 1),
            1,
        )
        .expect_err("transition property bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

        let error = AnimationDeclaration::new("x".repeat(MAX_MOTION_NAME_BYTES + 1), 1)
            .expect_err("animation name bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::InvalidValue);

        let transition = TransitionDeclaration::new(["opacity"], 1).expect("transition");
        let mut declarations = MotionDeclarations::new();
        for _ in 0..MAX_MOTION_TIMELINES {
            declarations.push_transition(transition.clone()).expect("timeline capacity");
        }
        let error = declarations.push_transition(transition).expect_err("motion timeline bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);
    }

    #[test]
    fn custom_limits_are_checked_before_compiled_storage() {
        let limits = MotionLimits {
            max_properties: 1,
            max_keyframes: 2,
            max_keyframe_declarations: 2,
            max_name_bytes: 16,
            max_duration_ms: 10,
            max_delay_ms: 10,
            max_repeat: 2,
            max_timelines: 1,
        };
        let compiler = MotionCompiler::with_limits(catalog(), limits).expect("limits");
        let transition = TransitionDeclaration::new(["opacity", "color"], 1).expect("transition");
        let error = compiler.compile_transition(&transition).expect_err("property bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

        let keyframe = |offset| {
            MotionKeyframe::from_values(offset, [("opacity", StyleValue::fixed_point(0, 3))])
                .expect("keyframe")
        };
        let keyframes = KeyframeSet::new("small", [keyframe(0), keyframe(MAX_MOTION_OFFSET)])
            .expect("keyframe set");
        let mut declarations = MotionDeclarations::new();
        declarations.push_keyframes(keyframes).expect("keyframes");
        declarations
            .push_animation(AnimationDeclaration::new("small", 1).expect("animation declaration"))
            .expect("animation");
        let error = compiler.compile(&declarations).expect_err("timeline bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

        let property_limited =
            MotionCompiler::with_limits(catalog(), MotionLimits { max_timelines: 2, ..limits })
                .expect("property limits");
        let keyframes = KeyframeSet::new(
            "properties",
            [
                MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                    .expect("opacity keyframe"),
                MotionKeyframe::from_values(
                    MAX_MOTION_OFFSET,
                    [("color", StyleValue::Color(PaintColor::rgb(0, 0, 0)))],
                )
                .expect("color keyframe"),
            ],
        )
        .expect("keyframe set");
        let error =
            property_limited.compile_keyframes(&keyframes).expect_err("property union bound");
        assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);
    }

    #[test]
    fn mixed_length_families_are_discrete_with_a_stable_diagnostic() {
        let keyframes = KeyframeSet::new(
            "resize",
            [
                MotionKeyframe::from_values(
                    0,
                    [("width", StyleValue::Length(LayoutLength::Fixed(2)))],
                )
                .expect("fixed keyframe"),
                MotionKeyframe::from_values(
                    MAX_MOTION_OFFSET,
                    [("width", StyleValue::Length(LayoutLength::Percent(5_000)))],
                )
                .expect("percent keyframe"),
            ],
        )
        .expect("keyframe set");
        let compiled = compile_keyframes(catalog(), &keyframes).expect("mixed lengths");
        let width = compiled
            .properties()
            .iter()
            .find(|property| property.name() == "width")
            .expect("width property");
        assert_eq!(width.mode(), MotionPropertyMode::Discrete);
        assert!(compiled.diagnostics().iter().any(|diagnostic| {
            diagnostic.code() == "SYTUI_MOTION_VALUE_KIND_MISMATCH"
                && diagnostic.property_name() == Some("width")
        }));
        assert!(compiled.frames().iter().all(|frame| {
            frame.declarations().iter().all(|value| {
                value.property().name() != "width"
                    || value.property().mode() == MotionPropertyMode::Discrete
            })
        }));
    }
}
