use super::*;

#[test]
fn failed_output_cleanup_remains_retryable_and_visible() {
    let mut io = FakeTerminalIo::default();
    io.fail_write(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.set_synchronized_output(true).expect_err("first write fails");
    session.set_synchronized_output(true).expect("retry sync output");
    session.io_mut_for_test().fail_write(TerminalIoError::Failed);
    let error = session.restore().expect_err("cleanup failure is visible");
    assert_eq!(error.output(), Some(TerminalIoError::Failed));
    assert!(error.remaining().synchronized_output);
    session.restore().expect("cleanup retries");
}

#[test]
fn partial_synchronized_output_write_retains_cleanup_ownership() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(3));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session
        .set_synchronized_output(true)
        .expect_err("partial synchronized-output write is visible");
    assert!(session.restore_intent().synchronized_output);
    session.restore().expect("partial control write is cleaned up");
    assert_eq!(
        session.io().output(),
        b"\x1b[?\x18\x1b[?2026l",
        "a partial control sequence must be followed by its cleanup"
    );
}

#[test]
fn failed_synchronized_output_write_retries_cleanup_even_without_accepted_bytes() {
    let mut io = FakeTerminalIo::default();
    io.fail_write(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session
        .set_synchronized_output(true)
        .expect_err("synchronized-output write failure is visible");
    assert!(session.restore_intent().synchronized_output);
    session.restore().expect("retry flag requests safe cleanup");
    assert_eq!(session.io().output(), b"\x1b[?2026l");
}

#[test]
fn partial_cursor_write_retains_cleanup_ownership() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(2));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.set_cursor_visible(false).expect_err("partial cursor write is visible");
    assert!(session.restore_intent().cursor_hidden);
    session.restore().expect("partial control write is cleaned up");
    assert_eq!(
        session.io().output(),
        b"\x1b[\x18\x1b[?25h",
        "a partial control sequence must be followed by its cleanup"
    );
}

