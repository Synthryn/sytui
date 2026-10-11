use super::common::*;
use super::*;

fn open_runtime_session(
    columns: u16,
    rows: u16,
) -> (*mut SytuiRuntime, *mut SytuiSession, SytuiError) {
    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage; returned owners
    // remain live until the caller releases them.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(
            sytui_runtime_open_session_with_size(runtime, columns, rows, &mut session, &mut error),
            SYTUI_STATUS_OK
        );
    }
    (runtime, session, error)
}

fn submit_cell_frame(
    session: *mut SytuiSession,
    frame: &[u8],
    receipt: &mut SytuiCommitReceipt,
    error: &mut SytuiError,
) -> SytuiStatus {
    // SAFETY: `frame` remains borrowed for this synchronous call, and output
    // and error pointers refer to writable local storage.
    unsafe {
        sytui_session_submit_cell_frame(
            session,
            frame.as_ptr(),
            u64::try_from(frame.len()).unwrap_or_else(|_| unreachable!()),
            receipt,
            error,
        )
    }
}

fn release_runtime_session(
    runtime: &mut *mut SytuiRuntime,
    session: &mut *mut SytuiSession,
    error: &mut SytuiError,
) {
    // SAFETY: Both slots contain owners returned by this crate.
    unsafe {
        assert_eq!(sytui_session_release(session, error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(runtime, error), SYTUI_STATUS_OK);
    }
}

fn width_validation_frames() -> (Vec<u8>, Vec<u8>, Vec<u8>) {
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

    (invalid, combining, wide)
}

#[test]
fn cell_frame_width_matches_native_graphemes_before_queueing() {
    let (invalid, combining, wide) = width_validation_frames();
    let (mut runtime, mut session, mut error) = open_runtime_session(2, 1);
    let sentinel = SytuiCommitReceipt {
        accepted: 0xa5,
        woke: 0x5a,
        reserved: 0x1234,
        queued: 0xfeed_beef,
        transaction: 0x0123_4567_89ab_cdef,
    };
    let mut receipt = sentinel;
    assert_eq!(
        submit_cell_frame(session, &invalid, &mut receipt, &mut error),
        SYTUI_STATUS_PROTOCOL_ERROR
    );
    assert_eq!(receipt, sentinel);

    assert_eq!(submit_cell_frame(session, &combining, &mut receipt, &mut error), SYTUI_STATUS_OK);
    assert_eq!(receipt.transaction, 1);
    assert_eq!(submit_cell_frame(session, &wide, &mut receipt, &mut error), SYTUI_STATUS_OK);
    assert_eq!(receipt.transaction, 2);

    let cjk_wide = cell_frame_with_profile(
        3,
        CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(),
        2,
        1,
        &[(1, 2, "·".as_bytes()), (2, 0, b"")],
    );
    let sentinel = receipt;
    assert_eq!(
        submit_cell_frame(session, &cjk_wide, &mut receipt, &mut error),
        SYTUI_STATUS_PROTOCOL_ERROR
    );
    assert_eq!(receipt, sentinel);

    let mut events = SytuiEventDrain::default();
    // SAFETY: The descriptor/error pointers are writable local storage and the
    // session remains live until cleanup below.
    assert_eq!(
        unsafe { sytui_session_drain_events(session, 2, &mut events, &mut error) },
        SYTUI_STATUS_OK
    );
    assert_eq!(events.len, 2);
    // SAFETY: The descriptor was returned by the preceding drain and is
    // released exactly once.
    assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);
    release_runtime_session(&mut runtime, &mut session, &mut error);
}

#[test]
fn cell_frame_rejects_wide_head_before_continuation() {
    let frame = cell_frame_with_profile(
        2,
        DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
        4,
        1,
        &[(1, 2, "界".as_bytes()), (1, 2, "界".as_bytes()), (2, 0, b""), (0, 1, b" ")],
    );
    assert_rejected_cell_frame_preserves_receipt_and_transaction(&frame);
}

#[test]
fn cell_frame_rejects_narrow_head_before_continuation() {
    let frame = cell_frame_with_profile(
        2,
        DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
        3,
        1,
        &[(1, 2, "界".as_bytes()), (1, 1, b"a"), (2, 0, b"")],
    );
    assert_rejected_cell_frame_preserves_receipt_and_transaction(&frame);
}

#[test]
fn cell_frame_rejects_missing_continuation_at_row_boundary() {
    let frame = cell_frame_with_profile(
        2,
        DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
        2,
        2,
        &[(1, 2, "界".as_bytes()), (1, 1, b"a"), (0, 1, b" "), (0, 1, b" ")],
    );
    assert_rejected_cell_frame_preserves_receipt_and_transaction(&frame);
}

fn assert_rejected_cell_frame_preserves_receipt_and_transaction(frame: &[u8]) {
    let (mut runtime, mut session, mut error) = open_runtime_session(4, 2);
    let mut receipt = SytuiCommitReceipt::default();
    let first_frame = cell_frame(1);
    assert_eq!(submit_cell_frame(session, &first_frame, &mut receipt, &mut error), SYTUI_STATUS_OK);
    let prior_receipt = receipt;

    assert_eq!(
        submit_cell_frame(session, frame, &mut receipt, &mut error),
        SYTUI_STATUS_PROTOCOL_ERROR
    );
    assert_eq!(receipt, prior_receipt);

    let next_frame = cell_frame(2);
    assert_eq!(submit_cell_frame(session, &next_frame, &mut receipt, &mut error), SYTUI_STATUS_OK);
    assert_eq!(receipt.transaction, 2);

    let mut events = SytuiEventDrain::default();
    // SAFETY: The descriptor/error pointers are writable local storage and the
    // session remains live until cleanup below.
    assert_eq!(
        unsafe { sytui_session_drain_events(session, 4, &mut events, &mut error) },
        SYTUI_STATUS_OK
    );
    assert_eq!(events.len, 2);
    // SAFETY: The descriptor was returned by the preceding drain and is
    // released exactly once.
    assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);

    release_runtime_session(&mut runtime, &mut session, &mut error);
}

