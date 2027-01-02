//! Transaction commit on the coordinator: style context, receipts and the pending applied commit.

use super::super::{
    AnsiColorDepth, AuthoritySnapshot, BindingError, BindingResult, CommitContext, Engine,
    HitTestIndex, HostHandle, LayoutResult, Mutation, MutationBatch, NativeEvent,
    NativeFrameSnapshot, NativeInputDispatcher, NativeInteractionGeometry, NativeTerminal,
    PendingCommit, SemanticEvent, StyleCacheContext, StyleCapabilityEvidence, StyleCapabilityTier,
    StyleColorDepth, StyleEnvironment, StyleEnvironmentGenerations, StyleMotionEvidence,
    StyleMotionPreference, StyleRouteEvidence, StyleRouteKind, authority_snapshot,
    capability_observed_value, keeps_hit_states, keeps_routes, semantic_focusable_node,
    text_sizing_enabled,
};
use crate::messages::RESIDENT_LIMIT_REFUSAL;
use sytui_engine::{FramePhase, FramePhaseTrace, StyleStates, uncounted};

use super::geometry::{CommitGeometry, PreviousReceipt, commit_geometry};
use super::output::{
    ansi_color_depth, effective_color_depth_with_fallback, frame_options,
    pixel_geometry_from_trusted, snapshot_cursor_for_current_route,
};
use super::picture_limit;
use super::reveal::{reveal_focused_node, solve_layout};
use super::scroll;

pub(in crate::session) fn commit_transaction(batch: &MutationBatch) -> BindingResult<u64> {
    batch
        .operations()
        .iter()
        .find_map(|operation| match operation {
            Mutation::Commit { transaction } => Some(transaction.get()),
            _ => None,
        })
        .ok_or_else(|| BindingError::internal("admitted mutation batch has no commit"))
}

pub(in crate::session) fn style_cache_context(
    terminal: &NativeTerminal,
    pending: &PendingCommit,
) -> StyleCacheContext {
    let context = &pending.context;
    let terminal_capabilities = terminal.capabilities();
    let snapshot = context.capability_snapshot.as_ref();
    let route_generation = snapshot
        .and_then(|snapshot| snapshot.route_generation.parse::<u64>().ok())
        .unwrap_or(context.session_generation);
    let color_depth = style_cache_color_depth(terminal, context);
    let mouse = capability_observed_value(
        snapshot,
        &["mouse", "mouse.cell"],
        context
            .modes
            .map(|modes| modes.mouse)
            .or_else(|| (!terminal.is_headless()).then_some(terminal_capabilities.mouse)),
    );
    let synchronized_output = capability_observed_value(
        snapshot,
        &["synchronized-output", "sync-output", "synchronized_output"],
        (!terminal.is_headless()).then_some(terminal_capabilities.synchronized_output),
    );
    let pixel_geometry = capability_observed_value(
        snapshot,
        &["pixel-geometry", "mouse.pixel"],
        terminal.trusted_graphics_geometry().map(|_| true),
    );
    let media = capability_observed_value(snapshot, &["media", "graphics", "kitty"], None);
    let tier = if media == Some(true) || pixel_geometry == Some(true) {
        StyleCapabilityTier::Media
    } else if color_depth != StyleColorDepth::Unknown
        || mouse.is_some()
        || synchronized_output.is_some()
    {
        StyleCapabilityTier::EnhancedCell
    } else if !terminal.is_headless() {
        StyleCapabilityTier::Cell
    } else {
        StyleCapabilityTier::Unknown
    };
    let mut capabilities =
        StyleCapabilityEvidence::new(tier, route_generation).with_color_depth(color_depth);
    if let Some(mouse) = mouse {
        capabilities = capabilities.with_mouse(mouse);
    }
    if let Some(pixel_geometry) = pixel_geometry {
        capabilities = capabilities.with_pixel_geometry(pixel_geometry);
    }
    if let Some(synchronized_output) = synchronized_output {
        capabilities = capabilities.with_synchronized_output(synchronized_output);
    }
    let route = snapshot
        .and_then(|snapshot| snapshot.route.as_deref())
        .and_then(style_route_kind)
        .or_else(|| (!terminal.is_headless()).then_some(StyleRouteKind::Local))
        .unwrap_or(StyleRouteKind::Unknown);
    let motion = if context.reduced_motion == Some(true)
        || capability_observed_value(snapshot, &["reduced-motion", "motion-reduce"], None)
            == Some(true)
    {
        StyleMotionPreference::Reduced
    } else if context.reduced_motion == Some(false)
        || capability_observed_value(snapshot, &["motion-safe", "motion-standard"], None)
            == Some(true)
    {
        StyleMotionPreference::Standard
    } else {
        StyleMotionPreference::Unknown
    };
    let environment = StyleEnvironment::with_generations(
        StyleEnvironmentGenerations::new(
            route_generation,
            route_generation,
            context.session_generation,
        ),
        capabilities,
        StyleRouteEvidence::new(route, route_generation),
        StyleMotionEvidence::new(motion, context.session_generation),
    );
    let style_context = StyleCacheContext::new()
        .with_environment(environment)
        .with_viewport(pending.viewport.layout(), context.scene_revision.max(1));
    mouse.map_or(style_context, |value| style_context.with_local_mouse(value))
}

