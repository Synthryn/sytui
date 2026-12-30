//! Rex answers the graphics questions in every version; its version decides whether they count.

use sytui_terminal::ProbeGeneration;

use super::super::{NativeGraphicsRoute, NativeTerminal};
use super::probes::answer_with;
use super::start_batch::answer_as;

/// A session started in a Rex pane, on the route its environment gives.
fn started(route: NativeGraphicsRoute, opt_in: bool) -> NativeTerminal {
    let mut terminal = NativeTerminal::new_injected(80, 24, 4 * 1024 * 1024).expect("terminal");
    // An injected session starts at generation 0, which never holds a proof.
    let generation = ProbeGeneration::new(1, "r".to_owned()).expect("generation");
    terminal.bind_host_route_witness(None, &generation).expect("bind");
    terminal.test_probe_session = true;
    terminal.vt_controls_allowed = true;
    terminal.graphics_route = route;
    terminal.rex_variables = true;
    terminal.kitty_opt_in = opt_in;
    terminal.behind_tmux =
        matches!(route, NativeGraphicsRoute::Multiplexer | NativeGraphicsRoute::TmuxKitty);
    terminal.note_route_outside_tmux(NativeGraphicsRoute::Direct);
    terminal.start_real_graphics_probes().expect("start");
    terminal.install_declared_graphics();
    terminal
}

fn answer_all(terminal: &mut NativeTerminal, name: &str) {
    for _ in 0..32 {
        let written = terminal.take_output(usize::MAX).expect("output");
        answer_as(terminal, &String::from_utf8_lossy(&written), name, None);
    }
}

#[test]
fn a_rex_known_to_draw_pictures_gets_them_and_an_older_one_only_when_asked_for() {
    for route in [NativeGraphicsRoute::Direct, NativeGraphicsRoute::Ssh] {
        for (name, opt_in, pictures) in [
            ("rex 1.0.1", false, true),
            ("rex 1.1.0-preview.1", false, true),
            ("rex 1.0.0", false, false),
            ("rex 0.9.0", false, false),
            ("rex 0.9.0", true, true),
        ] {
            let mut terminal = started(route, opt_in);
            answer_all(&mut terminal, name);
            assert_eq!(terminal.renders_kitty_graphics(), pictures, "{name} {route:?} {opt_in}");
            let expected = if pictures { route } else { NativeGraphicsRoute::TerminalLimit };
            assert_eq!(terminal.graphics_route, expected, "{name}");
            assert!(terminal.synchronized_output_capability().is_some(), "{name}");
            assert!(terminal.has_current_cursor_proof(), "{name}");
        }
    }
}

#[test]
fn a_rex_that_answers_without_its_version_stays_on_cells() {
    for (opt_in, route) in
        [(false, NativeGraphicsRoute::TerminalLimit), (true, NativeGraphicsRoute::Direct)]
    {
        let mut terminal = started(NativeGraphicsRoute::Direct, opt_in);
        answer_with(&mut terminal, b"\x1b[?0u");
        assert_eq!(terminal.graphics_route, NativeGraphicsRoute::Direct, "still to be named");
        answer_with(&mut terminal, b"\x1b[?62;22c");
        assert_eq!(terminal.graphics_route, route);
        assert_eq!(terminal.kitty_probe.is_some(), opt_in);
    }
}

#[test]
fn a_kitty_opened_from_a_rex_pane_draws_pictures() {
    let mut terminal = started(NativeGraphicsRoute::Direct, false);
    answer_all(&mut terminal, "kitty(0.49.2)");
    assert!(terminal.renders_kitty_graphics());
}

#[test]
fn a_tmux_in_a_rex_pane_keeps_its_route_and_a_rex_opened_from_tmux_gets_pictures() {
    for (route, pictures) in
        [(NativeGraphicsRoute::Multiplexer, false), (NativeGraphicsRoute::TmuxKitty, true)]
    {
        let mut inner_tmux = started(route, pictures);
        answer_all(&mut inner_tmux, "tmux 3.8a");
        assert_eq!(inner_tmux.graphics_route, route);
        assert_eq!(inner_tmux.renders_kitty_graphics(), pictures);

        let mut inherited = started(route, pictures);
        answer_all(&mut inherited, "rex 1.0.1");
        assert_eq!(inherited.graphics_route, NativeGraphicsRoute::Direct);
        assert!(inherited.renders_kitty_graphics() && !inherited.behind_tmux);
    }
    let mut old = started(NativeGraphicsRoute::Multiplexer, false);
    answer_all(&mut old, "rex 0.9.0");
    assert_eq!(old.graphics_route, NativeGraphicsRoute::TerminalLimit);
}
