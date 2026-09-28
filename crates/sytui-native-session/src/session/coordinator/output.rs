use super::super::{
    AnsiCapabilities, AnsiColorDepth, BindingError, BindingResult, CommitContext,
    FramePipelineOptions, KittyFrameGeometry, LayoutResult, NativeTerminal, OutputProfileKind,
    ParsedOutputProfile, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, capability_value,
};

pub(in crate::session) fn frame_options(
    terminal: &NativeTerminal,
    columns: u16,
    context: &CommitContext,
) -> BindingResult<FramePipelineOptions> {
    let terminal_capabilities = terminal.capabilities();
    let terminal_color_depth = ansi_color_depth(terminal_capabilities.color_depth);
    let profile = context.profile.as_ref();
    let color_depth = effective_color_depth(terminal_color_depth, terminal.is_headless(), context)
        .unwrap_or(AnsiColorDepth::Monochrome);
    let headless = terminal.is_headless();
    // A headless session has no terminal probe. Keep its implicit fallback
    // control-free; an explicit profile or color request is the host's proof
    // that ANSI bytes are wanted on the owned output route.
    let plain_output = profile.is_some_and(|value| value.kind == OutputProfileKind::Plain)
        || (headless && profile.is_none() && context.color_depth.is_none() && !context.no_color);
    let snapshot_sync = capability_value(
        context.capability_snapshot.as_ref(),
        &["synchronized-output", "sync-output", "synchronized_output"],
    );
    let synchronized_output = if headless {
        snapshot_sync.unwrap_or(false)
    } else {
        terminal_capabilities.synchronized_output && snapshot_sync.unwrap_or(true)
    };
    let snapshot_cursor = capability_value(context.capability_snapshot.as_ref(), &["cursor"]);
    let mode_cursor = context.modes.as_ref().map(|modes| modes.cursor);
    let cursor = if headless {
        mode_cursor.unwrap_or(false) && snapshot_cursor.unwrap_or(true)
    } else {
        (terminal_capabilities.cursor || terminal.has_current_physical_graphics_evidence())
            && mode_cursor.unwrap_or(true)
            && snapshot_cursor.unwrap_or(true)
    };
    let snapshot_osc8 = capability_value(context.capability_snapshot.as_ref(), &["osc-8", "osc8"]);
    let osc8 = profile.is_some_and(|value| value.osc8) && snapshot_osc8.unwrap_or(false);
    let mut options = FramePipelineOptions::new(columns);
    options.profile = context.unicode_profile;
    options.selection = context.selection;
    options.ansi.full_frame = context.full_frame;
    options.ansi.capabilities = AnsiCapabilities { color_depth, synchronized_output, cursor, osc8 };
    options.ansi.plain_output = plain_output;
    options.ansi.maximum_bytes = terminal.maximum_output()?;
    Ok(options)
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