pub(in crate::session) fn style_cache_color_depth(
    terminal: &NativeTerminal,
    context: &CommitContext,
) -> StyleColorDepth {
    let terminal_color_depth = ansi_color_depth(terminal.capabilities().color_depth);
    match effective_color_depth_with_fallback(
        terminal_color_depth,
        terminal.is_headless(),
        context,
        false,
    ) {
        Some(depth) => style_color_depth(depth),
        None if terminal.is_headless() => StyleColorDepth::Unknown,
        None => style_color_depth(terminal_color_depth),
    }
}

pub(in crate::session) fn style_color_depth(depth: AnsiColorDepth) -> StyleColorDepth {
    match depth {
        AnsiColorDepth::Monochrome => StyleColorDepth::Monochrome,
        AnsiColorDepth::Ansi16 => StyleColorDepth::Ansi16,
        AnsiColorDepth::Ansi256 => StyleColorDepth::Ansi256,
        AnsiColorDepth::TrueColor => StyleColorDepth::TrueColor,
    }
}

pub(in crate::session) fn style_route_kind(route: &str) -> Option<StyleRouteKind> {
    match route {
        "local" => Some(StyleRouteKind::Local),
        "remote" => Some(StyleRouteKind::Remote),
        "ssh" => Some(StyleRouteKind::Ssh),
        "tmux" => Some(StyleRouteKind::Tmux),
        "zellij" => Some(StyleRouteKind::Zellij),
        "mosh" => Some(StyleRouteKind::Mosh),
        "conpty" => Some(StyleRouteKind::Conpty),
        "nested" => Some(StyleRouteKind::Nested),
        "bandwidth-constrained" => Some(StyleRouteKind::BandwidthConstrained),
        _ => None,
    }
}

/// The dispatcher is `None` when the presented one is still valid for the candidate.
pub(in crate::session) type AppliedPendingCommit = (
    NativeEvent,
    sytui_engine::CommittedFrame,
    AuthoritySnapshot,
    Option<NativeInputDispatcher>,
    HitTestIndex,
    Option<HostHandle>,
    bool,
    Option<std::sync::Arc<NativeInteractionGeometry>>,
);

/// Lays the candidate out for what the terminal draws now.
pub(in crate::session) fn take_route(candidate: &mut Engine, terminal: &NativeTerminal) {
    candidate.set_pixel_text(terminal.draws_pixel_text());
    candidate.set_pixel_layout(terminal.lays_out_in_pixels());
    candidate.set_pixel_route(terminal.lays_out_for_pictures());
}

