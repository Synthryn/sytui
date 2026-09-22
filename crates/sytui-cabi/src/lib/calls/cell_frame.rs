use crate::{
    Failure, SYTUI_STATUS_INTERNAL_ERROR, SYTUI_STATUS_PROTOCOL_ERROR, SytuiCommitReceipt,
    SytuiError, SytuiOutput, SytuiSession, SytuiStatus, ffi, input_bytes, lock_runtime,
    map_runtime_error, output_slot, session_is_open, session_ref, validate_cell_frame,
};
use sytui_protocol::TransactionId;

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
/// `frame_len` readable bytes that remain unchanged and do not overlap `out`
/// during this synchronous call.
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
    // SAFETY: This function's contract requires every non-null error pointer to
    // be writable for the duration of the call.
    let error = unsafe { error.cast::<std::mem::MaybeUninit<SytuiError>>().as_mut() };
    ffi(error, || {
        // SAFETY: The contract requires writable output storage.
        let out = unsafe { output_slot(out)? };
        // SAFETY: The contract requires a live session owner for this call.
        let session = unsafe { session_ref(session)? };
        session_is_open(session)?;
        // SAFETY: The contract requires the frame bytes to remain readable and unchanged.
        let frame = unsafe { input_bytes(frame, frame_len)? };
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

/// Drain one queued external cell frame.
///
/// The returned bytes use the `SYTC` batch format and are Rust-owned until
/// [`sytui_output_release`](crate::sytui_output_release) is called. Draining
/// does not reset the monotonic frame transaction guard, so an old frame cannot
/// be replayed after it has been consumed.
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
        out.write(SytuiOutput {
            bytes: pointer,
            len: length,
            transaction,
            offset: 0,
            total: length,
        });
        Ok(())
    })
}
