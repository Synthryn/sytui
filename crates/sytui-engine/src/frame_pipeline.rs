//! One-shot retained frame assembly from tree state through ANSI bytes.

mod cell_backend;
mod cell_border;
mod cell_text;

use std::{collections::BTreeSet, fmt};

use sytui_protocol::PropertyValue;

use crate::{
    AnsiEncodeError, AnsiEncodeOptions, AnsiFrame, CompositeFrame, CompositorError, EngineError,
    EngineState, FrameDiff, FrameDiffError, GraphicsFramePlan, GraphicsFramePlanError, NodeKind,
    ScreenBuffer, ScreenSelection, TextRunError, UnicodeProfile, diff_frames,
};
pub(crate) use cell_text::{
    CellSidecar, build_cell_sidecar, text_frame_for_node, text_run_for_node,
};

const STYLE_UNSUPPORTED_PROPERTY_CODE: &str = "SYTUI_STYLE_UNSUPPORTED_PROPERTY";

/// A non-fatal notice that a frame rendered a styling choice approximately.
///
/// The frame still commits; the notice says what was approximated and why.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrameWarning {
    code: &'static str,
    source_order: u64,
    message: &'static str,
}

impl FrameWarning {
    pub(crate) const fn new(code: &'static str, source_order: u64, message: &'static str) -> Self {
        Self { code, source_order, message }
    }

    /// Return the stable machine-readable diagnostic code.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.code
    }

    /// Return the paint source order the warning concerns.
    #[must_use]
    pub const fn source_order(&self) -> u64 {
        self.source_order
    }

    /// Return the human-readable explanation, including the remedy.
    #[must_use]
    pub const fn message(&self) -> &'static str {
        self.message
    }
}

/// Inputs selected for one coherent retained frame build.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FramePipelineOptions {
    /// Target terminal width in cells.
    pub columns: u16,
    /// Unicode profile used by text materialization.
    pub profile: UnicodeProfile,
    /// ANSI capabilities and output budget.
    pub ansi: AnsiEncodeOptions,
    /// Optional renderer-wide cell selection applied after composition.
    pub selection: Option<ScreenSelection>,
}

impl FramePipelineOptions {
    /// Construct options using the default Unicode and ANSI profiles.
    #[must_use]
    pub fn new(columns: u16) -> Self {
        Self {
            columns,
            profile: crate::default_unicode_profile(),
            ansi: AnsiEncodeOptions::default(),
            selection: None,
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

    /// Replace the renderer-wide selection applied to the composed screen.
    #[must_use]
    pub const fn with_selection(mut self, selection: Option<ScreenSelection>) -> Self {
        self.selection = selection;
        self
    }
}

/// All products of one accepted retained revision.
///
/// Paint is retained even when graphics are unavailable or exceed their budget.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FramePaintSnapshot {
    pub(crate) paint: std::sync::Arc<crate::PaintIR>,
    pub(crate) validation_scratch: usize,
    geometry: Option<crate::PixelGeometryIdentity>,
}

impl FramePaintSnapshot {
    pub(crate) fn new(
        paint: crate::PaintIR,
        validation_scratch: usize,
        geometry: Option<crate::PixelGeometryIdentity>,
    ) -> Self {
        Self { paint: std::sync::Arc::new(paint), validation_scratch, geometry }
    }

    /// Return the immutable post-layout paint list.
    #[must_use]
    pub fn paint(&self) -> &crate::PaintIR {
        &self.paint
    }

    /// Pixel witness for device-coordinate paint; absent for cell-coordinate paint.
    #[must_use]
    pub const fn geometry(&self) -> Option<&crate::PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    pub(crate) fn rich_style_bytes(&self) -> Option<usize> {
        self.paint.rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Resident)
    }
}

/// All products of one accepted retained revision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedFrame {
    revision: u64,
    composite: CompositeFrame,
    diff: FrameDiff,
    ansi: AnsiFrame,
    graphics: GraphicsFramePlan,
    paint_snapshot: FramePaintSnapshot,
}

