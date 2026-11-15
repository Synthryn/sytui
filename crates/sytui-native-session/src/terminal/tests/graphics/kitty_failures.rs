use super::*;

#[test]
fn failed_graphics_output_releases_the_upload_slot() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    queue_write_results(&terminal, [Err(TerminalIoError::Failed)]);

    let result =
        terminal.write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false));
    assert!(result.is_err());
    assert_eq!(terminal.graphics_uploads_in_flight, 0);
}

#[test]
fn kitty_upload_error_downgrades_and_cleans_before_cells() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    let initial = terminal.take_output(usize::MAX).expect("initial output");
    assert!(initial.windows(4).any(|window| window == b"a=t,"));

    let error = terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "EINVAL: upload rejected"))
        .expect_err("upload error reply");
    assert!(error.message().contains("upload"));
    assert!(terminal.trusted_graphics.is_none());
    assert!(terminal.graphics_cleanup.is_some());

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("cell fallback");
    let output = terminal.take_output(usize::MAX).expect("fallback output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(!output.windows(4).any(|window| window == b"a=t,"));
    assert!(output.ends_with(b"cells"));
    assert!(terminal.graphics_cleanup.is_none());
}

#[test]
fn kitty_malformed_upload_reply_downgrades_without_emitting_more_graphics() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal
        .write_committed_graphics_frame(
            b"",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect("graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    let error = terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", ""))
        .expect_err("malformed upload reply");
    assert!(error.message().contains("malformed"));
    assert!(terminal.trusted_graphics.is_none());
    assert!(terminal.graphics_cleanup.is_some());

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("cell fallback");
    let output = terminal.take_output(usize::MAX).expect("fallback output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(!output.windows(4).any(|window| window == b"a=t,"));
    assert!(output.ends_with(b"cells"));
}

#[test]
fn kitty_placement_error_downgrades_and_cleans_before_cells() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK"))
        .expect("upload acknowledgement");

    let error = terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", "EINVAL: placement rejected"))
        .expect_err("placement error reply");
    assert!(error.message().contains("placement"));
    assert!(terminal.trusted_graphics.is_none());
    assert!(terminal.graphics_cleanup.is_some());

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("cell fallback");
    let output = terminal.take_output(usize::MAX).expect("fallback output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(!output.windows(4).any(|window| window == b"a=t,"));
    assert!(output.ends_with(b"cells"));
    assert!(terminal.graphics_cleanup.is_none());
}

#[test]
fn kitty_enoent_placement_reuploads_once_then_downgrades() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    let upload_id = |output: &[u8]| {
        let text = String::from_utf8_lossy(output).into_owned();
        let tail = &text[text.find("a=t,").expect("an upload")..];
        let id = tail.split("i=").nth(1).expect("image id");
        id.chars().take_while(char::is_ascii_digit).collect::<String>()
    };
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    let first = upload_id(&terminal.take_output(usize::MAX).expect("initial output"));
    let placement = |id: &str| format!("Gi={id},p=1");

    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", &format!("Gi={first}"), "OK"))
        .expect("upload acknowledgement");
    terminal
        .observe_probe_record(&kitty_reply(
            7,
            "kitty",
            &placement(&first),
            "ENOENT: non-existent image",
        ))
        .expect("first ENOENT is retried, not an error");
    assert!(terminal.trusted_graphics.is_some());
    assert!(terminal.graphics_cleanup.is_some());
    assert_eq!(terminal.observation().graphics_reupload_generation, "1");

    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("re-upload frame");
    let output = terminal.take_output(usize::MAX).expect("re-upload output");
    let second = upload_id(&output);
    // The retry allocates fresh image and placement ids.
    assert!(output.windows(4).any(|window| window == b"a=p,"));

    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", &format!("Gi={second}"), "OK"))
        .expect("re-upload acknowledgement");
    let error = terminal
        .observe_probe_record(&kitty_reply(
            7,
            "kitty",
            &format!("Gi={second},p=2"),
            "ENOENT: non-existent image",
        ))
        .expect_err("second ENOENT degrades");
    assert!(error.message().contains("placement"));
    assert!(terminal.trusted_graphics.is_none());
}

#[test]
fn kitty_delete_error_retains_ownership_for_retry_and_close() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK"))
        .expect("upload acknowledgement");
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", "OK"))
        .expect("placement acknowledgement");

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("initial cell cleanup");
    let _ = terminal.take_output(usize::MAX).expect("initial cleanup output");
    assert!(!terminal.graphics.has_state());

    let error = terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", "ENOENT: placement missing"))
        .expect_err("delete error reply");
    assert!(error.message().contains("delete"));
    assert!(terminal.graphics_cleanup.is_some());

    terminal
        .write_committed_graphics_frame(b"retry", None, 8, &AtomicBool::new(false))
        .expect("delete retry and cell fallback");
    let output = terminal.take_output(usize::MAX).expect("retry output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(output.ends_with(b"retry"));
    assert!(terminal.graphics_cleanup.is_none());

    terminal.close().expect("close after delete error");
    terminal.close().expect("idempotent close");
}

