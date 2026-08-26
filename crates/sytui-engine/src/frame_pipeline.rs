//! One-shot retained frame assembly from tree state through ANSI bytes.

use std::fmt;

use sytui_protocol::PropertyValue;

use crate::{
    AnsiEncodeError, AnsiEncodeOptions, AnsiFrame, CompositeFrame, CompositorError, EngineError,
    EngineState, FrameDiff, FrameDiffError, NodeKind, PaintSurface, ScreenBuffer,
    TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextStyle, UnicodeProfile,
    VisualLayer, compose, diff_frames,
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

fn collect_text_runs(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    runs: &mut Vec<TextRun>,
) -> Result<(), FramePipelineError> {
    let text = match node.kind {
        NodeKind::Text => Some(node.text.as_deref().unwrap_or_default()),
        NodeKind::Root => node.text.as_deref(),
        NodeKind::View => node.properties.get("text").and_then(|value| match value {
            PropertyValue::Text(value) => Some(value.as_str()),
            _ => None,
        }),
    };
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
