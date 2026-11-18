//! Node-API records that describe compiled motion: timelines, timing, values and frames.

use napi_derive::napi;

/// Compiled motion timeline returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTimeline {
    /// Motion policy the timeline was compiled under.
    pub policy: String,
    /// Compiled transitions.
    pub transitions: Vec<NativeMotionTransition>,
    /// Compiled keyframe sets.
    pub keyframes: Vec<NativeMotionKeyframes>,
    /// Compiled animations.
    pub animations: Vec<NativeMotionAnimation>,
    /// Diagnostics for the whole timeline.
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled transition projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTransition {
    /// Properties the transition animates.
    pub properties: Vec<NativeMotionProperty>,
    /// Timing after policy adjustment.
    pub timing: NativeMotionTiming,
    /// Admission status of the transition.
    pub status: String,
    /// Diagnostics for this transition.
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled named keyframe projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionKeyframes {
    /// Keyframes name.
    pub name: String,
    /// Keyframes in offset order.
    pub frames: Vec<NativeMotionKeyframe>,
    /// Properties the keyframes animate.
    pub properties: Vec<NativeMotionProperty>,
    /// Diagnostics for these keyframes.
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// One compiled keyframe projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionKeyframe {
    /// Position of the keyframe in basis points of the duration.
    pub offset: u32,
    /// Values declared at this keyframe.
    pub declarations: Vec<NativeMotionValue>,
}

/// Compiled animation projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionAnimation {
    /// Name of the keyframes the animation runs.
    pub name: String,
    /// Timing after policy adjustment.
    pub timing: NativeMotionTiming,
    /// Admission status of the animation.
    pub status: String,
    /// Keyframes the animation runs.
    pub keyframes: NativeMotionKeyframes,
    /// Diagnostics for this animation.
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Resolved property metadata retained by the motion compiler.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionProperty {
    /// Registry property identifier.
    pub id: u32,
    /// Property name.
    pub name: String,
    /// Animation mode of the property.
    pub mode: String,
    /// Kind of value the property holds.
    pub value_kind: String,
    /// What a change to the property invalidates.
    pub invalidation: String,
}

/// One compiled motion value with its resolved property contract.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionValue {
    /// Property the value belongs to.
    pub property: NativeMotionProperty,
    /// Kind of value held; selects the populated field.
    pub kind: String,
    /// Value when the kind is a boolean.
    pub boolean: Option<bool>,
    /// Signed integer value, as decimal text.
    pub integer: Option<String>,
    /// Fixed-point raw value, as decimal text.
    pub raw: Option<String>,
    /// Fixed-point decimal scale.
    pub scale: Option<u32>,
    /// Fraction numerator, as decimal text.
    pub numerator: Option<String>,
    /// Fraction denominator, as decimal text.
    pub denominator: Option<String>,
    /// Typed length when the kind is a length.
    pub length: Option<NativeMotionLength>,
    /// RGBA color value.
    pub color: Option<NativeMotionColor>,
    /// Theme-aware color when the kind is a semantic color.
    pub semantic_color: Option<NativeMotionSemanticColor>,
    /// Content when the kind is text.
    pub text: Option<String>,
    /// Opaque byte value.
    pub bytes: Option<Vec<u32>>,
    /// Enum member spelling.
    pub enumeration: Option<String>,
}

/// A typed length value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionLength {
    /// Kind of length; selects the populated field.
    pub kind: String,
    /// Scalar value of a fixed, percent or pixel length.
    pub value: Option<u32>,
    /// Flex grow factor.
    pub grow: Option<u32>,
    /// Flex shrink factor.
    pub shrink: Option<u32>,
}

/// An RGBA value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionColor {
    /// Red channel.
    pub red: u32,
    /// Green channel.
    pub green: u32,
    /// Blue channel.
    pub blue: u32,
    /// Alpha channel.
    pub alpha: u32,
}

