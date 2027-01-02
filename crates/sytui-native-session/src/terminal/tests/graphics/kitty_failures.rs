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
    result.unwrap_err();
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
fn no_reply_is_awaited_for_a_delete() {
    let mut terminal = trusted_terminal();
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    for command in ["Gi=1", "Gi=1,p=1"] {
        terminal.observe_probe_record(&kitty_reply(7, "kitty", command, "OK")).expect("answer");
    }
    terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("query answer");
    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("cleanup frame");
    let output = terminal.take_output(usize::MAX).expect("cleanup output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(terminal.runtime_kitty_frames.is_empty());

    // A late refusal of the placement names the ids of the delete and must not be taken for it.
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", "ENOENT: late"))
        .expect("nothing waits for this reply");
    assert!(terminal.trusted_graphics.is_some());
    assert!(terminal.graphics_cleanup.is_none());
    terminal.close().expect("close");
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
    terminal.poll_runtime_kitty_replies_now().expect("late reply poll");
    assert!(terminal.trusted_graphics.is_some(), "a late terminal keeps its images");
    assert!(terminal.graphics_cleanup.is_none());

    // The wait covers the bytes the terminal has yet to read, and then it ends.
    let wait = terminal.next_runtime_kitty_reply_deadline().expect("the wait is finite");
    assert!(wait >= std::time::Duration::from_millis(RUNTIME_KITTY_GIVE_UP_MS / 2));
    let give_up = RUNTIME_KITTY_REPLY_DEADLINE_MS + 1 + u64::try_from(wait.as_millis()).unwrap();
    terminal.set_runtime_kitty_time_for_test(give_up - 1);
    terminal.poll_runtime_kitty_replies_now().expect("early poll");
    assert!(terminal.trusted_graphics.is_some());
    terminal.set_runtime_kitty_time_for_test(give_up);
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
        terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=99", payload)).unwrap();
        assert!(terminal.trusted_graphics.is_some());
    }
}

fn trusted_terminal() -> NativeTerminal {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal
}

fn track(terminal: &mut NativeTerminal, commands: &str) {
    terminal
        .retain_runtime_kitty_frame(
            &sytui_terminal::KittyFrameEnvelope::new(commands.to_owned().into_bytes()),
            sytui_terminal::KittyFrameBridge::new(),
            sytui_terminal::KittyFrameBridge::new(),
        )
        .expect("reply tracking");
}

#[test]
fn an_answer_goes_to_the_upload_and_not_to_an_older_delete_of_the_same_id() {
    let mut terminal = trusted_terminal();
    track(&mut terminal, "\x1b_Ga=d,i=1,d=I\x1b\\");
    track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\\x1b_Ga=p,i=1,p=1\x1b\\");
    for command in ["Gi=1", "Gi=1,p=1"] {
        terminal.observe_probe_record(&kitty_reply(7, "kitty", command, "OK")).expect("answer");
    }

    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.trusted_graphics.is_some(), "every answer arrived");
    assert!(terminal.runtime_kitty_frames.is_empty());
}

#[test]
fn late_refusals_of_frames_sent_before_a_reupload_keep_the_route() {
    let mut terminal = trusted_terminal();
    let plan = committed_graphics_fixture(0);
    let ids = |output: &[u8]| {
        let text = String::from_utf8_lossy(output).into_owned();
        let tail = text.rsplit("a=p,").next().expect("a placement").to_owned();
        let field = |key: &str| {
            let value = tail.split(key).nth(1).expect("an id");
            value.chars().take_while(char::is_ascii_digit).collect::<String>()
        };
        format!("Gi={},p={}", field("i="), field("p="))
    };
    let frame = |terminal: &mut NativeTerminal, x: i32| {
        let rect = sytui_engine::PaintRect::new(x, 0, 8, 16);
        let plan = committed_graphics_fixture_at(0, rect, Some(rect));
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        ids(&terminal.take_output(usize::MAX).expect("frame output"))
    };
    let first = frame(&mut terminal, 0);
    let second = frame(&mut terminal, 8);

    // Both frames are in flight when the first refusal arrives.
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", &first, "ENOENT: non-existent image"))
        .expect("the first refusal is retried");
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("re-upload frame");
    let third = ids(&terminal.take_output(usize::MAX).expect("re-upload output"));

    // The cleanup in front of the re-upload deletes the same image and placement ids.
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", &second, "ENOENT: non-existent image"))
        .expect("a refusal from before the re-upload is history");
    assert!(terminal.trusted_graphics.is_some());
    terminal.observe_probe_record(&kitty_reply(7, "kitty", &third, "OK")).expect("accepted");
    assert!(terminal.trusted_graphics.is_some());
}

