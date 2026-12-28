use sytui_terminal::{
    GeometryProbeKind, InputEvent, InputReplyKind, ProbeGeneration, TerminalInputEvent,
};

use super::super::{NativeGraphicsRoute, NativeTerminal};

fn geometry_active(terminal: &NativeTerminal, kind: GeometryProbeKind) -> bool {
    terminal.geometry_probe.as_ref().is_some_and(|probe| probe.is_active(kind))
}

fn sync_in_flight(terminal: &NativeTerminal) -> bool {
    terminal.sync_probe.as_ref().is_some_and(sytui_terminal::SynchronizedOutputProbe::is_active)
}

fn kitty_in_flight(terminal: &NativeTerminal) -> bool {
    terminal.kitty_probe.as_ref().is_some_and(|probe| probe.token().is_some())
}

fn expire_armed_probe(terminal: &mut NativeTerminal) {
    let wait = terminal.next_probe_deadline().expect("an in-flight probe arms a deadline");
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).expect("ms"));
    terminal.poll_overdue_probe_deadline();
}

fn expire_until_silent_chain_ends(terminal: &mut NativeTerminal) {
    for _ in 0..32 {
        if terminal.next_probe_deadline().is_none() {
            break;
        }
        expire_armed_probe(terminal);
    }
    assert!(terminal.next_probe_deadline().is_none());
    assert!(!terminal.graphics_probe_in_flight());
}

fn device_attributes(terminal: &NativeTerminal) -> TerminalInputEvent {
    csi_reply(terminal, "c", "62;22")
}

fn csi_reply(terminal: &NativeTerminal, command: &str, payload: &str) -> TerminalInputEvent {
    let generation = terminal.probe_generation();
    TerminalInputEvent {
        session_generation: generation.session(),
        route_generation: generation.route().to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: command.to_owned(),
            payload: payload.to_owned(),
        },
    }
}

#[test]
fn only_a_direct_route_lets_the_first_frame_wait_for_probes() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.graphics_probe_in_flight());
    assert!(terminal.graphics_hold_allowed());
    for route in
        [NativeGraphicsRoute::Ssh, NativeGraphicsRoute::Mosh, NativeGraphicsRoute::Multiplexer]
    {
        terminal.graphics_route = route;
        assert!(!terminal.graphics_hold_allowed());
    }
}

#[test]
fn the_first_frames_hide_fallbacks_only_for_the_pending_window() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.graphics_pending_window(), "the first frame is not held for the proof");
    terminal.note_pending_fallbacks_hidden();
    assert!(terminal.pending_frame_deadline().is_some());
    assert!(!terminal.settle_pending_frame(), "window open, nothing proven");
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + 99);
    assert!(terminal.graphics_pending_window());
    terminal.set_runtime_kitty_time_for_test(now + 100);
    assert!(!terminal.graphics_pending_window(), "a silent terminal shows its fallbacks");
    let before = terminal.graphics_route().reuploads;
    assert!(terminal.settle_pending_frame(), "the host repaints once");
    assert_eq!(terminal.graphics_route().reuploads, before + 1);
    assert!(!terminal.settle_pending_frame());
    assert!(!terminal.graphics_pending_window(), "a later re-probe never hides again");
}

#[test]
fn a_window_that_hid_nothing_owes_no_repaint() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.graphics_pending_window());
    assert!(terminal.pending_frame_deadline().is_none());
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + 100);
    assert!(!terminal.settle_pending_frame());
}

#[test]
fn a_frame_without_probes_in_flight_never_hides_fallbacks() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.disable_graphics_probes();
    assert!(!terminal.graphics_pending_window());
    assert!(!terminal.settle_pending_frame());
}

#[test]
fn silent_probe_expires_and_the_next_stage_starts_or_the_chain_ends() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.cursor_probe_in_flight());

    expire_armed_probe(&mut terminal);
    assert!(!terminal.cursor_probe_in_flight());
    assert!(sync_in_flight(&terminal));
    expire_armed_probe(&mut terminal);
    assert!(!sync_in_flight(&terminal));
    assert!(terminal.synchronized_output_capability().is_none());
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    // Without an armed deadline the idle worker never polls again.
    assert!(terminal.next_probe_deadline().is_some());

    terminal.observe_probe_record(&csi_reply(&terminal, "t", "4;480;640")).expect("14t reply");
    assert!(geometry_active(&terminal, GeometryProbeKind::CellDimensions));
    assert!(!kitty_in_flight(&terminal));
    assert!(terminal.next_probe_deadline().is_some());

    // The 16t query never answers; its deadline expires it and the startup budget still funds
    // the Kitty query.
    expire_armed_probe(&mut terminal);
    assert!(kitty_in_flight(&terminal));
    expire_until_silent_chain_ends(&mut terminal);
}

