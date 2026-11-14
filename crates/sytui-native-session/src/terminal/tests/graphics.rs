use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use sytui_engine::{
    Engine, FramePipelineOptions, GraphicsBudget, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};
use sytui_terminal::TerminalIoError;

use super::super::runtime_protocol::runtime_kitty_reply_expectations;
use super::super::{
    CommittedFrameError, MAX_RUNTIME_KITTY_REPLIES, NativeGraphicsRoute, NativeTerminal,
    NativeTerminalBackend, RUNTIME_KITTY_REPLY_DEADLINE_MS,
};
use super::support::*;
use crate::NativeHostRouteWitness;

fn host_route_witness(route: &str, route_generation: &str, epoch: &str) -> NativeHostRouteWitness {
    NativeHostRouteWitness {
        route: route.to_owned(),
        route_generation: route_generation.to_owned(),
        epoch: epoch.to_owned(),
    }
}

#[test]
fn headless_graphics_fixture_cannot_admit_physical_cursor_output() {
    let mut terminal = NativeTerminal::new_injected(4, 1, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 4, 1, 8, 16, 32, 16)
        .expect("graphics fixture");
    assert!(!terminal.has_current_physical_cursor_proof());
    terminal.positioned_output_committed = Some((terminal.probe_generation(), 1));
    terminal.disable_graphics_probes();
    assert!(terminal.positioned_output_committed.is_none());
}

#[test]
fn stale_cursor_proof_rejects_positioned_bytes_before_any_write() {
    let mut terminal = NativeTerminal::new_injected(4, 1, 1_024).expect("terminal");
    let result = terminal.write_committed_graphics_frame_checked(
        b"\x1b[1;1Hcells",
        None,
        None,
        8,
        &AtomicBool::new(false),
        true,
    );
    assert!(matches!(result, Err(CommittedFrameError::Preparation(_))));
    assert!(terminal.take_output(1_024).expect("output").is_empty());
}

/// A committed 4x1 frame: `label` over a root that paints a graphics surface.
pub(super) fn shadowed_label_frame(label_text: &str) -> sytui_engine::CommittedFrame {
    let root = handle(1);
    let label = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: label, parent: root, text: text(label_text) },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(1),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("background"),
                value: PropertyValue::Text(text("blue")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("shadow"),
                value: PropertyValue::Shadow(Some(
                    sytui_protocol::StyleShadowValue::new(
                        0,
                        0,
                        1,
                        0,
                        sytui_protocol::StylePaintColor::Ansi16(0),
                    )
                    .expect("shadow"),
                )),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("opacity"),
                value: PropertyValue::Integer(128),
            },
            Mutation::Append { parent: root, child: label },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("frame");
    assert!(!frame.graphics().resources().is_empty());
    frame
}

#[test]
fn retained_engine_graphics_are_consumed_by_the_native_bridge() {
    let frame = shadowed_label_frame("label");
    let mut terminal = NativeTerminal::new_injected(4, 1, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 4, 1, 8, 16, 32, 16)
        .expect("graphics evidence");
    terminal
        .write_committed_graphics_frame(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            8,
            &AtomicBool::new(false),
        )
        .expect("graphics output");
    assert_eq!(terminal.graphics_uploads_in_flight, 0);
    let output = terminal.take_output(usize::MAX).expect("output");
    assert!(output.windows(4).any(|window| window == b"a=t,"));
    terminal
        .write_committed_graphics_frame(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            8,
            &AtomicBool::new(false),
        )
        .expect("unchanged graphics frame");
    assert!(terminal.take_output(usize::MAX).expect("idle output").is_empty());
    assert_eq!(terminal.graphics_uploads_in_flight, 0);
}

#[test]
fn placeholder_cells_skip_the_screen_cells_that_hold_text() {
    let frame = shadowed_label_frame("a b");
    let mut terminal = NativeTerminal::new_injected(4, 1, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 4, 1, 8, 16, 32, 16)
        .expect("graphics evidence");
    terminal.behind_tmux = true;
    terminal
        .write_committed_graphics_frame_checked(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            Some(frame.screen()),
            8,
            &AtomicBool::new(false),
            false,
        )
        .expect("placeholder output");
    let output = terminal.take_output(usize::MAX).expect("output");
    let output = String::from_utf8(output).expect("utf8");
    let cell = |column: usize| {
        let mark = |index: usize| {
            char::from_u32(sytui_terminal::KITTY_PLACEHOLDER_DIACRITICS[index]).expect("mark")
        };
        format!("{}{}{}", sytui_terminal::KITTY_PLACEHOLDER, mark(0), mark(column))
    };
    let expected = format!(
        "\x1b7\x1b[38;5;1;58;5;1m\x1b[1;2H\x1b[49m{}\x1b[1;4H{}\x1b[39;49;59m\x1b8",
        cell(1),
        cell(3),
    );
    assert!(output.ends_with(&expected), "{output:?}");
}

