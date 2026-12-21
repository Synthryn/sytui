use super::*;
use sytui_terminal::TransferRoute;

/// Each environment marker set with its expected transfer route and probe permission.
fn route_markers() -> [(NativeGraphicsRoute, TransferRoute, bool); 15] {
    [
        (NativeGraphicsRoute::from_environment(|_| false, false), TransferRoute::Local, true),
        (
            NativeGraphicsRoute::from_environment(|name| name == "SSH_CONNECTION", false),
            TransferRoute::Ssh,
            true,
        ),
        (
            NativeGraphicsRoute::from_environment(
                |name| name == "TMUX" || name == "SSH_CONNECTION",
                false,
            ),
            TransferRoute::Multiplexer,
            false,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "STY", false),
            TransferRoute::Multiplexer,
            false,
        ),
        (
            NativeGraphicsRoute::from_environment(
                |name| name == "STY" || name == "SSH_CONNECTION",
                false,
            ),
            TransferRoute::Multiplexer,
            false,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "REX_BLOCK", false),
            TransferRoute::Multiplexer,
            false,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "REX_SESSION", false),
            TransferRoute::Multiplexer,
            false,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "REX_SERVER", false),
            TransferRoute::Multiplexer,
            false,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "REX_BLOCK", true),
            TransferRoute::Local,
            true,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "REX_SESSION", true),
            TransferRoute::Local,
            true,
        ),
        (
            NativeGraphicsRoute::from_environment(|name| name == "REX_SERVER", true),
            TransferRoute::Local,
            true,
        ),
        (
            NativeGraphicsRoute::from_environment(
                |name| name == "REX_SESSION" || name == "SSH_CONNECTION",
                true,
            ),
            TransferRoute::Ssh,
            true,
        ),
        (
            NativeGraphicsRoute::from_environment(
                |name| name == "REX_BLOCK" || name == "MOSH_CONNECTION",
                true,
            ),
            TransferRoute::Unsupported,
            false,
        ),
        (NativeGraphicsRoute::CellOverride, TransferRoute::Unsupported, false),
        (
            NativeGraphicsRoute::from_environment(
                |name| name == "MOSH_CONNECTION" || name == "SSH_CONNECTION" || name == "TMUX",
                true,
            ),
            TransferRoute::Unsupported,
            false,
        ),
    ]
}

#[test]
fn native_graphics_route_markers_are_explicit_and_do_not_infer_support() {
    use sytui_terminal::{KittyProbeCapabilities, ProbeGeneration};

    for (route, expected_transfer, probes_allowed) in route_markers() {
        assert_eq!(route.transfer_route(), expected_transfer);
        assert_eq!(route.allows_graphics_probe(), probes_allowed);
        let route_evidence = route.evidence(9);
        assert_eq!(route_evidence.evidence.session_generation, 9);
        assert!(route_evidence.evidence.is_current(9));
        assert!(!route_evidence.evidence.is_current(10));
        let generation = ProbeGeneration::new(9, route.generation_name()).expect("generation");
        assert!(
            !KittyProbeCapabilities::disabled(generation.clone(), route_evidence).supports_media(),
            "route evidence alone must not infer Kitty graphics"
        );
        assert_eq!(
            KittyProbeCapabilities::supported(generation, route_evidence).supports_media(),
            probes_allowed,
            "only an allowed, successful route probe may enable Kitty graphics"
        );
    }
}

#[test]
fn vector_graphics_evidence_tracks_host_witness_and_native_freshness_separately() {
    use sytui_terminal::ProbeGeneration;

    let mut terminal = NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("terminal");
    assert!(terminal.vector_graphics_evidence().is_none());
    terminal.enable_trusted_graphics_for_worker().expect("positive test proof");
    let first = host_route_witness("host-route-a", "host-generation-11", "epoch-21");
    let generation = terminal.probe_generation();
    terminal
        .bind_host_route_witness(Some(first.clone()), &generation)
        .expect("bind first host route");

    let evidence = terminal.vector_graphics_evidence().expect("current positive proof");
    assert_eq!(evidence.route, first.route);
    assert_eq!(evidence.route_generation, first.route_generation);
    assert_eq!(evidence.epoch, first.epoch);
    assert_eq!(evidence.native_session_generation, "7");
    assert_eq!(evidence.native_route_generation, "kitty");
    assert_eq!(evidence.resize_generation, "0");

    terminal.resize(20, 8).expect("resize");
    let resized = terminal.vector_graphics_evidence().expect("fresh post-resize proof");
    assert_eq!(resized.route, first.route);
    assert_eq!(resized.native_session_generation, "8");
    assert_eq!(resized.resize_generation, "1");

    terminal.test_graphics = false;
    let second = host_route_witness("host-route-b", "host-generation-12", "epoch-22");
    let generation = ProbeGeneration::new(8, "native-graphics-2").expect("new probe generation");
    terminal.bind_host_route_witness(Some(second), &generation).expect("rebind changed host route");
    assert!(terminal.trusted_graphics_evidence().is_none());
    assert!(terminal.vector_graphics_evidence().is_none());
}