#[test]
fn silent_terminal_ends_its_startup_probes_cleanly() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    expire_armed_probe(&mut terminal);
    expire_armed_probe(&mut terminal);
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));

    expire_until_silent_chain_ends(&mut terminal);
}

#[test]
fn next_probe_waits_while_a_geometry_query_awaits_its_reply() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    expire_armed_probe(&mut terminal);
    expire_armed_probe(&mut terminal);
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    terminal.take_output(1 << 20).expect("query written");

    terminal.start_next_graphics_probe().expect("guarded start");
    terminal.start_next_graphics_probe().expect("guarded start again");

    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    assert!(!geometry_active(&terminal, GeometryProbeKind::CellDimensions));
    assert!(!kitty_in_flight(&terminal));
    assert_eq!(terminal.take_output(1 << 20).expect("no second query"), [] as [u8; 0]);
}

#[test]
fn device_attributes_after_each_unanswered_query_end_the_chain_without_a_deadline() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.cursor_probe_in_flight());

    // The CPR query was followed by DA1: the terminal answered DA1 only, so CPR is dead.
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    assert!(!terminal.cursor_probe_in_flight());
    assert!(sync_in_flight(&terminal));
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("mode 2026 DA1");
    assert!(!sync_in_flight(&terminal));
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));

    terminal.observe_probe_record(&device_attributes(&terminal)).expect("14t DA1");
    assert!(geometry_active(&terminal, GeometryProbeKind::CellDimensions));
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("16t DA1");
    assert!(kitty_in_flight(&terminal));
    assert!(terminal.graphics_probe_in_flight());
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("kitty DA1");
    assert!(!terminal.graphics_probe_in_flight());
}

#[test]
fn geometry_queries_are_written_with_a_trailing_device_attributes_request() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("mode 2026 DA1");
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    let output = terminal.take_output(1 << 20).expect("queries written");
    let text = String::from_utf8_lossy(&output).into_owned();
    assert!(text.contains("\x1b[?2026$p\x1b[c"), "the mode query is followed by DA1: {text:?}");
    assert!(text.contains("\x1b[14t\x1b[c"), "14t is followed by DA1: {text:?}");
    assert!(text.contains("\x1b[6n\x1b8\x1b[c"), "CPR is followed by DA1: {text:?}");
}

#[test]
fn a_late_device_attributes_reply_for_an_answered_query_does_not_settle_the_next_probe() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("mode 2026 DA1");
    terminal.observe_probe_record(&csi_reply(&terminal, "t", "4;480;640")).expect("14t reply");
    assert!(geometry_active(&terminal, GeometryProbeKind::CellDimensions));

    // The DA1 queued behind the answered 14t reply arrives while 16t is in flight.
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("late 14t DA1");
    assert!(geometry_active(&terminal, GeometryProbeKind::CellDimensions));

    terminal.observe_probe_record(&csi_reply(&terminal, "t", "6;16;8")).expect("16t reply");
    assert!(kitty_in_flight(&terminal));
    // The DA1 behind 16t is not the Kitty query's DA1.
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("late 16t DA1");
    assert!(terminal.graphics_probe_in_flight());
    assert!(kitty_in_flight(&terminal));
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("kitty DA1");
    assert!(!terminal.graphics_probe_in_flight());
    // The query's own DA1 with no graphics reply ends the query, not just the first-layout hold.
    assert!(!kitty_in_flight(&terminal));
}

#[test]
fn a_terminal_that_answers_the_mode_query_gets_graphics_frames_as_one_update() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    assert!(sync_in_flight(&terminal));
    assert!(terminal.synchronized_output_capability().is_none());
    assert!(!terminal.capabilities().synchronized_output);

    // Mode 2026 is known and currently reset.
    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;2")).expect("mode reply");
    assert!(!sync_in_flight(&terminal));
    assert!(terminal.capabilities().synchronized_output);
    let capability = terminal.synchronized_output_capability().expect("proof");
    assert!(capability.is_supported());
    // The chain goes on to geometry; the DA1 behind the answered query settles nothing.
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("late mode DA1");
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
}

