//! Frame output options on the coordinator: profile, color depth and cursor admission.

use sytui_engine::{ClusterWidths, Redraw, SentText, UnderlineSupport};

use super::super::{
    AnsiCapabilities, AnsiColorDepth, BindingError, BindingResult, CommitContext,
    FramePipelineOptions, KittyFrameGeometry, LayoutResult, NativeTerminal, OutputProfileKind,
    ParsedOutputProfile, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, capability_value,
};

pub(in crate::session) fn frame_color_depth(
    terminal: &NativeTerminal,
    context: &CommitContext,
) -> AnsiColorDepth {
    let terminal_color_depth = ansi_color_depth(terminal.capabilities().color_depth);
    effective_color_depth(terminal_color_depth, terminal.is_headless(), context)
        .unwrap_or(AnsiColorDepth::Monochrome)
}

/// What the terminal said about itself that the bytes of a frame depend on. The cells of two
/// frames do not differ in it, so a frame written another way repaints.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct FrameEncoding {
    depth: AnsiColorDepth,
    own_background: Option<[u8; 3]>,
    sent_text: SentText,
}

impl FrameEncoding {
    pub(in crate::session) fn of(terminal: &NativeTerminal, context: &CommitContext) -> Self {
        Self {
            depth: frame_color_depth(terminal, context),
            own_background: terminal.own_background_to_avoid(),
            sent_text: terminal.sent_text(),
        }
    }

    /// Whether `shown`, the cells written as `earlier`, must be written again. A drop to
    /// monochrome does not ask for it: a momentary failed color proof would blank the screen.
    pub(in crate::session) fn repaints(
        self,
        earlier: Self,
        shown: Option<&sytui_engine::ScreenBuffer>,
    ) -> bool {
        let sees_through = self.own_background != earlier.own_background
            && self
                .own_background
                .zip(shown)
                .is_some_and(|(color, screen)| screen.shows_background(color));
        let turns = [self, earlier].map(|one| one.sent_text == SentText::AsSeen);
        let turns = turns[0] != turns[1]
            && shown.is_some_and(sytui_engine::ScreenBuffer::holds_right_to_left);
        turns
            || (self.depth != AnsiColorDepth::Monochrome
                && (self.depth != earlier.depth || sees_through))
    }
}

pub(in crate::session) fn frame_options(
    terminal: &NativeTerminal,
    columns: u16,
    context: &CommitContext,
) -> BindingResult<FramePipelineOptions> {
    let terminal_capabilities = terminal.capabilities();
    let profile = context.profile.as_ref();
    let color_depth = frame_color_depth(terminal, context);
    let headless = terminal.is_headless();
    // A headless session has no terminal probe, so it stays control-free unless the host asks
    // for ANSI with an explicit profile or color request.
    let plain_output = plain_output(headless, context);
    let snapshot_sync = capability_value(
        context.capability_snapshot.as_ref(),
        &["synchronized-output", "sync-output", "synchronized_output"],
    );
    let synchronized_output = if headless {
        snapshot_sync.unwrap_or(false)
    } else {
        terminal_capabilities.synchronized_output && snapshot_sync.unwrap_or(true)
    };
    let snapshot_cursor = snapshot_cursor_for_current_route(terminal, context);
    let mode_cursor = context.modes.as_ref().map(|modes| modes.cursor);
    let admitted = cursor_capability(
        headless,
        plain_output,
        terminal_capabilities.cursor,
        terminal.has_current_physical_cursor_proof(),
        mode_cursor,
        snapshot_cursor,
    );
    // A terminal that was asked for its cursor position and did not answer may ignore cursor
    // moves, so it gets plain cells.
    let (plain_output, cursor) = match admitted {
        Err(_)
            if terminal.cursor_probe_unanswered()
                && mode_cursor != Some(false)
                && snapshot_cursor != Some(false) =>
        {
            (true, false)
        }
        admitted => (plain_output, admitted?),
    };
    let snapshot_osc8 = capability_value(context.capability_snapshot.as_ref(), &["osc-8", "osc8"]);
    let osc8 = profile.is_some_and(|value| value.osc8) && snapshot_osc8.unwrap_or(false);
    let mut options = FramePipelineOptions::new(columns);
    options.profile = context.unicode_profile;
    options.selection = context.selection;
    options.one_image_per_cell = terminal.shows_one_image_per_cell();
    options.edge_cells_fill_margin = terminal.fills_margin_from_edge_cells();
    if terminal.footer_rows_may_have_moved() {
        options.redraw = Redraw::AllRows;
    }
    options.sent_text = terminal.sent_text();
    options.ansi.full_frame = context.full_frame;
    options.ansi.capabilities = AnsiCapabilities {
        color_depth,
        synchronized_output,
        cursor,
        osc8,
        underlines: if terminal.draws_styled_underlines() {
            UnderlineSupport::Styled
        } else {
            UnderlineSupport::Straight
        },
    };
    options.ansi.plain_output = plain_output;
    options.ansi.scroll_grid = terminal.scroll_grid();
    options.ansi.own_background = terminal.own_background_to_avoid();
    if terminal.fits_text_into_cells() {
        options.ansi.cluster_widths = ClusterWidths::Stated;
    }
    options.ansi.maximum_bytes = terminal.maximum_output()?;
    Ok(options)
}