#[test]
fn cell_frame_profile_widths_match_ratatui_capture_fixtures() {
    let cases = [
        ("·", 1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), true),
        ("·", 2, CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(), true),
        ("·", 2, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), false),
        ("·", 1, CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(), false),
        ("\u{10efd}", 1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), true),
        ("\u{10efd}", 1, CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(), true),
        ("\u{10efd}", 2, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), false),
        ("\u{10efd}", 2, CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(), false),
    ];

    for (text, width, profile, accepted) in cases {
        let (columns, cells) = if width == 2 {
            (2, vec![(1, width, text.as_bytes()), (2, 0, b"")])
        } else {
            (1, vec![(1, width, text.as_bytes())])
        };
        let frame = cell_frame_with_profile(1, profile, columns, 1, &cells);
        if accepted {
            assert_eq!(
                validate_cell_frame(&frame).map(|header| header.columns),
                Ok(columns),
                "{text:?}, width {width}"
            );
        } else {
            assert_eq!(
                validate_cell_frame(&frame),
                Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR)),
                "{text:?}, width {width}"
            );
        }
    }
}

#[test]
fn cell_frame_grapheme_validation_keeps_unicode_rejections() {
    let cases = [
        ("a", 1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), true),
        ("a\u{301}", 1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), true),
        ("\u{301}", 1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), true),
        ("ab", 1, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), false),
        ("·", 2, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), false),
        ("·", 2, CJK_WIDE_UNICODE_PROFILE.hash.as_bytes(), true),
        ("👩\u{200d}💻", 2, DEFAULT_UNICODE_PROFILE.hash.as_bytes(), true),
    ];

    for (text, width, profile, accepted) in cases {
        let (columns, cells) = if width == 2 {
            (2, vec![(1, width, text.as_bytes()), (2, 0, b"")])
        } else {
            (1, vec![(1, width, text.as_bytes())])
        };
        let frame = cell_frame_with_profile(1, profile, columns, 1, &cells);
        assert_eq!(validate_cell_frame(&frame).is_ok(), accepted, "{text:?}");
    }

    for text in [
        "\u{061c}", "\u{200e}", "\u{200f}", "\u{202a}", "\u{202e}", "\u{2066}", "\u{2069}",
        "\u{2028}", "\u{2029}",
    ] {
        let frame = cell_frame_with_profile(
            1,
            DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
            1,
            1,
            &[(1, 1, text.as_bytes())],
        );
        assert_eq!(validate_cell_frame(&frame), Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR)));
    }

    for text in [&[0xff][..], b"\t"] {
        let frame = cell_frame_with_profile(
            1,
            DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
            1,
            1,
            &[(1, 1, text)],
        );
        assert_eq!(validate_cell_frame(&frame), Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR)));
    }
}

#[test]
fn cell_frame_ingestion_is_bounded_monotonic_and_owned() {
    let (mut runtime, mut session, mut error) = open_runtime_session(1, 1);
    let mut receipt = SytuiCommitReceipt::default();
    let zero_frame = cell_frame(0);
    // SAFETY: The zero-ID frame is borrowed only for this call; out/error are
    // writable local storage and the session is live.
    assert_eq!(
        submit_cell_frame(session, &zero_frame, &mut receipt, &mut error),
        SYTUI_STATUS_PROTOCOL_ERROR
    );

    let mut frame = cell_frame(1);
    let expected_frame = frame.clone();
    assert_eq!(submit_cell_frame(session, &frame, &mut receipt, &mut error), SYTUI_STATUS_OK);
    assert_eq!(receipt.accepted, 1);
    assert_eq!(receipt.transaction, 1);
    frame.fill(0xff);

    let sentinel = receipt;
    let duplicate = cell_frame(1);
    // SAFETY: The duplicate frame is borrowed only for this call.
    assert_eq!(
        submit_cell_frame(session, &duplicate, &mut receipt, &mut error),
        SYTUI_STATUS_INVALID_ARGUMENT
    );
    assert_eq!(receipt, sentinel);

    let mut events = SytuiEventDrain::default();
    // SAFETY: The descriptor/error pointers are writable local storage and the
    // session remains live until cleanup below.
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
    assert!(!output.bytes.is_null());
    // SAFETY: The returned output pointer and length remain valid until release.
    assert_eq!(
        unsafe { std::slice::from_raw_parts(output.bytes, expected_frame.len()) },
        expected_frame
    );
    // SAFETY: The descriptor was returned by the preceding drain and is
    // released exactly once.
    assert_eq!(unsafe { sytui_output_release(&mut output, &mut error) }, SYTUI_STATUS_OK);
    assert!(output.bytes.is_null());

    release_runtime_session(&mut runtime, &mut session, &mut error);
}