#[test]
fn a_mode_reply_after_the_deadline_still_turns_synchronized_output_on() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    expire_armed_probe(&mut terminal);
    expire_armed_probe(&mut terminal);
    assert!(!sync_in_flight(&terminal));
    assert!(!terminal.capabilities().synchronized_output);
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));

    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;2")).expect("late reply");
    assert!(terminal.capabilities().synchronized_output);
    assert!(terminal.synchronized_output_capability().is_some());
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
}

#[test]
fn a_negative_mode_reply_after_the_deadline_keeps_plain_frames() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    expire_armed_probe(&mut terminal);
    expire_armed_probe(&mut terminal);
    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;0")).expect("late reply");
    assert!(!terminal.capabilities().synchronized_output);
    assert!(terminal.synchronized_output_capability().is_none());
}

#[test]
fn a_route_without_pictures_asks_for_the_mode_once_and_keeps_the_answer() {
    let mut terminal =
        NativeTerminal::new_probing_on_route_for_test(NativeGraphicsRoute::Multiplexer);
    assert!(sync_in_flight(&terminal));
    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;2")).expect("mode reply");
    assert!(terminal.capabilities().synchronized_output);
    let _questions = terminal.take_output(usize::MAX).expect("questions");

    let route = terminal.probe_generation();
    let rebound = ProbeGeneration::new(route.session(), route.route()).expect("generation");
    terminal.bind_host_route_witness(None, &rebound.next_resize().expect("resized")).expect("bind");
    assert!(terminal.capabilities().synchronized_output);
    terminal.restart_graphics_probes().expect("resize");
    assert!(terminal.capabilities().synchronized_output);
    assert!(!sync_in_flight(&terminal));
    let asked = terminal.take_output(usize::MAX).expect("output");
    assert!(!String::from_utf8_lossy(&asked).contains("?2026$p"));
}

#[test]
fn a_cells_route_counts_the_open_mode_query_so_the_first_resize_keeps_its_replies() {
    let mut terminal =
        NativeTerminal::new_probing_on_route_for_test(NativeGraphicsRoute::Multiplexer);
    if terminal.cursor_probe_in_flight() {
        terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    }
    assert!(sync_in_flight(&terminal));
    assert!(terminal.startup_probe_in_flight());
}

#[test]
fn a_terminal_that_does_not_know_the_mode_keeps_plain_frames() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;0")).expect("mode reply");
    assert!(!sync_in_flight(&terminal));
    assert!(terminal.synchronized_output_capability().is_none());
    assert!(!terminal.capabilities().synchronized_output);
}

#[test]
fn the_drawing_route_is_logged_once_until_it_changes() -> std::io::Result<()> {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let lines = crate::test_log::records(|| {
        terminal.update_trusted_graphics();
        terminal.update_trusted_graphics();
    })?;
    assert_eq!(lines.len(), 1, "{lines:?}");
    let line = &lines[0];
    assert!(line.contains("\"event\":\"sytui.terminal.route\""), "{line}");
    assert!(line.contains("\"graphics\":\"cells\""), "{line}");
    assert!(line.contains("\"temp_file\":\"unknown\""), "{line}");
    Ok(())
}

#[test]
fn a_resize_to_another_size_restarts_the_chain_under_a_new_generation() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.cursor_probe_in_flight());
    let first = terminal.take_output(1 << 20).expect("first chain");
    assert!(String::from_utf8_lossy(&first).contains("\x1b[6n"), "the chain starts with CPR");
    let before = terminal.probe_generation();

    terminal.resize(100, 30).expect("resize");

    // Replies asked under the old size describe a viewport that no longer exists.
    assert_eq!(terminal.probe_generation().session(), before.session() + 1);
    assert!(terminal.graphics_probe_in_flight());
    let second = terminal.take_output(1 << 20).expect("restarted chain");
    assert!(String::from_utf8_lossy(&second).contains("\x1b[6n"), "the restarted chain asks again");
    let stale = TerminalInputEvent {
        session_generation: before.session(),
        route_generation: before.route().to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: "c".to_owned(),
            payload: "62;22".to_owned(),
        },
    };
    terminal.observe_probe_record(&stale).expect("stale reply is dropped");
    assert!(terminal.cursor_probe_in_flight(), "a reply from before the resize settles nothing");
}

