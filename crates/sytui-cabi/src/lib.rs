//! Narrow, panic-contained C ABI for the framework-neutral SyTUI runtime.
//!
//! The C boundary owns only opaque runtime/session allocations and drain
//! buffers. Scene semantics remain in [`sytui_engine`], and callers submit the
//! revisioned protocol bytes already used by the other native boundaries or a
//! complete bounded external cell-frame snapshot.

#![allow(unsafe_code, reason = "Raw pointers are the required C ABI boundary.")]

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    panic::{AssertUnwindSafe, catch_unwind},
    ptr, slice,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::Serialize;
use sytui_frontend::{
    CallbackBinding, CallbackHandle, CommandOutcome, HostHandle, KeyPhase, Modifiers,
    SemanticDispatcher, SemanticEvent, ViewId,
};

#[cfg(test)]
use std::sync::Barrier;

use sytui_engine::{
    CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, Engine, NodeKind, NodeSnapshot, Runtime,
    RuntimeError, RuntimeEvent, RuntimeSessionOptions, SessionHandle, UnicodeClusterKind,
    UnicodeProfile, try_segment_utf8,
};
use sytui_protocol::{
    BoundedText, CallbackToken, EventSequence, NodeGeneration, NodeId, SemanticRole, TransactionId,
};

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
/// Release it exactly once with [`sytui_event_drain_release`].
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
/// Release it exactly once with [`sytui_output_release`].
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
/// APIs. Release it exactly once with [`sytui_snapshot_release`].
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

/// Opaque runtime owner. Allocate with [`sytui_runtime_create`].
#[repr(C)]
pub struct SytuiRuntime {
    inner: Arc<Mutex<Runtime>>,
}

/// Opaque session owner. Allocate with [`sytui_runtime_open_session`].
#[repr(C)]
pub struct SytuiSession {
    runtime: Arc<Mutex<Runtime>>,
    handle: SessionHandle,
    close: CloseGate,
    cell_frame_profile: Mutex<Option<UnicodeProfile>>,
    focus: Mutex<Option<HostHandle>>,
    observations: Mutex<ObservationState>,
    dispatcher: Mutex<DispatcherState>,
}

#[derive(Clone, Debug, Default)]
struct ObservationState {
    input: Option<InputSnapshot>,
    events: Vec<EventSnapshot>,
}

struct DispatcherState {
    dispatcher: SemanticDispatcher,
    registrations: BTreeMap<CallbackToken, CallbackHandle>,
    registration_targets: HashMap<CallbackToken, HostHandle>,
    next_sequence: u64,
    callback_invocations: Arc<AtomicU64>,
}

impl DispatcherState {
    fn new(session: sytui_protocol::SessionId) -> Self {
        Self {
            dispatcher: SemanticDispatcher::for_session(session),
            registrations: BTreeMap::new(),
            registration_targets: HashMap::new(),
            next_sequence: 1,
            callback_invocations: Arc::new(AtomicU64::new(0)),
        }
    }

    fn register_target(&mut self, target: HostHandle, token: CallbackToken) -> Result<(), Failure> {
        if self.registration_targets.get(&token) == Some(&target) {
            return Ok(());
        }
        if let Some(registration) = self.registrations.remove(&token) {
            registration.remove();
            self.registration_targets.remove(&token);
        }
        let invocations = Arc::clone(&self.callback_invocations);
        let handle = self
            .dispatcher
            .register_binding(CallbackBinding::new(ViewId::from_handle(target), token), move |_| {
                invocations.fetch_add(1, Ordering::Relaxed);
            })
            .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
        self.registrations.insert(token, handle);
        self.registration_targets.insert(token, target);
        Ok(())
    }

