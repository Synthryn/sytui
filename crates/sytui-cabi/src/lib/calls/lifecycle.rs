use crate::{
    DispatcherState, Failure, ObservationState, SYTUI_C_ABI_VERSION, SYTUI_STATUS_INVALID_ARGUMENT,
    SytuiError, SytuiRuntime, SytuiSession, SytuiStatus, SytuiVersion, check_version,
    close_session, ffi, lock_runtime, map_runtime_error, output_slot, runtime_ref, session_is_open,
    session_ref, status_text,
};
use std::{
    ptr,
    sync::{Arc, Mutex},
};

use sytui_engine::{Runtime, RuntimeSessionOptions};

use crate::handles::CloseGate;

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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The function contract requires writable output storage.
        unsafe { output_slot(out)? }.write(SYTUI_C_ABI_VERSION);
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        check_version(requested)?;
        // SAFETY: The function contract requires writable output storage.
        unsafe { output_slot(out)? }.write(SYTUI_C_ABI_VERSION);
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        check_version(requested)?;
        // SAFETY: The contract requires `out` to contain a null or released owner slot.
        let out = unsafe { output_slot(out)?.assume_init_mut() };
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires a valid, initialized owner pointer slot.
        let slot = unsafe { output_slot(runtime)?.assume_init_mut() };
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        if columns == 0 || rows == 0 {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        // SAFETY: The contract requires a live runtime owner for this call.
        let runtime = unsafe { runtime_ref(runtime)? };
        // SAFETY: The contract requires `out` to contain a null or released owner slot.
        let out = unsafe { output_slot(out)?.assume_init_mut() };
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
        session_is_open(session)?;
        let runtime = lock_runtime(&session.runtime)?;
        let id = runtime.session_id(session.handle).map_err(|error| map_runtime_error(&error))?;
        out.write(id.get());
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires a live session handle for this call.
        close_session(unsafe { session_ref(session)? })
    })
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires a valid, initialized owner pointer slot.
        let slot = unsafe { output_slot(session)?.assume_init_mut() };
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