fn plain_output(headless: bool, context: &CommitContext) -> bool {
    let profile = context.profile.as_ref();
    profile.is_some_and(|value| value.kind == OutputProfileKind::Plain)
        || (headless && profile.is_none() && context.color_depth.is_none() && !context.no_color)
}

/// Whether this commit's cursor admission is refused only because the physical
/// route has no proof of absolute addressing yet.
pub(in crate::session) fn cursor_admission_waits_for_proof(
    terminal: &NativeTerminal,
    context: &CommitContext,
) -> bool {
    let headless = terminal.is_headless();
    let plain_output = plain_output(headless, context);
    let terminal_cursor = terminal.capabilities().cursor;
    let mode_cursor = context.modes.as_ref().map(|modes| modes.cursor);
    let snapshot_cursor = snapshot_cursor_for_current_route(terminal, context);
    let admitted = |proof| {
        cursor_capability(
            headless,
            plain_output,
            terminal_cursor,
            proof,
            mode_cursor,
            snapshot_cursor,
        )
        .is_ok()
    };
    !headless && admitted(true) && !admitted(false)
}

pub(in crate::session) fn snapshot_cursor_for_current_route(
    terminal: &NativeTerminal,
    context: &CommitContext,
) -> Option<bool> {
    let snapshot = context.capability_snapshot.as_ref()?;
    let cursor = capability_value(Some(snapshot), &["cursor"]);
    if cursor != Some(true) {
        return cursor;
    }
    let route = snapshot.route.as_deref()?;
    terminal.matches_host_route(route, &snapshot.route_generation).then_some(true)
}

#[expect(
    clippy::fn_params_excessive_bools,
    reason = "each flag is an independent capability proof named at the one call site"
)]
fn cursor_capability(
    headless: bool,
    plain_output: bool,
    terminal_cursor: bool,
    physical_cursor_proof: bool,
    mode_cursor: Option<bool>,
    snapshot_cursor: Option<bool>,
) -> BindingResult<bool> {
    if plain_output {
        return Ok(false);
    }
    if headless {
        return Ok(mode_cursor.unwrap_or(false) && snapshot_cursor.unwrap_or(true));
    }
    let supported = (terminal_cursor || physical_cursor_proof || snapshot_cursor == Some(true))
        && mode_cursor.unwrap_or(true)
        && snapshot_cursor.unwrap_or(true);
    if supported {
        return Ok(true);
    }
    Err(BindingError::invalid_input(
        "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: physical ANSI/terminfo output requires cursor controls to repaint existing cells; configure cursor=true with a capability route bound to the current native route, or select a plain streaming profile",
    ))
}

pub(in crate::session) fn profile_default_color_depth(
    profile: &ParsedOutputProfile,
) -> AnsiColorDepth {
    match profile.kind {
        OutputProfileKind::Plain => AnsiColorDepth::Monochrome,
        OutputProfileKind::Ansi => AnsiColorDepth::Ansi16,
        OutputProfileKind::Terminfo => {
            let name = profile.name.as_deref().unwrap_or_default().to_ascii_lowercase();
            if name.contains("256color") { AnsiColorDepth::Ansi256 } else { AnsiColorDepth::Ansi16 }
        }
    }
}

pub(in crate::session) fn effective_color_depth(
    terminal_color_depth: AnsiColorDepth,
    headless: bool,
    context: &CommitContext,
) -> Option<AnsiColorDepth> {
    effective_color_depth_with_fallback(terminal_color_depth, headless, context, true)
}