    fn next_sequence(&mut self) -> Result<EventSequence, Failure> {
        let sequence = EventSequence::new(self.next_sequence)
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        self.next_sequence = self
            .next_sequence
            .checked_add(1)
            .ok_or_else(|| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        Ok(sequence)
    }

    fn transient_focus_registration(&self, target: HostHandle) -> Result<CallbackHandle, Failure> {
        self.dispatcher
            .register_for_target(target, |_| {})
            .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))
    }

    fn prune_targets(&mut self, engine: &Engine) {
        let stale = self
            .registration_targets
            .iter()
            .filter_map(|(token, target)| {
                let current_token =
                    engine.node(*target).ok().and_then(|node| node.callback_token());
                (validate_focus_target(engine, *target).is_err() || current_token != Some(*token))
                    .then_some(*token)
            })
            .collect::<Vec<_>>();
        for token in stale {
            if let Some(registration) = self.registrations.remove(&token) {
                registration.remove();
            }
            self.registration_targets.remove(&token);
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneSnapshot {
    root_id: Option<String>,
    nodes: Vec<SceneNodeSnapshot>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneNodeSnapshot {
    id: String,
    kind: String,
    children: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
struct StyleSnapshot {
    classes: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FocusSnapshot {
    focused_node_id: Option<String>,
    order: Vec<String>,
    scope: String,
}

#[derive(Clone, Debug, Serialize)]
struct SemanticSpec {
    #[serde(rename = "contractId")]
    contract_id: String,
    revision: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SemanticStateSnapshot {
    checked: Option<bool>,
    disabled: bool,
    expanded: Option<bool>,
    selected: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SemanticTextRange {
    start: u32,
    end: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SemanticNodeSnapshot {
    actions: Vec<String>,
    bounds: Option<()>,
    description: Option<String>,
    id: String,
    name: String,
    parent_id: Option<String>,
    redacted: bool,
    relationships: Vec<String>,
    role: String,
    state: SemanticStateSnapshot,
    text_range: Option<SemanticTextRange>,
    value: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SemanticTextProjection {
    node_id: String,
    order: u32,
    text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SemanticLiveUpdate {
    node_id: String,
    politeness: String,
    text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SemanticSnapshot {
    spec: SemanticSpec,
    session_generation: String,
    revision: String,
    focused_node_id: Option<String>,
    nodes: Vec<SemanticNodeSnapshot>,
    textual_projection: Vec<SemanticTextProjection>,
    live_updates: Vec<SemanticLiveUpdate>,
    full_resync: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InputSnapshot {
    command_id: String,
    key: String,
    modifiers: Vec<String>,
    outcome: String,
    route: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct EventSnapshot {
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    modifiers: Option<Vec<String>>,
    sequence: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    action_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    input_route: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthoritySnapshot {
    scene: SceneSnapshot,
    style: StyleSnapshot,
    focus: FocusSnapshot,
    semantic_snapshot: SemanticSnapshot,
    input: Option<InputSnapshot>,
    events: Vec<EventSnapshot>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ClosePhase {
    Open,
    Closing(u64),
    Closed,
}

#[derive(Debug)]
struct CloseGate {
    state: Mutex<CloseState>,
    changed: Condvar,
    #[cfg(test)]
    waiter_hook: Mutex<Option<Arc<Barrier>>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CloseState {
    phase: ClosePhase,
    next_attempt: u64,
    last_outcome: Option<(u64, Result<(), Failure>)>,
    waiters: u32,
}

impl Default for CloseGate {
    fn default() -> Self {
        Self {
            state: Mutex::new(CloseState {
                phase: ClosePhase::Open,
                next_attempt: 0,
                last_outcome: None,
                waiters: 0,
            }),
            changed: Condvar::new(),
            #[cfg(test)]
            waiter_hook: Mutex::new(None),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Failure {
    status: SytuiStatus,
    detail: u64,
    expected: u64,
    actual: u64,
}

impl Failure {
    const fn new(status: SytuiStatus) -> Self {
        Self { status, detail: 0, expected: 0, actual: 0 }
    }

    const fn with_values(status: SytuiStatus, expected: u64, actual: u64) -> Self {
        Self { status, detail: 0, expected, actual }
    }
}

fn ffi<F>(error: *mut SytuiError, operation: F) -> SytuiStatus
where
    F: FnOnce() -> Result<(), Failure>,
{
    clear_error(error);
    match catch_unwind(AssertUnwindSafe(operation)) {
        Ok(Ok(())) => SYTUI_STATUS_OK,
        Ok(Err(failure)) => {
            write_error(error, failure);
            failure.status
        }
        Err(_) => {
            let failure = Failure::new(SYTUI_STATUS_PANIC);
            write_error(error, failure);
            failure.status
        }
    }
}

fn clear_error(error: *mut SytuiError) {
    if error.is_null() {
        return;
    }
    // SAFETY: A non-null error pointer is required to point to writable
    // storage for one SytuiError by every ABI caller.
    unsafe { *error = SytuiError::default() };
}

fn write_error(error: *mut SytuiError, failure: Failure) {
    if error.is_null() {
        return;
    }
    // SAFETY: A non-null error pointer is required to point to writable
    // storage for one SytuiError by every ABI caller.
    unsafe {
        *error = SytuiError {
            code: failure.status,
            reserved: 0,
            detail: failure.detail,
            expected: failure.expected,
            actual: failure.actual,
        };
    }
}

fn output_slot<T>(pointer: *mut T) -> Result<&'static mut T, Failure> {
    if pointer.is_null() {
        return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
    }
    // SAFETY: The caller owns a valid writable out slot for this operation.
    Ok(unsafe { &mut *pointer })
}

fn runtime_ref(pointer: *mut SytuiRuntime) -> Result<&'static SytuiRuntime, Failure> {
    if pointer.is_null() {
        return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
    }
    // SAFETY: A live runtime pointer is returned only by this crate and must
    // remain live until sytui_runtime_release is called.
    Ok(unsafe { &*pointer })
}

fn session_ref(pointer: *mut SytuiSession) -> Result<&'static SytuiSession, Failure> {
    if pointer.is_null() {
        return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
    }
    // SAFETY: A live session pointer is returned only by this crate and must
    // remain live until sytui_session_release is called.
    Ok(unsafe { &*pointer })
}

fn lock_runtime(
    runtime: &Arc<Mutex<Runtime>>,
) -> Result<std::sync::MutexGuard<'_, Runtime>, Failure> {
    runtime.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))
}

fn lock_runtime_for_close(runtime: &Arc<Mutex<Runtime>>) -> std::sync::MutexGuard<'_, Runtime> {
    match runtime.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn lock_close_state(
    session: &SytuiSession,
) -> Result<std::sync::MutexGuard<'_, CloseState>, Failure> {
    session.close.state.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))
}

fn session_is_open(session: &SytuiSession) -> Result<(), Failure> {
    let state = lock_close_state(session)?;
    if matches!(state.phase, ClosePhase::Open) {
        Ok(())
    } else {
        Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE))
    }
}

#[cfg(test)]
fn signal_close_waiter(session: &SytuiSession) {
    let hook = session.close.waiter_hook.lock().unwrap_or_else(|_| unreachable!()).take();
    if let Some(hook) = hook {
        hook.wait();
    }
}

fn checked_usize(value: u64) -> Result<usize, Failure> {
    usize::try_from(value)
        .map_err(|_| Failure::with_values(SYTUI_STATUS_INVALID_ARGUMENT, usize::MAX as u64, value))
}

fn input_bytes(pointer: *const u8, length: u64) -> Result<&'static [u8], Failure> {
    if length > SYTUI_MAX_BATCH_BYTES {
        return Err(Failure::with_values(
            SYTUI_STATUS_INVALID_BUFFER,
            SYTUI_MAX_BATCH_BYTES,
            length,
        ));
    }
    if length > isize::MAX as u64 {
        return Err(Failure::with_values(SYTUI_STATUS_INVALID_BUFFER, isize::MAX as u64, length));
    }
    let length = checked_usize(length)?;
    if length == 0 {
        return Ok(&[]);
    }
    if pointer.is_null() {
        return Err(Failure::with_values(SYTUI_STATUS_INVALID_BUFFER, 1, 0));
    }
    // SAFETY: The caller provides a readable byte slice of `length` bytes and
    // keeps it alive for the duration of the synchronous call.
    Ok(unsafe { slice::from_raw_parts(pointer, length) })
}

const CELL_FRAME_MAGIC: &[u8; 4] = b"SYTC";
const CELL_FRAME_REVISION_MAJOR: u16 = 0;
const CELL_FRAME_REVISION_MINOR: u16 = 2;
const CELL_FRAME_PROFILE_HASH_BYTES: usize = 64;
const CELL_FRAME_HEADER_BYTES: usize = 40 + CELL_FRAME_PROFILE_HASH_BYTES;
const MAX_CELL_FRAME_CELLS: u32 = 1_000_000;
const MAX_CELL_FRAME_TEXT_BYTES: usize = sytui_protocol::MAX_TEXT_BYTES as usize;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CellFrameHeader {
    transaction: u64,
    scene_revision: u64,
    columns: u16,
    rows: u16,
    profile: UnicodeProfile,
}

fn read_cell_frame_bytes<'a>(
    bytes: &'a [u8],
    offset: &mut usize,
    length: usize,
) -> Result<&'a [u8], Failure> {
    let end =
        offset.checked_add(length).ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    let value = bytes.get(*offset..end).ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    *offset = end;
    Ok(value)
}

fn read_cell_frame_u16(bytes: &[u8], offset: &mut usize) -> Result<u16, Failure> {
    let value = read_cell_frame_bytes(bytes, offset, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

fn read_cell_frame_u32(bytes: &[u8], offset: &mut usize) -> Result<u32, Failure> {
    let value = read_cell_frame_bytes(bytes, offset, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_cell_frame_u64(bytes: &[u8], offset: &mut usize) -> Result<u64, Failure> {
    let value = read_cell_frame_bytes(bytes, offset, 8)?;
    Ok(u64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

fn cell_frame_profile(hash: &[u8]) -> Result<UnicodeProfile, Failure> {
    if hash == DEFAULT_UNICODE_PROFILE.hash.as_bytes() {
        Ok(DEFAULT_UNICODE_PROFILE)
    } else if hash == CJK_WIDE_UNICODE_PROFILE.hash.as_bytes() {
        Ok(CJK_WIDE_UNICODE_PROFILE)
    } else {
        Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))
    }
}

fn validate_cell_frame_grapheme(
    text: &str,
    width: u8,
    profile: UnicodeProfile,
) -> Result<(), Failure> {
    let segmented = try_segment_utf8(text.as_bytes(), profile)
        .map_err(|_| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    let Some(cluster) = segmented.clusters().first() else {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    };
    if segmented.clusters().len() != 1
        || cluster.kind != UnicodeClusterKind::Text
        || cluster.width != usize::from(width)
    {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    Ok(())
}

fn validate_cell_frame(bytes: &[u8]) -> Result<CellFrameHeader, Failure> {
    if bytes.len() < CELL_FRAME_HEADER_BYTES {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    if bytes.get(..4) != Some(CELL_FRAME_MAGIC.as_slice()) {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    let mut offset = 4;
    let major = read_cell_frame_u16(bytes, &mut offset)?;
    let minor = read_cell_frame_u16(bytes, &mut offset)?;
    if major != CELL_FRAME_REVISION_MAJOR || minor != CELL_FRAME_REVISION_MINOR {
        return Err(Failure::with_values(
            SYTUI_STATUS_PROTOCOL_ERROR,
            u64::from(CELL_FRAME_REVISION_MINOR),
            u64::from(minor),
        ));
    }
    let transaction = read_cell_frame_u64(bytes, &mut offset)?;
    let scene_revision = read_cell_frame_u64(bytes, &mut offset)?;
    let columns = read_cell_frame_u16(bytes, &mut offset)?;
    let rows = read_cell_frame_u16(bytes, &mut offset)?;
    let cursor = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let cursor_column = read_cell_frame_u16(bytes, &mut offset)?;
    let cursor_row = read_cell_frame_u16(bytes, &mut offset)?;
    let cursor_visible = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let cursor_shape = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let reserved = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let profile_hash = read_cell_frame_bytes(bytes, &mut offset, CELL_FRAME_PROFILE_HASH_BYTES)?;
    let cell_count = read_cell_frame_u32(bytes, &mut offset)?;
    if transaction == 0 || columns == 0 || rows == 0 || reserved != 0 {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    if cursor > 1 || cursor_visible > 1 || cursor_shape > 2 {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    if cursor == 1 && (cursor_column >= columns || cursor_row >= rows) {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    let profile = cell_frame_profile(profile_hash)?;
    let expected = u32::from(columns)
        .checked_mul(u32::from(rows))
        .ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    if expected != cell_count || cell_count > MAX_CELL_FRAME_CELLS {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }

    let mut text_bytes = 0usize;
    let mut continuation = false;
    for index in 0..cell_count {
        let kind = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
        let width = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
        let _foreground = read_cell_frame_u64(bytes, &mut offset)?;
        let _background = read_cell_frame_u64(bytes, &mut offset)?;
        let _attributes = read_cell_frame_u64(bytes, &mut offset)?;
        let text_length = usize::try_from(read_cell_frame_u32(bytes, &mut offset)?)
            .map_err(|_| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        let text = read_cell_frame_bytes(bytes, &mut offset, text_length)?;
        text_bytes = text_bytes
            .checked_add(text_length)
            .ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        if text_bytes > MAX_CELL_FRAME_TEXT_BYTES {
            return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
        }
        let text =
            std::str::from_utf8(text).map_err(|_| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        if text.chars().any(char::is_control) {
            return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
        }
        let column = index % u32::from(columns);
        if column == 0 {
            continuation = false;
        }
        match kind {
            0 if width == 1 && (text.is_empty() || text == " ") && !continuation => {}
            1 if (width == 1 || width == 2) && !text.is_empty() => {
                validate_cell_frame_grapheme(text, width, profile)?;
                if width == 2 {
                    if column + 1 >= u32::from(columns) {
                        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
                    }
                    continuation = true;
                }
            }
            2 if width == 0 && text.is_empty() && continuation => continuation = false,
            _ => return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR)),
        }
    }
    if offset != bytes.len() || continuation {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    Ok(CellFrameHeader { transaction, scene_revision, columns, rows, profile })
}

fn map_runtime_error(error: &RuntimeError) -> Failure {
    match error {
        RuntimeError::InvalidDomain(_) | RuntimeError::InvalidSession(_) => {
            Failure::new(SYTUI_STATUS_INVALID_HANDLE)
        }
        RuntimeError::ForeignSession { .. } => Failure::new(SYTUI_STATUS_INVALID_HANDLE),
        RuntimeError::IdentifierExhausted(_) => Failure::new(SYTUI_STATUS_ALLOCATION_FAILED),
        RuntimeError::Protocol(_) => Failure::new(SYTUI_STATUS_PROTOCOL_ERROR),
        RuntimeError::Engine(_) | RuntimeError::Frame(_) | RuntimeError::Layout(_) => {
            Failure::new(SYTUI_STATUS_RUNTIME_ERROR)
        }
        RuntimeError::EventQueueFull { maximum } => {
            Failure::with_values(SYTUI_STATUS_QUEUE_FULL, *maximum as u64, *maximum as u64)
        }
        RuntimeError::OutputQueueFull { actual, maximum } => {
            Failure::with_values(SYTUI_STATUS_QUEUE_FULL, *maximum as u64, *actual as u64)
        }
        RuntimeError::InvalidInput(_) => Failure::new(SYTUI_STATUS_INVALID_ARGUMENT),
    }
}

fn compatible(requested: SytuiVersion) -> bool {
    requested.major == SYTUI_C_ABI_MAJOR
        && (SYTUI_C_ABI_MIN_MINOR..=SYTUI_C_ABI_MINOR).contains(&requested.minor)
}

fn packed_version(version: SytuiVersion) -> u64 {
    (u64::from(version.major) << 16) | u64::from(version.minor)
}

fn check_version(requested: SytuiVersion) -> Result<(), Failure> {
    if compatible(requested) {
        return Ok(());
    }
    Err(Failure {
        status: SYTUI_STATUS_INCOMPATIBLE_VERSION,
        detail: packed_version(requested),
        expected: packed_version(SYTUI_C_ABI_VERSION),
        actual: 0,
    })
}

fn close_session_with<F>(session: &SytuiSession, cleanup: F) -> Result<(), Failure>
where
    F: FnOnce() -> Result<(), Failure>,
{
    let mut waiting_for = None;
    let attempt = {
        let mut state = lock_close_state(session)?;
        loop {
            match state.phase {
                ClosePhase::Closed => return Ok(()),
                ClosePhase::Open => {
                    if state.waiters != 0 {
                        if let Some((completed, outcome)) = state.last_outcome {
                            if completed == state.next_attempt {
                                return outcome;
                            }
                        }
                    }
                    let attempt = state
                        .next_attempt
                        .checked_add(1)
                        .ok_or_else(|| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
                    state.next_attempt = attempt;
                    state.phase = ClosePhase::Closing(attempt);
                    break attempt;
                }
                ClosePhase::Closing(attempt) => {
                    if waiting_for.is_none() {
                        state.waiters = state
                            .waiters
                            .checked_add(1)
                            .ok_or_else(|| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
                        #[cfg(test)]
                        signal_close_waiter(session);
                        waiting_for = Some(attempt);
                    }
                    state = session
                        .close
                        .changed
                        .wait(state)
                        .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
                    if let Some((completed, outcome)) = state.last_outcome {
                        if completed == attempt {
                            state.waiters = state.waiters.saturating_sub(1);
                            return outcome;
                        }
                    }
                }
            }
        }
    };

    let outcome = catch_unwind(AssertUnwindSafe(cleanup))
        .map_err(|_| Failure::new(SYTUI_STATUS_PANIC))
        .and_then(|result| result);

    let mut state = lock_close_state(session)?;
    state.last_outcome = Some((attempt, outcome));
    state.phase = if outcome.is_ok() { ClosePhase::Closed } else { ClosePhase::Open };
    session.close.changed.notify_all();
    outcome
}

fn close_session(session: &SytuiSession) -> Result<(), Failure> {
    close_session_with(session, || {
        let mut runtime = lock_runtime_for_close(&session.runtime);
        runtime.close_session(session.handle).map_err(|error| map_runtime_error(&error))?;
        runtime.close_domain(session.handle.domain()).map_err(|error| map_runtime_error(&error))
    })
}

fn event_value(event: &RuntimeEvent) -> Result<SytuiEvent, Failure> {
    let frame = event.frame();
    Ok(SytuiEvent {
        transaction: event.transaction().get(),
        node_count: u64::try_from(event.node_count())
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?,
        revision: frame.revision(),
        columns: frame.columns(),
        rows: frame.rows(),
        noop: u8::from(frame.is_noop()),
        reserved: 0,
        output_bytes: u64::try_from(frame.output_bytes())
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?,
    })
}

fn property_text(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    names: &[&str],
) -> Option<String> {
    names.iter().find_map(|name| match properties.get(*name) {
        Some(sytui_protocol::PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    })
}

fn property_bool(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> bool {
    matches!(properties.get(name), Some(sytui_protocol::PropertyValue::Bool(true)))
}

fn property_optional_bool(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> Option<bool> {
    match properties.get(name) {
        Some(sytui_protocol::PropertyValue::Bool(value)) => Some(*value),
        _ => None,
    }
}

fn collect_scene_handles(
    engine: &Engine,
    handle: HostHandle,
    output: &mut Vec<HostHandle>,
) -> Result<(), Failure> {
    output.push(handle);
    let node = engine.node(handle).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    for child in node.children() {
        collect_scene_handles(engine, *child, output)?;
    }
    Ok(())
}

fn semantic_role_property(node: &NodeSnapshot) -> Option<SemanticRole> {
    property_text(node.properties(), &["semanticRole", "role"])
        .as_deref()
        .and_then(SemanticRole::parse)
}

fn validate_focus_target(engine: &Engine, target: HostHandle) -> Result<(), Failure> {
    let node = engine.node(target).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
    if !property_bool(node.styles(), "focusable")
        || property_bool(node.styles(), "disabled")
        || semantic_role_property(&node).is_none()
    {
        return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
    }
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles)?;
    }
    if !handles.contains(&target) {
        return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
    }
    Ok(())
}

fn semantic_node_snapshot(
    engine: &Engine,
    node: &NodeSnapshot,
    semantic_handles: &BTreeSet<u64>,
) -> Result<Option<SemanticNodeSnapshot>, Failure> {
    let Some(role) = semantic_role_property(node) else { return Ok(None) };
    let id = node.handle().node().get();
    let mut parent = node.parent();
    let parent_id = loop {
        let Some(candidate) = parent else { break None };
        if semantic_handles.contains(&candidate.node().get()) {
            break Some(candidate.node().get().to_string());
        }
        parent =
            engine.node(candidate).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?.parent();
    };
    let text = node.text().unwrap_or_default();
    let redacted = property_bool(node.properties(), "semanticSensitive");
    let explicit_name = property_text(node.properties(), &["semanticName", "label"]);
    let name = if redacted {
        explicit_name.unwrap_or_else(|| role.as_str().to_owned())
    } else {
        explicit_name
            .or_else(|| (!text.is_empty()).then(|| text.to_owned()))
            .unwrap_or_else(|| role.as_str().to_owned())
    };
    let value =
        if redacted { None } else { property_text(node.properties(), &["semanticValue", "value"]) };
    let text_range = if redacted {
        None
    } else {
        Some(SemanticTextRange {
            start: 0,
            end: u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX),
        })
    };
    Ok(Some(SemanticNodeSnapshot {
        actions: Vec::new(),
        bounds: None,
        description: if redacted {
            None
        } else {
            property_text(node.properties(), &["semanticDescription", "description"])
        },
        id: id.to_string(),
        name,
        parent_id,
        redacted,
        relationships: Vec::new(),
        role: role.as_str().to_owned(),
        state: SemanticStateSnapshot {
            checked: property_optional_bool(node.properties(), "semanticChecked"),
            disabled: property_bool(node.properties(), "semanticDisabled"),
            expanded: property_optional_bool(node.properties(), "semanticExpanded"),
            selected: property_bool(node.properties(), "semanticSelected"),
        },
        text_range,
        value,
    }))
}

fn authority_snapshot(
    runtime: &Runtime,
    handle: SessionHandle,
    focused: Option<HostHandle>,
    observations: &ObservationState,
) -> Result<AuthoritySnapshot, Failure> {
    let engine = runtime.engine(handle).map_err(|error| map_runtime_error(&error))?;
    let transaction = runtime
        .last_transaction(handle)
        .map_err(|error| map_runtime_error(&error))?
        .map_or(0, |value| value.get());
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles)?;
    }
    let root_id = engine.roots().first().map(|root| root.node().get().to_string());
    let mut nodes = Vec::with_capacity(handles.len());
    let mut classes = Vec::new();
    let mut focus_order = Vec::new();
    let mut semantic_handles = BTreeSet::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let kind = match node.kind() {
            NodeKind::Root | NodeKind::View => "view",
            NodeKind::Text => "text",
        };
        if !node.class_source().is_empty() {
            classes.extend(node.class_source().split_whitespace().map(String::from));
        }
        if property_bool(node.styles(), "focusable") && !property_bool(node.styles(), "disabled") {
            focus_order.push(handle.node().get().to_string());
        }
        if semantic_role_property(&node).is_some() {
            semantic_handles.insert(handle.node().get());
        }
        nodes.push(SceneNodeSnapshot {
            id: handle.node().get().to_string(),
            kind: String::from(kind),
            children: node.children().iter().map(|child| child.node().get().to_string()).collect(),
            text: node.text().map(String::from),
        });
    }
    let mut semantic_nodes = Vec::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        if let Some(snapshot) = semantic_node_snapshot(engine, &node, &semantic_handles)? {
            semantic_nodes.push(snapshot);
        }
    }
    let textual_projection = semantic_nodes
        .iter()
        .enumerate()
        .map(|(order, node)| SemanticTextProjection {
            node_id: node.id.clone(),
            order: u32::try_from(order).unwrap_or(u32::MAX),
            text: if node.redacted {
                String::new()
            } else {
                node.value.clone().or_else(|| Some(node.name.clone())).unwrap_or_default()
            },
        })
        .collect();
    if let Some(target) = focused {
        validate_focus_target(engine, target)?;
        if !semantic_nodes.iter().any(|node| node.id == target.node().get().to_string()) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
    }
    let focused_node_id = focused.map(|target| target.node().get().to_string());
    Ok(AuthoritySnapshot {
        scene: SceneSnapshot { root_id, nodes },
        style: StyleSnapshot { classes },
        focus: FocusSnapshot {
            focused_node_id: focused_node_id.clone(),
            order: focus_order,
            scope: String::from("root"),
        },
        semantic_snapshot: SemanticSnapshot {
            spec: SemanticSpec {
                contract_id: String::from("accessibility"),
                revision: String::from("0.4"),
            },
            session_generation: handle.generation().to_string(),
            revision: transaction.to_string(),
            focused_node_id,
            nodes: semantic_nodes,
            textual_projection,
            live_updates: Vec::new(),
            full_resync: true,
        },
        input: observations.input.clone(),
        events: observations.events.clone(),
    })
}

fn modifier_names(bits: u16) -> Vec<String> {
    [
        (Modifiers::SHIFT, "shift"),
        (Modifiers::ALT, "alt"),
        (Modifiers::CONTROL, "ctrl"),
        (Modifiers::META, "meta"),
        (Modifiers::SUPER, "super"),
        (Modifiers::HYPER, "hyper"),
    ]
    .into_iter()
    .filter(|(bit, _)| bits & bit != 0)
    .map(|(_, name)| String::from(name))
    .collect()
}

fn dispatch_focus(
    runtime: &Runtime,
    handle: SessionHandle,
    node: u64,
    generation: u64,
    focused: bool,
    dispatcher: &mut DispatcherState,
    current: &mut Option<HostHandle>,
) -> Result<(), Failure> {
    let engine = runtime.engine(handle).map_err(|error| map_runtime_error(&error))?;
    let target = if focused || node != 0 || generation != 0 {
        let node = NodeId::new(node).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
        let generation = NodeGeneration::new(generation)
            .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
        let target = HostHandle::new(handle.session_id(), node, generation);
        validate_focus_target(engine, target)?;
        Some(target)
    } else {
        *current
    };
    let Some(target) = target else {
        *current = None;
        return Ok(());
    };
    let transient_registration = if let Some(token) = engine
        .node(target)
        .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?
        .callback_token()
    {
        dispatcher.register_target(target, token)?;
        None
    } else {
        Some(dispatcher.transient_focus_registration(target)?)
    };
    let event = SemanticEvent::Focus {
        sequence: dispatcher.next_sequence()?,
        target: Some(target),
        focused,
    };
    let receipt = dispatcher
        .dispatcher
        .dispatch_event(event)
        .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
    if !receipt.is_dispatched() {
        return Err(Failure::new(SYTUI_STATUS_RUNTIME_ERROR));
    }
    drop(transient_registration);
    *current = focused.then_some(target);
    Ok(())
}

fn dispatch_key(
    runtime: &Runtime,
    handle: SessionHandle,
    focused: Option<HostHandle>,
    key: &str,
    modifier_bits: u16,
    dispatcher: &mut DispatcherState,
) -> Result<(InputSnapshot, Vec<EventSnapshot>), Failure> {
    let modifiers =
        Modifiers::new(modifier_bits).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
    let engine = runtime.engine(handle).map_err(|error| map_runtime_error(&error))?;
    if let Some(target) = focused {
        validate_focus_target(engine, target)?;
    }
    let Some(target) = focused else {
        return Ok((
            InputSnapshot {
                command_id: String::new(),
                key: String::from(key),
                modifiers: modifier_names(modifier_bits),
                outcome: String::from("rejected"),
                route: String::from("keyboard"),
            },
            Vec::new(),
        ));
    };
    let node = engine.node(target).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    let command_id = property_text(node.properties(), &["commandId"]).unwrap_or_default();
    let action_id = property_text(node.properties(), &["actionId"]);
    let input_key = property_text(node.properties(), &["inputKey"]);
    let route = property_text(node.properties(), &["inputRoute"])
        .unwrap_or_else(|| String::from("keyboard"));
    let token = node.callback_token();
    let key_text = BoundedText::try_from_str(key, sytui_protocol::MAX_TEXT_BYTES)
        .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
    let mut events = Vec::new();
    let mut completed = false;
    if let Some(token) = token {
        dispatcher.register_target(target, token)?;
        let sequence = dispatcher.next_sequence()?;
        let key_event = SemanticEvent::Key {
            sequence,
            target: Some(target),
            token: Some(token),
            key: key_text,
            text: None,
            modifiers,
            phase: KeyPhase::Press,
        };
        let key_receipt = dispatcher
            .dispatcher
            .dispatch_event(key_event)
            .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
        if key_receipt.is_dispatched() {
            events.push(EventSnapshot {
                kind: String::from("keyboard"),
                key: Some(String::from(key)),
                modifiers: Some(modifier_names(modifier_bits)),
                sequence: key_receipt.sequence().get().to_string(),
                target_id: Some(target.node().get().to_string()),
                action_id: None,
                command_id: None,
                input_route: None,
                outcome: None,
            });
        }
        if input_key.as_deref() == Some(key) && !command_id.is_empty() {
            let command_text =
                BoundedText::try_from_str(command_id.as_str(), sytui_protocol::MAX_TEXT_BYTES)
                    .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
            let command_sequence = dispatcher.next_sequence()?;
            let command_receipt = dispatcher
                .dispatcher
                .dispatch_event(SemanticEvent::Command {
                    sequence: command_sequence,
                    target: Some(target),
                    token,
                    command: command_text,
                    outcome: CommandOutcome::Accepted,
                })
                .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
            if command_receipt.is_dispatched() {
                completed = true;
                events.push(EventSnapshot {
                    kind: String::from("action"),
                    key: None,
                    modifiers: None,
                    sequence: command_receipt.sequence().get().to_string(),
                    target_id: Some(target.node().get().to_string()),
                    action_id: action_id.or_else(|| Some(token.get().to_string())),
                    command_id: Some(command_id.clone()),
                    input_route: Some(route.clone()),
                    outcome: Some(String::from("completed")),
                });
            }
        }
    }
    Ok((
        InputSnapshot {
            command_id,
            key: String::from(key),
            modifiers: modifier_names(modifier_bits),
            outcome: if completed { String::from("completed") } else { String::from("rejected") },
            route,
        },
        events,
    ))
}

fn snapshot_bytes(snapshot: AuthoritySnapshot) -> Result<SytuiSnapshot, Failure> {
    let bytes =
        serde_json::to_vec(&snapshot).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    if bytes.len() > SYTUI_MAX_SNAPSHOT_BYTES as usize {
        return Err(Failure::with_values(
            SYTUI_STATUS_INVALID_BUFFER,
            SYTUI_MAX_SNAPSHOT_BYTES,
            bytes.len() as u64,
        ));
    }
    let mut bytes = bytes.into_boxed_slice();
    let len = u64::try_from(bytes.len()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    let pointer = if bytes.is_empty() { ptr::null_mut() } else { bytes.as_mut_ptr() };
    std::mem::forget(bytes);
    Ok(SytuiSnapshot { bytes: pointer, len })
}

fn status_text(status: SytuiStatus) -> &'static [u8] {
    match status {
        SYTUI_STATUS_OK => b"ok\0",
        SYTUI_STATUS_INVALID_ARGUMENT => b"invalid argument\0",
        SYTUI_STATUS_INVALID_HANDLE => b"invalid handle\0",
        SYTUI_STATUS_INCOMPATIBLE_VERSION => b"incompatible version\0",
        SYTUI_STATUS_INVALID_BUFFER => b"invalid buffer\0",
        SYTUI_STATUS_PROTOCOL_ERROR => b"protocol error\0",
        SYTUI_STATUS_RUNTIME_ERROR => b"runtime error\0",
        SYTUI_STATUS_QUEUE_FULL => b"queue full\0",
        SYTUI_STATUS_ALLOCATION_FAILED => b"allocation failed\0",
        SYTUI_STATUS_INTERNAL_ERROR => b"internal error\0",
        SYTUI_STATUS_PANIC => b"panic contained\0",
        _ => b"unknown status\0",
    }
}

/// Return the current ABI revision without allocating.
///
/// # Safety
/// `out`, when non-null, must point to writable storage for one
/// [`SytuiVersion`]. `error`, when non-null, must point to writable storage for
/// one [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_abi_version(
    out: *mut SytuiVersion,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        *output_slot(out)? = SYTUI_C_ABI_VERSION;
        Ok(())
    })
}

/// Check whether a requested ABI revision can be consumed.
///
/// # Safety
/// `out`, when non-null, must point to writable storage for one
/// [`SytuiVersion`]. `error`, when non-null, must point to writable storage for
/// one [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_abi_negotiate(
    requested: SytuiVersion,
    out: *mut SytuiVersion,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        check_version(requested)?;
        *output_slot(out)? = SYTUI_C_ABI_VERSION;
        Ok(())
    })
}

/// Return a static, null-terminated description for a status code.
///
/// # Safety
/// The returned pointer refers to immutable process-static storage. The
/// caller must not write through it or retain it after unloading the library.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_status_message(status: SytuiStatus) -> *const std::ffi::c_char {
    status_text(status).as_ptr().cast()
}

/// Create one runtime owner after validating the caller's ABI revision.
///
/// The 0.x contract accepts only revisions in the inclusive range
/// `SYTUI_C_ABI_MIN_MINOR..=SYTUI_C_ABI_MINOR`; future minors and 0.0 are
/// rejected so the caller cannot skip an explicit compatibility decision.
///
/// # Safety
/// `out` must point to writable storage for a null or previously released
/// [`SytuiRuntime`] pointer. `error`, when non-null, must point to writable
/// storage for one [`SytuiError`]. Both pointers must remain valid for this
/// call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_runtime_create(
    requested: SytuiVersion,
    out: *mut *mut SytuiRuntime,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        check_version(requested)?;
        let out = output_slot(out)?;
        if !(*out).is_null() {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        let runtime = Runtime::try_new().map_err(|error| map_runtime_error(&error))?;
        *out = Box::into_raw(Box::new(SytuiRuntime { inner: Arc::new(Mutex::new(runtime)) }));
        Ok(())
    })
}

/// Release a runtime owner and set the caller's slot to null.
///
/// # Safety
/// `runtime` must point to writable storage containing either null or a
/// [`SytuiRuntime`] pointer previously returned by this crate. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. Both
/// pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_runtime_release(
    runtime: *mut *mut SytuiRuntime,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let slot = output_slot(runtime)?;
        let pointer = *slot;
        if pointer.is_null() {
            return Ok(());
        }
        *slot = ptr::null_mut();
        // SAFETY: The pointer was returned by Box::into_raw and is consumed
        // exactly once because the caller's slot is nulled first.
        unsafe { drop(Box::from_raw(pointer)) };
        Ok(())
    })
}

/// Open one default-sized session owner.
///
/// # Safety
/// `runtime` must be a live pointer returned by this crate. `out` must point to
/// writable storage for a null or previously released [`SytuiSession`]
/// pointer. `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. All non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_runtime_open_session(
    runtime: *mut SytuiRuntime,
    out: *mut *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    // SAFETY: This wrapper forwards the same caller-provided pointers and
    // runtime preconditions to the sized entry point.
    unsafe { sytui_runtime_open_session_with_size(runtime, 80, 24, out, error) }
}

/// Open one session owner with a fixed-width cell viewport.
///
/// # Safety
/// `runtime` must be a live pointer returned by this crate. `out` must point to
/// writable storage for a null or previously released [`SytuiSession`]
/// pointer. `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. All non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_runtime_open_session_with_size(
    runtime: *mut SytuiRuntime,
    columns: u16,
    rows: u16,
    out: *mut *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        if columns == 0 || rows == 0 {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        let runtime = runtime_ref(runtime)?;
        let out = output_slot(out)?;
        if !(*out).is_null() {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        let mut state = lock_runtime(&runtime.inner)?;
        let domain = state.create_domain().map_err(|error| map_runtime_error(&error))?;
        let handle = match state.create_session_with_options(
            domain,
            RuntimeSessionOptions::new(columns).with_rows(rows),
        ) {
            Ok(handle) => handle,
            Err(error) => {
                let _ = state.close_domain(domain);
                return Err(map_runtime_error(&error));
            }
        };
        drop(state);
        *out = Box::into_raw(Box::new(SytuiSession {
            runtime: Arc::clone(&runtime.inner),
            handle,
            close: CloseGate::default(),
            cell_frame_profile: Mutex::new(None),
            focus: Mutex::new(None),
            observations: Mutex::new(ObservationState::default()),
            dispatcher: Mutex::new(DispatcherState::new(handle.session_id())),
        }));
        Ok(())
    })
}

/// Return the fixed-width protocol session ID created for one session.
///
/// The ID is required when the caller encodes protocol handles into a batch;
/// it remains stable until the session is closed.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `out` must point
/// to writable `u64` storage. `error`, when non-null, must point to writable
/// storage for one [`SytuiError`]. All non-null pointers must remain valid for
/// this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_id(
    session: *mut SytuiSession,
    out: *mut u64,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        let session = session_ref(session)?;
        session_is_open(session)?;
        let runtime = lock_runtime(&session.runtime)?;
        let id = runtime.session_id(session.handle).map_err(|error| map_runtime_error(&error))?;
        *out = id.get();
        Ok(())
    })
}