impl CommittedFrame {
    /// Return this frame's paint, including on cell-only and graphics-fallback routes.
    #[must_use]
    pub const fn paint_snapshot(&self) -> &FramePaintSnapshot {
        &self.paint_snapshot
    }

    /// Return the retained revision represented by this frame.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the non-fatal warnings raised while composing this frame.
    #[must_use]
    pub fn warnings(&self) -> &[FrameWarning] {
        self.composite.warnings()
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

    /// Return renderer-neutral graphics work retained for this frame.
    #[must_use]
    pub const fn graphics(&self) -> &GraphicsFramePlan {
        &self.graphics
    }

    /// Compatibility spelling for the renderer-neutral graphics artifact.
    #[must_use]
    pub const fn graphics_plan(&self) -> &GraphicsFramePlan {
        self.graphics()
    }

    /// Attach a validated graphics plan without changing the cell artifact.
    #[must_use]
    pub(crate) fn with_graphics(mut self, graphics: GraphicsFramePlan) -> Self {
        self.graphics = graphics;
        self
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
    /// Renderer-neutral graphics planning rejected a bounded frame artifact.
    Graphics(GraphicsFramePlanError),
}

impl fmt::Display for FramePipelineError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Engine(error) => error.fmt(formatter),
            Self::Text(error) => error.fmt(formatter),
            Self::Composition(error) => error.fmt(formatter),
            Self::Diff(error) => error.fmt(formatter),
            Self::Ansi(error) => error.fmt(formatter),
            Self::Graphics(error) => error.fmt(formatter),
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

impl From<GraphicsFramePlanError> for FramePipelineError {
    fn from(error: GraphicsFramePlanError) -> Self {
        Self::Graphics(error)
    }
}

/// Which backend owns rich surface paint for a cell composite.
#[derive(Clone, Copy, Debug)]
pub(crate) enum CellLayer<'paint> {
    /// Cells are the only output: every background and border is a cell.
    Complete,
    /// Kitty graphics paint rounded, gradient and translucent surfaces below
    /// the cells, so those surfaces must not also paint opaque cells. The
    /// device-pixel paint says which placements the graphics layer owns.
    ///
    /// `deferred` names placements the terminal will not display this frame;
    /// their surfaces are painted as cells instead of being left to graphics.
    UnderGraphics {
        pixel_paint: &'paint crate::PaintIR,
        graphics: &'paint GraphicsFramePlan,
        deferred: &'paint BTreeSet<usize>,
    },
}

/// Lower a cell-coordinate paint list to the composed cell screen.
pub(crate) fn build_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
    layer: CellLayer<'_>,
    cell_paint: &crate::PaintIR,
    sidecar: Option<CellSidecar>,
) -> Result<CompositeFrame, FramePipelineError> {
    let _span = crate::perf_spans::Span::start(crate::perf_spans::Stage::CellBackend);
    if options.columns == 0 {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "frame columns must be greater than zero",
        )));
    }
    let layout = state.current_layout_for_columns(options.columns).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_state(
            "a frame requires a current layout for its columns; solve the viewport first",
        ))
    })?;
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
    // The graphics layer lays out the same text when it draws promoted text.
    let mut sidecar = match sidecar {
        Some(sidecar) => sidecar,
        None => cell_text::build_cell_sidecar(state, options, &layout)?,
    };
    let empty_interiors = std::collections::BTreeMap::new();
    let interiors = match layer {
        CellLayer::Complete => &empty_interiors,
        CellLayer::UnderGraphics { graphics, .. } => graphics.cell_interiors(),
    };
    let (raster_orders, raster_text, raster_node_ids) = match layer {
        CellLayer::Complete => (BTreeSet::new(), BTreeSet::new(), BTreeSet::new()),
        CellLayer::UnderGraphics { pixel_paint, graphics, deferred } => (
            cell_backend::raster_owned_orders(pixel_paint, graphics, deferred),
            cell_backend::raster_drawn_text(pixel_paint, graphics, deferred),
            layout
                .placements
                .iter()
                .filter(|placement| {
                    let order = placement.source_order as u64;
                    (graphics.has_raster_coverage(order)
                        && !graphics.raster_coverage_deferred(order, deferred))
                        || (graphics.has_opacity_raster_coverage(order)
                            && !graphics.opacity_raster_coverage_deferred(order, deferred))
                })
                .map(|placement| placement.id)
                .collect(),
        ),
    };
    let fallbacks = state.cell_fallback_index();
    for placement in &layout.placements {
        let Some(id) =
            placement.paint_source_id().and_then(|id| sytui_protocol::NodeId::new(id).ok())
        else {
            continue;
        };
        let Some(fallback) = fallbacks.ancestor(state, id) else { continue };
        let owned = state.cell_fallback_owned(fallback, &raster_node_ids);
        if owned {
            sidecar.hidden_fallback_orders.insert(placement.source_order as u64);
        }
    }
    cell_backend::lower_to_composite(
        cell_paint,
        &sidecar,
        &cell_backend::RasterOwnership { orders: &raster_orders, text: &raster_text, interiors },
        cell_backend::Target {
            columns: usize::from(options.columns),
            rows,
            profile: options.profile,
            depth: options.ansi.capabilities.color_depth,
        },
    )
}

