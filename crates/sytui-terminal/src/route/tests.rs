use super::{
    CAPABILITY_IMAGES, MAX_TERMINAL_ROUTE_HOPS, TerminalRouteCapabilities, TerminalRouteError,
    TerminalRouteHop, TerminalRouteHopKind, TerminalRouteMetadata, TerminalRouteSession,
    TerminalRouteStack, TerminalScreenMode,
};
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CompositionCapabilities, DowngradeReason, DowngradeReasonCode,
    GraphicsCapabilityProfile, InputCapabilities, InputEvent, InputParser, Key, LifecycleState,
    TerminalCapabilities, TerminalColorDepth, TerminalSession, TerminalTextGeometryCapabilities,
    TierEvidence, TierPolicy, TransferCapabilities, TransferCapabilityObservation, TransferLimits,
    TransferMedia, TransferReplyExpectation, TransferRoute, TransferRouteEvidence,
};

fn route_capabilities() -> TerminalRouteCapabilities {
    TerminalRouteCapabilities::supported_for(1)
}

fn route_capabilities_for(session_generation: u64) -> TerminalRouteCapabilities {
    TerminalRouteCapabilities::supported_for(session_generation)
}

fn stack(hops: Vec<TerminalRouteHop>) -> TerminalRouteStack {
    TerminalRouteStack::new(1, hops).expect("valid route")
}

#[test]
fn route_hops_table_preserves_explicit_route_kinds() {
    let cases = [
        (TerminalRouteHop::local_pty(route_capabilities()), TerminalRouteHopKind::LocalPty),
        (
            TerminalRouteHop::ssh(Some("9.8".into()), route_capabilities()),
            TerminalRouteHopKind::Ssh,
        ),
        (
            TerminalRouteHop::tmux("3.4", vec!["mouse".into()], route_capabilities()),
            TerminalRouteHopKind::Tmux,
        ),
        (
            TerminalRouteHop::zellij("0.40", vec!["pane_frames".into()], route_capabilities()),
            TerminalRouteHopKind::Zellij,
        ),
        (
            TerminalRouteHop::mosh(Some("1.4".into()), route_capabilities()),
            TerminalRouteHopKind::Mosh,
        ),
        (
            TerminalRouteHop::conpty(Some("10.0.22621".into()), route_capabilities()),
            TerminalRouteHopKind::ConPty,
        ),
        (TerminalRouteHop::terminal("kitty", route_capabilities()), TerminalRouteHopKind::Terminal),
    ];

    for (hop, kind) in cases {
        assert_eq!(hop.kind, kind);
    }
}

#[test]
fn route_screen_mode_is_explicit_and_defaults_to_alternate_screen() {
    let mut route = stack(vec![TerminalRouteHop::local_pty(route_capabilities())]);
    assert_eq!(route.screen_mode(), TerminalScreenMode::AlternateScreen);
    route.set_screen_mode(TerminalScreenMode::MainScreen);
    assert_eq!(route.screen_mode(), TerminalScreenMode::MainScreen);
    let split = route.clone().with_screen_mode(TerminalScreenMode::SplitFooter);
    assert_eq!(split.screen_mode(), TerminalScreenMode::SplitFooter);
    assert_eq!(route.screen_mode(), TerminalScreenMode::MainScreen);
}

#[test]
fn mediator_versions_and_options_are_not_inferred() {
    let tmux = TerminalRouteHop::tmux("3.4", vec!["mouse".into()], route_capabilities());
    let zellij = TerminalRouteHop::zellij("0.40", vec!["pane_frames".into()], route_capabilities());

    assert_eq!(tmux.version.as_deref(), Some("3.4"));
    assert_eq!(tmux.options, ["mouse"]);
    assert_eq!(zellij.version.as_deref(), Some("0.40"));
    assert_eq!(zellij.options, ["pane_frames"]);
    assert!(tmux.is_mediator());
    assert!(zellij.is_mediator());

    let hinted = TerminalRouteHop::hinted(TerminalRouteHopKind::Tmux, "tmux").with_metadata(
        TerminalRouteMetadata {
            terminal_name: Some("kitty".into()),
            process_name: Some("tmux".into()),
            environment: Some("TERM=xterm-kitty".into()),
        },
    );
    assert_eq!(hinted.metadata.process_name.as_deref(), Some("tmux"));
    assert_eq!(hinted.capabilities, TerminalRouteCapabilities::unavailable());
}