/// A semantic color value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionSemanticColor {
    /// Kind of semantic color.
    pub kind: String,
    /// Theme token name, for token colors.
    pub name: Option<String>,
    /// Palette index, for indexed colors.
    pub index: Option<u32>,
}

/// Policy or compiler diagnostic retained in deterministic declaration order.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionDiagnostic {
    /// Stable diagnostic code.
    pub code: String,
    /// Property the diagnostic concerns, when one applies.
    pub property: Option<String>,
    /// Human-readable detail.
    pub detail: String,
}

/// Policy-adjusted timing metadata.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTiming {
    /// Duration in milliseconds.
    pub duration_ms: u32,
    /// Delay before the start, in milliseconds.
    pub delay_ms: u32,
    /// Easing function name.
    pub easing: String,
    /// Control points, for cubic-bezier easing.
    pub cubic_bezier: Option<NativeMotionCubicBezier>,
    /// Step settings, for steps easing.
    pub steps: Option<NativeMotionSteps>,
    /// Repeat count, when finite.
    pub repeat: Option<u32>,
    /// Whether the animation repeats forever.
    pub infinite: bool,
    /// Fill mode.
    pub fill: String,
    /// Playback direction.
    pub direction: String,
    /// Whether the animation is running or paused.
    pub play_state: String,
}

/// Cubic-bezier control points in the engine's signed basis-point domain.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionCubicBezier {
    /// First control point x.
    pub x1: i32,
    /// First control point y.
    pub y1: i32,
    /// Second control point x.
    pub x2: i32,
    /// Second control point y.
    pub y2: i32,
}

/// Bounded steps easing metadata.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionSteps {
    /// Number of steps.
    pub count: u32,
    /// Whether the jump happens at the start of each step.
    pub start: bool,
}

/// One pair of typed values submitted to the native transition owner.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTransitionTrack {
    /// Property being animated.
    pub property: NativeMotionProperty,
    /// Value at the start.
    pub from: NativeMotionValue,
    /// Value at the end.
    pub to: NativeMotionValue,
}

/// Request to admit one transition into a native session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionStartRequest {
    /// Caller-chosen identity of the transition.
    pub identity: String,
    /// Property tracks to animate.
    pub tracks: Vec<NativeMotionTransitionTrack>,
    /// Timing of the transition.
    pub timing: NativeMotionTiming,
    /// Motion policy override, when set.
    pub policy: Option<String>,
}

/// One sampled native transition frame ready for a host mutation commit.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionFrame {
    /// Identity of the transition.
    pub identity: String,
    /// Generation of the transition, as decimal text.
    pub generation: String,
    /// Frame sequence number, as decimal text.
    pub sequence: String,
    /// Sample time in microseconds, as decimal text.
    pub time_micros: String,
    /// Phase of the transition at this frame.
    pub phase: String,
    /// Linear progress in basis points.
    pub progress: u32,
    /// Eased progress in basis points.
    pub eased_progress: u32,
    /// Whether this is the last frame.
    pub final_frame: bool,
    /// Sampled values.
    pub values: Vec<NativeMotionValue>,
}

/// Result returned after an initial or sampled frame's owning commit settles.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionCommitAcknowledgement {
    /// Whether the commit was accepted.
    pub accepted: bool,
    /// Whether the transition is still running.
    pub active: bool,
    /// Whether the transition was cancelled.
    pub cancelled: bool,
    /// Transaction the commit settled, as decimal text.
    pub transaction: String,
    /// Time of the next sample in microseconds, when one is due.
    pub next_wake_micros: Option<String>,
}

/// Result returned when one transition is admitted.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionStart {
    /// Identity of the transition.
    pub identity: String,
    /// Generation assigned to the transition, as decimal text.
    pub generation: String,
    /// Initial frame to commit.
    pub frame: NativeMotionFrame,
    /// Whether the transition is running.
    pub active: bool,
    /// Time of the next sample in microseconds, when one is due.
    pub next_wake_micros: Option<String>,
}
