use std::ptr;

use sytui_engine::RuntimeEvent;

use crate::{
    Failure, SYTUI_STATUS_INTERNAL_ERROR, SYTUI_STATUS_INVALID_ARGUMENT, SYTUI_STATUS_OK,
    SytuiError, SytuiEvent, SytuiEventDrain, SytuiOutput, SytuiSession, SytuiSnapshot, SytuiStatus,
    checked_usize, clear_error, ffi, lock_runtime, map_runtime_error, output_slot, session_is_open,
    session_ref, status_text,
};

pub(crate) fn event_value(event: &RuntimeEvent) -> Result<SytuiEvent, Failure> {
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        out.write(SytuiEventDrain::default());
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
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
        out.write(SytuiEventDrain { events: pointer, len: length });
        Ok(())
    })
}

/// Release one event drain allocation and clear its descriptor.
///
/// # Safety
/// `drain` must point to writable, initialized descriptor storage. If its
/// event pointer is non-null and its length is nonzero, both must be unchanged
/// from a descriptor returned by this crate, and its allocation must not have
/// been released already. A null/nonzero or non-null/zero pair is rejected
/// without accessing the event allocation or modifying the descriptor.
/// `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_event_drain_release(
    drain: *mut SytuiEventDrain,
    error: *mut SytuiError,
) -> SytuiStatus {
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires this initialized descriptor to remain writable.
        let drain = unsafe { output_slot(drain)?.assume_init_mut() };
        let pointer = drain.events;
        if pointer.is_null() != (drain.len == 0) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        out.write(SytuiOutput::default());
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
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
        out.write(SytuiOutput { bytes: pointer, len: length, transaction, offset, total });
        Ok(())
    })
}

/// Release one output allocation and clear its descriptor.
///
/// # Safety
/// `output` must point to writable, initialized descriptor storage. If its
/// byte pointer is non-null and its length is nonzero, both must be unchanged
/// from a descriptor returned by this crate, and its allocation must not have
/// been released already. A null/nonzero or non-null/zero pair is rejected
/// without accessing the byte allocation or modifying the descriptor.
/// `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_output_release(
    output: *mut SytuiOutput,
    error: *mut SytuiError,
) -> SytuiStatus {
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires this initialized descriptor to remain writable.
        let output = unsafe { output_slot(output)?.assume_init_mut() };
        let pointer = output.bytes;
        if pointer.is_null() != (output.len == 0) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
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
/// `snapshot` must point to writable, initialized descriptor storage. If its
/// byte pointer is non-null and its length is nonzero, both must be unchanged
/// from a descriptor returned by this crate, and its allocation must not have
/// been released already. A null/nonzero or non-null/zero pair is rejected
/// without accessing the byte allocation or modifying the descriptor.
/// `error`, when non-null, must point to writable storage for one
/// [`SytuiError`]. Both pointers must remain valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sytui_snapshot_release(
    snapshot: *mut SytuiSnapshot,
    error: *mut SytuiError,
) -> SytuiStatus {
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires this initialized descriptor to remain writable.
        let snapshot = unsafe { output_slot(snapshot)?.assume_init_mut() };
        let pointer = snapshot.bytes;
        if pointer.is_null() != (snapshot.len == 0) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
        let length = checked_usize(snapshot.len)?;
        snapshot.bytes = ptr::null_mut();
        snapshot.len = 0;
        if pointer.is_null() {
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
    // SAFETY: The function contract requires writable storage for one error.
    let Some(error) = (unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() })
    else {
        return SYTUI_STATUS_INVALID_ARGUMENT;
    };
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
    // SAFETY: The contract requires writable storage for one u32.
    let Ok(length) = (unsafe { output_slot(length) }) else { return ptr::null() };
    let message = status_text(status);
    length.write(u32::try_from(message.len().saturating_sub(1)).unwrap_or(u32::MAX));
    message.as_ptr()
}
