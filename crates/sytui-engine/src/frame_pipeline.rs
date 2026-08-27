//! One-shot retained frame assembly from tree state through ANSI bytes.

use std::fmt;

use sytui_protocol::{NodeId, PropertyValue};

use crate::{
    AnsiEncodeError, AnsiEncodeOptions, AnsiFrame, CompositeFrame, CompositorError, EngineError,
    EngineState, FrameDiff, FrameDiffError, LayoutRect, LayoutResult, NodeKind, PaintSurface,
    ScreenBuffer, TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextStyle,
    UnicodeProfile, VisualLayer, compose, diff_frames,
};

/// Inputs selected for one coherent retained frame build.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FramePipelineOptions {
    /// Target terminal width in cells.
    pub columns: u16,
    /// Unicode profile used by text materialization.
    pub profile: UnicodeProfile,
    /// ANSI capabilities and output budget.
    pub ansi: AnsiEncodeOptions,
}

impl FramePipelineOptions {
    /// Construct options using the default Unicode and ANSI profiles.
    #[must_use]
    pub fn new(columns: u16) -> Self {
        Self {
            columns,
            profile: crate::default_unicode_profile(),
            ansi: AnsiEncodeOptions::default(),
        }
    }

    /// Replace the Unicode profile used by this build.
    #[must_use]
    pub const fn with_profile(mut self, profile: UnicodeProfile) -> Self {
        self.profile = profile;
        self
    }

    /// Replace ANSI encoding options.
    #[must_use]
    pub fn with_ansi(mut self, ansi: AnsiEncodeOptions) -> Self {
        self.ansi = ansi;
        self
    }
}

/// All products of one accepted retained revision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedFrame {
    revision: u64,
    composite: CompositeFrame,
    diff: FrameDiff,
    ansi: AnsiFrame,
}

impl CommittedFrame {
    /// Return the retained revision represented by this frame.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the composed cell frame.
    #[must_use]
    pub const fn composite(&self) -> &CompositeFrame {
        &self.composite
    }

    /// Return the screen diff from the previous committed frame.
    #[must_use]
    pub const fn diff(&self) -> &FrameDiff {
        &self.diff
    }

    /// Return encoded terminal bytes for this frame outcome.
    #[must_use]
    pub const fn ansi(&self) -> &AnsiFrame {
        &self.ansi
    }

    /// Return the composed screen.
    #[must_use]
    pub const fn screen(&self) -> &ScreenBuffer {
        self.composite.screen()
    }

    /// Return whether this revision produced no terminal operations.
    #[must_use]
    pub fn is_noop(&self) -> bool {
        self.diff.is_noop()
    }
}

/// Errors returned before a committed frame outcome can be published.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FramePipelineError {
    /// The retained tree could not be traversed consistently.
    Engine(EngineError),
    /// Text materialization rejected the bounded input.
    Text(TextRunError),
    /// Surface composition rejected a frame or clip.
    Composition(CompositorError),
    /// Screen diffing rejected a bounded operation.
    Diff(FrameDiffError),
    /// ANSI encoding rejected capabilities or output size.
    Ansi(AnsiEncodeError),
}

impl fmt::Display for FramePipelineError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Engine(error) => error.fmt(formatter),
            Self::Text(error) => error.fmt(formatter),
            Self::Composition(error) => error.fmt(formatter),
            Self::Diff(error) => error.fmt(formatter),
            Self::Ansi(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for FramePipelineError {}

impl From<EngineError> for FramePipelineError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}

impl From<TextRunError> for FramePipelineError {
    fn from(error: TextRunError) -> Self {
        Self::Text(error)
    }
}

impl From<CompositorError> for FramePipelineError {
    fn from(error: CompositorError) -> Self {
        Self::Composition(error)
    }
}

impl From<FrameDiffError> for FramePipelineError {
    fn from(error: FrameDiffError) -> Self {
        Self::Diff(error)
    }
}

