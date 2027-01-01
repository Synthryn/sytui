//! `TMUX` is inherited by a window opened from a tmux shell; the terminal's own name decides.

use sytui_terminal::ProbeGeneration;

use super::super::{NativeGraphicsRoute, NativeTerminal};
use super::probes::answer_with;
use super::start_batch::answer_as;

/// A session started with `route` read from the environment, `TMUX` set or not, before the
/// terminal has answered anything.
fn started(route: NativeGraphicsRoute, tmux: bool, outside: NativeGraphicsRoute) -> NativeTerminal {
    let mut terminal = NativeTerminal::new_injected(80, 24, 4 * 1024 * 1024).expect("terminal");
    // An injected session starts at generation 0, which never holds a proof.
    let generation = ProbeGeneration::new(1, "r".to_owned()).expect("generation");
    terminal.bind_host_route_witness(None, &generation).expect("bind");
    terminal.test_probe_session = true;
    terminal.vt_controls_allowed = true;
    terminal.graphics_route = route;
    terminal.behind_tmux = tmux;
    terminal.note_route_outside_tmux(outside);
    terminal.start_real_graphics_probes().expect("start");
    terminal.install_declared_graphics();
    terminal
}

/// Answers as `name` until the start asks nothing more; returns everything it wrote.
fn answered_by(terminal: &mut NativeTerminal, name: &str) -> String {
    let mut all = String::new();
    for _ in 0..32 {
        let written = terminal.take_output(usize::MAX).expect("output");
        let written = String::from_utf8_lossy(&written).into_owned();
        answer_as(terminal, &written, name, None);
        all.push_str(&written);
    }
    all
}

#[test]
fn a_terminal_that_is_not_tmux_proves_its_pictures_although_tmux_is_set() {
    for route in [NativeGraphicsRoute::Multiplexer, NativeGraphicsRoute::TmuxKitty] {
        for outside in [NativeGraphicsRoute::Direct, NativeGraphicsRoute::Ssh] {
            let mut terminal = started(route, true, outside);
            assert!(!terminal.renders_kitty_graphics(), "{route:?} before the answer");
            let written = answered_by(&mut terminal, "kitty(0.49.2)");
            assert_eq!(terminal.graphics_route, outside);
            assert!(!terminal.behind_tmux);
            assert!(terminal.renders_kitty_graphics(), "{route:?}: {written:?}");
            assert!(terminal.synchronized_output_capability().is_some(), "{route:?}");
            assert!(terminal.has_current_cursor_proof(), "{route:?}");
            assert!(!written.contains("\x1bPtmux;"), "{written:?}");
        }
    }
}

#[test]
fn a_terminal_inside_another_multiplexer_stays_on_cells() {
    let mut terminal =
        started(NativeGraphicsRoute::TmuxKitty, true, NativeGraphicsRoute::Multiplexer);
    let written = answered_by(&mut terminal, "Zellij(0.44.0)");
    assert_eq!(terminal.graphics_route, NativeGraphicsRoute::Multiplexer);
    assert!(!terminal.renders_kitty_graphics() && !terminal.awaits_tmux_name());
    assert!(!written.contains("a=q"), "{written:?}");
}

#[test]
fn tmux_keeps_its_route() {
    for (route, pictures) in
        [(NativeGraphicsRoute::Multiplexer, false), (NativeGraphicsRoute::TmuxKitty, true)]
    {
        let mut terminal = started(route, true, NativeGraphicsRoute::Direct);
        let written = answered_by(&mut terminal, "tmux 3.8a");
        assert_eq!(terminal.graphics_route, route);
        assert!(terminal.behind_tmux);
        assert_eq!(terminal.renders_kitty_graphics(), pictures);
        assert!(!written.contains("\x1b_G"), "{written:?}");
    }
}

#[test]
fn declared_pictures_wait_until_the_terminal_has_answered() {
    let mut terminal = started(NativeGraphicsRoute::TmuxKitty, true, NativeGraphicsRoute::Direct);
    assert!(terminal.holds_first_frame());
    assert_eq!(terminal.graphics_proof(), "holding");
    answer_with(&mut terminal, b"\x1b[?2031;2$y");
    assert!(!terminal.renders_kitty_graphics(), "an answer without a name");
    // tmux before 3.2 has no name to give and answers only what stands behind the question.
    answer_with(&mut terminal, b"\x1b[?1;2c");
    assert!(terminal.renders_kitty_graphics());
    assert!(!terminal.holds_first_frame());
}

#[test]
fn a_terminal_that_never_answers_gets_its_first_frame_in_cells() {
    let terminal = started(NativeGraphicsRoute::TmuxKitty, true, NativeGraphicsRoute::Direct);
    assert!(terminal.holds_first_frame());
    let later = terminal.runtime_kitty_clock.now_ms() + 150;
    terminal.set_runtime_kitty_time_for_test(later);
    assert!(!terminal.holds_first_frame());
    assert!(!terminal.renders_kitty_graphics());
}

#[test]
fn tmux_at_the_other_end_of_ssh_is_asked_for_no_picture() {
    let mut terminal = started(NativeGraphicsRoute::Ssh, false, NativeGraphicsRoute::Ssh);
    let written = answered_by(&mut terminal, "tmux 3.8a");
    assert!(!written.contains("\x1b_G"), "{written:?}");
    assert!(terminal.settled_on_cells());
    terminal.resize(100, 30).expect("resize");
    let written = answered_by(&mut terminal, "tmux 3.8a");
    assert!(!written.contains("\x1b_G"), "{written:?}");
    assert!(terminal.settled_on_cells() && terminal.has_current_cursor_proof());
}

/// Alacritty and Apple Terminal give no version. Their secondary attributes are not tmux's.
#[test]
fn a_terminal_without_a_version_is_told_from_tmux_by_its_secondary_attributes() {
    for (attributes, tmux) in [("0;1301;0", false), ("1;95;0", false), ("84;0;0", true)] {
        for route in [NativeGraphicsRoute::Multiplexer, NativeGraphicsRoute::TmuxKitty] {
            let mut terminal = started(route, true, NativeGraphicsRoute::Direct);
            answer_with(&mut terminal, format!("\x1b[>{attributes}c").as_bytes());
            answer_with(&mut terminal, b"\x1b[?6c");
            assert_eq!(terminal.behind_tmux, tmux, "{attributes}, {route:?}");
            let shown = tmux && route == NativeGraphicsRoute::TmuxKitty;
            assert_eq!(terminal.renders_kitty_graphics(), shown, "{attributes}, {route:?}");
        }
    }
}

/// tmux 3.4 reads `DCS $ q m` as a picture and then drops pictures sent around it. A terminal that
/// only inherited `TMUX` names itself and is asked everything.
#[test]
fn tmux_is_asked_for_the_cursor_shape_and_for_no_attribute() {
    for (named, attributes) in [(false, false), (true, true)] {
        let mut terminal =
            started(NativeGraphicsRoute::TmuxKitty, true, NativeGraphicsRoute::Direct);
        let _startup = terminal.take_output(usize::MAX).expect("startup output");
        terminal.named = named;
        terminal.identity_asked = false;
        terminal.ask_terminal_identity().expect("identity questions");
        let written = terminal.take_output(usize::MAX).expect("output");
        let written = String::from_utf8_lossy(&written);
        assert_eq!(written.contains("\x1bP$qm"), attributes, "{written:?}");
        assert!(written.contains("\x1bP$q q"), "{written:?}");
    }
}
