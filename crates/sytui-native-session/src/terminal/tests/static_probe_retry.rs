use sytui_terminal::{
    CapabilityEvidence, GeometryProbeKind, InputEvent, InputReplyKind, KittyFrameEnvelope,
    KittyStaticFeature, TerminalInputEvent,
};

use super::super::{GraphicsRoute, NativeTerminal};

fn reply(
    terminal: &NativeTerminal,
    kind: InputReplyKind,
    command: &str,
    payload: &str,
) -> TerminalInputEvent {
    let generation = terminal.probe_generation();
    TerminalInputEvent {
        session_generation: generation.session(),
        route_generation: generation.route().to_owned(),
        event: InputEvent::Reply { kind, command: command.to_owned(), payload: payload.to_owned() },
    }
}

fn observe(terminal: &mut NativeTerminal, kind: InputReplyKind, command: &str, payload: &str) {
    let record = reply(terminal, kind, command, payload);
    terminal.observe_probe_record(&record).expect("reply");
}

/// The key a Kitty terminal replies under to the newest graphics query in `output`: the image
/// and the last placement, or the frame number of a frame edit.
fn kitty_reply_command(output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(output);
    let query = text.rsplit("\x1b_G").next().filter(|_| text.contains("\x1b_G"))?;
    let fields: Vec<&str> = query.split([';', '\x1b']).next()?.split(',').collect();
    let pick = |prefix: &str| fields.iter().find(|field| field.starts_with(prefix)).copied();
    let last = if fields.contains(&"a=f") { pick("r=") } else { pick("p=") };
    Some(["G", pick("i=")?, last.map_or("", |_| ","), last.unwrap_or("")].concat())
}

/// Leaves the first static stage unanswered and returns the display query it wrote.
fn terminal_at_first_static_stage() -> (NativeTerminal, Vec<u8>) {
    let mut terminal = NativeTerminal::new_probing_for_test();
    observe(&mut terminal, InputReplyKind::Csi, "c", "62;22");
    observe(&mut terminal, InputReplyKind::Csi, "y", "2026;2");
    observe(&mut terminal, InputReplyKind::Csi, "t", "4;480;640");
    observe(&mut terminal, InputReplyKind::Csi, "t", "6;16;8");
    assert!(
        terminal
            .geometry_probe
            .as_ref()
            .is_some_and(|probe| !probe.is_active(GeometryProbeKind::CellDimensions))
    );
    for _ in 0..2 {
        let output = terminal.take_output(1 << 20).expect("query");
        let command = kitty_reply_command(&output).expect("a graphics query was written");
        observe(&mut terminal, InputReplyKind::Apc, &command, "OK");
    }
    let output = terminal.take_output(1 << 20).expect("static query");
    assert!(String::from_utf8_lossy(&output).contains("\x1b_Ga=T,"), "the display stage is asked");
    (terminal, output)
}

fn static_image(terminal: &NativeTerminal) -> u32 {
    terminal.kitty_static_probe.as_ref().expect("static proof").image_id().get()
}

fn expire(terminal: &mut NativeTerminal) {
    let wait = terminal.next_probe_deadline().expect("the stage arms a deadline");
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).expect("ms"));
    terminal.poll_overdue_probe_deadline();
}

#[test]
fn a_quiet_display_stage_starts_a_fresh_proof_that_can_still_complete() {
    let (mut terminal, _display) = terminal_at_first_static_stage();
    let first = static_image(&terminal);
    expire(&mut terminal);

    let second = static_image(&terminal);
    assert_ne!(first, second, "a late reply to the first proof cannot answer the second");
    assert!(!terminal.kitty_static_probe.as_ref().expect("proof").is_finished());
    let output = terminal.take_output(1 << 20).expect("restarted proof");
    assert!(
        String::from_utf8_lossy(&output).contains("\x1b_Ga=T,"),
        "the display stage is asked again"
    );

    let mut pending = output;
    for payload in ["OK", "OK", "ENOENT:image not found"] {
        let command = kitty_reply_command(&pending)
            .unwrap_or_else(|| panic!("stage query in {:?}", String::from_utf8_lossy(&pending)));
        observe(&mut terminal, InputReplyKind::Apc, &command, payload);
        pending = terminal.take_output(1 << 20).expect("next stage");
    }
    let proof = terminal.kitty_static_probe.as_ref().expect("proof");
    assert!(proof.is_complete(), "the restarted proof settled every stage");
    assert_eq!(terminal.static_probe_retries, 1);
}