/// Close a session while retaining its owner for a later release call.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. Both
/// pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_close(
    session: *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || close_session(session_ref(session)?))
}

/// Release a session owner and set the caller's slot to null.
/// If cleanup fails, the slot remains unchanged so the caller can retry.
///
/// # Safety
/// `session` must point to writable storage containing either null or a
/// [`SytuiSession`] pointer previously returned by this crate. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. Both
/// pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_release(
    session: *mut *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let slot = output_slot(session)?;
        let pointer = *slot;
        if pointer.is_null() {
            return Ok(());
        }
        // SAFETY: The pointer was returned by Box::into_raw and remains live
        // because the caller's slot is not cleared until cleanup succeeds.
        let owner = unsafe { &*pointer };
        close_session(owner)?;
        *slot = ptr::null_mut();
        // SAFETY: Cleanup succeeded and the caller's slot is nulled before
        // consuming the one owner allocation.
        unsafe { drop(Box::from_raw(pointer)) };
        Ok(())
    })
}

/// Submit one encoded protocol mutation batch synchronously.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `batch` must be
/// null only when `batch_len` is zero, otherwise it must point to at least
/// `batch_len` readable bytes that remain valid for this synchronous call.
/// `out`, when non-null, must point to writable storage for one
/// [`SytuiCommitReceipt`], and `error`, when non-null, must point to writable
/// storage for one [`SytuiError`]. All non-null pointers must remain valid for
/// this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_submit(
    session: *mut SytuiSession,
    batch: *const u8,
    batch_len: u64,
    out: *mut SytuiCommitReceipt,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        let session = session_ref(session)?;
        session_is_open(session)?;
        let batch = input_bytes(batch, batch_len)?;
        let mut focused =
            session.focus.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let mut runtime = lock_runtime(&session.runtime)?;
        let receipt = runtime
            .submit_bytes(session.handle, batch)
            .map_err(|error| map_runtime_error(&error))?;
        if receipt.accepted {
            let engine =
                runtime.engine(session.handle).map_err(|error| map_runtime_error(&error))?;
            if focused.is_some_and(|target| validate_focus_target(engine, target).is_err()) {
                *focused = None;
            }
            session
                .dispatcher
                .lock()
                .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?
                .prune_targets(engine);
        }
        *out = SytuiCommitReceipt {
            accepted: u8::from(receipt.accepted),
            woke: u8::from(receipt.woke),
            reserved: 0,
            queued: u32::try_from(receipt.queued)
                .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?,
            transaction: receipt.transaction.get(),
        };
        Ok(())
    })
}