pub(in crate::session) fn effective_color_depth_with_fallback(
    terminal_color_depth: AnsiColorDepth,
    headless: bool,
    context: &CommitContext,
    fallback_to_terminal: bool,
) -> Option<AnsiColorDepth> {
    let profile = context.profile.as_ref();
    if context.no_color
        || profile.is_some_and(|value| value.no_color || value.kind == OutputProfileKind::Plain)
    {
        return Some(AnsiColorDepth::Monochrome);
    }
    let requested = match (context.color_depth, profile.and_then(|value| value.color_depth)) {
        (Some(context_depth), Some(profile_depth)) => {
            Some(lower_color_depth(context_depth, profile_depth))
        }
        (Some(depth), None) | (None, Some(depth)) => Some(depth),
        (None, None) => profile.map(profile_default_color_depth),
    };
    let requested = requested.or_else(|| fallback_to_terminal.then_some(terminal_color_depth))?;
    let available = if headless { requested } else { terminal_color_depth };
    Some(lower_color_depth(requested, available))
}

pub(in crate::session) const fn ansi_color_depth(
    depth: sytui_terminal::TerminalColorDepth,
) -> AnsiColorDepth {
    match depth {
        sytui_terminal::TerminalColorDepth::Monochrome => AnsiColorDepth::Monochrome,
        sytui_terminal::TerminalColorDepth::Ansi16 => AnsiColorDepth::Ansi16,
        sytui_terminal::TerminalColorDepth::Ansi256 => AnsiColorDepth::Ansi256,
        sytui_terminal::TerminalColorDepth::TrueColor => AnsiColorDepth::TrueColor,
    }
}

pub(in crate::session) fn lower_color_depth(
    requested: AnsiColorDepth,
    available: AnsiColorDepth,
) -> AnsiColorDepth {
    if color_depth_rank(requested) <= color_depth_rank(available) { requested } else { available }
}

pub(in crate::session) const fn color_depth_rank(depth: AnsiColorDepth) -> u8 {
    match depth {
        AnsiColorDepth::Monochrome => 0,
        AnsiColorDepth::Ansi16 => 1,
        AnsiColorDepth::Ansi256 => 2,
        AnsiColorDepth::TrueColor => 3,
    }
}

pub(in crate::session) fn pixel_geometry_from_trusted(
    layout: &LayoutResult,
    trusted: &KittyFrameGeometry,
) -> BindingResult<Option<PixelGeometry>> {
    if layout.viewport.columns != u32::from(trusted.columns)
        || layout.viewport.rows != u32::from(trusted.rows)
    {
        return Ok(None);
    }
    let generation = PixelGeometryGeneration::new(
        trusted.session_generation,
        trusted.route_generation.clone(),
        trusted.resize_generation,
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("native graphics generation failed: {error}"))
    })?;
    let cell =
        PixelDimensions::try_new(trusted.cell_width, trusted.cell_height).map_err(|error| {
            BindingError::invalid_input(format!("native graphics cell geometry failed: {error}"))
        })?;
    let window =
        PixelDimensions::try_new(trusted.window_width, trusted.window_height).map_err(|error| {
            BindingError::invalid_input(format!("native graphics window geometry failed: {error}"))
        })?;
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("native graphics geometry failed: {error}"))
    })?;
    PixelGeometry::from_observed(layout, Some(&witness), &generation).map_err(|error| {
        BindingError::invalid_input(format!("native graphics projection failed: {error}"))
    })
}

#[cfg(test)]
mod tests {
    use super::{
        FrameEncoding, SentText, cursor_capability, frame_options,
        snapshot_cursor_for_current_route,
    };
    use crate::session::capability_value;
    use crate::session::types::parse_capability_snapshot;
    use crate::types::{NativeCapabilityEvidence, NativeCapabilitySnapshot};
    use crate::{NativeHostRouteWitness, session::NativeTerminal};

    fn snapshot(
        state: &str,
        recognition: &str,
        conflict: bool,
        snapshot_generation: &str,
        evidence_generation: &str,
    ) -> NativeCapabilitySnapshot {
        snapshot_for_route(
            "direct",
            state,
            recognition,
            conflict,
            snapshot_generation,
            evidence_generation,
        )
    }

    fn snapshot_for_route(
        route: &str,
        state: &str,
        recognition: &str,
        conflict: bool,
        snapshot_generation: &str,
        evidence_generation: &str,
    ) -> NativeCapabilitySnapshot {
        NativeCapabilitySnapshot {
            route: Some(route.to_owned()),
            route_generation: snapshot_generation.to_owned(),
            evidence: vec![NativeCapabilityEvidence {
                feature: String::from("cursor"),
                state: state.to_owned(),
                source: String::from("environment"),
                route_generation: evidence_generation.to_owned(),
                recognition: recognition.to_owned(),
                conflict,
            }],
        }
    }

