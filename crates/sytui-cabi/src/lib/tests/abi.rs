use super::*;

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
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }

    let mut receipt = SytuiCommitReceipt::default();
    // SAFETY: `session` is live; receipt and error are local storage.
    let status = unsafe { sytui_session_submit(session, ptr::null(), 1, &mut receipt, &mut error) };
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
fn output_slot_initializes_uninitialized_c_storage() {
    let mut storage = std::mem::MaybeUninit::<u32>::uninit();
    // SAFETY: `storage` provides aligned, exclusive writable memory for the
    // full lifetime of the returned output slot.
    let slot = unsafe { output_slot(storage.as_mut_ptr()) };
    assert!(slot.is_ok());
    if let Ok(slot) = slot {
        slot.write(42);
    }
    // SAFETY: The output slot above initialized the value before it is read.
    assert_eq!(unsafe { storage.assume_init() }, 42);
}

#[test]
fn oversized_slice_lengths_are_rejected_before_pointer_use() {
    let byte = [0xa5_u8];
    // SAFETY: The oversized length is rejected before the pointer is read.
    let result = unsafe { input_bytes(byte.as_ptr(), SYTUI_MAX_BATCH_BYTES + 1) };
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
        // SAFETY: The oversized length is rejected before the pointer is read.
        let result = unsafe { input_bytes(byte.as_ptr(), too_large) };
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