/// Return the latest Rust-owned retained scene, focus, semantic, input, and
/// dispatcher-event snapshot as bounded UTF-8 JSON.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `out` must point to
/// writable storage for one [`SytuiSnapshot`] descriptor. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. All
/// non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_snapshot(
    session: *mut SytuiSession,
    out: *mut SytuiSnapshot,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiSnapshot::default();
        let session = session_ref(session)?;
        session_is_open(session)?;
        let focused =
            session.focus.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let runtime = lock_runtime(&session.runtime)?;
        let observations = session
            .observations
            .lock()
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?
            .clone();
        *out =
            snapshot_bytes(authority_snapshot(&runtime, session.handle, *focused, &observations)?)?;
        Ok(())
    })
}

/// Route one bounded UTF-8 key through the Rust semantic dispatcher and return
/// the resulting authority snapshot.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `key` must be null
/// only when `key_len` is zero, otherwise it must point to at least `key_len`
/// readable bytes that remain valid for this synchronous call. `out` must
/// point to writable storage for one [`SytuiSnapshot`] descriptor. `error`,
/// when non-null, must point to writable storage for one [`SytuiError`]. All
/// non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_dispatch_key(
    session: *mut SytuiSession,
    key: *const u8,
    key_len: u64,
    modifiers: u16,
    out: *mut SytuiSnapshot,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiSnapshot::default();
        let session = session_ref(session)?;
        session_is_open(session)?;
        let key = input_bytes(key, key_len)?;
        let key =
            std::str::from_utf8(key).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
        if key.is_empty() || key.len() > sytui_protocol::MAX_TEXT_BYTES as usize {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        let focused_guard =
            session.focus.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let runtime = lock_runtime(&session.runtime)?;
        let mut dispatcher =
            session.dispatcher.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let (input, events) = dispatch_key(
            &runtime,
            session.handle,
            *focused_guard,
            key,
            modifiers,
            &mut dispatcher,
        )?;
        drop(dispatcher);
        let observations = {
            let mut state = session
                .observations
                .lock()
                .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
            state.input = Some(input);
            state.events = events;
            state.clone()
        };
        *out = snapshot_bytes(authority_snapshot(
            &runtime,
            session.handle,
            *focused_guard,
            &observations,
        )?)?;
        Ok(())
    })
}