fn prepare_candidate(
    candidate: &mut Engine,
    pending: &PendingCommit,
    terminal: &NativeTerminal,
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
    completion: &mut Option<FramePhaseTrace>,
) -> BindingResult<()> {
    // The engine marks its phase boundaries on the trace; the commit takes it back at the end.
    candidate.set_phase_trace(completion.take());
    candidate.set_style_cache_context(style_cache_context(terminal, pending));
    candidate.set_cell_pixel_metrics(terminal.observed_cell_pixels());
    candidate.set_reported_cell_size(terminal.reported_cell_pixels());
    let (foreground, background) = terminal.default_colors();
    candidate.set_default_colors(foreground, background);
    take_route(candidate, terminal);
    candidate
        .set_text_sizing(terminal.draws_scaled_text() && text_sizing_enabled(&pending.context));
    candidate.set_program_environment(sytui_engine::ProgramEnvironment {
        dark: pending.context.dark,
        reduced_motion: pending.context.reduced_motion,
        // Mouse reporting on is a pointing device; the host's own flag wins when it gave one.
        hover_capable: pending
            .context
            .hover_capable
            .or(pending.context.modes.map(|modes| modes.mouse)),
        forced_colors: Some(pending.context.no_color),
        contrast: Some(pending.context.contrast),
    });
    candidate
        .set_style_state_evidence_in_place_with_rich_budget(
            &pending.context.style_states,
            rich_budget,
        )
        .map_err(|error| {
            BindingError::invalid_input(format!(
                "native style state evidence was rejected: {error}"
            ))
        })?;
    candidate.apply_batch_in_place_with_rich_budget(&pending.batch, rich_budget).map_err(
        |error| {
            let kind = match error.kind() {
                sytui_engine::EngineErrorKind::NodeLimitExceeded { limit, count } => {
                    crate::BindingErrorKind::NodeLimitExceeded { limit, count }
                }
                _ => crate::BindingErrorKind::InvalidInput,
            };
            BindingError::new(kind, format!("mutation batch rejected during execution: {error}"))
        },
    )?;
    Ok(())
}

fn image_diagnostic(node: sytui_protocol::NodeId) -> crate::NativeStyleDiagnostic {
    crate::NativeStyleDiagnostic {
        handle: node.get().to_string(),
        program_id: 0,
        candidate: format!("image {}", node.get()),
        property: "source".to_owned(),
        value: String::new(),
        code: "SYTUI_IMAGE_DECODE_FAILED".to_owned(),
        reason: "the picture could not be decoded".to_owned(),
        remedy: "supply a bounded PNG or JPEG".to_owned(),
    }
}

fn take_style_diagnostics(candidate: &mut Engine) -> Vec<crate::NativeStyleDiagnostic> {
    candidate.take_style_diagnostics().into_iter().map(crate::NativeStyleDiagnostic::from).collect()
}