#[test]
fn safe_intersection_is_table_driven_for_route_boundaries() {
    let mut reduced = route_capabilities();
    let _ = reduced.terminal.observe(
        "mouse",
        CapabilityEvidence::Unsupported,
        CapabilityEvidenceSource::Configuration,
        CapabilityConfidence::Confirmed,
    );
    reduced.graphics.images = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Unsupported,
        CapabilityEvidenceSource::Configuration,
        CapabilityConfidence::Confirmed,
        1,
        0,
    );
    let cases = [
        (
            vec![
                TerminalRouteHop::local_pty(reduced.clone()),
                TerminalRouteHop::terminal("x", route_capabilities()),
            ],
            false,
            false,
        ),
        (
            vec![
                TerminalRouteHop::ssh(None, route_capabilities()),
                TerminalRouteHop::tmux("3.4", vec![], reduced.clone()),
            ],
            false,
            false,
        ),
        (
            vec![
                TerminalRouteHop::local_pty(route_capabilities()),
                TerminalRouteHop::zellij("0.40", vec![], reduced.clone()),
            ],
            false,
            false,
        ),
        (
            vec![
                TerminalRouteHop::local_pty(route_capabilities()),
                TerminalRouteHop::conpty(None, reduced.clone()),
            ],
            false,
            false,
        ),
        (
            vec![
                TerminalRouteHop::local_pty(route_capabilities()),
                TerminalRouteHop::terminal("x", reduced),
            ],
            false,
            false,
        ),
    ];

    for (hops, mouse, kitty) in cases {
        let capabilities = stack(hops).effective_capabilities();
        assert_eq!(capabilities.supports("mouse"), mouse);
        assert_eq!(capabilities.graphics.supports_kitty(1), kitty);
        assert!(capabilities.supports("color"));
    }
}

#[test]
fn mosh_cannot_inherit_outer_kitty_graphics() {
    let route = stack(vec![
        TerminalRouteHop::terminal("kitty", route_capabilities()),
        TerminalRouteHop::mosh(None, route_capabilities()),
        TerminalRouteHop::local_pty(route_capabilities()),
    ]);

    assert!(!route.effective_capabilities().supports("images"));
    assert!(!route.hops()[1].capabilities.supports("images"));
}

