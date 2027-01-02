//! Node-API receipts: commit acknowledgements, hit tests, applied commits, events and drains.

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
    /// Whether the batch was accepted.
    pub accepted: bool,
    /// Transaction identifier, as decimal text.
    pub transaction: String,
    /// Number of batches queued behind this one.
    pub queued: u32,
    /// Whether the call woke the native worker.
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
    /// Input event sequence number, as decimal text.
    pub sequence: String,
    /// Admission the hit query belongs to, when one applies.
    pub admission_id: Option<String>,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Pointer identifier.
    pub pointer_id: String,
    /// Node that received the hit.
    pub target: NativeInputTarget,
    /// Node that owns the hit target.
    pub owner: NativeInputTarget,
    /// Hit column.
    pub column: u32,
    /// Hit row.
    pub row: u32,
    /// Visible rectangle of the target at the hit.
    pub visible_rect: NativeGeometryRect,
    /// Paint layer of the target.
    pub layer: String,
    /// Paint order of the target.
    pub paint_order: u32,
    /// Whether the pointer is captured by the target.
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
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Viewport height in rows.
    pub rows: u32,
    /// Rows the committed frame occupies: below `rows` when the root fits its content.
    pub content_rows: u32,
    /// Whether the frame is written without waiting for a presentation decision.
    pub presented: bool,
    /// Logical frame identity from the admitted context.
    pub frame: String,
    /// Layout evidence of the applied frame.
    pub geometry: NativeInteractionGeometry,
    /// Content-bound screen and cell evidence from the applied native frame.
    pub native_frame: NativeFrameSnapshot,
    /// Display-text ranges in the ANSI output for this applied frame.
    pub ansi_spans: Vec<NativeAnsiSpan>,
    /// Microseconds until the next frame a transition or animation needs; absent when nothing
    /// plays, so the host schedules no work.
    pub motion_wake_delay_micros: Option<String>,
    /// The nodes marked `data-exiting` whose transitions are over or never started, as decimal
    /// identifiers.
    pub settled_exits: Vec<String>,
    /// The containers this commit scrolled to show the focused node, as decimal identifiers.
    pub revealed: Vec<String>,
}

/// A bounded byte range from one commit-framed native output record.
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeOutputChunk {
    /// Output bytes of this chunk.
    pub bytes: Buffer,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Logical frame identity.
    pub frame: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Offset of this chunk within the record.
    pub offset: u32,
    /// Total size of the record.
    pub total: u32,
}

/// A semantic native event awaiting host-side callback routing.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeEvent {
    /// Event kind.
    pub kind: String,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Number of retained nodes after the commit.
    pub node_count: u32,
    /// Applied frame evidence, when the commit produced one.
    pub applied: Option<NativeAppliedCommit>,
    /// Style diagnostics first raised by this commit, once per (program, code).
    pub style_diagnostics: Option<Vec<super::NativeStyleDiagnostic>>,
}

/// The admission watermark of one semantic input event.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputAdmission {
    /// Input event sequence number, as decimal text.
    pub sequence: String,
    /// Identifier assigned atomically to the physical feed that admitted this event.
    pub admission_id: Option<String>,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
}