#[test]
fn replies_that_waited_in_a_busy_queue_are_judged_by_when_they_arrived() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.set_runtime_kitty_time_for_test(30_000);
    for arrived in [100, 200, 300, 400] {
        let reply = device_attributes(&terminal);
        terminal
            .observe_probe_record_arrived(&reply, Some(arrived))
            .expect("a reply on time for its probe");
    }
    assert!(kitty_in_flight(&terminal));
    assert!(terminal.graphics_probe_in_flight());
}

#[test]
fn an_answer_read_late_by_a_busy_host_is_not_lost() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.set_runtime_kitty_time_for_test(30_000);
    terminal.test_input_waiting = true;
    // The idle poll finds the deadline long past while the answer is still unread.
    terminal.poll_overdue_probe_deadline();
    assert!(terminal.cursor_probe_in_flight(), "bytes wait, so the deadline is not judged yet");
    let challenge = terminal.cursor_probe.as_ref().expect("cursor probe").challenge();
    let report = csi_reply(&terminal, "R", &challenge.reply_payload());
    terminal.observe_probe_record(&report).expect("the cursor report");
    assert!(terminal.has_current_cursor_proof(), "a late read is not a silent terminal");
}

fn answer_chain_like_a_terminal_without_graphics(terminal: &mut NativeTerminal) {
    terminal.observe_probe_record(&device_attributes(terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&device_attributes(terminal)).expect("mode DA1");
    terminal.observe_probe_record(&csi_reply(terminal, "t", "4;480;640")).expect("14t");
    terminal.observe_probe_record(&device_attributes(terminal)).expect("14t DA1");
    terminal.observe_probe_record(&csi_reply(terminal, "t", "6;16;8")).expect("16t");
    terminal.observe_probe_record(&device_attributes(terminal)).expect("16t DA1");
    terminal.observe_probe_record(&device_attributes(terminal)).expect("kitty DA1");
}

#[test]
fn a_device_attributes_reply_settles_the_kitty_query_and_a_resize_does_not_ask_again() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_chain_like_a_terminal_without_graphics(&mut terminal);
    assert!(!kitty_in_flight(&terminal), "the DA1 ended the Kitty query");
    assert!(!terminal.graphics_probe_in_flight());
    assert!(terminal.next_probe_deadline().is_none(), "nothing left waiting on a deadline");
    let output = terminal.take_output(1 << 20).expect("chain written");
    let text = String::from_utf8_lossy(&output).into_owned();
    assert!(text.contains("f=24"), "the RGB query was asked: {text:?}");
    assert!(!text.contains("f=32"), "no RGBA query follows a DA1-only answer: {text:?}");
    let id = terminal.kitty_probe.as_ref().expect("probe").id().get();

    terminal.resize(100, 30).expect("resize");
    answer_chain_like_a_terminal_without_graphics(&mut terminal);
    let output = terminal.take_output(1 << 20).expect("restarted chain");
    let text = String::from_utf8_lossy(&output).into_owned();
    assert!(!text.contains("\x1b_G"), "a settled no is kept over a resize: {text:?}");

    // The OK was only slow: it still turns the no into a yes.
    answer_with(&mut terminal, format!("\x1b_Gi={id};OK\x1b\\").as_bytes());
    let output = terminal.take_output(1 << 20).expect("rgba query");
    assert!(String::from_utf8_lossy(&output).contains("f=32"));
}

#[test]
fn a_terminal_that_prints_apc_is_asked_no_graphics_question() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.take_output(1 << 20).expect("chain started before the flag was set");
    terminal.prints_apc = true;
    terminal.resize(100, 30).expect("resize");
    answer_chain_like_a_terminal_without_graphics(&mut terminal);
    let output = terminal.take_output(1 << 20).expect("restarted chain");
    assert!(!String::from_utf8_lossy(&output).contains("\x1b_G"));
    assert!(!terminal.graphics_probe_in_flight());
}