/// Route one generation-scoped focus transition through the Rust semantic
/// dispatcher and return the resulting authority snapshot. A focused target
/// requires a live enabled focusable node and its current generation. A blur
/// may pass zero node and generation to clear the current target.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `out` must point to
/// writable storage for one [`SytuiSnapshot`] descriptor. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. All
/// non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_dispatch_focus(
    session: *mut SytuiSession,
    node: u64,
    generation: u64,
    focused: u8,
    out: *mut SytuiSnapshot,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiSnapshot::default();
        let session = session_ref(session)?;
        session_is_open(session)?;
        if focused > 1 {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        let mut current =
            session.focus.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let runtime = lock_runtime(&session.runtime)?;
        let mut dispatcher =
            session.dispatcher.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        dispatch_focus(
            &runtime,
            session.handle,
            node,
            generation,
            focused == 1,
            &mut dispatcher,
            &mut current,
        )?;
        drop(dispatcher);
        let observations = session
            .observations
            .lock()
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?
            .clone();
        *out =
            snapshot_bytes(authority_snapshot(&runtime, session.handle, *current, &observations)?)?;
        Ok(())
    })
}

/// Submit one complete external cell frame as an opaque panel snapshot.
///
/// The frame bytes use the `SYTC` batch format documented in the public
/// header, including one exact pinned Unicode profile hash negotiated by the
/// first cell frame on this session. Rust validates the bounded envelope and
/// queues the complete frame; it does not interpret tcell widgets or apply
/// native scene styles to the panel. Frames are admitted in monotonic
/// transaction order and a session cannot mix Unicode profiles.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `frame` must be
/// null only when `frame_len` is zero, otherwise it must point to at least
/// `frame_len` readable bytes that remain valid for this synchronous call.
/// `out`, when non-null, must point to writable storage for one
/// [`SytuiCommitReceipt`], and `error`, when non-null, must point to writable
/// storage for one [`SytuiError`]. All non-null pointers must remain valid for
/// this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_submit_cell_frame(
    session: *mut SytuiSession,
    frame: *const u8,
    frame_len: u64,
    out: *mut SytuiCommitReceipt,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        let session = session_ref(session)?;
        session_is_open(session)?;
        let frame = input_bytes(frame, frame_len)?;
        let header = validate_cell_frame(frame)?;
        let transaction = TransactionId::new(header.transaction)
            .map_err(|_| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        let mut cell_frame_profile = session
            .cell_frame_profile
            .lock()
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        if cell_frame_profile.is_some_and(|profile| profile != header.profile) {
            return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
        }
        let mut runtime = lock_runtime(&session.runtime)?;
        let receipt = runtime
            .submit_cell_frame(
                session.handle,
                transaction,
                header.scene_revision,
                header.columns,
                header.rows,
                frame,
            )
            .map_err(|error| map_runtime_error(&error))?;
        if cell_frame_profile.is_none() {
            *cell_frame_profile = Some(header.profile);
        }
        *out = SytuiCommitReceipt {
            accepted: u8::from(receipt.accepted),
            woke: u8::from(receipt.woke),
            reserved: 0,
            queued: u32::try_from(receipt.queued)
                .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?,
            transaction: receipt.transaction.get(),
        };
        Ok(())
    })
}

/// Drain one queued external cell frame.
///
/// The returned bytes use the `SYTC` batch format and are Rust-owned until
/// [`sytui_output_release`] is called. Draining does not reset the monotonic
/// frame transaction guard, so an old frame cannot be replayed after it has
/// been consumed.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `out` must point to
/// writable storage for one [`SytuiOutput`] descriptor. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. All
/// non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_drain_cell_frame(
    session: *mut SytuiSession,
    out: *mut SytuiOutput,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiOutput::default();
        let session = session_ref(session)?;
        session_is_open(session)?;
        let mut runtime = lock_runtime(&session.runtime)?;
        let Some(frame) =
            runtime.drain_cell_frame(session.handle).map_err(|error| map_runtime_error(&error))?
        else {
            return Ok(());
        };
        let transaction = frame.transaction().get();
        let mut bytes = frame.into_bytes().into_boxed_slice();
        let pointer = bytes.as_mut_ptr();
        let length =
            u64::try_from(bytes.len()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        std::mem::forget(bytes);
        *out = SytuiOutput { bytes: pointer, len: length, transaction, offset: 0, total: length };
        Ok(())
    })
}

/// Drain up to `maximum` completed events in submission order.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `out` must point
/// to writable storage for one [`SytuiEventDrain`] descriptor. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. All
/// non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_drain_events(
    session: *mut SytuiSession,
    maximum: u32,
    out: *mut SytuiEventDrain,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiEventDrain::default();
        let session = session_ref(session)?;
        session_is_open(session)?;
        let mut runtime = lock_runtime(&session.runtime)?;
        let values = runtime
            .drain_events(
                session.handle,
                usize::try_from(maximum).map_err(|_| {
                    Failure::with_values(
                        SYTUI_STATUS_INVALID_ARGUMENT,
                        usize::MAX as u64,
                        u64::from(maximum),
                    )
                })?,
            )
            .map_err(|error| map_runtime_error(&error))?
            .into_iter()
            .map(|event| event_value(&event))
            .collect::<Result<Vec<_>, _>>()?;
        let length =
            u32::try_from(values.len()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        if length == 0 {
            return Ok(());
        }
        let mut values = values.into_boxed_slice();
        let pointer = values.as_mut_ptr();
        std::mem::forget(values);
        *out = SytuiEventDrain { events: pointer, len: length };
        Ok(())
    })
}

/// Release one event drain allocation and clear its descriptor.
///
/// # Safety
/// `drain` must point to writable storage for a descriptor previously written
/// by this crate, and its event pointer must not have been released already.
/// `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_event_drain_release(
    drain: *mut SytuiEventDrain,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let drain = output_slot(drain)?;
        let pointer = drain.events;
        let length = checked_usize(u64::from(drain.len))?;
        if pointer.is_null() != (length == 0) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        drain.events = ptr::null_mut();
        drain.len = 0;
        if pointer.is_null() {
            return Ok(());
        }
        // SAFETY: The descriptor is produced by sytui_session_drain_events,
        // and the caller must not release it more than once.
        unsafe {
            drop(Box::from_raw(ptr::slice_from_raw_parts_mut(pointer, length)));
        }
        Ok(())
    })
}

/// Drain up to `maximum` output bytes while retaining transaction provenance.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `out` must point
/// to writable storage for one [`SytuiOutput`] descriptor. `error`, when
/// non-null, must point to writable storage for one [`SytuiError`]. All
/// non-null pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_session_drain_output(
    session: *mut SytuiSession,
    maximum: u64,
    out: *mut SytuiOutput,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiOutput::default();
        let session = session_ref(session)?;
        session_is_open(session)?;
        let maximum = checked_usize(maximum)?;
        let mut runtime = lock_runtime(&session.runtime)?;
        let Some(chunk) = runtime
            .drain_output_with_provenance(session.handle, maximum)
            .map_err(|error| map_runtime_error(&error))?
        else {
            return Ok(());
        };
        let transaction = chunk.transaction().get();
        let offset =
            u64::try_from(chunk.offset()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let total =
            u64::try_from(chunk.total()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let mut bytes = chunk.into_bytes().into_boxed_slice();
        let length =
            u64::try_from(bytes.len()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let pointer = if length == 0 { ptr::null_mut() } else { bytes.as_mut_ptr() };
        std::mem::forget(bytes);
        *out = SytuiOutput { bytes: pointer, len: length, transaction, offset, total };
        Ok(())
    })
}

/// Release one output allocation and clear its descriptor.
///
/// # Safety
/// `output` must point to writable storage for a descriptor previously written
/// by this crate, and its byte pointer must not have been released already.
/// `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_output_release(
    output: *mut SytuiOutput,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let output = output_slot(output)?;
        let pointer = output.bytes;
        let length = checked_usize(output.len)?;
        output.bytes = ptr::null_mut();
        output.len = 0;
        output.transaction = 0;
        output.offset = 0;
        output.total = 0;
        if pointer.is_null() {
            return Ok(());
        }
        // SAFETY: The descriptor is produced by sytui_session_drain_output,
        // and the caller must not release it more than once.
        unsafe {
            drop(Box::from_raw(ptr::slice_from_raw_parts_mut(pointer, length)));
        }
        Ok(())
    })
}

/// Release one snapshot allocation and clear its descriptor.
///
/// # Safety
/// `snapshot` must point to writable storage for a descriptor previously
/// written by this crate, and its byte pointer must not have been released
/// already. `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_snapshot_release(
    snapshot: *mut SytuiSnapshot,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let snapshot = output_slot(snapshot)?;
        let pointer = snapshot.bytes;
        let length = checked_usize(snapshot.len)?;
        snapshot.bytes = ptr::null_mut();
        snapshot.len = 0;
        if pointer.is_null() {
            if length != 0 {
                return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
            }
            return Ok(());
        }
        // SAFETY: The descriptor is produced by sytui_session_snapshot or
        // sytui_session_dispatch_key, and the caller must not release it more
        // than once.
        unsafe { drop(Box::from_raw(ptr::slice_from_raw_parts_mut(pointer, length))) };
        Ok(())
    })
}

/// Reset an error descriptor to its success value.
///
/// # Safety
/// `error` must point to writable storage for one [`SytuiError`] and remain
/// valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_error_clear(error: *mut SytuiError) -> SytuiStatus {
    if error.is_null() {
        return SYTUI_STATUS_INVALID_ARGUMENT;
    }
    clear_error(error);
    SYTUI_STATUS_OK
}