pub(in crate::session) fn apply_pending_commit(
    candidate: &mut Engine,
    pending: &mut PendingCommit,
    terminal: &NativeTerminal,
    previous_focused_node: Option<HostHandle>,
    previous: PreviousReceipt<'_>,
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
    completion: &mut Option<FramePhaseTrace>,
) -> BindingResult<AppliedPendingCommit> {
    let transaction = commit_transaction(&pending.batch)?;
    let hit_styles = candidate.hit_style_revision();
    prepare_candidate(candidate, pending, terminal, rich_budget, completion)?;
    let mut style_diagnostics = take_style_diagnostics(candidate);
    if let Some(feel) = pending.context.scroll.feel {
        candidate.scroll_feel().configure(feel);
    }
    let solves_before = candidate.layout_work_stats();
    let mut layout = solve_layout(candidate, pending.viewport, &pending.context)?;
    pending.context.keep_presented_overlays(&layout);
    layout = scroll::run_gestures(candidate, pending, transaction, layout, rich_budget)?;
    layout = scroll::step_glides(candidate, pending, transaction, layout, rich_budget)?;
    let (mut layout, revealed) =
        reveal_focused_node(candidate, pending, transaction, layout, rich_budget)?;
    layout = scroll::link_thumbs(candidate, pending, transaction, layout, rich_budget)?;
    let (frame, cursor_requires_physical_proof, layout) =
        picture_limit::compose(candidate, terminal, pending, layout, rich_budget)?;
    let pending = &*pending;
    candidate.note_scroll_standing(&layout);
    let solves_after = candidate.layout_work_stats();
    let solved_nothing = solves_after.solves > solves_before.solves
        && solves_after.solves - solves_before.solves
            == solves_after.no_op_solves - solves_before.no_op_solves;
    // Such a batch leaves what a pointer hits and the callbacks of the nodes that were there alone,
    // and the engine reports a restyle that changed the former or the stacking, so the previous
    // geometry can differ by moves and by nodes that came or went only.
    let base = (keeps_hit_states(&pending.batch) && candidate.hit_style_revision() == hit_styles)
        .then(|| previous.comparable_geometry(&pending.context))
        .flatten();
    let CommitGeometry { geometry, shared } =
        commit_geometry(candidate, pending, transaction, &layout, base, solved_nothing)?;
    // Pictures are decoded while the frame is painted.
    style_diagnostics.extend(candidate.take_image_failures().into_iter().map(image_diagnostic));
    candidate.enter_frame_phase(FramePhase::Receipt);
    // Header only: the receipt retains the committed screen and builds the span and cell
    // tables when something reads them.
    let native_frame =
        NativeFrameSnapshot::header_from_committed(&frame, pending.context.unicode_profile)?;
    let node_count = candidate.node_count();
    let mut event = NativeEvent::from(SemanticEvent { transaction, node_count });
    event.style_diagnostics = (!style_diagnostics.is_empty()).then_some(style_diagnostics);
    let mut applied = pending.context.applied(
        transaction,
        geometry,
        native_frame,
        frame.ansi().spans(),
        layout.viewport.rows,
    )?;
    candidate.set_motion_cell_frames(!terminal.draws_pictures());
    applied.motion_wake_delay_micros = candidate
        .motion_wake_delay_micros(|node| {
            layout
                .placements
                .iter()
                .any(|placement| placement.id == node.get() && placement.visible)
        })
        .map(|micros| micros.to_string());
    applied.settled_exits =
        candidate.settled_exits().into_iter().map(|node| node.get().to_string()).collect();
    applied.revealed = revealed;
    event.applied = Some(applied);
    let focused_node =
        committed_focus(candidate, &pending.context.style_states, previous_focused_node)?;
    let fresh = || authority_snapshot(candidate, transaction, &pending.context, focused_node);
    let patched = match previous.authority {
        Some(snapshot) => {
            snapshot.patched(candidate, transaction, &pending.context, focused_node)?
        }
        None => None,
    };
    let observables = match patched {
        Some(snapshot) => {
            debug_assert_eq!(
                Ok(format!("{:?}", snapshot.to_native())),
                uncounted(fresh).map(|fresh| format!("{:?}", fresh.to_native())),
            );
            snapshot
        }
        None => fresh()?,
    };
    let input_dispatcher = if keeps_routes(&pending.batch)
        && previous
            .dispatcher
            .is_some_and(|routes| routes.bound_under(&pending.context.target_bindings))
    {
        None
    } else {
        Some(NativeInputDispatcher::from_engine(candidate, &pending.context.target_bindings)?)
    };
    *completion = candidate.take_phase_trace();
    Ok((
        event,
        frame,
        observables,
        input_dispatcher,
        candidate.hit_test_snapshot(),
        focused_node,
        cursor_requires_physical_proof,
        shared,
    ))
}

/// Whether a cell frame sets the cursor's colour. A caret colour is exact RGB, so a terminal
/// drawn in its own sixteen colours, or in none, keeps the cursor its user configured.
const fn cells_color_caret(depth: sytui_engine::AnsiColorDepth) -> bool {
    matches!(depth, sytui_engine::AnsiColorDepth::Ansi256 | sytui_engine::AnsiColorDepth::TrueColor)
}