    fn snapshot_cursor(snapshot: NativeCapabilitySnapshot) -> Option<bool> {
        let parsed = parse_capability_snapshot(snapshot).expect("valid capability snapshot");
        capability_value(Some(&parsed), &["cursor"])
    }

    #[test]
    fn configured_cursor_evidence_authorizes_addressed_physical_output() {
        let cursor = snapshot_cursor(snapshot("observed", "confirmed", false, "7", "7"));

        assert!(
            cursor_capability(false, false, false, false, Some(true), cursor)
                .expect("route-scoped cursor evidence")
        );
    }

    #[test]
    fn cursor_output_still_requires_mode_and_a_non_plain_profile() {
        let cursor = snapshot_cursor(snapshot("observed", "confirmed", false, "7", "7"));

        let error = cursor_capability(false, false, false, false, Some(false), cursor)
            .expect_err("disabled cursor mode cannot address physical output");
        assert!(error.message().contains("SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED"));
        assert!(
            !cursor_capability(false, true, false, false, Some(true), cursor)
                .expect("plain streaming profile stays control-free")
        );
        assert!(
            !cursor_capability(true, false, false, false, None, None)
                .expect("headless output stays control-free")
        );
        assert!(
            cursor_capability(true, false, false, false, Some(true), cursor)
                .expect("headless explicit output mode")
        );
    }

    #[test]
    fn unknown_disabled_conflicting_and_stale_cursor_evidence_fail_closed() {
        let unknown = snapshot_cursor(snapshot("unknown", "unknown", false, "7", "7"));
        let disabled = snapshot_cursor(snapshot("disabled", "confirmed", false, "7", "7"));
        let conflict = snapshot_cursor(snapshot("observed", "confirmed", true, "7", "7"));

        cursor_capability(false, false, false, false, Some(true), unknown).unwrap_err();
        cursor_capability(false, false, false, false, Some(true), disabled).unwrap_err();
        cursor_capability(false, false, false, false, Some(true), conflict).unwrap_err();
        parse_capability_snapshot(snapshot("observed", "confirmed", false, "7", "6")).unwrap_err();
    }

    #[test]
    fn coherent_cursor_snapshot_cannot_cross_a_replaced_host_route() {
        let mut terminal = NativeTerminal::new_injected(4, 1, 1_024).expect("terminal");
        let generation = terminal.probe_generation();
        terminal
            .bind_host_route_witness(
                Some(NativeHostRouteWitness {
                    route: String::from("direct"),
                    route_generation: String::from("7"),
                    epoch: String::from("0"),
                }),
                &generation,
            )
            .expect("bind current host route");

        let current = crate::session::CommitContext {
            capability_snapshot: Some(
                parse_capability_snapshot(snapshot("observed", "confirmed", false, "7", "7"))
                    .expect("current snapshot"),
            ),
            ..crate::session::CommitContext::default()
        };
        assert_eq!(snapshot_cursor_for_current_route(&terminal, &current), Some(true));

        let stale_generation = crate::session::CommitContext {
            capability_snapshot: Some(
                parse_capability_snapshot(snapshot("observed", "confirmed", false, "6", "6"))
                    .expect("coherent old snapshot"),
            ),
            ..crate::session::CommitContext::default()
        };
        assert_eq!(snapshot_cursor_for_current_route(&terminal, &stale_generation), None);

        let stale_route = crate::session::CommitContext {
            capability_snapshot: Some(
                parse_capability_snapshot(snapshot_for_route(
                    "old-route",
                    "observed",
                    "confirmed",
                    false,
                    "7",
                    "7",
                ))
                .expect("snapshot on replaced route"),
            ),
            ..crate::session::CommitContext::default()
        };
        assert_eq!(snapshot_cursor_for_current_route(&terminal, &stale_route), None);

        let unbound = NativeTerminal::new_injected(4, 1, 1_024).expect("unbound terminal");
        assert_eq!(snapshot_cursor_for_current_route(&unbound, &current), None);
        let disabled = crate::session::CommitContext {
            capability_snapshot: Some(
                parse_capability_snapshot(snapshot("disabled", "confirmed", false, "7", "7"))
                    .expect("disabled snapshot"),
            ),
            ..crate::session::CommitContext::default()
        };
        assert_eq!(snapshot_cursor_for_current_route(&unbound, &disabled), Some(false));
        cursor_capability(false, false, false, false, Some(true), None).unwrap_err();
    }

