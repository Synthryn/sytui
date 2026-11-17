#[cfg(feature = "napi")]
use napi_derive::napi;

#[cfg(feature = "napi")]
use napi::bindgen_prelude::Buffer;
#[cfg(not(feature = "napi"))]
type Buffer = Vec<u8>;

use super::{
    NativeAnsiSpan, NativeFrameSnapshot, NativeGeometryRect, NativeInputTarget,
    NativeInteractionGeometry,
};

/// Synchronous acknowledgement returned after a mutation batch is accepted.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct CommitAck {
    pub accepted: bool,
    pub transaction: String,
    pub queued: u32,
    pub woke: bool,
}

/// A non-fatal notice that the latest frame rendered a styling choice approximately.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameWarning {
    /// Stable machine-readable diagnostic code.
    pub code: String,
    /// Paint source order the warning concerns.
    pub source_order: String,
    /// Human-readable explanation, including the remedy.
    pub message: String,
}

/// Receipt returned by the Rust-owned retained hit-test index.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeHitTestReceipt {
    pub sequence: String,
    pub admission_id: Option<String>,
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub pointer_id: String,
    pub target: NativeInputTarget,
    pub owner: NativeInputTarget,
    pub column: u32,
    pub row: u32,
    pub visible_rect: NativeGeometryRect,
    pub layer: String,
    pub paint_order: u32,
    pub captured: bool,
    /// Rust-owned selection policy: false when the hit lies inside an
    /// actionable element, where a press must not start text selection.
    pub selection_start_allowed: bool,
}

/// Witness returned only after a native frame has been executed and accepted
/// by the native terminal output queue.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeAppliedCommit {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
    /// Logical frame identity from the admitted context.
    pub frame: String,
    pub geometry: NativeInteractionGeometry,
    /// Content-bound screen and cell evidence from the applied native frame.
    pub native_frame: NativeFrameSnapshot,
    /// Display-text ranges in the ANSI output for this applied frame.
    pub ansi_spans: Vec<NativeAnsiSpan>,
    /// Microseconds until the next frame a transition or animation needs; absent when nothing
    /// plays, so the host schedules no work.
    pub motion_wake_delay_micros: Option<String>,
}

/// A bounded byte range from one commit-framed native output record.
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeOutputChunk {
    pub bytes: Buffer,
    pub transaction: String,
    pub frame: String,
    pub root_epoch: String,
    pub offset: u32,
    pub total: u32,
}

/// A semantic native event awaiting host-side callback routing.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeEvent {
    pub kind: String,
    pub transaction: String,
    pub node_count: u32,
    pub applied: Option<NativeAppliedCommit>,
    /// Style diagnostics first raised by this commit, once per (program, code).
    pub style_diagnostics: Option<Vec<super::NativeStyleDiagnostic>>,
}

/// A bounded input drain with one admission watermark per semantic event.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputAdmission {
    pub sequence: String,
    /// Identifier assigned atomically to the physical feed that admitted this event.
    pub admission_id: Option<String>,
    pub transaction: String,
    pub scene_revision: String,
    pub root_epoch: String,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputEvent {
    pub sequence: String,
    pub route_generation: String,
    /// Accepted stream byte offset of the key, mouse, or focus sequence start.
    pub input_offset: Option<String>,
    pub kind: String,
    pub target: Option<NativeInputTarget>,
    /// True when the native input authority performed a Rust hit query for
    /// this record. A true value with no `hit_test` field is an authoritative
    /// miss; NAPI omits `Option::None` fields during object projection.
    pub hit_test_present: bool,
    pub hit_test: Option<NativeHitTestReceipt>,
    pub pointer_id: Option<String>,
    pub key: Option<String>,
    pub modifiers: Option<Vec<String>>,
    pub event_type: Option<String>,
    pub shifted_key: Option<String>,
    pub base_layout_key: Option<String>,
    pub text: Option<String>,
    pub action: Option<String>,
    pub button: Option<String>,
    pub column: Option<u32>,
    pub row: Option<u32>,
    pub delta: Option<i32>,
    pub delta_column: Option<i32>,
    pub focused: Option<bool>,
    pub reply_kind: Option<String>,
    pub command: Option<String>,
    pub payload: Option<String>,
    pub control_kind: Option<String>,
    pub recognized: Option<bool>,
    pub columns: Option<u32>,
    pub rows: Option<u32>,
    pub signal: Option<String>,
    pub composition: Option<String>,
    pub preedit: Option<String>,
    pub composition_cursor: Option<u32>,
    pub error_code: Option<String>,
    pub error_class: Option<String>,
    pub terminal_outcome: Option<String>,
    pub retryability: Option<String>,
    pub expected: Option<Vec<String>>,
    pub received: Option<Vec<String>>,
    pub remedy: Option<String>,
}

/// Acknowledgement returned atomically with one physical input admission.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputFeedAck {
    pub count: u32,
    pub admission_id: Option<String>,
}

#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputDeadline {
    pub pending: bool,
    pub generation: String,
    pub origin: String,
    pub timeout_ms: u32,
}

#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeInputDrain {
    pub bytes: Buffer,
    pub admissions: Vec<NativeInputAdmission>,
    pub events: Vec<NativeInputEvent>,
}

/// A resize admitted to the native terminal/event boundary.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeResizeAck {
    pub columns: u32,
    pub rows: u32,
    pub sequence: String,
    pub woke: bool,
}
