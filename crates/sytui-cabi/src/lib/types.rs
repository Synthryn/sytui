use std::ptr;

use serde::Serialize;

/// Current major revision of the C ABI.
pub const SYTUI_C_ABI_MAJOR: u16 = 0;
/// Oldest minor revision accepted by the C ABI handshake.
pub const SYTUI_C_ABI_MIN_MINOR: u16 = 3;
/// Current minor revision of the C ABI.
pub const SYTUI_C_ABI_MINOR: u16 = 5;
/// Current C ABI revision advertised during handshake.
pub const SYTUI_C_ABI_VERSION: SytuiVersion =
    SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: SYTUI_C_ABI_MINOR };
/// Maximum encoded mutation batch accepted by the C boundary.
pub const SYTUI_MAX_BATCH_BYTES: u64 = sytui_protocol::MAX_BATCH_BYTES as u64;
/// Maximum serialized authority snapshot returned by the C boundary.
pub const SYTUI_MAX_SNAPSHOT_BYTES: u64 = sytui_protocol::MAX_BATCH_BYTES as u64;
/// SHA-256 digest of the canonical C ABI contract manifest.
pub const SYTUI_C_ABI_MANIFEST_DIGEST: &str =
    "443158dd24cc9971e8be60621b20c9eb96c603ba6c37b46d7b90d416e5457a6c";

/// Status returned by every fallible C ABI operation.
pub type SytuiStatus = u32;

pub const SYTUI_STATUS_OK: SytuiStatus = 0;
pub const SYTUI_STATUS_INVALID_ARGUMENT: SytuiStatus = 1;
pub const SYTUI_STATUS_INVALID_HANDLE: SytuiStatus = 2;
pub const SYTUI_STATUS_INCOMPATIBLE_VERSION: SytuiStatus = 3;
pub const SYTUI_STATUS_INVALID_BUFFER: SytuiStatus = 4;
pub const SYTUI_STATUS_PROTOCOL_ERROR: SytuiStatus = 5;
pub const SYTUI_STATUS_RUNTIME_ERROR: SytuiStatus = 6;
pub const SYTUI_STATUS_QUEUE_FULL: SytuiStatus = 7;
pub const SYTUI_STATUS_ALLOCATION_FAILED: SytuiStatus = 8;
pub const SYTUI_STATUS_INTERNAL_ERROR: SytuiStatus = 9;
pub const SYTUI_STATUS_PANIC: SytuiStatus = 10;

/// Fixed-width ABI version. Stable major releases keep minor compatibility;
/// this pre-1.0 contract may retire incompatible historical minor revisions.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SytuiVersion {
    pub major: u16,
    pub minor: u16,
}

/// Structured error payload written by failed operations.
///
/// `detail`, `expected`, and `actual` are operation-specific numeric values.
/// They are zero when a status has no useful numeric detail. No string or
/// Rust-owned pointer is retained in this value.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SytuiError {
    pub code: SytuiStatus,
    pub reserved: u32,
    pub detail: u64,
    pub expected: u64,
    pub actual: u64,
}

/// Acknowledgement returned after a batch reaches the runtime commit boundary.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SytuiCommitReceipt {
    pub accepted: u8,
    pub woke: u8,
    pub reserved: u16,
    pub queued: u32,
    pub transaction: u64,
}

/// Bounded metadata for one completed runtime event.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SytuiEvent {
    pub transaction: u64,
    pub node_count: u64,
    pub revision: u64,
    pub columns: u16,
    pub rows: u16,
    pub noop: u8,
    pub reserved: u8,
    pub output_bytes: u64,
}

/// Rust-owned event array returned by an event drain.
///
/// Keep its pointer and length unchanged until releasing it exactly once with
/// [`sytui_event_drain_release`](crate::sytui_event_drain_release), which clears
/// both fields.
#[repr(C)]
#[derive(Debug)]
pub struct SytuiEventDrain {
    pub events: *mut SytuiEvent,
    pub len: u32,
}