    /// A screen of one cell filled with `color`.
    fn filled(color: &str) -> sytui_engine::ScreenBuffer {
        use sytui_protocol::{
            BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, NodeGeneration, NodeId,
            PropertyValue, SessionId, TransactionId,
        };
        let text = |value: &str| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text");
        let handle = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(1).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        let style = |name: &str, value| Mutation::SetStyle { handle, name: text(name), value };
        let batch = sytui_protocol::MutationBatch::new(
            sytui_protocol::CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle },
                style("width", PropertyValue::Integer(1)),
                style("height", PropertyValue::Integer(1)),
                style("background", PropertyValue::Text(text(color))),
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        let mut engine = sytui_engine::Engine::new();
        engine.apply_batch(&batch).expect("applied");
        let viewport = sytui_engine::LayoutViewport { columns: 1, rows: 1 };
        engine.layout(viewport).expect("layout");
        let frame = engine
            .commit_frame_with_options(sytui_engine::FramePipelineOptions::new(1))
            .expect("frame");
        frame.composite().screen().clone()
    }

    #[test]
    fn learning_the_terminals_background_repaints_only_a_page_that_uses_it() {
        let context = crate::session::CommitContext {
            color_depth: Some(sytui_engine::AnsiColorDepth::TrueColor),
            ..crate::session::CommitContext::default()
        };
        let mut terminal = NativeTerminal::owning_screen_for_test(b"");
        terminal.receive_for_test(b"\x1bP1$r0;38:2:1:2:3m\x1b\\\x1b[?62;22c");
        let before = FrameEncoding::of(&terminal, &context);
        terminal.receive_for_test(b"\x1b]11;rgb:1010/1414/1818\x07\x1b[?62;22c");
        let after = FrameEncoding::of(&terminal, &context);
        assert!(after.repaints(before, Some(&filled("truecolor:101418"))));
        assert!(!after.repaints(before, Some(&filled("truecolor:000000"))));
        assert!(!after.repaints(after, Some(&filled("truecolor:101418"))));
        let options = frame_options(&terminal, 80, &context).expect("options");
        assert_eq!(options.ansi.own_background, Some([16, 20, 24]));
        // A colour of the palette is one of those the page can use.
        terminal.receive_for_test(b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;22c");
        let black = FrameEncoding::of(&terminal, &context);
        assert!(black.repaints(before, Some(&filled("black"))));
    }

    #[test]
    fn right_to_left_text_is_turned_for_a_terminal_that_answers_as_xterm() {
        let context = crate::session::CommitContext::default();
        let turned = |answers: &[u8]| {
            let terminal = NativeTerminal::owning_screen_for_test(answers);
            frame_options(&terminal, 80, &context).expect("options").sent_text == SentText::AsSeen
        };
        assert!(turned(b"\x1bP>|XTerm(390)\x1b\\\x1b[?64;1;2c"));
        assert!(!turned(b"\x1bP>|Konsole 23.08.5\x1b\\\x1b[?62;1;4c"));
    }

    #[test]
    fn words_are_hidden_only_on_request_in_a_terminal_that_fits_text_into_cells() {
        let hides = |asked: bool, version: &str, behind_tmux: bool| {
            let mut terminal = NativeTerminal::new_injected(10, 6, 4 * 1024 * 1024).expect("new");
            terminal
                .install_trusted_graphics_for_test(7, "kitty", 10, 6, 8, 16, 80, 96)
                .expect("trusted evidence");
            terminal.receive_for_test(format!("\x1bP>|{version}\x1b\\").as_bytes());
            terminal.hide_words_for_test(asked, behind_tmux);
            assert!(terminal.draws_pixel_text());
            terminal.sent_text() == SentText::UnderPictures
        };
        assert!(hides(true, "kitty(0.51.1)", false));
        assert!(!hides(false, "kitty(0.51.1)", false));
        assert!(!hides(true, "kitty(0.51.1)", true));
        assert!(!hides(true, "kitty(0.32.2)", false));
        assert!(!hides(true, "WezTerm 20240203", false), "it was not asked and is not known");
    }

    #[test]
    fn widths_are_stated_only_to_a_terminal_that_fits_text_into_cells() {
        let context = crate::session::CommitContext::default();
        let states = |version: &str, behind_tmux: bool| {
            let mut terminal = NativeTerminal::owning_screen_for_test(
                format!("\x1bP>|{version}\x1b\\").as_bytes(),
            );
            terminal.hide_words_for_test(false, behind_tmux);
            let options = frame_options(&terminal, 80, &context).expect("options");
            options.ansi.cluster_widths == sytui_engine::ClusterWidths::Stated
        };
        assert!(states("kitty(0.51.1)", false));
        assert!(!states("kitty(0.51.1)", true));
        assert!(!states("kitty(0.32.2)", false));
        assert!(!states("WezTerm 20240203", false));
    }
}