#[test]
fn a_proof_quiet_every_time_gives_up_after_its_retries() {
    let (mut terminal, _display) = terminal_at_first_static_stage();
    expire(&mut terminal);
    expire(&mut terminal);
    expire(&mut terminal);
    let proof = terminal.kitty_static_probe.as_ref().expect("proof");
    assert!(proof.is_finished() && !proof.is_complete());
    assert_eq!(terminal.static_probe_retries, 2);
    assert!(!terminal.renders_kitty_graphics());
}

#[test]
fn a_refused_display_stage_is_not_asked_again() {
    let (mut terminal, display) = terminal_at_first_static_stage();
    let command = kitty_reply_command(&display).expect("display query");
    observe(&mut terminal, InputReplyKind::Apc, &command, "EINVAL:refused");
    let proof = terminal.kitty_static_probe.as_ref().expect("proof");
    assert_eq!(
        proof.profile().evidence(KittyStaticFeature::Placement).state,
        CapabilityEvidence::Unsupported
    );
    assert_eq!(terminal.static_probe_retries, 0);
}

#[test]
fn a_resize_gives_the_new_proof_its_retries_back() {
    let (mut terminal, _display) = terminal_at_first_static_stage();
    expire(&mut terminal);
    assert_eq!(terminal.static_probe_retries, 1);
    terminal.resize(100, 30).expect("resize");
    assert_eq!(terminal.static_probe_retries, 0);
}

#[test]
fn a_stage_without_a_picture_answer_ends_at_its_device_attributes() {
    let (mut terminal, display) = terminal_at_first_static_stage();
    let command = kitty_reply_command(&display).expect("display query");
    observe(&mut terminal, InputReplyKind::Apc, &command, "OK");
    let _ = terminal.take_output(1 << 20).expect("frame edit query");
    // The attributes behind the mode, size, graphics and display queries end nothing newer.
    for _ in 0..6 {
        observe(&mut terminal, InputReplyKind::Csi, "c", "62;22");
    }
    assert_eq!(terminal.take_output(1 << 20).expect("still waiting"), [] as [u8; 0]);
    // The frame edit gets none but its attributes: the proof moves on without the deadline.
    observe(&mut terminal, InputReplyKind::Csi, "c", "62;22");
    let output = terminal.take_output(1 << 20).expect("cleanup stage");
    assert!(String::from_utf8_lossy(&output).contains("\x1b_Ga=d,"));
}

#[test]
fn a_proof_answered_in_the_terminal_s_order_passes() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let device = |terminal: &mut NativeTerminal| {
        observe(terminal, InputReplyKind::Csi, "c", "62;22");
    };
    device(&mut terminal);
    for (command, payload) in [("y", "2026;2"), ("t", "4;480;640"), ("t", "6;16;8")] {
        observe(&mut terminal, InputReplyKind::Csi, command, payload);
        device(&mut terminal);
    }
    // Each graphics answer is followed by the answer to its attributes request.
    for _ in 0..16 {
        let output = terminal.take_output(1 << 20).expect("query");
        let Some(command) = kitty_reply_command(&output) else { break };
        // The last stage places the image it just deleted, which has to fail.
        let deleted = String::from_utf8_lossy(&output).contains("a=d,");
        let payload = if deleted { "ENOENT:image not found" } else { "OK" };
        observe(&mut terminal, InputReplyKind::Apc, &command, payload);
        device(&mut terminal);
    }
    let proof = terminal.kitty_static_probe.as_ref().expect("static proof");
    assert!(proof.is_complete(), "every stage passed");
}

#[test]
fn a_size_answer_after_its_deadline_turns_on_proven_graphics() {
    late_sizes_turn_on_graphics(expire);
}

#[test]
fn a_size_answer_overtaken_by_device_attributes_turns_on_proven_graphics() {
    late_sizes_turn_on_graphics(|terminal| observe(terminal, InputReplyKind::Csi, "c", "62;22"));
}