fn set_style(handle: sytui_protocol::HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

/// Commit `mutations` and compose the 6x2 frame they leave.
pub(super) fn commit_title_frame(
    engine: &mut Engine,
    transaction: u64,
    mut mutations: Vec<Mutation>,
) -> sytui_engine::CommittedFrame {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") });
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 6, rows: 2 }).expect("layout");
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(8, 16),
        observed(48, 32),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");
    engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(6),
            geometry,
            sytui_engine::RasterPromotionProfile::conservative(),
        )
        .expect("frame")
}

/// How many placeholder cells the last run written at a one-based `row`/`column` holds.
fn placeholder_run(output: &str, row: u32, column: u32) -> usize {
    let start = format!("\x1b[{row};{column}H");
    let Some(run) = output.rfind(&start).map(|index| &output[index + start.len()..]) else {
        return 0;
    };
    let run =
        run.strip_prefix("\x1b[").and_then(|run| run.split_once('m')).map_or(run, |run| run.1);
    run.chars()
        .take_while(|character| *character != '\x1b')
        .filter(|character| *character == sytui_terminal::KITTY_PLACEHOLDER)
        .count()
}

#[test]
fn a_title_drawn_as_an_image_keeps_every_placeholder_when_another_placement_is_removed() {
    let (root, title, other) = (handle(1), handle(2), handle(3));
    let mut engine = Engine::new();
    // The surface draws "Hi": the cells hold the text for copy and show blanks.
    let translucent = |handle, background: &str| {
        [
            set_style(handle, "width", PropertyValue::Integer(4)),
            set_style(handle, "height", PropertyValue::Integer(1)),
            set_style(handle, "background", PropertyValue::Text(text(background))),
            set_style(handle, "opacity", PropertyValue::Integer(128)),
            set_style(handle, "foreground", PropertyValue::Text(text("truecolor:ffffff"))),
        ]
    };
    let mut scene = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: title, parent: root },
        Mutation::CreateView { handle: other, parent: root },
        Mutation::SetProperty {
            handle: title,
            name: text("text"),
            value: PropertyValue::Text(text("Hi")),
        },
        set_style(root, "width", PropertyValue::Integer(6)),
        set_style(root, "height", PropertyValue::Integer(2)),
        set_style(root, "background", PropertyValue::Text(text("truecolor:101010"))),
        Mutation::Append { parent: root, child: title },
        Mutation::Append { parent: root, child: other },
    ];
    scene.extend(translucent(title, "truecolor:204080"));
    scene.extend(translucent(other, "truecolor:804020"));
    let first = commit_title_frame(&mut engine, 1, scene);
    let second = commit_title_frame(
        &mut engine,
        2,
        vec![Mutation::Remove { parent: root, child: other }, Mutation::Delete { handle: other }],
    );
    assert_eq!(first.screen().text_at(0, 0), Some("H"), "the cells hold the title for copy");
    assert!(!String::from_utf8_lossy(first.ansi().bytes()).contains("Hi"), "and show blanks");

    let mut terminal = NativeTerminal::new_injected(6, 2, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 6, 2, 8, 16, 48, 32)
        .expect("graphics evidence");
    terminal.behind_tmux = true;
    for (frame, moment) in [(&first, "first shown"), (&second, "the other placement left")] {
        terminal
            .write_committed_graphics_frame_checked(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                Some(frame.screen()),
                8,
                &AtomicBool::new(false),
                false,
            )
            .expect("placeholder output");
        let output =
            String::from_utf8(terminal.take_output(usize::MAX).expect("output")).expect("utf8");
        assert_eq!(placeholder_run(&output, 1, 1), 4, "{moment}: {output:?}");
    }
}