#[test]
fn an_overdue_reply_waits_while_input_is_unread_and_then_counts_as_missing() {
    let mut terminal = trusted_terminal();
    track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\\x1b_Ga=p,i=1,p=1\x1b\\");

    // The host was busy: the answers are still on the terminal.
    terminal.test_input_waiting = true;
    terminal.set_runtime_kitty_time_for_test(9_000);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.trusted_graphics.is_some());

    // It has read them. The first answer must not time out the one behind it.
    terminal.test_input_waiting = false;
    terminal.set_runtime_kitty_time_for_test(9_100);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    for command in ["Gi=1", "Gi=1,p=1"] {
        terminal.observe_probe_record(&kitty_reply(7, "kitty", command, "OK")).expect("answer");
    }
    assert!(terminal.trusted_graphics.is_some());
    assert!(terminal.runtime_kitty_frames.is_empty());

    // Nothing to read and no answer: the terminal is late.
    track(&mut terminal, "\x1b_Ga=t,i=2;payload\x1b\\");
    terminal.set_runtime_kitty_time_for_test(9_100 + RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.graphics.uploads_held());
}

#[test]
fn a_worker_that_slept_too_long_gives_the_host_time_to_read() {
    let mut terminal = trusted_terminal();
    track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\");
    let wait = std::time::Duration::from_secs(2);

    // The process was stopped: the worker wakes 1.1 s after the time it asked for.
    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 100);
    terminal.note_worker_wake(2_000, wait);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(!terminal.graphics.uploads_held());
    assert_eq!(
        terminal.next_runtime_kitty_reply_deadline(),
        Some(std::time::Duration::from_millis(1_000))
    );

    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1_100);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.graphics.uploads_held(), "the grace period is one second, once");
}

#[test]
fn a_limit_nobody_looked_at_in_time_gives_one_grace_period() {
    let mut terminal = trusted_terminal();
    track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\");

    // The pause fell into a commit, so no sleep was cut long and no input waits yet.
    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1_500);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(!terminal.graphics.uploads_held());

    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 2_500);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.graphics.uploads_held(), "the grace period is given once");
}

#[test]
fn a_session_that_never_rests_does_not_fill_the_reply_budget_with_deletes() {
    let mut terminal = trusted_terminal();
    let deletes = "\x1b_Ga=d,i=1,p=1,d=i\x1b\\".repeat(MAX_RUNTIME_KITTY_REPLIES / 4);
    for frame in 0..12 {
        terminal.set_runtime_kitty_time_for_test(frame * 2_000);
        terminal
            .write_committed_graphics_frame(b"", None, 8, &AtomicBool::new(false))
            .expect("a commit forgets what has expired");
        track(&mut terminal, &deletes);
    }
    assert!(terminal.trusted_graphics.is_some());
}

/// Each picture may be refused, so each is waited for, but many of them are no sign of trouble.
#[test]
fn a_frame_of_thousands_of_pictures_keeps_the_pictures() {
    let mut terminal = trusted_terminal();
    let pictures = (1..=5_000)
        .map(|id| format!("\x1b_Ga=t,q=1,i={id};payload\x1b\\\x1b_Ga=p,q=1,i={id},p={id}\x1b\\"));
    track(&mut terminal, &pictures.chain(["\x1b[5n".to_owned()]).collect::<String>());
    terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("query answer");
    assert_eq!(terminal.observation().render_backend, "kitty");
    assert!(!terminal.graphics.uploads_held());
}

#[test]
fn the_query_answer_stands_in_for_placement_answers_and_silence_still_counts() {
    let commands = "\x1b_Ga=p,q=1,i=1,p=1\x1b\\\x1b[5n";

    let mut terminal = trusted_terminal();
    track(&mut terminal, commands);
    terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("query answer");
    assert!(terminal.runtime_kitty_frames.is_empty(), "nothing else is awaited");

    track(&mut terminal, commands);
    make_late(&mut terminal);
    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS * 10);
    terminal.poll_runtime_kitty_replies_now().expect("first poll after the grace period");
    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS * 10 + 1_000);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.trusted_graphics.is_none(), "a mute terminal ends on cells");
}