/// Assemble the next frame of a laid-out candidate. A graphics-only follow-up
/// reuses this with the context of the commit it continues. The flag reports
/// whether the output needs a physical cursor proof before it is written.
pub(in crate::session) fn commit_frame_for(
    candidate: &mut Engine,
    terminal: &NativeTerminal,
    columns: u16,
    context: &CommitContext,
    layout: &LayoutResult,
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
) -> BindingResult<(sytui_engine::CommittedFrame, bool)> {
    let mut options = frame_options(terminal, columns, context)?;
    // The window opens with the first frame whatever it holds, so a later page never hides.
    let pending_window = terminal.graphics_pending_window();
    options.graphics_pending = pending_window && candidate.has_cell_fallbacks();
    if options.graphics_pending {
        terminal.note_pending_fallbacks_hidden();
    }
    let snapshot_cursor = snapshot_cursor_for_current_route(terminal, context);
    let cursor_requires_physical_proof = requires_physical_cursor_proof(
        options.ansi.capabilities.cursor,
        terminal.capabilities().cursor,
        terminal.has_current_physical_cursor_proof(),
        snapshot_cursor,
    );
    // Pixel text is laid out for a route whose placement is proven; a frame lowered to
    // cells beside it would hold concealed text no surface draws.
    let pixel_geometry = terminal
        .draws_pictures()
        .then(|| terminal.layout_graphics_geometry())
        .flatten()
        .and_then(|trusted| pixel_geometry_from_trusted(layout, &trusted).ok().flatten());
    let cells_color_caret = cells_color_caret(options.ansi.capabilities.color_depth);
    options.ansi.caret_color = pixel_geometry.is_some() || cells_color_caret;
    // Graphics degrade, never crash: a frame whose graphics planning does not fit the
    // resident limit is shed to cells, which need none of that planning storage.
    terminal.note_frame_without_pictures(None);
    terminal.note_frame_clears(options.ansi.full_frame);
    let frame = match candidate.commit_frame_with_rich_budget(
        options.clone(),
        pixel_geometry.as_ref(),
        rich_budget,
        terminal,
    ) {
        Err(error)
            if pixel_geometry.is_some() && error.to_string().contains(RESIDENT_LIMIT_REFUSAL) =>
        {
            terminal.note_frame_without_pictures(Some(
                "native picture planning exceeded the resident limit",
            ));
            options.ansi.caret_color = cells_color_caret;
            candidate.commit_frame_with_rich_budget(options, None, rich_budget, terminal)
        }
        result => result,
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native frame assembly failed: {error}"))
    })?;
    if frame.graphics().is_cell_only_fallback() {
        terminal.note_frame_without_pictures(Some("native pictures exceeded the graphics limits"));
    }
    Ok((frame, cursor_requires_physical_proof))
}

pub(in crate::session) fn committed_focus(
    engine: &Engine,
    style_states: &StyleStates,
    previous: Option<HostHandle>,
) -> BindingResult<Option<HostHandle>> {
    let mut focused = style_states.focused();
    let explicit = focused.next();
    if focused.next().is_some() {
        return Err(BindingError::invalid_input("commit focus evidence names multiple nodes"));
    }
    if let Some((node, generation)) = explicit {
        let Some(handle) = engine.scene_handle(node.get(), generation) else {
            // The host named a node removed since the frame it was last shown:
            // focus stays where it was, as for a node that cannot take it.
            return Ok(previous.filter(|focused| semantic_focusable_node(engine, *focused)));
        };
        if !semantic_focusable_node(engine, handle) {
            // `focus` is also a style predicate, so ignore it on nodes that cannot take focus.
            return Ok(previous.filter(|focused| semantic_focusable_node(engine, *focused)));
        }
        return Ok(Some(handle));
    }

    let Some(previous) = previous else { return Ok(None) };
    let blurred = style_states.get(previous.node()).is_some_and(|(generation, state)| {
        generation == previous.generation().get() && state.focus == Some(false)
    });
    if blurred {
        return Ok(None);
    }
    Ok(semantic_focusable_node(engine, previous).then_some(previous))
}

fn requires_physical_cursor_proof(
    cursor_enabled: bool,
    terminal_cursor: bool,
    physical_cursor_proof: bool,
    snapshot_cursor: Option<bool>,
) -> bool {
    cursor_enabled && !terminal_cursor && physical_cursor_proof && snapshot_cursor != Some(true)
}

#[cfg(test)]
mod tests {
    use super::{commit_frame_for, prepare_candidate, requires_physical_cursor_proof};
    use crate::config::PixelSettings;
    use crate::session::{CommitContext, NativeTerminal, PendingCommit, types::ViewportSnapshot};
    use sytui_engine::{Engine, EngineResult, LayoutViewport, RichStyleBudget};
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation,
        MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    struct Unlimited;

    impl RichStyleBudget for Unlimited {
        fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
            Ok(())
        }

        fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
            Ok(())
        }
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
    }

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    /// A 4x1 blue root under group opacity and a shadow: a scene that promotes to pixels
    /// wherever a graphics frame is built.
    fn promoting_scene() -> PendingCommit {
        let (root, label) = (handle(1), handle(2));
        let style = |name: &str, value: PropertyValue| Mutation::SetStyle {
            handle: root,
            name: text(name),
            value,
        };
        let shadow = sytui_protocol::StyleShadowValue::new(
            0,
            0,
            1,
            0,
            sytui_protocol::StylePaintColor::Ansi16(0),
        )
        .expect("shadow");
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: label, parent: root, text: text("label") },
                style("width", PropertyValue::Integer(4)),
                style("height", PropertyValue::Integer(1)),
                style("background", PropertyValue::Text(text("blue"))),
                style("shadow", PropertyValue::Shadow(Some(shadow))),
                style("opacity", PropertyValue::Integer(128)),
                Mutation::Append { parent: root, child: label },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        PendingCommit {
            batch,
            context: CommitContext::default(),
            viewport: ViewportSnapshot { columns: 4, rows: 1 },
            transaction: 1,
            recovery_for: None,
            resident_bytes: 0,
            rich_resident_bytes: 0,
        }
    }

    fn terminal(proof: Option<bool>) -> NativeTerminal {
        let mut terminal = NativeTerminal::new_injected(4, 1, 4 * 1024 * 1024).expect("terminal");
        if let Some(placement_proven) = proof {
            terminal
                .install_trusted_graphics_for_test(7, "kitty", 4, 1, 8, 16, 32, 16)
                .expect("trusted evidence");
            if !placement_proven {
                terminal.drop_static_proof_for_test();
            }
        }
        terminal
    }

    /// The frame and whether the candidate lays out pixel text, after the commit's own steps.
    fn commit(terminal: &NativeTerminal) -> (sytui_engine::CommittedFrame, bool) {
        let pending = promoting_scene();
        let mut candidate = Engine::new();
        prepare_candidate(&mut candidate, &pending, terminal, &mut Unlimited, &mut None)
            .expect("prepared");
        let layout = candidate.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
        let (frame, _) = commit_frame_for(
            &mut candidate,
            terminal,
            4,
            &pending.context,
            &layout,
            &mut Unlimited,
        )
        .expect("frame");
        (frame, candidate.pixel_text())
    }

    fn conceals(frame: &sytui_engine::CommittedFrame) -> bool {
        let table = sytui_engine::AnsiStyleTable::new();
        (0..4)
            .any(|column| table.get(frame.screen().cell(0, column).expect("cell").style()).conceal)
    }

    #[test]
    fn sessions_without_a_proven_placement_commit_cells_with_no_concealed_text() {
        for (name, proof) in [("no evidence", None), ("capabilities only", Some(false))] {
            let terminal = terminal(proof);
            let (frame, pixel_text) = commit(&terminal);
            assert!(!pixel_text, "{name}: text is laid out as cells");
            assert_eq!(frame.graphics().resources(), [], "{name}: no surface");
            assert!(!conceals(&frame), "{name}: no concealed cell");
        }
    }

    #[test]
    fn a_proven_placement_commits_pixel_surfaces_and_pixel_text() {
        let terminal = terminal(Some(true));
        let (frame, pixel_text) = commit(&terminal);
        assert!(pixel_text);
        assert_ne!(frame.graphics().resources(), []);
    }

    #[test]
    fn losing_the_proof_between_commits_returns_the_next_commit_to_cells() {
        let mut terminal = terminal(Some(true));
        assert!(commit(&terminal).1);
        terminal.drop_static_proof_for_test();
        let (frame, pixel_text) = commit(&terminal);
        assert!(!pixel_text);
        assert!(!conceals(&frame));
    }

    /// The packets of `cell:flex` (program 1) and `pixel:p-4` (program 2) as the package's
    /// compiler encodes them.
    const CELL_FLEX: &str = concat!(
        "53595450000004000100000005000000636c6173730900000063656c6c3a666c657801000000070000006469",
        "73706c617904000000666c657800090000007574696c69746965730000000001000000000000000100000000",
        "01000000060400000067726964010000000400000073656c66000000000000000000110000007461696c7769",
        "6e6463737340342e332e35350000007468656d652e637373202b20406c61796572207574696c697469657320",
        "7b20407461696c77696e64207574696c69746965733b207d0b0000002e63656c6c5c3a666c6578",
    );
    const PIXEL_P4: &str = concat!(
        "53595450000004000200000005000000636c61737309000000706978656c3a702d3401000000070000007061",
        "6464696e671800000063616c6328766172282d2d73706163696e6729202a20342900090000007574696c6974",
        "6965730000000001000000000000000200000000010000000206040000006772696401000000040000007365",
        "6c66000000000001000000090000002d2d73706163696e6707000000302e323572656d01110000007461696c",
        "77696e6463737340342e332e35350000007468656d652e637373202b20406c61796572207574696c69746965",
        "73207b20407461696c77696e64207574696c69746965733b207d0b0000002e706978656c5c3a702d34",
    );

    fn packet(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex digit"))
            .collect()
    }

    /// Commits `operations` as the session does and says whether `cell:` and `pixel:` apply.
    fn variants(
        engine: &mut Engine,
        terminal: &NativeTerminal,
        transaction: u64,
        mut operations: Vec<Mutation>,
    ) -> (bool, bool) {
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        let mut pending = promoting_scene();
        pending.batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        prepare_candidate(engine, &pending, terminal, &mut Unlimited, &mut None).expect("prepared");
        applied_variants(engine)
    }

    fn applied_variants(engine: &Engine) -> (bool, bool) {
        let view = engine.node(handle(2)).expect("view");
        let styles = view.styles();
        (
            styles.get("display") == Some(&PropertyValue::Text(text("flex"))),
            styles.get("padding-top").is_some(),
        )
    }

    #[test]
    fn class_variants_follow_the_surfaces_whatever_draws_the_text() {
        let scene = || {
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::RegisterPrograms { packets: vec![packet(CELL_FLEX), packet(PIXEL_P4)] },
                Mutation::AttachPrograms {
                    handle: handle(2),
                    program_ids: vec![1, 2],
                    theme_scope_id: 0,
                },
            ]
        };
        for terminal_text in [false, true] {
            let mut pictures = terminal(Some(true));
            pictures.set_pixels_for_test(PixelSettings { terminal_text, pixel_layout: false });
            let mut engine = Engine::new();
            assert_eq!(variants(&mut engine, &pictures, 1, scene()), (false, true));
            assert_eq!(engine.pixel_text(), !terminal_text);
            // The route is lost, then proven again, in the middle of the session.
            pictures.drop_static_proof_for_test();
            assert_eq!(variants(&mut engine, &pictures, 2, vec![]), (true, false));
            let mut proven = terminal(Some(true));
            proven.set_pixels_for_test(PixelSettings { terminal_text, pixel_layout: false });
            assert_eq!(variants(&mut engine, &proven, 3, vec![]), (false, true));
            // A follow-up draws the committed scene again without a batch.
            engine.set_pixel_route(false);
            engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
            assert_eq!(applied_variants(&engine), (true, false));
        }
        let mut engine = Engine::new();
        assert_eq!(variants(&mut engine, &terminal(None), 1, scene()), (true, false));
    }

    #[test]
    fn layout_is_in_pixels_where_the_host_asks_and_the_terminal_shows_them() {
        let solved_in_pixels = |proof: Option<bool>, pixel_layout: bool| {
            let mut terminal = terminal(proof);
            terminal.set_pixels_for_test(PixelSettings { pixel_layout, terminal_text: false });
            let mut candidate = Engine::new();
            let pending = promoting_scene();
            prepare_candidate(&mut candidate, &pending, &terminal, &mut Unlimited, &mut None)
                .expect("prepared");
            let layout = candidate.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
            layout.placements.exact().is_some()
        };
        assert!(solved_in_pixels(Some(true), true));
        assert!(!solved_in_pixels(Some(true), false));
        assert!(!solved_in_pixels(None, true));
    }

    #[test]
    fn explicit_cursor_snapshot_is_independent_of_graphics_proof() {
        assert!(requires_physical_cursor_proof(true, false, true, None));
        assert!(!requires_physical_cursor_proof(true, false, true, Some(true)));
        assert!(!requires_physical_cursor_proof(true, true, true, None));
        assert!(!requires_physical_cursor_proof(false, false, true, Some(true)));
    }
}