#[test]
fn a_kitty_reply_before_the_device_attributes_still_leads_to_the_rgba_query() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("mode DA1");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("14t DA1");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("16t DA1");
    assert!(kitty_in_flight(&terminal));
    terminal.take_output(1 << 20).expect("chain so far");
    let id = terminal.kitty_probe.as_ref().expect("probe").id().get();
    let ok = TerminalInputEvent {
        session_generation: terminal.probe_generation().session(),
        route_generation: terminal.probe_generation().route().to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Apc,
            command: format!("Gi={id}"),
            payload: "OK".to_owned(),
        },
    };
    terminal.observe_probe_record(&ok).expect("kitty reply");
    let output = terminal.take_output(1 << 20).expect("rgba query");
    assert!(String::from_utf8_lossy(&output).contains("f=32"));
}

/// Answer every query as a terminal does, in order, until the session asks nothing more.
fn answer_all_queries(terminal: &mut NativeTerminal, device_attributes: &str) {
    for _ in 0..32 {
        let written = terminal.take_output(usize::MAX).expect("output");
        let written = String::from_utf8_lossy(&written).into_owned();
        let mut answered = false;
        for query in written.split('\x1b') {
            let (command, payload) = match query {
                "[14t" => ("t", "4;480;800"),
                "[16t" => ("t", "6;16;8"),
                "[c" => ("c", device_attributes),
                _ => continue,
            };
            answered = true;
            let reply = csi_reply(terminal, command, payload);
            terminal.observe_probe_record(&reply).expect("reply");
        }
        if !answered {
            return;
        }
    }
    panic!("the session never stopped asking");
}

#[test]
fn answers_lost_to_a_suspend_do_not_hide_the_size_reports_after_a_resize() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(terminal.cursor_probe_in_flight());
    let cancel = std::sync::atomic::AtomicBool::new(false);
    terminal.suspend(&cancel).expect("suspend");
    assert!(terminal.next_probe_deadline().is_none(), "nothing expires while suspended");
    // The suspend discarded the answer to the query written so far.
    let _unanswered = terminal.take_output(usize::MAX).expect("output before the suspend");
    terminal.resume().expect("resume");
    assert!(terminal.cursor_probe_in_flight(), "the lost question is asked again");
    terminal.resize(100, 30).expect("resize");
    answer_all_queries(&mut terminal, "62;22");
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_some(), "the size report was taken for an earlier one");
}

#[test]
fn size_reports_after_a_resize_count_when_the_device_attributes_end_with_an_empty_field() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_all_queries(&mut terminal, "62;52;");
    terminal.resize(100, 30).expect("resize");
    answer_all_queries(&mut terminal, "62;52;");
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_some(), "the size report was taken for an earlier one");
}

/// Feed what a terminal writes back, as records of the current session.
fn answer_with(terminal: &mut NativeTerminal, bytes: &[u8]) {
    let generation = terminal.probe_generation();
    for mut record in sytui_terminal::InputParser::new().feed(bytes, 1).events {
        record.session_generation = generation.session();
        generation.route().clone_into(&mut record.route_generation);
        terminal.observe_probe_record(&record).expect("reply");
    }
}

#[test]
fn a_suspend_repeats_the_identity_question_only_while_it_is_unanswered() {
    for route in [NativeGraphicsRoute::Direct, NativeGraphicsRoute::TerminalLimit] {
        for answered in [false, true] {
            let mut terminal = NativeTerminal::new_probing_for_test();
            terminal.graphics_route = route;
            if answered {
                answer_with(&mut terminal, b"\x1b[?0u\x1b[?62;22c");
            }
            let _written = terminal.take_output(usize::MAX).expect("output before the suspend");
            terminal.suspend(&std::sync::atomic::AtomicBool::new(false)).expect("suspend");
            terminal.resume().expect("resume");
            let written = terminal.take_output(usize::MAX).expect("output after the resume");
            let asked = written.windows(4).any(|bytes| bytes == b"\x1b[?u");
            assert_eq!(asked, !answered, "{route:?}");
            answer_with(&mut terminal, b"\x1b[?0u\x1b[?62;22c");
            assert!(terminal.identity.keyboard_protocol());
        }
    }
}

#[test]
fn a_terminal_that_hides_text_beside_pictures_stays_on_cells() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_with(&mut terminal, b"\x1bP>|xterm.js(5.6.0-beta)\x1b\\");
    assert_eq!(terminal.graphics_route, NativeGraphicsRoute::TerminalLimit);
    assert!(!terminal.graphics_probe_in_flight());
    assert!(!terminal.renders_kitty_graphics());

    answer_with(&mut terminal, b"\x1b[?62;22c");
    answer_with(&mut terminal, b"\x1b[1;1R\x1b[?62;22c");
    answer_with(&mut terminal, b"\x1b[?2026;2$y\x1b[?62;22c");
    assert!(terminal.synchronized_output_capability().is_some(), "frame marks need no pictures");
}