/// Return the static status message for a status code.
///
/// # Safety
/// `length`, when non-null, must point to writable `u32` storage and remain
/// valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_status_message_bytes(
    status: SytuiStatus,
    length: *mut u32,
) -> *const u8 {
    if length.is_null() {
        return ptr::null();
    }
    let Ok(length) = output_slot(length) else { return ptr::null() };
    let message = status_text(status);
    *length = u32::try_from(message.len().saturating_sub(1)).unwrap_or(u32::MAX);
    message.as_ptr()
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::undocumented_unsafe_blocks,
        reason = "Tests call unsafe C exports with validated local storage and live owners."
    )]

    use super::*;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    fn batch(session: SessionId) -> Vec<u8> {
        let root = HostHandle::new(
            session,
            NodeId::new(1).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText {
                    handle: HostHandle::new(
                        session,
                        NodeId::new(2).unwrap_or_else(|_| unreachable!()),
                        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
                    ),
                    parent: root,
                    text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                        .unwrap_or_else(|_| unreachable!()),
                },
                Mutation::Append {
                    parent: root,
                    child: HostHandle::new(
                        session,
                        NodeId::new(2).unwrap_or_else(|_| unreachable!()),
                        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
                    ),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(1).unwrap_or_else(|_| unreachable!()),
                },
            ],
        )
        .unwrap_or_else(|_| unreachable!())
        .encode()
        .unwrap_or_else(|_| unreachable!())
    }

    fn observability_batch(session: SessionId) -> Vec<u8> {
        let root = HostHandle::new(
            session,
            NodeId::new(1).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        let status = HostHandle::new(
            session,
            NodeId::new(2).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        let text = |value: &str| {
            BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
                .unwrap_or_else(|_| unreachable!())
        };
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: status, parent: root, text: text("ready") },
                Mutation::SetStyle {
                    handle: status,
                    name: text("focusable"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("semanticRole"),
                    value: PropertyValue::Text(text("button")),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("semanticName"),
                    value: PropertyValue::Text(text("ready")),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("semanticValue"),
                    value: PropertyValue::Text(text("ready")),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("commandId"),
                    value: PropertyValue::Text(text("shell.activate")),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("actionId"),
                    value: PropertyValue::Text(text("1")),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("inputKey"),
                    value: PropertyValue::Text(text("Enter")),
                },
                Mutation::SetProperty {
                    handle: status,
                    name: text("inputRoute"),
                    value: PropertyValue::Text(text("keyboard")),
                },
                Mutation::CallbackToken {
                    handle: status,
                    token: sytui_protocol::CallbackToken::new(1).unwrap_or_else(|_| unreachable!()),
                },
                Mutation::Append { parent: root, child: status },
                Mutation::Commit {
                    transaction: TransactionId::new(1).unwrap_or_else(|_| unreachable!()),
                },
            ],
        )
        .unwrap_or_else(|_| unreachable!())
        .encode()
        .unwrap_or_else(|_| unreachable!())
    }

    fn remove_status_batch(session: SessionId) -> Vec<u8> {
        let status = HostHandle::new(
            session,
            NodeId::new(2).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::Delete { handle: status },
                Mutation::Commit {
                    transaction: TransactionId::new(3).unwrap_or_else(|_| unreachable!()),
                },
            ],
        )
        .unwrap_or_else(|_| unreachable!())
        .encode()
        .unwrap_or_else(|_| unreachable!())
    }

    fn add_second_status_batch(session: SessionId) -> Vec<u8> {
        let root = HostHandle::new(
            session,
            NodeId::new(1).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        let second = HostHandle::new(
            session,
            NodeId::new(3).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        let text = |value: &str| {
            BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
                .unwrap_or_else(|_| unreachable!())
        };
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText { handle: second, parent: root, text: text("second") },
                Mutation::SetStyle {
                    handle: second,
                    name: text("focusable"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::SetProperty {
                    handle: second,
                    name: text("semanticRole"),
                    value: PropertyValue::Text(text("button")),
                },
                Mutation::CallbackToken {
                    handle: second,
                    token: sytui_protocol::CallbackToken::new(2).unwrap_or_else(|_| unreachable!()),
                },
                Mutation::Append { parent: root, child: second },
                Mutation::Commit {
                    transaction: TransactionId::new(2).unwrap_or_else(|_| unreachable!()),
                },
            ],
        )
        .unwrap_or_else(|_| unreachable!())
        .encode()
        .unwrap_or_else(|_| unreachable!())
    }

    fn cell_frame(transaction: u64) -> Vec<u8> {
        cell_frame_with_profile(
            transaction,
            DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
            1,
            1,
            &[(0, 1, b" ")],
        )
    }

    fn cell_frame_with_profile(
        transaction: u64,
        profile_hash: &[u8],
        columns: u16,
        rows: u16,
        cells: &[(u8, u8, &[u8])],
    ) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(CELL_FRAME_HEADER_BYTES);
        bytes.extend_from_slice(b"SYTC");
        bytes.extend_from_slice(&0_u16.to_le_bytes());
        bytes.extend_from_slice(&CELL_FRAME_REVISION_MINOR.to_le_bytes());
        bytes.extend_from_slice(&transaction.to_le_bytes());
        bytes.extend_from_slice(&0_u64.to_le_bytes());
        bytes.extend_from_slice(&columns.to_le_bytes());
        bytes.extend_from_slice(&rows.to_le_bytes());
        bytes.extend_from_slice(&[0, 0, 0, 0, 0, 0, 1, 0]);
        bytes.extend_from_slice(profile_hash);
        bytes.extend_from_slice(
            &u32::try_from(cells.len()).unwrap_or_else(|_| unreachable!()).to_le_bytes(),
        );
        for &(kind, width, text) in cells {
            bytes.extend_from_slice(&[kind, width]);
            bytes.extend_from_slice(&0_u64.to_le_bytes());
            bytes.extend_from_slice(&0_u64.to_le_bytes());
            bytes.extend_from_slice(&0_u64.to_le_bytes());
            bytes.extend_from_slice(
                &u32::try_from(text.len()).unwrap_or_else(|_| unreachable!()).to_le_bytes(),
            );
            bytes.extend_from_slice(text);
        }
        bytes
    }

    #[test]
    fn c_layout_is_fixed_width() {
        assert_eq!(std::mem::size_of::<SytuiVersion>(), 4);
        assert_eq!(std::mem::size_of::<SytuiError>(), 32);
        assert_eq!(std::mem::size_of::<SytuiCommitReceipt>(), 16);
        assert_eq!(std::mem::size_of::<SytuiEvent>(), 40);
        assert_eq!(std::mem::size_of::<SytuiEventDrain>(), 16);
        assert_eq!(std::mem::size_of::<SytuiOutput>(), 40);
        assert_eq!(std::mem::size_of::<SytuiSnapshot>(), 16);
        assert_eq!(std::mem::offset_of!(SytuiError, code), 0);
        assert_eq!(std::mem::offset_of!(SytuiError, detail), 8);
        assert_eq!(std::mem::offset_of!(SytuiError, actual), 24);
        assert_eq!(std::mem::offset_of!(SytuiCommitReceipt, queued), 4);
        assert_eq!(std::mem::offset_of!(SytuiCommitReceipt, transaction), 8);
        assert_eq!(std::mem::offset_of!(SytuiEvent, output_bytes), 32);
        assert_eq!(std::mem::offset_of!(SytuiOutput, len), 8);
        assert_eq!(std::mem::offset_of!(SytuiOutput, total), 32);
    }

    #[test]
    fn snapshots_are_rust_owned_and_dispatcher_backed() {
        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: Output and error pointers refer to local storage and the
        // returned owners remain live until the final release calls.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session(runtime, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }
        let mut session_id = 0_u64;
        // SAFETY: The session and output/error pointers refer to live local
        // storage for the duration of this call.
        assert_eq!(
            unsafe { sytui_session_id(session, &mut session_id, &mut error) },
            SYTUI_STATUS_OK
        );
        let bytes =
            observability_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
        let mut receipt = SytuiCommitReceipt::default();
        // SAFETY: The batch is borrowed for this synchronous call and output
        // and error pointers refer to local storage.
        assert_eq!(
            unsafe {
                sytui_session_submit(
                    session,
                    bytes.as_ptr(),
                    u64::try_from(bytes.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        let mut snapshot = SytuiSnapshot::default();
        // SAFETY: The session is live and the snapshot/error descriptors are
        // writable local storage.
        assert_eq!(
            unsafe { sytui_session_snapshot(session, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        let snapshot_bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
        assert_eq!(value["focus"]["focusedNodeId"], serde_json::Value::Null);
        assert_eq!(value["semanticSnapshot"]["focusedNodeId"], serde_json::Value::Null);
        assert_eq!(value["semanticSnapshot"]["nodes"][0]["role"], "button");
        // SAFETY: The descriptor was returned by the preceding snapshot call
        // and is released exactly once.
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        assert_eq!(
            unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        let snapshot_bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
        assert_eq!(value["focus"]["focusedNodeId"], "2");
        assert_eq!(value["semanticSnapshot"]["focusedNodeId"], "2");
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        let key = b"Enter";
        assert_eq!(
            unsafe {
                sytui_session_dispatch_key(
                    session,
                    key.as_ptr(),
                    u64::try_from(key.len()).unwrap_or_else(|_| unreachable!()),
                    0,
                    &mut snapshot,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        let snapshot_bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
        assert_eq!(value["input"]["outcome"], "completed");
        assert_eq!(value["events"].as_array().unwrap().len(), 2);
        assert_eq!(value["events"][0]["sequence"], "2");
        assert_eq!(value["events"][1]["sequence"], "3");
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        let second =
            add_second_status_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
        assert_eq!(
            unsafe {
                sytui_session_submit(
                    session,
                    second.as_ptr(),
                    u64::try_from(second.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        let mut drained = SytuiEventDrain::default();
        assert_eq!(
            unsafe { sytui_session_drain_events(session, 1, &mut drained, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(unsafe { sytui_event_drain_release(&mut drained, &mut error) }, SYTUI_STATUS_OK);
        assert_eq!(
            unsafe { sytui_session_dispatch_focus(session, 3, 1, 1, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        let snapshot_bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
        assert_eq!(value["focus"]["focusedNodeId"], "3");
        assert_eq!(value["semanticSnapshot"]["focusedNodeId"], "3");
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        assert_eq!(
            unsafe { sytui_session_dispatch_focus(session, 0, 0, 0, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        let snapshot_bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
        assert_eq!(value["focus"]["focusedNodeId"], serde_json::Value::Null);
        assert_eq!(value["semanticSnapshot"]["focusedNodeId"], serde_json::Value::Null);
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        assert_eq!(
            unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);
        let removal =
            remove_status_batch(SessionId::new(session_id).unwrap_or_else(|_| unreachable!()));
        assert_eq!(
            unsafe {
                sytui_session_submit(
                    session,
                    removal.as_ptr(),
                    u64::try_from(removal.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        let mut drained = SytuiEventDrain::default();
        assert_eq!(
            unsafe { sytui_session_drain_events(session, 1, &mut drained, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(unsafe { sytui_event_drain_release(&mut drained, &mut error) }, SYTUI_STATUS_OK);
        assert_eq!(
            unsafe { sytui_session_snapshot(session, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        let snapshot_bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(snapshot_bytes).unwrap();
        assert_eq!(value["focus"]["focusedNodeId"], serde_json::Value::Null);
        assert_eq!(value["semanticSnapshot"]["focusedNodeId"], serde_json::Value::Null);
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);
        assert_eq!(
            unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
            SYTUI_STATUS_INVALID_ARGUMENT
        );

        // SAFETY: Both slots contain owners returned by this crate.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }

    #[test]
    fn transient_focus_registrations_do_not_exhaust_callback_bound() {
        let session = SessionId::new(1).unwrap_or_else(|_| unreachable!());
        let dispatcher = DispatcherState::new(session);
        for node in 1..=5_000 {
            let target = HostHandle::new(
                session,
                NodeId::new(node).unwrap_or_else(|_| unreachable!()),
                NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
            );
            let registration =
                dispatcher.transient_focus_registration(target).unwrap_or_else(|_| unreachable!());
            assert!(registration.is_active());
            drop(registration);
        }
    }

    #[test]
    fn accepted_mutations_prune_superseded_dispatch_targets() {
        let session = SessionId::new(1).unwrap_or_else(|_| unreachable!());
        let target = HostHandle::new(
            session,
            NodeId::new(2).unwrap_or_else(|_| unreachable!()),
            NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
        );
        let initial =
            MutationBatch::decode(&observability_batch(session)).unwrap_or_else(|_| unreachable!());
        let mut engine = Engine::new();
        engine.apply_batch(&initial).unwrap_or_else(|_| unreachable!());
        let mut dispatcher = DispatcherState::new(session);
        let first = sytui_protocol::CallbackToken::new(1).unwrap_or_else(|_| unreachable!());
        dispatcher.register_target(target, first).unwrap_or_else(|_| unreachable!());
        assert_eq!(dispatcher.dispatcher.callbacks().len(), 1);

        let replacement = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CallbackToken {
                    handle: target,
                    token: sytui_protocol::CallbackToken::new(2).unwrap_or_else(|_| unreachable!()),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(2).unwrap_or_else(|_| unreachable!()),
                },
            ],
        )
        .unwrap_or_else(|_| unreachable!());
        engine.apply_batch(&replacement).unwrap_or_else(|_| unreachable!());
        dispatcher.prune_targets(&engine);

        assert!(dispatcher.dispatcher.callbacks().is_empty());
        assert!(dispatcher.registrations.is_empty());
        assert!(dispatcher.registration_targets.is_empty());
    }

    #[test]
    fn concurrent_focus_and_removal_preserve_the_actual_current_target() {
        use std::sync::atomic::{AtomicPtr, Ordering};
        use std::sync::{Arc, Barrier};

        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: Output and error pointers refer to local storage, and the
        // owners remain allocated until every worker has returned.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session(runtime, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }
        let mut session_id = 0_u64;
        // SAFETY: The live session and local output/error storage remain
        // valid for this synchronous call.
        assert_eq!(
            unsafe { sytui_session_id(session, &mut session_id, &mut error) },
            SYTUI_STATUS_OK
        );
        let session_id = SessionId::new(session_id).unwrap_or_else(|_| unreachable!());
        let mut receipt = SytuiCommitReceipt::default();
        let scene = observability_batch(session_id);
        // SAFETY: The encoded batch remains borrowed for the synchronous
        // submission and all output pointers are writable locals.
        assert_eq!(
            unsafe {
                sytui_session_submit(
                    session,
                    scene.as_ptr(),
                    u64::try_from(scene.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        let second = add_second_status_batch(session_id);
        // SAFETY: The encoded batch remains borrowed for the synchronous
        // submission and all output pointers are writable locals.
        assert_eq!(
            unsafe {
                sytui_session_submit(
                    session,
                    second.as_ptr(),
                    u64::try_from(second.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        let mut snapshot = SytuiSnapshot::default();
        // SAFETY: The snapshot descriptor and error storage are writable
        // locals, and the session remains live until cleanup below.
        assert_eq!(
            unsafe { sytui_session_dispatch_focus(session, 2, 1, 1, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        // SAFETY: The descriptor was returned by the preceding dispatch.
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        let start = Arc::new(Barrier::new(3));
        let shared_session = Arc::new(AtomicPtr::new(session));
        let (focus_status, removal_status) = std::thread::scope(|scope| {
            let focus_barrier = Arc::clone(&start);
            let focus_session = Arc::clone(&shared_session);
            let focus = scope.spawn(move || {
                let mut snapshot = SytuiSnapshot::default();
                let mut error = SytuiError::default();
                focus_barrier.wait();
                // SAFETY: The owner remains allocated until the enclosing
                // scope joins this worker.
                let status = unsafe {
                    sytui_session_dispatch_focus(
                        focus_session.load(Ordering::Acquire),
                        3,
                        1,
                        1,
                        &mut snapshot,
                        &mut error,
                    )
                };
                if status == SYTUI_STATUS_OK {
                    // SAFETY: The descriptor was returned by this worker's
                    // successful focus dispatch.
                    assert_eq!(
                        unsafe { sytui_snapshot_release(&mut snapshot, &mut error) },
                        SYTUI_STATUS_OK
                    );
                }
                status
            });

            let removal_barrier = Arc::clone(&start);
            let removal_session = Arc::clone(&shared_session);
            let removal = scope.spawn(move || {
                removal_barrier.wait();
                let removal_batch = remove_status_batch(session_id);
                let mut receipt = SytuiCommitReceipt::default();
                let mut error = SytuiError::default();
                // SAFETY: The owner remains allocated until the enclosing
                // scope joins this worker; the batch remains borrowed for
                // this synchronous submission.
                unsafe {
                    sytui_session_submit(
                        removal_session.load(Ordering::Acquire),
                        removal_batch.as_ptr(),
                        u64::try_from(removal_batch.len()).unwrap_or_else(|_| unreachable!()),
                        &mut receipt,
                        &mut error,
                    )
                }
            });

            // Both operations start from the same barrier. Whichever obtains
            // the focus/runtime critical section first must leave node 3
            // focused: removal clears only the deleted node, and focus routes
            // only against the post-removal engine.
            start.wait();
            (
                focus.join().unwrap_or_else(|_| unreachable!()),
                removal.join().unwrap_or_else(|_| unreachable!()),
            )
        });
        assert_eq!(focus_status, SYTUI_STATUS_OK);
        assert_eq!(removal_status, SYTUI_STATUS_OK);

        // SAFETY: The session remains live and output/error storage is local.
        assert_eq!(
            unsafe { sytui_session_snapshot(session, &mut snapshot, &mut error) },
            SYTUI_STATUS_OK
        );
        let bytes = unsafe {
            std::slice::from_raw_parts(snapshot.bytes, usize::try_from(snapshot.len).unwrap())
        };
        let value: serde_json::Value = serde_json::from_slice(bytes).unwrap();
        assert_eq!(value["focus"]["focusedNodeId"], "3");
        assert_eq!(value["semanticSnapshot"]["focusedNodeId"], "3");
        // SAFETY: The descriptor was returned by the preceding snapshot.
        assert_eq!(unsafe { sytui_snapshot_release(&mut snapshot, &mut error) }, SYTUI_STATUS_OK);

        // SAFETY: Both slots contain owners returned by this crate.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }

    #[test]
    fn version_handshake_fails_closed() {
        let mut version = SytuiVersion::default();
        let mut error = SytuiError::default();
        // SAFETY: The output and error pointers reference live local storage.
        let status = unsafe {
            sytui_abi_negotiate(SytuiVersion { major: 1, minor: 0 }, &mut version, &mut error)
        };
        assert_eq!(status, SYTUI_STATUS_INCOMPATIBLE_VERSION);
        assert_eq!(error.code, SYTUI_STATUS_INCOMPATIBLE_VERSION);
        assert_eq!(version, SytuiVersion::default());
    }

    #[test]
    fn cell_frame_width_matches_native_graphemes_before_queueing() {
        let invalid = cell_frame_with_profile(
            1,
            DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
            1,
            1,
            &[(1, 1, b"ab")],
        );
        assert_eq!(validate_cell_frame(&invalid), Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR)));

        let combining = cell_frame_with_profile(
            1,
            DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
            1,
            1,
            &[(1, 1, "a\u{301}".as_bytes())],
        );
        assert_eq!(validate_cell_frame(&combining).map(|header| header.columns), Ok(1));

        let wide = cell_frame_with_profile(
            2,
            DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
            2,
            1,
            &[(1, 2, "界".as_bytes()), (2, 0, b"")],
        );
        assert_eq!(validate_cell_frame(&wide).map(|header| header.columns), Ok(2));

        let cjk_wide = cell_frame_with_profile(
            1,
            CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(),
            2,
            1,
            &[(1, 2, "·".as_bytes()), (2, 0, b"")],
        );
        assert_eq!(validate_cell_frame(&cjk_wide).map(|header| header.columns), Ok(2));

        let mismatched_hash = [b'0'; CELL_FRAME_PROFILE_HASH_BYTES];
        let table_mismatch = cell_frame_with_profile(1, &mismatched_hash, 1, 1, &[(1, 1, b"a")]);
        assert_eq!(
            validate_cell_frame(&table_mismatch),
            Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))
        );

        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: Output and error pointers refer to local storage and owners
        // remain live until the final release calls below.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session_with_size(runtime, 2, 1, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }

        let sentinel = SytuiCommitReceipt {
            accepted: 0xa5,
            woke: 0x5a,
            reserved: 0x1234,
            queued: 0xfeed_beef,
            transaction: 0x0123_4567_89ab_cdef,
        };
        let mut receipt = sentinel;
        // SAFETY: The invalid frame is borrowed only for this synchronous call;
        // output/error are writable local storage and the session is live.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    invalid.as_ptr(),
                    u64::try_from(invalid.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_PROTOCOL_ERROR
        );
        assert_eq!(receipt, sentinel);

        // SAFETY: The combining frame is borrowed only for this synchronous
        // call; output/error are writable local storage and the session is live.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    combining.as_ptr(),
                    u64::try_from(combining.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        assert_eq!(receipt.transaction, 1);

        // SAFETY: The wide frame is borrowed only for this synchronous call;
        // output/error are writable local storage and the session is live.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    wide.as_ptr(),
                    u64::try_from(wide.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        assert_eq!(receipt.transaction, 2);

        let cjk_wide = cell_frame_with_profile(
            3,
            CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(),
            2,
            1,
            &[(1, 2, "·".as_bytes()), (2, 0, b"")],
        );
        let sentinel = receipt;
        // SAFETY: The CJK-wide frame is borrowed only for this synchronous
        // call; output/error are writable local storage and the session is live.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    cjk_wide.as_ptr(),
                    u64::try_from(cjk_wide.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_PROTOCOL_ERROR
        );
        assert_eq!(receipt, sentinel);

        let mut events = SytuiEventDrain::default();
        // SAFETY: The descriptor/error pointers are writable local storage and
        // the session remains live until cleanup below.
        assert_eq!(
            unsafe { sytui_session_drain_events(session, 2, &mut events, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(events.len, 2);
        // SAFETY: The descriptor was returned by the preceding drain and is
        // released exactly once.
        assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);

        // SAFETY: Both slots contain owners returned by this crate.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }

    #[test]
    fn invalid_buffer_and_handle_are_structured() {
        let mut runtime = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: All pointers below refer to local storage or live owners
        // returned by this crate, and the byte pointer is null with a
        // non-zero length only for the validation case under test.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
        }
        let mut session = ptr::null_mut();
        // SAFETY: `runtime` is a live owner and the output/error pointers are
        // writable local storage.
        unsafe {
            assert_eq!(
                sytui_runtime_open_session(runtime, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }

        let mut receipt = SytuiCommitReceipt::default();
        // SAFETY: `session` is live; receipt and error are local storage.
        let status =
            unsafe { sytui_session_submit(session, ptr::null(), 1, &mut receipt, &mut error) };
        assert_eq!(status, SYTUI_STATUS_INVALID_BUFFER);
        assert_eq!(error.code, SYTUI_STATUS_INVALID_BUFFER);
        let sentinel = SytuiCommitReceipt {
            accepted: 0xa5,
            woke: 0x5a,
            reserved: 0x1234,
            queued: 0xfeed_beef,
            transaction: 0x0123_4567_89ab_cdef,
        };
        receipt = sentinel;
        let byte = [0_u8; 1];
        // SAFETY: `session` is live; `byte` has one readable byte, while the
        // oversized length is rejected before any slice is constructed.
        let status = unsafe {
            sytui_session_submit(
                session,
                byte.as_ptr(),
                SYTUI_MAX_BATCH_BYTES + 1,
                &mut receipt,
                &mut error,
            )
        };
        assert_eq!(status, SYTUI_STATUS_INVALID_BUFFER);
        assert_eq!(error.code, SYTUI_STATUS_INVALID_BUFFER);
        assert_eq!(error.expected, SYTUI_MAX_BATCH_BYTES);
        assert_eq!(error.actual, SYTUI_MAX_BATCH_BYTES + 1);
        assert_eq!(receipt, sentinel);
        // SAFETY: `session` is a live owner and `error` is writable storage.
        assert_eq!(unsafe { sytui_session_close(session, &mut error) }, SYTUI_STATUS_OK);
        assert_eq!(
            // SAFETY: `session` remains allocated but is closed; the output
            // and error pointers are writable local storage.
            unsafe { sytui_session_submit(session, ptr::null(), 0, &mut receipt, &mut error) },
            SYTUI_STATUS_INVALID_HANDLE
        );
        // SAFETY: Both slots contain owners returned by this crate.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }

    #[test]
    fn cell_frame_ingestion_is_bounded_monotonic_and_owned() {
        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: Output and error pointers refer to local storage and owners
        // remain live until the final release calls below.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session_with_size(runtime, 1, 1, &mut session, &mut error,),
                SYTUI_STATUS_OK
            );
        }

        let mut receipt = SytuiCommitReceipt::default();
        let zero_frame = cell_frame(0);
        // SAFETY: The zero-ID frame is borrowed only for this call; out/error
        // are writable local storage and the session is live.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    zero_frame.as_ptr(),
                    u64::try_from(zero_frame.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_PROTOCOL_ERROR
        );

        let frame = cell_frame(1);
        // SAFETY: `frame` remains alive for the synchronous call; out/error are
        // writable local storage and session is a live owner.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    frame.as_ptr(),
                    u64::try_from(frame.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        assert_eq!(receipt.accepted, 1);
        assert_eq!(receipt.transaction, 1);

        let sentinel = receipt;
        let duplicate = cell_frame(1);
        // SAFETY: The duplicate frame is borrowed only for this call.
        assert_eq!(
            unsafe {
                sytui_session_submit_cell_frame(
                    session,
                    duplicate.as_ptr(),
                    u64::try_from(duplicate.len()).unwrap_or_else(|_| unreachable!()),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_INVALID_ARGUMENT
        );
        assert_eq!(receipt, sentinel);

        let mut events = SytuiEventDrain::default();
        // SAFETY: The descriptor/error pointers are writable local storage and
        // the session remains live until cleanup below.
        assert_eq!(
            unsafe { sytui_session_drain_events(session, 1, &mut events, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(events.len, 1);
        // SAFETY: The event pointer and length were returned by the preceding
        // drain and remain valid until the matching release below.
        let event = unsafe { &*events.events };
        assert_eq!(event.transaction, 1);
        assert_eq!((event.columns, event.rows), (1, 1));
        // SAFETY: The descriptor was returned by the preceding drain and is
        // released exactly once.
        assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);

        let mut output = SytuiOutput::default();
        // SAFETY: The output/error pointers are writable local storage and the
        // session remains live until cleanup below.
        assert_eq!(
            unsafe { sytui_session_drain_cell_frame(session, &mut output, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(output.transaction, 1);
        assert_eq!(usize::try_from(output.len).unwrap_or_else(|_| unreachable!()), frame.len());
        // SAFETY: The descriptor was returned by the preceding drain and is
        // released exactly once.
        assert_eq!(unsafe { sytui_output_release(&mut output, &mut error) }, SYTUI_STATUS_OK);
        assert!(output.bytes.is_null());

        // SAFETY: Both slots contain owners returned by this crate.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }

    #[test]
    fn oversized_slice_lengths_are_rejected_before_pointer_use() {
        let byte = [0xa5_u8];
        let result = input_bytes(byte.as_ptr(), SYTUI_MAX_BATCH_BYTES + 1);
        assert_eq!(
            result,
            Err(Failure::with_values(
                SYTUI_STATUS_INVALID_BUFFER,
                SYTUI_MAX_BATCH_BYTES,
                SYTUI_MAX_BATCH_BYTES + 1,
            ))
        );
        #[cfg(any(target_pointer_width = "32", target_pointer_width = "64"))]
        {
            let too_large = (isize::MAX as u64).saturating_add(1);
            let result = input_bytes(byte.as_ptr(), too_large);
            assert_eq!(
                result,
                Err(Failure::with_values(
                    SYTUI_STATUS_INVALID_BUFFER,
                    SYTUI_MAX_BATCH_BYTES,
                    too_large,
                ))
            );
        }
        assert_eq!(byte, [0xa5]);
    }

    #[test]
    fn submit_and_release_drains_have_one_owner() {
        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: All output/error pointers reference local storage and owner
        // pointers are used only while live.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session(runtime, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }
        let mut session_id = 0_u64;
        // SAFETY: The session pointer was returned by
        // sytui_runtime_open_session and remains live until the release call
        // at the end of this test; ID storage is a writable local.
        assert_eq!(
            unsafe { sytui_session_id(session, &mut session_id, &mut error) },
            SYTUI_STATUS_OK
        );
        let session_id = SessionId::new(session_id).unwrap_or_else(|_| unreachable!());
        let mut receipt = SytuiCommitReceipt::default();
        let batch = batch(session_id);
        // SAFETY: `session` is live; the encoded batch remains alive for the
        // synchronous call; receipt and error are writable locals.
        assert_eq!(
            unsafe {
                sytui_session_submit(
                    session,
                    batch.as_ptr(),
                    u64::try_from(batch.len()).unwrap_or(0),
                    &mut receipt,
                    &mut error,
                )
            },
            SYTUI_STATUS_OK
        );
        assert_eq!(receipt.accepted, 1);
        let mut events = SytuiEventDrain::default();
        // SAFETY: `session` is live and descriptors/errors are local storage.
        assert_eq!(
            unsafe { sytui_session_drain_events(session, 8, &mut events, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(events.len, 1);
        // SAFETY: The descriptor was returned by the preceding drain and is
        // released exactly once.
        assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);
        assert!(events.events.is_null());
        let mut output = SytuiOutput::default();
        // SAFETY: `session` is live and descriptors/errors are local storage.
        assert_eq!(
            unsafe { sytui_session_drain_output(session, u64::MAX, &mut output, &mut error) },
            SYTUI_STATUS_OK
        );
        assert!(output.len > 0);
        // SAFETY: The descriptor was returned by the preceding drain and is
        // released exactly once.
        assert_eq!(unsafe { sytui_output_release(&mut output, &mut error) }, SYTUI_STATUS_OK);
        assert!(output.bytes.is_null());
        // SAFETY: Both slots contain owners returned by this crate.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }

    #[test]
    fn ffi_contains_panics() {
        let mut error = SytuiError::default();
        let status = ffi(&mut error, || std::panic::panic_any("test panic"));
        assert_eq!(status, SYTUI_STATUS_PANIC);
        assert_eq!(error.code, SYTUI_STATUS_PANIC);
    }

    #[test]
    fn close_failure_and_panic_are_shared_and_retryable() {
        use std::sync::atomic::{AtomicPtr, Ordering};
        use std::sync::{Arc, Barrier};

        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: Output and error pointers refer to local storage, and the
        // owner remains allocated until all close attempts finish.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session(runtime, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }
        // SAFETY: `session` was returned by the preceding open call and
        // remains allocated until the final release below.
        let owner = unsafe { &*session };
        let shared_session = Arc::new(AtomicPtr::new(session));
        let entered = Arc::new(Barrier::new(2));
        let waiter_ready = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let failure = Failure::new(SYTUI_STATUS_INTERNAL_ERROR);
        *owner.close.waiter_hook.lock().unwrap_or_else(|_| unreachable!()) =
            Some(Arc::clone(&waiter_ready));

        let outcomes = std::thread::scope(|scope| {
            let first_session = Arc::clone(&shared_session);
            let first_entered = Arc::clone(&entered);
            let first_release = Arc::clone(&release);
            let first = scope.spawn(move || {
                // SAFETY: The session owner remains allocated until the
                // enclosing test releases it after all workers return.
                let owner = unsafe { &*first_session.load(Ordering::Acquire) };
                close_session_with(owner, || {
                    first_entered.wait();
                    first_release.wait();
                    Err(failure)
                })
            });

            entered.wait();
            let second_session = Arc::clone(&shared_session);
            let second = scope.spawn(move || {
                // SAFETY: The session owner remains allocated until the
                // enclosing test releases it after all workers return.
                let owner = unsafe { &*second_session.load(Ordering::Acquire) };
                close_session_with(owner, || {
                    std::panic::panic_any("a waiter must not start a second close")
                })
            });
            waiter_ready.wait();
            release.wait();
            (
                first.join().unwrap_or_else(|_| unreachable!()),
                second.join().unwrap_or_else(|_| unreachable!()),
            )
        });
        assert_eq!(outcomes.0, Err(failure));
        assert_eq!(outcomes.1, Err(failure));
        let mut session_id = 0_u64;
        // SAFETY: The failed close leaves the live owner available for a
        // retry, and the output/error pointers refer to local storage.
        assert_eq!(
            unsafe { sytui_session_id(session, &mut session_id, &mut error) },
            SYTUI_STATUS_OK
        );

        let panic = close_session_with(owner, || std::panic::panic_any("injected close panic"));
        assert_eq!(panic, Err(Failure::new(SYTUI_STATUS_PANIC)));
        let runtime_state = Arc::clone(&owner.runtime);
        let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = runtime_state.lock().unwrap_or_else(|_| unreachable!());
            std::panic::panic_any("injected runtime lock panic");
        }));
        assert!(poisoned.is_err());
        // SAFETY: The slot contains the owner returned by the open call and
        // remains non-null because the injected close attempts failed.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
        assert!(session.is_null());
    }

    #[test]
    fn concurrent_close_is_idempotent_and_stales_the_session() {
        use std::sync::atomic::{AtomicPtr, Ordering};
        use std::sync::{Arc, Barrier};

        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        // SAFETY: Output and error pointers refer to local storage, and the
        // runtime/session pointers remain allocated until all workers finish.
        unsafe {
            assert_eq!(
                sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
                SYTUI_STATUS_OK
            );
            assert_eq!(
                sytui_runtime_open_session(runtime, &mut session, &mut error),
                SYTUI_STATUS_OK
            );
        }

        let shared_session = Arc::new(AtomicPtr::new(session));
        let barrier = Arc::new(Barrier::new(9));
        let statuses = std::thread::scope(|scope| {
            #[expect(
                clippy::needless_collect,
                reason = "Workers must be retained until the main thread releases the start barrier."
            )]
            let workers = (0..8)
                .map(|_| {
                    let barrier = Arc::clone(&barrier);
                    let shared_session = Arc::clone(&shared_session);
                    scope.spawn(move || {
                        barrier.wait();
                        let mut error = SytuiError::default();
                        // SAFETY: The session owner remains allocated until
                        // this worker and every sibling have returned. The
                        // close operation is designed to be idempotent.
                        unsafe {
                            sytui_session_close(shared_session.load(Ordering::Acquire), &mut error)
                        }
                    })
                })
                .collect::<Vec<_>>();
            barrier.wait();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap_or_else(|_| unreachable!()))
                .collect::<Vec<_>>()
        });
        assert!(statuses.iter().all(|status| *status == SYTUI_STATUS_OK));

        let mut session_id = 0_u64;
        // SAFETY: The session owner is still allocated, but close has made its
        // runtime handle stale.
        assert_eq!(
            unsafe { sytui_session_id(session, &mut session_id, &mut error) },
            SYTUI_STATUS_INVALID_HANDLE
        );
        // SAFETY: The slot contains the owner returned by the open call.
        unsafe {
            assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
            assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
        }
    }
}