fn graphics_frame(terminal: &mut NativeTerminal, plan: &sytui_engine::GraphicsFramePlan) -> String {
    terminal
        .write_committed_graphics_frame(b"", Some(plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("frame output")).into_owned()
}

fn make_late(terminal: &mut NativeTerminal) {
    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS);
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    assert!(terminal.graphics.uploads_held());
}

#[test]
fn a_late_answer_keeps_the_images_and_resumes_uploads_without_a_repaint() {
    let mut terminal = trusted_terminal();
    let shown = committed_graphics_fixture(0);
    let changed = reference_graphics_plan(7);
    assert!(graphics_frame(&mut terminal, &shown).contains("a=t,"));
    make_late(&mut terminal);

    let resident = graphics_frame(&mut terminal, &shown);
    assert!(!resident.contains("a=d,") && !resident.contains("a=t,"), "{resident:?}");
    assert!(terminal.deferred_upload_count(&changed) > 0, "a new image is left to cells");
    let reuploads = terminal.graphics_route().reuploads;

    terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 500);
    terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK")).expect("late answer");
    assert!(terminal.trusted_graphics.is_some());
    assert_eq!(terminal.graphics_route().reuploads, reuploads, "no clearing repaint");
    assert_eq!(terminal.deferred_upload_count(&changed), 0);
    assert!(graphics_frame(&mut terminal, &changed).contains("a=t,"));

    // The answer restarts the wait for the placement that is still out.
    terminal.poll_runtime_kitty_replies_now().expect("poll after the answer");
    assert!(!terminal.graphics.uploads_held());
}

#[test]
fn a_late_error_ends_the_pixel_route() {
    let mut terminal = trusted_terminal();
    graphics_frame(&mut terminal, &committed_graphics_fixture(0));
    make_late(&mut terminal);
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "ENOSPC: storage full"))
        .expect_err("an error is an answer");
    assert!(terminal.trusted_graphics.is_none());
    assert!(terminal.graphics_cleanup.is_some());
    assert!(!terminal.graphics.uploads_held(), "nothing is awaited any more");
}

#[test]
fn a_large_frame_is_given_longer_before_the_terminal_counts_as_silent() {
    let wait_for = |payload: usize| {
        let mut terminal = trusted_terminal();
        track(&mut terminal, &format!("\x1b_Ga=t,i=1;{}\x1b\\", "A".repeat(payload)));
        make_late(&mut terminal);
        terminal.next_runtime_kitty_reply_deadline().expect("a finite wait")
    };
    let extra = wait_for(4_000_000).checked_sub(wait_for(0)).expect("longer for more bytes");
    assert_eq!(extra, std::time::Duration::from_secs(4));
}

#[test]
fn a_missing_image_reported_for_an_upload_is_sent_again_once() {
    let mut terminal = trusted_terminal();
    let missing = "ENOENT: non-existent image";
    track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\");
    terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", missing)).expect("retried");
    assert!(terminal.trusted_graphics.is_some());
    assert_eq!(terminal.graphics_route().reuploads, 1);

    track(&mut terminal, "\x1b_Ga=t,i=2;payload\x1b\\");
    terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=2", missing)).unwrap_err();
    assert!(terminal.trusted_graphics.is_none());
}

#[test]
fn recovery_deletes_travel_in_the_synchronized_update_that_replaces_the_images() {
    let mut terminal = trusted_terminal();
    let generation = terminal.probe_generation();
    terminal.prove_synchronized_output(generation);
    let plan = committed_graphics_fixture(0);
    graphics_frame(&mut terminal, &plan);
    terminal
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", "ENOENT: non-existent image"))
        .expect("the refusal is retried");
    assert!(terminal.take_output(usize::MAX).expect("output").is_empty(), "no delete on its own");

    let output = graphics_frame(&mut terminal, &plan);
    let start = String::from_utf8_lossy(sytui_terminal::SYNCHRONIZED_OUTPUT_START).into_owned();
    let end = String::from_utf8_lossy(sytui_terminal::SYNCHRONIZED_OUTPUT_END).into_owned();
    let (before, update) = output.split_once(&start).expect("an update starts");
    let (update, after) = update.split_once(&end).expect("the update ends");
    assert!(!before.contains("\x1b_G") && !after.contains("\x1b_G"), "{output:?}");
    for command in ["a=d,", "a=t,", "a=p,"] {
        assert!(update.contains(command), "{command} is missing from {update:?}");
    }
}