#[test]
fn mosh_forces_cell_output_while_retaining_controls_input_and_cleanup() {
    let generation = 7;
    let route = TerminalRouteStack::new(
        generation,
        vec![
            TerminalRouteHop::terminal("kitty", route_capabilities_for(generation)),
            TerminalRouteHop::mosh(None, route_capabilities_for(generation)),
            TerminalRouteHop::local_pty(route_capabilities_for(generation)),
        ],
    )
    .expect("valid Mosh route");
    let capabilities = route.safe_intersection();
    let terminal = capabilities.terminal_capabilities();
    let expected_terminal = TerminalCapabilities::supported();
    assert_eq!(terminal, expected_terminal);
    assert!(!capabilities.supports(CAPABILITY_IMAGES));
    assert!(!capabilities.graphics.supports_kitty(generation));
    assert!(!capabilities.graphics.supports_sixel(generation));

    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        generation,
        1,
    );
    let transfer = TransferCapabilities::from_observations(
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
        &[TransferCapabilityObservation::new(
            TransferMedia::Direct,
            evidence,
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        )],
    );
    let tier_evidence = TierEvidence::new(
        InputCapabilities::classic_for_session(generation),
        TerminalTextGeometryCapabilities::new(generation),
        GraphicsCapabilityProfile::supported(generation),
        transfer,
        CompositionCapabilities::supported(generation),
        capabilities,
    );
    assert_eq!(
        CapabilityTier::Media.failure_reason(&tier_evidence).map(DowngradeReason::code),
        Some(DowngradeReasonCode::RouteImages)
    );
    assert_eq!(
        TierPolicy::resolve(CapabilityTier::Media, &tier_evidence).tier,
        Some(CapabilityTier::Cell)
    );

    let mut parser = InputParser::new();
    let records = parser.feed(b"\x1b[Imosh cell", 1).events;
    assert!(records.iter().any(|record| record.event == InputEvent::Focus(true)));
    assert!(records.iter().any(|record| record.event == InputEvent::Text("mosh cell".into())));
    let resize = parser.resize(120, 40, 2);
    assert!(
        resize.iter().any(|record| {
            record.event == InputEvent::Resize(crate::TerminalSize::new(120, 40))
        })
    );

    let mut io = crate::testing::FakeTerminalIo::default();
    io.push_input(b"\x1b[A");
    let mut session =
        TerminalSession::open_headless(io, crate::testing::FakeTerminalPlatform::default())
            .expect("headless cell route");
    assert_eq!(session.read_key(), Ok(Key::Up));
    session.write_frame(b"\x1b[2J\x1b[Hmosh-cell").expect("cell content and controls");
    session.set_synchronized_output(true).expect("synchronized output control");
    session.set_cursor_visible(false).expect("cursor control");
    session.restore().expect("cell cleanup");
    assert_eq!(session.state(), LifecycleState::Restored);

    let output = session.io().output();
    assert!(output.windows(b"mosh-cell".len()).any(|window| window == b"mosh-cell"));
    for marker in [b"\x1b_G".as_slice(), b"\x1bPq".as_slice(), b"\x1b]1337;File=".as_slice()] {
        assert!(!output.windows(marker.len()).any(|window| window == marker));
    }
}

#[test]
fn nested_route_keeps_only_the_common_capabilities() {
    let mut inner = route_capabilities();
    let _ = inner.terminal.observe(
        "synchronized-output",
        CapabilityEvidence::Unsupported,
        CapabilityEvidenceSource::Configuration,
        CapabilityConfidence::Confirmed,
    );
    inner.graphics.images = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Unsupported,
        CapabilityEvidenceSource::Configuration,
        CapabilityConfidence::Confirmed,
        1,
        0,
    );
    let route = stack(vec![
        TerminalRouteHop::local_pty(route_capabilities()),
        TerminalRouteHop::ssh(Some("9.8".into()), route_capabilities()),
        TerminalRouteHop::tmux("3.4", vec!["mouse".into()], inner),
        TerminalRouteHop::zellij("0.40", vec!["pane_frames".into()], route_capabilities()),
    ]);

    let capabilities = route.effective_capabilities();
    assert!(!capabilities.supports("synchronized-output"));
    assert!(!capabilities.supports("images"));
    assert!(capabilities.supports("keyboard"));
}

#[test]
fn route_change_invalidates_placement_residency_but_retains_resources() {
    let initial = stack(vec![TerminalRouteHop::local_pty(route_capabilities())]);
    let mut session = TerminalRouteSession::new(String::from("immutable-app"), initial);
    let placement = session.route_mut().admit_placement();
    assert!(placement.is_current(1));

    let changed = session
        .replace_route(2, vec![TerminalRouteHop::ssh(None, route_capabilities_for(2))])
        .expect("new generation");
    assert!(changed);
    assert_eq!(session.resources(), "immutable-app");
    assert!(session.route().placement_residency().is_none());
    assert!(!placement.is_current(session.route().session_generation()));
}

#[test]
fn route_validation_rejects_empty_and_oversized_topologies() {
    assert_eq!(TerminalRouteStack::new(1, Vec::new()), Err(TerminalRouteError::Empty));
    let hops = (0..=MAX_TERMINAL_ROUTE_HOPS)
        .map(|_| TerminalRouteHop::local_pty(route_capabilities()))
        .collect();
    assert_eq!(TerminalRouteStack::new(1, hops), Err(TerminalRouteError::TooManyHops));
}

#[test]
fn changed_topology_requires_a_new_session_generation() {
    let mut route = stack(vec![TerminalRouteHop::local_pty(route_capabilities())]);
    let replacement =
        route.replace_route(1, vec![TerminalRouteHop::ssh(None, route_capabilities())]);
    assert_eq!(replacement, Err(TerminalRouteError::StaleGeneration));
}

