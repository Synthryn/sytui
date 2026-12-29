//! Transaction commit on the coordinator: style context, receipts and the pending applied commit.

use super::super::{
    AnsiColorDepth, AuthoritySnapshot, BindingError, BindingResult, CommitContext, Engine,
    HitTestIndex, HostHandle, LayoutResult, Mutation, MutationBatch, NativeEvent,
    NativeFrameSnapshot, NativeInputDispatcher, NativeInteractionGeometry, NativeTerminal,
    PatchableBatch, PendingCommit, SemanticEvent, StyleCacheContext, StyleCacheNodeIdentity,
    StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth, StyleEnvironment,
    StyleEnvironmentGenerations, StyleLocalStateKey, StyleLocalVariantContext, StyleMotionEvidence,
    StyleMotionPreference, StyleRouteEvidence, StyleRouteKind, authority_snapshot,
    capability_observed_value, patchable_batch, semantic_focusable_node, text_sizing_enabled,
};
use crate::messages::RESIDENT_LIMIT_REFUSAL;
use sytui_engine::{FramePhase, FramePhaseTrace};

use super::output::{
    ansi_color_depth, effective_color_depth_with_fallback, frame_options,
    pixel_geometry_from_trusted, snapshot_cursor_for_current_route,
};
use super::reveal::{reveal_focused_node, solve_layout};
use super::scroll;
use super::validation::{native_hit_regions, patch_hit_geometry, topmost_modal_scope};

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

/// What the receipt of the commit before this candidate already derived.
#[derive(Clone, Copy)]
pub(in crate::session) struct PreviousReceipt<'a> {
    /// Observables of the engine the candidate was cloned from.
    pub(in crate::session) authority: Option<&'a AuthoritySnapshot>,
    /// The presented input dispatcher, when it belongs to that same engine.
    pub(in crate::session) dispatcher: Option<&'a NativeInputDispatcher>,
    /// The geometry the presented engine's last commit delivered and the context it was built
    /// under; `None` when the base engine is not the presented one.
    pub(in crate::session) geometry:
        Option<(&'a CommitContext, &'a std::sync::Arc<NativeInteractionGeometry>)>,
}

impl PreviousReceipt<'_> {
    /// The previous geometry when a text-only commit that solved nothing must reproduce it:
    /// every input of the geometry assembly is unchanged and no rounded hit mask was layered
    /// onto it after the commit.
    fn reusable_geometry(
        &self,
        context: &CommitContext,
    ) -> Option<&std::sync::Arc<NativeInteractionGeometry>> {
        self.comparable_geometry(context).filter(|_| !context.reveal_focus)
    }

    /// The previous geometry when it was assembled from the same inputs as the candidate's,
    /// bar the layout, and carries no rounded hit mask layered onto it after the commit.
    fn comparable_geometry(
        &self,
        context: &CommitContext,
    ) -> Option<&std::sync::Arc<NativeInteractionGeometry>> {
        let (previous, geometry) = self.geometry?;
        (geometry.packed.is_none()
            && previous.session_generation == context.session_generation
            && previous.columns == context.columns
            && previous.rows == context.rows
            && previous.target_bindings == context.target_bindings
            && previous.overlays == context.overlays
            && previous.overlay_backdrops == context.overlay_backdrops
            && geometry.hit_regions.iter().all(|region| region.rounded_mask.is_none()))
        .then_some(geometry)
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
    candidate.set_pixel_text(terminal.draws_pixel_text());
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
    candidate
        .take_style_diagnostics()
        .into_iter()
        .map(|diagnostic| crate::NativeStyleDiagnostic {
            handle: diagnostic.handle.node().get().to_string(),
            program_id: diagnostic.program_id,
            candidate: diagnostic.candidate,
            property: diagnostic.property,
            value: diagnostic.value,
            code: diagnostic.code.to_owned(),
            reason: diagnostic.reason,
            remedy: diagnostic.remedy,
        })
        .collect()
}

