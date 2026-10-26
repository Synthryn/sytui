use super::super::{
    AnsiColorDepth, BTreeSet, BindingError, BindingResult, CommitContext, Engine, HitTestIndex,
    HostHandle, Mutation, MutationBatch, NativeAuthoritySnapshot, NativeEvent, NativeFrameSnapshot,
    NativeInputDispatcher, NativeInteractionGeometry, NativeTerminal, PendingCommit, SemanticEvent,
    StyleCacheContext, StyleCacheNodeIdentity, StyleCapabilityEvidence, StyleCapabilityTier,
    StyleColorDepth, StyleEnvironment, StyleEnvironmentGenerations, StyleLocalStateKey,
    StyleLocalVariantContext, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
    StyleRouteKind, authority_snapshot, capability_value, collect_scene_handles,
    semantic_focusable_node,
};
#[cfg(feature = "standalone")]
use super::super::{NativeWorkerCompletionPhase, NativeWorkerCompletionRecorder};
use super::output::{
    ansi_color_depth, effective_color_depth_with_fallback, frame_options,
    pixel_geometry_from_trusted, snapshot_cursor_for_current_route,
};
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
    let mouse = capability_value(snapshot, &["mouse", "mouse.cell"])
        .or_else(|| context.modes.map(|modes| modes.mouse))
        .or_else(|| (!terminal.is_headless()).then_some(terminal_capabilities.mouse));
    let synchronized_output =
        capability_value(snapshot, &["synchronized-output", "sync-output", "synchronized_output"])
            .or_else(|| {
                (!terminal.is_headless()).then_some(terminal_capabilities.synchronized_output)
            });
    let pixel_geometry = capability_value(snapshot, &["pixel-geometry", "mouse.pixel"])
        .or_else(|| terminal.trusted_graphics_geometry().map(|_| true));
    let media = capability_value(snapshot, &["media", "graphics", "kitty"]);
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
        || capability_value(snapshot, &["reduced-motion", "motion-reduce"]) == Some(true)
    {
        StyleMotionPreference::Reduced
    } else if context.reduced_motion == Some(false)
        || capability_value(snapshot, &["motion-safe", "motion-standard"]) == Some(true)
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

pub(in crate::session) type AppliedPendingCommit = (
    NativeEvent,
    sytui_engine::CommittedFrame,
    NativeAuthoritySnapshot,
    NativeInputDispatcher,
    HitTestIndex,
    Option<HostHandle>,
    bool,
);

pub(in crate::session) fn apply_pending_commit(
    candidate: &mut Engine,
    pending: &PendingCommit,
    terminal: &NativeTerminal,
    previous_focused_node: Option<HostHandle>,
    #[cfg(feature = "standalone")] mut completion: Option<&mut NativeWorkerCompletionRecorder>,
) -> BindingResult<AppliedPendingCommit> {
    let transaction = commit_transaction(&pending.batch)?;
    candidate.set_style_cache_context(style_cache_context(terminal, pending));
    candidate.set_style_state_evidence(&pending.context.style_states).map_err(|error| {
        BindingError::invalid_input(format!("native style state evidence was rejected: {error}"))
    })?;
    #[cfg(feature = "standalone")]
    candidate.apply_batch(&pending.batch).map_err(|error| {
        BindingError::invalid_input(format!("mutation batch rejected during execution: {error}"))
    })?;
    #[cfg(not(feature = "standalone"))]
    candidate.apply_batch(&pending.batch).map_err(|error| {
        BindingError::invalid_input(format!("mutation batch rejected during execution: {error}"))
    })?;
    #[cfg(feature = "standalone")]
    if let Some(trace) = completion.as_deref_mut() {
        trace.finish(NativeWorkerCompletionPhase::AcceptedMutation);
        trace.start(NativeWorkerCompletionPhase::StyleLayout);
    }
    let layout = if pending.context.overlays.is_empty() {
        candidate.layout(pending.viewport.layout())
    } else {
        candidate.layout_with_overlays(pending.viewport.layout(), pending.context.overlays.clone())
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native layout assembly failed: {error}"))
    })?;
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
    let geometry = geometry.bind_targets(&pending.context.target_bindings)?;
    let hit_regions = native_hit_regions(candidate, &geometry, modal_scope.is_some())?;
    candidate.replace_hit_regions(&hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    #[cfg(feature = "standalone")]
    if let Some(trace) = completion {
        trace.finish(NativeWorkerCompletionPhase::StyleLayout);
        trace.start(NativeWorkerCompletionPhase::CompositionDamageOutput);
    }
    let options = frame_options(terminal, pending.viewport.columns, &pending.context)?;
    let snapshot_cursor = snapshot_cursor_for_current_route(terminal, &pending.context);
    let cursor_requires_graphics_proof = requires_graphics_cursor_proof(
        options.ansi.capabilities.cursor,
        terminal.capabilities().cursor,
        terminal.has_current_physical_graphics_evidence(),
        snapshot_cursor,
    );
    let pixel_geometry = terminal
        .trusted_graphics_geometry()
        .and_then(|trusted| pixel_geometry_from_trusted(&layout, &trusted).ok().flatten());
    let frame = match pixel_geometry {
        Some(geometry) => candidate.commit_frame_with_pixel_geometry(options, geometry),
        None => candidate.commit_frame_with_options(options),
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native frame assembly failed: {error}"))
    })?;
    let native_frame =
        NativeFrameSnapshot::from_committed(&frame, pending.context.unicode_profile)?;
    let ansi_spans = frame.ansi().spans().to_vec();
    let node_count = candidate.node_count();
    let mut event = NativeEvent::from(SemanticEvent { transaction, node_count });
    event.applied = Some(pending.context.clone().applied(
        transaction,
        &geometry,
        &native_frame,
        &ansi_spans,
    )?);
    let focused_node =
        committed_focus(candidate, &pending.context.style_states, previous_focused_node)?;
    let observables = authority_snapshot(candidate, transaction, &pending.context, focused_node)?;
    let input_dispatcher =
        NativeInputDispatcher::from_engine(candidate, &pending.context.target_bindings)?;
    Ok((
        event,
        frame,
        observables,
        input_dispatcher,
        candidate.hit_test_snapshot(),
        focused_node,
        cursor_requires_graphics_proof,
    ))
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
        let handle = scene_handle(engine, identity).ok_or_else(|| {
            BindingError::invalid_input("commit focus evidence names a stale node")
        })?;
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
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles).ok()?;
    }
    handles.into_iter().find(|handle| {
        handle.node().get() == identity.id && handle.generation().get() == identity.generation
    })
}

fn requires_graphics_cursor_proof(
    cursor_enabled: bool,
    terminal_cursor: bool,
    physical_graphics: bool,
    snapshot_cursor: Option<bool>,
) -> bool {
    cursor_enabled && !terminal_cursor && physical_graphics && snapshot_cursor != Some(true)
}

#[cfg(test)]
mod tests {
    use super::requires_graphics_cursor_proof;

    #[test]
    fn explicit_cursor_snapshot_is_independent_of_graphics_proof() {
        assert!(requires_graphics_cursor_proof(true, false, true, None));
        assert!(!requires_graphics_cursor_proof(true, false, true, Some(true)));
        assert!(!requires_graphics_cursor_proof(true, true, true, None));
        assert!(!requires_graphics_cursor_proof(false, false, true, Some(true)));
    }
}
