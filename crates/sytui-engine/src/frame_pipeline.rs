//! One-shot retained frame assembly from tree state through ANSI bytes.

mod cell_backend;
mod cell_border;
mod cell_text;

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use sytui_protocol::{NodeId, PropertyValue};

use crate::{
    AnsiEncodeError, AnsiEncodeOptions, AnsiFrame, CompositeFrame, CompositorError, EngineError,
    EngineState, FrameDiff, FrameDiffError, GraphicsFramePlan, GraphicsFramePlanError,
    LayoutResult, NodeKind, ScreenBuffer, ScreenSelection, TextRunError, UnicodeProfile,
    diff_frames,
};
pub(crate) use cell_text::text_run_for_node;

const STYLE_UNSUPPORTED_PROPERTY_CODE: &str = "SYTUI_STYLE_UNSUPPORTED_PROPERTY";
const CELL_OPACITY_UNSUPPORTED_REMEDY: &str =
    "use opacity-100 for ANSI cells or select a renderer that composites PaintIR opacity";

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
    UnderGraphics { pixel_paint: &'paint crate::PaintIR },
}

/// Lower a cell-coordinate paint list to the composed cell screen.
pub(crate) fn build_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
    layer: CellLayer<'_>,
    cell_paint: &crate::PaintIR,
) -> Result<CompositeFrame, FramePipelineError> {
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
    let sidecar = cell_text::build_cell_sidecar(state, options, &layout)?;
    let raster_orders = match layer {
        CellLayer::Complete => BTreeSet::new(),
        CellLayer::UnderGraphics { pixel_paint } => cell_backend::raster_owned_orders(pixel_paint),
    };
    cell_backend::lower_to_composite(
        cell_paint,
        &sidecar,
        &raster_orders,
        usize::from(options.columns),
        rows,
        options.profile,
    )
}

pub(crate) fn validate_cell_opacity(
    state: &EngineState,
    layout: &LayoutResult,
    graphics: Option<&GraphicsFramePlan>,
) -> Result<(), FramePipelineError> {
    let active_orders = layout_opacity_orders(state, layout)?;
    let Some(graphics) = graphics else {
        return if active_orders.is_empty() { Ok(()) } else { Err(cell_opacity_unsupported()) };
    };
    if active_orders.is_empty() {
        return Ok(());
    }
    let Some(paint) = graphics.paint() else {
        return Err(cell_opacity_unsupported());
    };
    let order = paint.analyze_stacking().map_err(|error| {
        FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
    })?;
    let paint_opacity_orders = order
        .contexts()
        .iter()
        .filter(|context| {
            context.kind() == crate::PaintStackingContextKind::Opacity
                && context.opacity() != u8::MAX
        })
        .map(crate::PaintStackingContext::order)
        .collect::<BTreeSet<_>>();
    if active_orders.iter().any(|source_order| !paint_opacity_orders.contains(source_order)) {
        return Err(cell_opacity_unsupported());
    }
    if paint_opacity_orders
        .iter()
        .any(|source_order| !graphics.has_opacity_raster_coverage(*source_order))
    {
        return Err(cell_opacity_unsupported());
    }
    Ok(())
}

fn cell_opacity_unsupported() -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(format!(
        "{STYLE_UNSUPPORTED_PROPERTY_CODE}: opacity below 100% cannot be represented by ANSI cells; remedy: {CELL_OPACITY_UNSUPPORTED_REMEDY}"
    )))
}

fn layout_opacity_orders(
    state: &EngineState,
    layout: &LayoutResult,
) -> Result<BTreeSet<u64>, FramePipelineError> {
    let has_visible_opacity = layout.placements.iter().any(|placement| {
        placement.visible
            && placement.rect.width != 0
            && placement.rect.height != 0
            && placement
                .paint_source_id()
                .and_then(|source_id| NodeId::new(source_id).ok())
                .and_then(|node_id| state.nodes.get(&node_id))
                .is_some_and(|node| node.styles.contains_key("opacity"))
    });
    if !has_visible_opacity {
        return Ok(BTreeSet::new());
    }
    let visible = layout
        .placements
        .iter()
        .filter(|placement| {
            placement.visible && placement.rect.width != 0 && placement.rect.height != 0
        })
        .filter(|placement| !placement.is_overlay)
        .filter_map(|placement| {
            let source_id = placement.paint_source_id()?;
            NodeId::new(source_id).ok().map(|node_id| (node_id, *placement))
        })
        .collect::<BTreeMap<_, _>>();
    let mut orders = BTreeSet::new();
    for root in &state.roots {
        let _ = collect_layout_opacity_orders(state, *root, &visible, &mut orders)?;
    }
    for placement in layout.placements.iter().filter(|placement| {
        placement.is_overlay
            && placement.visible
            && placement.rect.width != 0
            && placement.rect.height != 0
    }) {
        let Some(source_id) = placement.paint_source_id() else { continue };
        let Ok(node_id) = NodeId::new(source_id) else { continue };
        let Some(node) = state.nodes.get(&node_id) else { continue };
        if cell_placement_contributes(node, placement) && node_has_cell_opacity(node)? {
            orders.insert(u64::try_from(placement.source_order).unwrap_or(u64::MAX));
        }
    }
    Ok(orders)
}