impl Default for SytuiEventDrain {
    fn default() -> Self {
        Self { events: ptr::null_mut(), len: 0 }
    }
}

/// Rust-owned output bytes returned by an output drain.
///
/// Keep its pointer and length unchanged until releasing it exactly once with
/// [`sytui_output_release`](crate::sytui_output_release), which clears the
/// descriptor.
#[repr(C)]
#[derive(Debug)]
pub struct SytuiOutput {
    pub bytes: *mut u8,
    pub len: u64,
    pub transaction: u64,
    pub offset: u64,
    pub total: u64,
}

impl Default for SytuiOutput {
    fn default() -> Self {
        Self { bytes: ptr::null_mut(), len: 0, transaction: 0, offset: 0, total: 0 }
    }
}

/// Rust-owned UTF-8 JSON authority snapshot returned by the observability
/// APIs. Keep its pointer and length unchanged until releasing it exactly once
/// with [`sytui_snapshot_release`](crate::sytui_snapshot_release), which clears
/// both fields.
#[repr(C)]
#[derive(Debug)]
pub struct SytuiSnapshot {
    pub bytes: *mut u8,
    pub len: u64,
}

impl Default for SytuiSnapshot {
    fn default() -> Self {
        Self { bytes: ptr::null_mut(), len: 0 }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SceneSnapshot {
    pub(crate) root_id: Option<String>,
    pub(crate) nodes: Vec<SceneNodeSnapshot>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SceneNodeSnapshot {
    pub(crate) id: String,
    pub(crate) kind: String,
    pub(crate) children: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) text: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct StyleSnapshot {
    pub(crate) classes: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FocusSnapshot {
    pub(crate) focused_node_id: Option<String>,
    pub(crate) order: Vec<String>,
    pub(crate) scope: String,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct SemanticSpec {
    #[serde(rename = "contractId")]
    pub(crate) contract_id: String,
    pub(crate) revision: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SemanticStateSnapshot {
    pub(crate) checked: Option<bool>,
    pub(crate) disabled: bool,
    pub(crate) expanded: Option<bool>,
    pub(crate) selected: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SemanticTextRange {
    pub(crate) start: u32,
    pub(crate) end: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SemanticNodeSnapshot {
    pub(crate) actions: Vec<String>,
    pub(crate) bounds: Option<()>,
    pub(crate) description: Option<String>,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) parent_id: Option<String>,
    pub(crate) redacted: bool,
    pub(crate) relationships: Vec<String>,
    pub(crate) role: String,
    pub(crate) state: SemanticStateSnapshot,
    pub(crate) text_range: Option<SemanticTextRange>,
    pub(crate) value: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SemanticTextProjection {
    pub(crate) node_id: String,
    pub(crate) order: u32,
    pub(crate) text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SemanticLiveUpdate {
    pub(crate) node_id: String,
    pub(crate) politeness: String,
    pub(crate) text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SemanticSnapshot {
    pub(crate) spec: SemanticSpec,
    pub(crate) session_generation: String,
    pub(crate) revision: String,
    pub(crate) focused_node_id: Option<String>,
    pub(crate) nodes: Vec<SemanticNodeSnapshot>,
    pub(crate) textual_projection: Vec<SemanticTextProjection>,
    pub(crate) live_updates: Vec<SemanticLiveUpdate>,
    pub(crate) full_resync: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputSnapshot {
    pub(crate) command_id: String,
    pub(crate) key: String,
    pub(crate) modifiers: Vec<String>,
    pub(crate) outcome: String,
    pub(crate) route: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EventSnapshot {
    pub(crate) kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) modifiers: Option<Vec<String>>,
    pub(crate) sequence: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) action_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) command_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) input_route: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) outcome: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuthoritySnapshot {
    pub(crate) scene: SceneSnapshot,
    pub(crate) style: StyleSnapshot,
    pub(crate) focus: FocusSnapshot,
    pub(crate) semantic_snapshot: SemanticSnapshot,
    pub(crate) input: Option<InputSnapshot>,
    pub(crate) events: Vec<EventSnapshot>,
}