impl From<AnsiEncodeError> for FramePipelineError {
    fn from(error: AnsiEncodeError) -> Self {
        Self::Ansi(error)
    }
}

pub(crate) fn build_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
) -> Result<CompositeFrame, FramePipelineError> {
    if options.columns == 0 {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "frame columns must be greater than zero",
        )));
    }
    if let Some(layout) = state.current_layout_for_columns(options.columns) {
        return build_layout_composite(state, options, &layout);
    }
    build_flattened_composite(state, options)
}

fn build_flattened_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
) -> Result<CompositeFrame, FramePipelineError> {
    let mut runs = Vec::new();
    for root in &state.roots {
        let node = state
            .nodes
            .get(root)
            .ok_or_else(|| EngineError::internal("retained root disappeared during frame build"))?;
        collect_text_runs(state, node, &mut runs)?;
    }
    if runs.is_empty() {
        runs.push(TextRun::new(String::new(), TextStyle::default())?);
    }
    let buffer = TextRunBuffer::new(&runs, options.profile)?;
    let text = buffer.layout(usize::from(options.columns), TextLayoutOptions::default())?;
    let composite =
        compose(text.columns(), text.rows(), &[PaintSurface::new(text, VisualLayer::Content, 0)])?;
    Ok(composite)
}

fn build_layout_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
    layout: &LayoutResult,
) -> Result<CompositeFrame, FramePipelineError> {
    let columns = usize::from(options.columns);
    let rows = usize::try_from(layout.viewport.rows).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout viewport rows cannot be represented by the frame pipeline",
        ))
    })?;
    if rows == 0 {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "layout viewport rows must be greater than zero",
        )));
    }

    let mut surfaces = Vec::new();
    for placement in &layout.placements {
        if !placement.visible {
            continue;
        }
        let Some(content_clip) = placement
            .clipped_rect
            .and_then(|clipped| intersect_rect(clipped, placement.content_rect))
        else {
            continue;
        };
        if content_clip.width == 0 || content_clip.height == 0 || placement.content_rect.width == 0
        {
            continue;
        }
        let layer = if placement.is_overlay { VisualLayer::Popover } else { VisualLayer::Content };
        if placement.is_overlay {
            let node_id = NodeId::new(placement.id).ok();
            let node = node_id.and_then(|id| state.nodes.get(&id));
            let Some(node) = node else {
                // Explicit layout overlays carry geometry only. Admit a transparent surface so
                // their solved clip/order remains part of composition without inventing content.
                surfaces.push(empty_surface_for_placement(
                    placement,
                    content_clip,
                    layer,
                    options.profile,
                )?);
                continue;
            };
            if let Some(surface) =
                materialize_surface_for_node(node, placement, content_clip, layer, options.profile)?
            {
                surfaces.push(surface);
            }
            continue;
        }
        let node_id = NodeId::new(placement.id).map_err(|_| {
            FramePipelineError::Engine(EngineError::internal(
                "layout placement contains an invalid retained node identity",
            ))
        })?;
        let Some(node) = state.nodes.get(&node_id) else {
            if placement.owner_id.is_none() {
                continue;
            }
            return Err(FramePipelineError::Engine(EngineError::internal(
                "layout placement retained node disappeared during frame build",
            )));
        };
        if let Some(surface) =
            materialize_surface_for_node(node, placement, content_clip, layer, options.profile)?
        {
            surfaces.push(surface);
        }
    }
    Ok(compose(columns, rows, &surfaces)?)
}