#[test]
fn kitty_required_reply_timeout_downgrades_before_cells() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal
        .write_committed_graphics_frame(
            b"",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect("graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
    terminal.poll_runtime_kitty_replies_now().expect("required reply timeout poll");
    assert!(terminal.trusted_graphics.is_none());
    assert!(terminal.graphics_cleanup.is_some());
}

#[test]
fn earlier_runtime_kitty_failure_cleans_later_frame_candidates() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let initial = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&initial), 8, &AtomicBool::new(false))
        .expect("initial graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    let moved = committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(8, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
    );
    terminal
        .write_committed_graphics_frame(b"", Some(&moved), 8, &AtomicBool::new(false))
        .expect("moved graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("moved output");

    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "EINVAL: initial upload rejected"))
        .expect_err("initial upload error");
    assert!(terminal.graphics_cleanup.is_some());

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("ordered cleanup and cell fallback");
    let output = terminal.take_output(usize::MAX).expect("cleanup output");
    let first_placement =
        output.windows(6).position(|window| window == b"p=1,d=").expect("first placement delete");
    let second_placement =
        output.windows(6).position(|window| window == b"p=2,d=").expect("second placement delete");
    let image_free = output.windows(3).position(|window| window == b"d=I").expect("image delete");
    assert!(first_placement < second_placement);
    assert!(second_placement < image_free);
    assert!(output.ends_with(b"cells"));
    assert!(!terminal.has_graphics_state());
}

#[test]
fn quiet_runtime_kitty_replies_expire_without_queue_growth_or_trust_loss() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");

    for index in 0..MAX_RUNTIME_KITTY_REPLIES.saturating_add(64) {
        let now = u64::try_from(index).expect("test timestamp");
        terminal.set_runtime_kitty_time_for_test(now);
        let id = index.saturating_add(1);
        let envelope = sytui_terminal::KittyFrameEnvelope::new(
            format!("\x1b_Ga=t,q=1,i={id};payload\x1b\\").into_bytes(),
        );
        terminal
            .retain_runtime_kitty_frame(
                &envelope,
                sytui_terminal::KittyFrameBridge::new(),
                sytui_terminal::KittyFrameBridge::new(),
            )
            .expect("quiet reply tracking");
        terminal
            .set_runtime_kitty_time_for_test(now.saturating_add(RUNTIME_KITTY_REPLY_DEADLINE_MS));
        terminal.poll_runtime_kitty_replies_now().expect("quiet reply expiry");
        assert!(terminal.next_runtime_kitty_reply_deadline().is_none());
    }
    assert!(terminal.trusted_graphics.is_some());
    assert!(terminal.runtime_kitty_frames.is_empty());
}

#[test]
fn quiet_runtime_kitty_reply_still_accepts_negative_acknowledgements() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let envelope =
        sytui_terminal::KittyFrameEnvelope::new("\x1b_Ga=t,q=1,i=99;payload\x1b\\".to_owned());
    terminal
        .retain_runtime_kitty_frame(
            &envelope,
            sytui_terminal::KittyFrameBridge::new(),
            sytui_terminal::KittyFrameBridge::new(),
        )
        .expect("quiet reply tracking");
    let error = terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=99", "EINVAL"))
        .expect_err("quiet reply error");
    assert!(error.message().contains("upload"));
    assert!(terminal.trusted_graphics.is_none());
}

#[test]
fn silent_runtime_kitty_q2_has_no_expectations_or_reply_deadline() {
    let envelope =
        sytui_terminal::KittyFrameEnvelope::new("\x1b_Ga=t,q=2,i=99;payload\x1b\\".to_owned());
    assert!(
        runtime_kitty_reply_expectations(envelope.as_bytes())
            .expect("silent q2 expectation parsing")
            .is_empty()
    );

    for payload in ["OK", "EINVAL"] {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        terminal
            .retain_runtime_kitty_frame(
                &envelope,
                sytui_terminal::KittyFrameBridge::new(),
                sytui_terminal::KittyFrameBridge::new(),
            )
            .expect("silent q2 tracking");
        assert!(terminal.runtime_kitty_frames.is_empty());
        assert!(terminal.next_runtime_kitty_reply_deadline().is_none());
        terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
        terminal.poll_runtime_kitty_replies_now().expect("silent q2 expiry poll");
        assert!(terminal.trusted_graphics.is_some());
        assert!(terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=99", payload)).is_ok());
        assert!(terminal.trusted_graphics.is_some());
    }
}
