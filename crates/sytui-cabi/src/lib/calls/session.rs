use crate::{
    Failure, SYTUI_STATUS_INTERNAL_ERROR, SYTUI_STATUS_INVALID_ARGUMENT, SytuiCommitReceipt,
    SytuiError, SytuiSession, SytuiSnapshot, SytuiStatus, authority_snapshot, dispatch_focus,
    dispatch_key, ffi, input_bytes, lock_runtime, map_runtime_error, output_slot, session_is_open,
    session_ref, snapshot_bytes, validate_focus_target,
};
/// Submit one encoded protocol mutation batch synchronously.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `batch` must be
/// null only when `batch_len` is zero, otherwise it must point to at least
/// `batch_len` readable bytes that remain unchanged and do not overlap `out`
/// during this synchronous call.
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
        session_is_open(session)?;
        // SAFETY: The contract requires the batch bytes to remain readable and unchanged.
        let batch = unsafe { input_bytes(batch, batch_len)? };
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
        out.write(SytuiCommitReceipt {
            accepted: u8::from(receipt.accepted),
            woke: u8::from(receipt.woke),
            reserved: 0,
            queued: u32::try_from(receipt.queued)
                .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?,
            transaction: receipt.transaction.get(),
        });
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        out.write(SytuiSnapshot::default());
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
        session_is_open(session)?;
        let focused =
            session.focus.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let runtime = lock_runtime(&session.runtime)?;
        let observations = session
            .observations
            .lock()
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?
            .clone();
        out.write(snapshot_bytes(&authority_snapshot(
            &runtime,
            session.handle,
            *focused,
            &observations,
        )?)?);
        Ok(())
    })
}

/// Route one bounded UTF-8 key through the Rust semantic dispatcher and return
/// the resulting authority snapshot.
///
/// # Safety
/// `session` must be a live pointer returned by this crate. `key` must be null
/// only when `key_len` is zero, otherwise it must point to at least `key_len`
/// readable bytes that remain unchanged and do not overlap `out` during this
/// synchronous call. `out` must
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        out.write(SytuiSnapshot::default());
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
        session_is_open(session)?;
        // SAFETY: The contract requires the key bytes to remain readable and unchanged.
        let key = unsafe { input_bytes(key, key_len)? };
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
        out.write(snapshot_bytes(&authority_snapshot(
            &runtime,
            session.handle,
            *focused_guard,
            &observations,
        )?)?);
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        out.write(SytuiSnapshot::default());
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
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
        out.write(snapshot_bytes(&authority_snapshot(
            &runtime,
            session.handle,
            *current,
            &observations,
        )?)?);
        Ok(())
    })
}
