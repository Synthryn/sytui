//! Narrow, panic-contained C ABI for the framework-neutral SyTUI runtime.
//!
//! The C boundary owns only opaque runtime/session allocations and drain
//! buffers. Scene semantics remain in [`sytui_engine`], and callers submit the
//! revisioned protocol bytes already used by the other native boundaries.

#![allow(unsafe_code, reason = "Raw pointers are the required C ABI boundary.")]

use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    ptr, slice,
    sync::atomic::{AtomicBool, Ordering},
    sync::{Arc, Mutex},
};

use sytui_engine::{Runtime, RuntimeError, RuntimeEvent, RuntimeSessionOptions, SessionHandle};

/// Current major revision of the C ABI.
pub const SYTUI_C_ABI_MAJOR: u16 = 0;
/// Current minor revision of the C ABI.
pub const SYTUI_C_ABI_MINOR: u16 = 1;
/// Current C ABI revision advertised during handshake.
pub const SYTUI_C_ABI_VERSION: SytuiVersion =
    SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: SYTUI_C_ABI_MINOR };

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

/// Fixed-width ABI version. Minor revisions are backward-compatible.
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
    closed: AtomicBool,
}

#[derive(Clone, Copy, Debug)]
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

fn checked_usize(value: u64) -> Result<usize, Failure> {
    usize::try_from(value)
        .map_err(|_| Failure::with_values(SYTUI_STATUS_INVALID_ARGUMENT, usize::MAX as u64, value))
}

fn input_bytes(pointer: *const u8, length: u64) -> Result<&'static [u8], Failure> {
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
    requested.major == SYTUI_C_ABI_MAJOR && requested.minor <= SYTUI_C_ABI_MINOR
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

fn close_session(session: &SytuiSession) -> Result<(), Failure> {
    if session.closed.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    let mut runtime = lock_runtime(&session.runtime)?;
    runtime.close_session(session.handle).map_err(|error| map_runtime_error(&error))?;
    runtime.close_domain(session.handle.domain()).map_err(|error| map_runtime_error(&error))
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_abi_version(out: *mut SytuiVersion, error: *mut SytuiError) -> SytuiStatus {
    ffi(error, || {
        *output_slot(out)? = SYTUI_C_ABI_VERSION;
        Ok(())
    })
}

/// Check whether a requested ABI revision can be consumed.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_abi_negotiate(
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_status_message(status: SytuiStatus) -> *const std::ffi::c_char {
    status_text(status).as_ptr().cast()
}

/// Create one runtime owner using the current ABI revision.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_runtime_create(
    out: *mut *mut SytuiRuntime,
    error: *mut SytuiError,
) -> SytuiStatus {
    sytui_runtime_create_with_version(SYTUI_C_ABI_VERSION, out, error)
}

/// Create one runtime owner after validating a requested ABI revision.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_runtime_create_with_version(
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_runtime_release(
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_runtime_open_session(
    runtime: *mut SytuiRuntime,
    out: *mut *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    sytui_runtime_open_session_with_size(runtime, 80, 24, out, error)
}

/// Open one session owner with a fixed-width cell viewport.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_runtime_open_session_with_size(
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
            closed: AtomicBool::new(false),
        }));
        Ok(())
    })
}

/// Close a session while retaining its owner for a later release call.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_session_close(
    session: *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || close_session(session_ref(session)?))
}

/// Release a session owner and set the caller's slot to null.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_session_release(
    session: *mut *mut SytuiSession,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let slot = output_slot(session)?;
        let pointer = *slot;
        if pointer.is_null() {
            return Ok(());
        }
        *slot = ptr::null_mut();
        // SAFETY: The pointer was returned by Box::into_raw and is consumed
        // exactly once because the caller's slot is nulled first.
        let owner = unsafe { Box::from_raw(pointer) };
        close_session(&owner)
    })
}

/// Submit one encoded protocol mutation batch synchronously.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_session_submit(
    session: *mut SytuiSession,
    batch: *const u8,
    batch_len: u64,
    out: *mut SytuiCommitReceipt,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiCommitReceipt::default();
        let session = session_ref(session)?;
        if session.closed.load(Ordering::Acquire) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
        }
        let batch = input_bytes(batch, batch_len)?;
        let mut runtime = lock_runtime(&session.runtime)?;
        let receipt = runtime
            .submit_bytes(session.handle, batch)
            .map_err(|error| map_runtime_error(&error))?;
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

