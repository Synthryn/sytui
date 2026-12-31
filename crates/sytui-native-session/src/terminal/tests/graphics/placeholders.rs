use super::*;

pub(super) fn host_route_witness(
    route: &str,
    route_generation: &str,
    epoch: &str,
) -> NativeHostRouteWitness {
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
fn losing_graphics_evidence_keeps_positioned_output_proved_by_the_cursor_challenge() {
    let mut terminal = NativeTerminal::new_injected(4, 1, 1_024).expect("terminal");
    let committed = (terminal.probe_generation(), 0);
    terminal.cursor_proof = Some(terminal.probe_generation());
    terminal.positioned_output_committed = Some(committed.clone());
    terminal.update_trusted_graphics();
    assert_eq!(terminal.positioned_output_committed, Some(committed));
    terminal.clear_cursor_probe();
    terminal.update_trusted_graphics();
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
    assert_eq!(terminal.take_output(1_024).expect("output"), [] as [u8; 0]);
}

/// A committed 4x1 frame: `label` over a root that paints a graphics surface.
pub(in super::super) fn shadowed_label_frame(label_text: &str) -> sytui_engine::CommittedFrame {
    let root = handle(1);
    let label = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: label, parent: root, text: text(label_text) },
            Mutation::SetProperty {
                handle: label,
                name: text("selectable"),
                value: PropertyValue::Bool(true),
            },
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
    assert_ne!(frame.graphics().resources(), []);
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
    assert_eq!(terminal.take_output(usize::MAX).expect("idle output"), [] as [u8; 0]);
    assert_eq!(terminal.graphics_uploads_in_flight, 0);
}

/// What a terminal behind tmux gets for the pictures of `frame` over the cells of `screen`.
fn placeholders_over(
    frame: &sytui_engine::CommittedFrame,
    screen: &sytui_engine::ScreenBuffer,
) -> String {
    let mut terminal = NativeTerminal::new_injected(4, 1, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 4, 1, 8, 16, 32, 16)
        .expect("graphics evidence");
    terminal.behind_tmux = true;
    terminal
        .write_committed_graphics_frame_checked(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            Some(screen),
            8,
            &AtomicBool::new(false),
            false,
        )
        .expect("placeholder output");
    let output = terminal.take_output(usize::MAX).expect("output");
    String::from_utf8(output).expect("utf8")
}

/// The placeholder of the picture's zero-based `column`.
fn placeholder(column: usize) -> String {
    let mark = |index: usize| {
        char::from_u32(sytui_terminal::KITTY_PLACEHOLDER_DIACRITICS[index]).expect("mark")
    };
    format!("{}{}{}", sytui_terminal::KITTY_PLACEHOLDER, mark(0), mark(column))
}

#[test]
fn placeholder_cells_skip_the_screen_cells_that_hold_text() {
    let frame = shadowed_label_frame("a b");
    let output = placeholders_over(&frame, frame.screen());
    let expected = format!(
        "\x1b7\x1b[38;5;1;58;2;0;0;1m\x1b[1;2H\x1b[49m{}\x1b[1;4H{}\x1b[39;49;59m\x1b8",
        placeholder(1),
        placeholder(3),
    );
    assert!(output.ends_with(&expected), "{output:?}");
}

#[test]
fn placeholder_cells_leave_the_fill_of_a_selected_blank() {
    let frame = shadowed_label_frame("a b");
    let mut screen = frame.screen().clone();
    let point = |column| sytui_engine::ScreenPoint::new(0, column);
    screen.apply_selection(Some(sytui_engine::ScreenSelection::new(point(0), point(2))));
    let output = placeholders_over(&frame, &screen);
    assert!(!output.contains(&placeholder(1)), "{output:?}");
    assert!(output.contains(&placeholder(3)), "{output:?}");
}

pub(super) fn set_style(
    handle: sytui_protocol::HostHandle,
    name: &str,
    value: PropertyValue,
) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

/// Commit `mutations` and compose the 6x2 frame they leave.
pub(in super::super) fn commit_title_frame(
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
pub(super) fn placeholder_run(output: &str, row: u32, column: u32) -> usize {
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
fn removing_another_placement_leaves_the_cells_of_a_title_drawn_as_an_image_alone() {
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
    let mut write = |frame: &sytui_engine::CommittedFrame| {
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
        String::from_utf8(terminal.take_output(usize::MAX).expect("output")).expect("utf8")
    };
    let shown = write(&first);
    assert_eq!(placeholder_run(&shown, 1, 1), 4, "{shown:?}");
    // The terminal keeps the title's cells, so nothing is written over its row.
    let removed = write(&second);
    assert!(!removed.contains("\x1b[1;"), "{removed:?}");
    assert!(!removed.contains("i=1,p=1,d=i"), "{removed:?}");
}

/// The terminal attached last has none of the images an earlier one was sent.
#[test]
fn images_are_sent_again_once_every_terminal_around_tmux_shows_them() {
    let frame = shadowed_label_frame("Hi");
    let mut terminal =
        NativeTerminal::new_probing_on_route_for_test(NativeGraphicsRoute::TmuxKitty);
    terminal.behind_tmux = true;
    super::super::probes::answer_with(&mut terminal, b"\x1bP>|tmux 3.8a\x1b\\");
    terminal.resize(4, 1).expect("size of the frame");
    let generation =
        sytui_terminal::ProbeGeneration::new(7, "kitty".to_owned()).expect("generation");
    terminal.bind_host_route_witness(None, &generation).expect("new generation");
    let write = |terminal: &mut NativeTerminal| {
        terminal
            .write_committed_graphics_frame_checked(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                Some(frame.screen()),
                8,
                &AtomicBool::new(false),
                false,
            )
            .expect("frame");
        String::from_utf8(terminal.take_output(usize::MAX).expect("output")).expect("utf8")
    };
    let drawn = |output: &str| (output.contains("a=t"), output.contains('\u{10EEEE}'));

    assert_eq!(drawn(&write(&mut terminal)), (true, true));
    terminal.follow_tmux_clients(Some(Err("a terminal without pictures")));
    let cells = write(&mut terminal);
    assert_eq!(drawn(&cells), (false, false), "{cells:?}");
    assert_eq!(cells.matches("\x1b_G").count(), cells.matches("\x1b\x1b_G").count(), "{cells:?}");
    terminal.follow_tmux_clients(Some(Ok(())));
    assert_eq!(drawn(&write(&mut terminal)), (true, true));

    terminal.replay_modes(false, &AtomicBool::new(false)).expect("attach of another terminal");
    let again = write(&mut terminal);
    assert_eq!(drawn(&again), (true, true));
    assert_eq!(again.matches("\x1b_G").count(), again.matches("\x1b\x1b_G").count(), "{again:?}");
}

/// tmux stays on cells unless the user opts in; the opt-in never reaches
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
