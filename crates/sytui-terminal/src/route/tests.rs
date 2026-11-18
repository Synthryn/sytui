use super::{CAPABILITY_IMAGES, TerminalRouteCapabilities};
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, InputEvent, InputParser,
    Key, LifecycleState, TerminalCapabilities, TerminalColorDepth, TerminalSession,
};

fn with_color_depth(color_depth: TerminalColorDepth) -> TerminalRouteCapabilities {
    let mut terminal = TerminalCapabilities::supported();
    terminal.color_depth = color_depth;
    TerminalRouteCapabilities::from_terminal_for(1, terminal)
}

#[test]
fn intersection_keeps_the_lower_color_depth() {
    let true_color = with_color_depth(TerminalColorDepth::TrueColor);
    let ansi16 = with_color_depth(TerminalColorDepth::Ansi16);
    let ansi256 = with_color_depth(TerminalColorDepth::Ansi256);
    assert_eq!(
        true_color.intersect(&ansi16, 1).terminal_capabilities().color_depth,
        TerminalColorDepth::Ansi16
    );
    assert_eq!(
        true_color.intersect(&ansi256, 1).terminal_capabilities().color_depth,
        TerminalColorDepth::Ansi256
    );
}

#[test]
fn typed_color_depth_round_trips_for_its_generation() {
    for color_depth in [TerminalColorDepth::TrueColor, TerminalColorDepth::Ansi256] {
        let route = with_color_depth(color_depth);
        assert_eq!(route.intersect(&route, 1).terminal_capabilities().color_depth, color_depth);
    }
}

#[test]
fn typed_color_depth_fails_closed_when_terminal_ledger_advances_generation() {
    let mut capabilities =
        TerminalRouteCapabilities::from_terminal_for(1, TerminalCapabilities::supported());
    capabilities.terminal.begin_session(2);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = capabilities.terminal.observe(
        "color",
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::Platform,
        CapabilityConfidence::Confirmed,
    );

    assert_eq!(
        capabilities.intersect(&capabilities, 1).terminal_capabilities().color_depth,
        TerminalColorDepth::Monochrome
    );
}

#[test]
fn route_capabilities_never_claim_images_without_evidence() {
    let terminal_only =
        TerminalRouteCapabilities::from_terminal_for(1, TerminalCapabilities::supported());
    assert!(!terminal_only.supports(CAPABILITY_IMAGES));
    assert!(!terminal_only.graphics.supports_kitty(1));
}

#[test]
fn cell_route_retains_controls_input_and_cleanup() {
    let mut parser = InputParser::new();
    let records = parser.feed(b"\x1b[Icell route", 1).events;
    assert!(records.iter().any(|record| record.event == InputEvent::Focus(true)));
    assert!(records.iter().any(|record| record.event == InputEvent::Text("cell route".into())));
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
    session.write_frame(b"\x1b[2J\x1b[Hcell-route").expect("cell content and controls");
    session.set_synchronized_output(true).expect("synchronized output control");
    session.set_cursor_visible(false).expect("cursor control");
    session.restore().expect("cell cleanup");
    assert_eq!(session.state(), LifecycleState::Restored);

    let output = session.io().output();
    assert!(output.windows(b"cell-route".len()).any(|window| window == b"cell-route"));
    for marker in [b"\x1b_G".as_slice(), b"\x1bPq".as_slice(), b"\x1b]1337;File=".as_slice()] {
        assert!(!output.windows(marker.len()).any(|window| window == marker));
    }
}