#[test]
fn stale_and_unqualified_hop_claims_cannot_enable_a_new_route() {
    let stale = route_capabilities_for(1);
    let current = route_capabilities_for(2);
    let route = TerminalRouteStack::new(
        2,
        vec![TerminalRouteHop::local_pty(stale), TerminalRouteHop::ssh(None, current)],
    )
    .expect("valid route");
    assert!(!route.effective_capabilities().supports("keyboard"));
    assert_eq!(route.effective_capabilities().record("keyboard").session_generation, 2);
    assert!(!route.effective_capabilities().record("keyboard").enables());

    let mut unqualified = TerminalRouteCapabilities::unavailable_for(2);
    let _ = unqualified.terminal.observe(
        "keyboard",
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::TerminalName,
        CapabilityConfidence::Confirmed,
    );
    let route = TerminalRouteStack::new(
        2,
        vec![
            TerminalRouteHop::local_pty(unqualified),
            TerminalRouteHop::ssh(None, route_capabilities_for(2)),
        ],
    )
    .expect("valid route");
    assert!(!route.effective_capabilities().supports("keyboard"));
}

#[test]
fn route_intersection_preserves_terminal_color_depth_floor() {
    let mut ansi = TerminalCapabilities::supported();
    ansi.color_depth = TerminalColorDepth::Ansi16;
    let route = TerminalRouteCapabilities::from_terminal_for(1, ansi);
    let capabilities = stack(vec![
        TerminalRouteHop::local_pty(route_capabilities()),
        TerminalRouteHop::terminal("x", route),
    ])
    .effective_capabilities();
    assert_eq!(capabilities.terminal_capabilities().color_depth, TerminalColorDepth::Ansi16);
}

#[test]
fn single_hop_route_round_trips_typed_color_depth() {
    for color_depth in [TerminalColorDepth::TrueColor, TerminalColorDepth::Ansi256] {
        let mut terminal = TerminalCapabilities::supported();
        terminal.color_depth = color_depth;
        let route = stack(vec![TerminalRouteHop::terminal(
            "x",
            TerminalRouteCapabilities::from_terminal_for(1, terminal),
        )]);

        assert_eq!(route.effective_terminal_capabilities().color_depth, color_depth);
    }
}

#[test]
fn route_intersection_uses_the_lowest_typed_color_depth() {
    let mut true_color = TerminalCapabilities::supported();
    true_color.color_depth = TerminalColorDepth::TrueColor;
    let mut ansi256 = TerminalCapabilities::supported();
    ansi256.color_depth = TerminalColorDepth::Ansi256;
    let route = stack(vec![
        TerminalRouteHop::local_pty(TerminalRouteCapabilities::from_terminal_for(1, true_color)),
        TerminalRouteHop::terminal("x", TerminalRouteCapabilities::from_terminal_for(1, ansi256)),
    ]);

    assert_eq!(route.effective_terminal_capabilities().color_depth, TerminalColorDepth::Ansi256);
}

#[test]
fn typed_color_depth_fails_closed_when_terminal_ledger_advances_generation() {
    let mut capabilities =
        TerminalRouteCapabilities::from_terminal_for(1, TerminalCapabilities::supported());
    capabilities.terminal.begin_session(2);
    let _ = capabilities.terminal.observe(
        "color",
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::Platform,
        CapabilityConfidence::Confirmed,
    );

    let route = stack(vec![TerminalRouteHop::terminal("x", capabilities)]);
    assert_eq!(route.effective_terminal_capabilities().color_depth, TerminalColorDepth::Monochrome);
}

#[test]
fn mosh_preserves_explicit_typed_color_depth() {
    let mut terminal = TerminalCapabilities::supported();
    terminal.color_depth = TerminalColorDepth::Ansi256;
    let route = stack(vec![TerminalRouteHop::mosh(
        None,
        TerminalRouteCapabilities::from_terminal_for(1, terminal),
    )]);

    assert_eq!(route.effective_terminal_capabilities().color_depth, TerminalColorDepth::Ansi256);
}
