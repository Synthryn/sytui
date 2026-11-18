//! Transaction commit on the coordinator: style context, receipts and the pending applied commit.

use super::super::{
    AnsiColorDepth, AuthoritySnapshot, BTreeSet, BindingError, BindingResult, CommitContext,
    Engine, HitTestIndex, HostHandle, LayoutResult, Mutation, MutationBatch, NativeEvent,
    NativeFrameSnapshot, NativeInputDispatcher, NativeInteractionGeometry, NativeTerminal,
    PatchableBatch, PendingCommit, SemanticEvent, StyleCacheContext, StyleCacheNodeIdentity,
    StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth, StyleEnvironment,
    StyleEnvironmentGenerations, StyleLocalStateKey, StyleLocalVariantContext, StyleMotionEvidence,
    StyleMotionPreference, StyleRouteEvidence, StyleRouteKind, authority_snapshot,
    capability_observed_value, collect_scene_handles, patchable_batch, semantic_focusable_node,
};
use crate::messages::RESIDENT_LIMIT_REFUSAL;
use sytui_engine::{FramePhase, FramePhaseTrace};

use super::output::{
    ansi_color_depth, effective_color_depth_with_fallback, frame_options,
    pixel_geometry_from_trusted, snapshot_cursor_for_current_route,
};
use super::reveal::{reveal_focused_node, solve_layout};
use super::scroll;
use super::validation::{native_hit_regions, topmost_modal_scope};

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
        let (previous, geometry) = self.geometry?;
        (!context.reveal_focus
            && geometry.packed.is_none()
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

/// Hand the pending commit's environment and mutations to the candidate engine.
fn prepare_candidate(
    candidate: &mut Engine,
    pending: &PendingCommit,
    terminal: &NativeTerminal,
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
    completion: &mut Option<FramePhaseTrace>,
) -> BindingResult<()> {
    // The engine enters its own layout, style, composition, damage, and output
    // boundaries on the trace; it comes back out when the commit is assembled.
    candidate.set_phase_trace(completion.take());
    candidate.set_style_cache_context(style_cache_context(terminal, pending));
    candidate.set_cell_pixel_metrics(terminal.observed_cell_pixels());
    candidate.set_program_environment(sytui_engine::ProgramEnvironment {
        dark: pending.context.dark,
        reduced_motion: pending.context.reduced_motion,
        hover_capable: pending.context.hover_capable,
        high_contrast: Some(pending.context.no_color),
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
/// previous commit's; returns the layout after focus reveal and thumb linking.
fn assemble_geometry(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    mut layout: LayoutResult,
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
) -> BindingResult<(LayoutResult, NativeInteractionGeometry)> {
    if pending.context.reveal_focus {
        layout = reveal_focused_node(candidate, pending, transaction, layout, rich_budget)?;
    }
    layout = scroll::link_thumbs(candidate, pending, transaction, layout, rich_budget)?;
    let scroll_anchors = candidate.visible_scroll_anchors(&layout).ok_or_else(|| {
        BindingError::internal("native layout anchors do not match the committed geometry")
    })?;
    let geometry = NativeInteractionGeometry::from_layout(
        &layout,
        scroll_anchors,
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
    candidate.replace_hit_regions(&hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    Ok((layout, geometry))
}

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
    prepare_candidate(candidate, pending, terminal, rich_budget, completion)?;
    let style_diagnostics = take_style_diagnostics(candidate);
    if let Some(feel) = pending.context.scroll.feel {
        candidate.scroll_feel().configure(feel);
    }
    let solves_before = candidate.layout_work_stats();
    let mut layout = solve_layout(candidate, pending.viewport, &pending.context)?;
    let solves_after = candidate.layout_work_stats();
    // A patchable batch leaves structure and callbacks alone; only a text rewrite also leaves
    // paint order and hit regions alone, so only it can share the previous geometry. A gesture or
    // a glide in flight moves containers the text solve did not, so it never shares.
    let patchable = patchable_batch(&pending.batch);
    let solved_nothing = solves_after.solves > solves_before.solves
        && solves_after.solves - solves_before.solves
            == solves_after.no_op_solves - solves_before.no_op_solves;
    let scroll_idle =
        pending.context.scroll.commands.is_empty() && !candidate.scroll_feel_is_active();
    layout = scroll::run_gestures(candidate, pending, transaction, layout, rich_budget)?;
    layout = scroll::step_glides(candidate, pending, transaction, layout, rich_budget)?;
    let reused_geometry =
        if patchable == Some(PatchableBatch::Text) && solved_nothing && scroll_idle {
            previous.reusable_geometry(&pending.context).map(std::sync::Arc::clone)
        } else {
            None
        };
    let geometry = if let Some(shared) = reused_geometry.as_ref() {
        // The retained hit map and modal scope of the cloned engine are still current. This
        // entry-less header carries the witness; the worker swaps in the shared snapshot.
        shared.without_entries(pending.context.geometry_witness(transaction))
    } else {
        let (revealed, geometry) =
            assemble_geometry(candidate, pending, transaction, layout, rich_budget)?;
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
    candidate.enter_frame_phase(FramePhase::Receipt);
    // Header only: the receipt retains the committed screen and builds the span and cell
    // tables when something reads them.
    let native_frame =
        NativeFrameSnapshot::header_from_committed(&frame, pending.context.unicode_profile)?;
    let node_count = candidate.node_count();
    let mut event = NativeEvent::from(SemanticEvent { transaction, node_count });
    event.style_diagnostics = (!style_diagnostics.is_empty()).then_some(style_diagnostics);
    let mut applied =
        pending.context.applied(transaction, geometry, native_frame, frame.ansi().spans())?;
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
    let snapshot_cursor = snapshot_cursor_for_current_route(terminal, context);
    let cursor_requires_physical_proof = requires_physical_cursor_proof(
        options.ansi.capabilities.cursor,
        terminal.capabilities().cursor,
        terminal.has_current_physical_cursor_proof(),
        snapshot_cursor,
    );
    let pixel_geometry = terminal
        .trusted_graphics_geometry()
        .and_then(|trusted| pixel_geometry_from_trusted(layout, &trusted).ok().flatten());
    // The cell route keeps the terminal's own cursor colour; only the graphics route sets one.
    options.ansi.caret_color = pixel_geometry.is_some();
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
            options.ansi.caret_color = false;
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
    let mut blurred = BTreeSet::new();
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
                blurred.insert((identity.id, identity.generation));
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
            // `focus` is also a style predicate. Ignore evidence on nodes that
            // cannot receive interaction focus instead of turning a visual
            // state update into an input admission failure.
            return Ok(previous.filter(|focused| semantic_focusable_node(engine, *focused)));
        }
        return Ok(Some(handle));
    }

    let Some(previous) = previous else { return Ok(None) };
    if blurred.contains(&(previous.node().get(), previous.generation().get())) {
        return Ok(None);
    }
    Ok(semantic_focusable_node(engine, previous).then_some(previous))
}

pub(in crate::session) fn scene_handle(
    engine: &Engine,
    identity: StyleCacheNodeIdentity,
) -> Option<HostHandle> {
    let handles = collect_scene_handles(engine).ok()?;
    handles.into_iter().find(|handle| {
        handle.node().get() == identity.id && handle.generation().get() == identity.generation
    })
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
    use super::requires_physical_cursor_proof;

    #[test]
    fn explicit_cursor_snapshot_is_independent_of_graphics_proof() {
        assert!(requires_physical_cursor_proof(true, false, true, None));
        assert!(!requires_physical_cursor_proof(true, false, true, Some(true)));
        assert!(!requires_physical_cursor_proof(true, true, true, None));
        assert!(!requires_physical_cursor_proof(false, false, true, Some(true)));
    }
}
