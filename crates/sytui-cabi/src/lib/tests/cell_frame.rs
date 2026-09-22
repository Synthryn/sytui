use super::common::*;
use super::*;

#[test]
fn cell_frame_width_matches_native_graphemes_before_queueing() {
    let invalid =
        cell_frame_with_profile(1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), 1, 1, &[(1, 1, b"ab")]);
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