/// Drain up to `maximum` completed events in submission order.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_session_drain_events(
    session: *mut SytuiSession,
    maximum: u32,
    out: *mut SytuiEventDrain,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiEventDrain::default();
        let session = session_ref(session)?;
        if session.closed.load(Ordering::Acquire) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
        }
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_event_drain_release(
    drain: *mut SytuiEventDrain,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let drain = output_slot(drain)?;
        let pointer = drain.events;
        let length = checked_usize(u64::from(drain.len))?;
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_session_drain_output(
    session: *mut SytuiSession,
    maximum: u64,
    out: *mut SytuiOutput,
    error: *mut SytuiError,
) -> SytuiStatus {
    ffi(error, || {
        let out = output_slot(out)?;
        *out = SytuiOutput::default();
        let session = session_ref(session)?;
        if session.closed.load(Ordering::Acquire) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
        }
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
#[unsafe(no_mangle)]
pub extern "C" fn sytui_output_release(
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

/// Reset an error descriptor to its success value.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_error_clear(error: *mut SytuiError) -> SytuiStatus {
    if error.is_null() {
        return SYTUI_STATUS_INVALID_ARGUMENT;
    }
    clear_error(error);
    SYTUI_STATUS_OK
}

/// Return the static status message for a status code.
#[unsafe(no_mangle)]
pub extern "C" fn sytui_status_message_bytes(status: SytuiStatus, length: *mut u32) -> *const u8 {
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
    use super::*;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, SessionId, TransactionId,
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

    #[test]
    fn c_layout_is_fixed_width() {
        assert_eq!(std::mem::size_of::<SytuiVersion>(), 4);
        assert_eq!(std::mem::size_of::<SytuiError>(), 32);
        assert_eq!(std::mem::size_of::<SytuiCommitReceipt>(), 16);
        assert_eq!(std::mem::size_of::<SytuiEvent>(), 40);
        assert_eq!(std::mem::size_of::<SytuiEventDrain>(), 16);
        assert_eq!(std::mem::size_of::<SytuiOutput>(), 40);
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
    fn version_handshake_fails_closed() {
        let mut version = SytuiVersion::default();
        let mut error = SytuiError::default();
        let status =
            sytui_abi_negotiate(SytuiVersion { major: 1, minor: 0 }, &mut version, &mut error);
        assert_eq!(status, SYTUI_STATUS_INCOMPATIBLE_VERSION);
        assert_eq!(error.code, SYTUI_STATUS_INCOMPATIBLE_VERSION);
        assert_eq!(version, SytuiVersion::default());
    }

    #[test]
    fn invalid_buffer_and_handle_are_structured() {
        let mut runtime = ptr::null_mut();
        let mut error = SytuiError::default();
        assert_eq!(sytui_runtime_create(&mut runtime, &mut error), SYTUI_STATUS_OK);
        let mut session = ptr::null_mut();
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);

        let mut receipt = SytuiCommitReceipt::default();
        let status = sytui_session_submit(session, ptr::null(), 1, &mut receipt, &mut error);
        assert_eq!(status, SYTUI_STATUS_INVALID_BUFFER);
        assert_eq!(error.code, SYTUI_STATUS_INVALID_BUFFER);
        assert_eq!(sytui_session_close(session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(
            sytui_session_submit(session, ptr::null(), 0, &mut receipt, &mut error),
            SYTUI_STATUS_INVALID_HANDLE
        );
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }

    #[test]
    fn submit_and_release_drains_have_one_owner() {
        let mut runtime = ptr::null_mut();
        let mut session = ptr::null_mut();
        let mut error = SytuiError::default();
        assert_eq!(sytui_runtime_create(&mut runtime, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
        // SAFETY: The session pointer was returned by sytui_runtime_open_session
        // and remains live until the release call at the end of this test.
        let session_id = unsafe { (*session).handle.session_id() };
        let mut receipt = SytuiCommitReceipt::default();
        assert_eq!(
            sytui_session_submit(
                session,
                batch(session_id).as_ptr(),
                u64::try_from(batch(session_id).len()).unwrap_or(0),
                &mut receipt,
                &mut error,
            ),
            SYTUI_STATUS_OK
        );
        assert_eq!(receipt.accepted, 1);
        let mut events = SytuiEventDrain::default();
        assert_eq!(
            sytui_session_drain_events(session, 8, &mut events, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(events.len, 1);
        assert_eq!(sytui_event_drain_release(&mut events, &mut error), SYTUI_STATUS_OK);
        assert!(events.events.is_null());
        let mut output = SytuiOutput::default();
        assert_eq!(
            sytui_session_drain_output(session, u64::MAX, &mut output, &mut error),
            SYTUI_STATUS_OK
        );
        assert!(output.len > 0);
        assert_eq!(sytui_output_release(&mut output, &mut error), SYTUI_STATUS_OK);
        assert!(output.bytes.is_null());
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }

    #[test]
    fn ffi_contains_panics() {
        let mut error = SytuiError::default();
        let status = ffi(&mut error, || std::panic::panic_any("test panic"));
        assert_eq!(status, SYTUI_STATUS_PANIC);
        assert_eq!(error.code, SYTUI_STATUS_PANIC);
    }
}