/// D-42: tmux stays on cells unless the user opts in; the opt-in never reaches
/// other multiplexers or Mosh, and never turns on probing.
#[test]
fn tmux_selects_cells_unless_the_kitty_opt_in_is_declared() {
    let cases: [(&[&str], bool, NativeGraphicsRoute); 10] = [
        (&["TMUX"], false, NativeGraphicsRoute::Multiplexer),
        (&["TMUX"], true, NativeGraphicsRoute::TmuxKitty),
        (&["TMUX", "SSH_CONNECTION"], true, NativeGraphicsRoute::TmuxKitty),
        (&["TMUX", "SSH_CONNECTION"], false, NativeGraphicsRoute::Multiplexer),
        (&["TMUX", "MOSH_CONNECTION"], true, NativeGraphicsRoute::Mosh),
        (&["STY"], true, NativeGraphicsRoute::Multiplexer),
        (&["ZELLIJ"], true, NativeGraphicsRoute::Multiplexer),
        (&[], true, NativeGraphicsRoute::Direct),
        (&["SSH_CONNECTION"], true, NativeGraphicsRoute::Ssh),
        (&[], false, NativeGraphicsRoute::Direct),
    ];
    for (markers, opt_in, expected) in cases {
        let route = NativeGraphicsRoute::from_environment(|name| markers.contains(&name), opt_in);
        assert_eq!(route, expected, "{markers:?} opt_in={opt_in}");
        assert!(!matches!(route, NativeGraphicsRoute::TmuxKitty) || !route.allows_graphics_probe());
    }
    let route = NativeGraphicsRoute::TmuxKitty;
    assert_eq!(route.evidence(3).evidence.state, sytui_terminal::CapabilityEvidence::Supported);
    assert_eq!(
        NativeGraphicsRoute::Multiplexer.evidence(3).evidence.state,
        sytui_terminal::CapabilityEvidence::Unsupported
    );
}