#[test]
fn failed_cursor_write_retries_cleanup_even_without_accepted_bytes() {
    let mut io = FakeTerminalIo::default();
    io.fail_write(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.set_cursor_visible(false).expect_err("cursor write failure is visible");
    assert!(session.restore_intent().cursor_hidden);
    session.restore().expect("retry flag requests safe cleanup");
    assert_eq!(session.io().output(), b"\x1b[?25h");
}

#[test]
fn output_control_flush_failure_keeps_sync_and_cursor_cleanup_owned() {
    let mut io = FakeTerminalIo::default();
    io.fail_flush(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.set_synchronized_output(true).expect_err("sync control flush failure is visible");
    assert!(session.restore_intent().synchronized_output);
    session.set_synchronized_output(true).expect("sync control retries");
    session.set_cursor_visible(false).expect("cursor hides");
    session.io_mut_for_test().fail_flush(TerminalIoError::Failed);
    session.set_cursor_visible(true).expect_err("cursor control flush failure is visible");
    assert!(session.restore_intent().cursor_hidden);

    session.restore().expect("output controls restore");
    assert_eq!(session.restore_intent(), crate::RestoreIntent::default());
    assert_eq!(
        session.io().output(),
        b"\x1b[?2026h\x1b[?2026h\x1b[?25l\x1b[?25h\x1b[?2026l\x1b[?25h"
    );
}

#[test]
fn interrupted_frame_closes_completed_synchronized_output() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(8, TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    let frame = b"\x1b[?2026hcell\x1b[?2026l";
    session
        .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
        .expect_err("the sink interrupts after the sync opener");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026l");
    assert!(!session.restore_intent().synchronized_output);
    session.restore().expect("terminal modes restore after interruption");
}

#[test]
fn interrupted_frame_terminates_partial_apc_and_dcs_envelopes() {
    for envelope in [b"\x1b_Gpayload".as_slice(), b"\x1bPpayload".as_slice()] {
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(4, TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session
            .write_frame_with_policy(envelope, WritePolicy::new(envelope.len(), envelope.len()))
            .expect_err("the sink interrupts the string envelope");
        let mut expected = envelope[..4].to_vec();
        expected.extend_from_slice(b"\x1b\\");
        assert_eq!(session.io().output(), expected.as_slice());
        session.restore().expect("terminal modes restore after interruption");
    }
}

#[test]
fn interrupted_frame_resets_partial_ansi_style() {
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(5, TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    let frame = b"\x1b[31mred";
    session
        .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
        .expect_err("the sink interrupts after the style control");
    assert_eq!(session.io().output(), b"\x1b[31m\x1b[0m");
    session.restore().expect("terminal modes restore after interruption");
}

#[test]
fn interrupted_frame_cleanup_preserves_the_mouse_mode_lease() {
    let mut session =
        TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
            .expect("fake platform opens");
    session.confirm_keyboard_protocol().expect("nothing held to write");
    session.acquire_mouse_mode_lease().expect("mouse lease acquired");
    session.io_mut_for_test().fail_after_bytes(3, TerminalIoError::Failed);
    let frame = b"\x1b[31mred";

    session
        .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
        .expect_err("the frame is interrupted inside its style control");

    assert!(session.mouse_tracking);
    assert!(session.sgr_mouse);
    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[3\x18\x1b[0m"
    );
    session.write_frame(b"next").expect("frame output resumes after cleanup");
    session.close().expect("close releases the mouse lease");
    assert_eq!(
        session.io().output(),
        b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[3\x18\x1b[0mnext\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"
    );
}

#[test]
fn output_frame_bytes_remain_unchanged_when_the_sink_succeeds() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write_frame(b"cell output").expect("frame writes");
    assert_eq!(session.io().output(), b"cell output");
    session.restore().expect("terminal modes restore");
    assert_eq!(session.io().output(), b"cell output");
}

#[test]
fn cancellation_controls_close_partial_sequences_without_extra_output() {
    for frame in [b"\x1b[31\x18".as_slice(), b"\x1b_Gpayload\x18".as_slice()] {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write_frame(frame).expect("cancellation frame writes");
        session.restore().expect("cancellation leaves no pending output");
        assert_eq!(session.io().output(), frame);
    }
}

#[test]
fn direct_write_failure_cleans_up_accepted_partial_output() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(5));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let frame = b"\x1b[?2026hframe";

    assert_eq!(session.write(frame), Ok(5));
    session.write(&frame[5..]).expect_err("the second chunk fails");
    assert_eq!(session.io().output(), b"\x1b[?20\x18\x1b[?2026l");
}

#[test]
fn failed_frame_flush_resets_output_before_close() {
    let mut io = FakeTerminalIo::default();
    io.fail_flush(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write_frame(b"cell output").expect_err("frame flush fails");
    assert_eq!(session.io().output(), b"cell output\x1b[0m");
    session.restore().expect("terminal modes restore after flush failure");
}

#[test]
fn failed_cleanup_of_partial_sync_retries_the_sync_close() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(5));
    io.queue_write_result(Err(TerminalIoError::Failed));
    io.fail_flush(TerminalIoError::Failed);
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session
        .write_frame_with_policy(b"\x1b[?2026hframe", WritePolicy::new(13, 13))
        .expect_err("the frame stops inside synchronized-output setup");
    session.restore().expect("the retry closes synchronized output");
    assert_eq!(session.io().output(), b"\x1b[?20\x18\x1b[?2026l\x18\x1b[?2026l");
}

#[test]
fn failed_interrupted_output_cleanup_fences_following_frames() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(8));
    io.queue_write_result(Err(TerminalIoError::Failed));
    io.queue_write_result(Err(TerminalIoError::Failed));
    io.queue_write_result(Err(TerminalIoError::Failed));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    let frame = b"\x1b[?2026hpartial";

    session
        .write_frame(frame)
        .expect_err("the frame is interrupted after opening synchronized output");
    assert_eq!(session.io().output(), b"\x1b[?2026h");

    session.write_frame(b"later").expect_err("a failed cleanup must reject caller output");
    assert_eq!(session.io().output(), b"\x1b[?2026h");

    session.write_frame(b"later").expect("cleanup recovery permits the next frame");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026llater");
}

#[test]
fn invalid_write_count_observes_and_cleans_the_offered_control() {
    let mut io = FakeTerminalIo::default();
    io.queue_write_result(Ok(usize::MAX));
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

    session.write(b"\x1b[?2026h").expect_err("an invalid accepted count is rejected");
    assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026l");
}

#[test]
fn restore_resets_a_cursor_colour_the_frames_set() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.write_frame(b"\x1b[?25h\x1b]12;#ff8800\x1b\\").expect("frame with caret colour");
    session.restore().expect("cursor colour is released");
    assert!(session.io().output().ends_with(b"\x1b]112\x1b\\"), "{:?}", session.io().output());
}