/// Rebuild the interaction geometry and hit regions for a layout that cannot share the
/// previous commit's; returns the layout after focus reveal and thumb linking. `base` is the
/// previous geometry when only placements can differ from it, so it can be patched instead.
fn assemble_geometry(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    (mut layout, base): (LayoutResult, Option<&NativeInteractionGeometry>),
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
) -> BindingResult<(LayoutResult, NativeInteractionGeometry)> {
    if pending.context.reveal_focus {
        layout = reveal_focused_node(candidate, pending, transaction, layout, rich_budget)?;
    }
    layout = scroll::link_thumbs(candidate, pending, transaction, layout, rich_budget)?;
    let scroll_anchors = candidate
        .visible_scroll_anchors(&layout)
        .ok_or_else(|| {
            BindingError::internal("native layout anchors do not match the committed geometry")
        })?
        .to_vec();
    if let Some(geometry) = base.and_then(|base| {
        patch_hit_geometry(
            candidate,
            base,
            &layout,
            &scroll_anchors,
            pending.context.geometry_witness(transaction, layout.viewport.rows),
        )
    }) {
        return Ok((layout, geometry?));
    }
    let geometry = NativeInteractionGeometry::from_layout(
        &layout,
        &scroll_anchors,
        transaction,
        pending.context.session_generation,
        pending.context.scene_revision,
        pending.context.root_epoch,
        (&pending.context.overlay_backdrops, &pending.context.overlays),
    )?;
    let modal_scope = topmost_modal_scope(candidate, &geometry)?;
    candidate.set_modal_scope(modal_scope).map_err(|error| {
        BindingError::invalid_input(format!("native modal scope assembly failed: {error}"))
    })?;
    let geometry = geometry.bind_targets(
        &pending.context.target_bindings,
        &candidate.placement_paint_levels(&layout),
    )?;
    let hit_regions = native_hit_regions(candidate, &geometry, modal_scope.is_some())?;
    candidate.replace_hit_regions_owned(hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    Ok((layout, geometry))
}

#[expect(clippy::too_many_lines, reason = "one commit is one ordered pipeline")]
pub(in crate::session) fn apply_pending_commit(
    candidate: &mut Engine,
    pending: &PendingCommit,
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
    let solves_after = candidate.layout_work_stats();
    // A patchable batch leaves structure and callbacks alone; only a text rewrite with no hover,
    // focus or press restyle of stacking or visibility also leaves paint order and hit regions
    // alone, so only it can share the previous geometry. A gesture or a glide in flight moves
    // containers the text solve did not, so it never shares.
    let patchable = patchable_batch(&pending.batch);
    let text_only =
        patchable == Some(PatchableBatch::Text) && candidate.hit_style_revision() == hit_styles;
    let solved_nothing = solves_after.solves > solves_before.solves
        && solves_after.solves - solves_before.solves
            == solves_after.no_op_solves - solves_before.no_op_solves;
    let scroll_idle =
        pending.context.scroll.commands.is_empty() && !candidate.scroll_feel_is_active();
    layout = scroll::run_gestures(candidate, pending, transaction, layout, rich_budget)?;
    layout = scroll::step_glides(candidate, pending, transaction, layout, rich_budget)?;
    let reused_geometry = if text_only && solved_nothing && scroll_idle {
        previous.reusable_geometry(&pending.context).map(std::sync::Arc::clone)
    } else {
        None
    };
    let geometry = if let Some(shared) = reused_geometry.as_ref() {
        // The retained hit map and modal scope of the cloned engine are still current. This
        // entry-less header carries the witness; the worker swaps in the shared snapshot.
        shared.without_entries(pending.context.geometry_witness(transaction, layout.viewport.rows))
    } else {
        // Text edits leave every node's hit state alone, so only placements can have moved.
        let base = (text_only
            && pending.context.overlays.is_empty()
            && pending.context.overlay_backdrops.is_empty())
        .then(|| previous.comparable_geometry(&pending.context))
        .flatten();
        let (revealed, geometry) = assemble_geometry(
            candidate,
            pending,
            transaction,
            (layout, base.map(std::convert::AsRef::as_ref)),
            rich_budget,
        )?;
        layout = revealed;
        geometry
    };
    let (frame, cursor_requires_physical_proof) = commit_frame_for(
        candidate,
        terminal,
        pending.viewport.columns,
        &pending.context,
        &layout,
        rich_budget,
    )?;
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
    candidate.set_motion_cell_frames(!terminal.renders_kitty_graphics());
    applied.motion_wake_delay_micros = candidate
        .motion_wake_delay_micros(|node| {
            layout
                .placements
                .iter()
                .any(|placement| placement.id == node.get() && placement.visible)
        })
        .map(|micros| micros.to_string());
    event.applied = Some(applied);
    let focused_node =
        committed_focus(candidate, &pending.context.style_states, previous_focused_node)?;
    let patched = match (patchable, previous.authority) {
        (Some(_), Some(snapshot)) => {
            snapshot.patched(candidate, transaction, &pending.context, focused_node)?
        }
        _ => None,
    };
    let observables = match patched {
        Some(snapshot) => snapshot,
        None => authority_snapshot(candidate, transaction, &pending.context, focused_node)?,
    };
    let input_dispatcher = if patchable.is_some()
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
        reused_geometry,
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
        .renders_kitty_graphics()
        .then(|| terminal.layout_graphics_geometry())
        .flatten()
        .and_then(|trusted| pixel_geometry_from_trusted(layout, &trusted).ok().flatten());
    let cells_color_caret = cells_color_caret(options.ansi.capabilities.color_depth);
    options.ansi.caret_color = pixel_geometry.is_some() || cells_color_caret;
    // Graphics degrade, never crash: a frame whose graphics planning does not fit the
    // resident limit is shed to cells, which need none of that planning storage.
    let frame = match candidate.commit_frame_with_rich_budget(
        options.clone(),
        pixel_geometry.as_ref(),
        rich_budget,
        terminal,
    ) {
        Err(error)
            if pixel_geometry.is_some() && error.to_string().contains(RESIDENT_LIMIT_REFUSAL) =>
        {
            options.ansi.caret_color = cells_color_caret;
            candidate.commit_frame_with_rich_budget(options, None, rich_budget, terminal)
        }
        result => result,
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native frame assembly failed: {error}"))
    })?;
    Ok((frame, cursor_requires_physical_proof))
}