/// Graphics are trusted only on a bound session, so its start-up questions are asked on one.
fn bound_probing_terminal() -> NativeTerminal {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.disable_graphics_probes();
    terminal.unanswered_da1_probes.clear();
    terminal.identity_asked = false;
    let generation = sytui_terminal::ProbeGeneration::new(1, "r".to_owned()).expect("generation");
    terminal.bind_host_route_witness(None, &generation).expect("bind");
    terminal.start_real_graphics_probes().expect("start-up probes");
    terminal.unanswered_da1_probes.pop_front();
    terminal
}

/// Proves graphics while `give_up` ends each size question unanswered, then answers the sizes.
fn late_sizes_turn_on_graphics(give_up: fn(&mut NativeTerminal)) {
    let mut terminal = bound_probing_terminal();
    observe(&mut terminal, InputReplyKind::Csi, "c", "62;22");
    observe(&mut terminal, InputReplyKind::Csi, "y", "2026;2");
    // The start-up batch holds graphics guards of its own; the proof is asked after the sizes.
    terminal.take_output(1 << 20).expect("start-up queries");
    let mut pending = Vec::new();
    while kitty_reply_command(&pending).is_none() {
        give_up(&mut terminal);
        pending = terminal.take_output(1 << 20).expect("next query");
    }
    while let Some(command) = kitty_reply_command(&pending) {
        let deleted = String::from_utf8_lossy(&pending).contains("a=d");
        let payload = if deleted { "ENOENT:image not found" } else { "OK" };
        observe(&mut terminal, InputReplyKind::Apc, &command, payload);
        pending = terminal.take_output(1 << 20).expect("next query");
    }
    assert!(terminal.kitty_static_probe.as_ref().expect("proof").is_complete());
    assert!(!terminal.renders_kitty_graphics(), "the cell size is unknown");
    observe(&mut terminal, InputReplyKind::Csi, "t", "4;384;640");
    observe(&mut terminal, InputReplyKind::Csi, "t", "6;16;8");
    assert!(terminal.renders_kitty_graphics());
}

#[test]
fn a_partial_frame_on_another_route_leaves_the_screen_unpainted_for_every_route() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let cells = GraphicsRoute { renders_kitty: false, reuploads: 0 };
    let pixels = GraphicsRoute { renders_kitty: true, reuploads: 0 };
    let mut painted = |route, full_frame| {
        terminal.note_painted_frame(route, full_frame);
        terminal.observation().painted_backend
    };
    assert_eq!(painted(cells, false), None);
    assert_eq!(painted(cells, true).as_deref(), Some("cell"));
    assert_eq!(painted(cells, false).as_deref(), Some("cell"));
    assert_eq!(painted(pixels, false), None);
    assert_eq!(painted(pixels, true).as_deref(), Some("kitty"));
}

#[test]
fn a_changed_route_is_repainted_whole_and_only_once() {
    let mut terminal = bound_probing_terminal();
    assert!(!terminal.route_needs_repaint(), "nothing is painted yet");
    let cells = terminal.graphics_route();
    terminal.note_painted_frame(cells, true);
    assert!(!terminal.route_needs_repaint());

    terminal.graphics_reupload_generation += 1;
    assert!(terminal.route_needs_repaint());
    let again = terminal.graphics_route();
    terminal.note_painted_frame(again, true);
    assert!(!terminal.route_needs_repaint(), "one complete frame is enough");
}

/// Let the device attributes overtake queries until one containing `wanted` is written.
fn silent_until(terminal: &mut NativeTerminal, wanted: &str) -> Option<String> {
    for _ in 0..32 {
        let output = terminal.take_output(1 << 20).expect("query");
        let text = String::from_utf8_lossy(&output);
        if text.contains(wanted) {
            return Some(text.into_owned());
        }
        observe(terminal, InputReplyKind::Csi, "c", "62;22");
    }
    None
}

/// Answer a cursor stage the way a terminal that placed (or freed) the picture does.
fn report_cursor(terminal: &mut NativeTerminal, query: &str, down: u16, right: u16) {
    let position = query.split("\x1b7\x1b[").nth(1).and_then(|rest| rest.split('H').next());
    let (row, column) = position.and_then(|at| at.split_once(';')).expect("known cell");
    let row = row.parse::<u16>().expect("row") + down;
    let column = column.parse::<u16>().expect("column") + right;
    observe(terminal, InputReplyKind::Csi, "R", &format!("{row};{column}"));
}