fn materialize_surface_for_node(
    node: &crate::node::RetainedNode,
    placement: &crate::layout::LayoutPlacement,
    content_clip: LayoutRect,
    layer: VisualLayer,
    profile: UnicodeProfile,
) -> Result<Option<PaintSurface>, FramePipelineError> {
    let Some(text) = text_for_node(node) else {
        return Ok(None);
    };
    if text.is_empty() {
        return Ok(None);
    }
    let width = usize::try_from(placement.content_rect.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout placement width cannot be represented by the frame pipeline",
        ))
    })?;
    let run = TextRun::new(text, crate::render::compact_style_for_node(node))?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    let frame = buffer.layout(width, TextLayoutOptions::default())?;
    let surface =
        PaintSurface::new(frame, layer, u64::try_from(placement.source_order).unwrap_or(u64::MAX))
            .with_z_index(placement.z_index)
            .with_origin(placement.content_rect.x, placement.content_rect.y)
            .with_clip(content_clip.into());
    Ok(Some(surface))
}

fn empty_surface_for_placement(
    placement: &crate::layout::LayoutPlacement,
    content_clip: LayoutRect,
    layer: VisualLayer,
    profile: UnicodeProfile,
) -> Result<PaintSurface, FramePipelineError> {
    let width = usize::try_from(placement.content_rect.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout placement width cannot be represented by the frame pipeline",
        ))
    })?;
    let run = TextRun::new(String::new(), TextStyle::default())?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    let frame = buffer.layout(width, TextLayoutOptions::default())?;
    Ok(PaintSurface::new(frame, layer, u64::try_from(placement.source_order).unwrap_or(u64::MAX))
        .with_z_index(placement.z_index)
        .with_origin(placement.content_rect.x, placement.content_rect.y)
        .with_clip(content_clip.into()))
}

fn intersect_rect(left: LayoutRect, right: LayoutRect) -> Option<LayoutRect> {
    let left_right = i64::from(left.x).checked_add(i64::from(left.width))?;
    let right_right = i64::from(right.x).checked_add(i64::from(right.width))?;
    let left_bottom = i64::from(left.y).checked_add(i64::from(left.height))?;
    let right_bottom = i64::from(right.y).checked_add(i64::from(right.height))?;
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_right.min(right_right);
    let end_y = left_bottom.min(right_bottom);
    if end_x <= x || end_y <= y {
        return None;
    }
    Some(LayoutRect {
        x: i32::try_from(x).ok()?,
        y: i32::try_from(y).ok()?,
        width: u32::try_from(end_x.checked_sub(x)?).ok()?,
        height: u32::try_from(end_y.checked_sub(y)?).ok()?,
    })
}

fn text_for_node(node: &crate::node::RetainedNode) -> Option<&str> {
    match node.kind {
        NodeKind::Text => Some(node.text.as_deref().unwrap_or_default()),
        NodeKind::Root => node.text.as_deref(),
        NodeKind::View => node.properties.get("text").and_then(|value| match value {
            PropertyValue::Text(value) => Some(value.as_str()),
            _ => None,
        }),
    }
}

fn collect_text_runs(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    runs: &mut Vec<TextRun>,
) -> Result<(), FramePipelineError> {
    let text = text_for_node(node);
    if let Some(text) = text {
        if !runs.is_empty() {
            runs.push(TextRun::new("\n", TextStyle::default())?);
        }
        runs.push(TextRun::new(text, crate::render::compact_style_for_node(node))?);
    }
    for child in &node.children {
        let child = state.nodes.get(child).ok_or_else(|| {
            EngineError::internal("retained child disappeared during frame build")
        })?;
        collect_text_runs(state, child, runs)?;
    }
    Ok(())
}

pub(crate) fn finish_frame(
    previous: Option<&ScreenBuffer>,
    revision: u64,
    composite: CompositeFrame,
    options: &FramePipelineOptions,
) -> Result<CommittedFrame, FramePipelineError> {
    let diff = diff_frames(previous, composite.screen())?;
    let mut ansi_options = options.ansi.clone();
    if previous.is_none() {
        ansi_options.full_frame = true;
    }
    let ansi = crate::encode_frame_diff_with_options(&diff, &ansi_options)?;
    Ok(CommittedFrame { revision, composite, diff, ansi })
}