#[test]
fn tmux_keeps_its_declared_pictures_after_a_suspend_with_a_question_open() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.disable_graphics_probes();
    terminal.graphics_route = NativeGraphicsRoute::TmuxKitty;
    terminal.unanswered_da1_probes.clear();
    terminal.identity_asked = false;
    let generation = sytui_terminal::ProbeGeneration::new(1, "r".to_owned()).expect("generation");
    terminal.bind_host_route_witness(None, &generation).expect("bind");
    terminal.start_real_graphics_probes().expect("start");
    terminal.install_declared_graphics();
    assert!(terminal.renders_kitty_graphics());
    assert!(!terminal.unanswered_da1_probes.is_empty());

    terminal.suspend(&std::sync::atomic::AtomicBool::new(false)).expect("suspend");
    terminal.resume().expect("resume");
    assert!(terminal.renders_kitty_graphics());
}

#[test]
fn rex_stays_on_cells_until_pixels_are_asked_for() {
    for (opt_in, route) in
        [(false, NativeGraphicsRoute::TerminalLimit), (true, NativeGraphicsRoute::Direct)]
    {
        let mut terminal = NativeTerminal::new_probing_for_test();
        terminal.kitty_opt_in = opt_in;
        answer_with(&mut terminal, b"\x1bP>|rex 0.9.0\x1b\\");
        assert_eq!(terminal.graphics_route, route);
        assert_eq!(terminal.graphics_probe_in_flight(), opt_in);
    }
}

fn asks_background(terminal: &mut NativeTerminal) -> bool {
    let written = terminal.take_output(usize::MAX).expect("output");
    written.windows(6).any(|bytes| bytes == b"\x1b]11;?")
}

fn asked_terminal(behind_tmux: bool) -> NativeTerminal {
    let mut terminal = NativeTerminal::new_injected(80, 24, 4 * 1024 * 1024).expect("terminal");
    terminal.test_probe_session = true;
    terminal.vt_controls_allowed = true;
    terminal.graphics_route = NativeGraphicsRoute::Direct;
    terminal.behind_tmux = behind_tmux;
    terminal.start_real_graphics_probes().expect("start");
    terminal
}

#[test]
fn tmux_is_asked_for_its_colors_once_more_after_two_seconds() {
    for behind_tmux in [false, true] {
        let mut terminal = asked_terminal(behind_tmux);
        assert!(asks_background(&mut terminal));
        let start = terminal.runtime_kitty_clock.now_ms();
        for (after_ms, asked) in [(1_999, false), (2_000, behind_tmux), (9_000, false)] {
            terminal.set_runtime_kitty_time_for_test(start + after_ms);
            terminal.ask_due_default_colors().expect("poll");
            assert_eq!(asks_background(&mut terminal), asked, "tmux {behind_tmux}, {after_ms} ms");
        }
    }
}

#[test]
fn a_suspended_tmux_session_is_not_asked_for_its_colors() {
    let mut terminal = asked_terminal(true);
    terminal.suspend(&std::sync::atomic::AtomicBool::new(false)).expect("suspend");
    let _before = terminal.take_output(usize::MAX).expect("output before the suspend");
    let later = terminal.runtime_kitty_clock.now_ms() + 5_000;
    terminal.set_runtime_kitty_time_for_test(later);
    terminal.ask_due_default_colors().expect("poll");
    assert!(!asks_background(&mut terminal), "the shell would get the answer");
    terminal.resume().expect("resume");
    let _resumed = terminal.take_output(usize::MAX).expect("output after the resume");
    terminal.set_runtime_kitty_time_for_test(later + 2_000);
    terminal.ask_due_default_colors().expect("poll");
    assert!(asks_background(&mut terminal));
}