#[test]
fn a_silent_wezterm_is_proven_by_the_cursor_and_waited_for_no_longer() {
    let mut terminal = bound_probing_terminal();
    observe(&mut terminal, InputReplyKind::Dcs, ">|WezTerm 20240203", "");
    observe(&mut terminal, InputReplyKind::Csi, "c", "62;22");
    observe(&mut terminal, InputReplyKind::Csi, "y", "2026;2");
    observe(&mut terminal, InputReplyKind::Csi, "t", "4;384;640");
    observe(&mut terminal, InputReplyKind::Csi, "t", "6;16;8");
    // It answers the graphics queries and then nothing about the placements.
    for _ in 0..8 {
        let output = terminal.take_output(1 << 20).expect("query");
        if String::from_utf8_lossy(&output).contains("\x1b_Ga=T,") {
            break;
        }
        match kitty_reply_command(&output) {
            Some(command) => observe(&mut terminal, InputReplyKind::Apc, &command, "OK"),
            None => observe(&mut terminal, InputReplyKind::Csi, "c", "62;22"),
        }
    }
    let place = silent_until(&mut terminal, "\x1b[6n\x1b8").expect("cursor stage");
    assert!(!terminal.renders_kitty_graphics());
    report_cursor(&mut terminal, &place, 2, 8);
    let cleanup = silent_until(&mut terminal, "\x1b[6n\x1b8").expect("cleanup stage");
    report_cursor(&mut terminal, &cleanup, 0, 0);
    assert!(terminal.renders_kitty_graphics());

    let frame = KittyFrameEnvelope::new(b"\x1b_Ga=T,i=7,p=1;AAAA\x1b\\".to_vec());
    let bridge = terminal.graphics.clone();
    terminal.retain_runtime_kitty_frame(&frame, bridge.clone(), bridge).expect("frame");
    assert!(terminal.runtime_kitty_frames.is_empty(), "no answer is expected");
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + 10_000);
    terminal.poll_overdue_probe_deadline();
    assert!(terminal.renders_kitty_graphics());

    // Until the new size is proven, answers are waited for again.
    terminal.resize(100, 30).expect("resize");
    let bridge = terminal.graphics.clone();
    terminal.retain_runtime_kitty_frame(&frame, bridge.clone(), bridge).expect("frame");
    assert!(!terminal.runtime_kitty_frames.is_empty());
}

#[test]
fn a_silent_terminal_without_that_name_stays_on_cells() {
    let (mut terminal, _display) = terminal_at_first_static_stage();
    assert_eq!(silent_until(&mut terminal, "\x1b[6n\x1b8"), None);
    assert!(!terminal.renders_kitty_graphics());
}

#[test]
fn the_first_frame_waits_for_the_startup_probes_at_most_the_ceiling() {
    let terminal = NativeTerminal::new_probing_for_test();
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now);
    assert!(terminal.holds_first_frame());
    terminal.set_runtime_kitty_time_for_test(now + 149);
    assert!(terminal.holds_first_frame());
    terminal.set_runtime_kitty_time_for_test(now + 150);
    assert!(!terminal.holds_first_frame(), "a silent terminal gets its page");

    let mut terminal = NativeTerminal::new_probing_for_test();
    let route = terminal.graphics_route();
    terminal.note_painted_frame(route, true);
    assert!(!terminal.holds_first_frame(), "later frames never wait");
}

#[test]
fn a_complete_frame_leaves_the_proof_image_on_the_terminal() {
    let (mut terminal, _display) = terminal_at_first_static_stage();
    assert!(terminal.static_probe_image_resident());
    // ED 2 would free the image; erasing below the home cell blanks the same screen.
    assert_eq!(
        terminal.frame_cells(b"\x1b[?2026h\x1b[2J\x1b[HX").as_deref(),
        Some(b"\x1b[?2026h\x1b[H\x1b[J\x1b[HX".as_slice())
    );
    assert_eq!(terminal.frame_cells(b"\x1b[3;1HX"), None, "a partial frame clears nothing");

    let mut terminal = NativeTerminal::new_probing_for_test();
    assert!(!terminal.static_probe_image_resident());
    assert_eq!(terminal.frame_cells(b"\x1b[2J\x1b[HX"), None);
}