#[test]
fn terminal_observation_keeps_its_route_and_resize_stamp_coherent() {
    use sytui_terminal::ProbeGeneration;

    let mut terminal = NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("terminal");
    let initial_generation = terminal.probe_generation();
    let initial = terminal.observation();
    assert!(initial.headless);
    assert_eq!(initial.color_depth, None);
    assert!(!initial.input_is_terminal);
    assert!(!initial.output_is_terminal);
    assert_eq!(initial.native_session_generation, initial_generation.session().to_string());
    assert_eq!(initial.native_route_generation, initial_generation.route());
    assert_eq!(initial.resize_generation, "0");
    assert_eq!(initial.host_route, None);
    assert_eq!(initial.host_route_generation, None);
    assert_eq!(initial.host_route_epoch, None);

    let first = host_route_witness("host-route-a", "host-generation-a", "host-epoch-a");
    terminal
        .bind_host_route_witness(Some(first.clone()), &initial_generation)
        .expect("bind first host route");
    let bound = terminal.observation();
    assert_eq!(bound.host_route.as_deref(), Some(first.route.as_str()));
    assert_eq!(bound.host_route_generation.as_deref(), Some(first.route_generation.as_str()));
    assert_eq!(bound.host_route_epoch.as_deref(), Some(first.epoch.as_str()));
    assert_eq!(bound.native_session_generation, terminal.probe_generation().session().to_string());
    assert_eq!(bound.native_route_generation, terminal.probe_generation().route());
    assert_eq!(bound.resize_generation, "0");

    terminal.resize(20, 8).expect("resize");
    let resized = terminal.observation();
    assert_eq!((resized.columns, resized.rows), (20, 8));
    assert_eq!(resized.host_route.as_deref(), Some(first.route.as_str()));
    assert_eq!(resized.host_route_generation.as_deref(), Some(first.route_generation.as_str()));
    assert_eq!(resized.host_route_epoch.as_deref(), Some(first.epoch.as_str()));
    assert_eq!(
        resized.native_session_generation,
        terminal.probe_generation().session().to_string()
    );
    assert_eq!(resized.native_route_generation, terminal.probe_generation().route());
    assert_eq!(resized.resize_generation, "1");

    let second = host_route_witness("host-route-b", "host-generation-b", "host-epoch-b");
    let generation =
        ProbeGeneration::new(terminal.probe_generation().session(), "native-graphics-2")
            .expect("replacement route generation");
    terminal
        .bind_host_route_witness(Some(second.clone()), &generation)
        .expect("bind replacement host route");
    let rebound = terminal.observation();
    assert_eq!(rebound.host_route.as_deref(), Some(second.route.as_str()));
    assert_eq!(rebound.host_route_generation.as_deref(), Some(second.route_generation.as_str()));
    assert_eq!(rebound.host_route_epoch.as_deref(), Some(second.epoch.as_str()));
    assert_eq!(rebound.native_session_generation, generation.session().to_string());
    assert_eq!(rebound.native_route_generation, generation.route());
    assert_eq!(rebound.resize_generation, "1");
    assert_eq!((rebound.columns, rebound.rows), (20, 8));
}

#[test]
fn host_route_rebind_uses_monotonic_native_probe_time() {
    use sytui_terminal::ProbeGeneration;

    let mut terminal = NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("terminal");
    let generation = ProbeGeneration::new(7, "prior-route").expect("generation");
    match &mut terminal.backend {
        NativeTerminalBackend::Injected { session, .. } => {
            session.reconnect_probes(generation, 5).expect("prior probe timestamp");
        }
        NativeTerminalBackend::Physical { .. } => unreachable!("injected terminal"),
    }
    terminal.set_runtime_kitty_time_for_test(6);

    terminal
        .bind_host_route_witness(
            Some(host_route_witness("host-route", "1", "1")),
            &ProbeGeneration::new(7, "native-graphics-1").expect("fresh generation"),
        )
        .expect("monotonic rebind");
    assert_eq!(terminal.probe_generation().route(), "native-graphics-1");
}