pub(crate) fn text_for_node(node: &crate::node::RetainedNode) -> Option<&str> {
    match node.kind {
        NodeKind::Text => Some(node.text.as_deref().unwrap_or_default()),
        NodeKind::Root => node.text.as_deref(),
        NodeKind::View => node.properties.get("text").and_then(|value| match value {
            PropertyValue::Text(value) => Some(value.as_str()),
            _ => None,
        }),
    }
}

pub(crate) fn finish_frame(
    previous: Option<&crate::CompositeFrame>,
    revision: u64,
    mut composite: CompositeFrame,
    options: &FramePipelineOptions,
    paint_snapshot: FramePaintSnapshot,
    diagnostics: &mut crate::frame_trace::FrameDiagnostics,
) -> Result<CommittedFrame, FramePipelineError> {
    diagnostics.enter(crate::FramePhase::Damage);
    if options.selection.is_some() {
        composite.apply_selection(options.selection);
    }
    let previous_screen = previous.map(crate::CompositeFrame::screen);
    let screen = composite.screen();
    // Control-free output cannot seek back to a changed cell. Rebuild the
    // complete screen for plain or cursor-less routes so the stream remains a
    // usable snapshot instead of a sparse patch.
    let diff_span = crate::perf_spans::Span::start(crate::perf_spans::Stage::Diff);
    let diff = if options.ansi.full_frame
        || options.ansi.plain_output
        || !options.ansi.capabilities.cursor
    {
        diff_frames(None, screen)?
    } else if previous.is_some_and(|frame| frame.shares_screen_with(&composite)) {
        crate::FrameDiff::no_op(screen.columns(), screen.rows())
    } else {
        diff_frames(previous_screen, screen)?
    };
    drop(diff_span);
    let diff = diff.with_cursor_colors(
        composite.cursor().and_then(|cursor| cursor.color()),
        previous.and_then(|frame| frame.cursor()).and_then(|cursor| cursor.color()),
    );
    diagnostics.enter(crate::FramePhase::Output);
    let _ansi_span = crate::perf_spans::Span::start(crate::perf_spans::Stage::Ansi);
    let ansi = if previous.is_none()
        && !diff.is_noop()
        && !options.ansi.full_frame
        && !options.ansi.plain_output
        && options.ansi.capabilities.cursor
    {
        let mut ansi_options = options.ansi.clone();
        ansi_options.full_frame = true;
        crate::encode_frame_diff_with_options(&diff, &ansi_options)?
    } else {
        crate::encode_frame_diff_with_options(&diff, &options.ansi)?
    };
    Ok(CommittedFrame {
        revision,
        composite,
        diff,
        ansi,
        graphics: GraphicsFramePlan::empty().with_revision(revision),
        paint_snapshot,
    })
}