pub(in crate::session) fn committed_focus(
    engine: &Engine,
    style_states: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    previous: Option<HostHandle>,
) -> BindingResult<Option<HostHandle>> {
    let mut explicit = None;
    let mut previous_blurred = false;
    for (identity, state) in style_states {
        match state.state(StyleLocalStateKey::Focus) {
            Some(true) => {
                if explicit.replace(*identity).is_some() {
                    return Err(BindingError::invalid_input(
                        "commit focus evidence names multiple nodes",
                    ));
                }
            }
            Some(false) => {
                previous_blurred |= previous.is_some_and(|focused| {
                    focused.node().get() == identity.id
                        && focused.generation().get() == identity.generation
                });
            }
            None => {}
        }
    }

    if let Some(identity) = explicit {
        let Some(handle) = scene_handle(engine, identity) else {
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
    if previous_blurred {
        return Ok(None);
    }
    Ok(semantic_focusable_node(engine, previous).then_some(previous))
}

pub(in crate::session) fn scene_handle(
    engine: &Engine,
    identity: StyleCacheNodeIdentity,
) -> Option<HostHandle> {
    let mut found = None;
    engine
        .visit_scene(|node| {
            let handle = node.handle();
            let matches = handle.node().get() == identity.id
                && handle.generation().get() == identity.generation;
            if matches {
                found = Some(handle);
            }
            !matches
        })
        .ok()?;
    found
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

    #[test]
    fn explicit_cursor_snapshot_is_independent_of_graphics_proof() {
        assert!(requires_physical_cursor_proof(true, false, true, None));
        assert!(!requires_physical_cursor_proof(true, false, true, Some(true)));
        assert!(!requires_physical_cursor_proof(true, true, true, None));
        assert!(!requires_physical_cursor_proof(false, false, true, Some(true)));
    }
}