#[test]
fn restore_leaves_the_cursor_colour_alone_once_a_frame_reset_it() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session
        .write_frame(b"\x1b]12;#ff8800\x07\x1b]112\x07")
        .expect("frame sets then resets the cursor colour");
    session.restore().expect("restore");
    assert!(!session.io().output().ends_with(b"\x1b]112\x1b\\"), "{:?}", session.io().output());
}

#[test]
fn restore_resets_a_cursor_shape_the_frames_set() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.write_frame(b"\x1b[6 q\x1b[1;1H\x1b[?25h").expect("frame with a bar caret");
    session.restore().expect("cursor shape is released");
    assert!(session.io().output().ends_with(b"\x1b[0 q"), "{:?}", session.io().output());
}

#[test]
fn restore_writes_back_the_cursor_shape_the_terminal_named_and_resets_its_background() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.set_reported_cursor_shape(2);
    // The frames choose a bar and give it back with `CSI 0 SP q`, which is not the shape found.
    session.write_frame(b"\x1b[6 q\x1b[0 q\x1b]11;#101418\x1b\\").expect("frame");
    let written = session.io().output().len();
    session.restore().expect("restore");
    let restored = String::from_utf8_lossy(&session.io().output()[written..]);
    assert!(restored.contains("\x1b[2 q"), "{restored:?}");
    assert!(restored.contains("\x1b]111\x1b\\"), "{restored:?}");
}

#[test]
fn restore_puts_back_what_a_program_had_set_before() {
    const BACK: &[u8] = b"\x1b]11;#203050\x1b\\\x1b[2 q";
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session.set_reported_cursor_shape(2);
    session.set_outer_background(Some([0x20, 0x30, 0x50]));
    assert_eq!(session.changed_settings().restore_bytes(), b"", "nothing is changed yet");
    // The first frame gives the cursor its configured shape, which is not the one found.
    session.write_frame(b"\x1b[0 q\x1b]11;#101418\x1b\\").expect("frame");
    assert_eq!(session.changed_settings().restore_bytes(), BACK);
    let written = session.io().output().len();
    session.restore().expect("restore");
    let restored = &session.io().output()[written..];
    assert!(restored.windows(BACK.len()).any(|bytes| bytes == BACK), "{restored:?}");
    assert_eq!(session.changed_settings().restore_bytes(), b"");
}

#[test]
fn restore_releases_a_scroll_region_a_cut_frame_left() {
    let released = |frame: &[u8]| {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.write_frame(frame).expect("frame");
        let written = session.io().output().len();
        session.restore().expect("restore");
        let restored = String::from_utf8_lossy(&session.io().output()[written..]).into_owned();
        (restored.contains("\x1b[r"), restored.contains("\x1b[?69l"))
    };
    assert_eq!(released(b"\x1b[2;39r\x1b[2;1H"), (true, false));
    assert_eq!(released(b"\x1b[2;39r\x1b[2;1H\x1b[1M\x1b[r"), (false, false));
    assert_eq!(released(b"\x1b[2;39r\x1b[?69h\x1b[20;80s"), (true, true));
    assert_eq!(released(b"\x1b[?69h\x1b[20;80s\x1b[1S\x1b[?69l"), (false, false));
}

#[test]
fn restore_switches_the_wrap_modes_back_after_a_cut_frame() {
    let restores = |mode: &str, frame: &[u8]| {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.write_frame(frame).expect("frame");
        let written = session.io().output().len();
        session.restore().expect("restore");
        String::from_utf8_lossy(&session.io().output()[written..]).contains(mode)
    };
    let switched_on = |frame: &[u8]| restores("\x1b[?7h", frame);
    assert!(switched_on(b"\x1b[?7lfooter"));
    assert!(switched_on(b"\x1b[?7lfooter\x1b[?7"));
    assert!(!switched_on(b"\x1b[?7lfooter\x1b[?7h"));
    assert!(restores("\x1b[?45l", b"\x1b[?45h\x08"));
    assert!(!restores("\x1b[?45l", b"\x1b[?45h\x08\x1b[?45l"));
}

#[test]
fn restore_leaves_the_cursor_shape_alone_once_a_frame_reset_it() {
    let io = FakeTerminalIo::default();
    let platform = FakeTerminalPlatform::default();
    let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
    session
        .write_frame(b"\x1b[6 q\x1b[?25h\x1b[?25l\x1b[0 q")
        .expect("frame sets then resets the cursor shape");
    session.restore().expect("restore");
    let output = String::from_utf8_lossy(session.io().output());
    assert_eq!(output.matches("\x1b[0 q").count(), 1, "only the frame's own reset: {output:?}");
}