#[test]
fn unbound_headless_closed_and_explicit_negative_graphics_are_unknown() {
    use sytui_terminal::KittyProbeCapabilities;

    let mut terminal = NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("terminal");
    assert!(terminal.vector_graphics_evidence().is_none());
    terminal.enable_trusted_graphics_for_worker().expect("positive test proof");
    assert!(terminal.vector_graphics_evidence().is_none(), "unbound proof is unknown");

    let witness = host_route_witness("host-route", "1", "2");
    let generation = terminal.probe_generation();
    terminal.bind_host_route_witness(Some(witness), &generation).expect("bind host route");
    assert!(terminal.vector_graphics_evidence().is_some());
    terminal.test_graphics = false;
    assert!(terminal.vector_graphics_evidence().is_none(), "headless proof is unknown");
    terminal.test_graphics = true;
    terminal.refresh_trusted_graphics_for_worker().expect("refresh synthetic proof");

    let route = terminal.graphics_route.evidence(generation.session());
    terminal.trusted_graphics.as_mut().expect("trusted proof").graphics =
        KittyProbeCapabilities::disabled(generation, route);
    assert!(
        terminal.vector_graphics_evidence().is_none(),
        "negative proof is not positive evidence"
    );

    terminal.refresh_trusted_graphics_for_worker().expect("restore positive proof");
    assert!(terminal.vector_graphics_evidence().is_some());
    terminal.close().expect("close terminal");
    assert!(terminal.vector_graphics_evidence().is_none(), "closed terminal is unknown");
}

#[test]
fn stale_session_route_evidence_rejects_graphics_and_keeps_cell_output() {
    use sytui_terminal::ProbeGeneration;

    let mut terminal = NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("current test evidence");
    let next_generation = ProbeGeneration::new(8, "kitty").expect("next generation");
    match &mut terminal.backend {
        super::super::super::NativeTerminalBackend::Injected { session, .. } => {
            session.reconnect_probes(next_generation, 0).expect("new session generation");
        }
        super::super::super::NativeTerminalBackend::Physical { .. } => {
            unreachable!("injected session")
        }
    }

    terminal
        .write_committed_graphics_frame(
            b"cells",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect("stale session evidence falls back to cells");

    let output = terminal.take_output(usize::MAX).expect("cell output");
    assert_eq!(output, b"cells");
}

#[test]
fn route_mismatch_rejects_native_graphics_and_keeps_cell_output() {
    let mut terminal = NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("direct test evidence");
    terminal.graphics_route = NativeGraphicsRoute::Ssh;

    terminal
        .write_committed_graphics_frame(
            b"cells",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect("route mismatch falls back to cells");

    let output = terminal.take_output(usize::MAX).expect("cell output");
    assert_eq!(output, b"cells");
}

#[test]
fn tmux_marks_the_route_unless_mosh_does() {
    use crate::terminal::behind_tmux;

    assert!(behind_tmux(|name| name == "TMUX"));
    assert!(behind_tmux(|name| name == "TMUX" || name == "SSH_CONNECTION"));
    assert!(!behind_tmux(|name| name == "STY" || name == "ZELLIJ"));
    assert!(!behind_tmux(|name| name == "TMUX" || name == "MOSH_CONNECTION"));
    assert!(!behind_tmux(|_| false));
}

#[test]
fn ssh_route_marker_alone_keeps_cell_output_without_kitty_controls() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal.graphics_route =
        NativeGraphicsRoute::from_environment(|name| name == "SSH_CONNECTION", false);
    let plan = committed_graphics_fixture(0);

    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("cell fallback");
    let output = terminal.take_output(usize::MAX).expect("output");

    assert_eq!(output, b"cells");
    assert!(!output.windows(3).any(|window| window == b"\x1b_G"));
}

#[test]
fn zero_session_graphics_evidence_falls_back_to_cells() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(0, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("zero-generation test evidence");
    terminal.test_graphics = true;
    let evidence = terminal.trusted_graphics.as_mut().expect("trusted graphics");
    evidence.graphics.encoding = sytui_terminal::GraphicsCapabilityProfile::partial(0);
    evidence.graphics.composition = sytui_terminal::CompositionCapabilities::supported(0);

    assert!(terminal.trusted_graphics_geometry().is_none());
    terminal
        .write_committed_graphics_frame(
            b"cells",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect("cell fallback");
    let output = terminal.take_output(usize::MAX).expect("output");
    assert_eq!(output, b"cells");
    assert!(!output.windows(3).any(|window| window == b"\x1b_G"));
}