#[test]
fn native_graphics_route_markers_are_explicit_and_do_not_infer_support() {
    use sytui_terminal::{KittyGraphicsCapabilities, ProbeGeneration, TransferRoute};

    let routes = [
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
        (NativeGraphicsRoute::CellOverride, TransferRoute::Unsupported, false),
        (
            NativeGraphicsRoute::from_environment(
                |name| name == "MOSH_CONNECTION" || name == "SSH_CONNECTION" || name == "TMUX",
                true,
            ),
            TransferRoute::Unsupported,
            false,
        ),
    ];

    for (route, expected_transfer, probes_allowed) in routes {
        assert_eq!(route.transfer_route(), expected_transfer);
        assert_eq!(route.allows_graphics_probe(), probes_allowed);
        let route_evidence = route.evidence(9);
        assert_eq!(route_evidence.evidence.session_generation, 9);
        assert!(route_evidence.evidence.is_current(9));
        assert!(!route_evidence.evidence.is_current(10));
        let generation = ProbeGeneration::new(9, route.generation_name()).expect("generation");
        assert!(
            !KittyGraphicsCapabilities::disabled(generation.clone(), route_evidence)
                .supports_media(),
            "route evidence alone must not infer Kitty graphics"
        );
        assert_eq!(
            KittyGraphicsCapabilities::supported(generation, route_evidence).supports_media(),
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
    use sytui_terminal::KittyGraphicsCapabilities;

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
        KittyGraphicsCapabilities::disabled(generation, route);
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
        super::super::NativeTerminalBackend::Injected { session, .. } => {
            session.reconnect_probes(next_generation, 0).expect("new session generation");
        }
        super::super::NativeTerminalBackend::Physical { .. } => unreachable!("injected session"),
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
fn clipboard_sequence_is_wrapped_only_behind_tmux() {
    use crate::terminal::behind_tmux;

    assert!(behind_tmux(|name| name == "TMUX"));
    assert!(behind_tmux(|name| name == "TMUX" || name == "SSH_CONNECTION"));
    assert!(!behind_tmux(|name| name == "STY" || name == "ZELLIJ"));
    assert!(!behind_tmux(|name| name == "TMUX" || name == "MOSH_CONNECTION"));
    assert!(!behind_tmux(|_| false));

    let osc = sytui_terminal::encode_osc52_clipboard_write("hi").expect("encoded");
    for (tmux, expected) in
        [(true, b"\x1bPtmux;\x1b\x1b]52;c;aGk=\x07\x1b\\".to_vec()), (false, osc.clone())]
    {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal.behind_tmux = tmux;
        terminal.vt_controls_allowed = true;
        terminal.write_clipboard_sequence(&osc, &AtomicBool::new(false)).expect("written");
        assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
    }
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

#[test]
fn oversized_graphics_upload_writes_cells_without_bridge_state() {
    // An upload over the encoded-byte limit must not fail the commit: the
    // frame's cells are written and no graphics state is published.
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let mut budget = GraphicsBudget::default_budget();
    budget.max_encoded_bytes = 1;
    let plan = committed_graphics_fixture(0)
        .with_budget(budget)
        .expect("small graphics budget remains a valid plan");

    assert!(terminal.renders_kitty_graphics());
    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("cells are written without graphics");
    assert_eq!(terminal.graphics.resource_count(), 0);
    assert_eq!(terminal.graphics.residency_count(), 0);
    assert_eq!(terminal.graphics.placement_count(), 0);
    assert_eq!(terminal.graphics_uploads_in_flight, 0);
    assert!(!terminal.has_graphics_state());
    // The cells were composed under graphics; dropping Kitty makes the host
    // repaint a complete cell frame.
    assert!(!terminal.renders_kitty_graphics());
    let output = terminal.take_output(usize::MAX).expect("output");
    assert!(output.windows(5).any(|window| window == b"cells"));
    assert!(!output.windows(3).any(|window| window == b"\x1b_G"));
}

#[test]
fn cleanup_preparation_failure_emits_no_graphics_bytes() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let hook = Arc::new(AtomicBool::new(true));
    terminal.set_cleanup_preparation_failure_hook(Arc::clone(&hook));
    let failure = terminal
        .write_committed_graphics_frame(
            b"cells",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect_err("cleanup preparation failure");
    assert!(matches!(failure, CommittedFrameError::Preparation(_)));
    assert!(!hook.load(Ordering::Acquire));
    assert!(terminal.take_output(usize::MAX).expect("output").is_empty());
    assert_eq!(terminal.graphics.resource_count(), 0);
    assert_eq!(terminal.graphics.residency_count(), 0);
    assert_eq!(terminal.graphics.placement_count(), 0);
    assert!(!terminal.has_graphics_state());
}

#[test]
fn injected_frame_failure_matrix_preserves_atomic_planes_and_recovers() {
    let plan = committed_graphics_fixture(0);
    let mut baseline =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    baseline
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    baseline
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("baseline frame");
    let baseline_output = baseline.take_output(usize::MAX).expect("baseline output");
    let graphics_prefixes =
        [0, 1, baseline_output.len() / 2, baseline_output.len().saturating_sub(1)];

    for prefix in graphics_prefixes {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        if prefix == 0 {
            queue_write_results(&terminal, [Ok(0)]);
        } else {
            queue_write_results(&terminal, [Ok(prefix), Err(TerminalIoError::Failed)]);
        }
        let failure = terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect_err("graphics write failure");
        assert!(matches!(failure, CommittedFrameError::Output(_)));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert!(terminal.graphics_cleanup.is_some());
        let _ = terminal.take_output(usize::MAX).expect("partial graphics output");

        terminal
            .write_committed_graphics_frame(b"recovered", None, 8, &AtomicBool::new(false))
            .expect("recovery frame");
        let output = terminal.take_output(usize::MAX).expect("recovery output");
        assert!(output.ends_with(b"recovered"));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert!(terminal.graphics_cleanup.is_none());
    }

    for prefix in [0, 1, 3, 4] {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        if prefix == 0 {
            queue_write_results(&terminal, [Ok(0)]);
        } else {
            queue_write_results(&terminal, [Ok(prefix), Err(TerminalIoError::Failed)]);
        }
        let failure = terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect_err("cell write failure");
        assert!(matches!(failure, CommittedFrameError::Output(_)));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert!(terminal.graphics_cleanup.is_some());
        let _ = terminal.take_output(usize::MAX).expect("partial cell output");

        terminal
            .write_committed_graphics_frame(b"recovered", None, 8, &AtomicBool::new(false))
            .expect("cell recovery frame");
        let output = terminal.take_output(usize::MAX).expect("cell recovery output");
        assert!(output.ends_with(b"recovered"));
        assert!(!output.windows(b"cells".len()).any(|window| window == b"cells"));
        assert!(terminal.graphics_cleanup.is_none());
    }
}