/// One parsed input record with the native hit evidence that applies to it.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputEvent {
    /// Input event sequence number, as decimal text.
    pub sequence: String,
    /// Route generation, as decimal text.
    pub route_generation: String,
    /// Accepted stream byte offset of the key, mouse, or focus sequence start.
    pub input_offset: Option<String>,
    /// Event kind; selects the populated fields.
    pub kind: String,
    /// Node that receives the event, when one is targeted.
    pub target: Option<NativeInputTarget>,
    /// True when the native input authority performed a Rust hit query for
    /// this record. A true value with no `hit_test` field is an authoritative
    /// miss; NAPI omits `Option::None` fields during object projection.
    pub hit_test_present: bool,
    /// Hit receipt, when the native hit query found a target.
    pub hit_test: Option<NativeHitTestReceipt>,
    /// Pointer identifier, for pointer events.
    pub pointer_id: Option<String>,
    /// Key name, for key events.
    pub key: Option<String>,
    /// Modifier names held, for key and pointer events.
    pub modifiers: Option<Vec<String>>,
    /// Key phase, for key events.
    pub event_type: Option<String>,
    /// Shifted physical key, for enhanced key events.
    pub shifted_key: Option<String>,
    /// Base-layout physical key, for enhanced key events.
    pub base_layout_key: Option<String>,
    /// `"numpad"` when the key was pressed on the numeric keypad.
    pub location: Option<String>,
    /// Text, for text, paste and key events.
    pub text: Option<String>,
    /// Mouse action, for mouse events.
    pub action: Option<String>,
    /// Mouse button, for mouse events.
    pub button: Option<String>,
    /// Mouse column, for mouse events.
    pub column: Option<u32>,
    /// Column of the text shown at `column`, for a mouse event where it is another one.
    pub text_column: Option<u32>,
    /// Mouse row, for mouse events.
    pub row: Option<u32>,
    /// Position inside the cell from its left edge, in 256ths; zero when only the cell is known.
    pub offset_column: Option<u32>,
    /// Position inside the cell from its top edge, in 256ths; zero when only the cell is known.
    pub offset_row: Option<u32>,
    /// Vertical wheel steps, for wheel events.
    pub delta: Option<i32>,
    /// Horizontal wheel steps, for wheel events.
    pub delta_column: Option<i32>,
    /// Whether focus was gained, for focus events.
    pub focused: Option<bool>,
    /// Reply family, for reply events.
    pub reply_kind: Option<String>,
    /// Command identifier, for reply and control events.
    pub command: Option<String>,
    /// Reply payload, for reply events.
    pub payload: Option<String>,
    /// Control family, for control events.
    pub control_kind: Option<String>,
    /// Whether the control command is recognized, for control events.
    pub recognized: Option<bool>,
    /// New width in columns, for resize events.
    pub columns: Option<u32>,
    /// New height in rows, for resize events.
    pub rows: Option<u32>,
    /// Signal name, for signal events.
    pub signal: Option<String>,
    /// Composition phase, for composition events.
    pub composition: Option<String>,
    /// Text being composed, for composition events.
    pub preedit: Option<String>,
    /// Cursor offset within the preedit text, for composition events.
    pub composition_cursor: Option<u32>,
    /// Error code, for parser error events.
    pub error_code: Option<String>,
    /// Error class, for parser error events.
    pub error_class: Option<String>,
    /// Terminal outcome the error maps to, for parser error events.
    pub terminal_outcome: Option<String>,
    /// Whether the failing operation may be retried, for parser error events.
    pub retryability: Option<String>,
    /// What the parser expected, for parser error events.
    pub expected: Option<Vec<String>>,
    /// What the parser received, for parser error events.
    pub received: Option<Vec<String>>,
    /// Suggested remedy, for parser error events.
    pub remedy: Option<String>,
}

/// Acknowledgement returned atomically with one physical input admission.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputFeedAck {
    /// Number of events the feed produced.
    pub count: u32,
    /// Admission identifier assigned to the feed, when events were admitted.
    pub admission_id: Option<String>,
}

/// State of the pending input deadline for an incomplete sequence.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputDeadline {
    /// Whether a deadline is pending.
    pub pending: bool,
    /// Generation of the deadline, as decimal text.
    pub generation: String,
    /// Time the deadline started, as decimal text.
    pub origin: String,
    /// Milliseconds until the deadline fires.
    pub timeout_ms: u32,
}

/// Bytes and events drained from the input queue.
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeInputDrain {
    /// Terminal bytes drained.
    pub bytes: Buffer,
    /// Admission watermarks, one per event.
    pub admissions: Vec<NativeInputAdmission>,
    /// Events drained.
    pub events: Vec<NativeInputEvent>,
}

/// A resize admitted to the native terminal/event boundary.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeResizeAck {
    /// Admitted width in columns.
    pub columns: u32,
    /// Admitted height in rows.
    pub rows: u32,
    /// Resize sequence number, as decimal text.
    pub sequence: String,
    /// Whether the call woke the native worker.
    pub woke: bool,
}