fn collect_layout_opacity_orders(
    state: &EngineState,
    node_id: NodeId,
    visible: &BTreeMap<NodeId, crate::layout::LayoutPlacement>,
    orders: &mut BTreeSet<u64>,
) -> Result<bool, FramePipelineError> {
    let node = state
        .nodes
        .get(&node_id)
        .ok_or_else(|| EngineError::internal("retained layout node disappeared"))?;
    let mut contributes =
        visible.get(&node_id).is_some_and(|placement| cell_placement_contributes(node, placement));
    for child in &node.children {
        contributes |= collect_layout_opacity_orders(state, *child, visible, orders)?;
    }
    if contributes {
        if let Some(placement) = visible.get(&node_id) {
            if node_has_cell_opacity(node)? {
                orders.insert(u64::try_from(placement.source_order).unwrap_or(u64::MAX));
            }
        }
    }
    Ok(contributes)
}

fn cell_placement_contributes(
    node: &crate::node::RetainedNode,
    placement: &crate::layout::LayoutPlacement,
) -> bool {
    if node_has_authored_background(node) {
        return true;
    }
    let has_text = placement.content_rect.width != 0
        && placement.content_rect.height != 0
        && (text_for_node(node).is_some_and(|text| !text.is_empty())
            || (node.kind == NodeKind::Text
                && matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(true)))));
    has_text || flat_graphics_contributes(node)
}

fn node_has_cell_opacity(node: &crate::node::RetainedNode) -> Result<bool, FramePipelineError> {
    match node.styles.get("opacity") {
        None | Some(PropertyValue::Integer(255)) => Ok(false),
        Some(PropertyValue::Integer(value)) if (0..=254).contains(value) => Ok(true),
        Some(_) => Err(FramePipelineError::Engine(EngineError::invalid_input(
            "style opacity must be an integer from 0 through 255",
        ))),
    }
}

fn flat_graphics_contributes(node: &crate::node::RetainedNode) -> bool {
    node.custom_paint.is_some()
        || node_has_authored_background(node)
        || matches!(node.styles.get("gradient"), Some(PropertyValue::Gradient(Some(_))))
        || matches!(node.styles.get("shadow"), Some(PropertyValue::Shadow(Some(_))))
        || (node.styles.contains_key("border")
            && [
                "borderWidth",
                "borderTopWidth",
                "borderRightWidth",
                "borderBottomWidth",
                "borderLeftWidth",
                "border-width",
                "border-top-width",
                "border-right-width",
                "border-bottom-width",
                "border-left-width",
            ]
            .into_iter()
            .any(
                |key| matches!(node.styles.get(key), Some(PropertyValue::Integer(width)) if *width > 0),
            ))
}

fn node_has_authored_background(node: &crate::node::RetainedNode) -> bool {
    let Some(PropertyValue::Text(value)) = node.styles.get("background") else { return false };
    let value = value.as_str();
    let color = strip_ascii_prefix(value, "ansi16:")
        .or_else(|| strip_ascii_prefix(value, "ansi16-"))
        .or_else(|| strip_ascii_prefix(value, "ansi256:"))
        .or_else(|| strip_ascii_prefix(value, "ansi256-"))
        .unwrap_or(value);
    !(color.eq_ignore_ascii_case("default")
        || color.eq_ignore_ascii_case("inherit")
        || color.eq_ignore_ascii_case("transparent"))
}

fn strip_ascii_prefix<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    value
        .get(..prefix.len())
        .filter(|candidate| candidate.eq_ignore_ascii_case(prefix))
        .and_then(|_| value.get(prefix.len()..))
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
) -> Result<CommittedFrame, FramePipelineError> {
    if options.selection.is_some() {
        composite.apply_selection(options.selection);
    }
    let previous_screen = previous.map(crate::CompositeFrame::screen);
    let screen = composite.screen();
    // Control-free output cannot seek back to a changed cell. Rebuild the
    // complete screen for plain or cursor-less routes so the stream remains a
    // usable snapshot instead of a sparse patch.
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