#[test]
fn moving_images_do_not_exhaust_the_reply_budget_of_a_late_terminal() {
    let mut terminal = trusted_terminal();
    track(&mut terminal, "\x1b[5n");
    terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("an answer in time");
    let frame_commands = (1..=36)
        .map(|id| format!("\x1b_Ga=p,q=1,i={id},p=1\x1b\\"))
        .chain(std::iter::once("\x1b[5n".to_owned()))
        .collect::<Vec<_>>()
        .concat();
    let frames = 400;
    for frame in 0..frames {
        terminal.set_runtime_kitty_time_for_test(frame * 50);
        terminal.poll_runtime_kitty_replies_now().expect("poll while the answers are late");
        track(&mut terminal, &frame_commands);
    }
    assert!(terminal.trusted_graphics.is_some());
    assert!(terminal.graphics.uploads_held());

    for _ in 0..frames {
        terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("late answer");
    }
    assert!(terminal.runtime_kitty_frames.is_empty());
    assert!(!terminal.graphics.uploads_held());
}

#[test]
fn query_answers_from_before_a_reupload_do_not_vouch_for_the_new_images() {
    let missing = "ENOENT: non-existent image";
    let reuploaded = || {
        let mut terminal = trusted_terminal();
        track(&mut terminal, "\x1b_Ga=p,q=1,i=1,p=1\x1b\\\x1b[5n");
        track(&mut terminal, "\x1b_Ga=p,q=1,i=1,p=2\x1b\\\x1b[5n");
        terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", missing))
            .expect("the first refusal is retried");
        track(&mut terminal, "\x1b_Ga=p,q=1,i=2,p=1\x1b\\\x1b[5n");
        for _ in 0..2 {
            terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("old answer");
        }
        terminal
    };

    let mut refused = reuploaded();
    refused
        .observe_probe_record(&kitty_reply(7, "kitty", "Gi=2,p=1", missing))
        .expect_err("a second refusal ends on cells");
    assert!(refused.trusted_graphics.is_none());

    let mut accepted = reuploaded();
    accepted.observe_probe_record(&sign_of_life(7, "kitty")).expect("new answer");
    assert!(accepted.runtime_kitty_frames.is_empty());
    assert!(accepted.trusted_graphics.is_some());
}

#[test]
fn a_terminal_given_up_on_is_asked_again_a_bounded_number_of_times() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.disable_graphics_probes();
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\");
    for _ in 0..2 {
        let wait = terminal.next_runtime_kitty_reply_deadline().expect("a finite wait");
        let now = terminal.runtime_kitty_clock.now_ms();
        terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).unwrap());
        terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    }
    assert!(!terminal.renders_kitty_graphics());
    assert!(terminal.graphics_loss_field().is_some_and(|reason| reason.contains("timed out")));
    let _ = terminal.take_output(usize::MAX).expect("cleanup");

    let pause = terminal.next_runtime_kitty_reply_deadline().expect("a new question is due");
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + u64::try_from(pause.as_millis()).unwrap());
    terminal.poll_runtime_kitty_replies_now().expect("retry");
    assert!(terminal.graphics_probe_in_flight(), "asked again without any input");

    for _ in 0..32 {
        let Some(wait) = terminal.next_runtime_kitty_reply_deadline() else {
            return;
        };
        let now = terminal.runtime_kitty_clock.now_ms();
        terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).unwrap());
        terminal.poll_runtime_kitty_replies_now().expect("silence");
    }
    panic!("a silent terminal is asked over and over");
}

#[test]
fn a_terminal_that_answers_queries_but_never_an_upload_is_not_asked_without_end() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let advance = |terminal: &mut NativeTerminal| {
        let Some(wait) = terminal.next_runtime_kitty_reply_deadline() else {
            return false;
        };
        let now = terminal.runtime_kitty_clock.now_ms();
        terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).unwrap());
        terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
        true
    };
    for _ in 0..8 {
        terminal.disable_graphics_probes();
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("the start-up question is answered");
        track(&mut terminal, "\x1b_Ga=t,i=1;payload\x1b\\\x1b_Ga=p,q=1,i=1,p=1\x1b\\\x1b[5n");
        terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("query answer");
        while terminal.renders_kitty_graphics() {
            assert!(advance(&mut terminal), "the upload has a deadline");
        }
        let _ = terminal.take_output(usize::MAX).expect("cleanup");
        while !terminal.graphics_probe_in_flight() {
            if !advance(&mut terminal) {
                return;
            }
        }
    }
    panic!("the graphics question is repeated without end");
}
