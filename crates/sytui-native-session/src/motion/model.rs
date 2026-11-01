use napi_derive::napi;

/// Compiled motion timeline returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTimeline {
    pub policy: String,
    pub transitions: Vec<NativeMotionTransition>,
    pub keyframes: Vec<NativeMotionKeyframes>,
    pub animations: Vec<NativeMotionAnimation>,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled transition projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTransition {
    pub properties: Vec<NativeMotionProperty>,
    pub timing: NativeMotionTiming,
    pub status: String,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled named keyframe projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionKeyframes {
    pub name: String,
    pub frames: Vec<NativeMotionKeyframe>,
    pub properties: Vec<NativeMotionProperty>,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// One compiled keyframe projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionKeyframe {
    pub offset: u32,
    pub declarations: Vec<NativeMotionValue>,
}

/// Compiled animation projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionAnimation {
    pub name: String,
    pub timing: NativeMotionTiming,
    pub status: String,
    pub keyframes: NativeMotionKeyframes,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Resolved property metadata retained by the motion compiler.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionProperty {
    pub id: u32,
    pub name: String,
    pub mode: String,
    pub value_kind: String,
    pub invalidation: String,
}

/// One compiled motion value with its resolved property contract.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionValue {
    pub property: NativeMotionProperty,
    pub kind: String,
    pub boolean: Option<bool>,
    pub integer: Option<String>,
    pub raw: Option<String>,
    pub scale: Option<u32>,
    pub numerator: Option<String>,
    pub denominator: Option<String>,
    pub length: Option<NativeMotionLength>,
    pub color: Option<NativeMotionColor>,
    pub semantic_color: Option<NativeMotionSemanticColor>,
    pub text: Option<String>,
    pub bytes: Option<Vec<u32>>,
    pub enumeration: Option<String>,
}

/// A typed length value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionLength {
    pub kind: String,
    pub value: Option<u32>,
    pub grow: Option<u32>,
    pub shrink: Option<u32>,
}

/// An RGBA value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionColor {
    pub red: u32,
    pub green: u32,
    pub blue: u32,
    pub alpha: u32,
}

/// A semantic color value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionSemanticColor {
    pub kind: String,
    pub name: Option<String>,
    pub index: Option<u32>,
}

/// Policy or compiler diagnostic retained in deterministic declaration order.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionDiagnostic {
    pub code: String,
    pub property: Option<String>,
    pub detail: String,
}

/// Policy-adjusted timing metadata.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTiming {
    pub duration_ms: u32,
    pub delay_ms: u32,
    pub easing: String,
    pub cubic_bezier: Option<NativeMotionCubicBezier>,
    pub steps: Option<NativeMotionSteps>,
    pub repeat: Option<u32>,
    pub infinite: bool,
    pub fill: String,
    pub direction: String,
    pub play_state: String,
}

/// Cubic-bezier control points in the engine's signed basis-point domain.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionCubicBezier {
    pub x1: i32,
    pub y1: i32,
    pub x2: i32,
    pub y2: i32,
}

/// Bounded steps easing metadata.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionSteps {
    pub count: u32,
    pub start: bool,
}

/// One pair of typed values submitted to the native transition owner.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTransitionTrack {
    pub property: NativeMotionProperty,
    pub from: NativeMotionValue,
    pub to: NativeMotionValue,
}

/// Request to admit one transition into a native session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionStartRequest {
    pub identity: String,
    pub tracks: Vec<NativeMotionTransitionTrack>,
    pub timing: NativeMotionTiming,
    pub policy: Option<String>,
}

/// One sampled native transition frame ready for a host mutation commit.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionFrame {
    pub identity: String,
    pub generation: String,
    pub sequence: String,
    pub time_micros: String,
    pub phase: String,
    pub progress: u32,
    pub eased_progress: u32,
    pub final_frame: bool,
    pub values: Vec<NativeMotionValue>,
}

/// Result returned after an initial or sampled frame's owning commit settles.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionCommitAcknowledgement {
    pub accepted: bool,
    pub active: bool,
    pub cancelled: bool,
    pub transaction: String,
    pub next_wake_micros: Option<String>,
}

/// Result returned when one transition is admitted.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionStart {
    pub identity: String,
    pub generation: String,
    pub frame: NativeMotionFrame,
    pub active: bool,
    pub next_wake_micros: Option<String>,
}