#[test]
fn a_theme_report_asks_for_the_background_and_only_that_answer_decides() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_with(&mut terminal, b"\x1b]11;rgb:0000/0000/0000\x1b\\\x1b[?2031;2$y\x1b[?62;22c");
    let _start = terminal.take_output(usize::MAX).expect("output");
    // Ghostty reports "light" (2) on a dark background.
    answer_with(&mut terminal, b"\x1b[?997;2n");
    assert_eq!(terminal.default_colors().1, Some([0, 0, 0]));
    assert!(asks_background(&mut terminal));
    answer_with(&mut terminal, b"\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;22c");
    assert_eq!(terminal.default_colors().1, Some([255, 255, 255]));
}

#[test]
fn a_return_of_focus_asks_only_a_terminal_that_tells_colors_but_not_their_change() {
    for (answers, asked) in [
        (&b"\x1b]11;rgb:0000/0000/0000\x1b\\\x1b[?2031;0$y\x1b[?62;22c"[..], true),
        (&b"\x1b]11;rgb:0000/0000/0000\x1b\\\x1b[?2031;2$y\x1b[?62;22c"[..], false),
        (&b"\x1b[?62;22c"[..], false),
    ] {
        let mut terminal = NativeTerminal::new_probing_for_test();
        answer_with(&mut terminal, answers);
        let _start = terminal.take_output(usize::MAX).expect("output");
        answer_with(&mut terminal, b"\x1b[I");
        assert_eq!(asks_background(&mut terminal), asked, "{}", answers.escape_ascii());
    }
}

/// Answer as Kitty does: every question by itself, DA1 requests included.
fn answer_like_kitty(terminal: &mut NativeTerminal, written: &str) {
    answer_as(terminal, written, "kitty(0.49.2)", None);
}

/// Answer as a terminal called `name` that ignores the question `ignored`.
fn answer_as(terminal: &mut NativeTerminal, written: &str, name: &str, ignored: Option<&str>) {
    use std::fmt::Write as _;

    let mut replies = String::new();
    let mut cursor = "1;1";
    let mut deleted = false;
    for query in written.split('\x1b') {
        if ignored.is_some_and(|ignored| query.strip_prefix('[') == Some(ignored)) {
        } else if query == "[>q" {
            write!(replies, "\x1bP>|{name}\x1b\\").expect("reply");
        } else if query == "[c" {
            replies.push_str("\x1b[?62;52c");
        } else if let Some(position) = query.strip_prefix('[').and_then(|q| q.strip_suffix('H')) {
            cursor = position;
        } else if query == "[6n" {
            write!(replies, "\x1b[{cursor}R").expect("reply");
        } else if query == "[?2026$p" {
            replies.push_str("\x1b[?2026;2$y");
        } else if query == "[14t" {
            let (rows, columns) = (terminal.session_size().rows, terminal.session_size().columns);
            let (height, width) = (u32::from(rows) * 16, u32::from(columns) * 8);
            write!(replies, "\x1b[4;{height};{width}t").expect("reply");
        } else if query == "[16t" {
            replies.push_str("\x1b[6;16;8t");
        } else if let Some(graphics) = query.strip_prefix("_G") {
            let keys = graphics.split(';').next().unwrap_or_default();
            let key = |name| keys.split(',').find(|key: &&str| key.starts_with(name));
            deleted |= keys.starts_with("a=d");
            if let Some(image) = key("i=") {
                let placement = key("p=").map(|placement| format!(",{placement}"));
                let placement = placement.unwrap_or_default();
                // Kitty repeats the keys of a feature question, which is how it says it knows them.
                let feature = keys.split_once(",e=").map(|(_, keys)| format!(",e={keys}"));
                let feature = feature.unwrap_or_default();
                let answer = if deleted && keys.starts_with("a=p") { "ENOENT" } else { "OK" };
                write!(replies, "\x1b_Gi={}{placement}{feature};{answer}\x1b\\", &image[2..])
                    .expect("reply");
            }
        }
    }
    answer_with(terminal, replies.as_bytes());
}

#[test]
fn a_kitty_start_sends_only_the_da1_requests_written_before_it_said_who_it_is() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let mut all = String::new();
    let mut writes = 0;
    // The identity question went out before the harness dropped its DA1 from the queue.
    terminal.unanswered_da1_probes.push_front(None);
    for _ in 0..32 {
        let written = terminal.take_output(usize::MAX).expect("output");
        if written.is_empty() {
            break;
        }
        let written = String::from_utf8_lossy(&written).into_owned();
        answer_like_kitty(&mut terminal, &written);
        all.push_str(&written);
        writes += 1;
    }
    // Each write costs a round trip on a slow link.
    assert!(writes <= 3, "{writes} question writes: {all:?}");
    for question in ["\x1b[14t", "\x1b[16t", "e=T", "e=p", "o=z", "a=f", "t=t"] {
        assert_eq!(all.matches(question).count(), 1, "{question:?} once: {all:?}");
    }
    assert!(all.contains("f=32"), "the graphics proof ran: {all:?}");
    let requests = all.matches("\x1b[c").count();
    assert!(requests <= 3, "{requests} DA1 requests: {all:?}");
    assert!(
        terminal
            .geometry_probe
            .as_ref()
            .and_then(sytui_terminal::GeometryProbe::window_pixels)
            .is_some()
    );
    assert!(terminal.has_current_cursor_proof());
}

#[test]
fn a_lost_kitty_answer_makes_the_later_questions_go_out_again() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_with(&mut terminal, b"\x1bP>|kitty(0.49.2)\x1b\\");
    let mut written = String::new();
    for _ in 0..8 {
        written = String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output"))
            .into_owned();
        if written.contains("\x1b[14t") {
            break;
        }
        answer_like_kitty(&mut terminal, &written);
    }
    assert!(written.contains("a=q"), "asked together: {written:?}");
    // The pixel size and everything behind it is lost.
    let (heard, _lost) = written.split_once("\x1b[14t").expect("size question");
    answer_like_kitty(&mut terminal, heard);

    let mut again = String::new();
    for _ in 0..32 {
        let written = String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output"))
            .into_owned();
        if written.is_empty() {
            if terminal.next_probe_deadline().is_none() {
                break;
            }
            expire_armed_probe(&mut terminal);
            continue;
        }
        answer_like_kitty(&mut terminal, &written);
        again.push_str(&written);
    }
    assert!(again.contains("a=q") && again.contains("a=f"), "asked again: {again:?}");
    assert!(terminal.next_probe_deadline().is_none(), "the start settles");
}

#[test]
fn a_resize_over_an_open_size_query_on_kitty_marks_where_the_old_answers_end() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_with(&mut terminal, b"\x1bP>|kitty(0.49.2)\x1b\\");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;2$")).expect("mode reply");
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    let first = terminal.take_output(usize::MAX).expect("first queries");
    let first = String::from_utf8_lossy(&first).into_owned();
    let (_, asked_after_size) = first.split_once("\x1b[14t").expect("size question");

    terminal.resize(100, 30).expect("resize");
    let output = terminal.take_output(usize::MAX).expect("restarted queries");
    assert!(output.starts_with(b"\x1b[c"), "{:?}", String::from_utf8_lossy(&output));
    // The old size arrives first and is not taken for the new one.
    answer_with(&mut terminal, b"\x1b[4;384;640t");
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_none());
    answer_like_kitty(&mut terminal, asked_after_size);
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_none());
    answer_with(&mut terminal, b"\x1b[?62c");
    let mut written = String::from_utf8_lossy(&output[3..]).into_owned();
    for _ in 0..32 {
        answer_like_kitty(&mut terminal, &written);
        written = String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output"))
            .into_owned();
    }
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_some());
}

#[test]
#[cfg(not(windows))]
fn a_terminal_that_may_ignore_a_question_gets_them_together_each_with_its_own_da1() {
    for ignored in [None, Some("16t")] {
        let mut terminal = NativeTerminal::new_probing_for_test();
        let mut all = String::new();
        let mut writes = 0;
        terminal.unanswered_da1_probes.push_front(None);
        for _ in 0..32 {
            let written = terminal.take_output(usize::MAX).expect("output");
            if written.is_empty() {
                break;
            }
            let written = String::from_utf8_lossy(&written).into_owned();
            answer_as(&mut terminal, &written, "WezTerm 20240203", ignored);
            all.push_str(&written);
            writes += 1;
        }
        assert!(writes <= 3, "{ignored:?}: {writes} question writes: {all:?}");
        for question in ["\x1b[14t", "\x1b[16t", "e=T", "o=z", "a=f", "t=t"] {
            assert_eq!(all.matches(question).count(), 1, "{ignored:?} {question:?}: {all:?}");
        }
        assert!(terminal.next_probe_deadline().is_none(), "{ignored:?}: the start settles");
        assert!(terminal.kitty_static_probe.as_ref().is_some_and(|probe| probe.is_complete()));
    }
}
