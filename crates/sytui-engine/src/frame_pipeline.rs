//! One-shot retained frame assembly from tree state through ANSI bytes.

mod cell_border;

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    mem::size_of,
};

use sytui_protocol::{NodeId, PropertyValue};

use crate::text_runs::SourceMapRange;
use crate::{
    AnsiEncodeError, AnsiEncodeOptions, AnsiFrame, CompositeFrame, CompositorError, EngineError,
    EngineState, FrameDiff, FrameDiffError, GraphicsFramePlan, GraphicsFramePlanError, LayoutRect,
    LayoutResult, NodeKind, PaintSurface, ScreenBuffer, ScreenSelection, TextCell, TextCursor,
    TextFrame, TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle,
    UnicodeProfile, VisualLayer, compose, diff_frames, style_ir::TextAlign,
};

const NATIVE_SOURCE_TEXT: &str = "nativeSourceText";
const NATIVE_SOURCE_MAP: &str = "nativeSourceMap";
const NATIVE_SOURCE_TRACKED: &str = "nativeSourceTracked";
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
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedFrame {
    revision: u64,
    composite: CompositeFrame,
    diff: FrameDiff,
    ansi: AnsiFrame,
    graphics: GraphicsFramePlan,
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
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum CellLayer {
    /// Cells are the only output: every background and border is a cell.
    Complete,
    /// Kitty graphics paint rounded, gradient and translucent surfaces below
    /// the cells, so those surfaces must not also paint opaque cells.
    UnderGraphics,
}

pub(crate) fn build_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
    layer: CellLayer,
) -> Result<CompositeFrame, FramePipelineError> {
    if options.columns == 0 {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "frame columns must be greater than zero",
        )));
    }
    if let Some(layout) = state.current_layout_for_columns(options.columns) {
        return build_layout_composite(state, options, &layout, layer);
    }
    build_flattened_composite(state, options)
}

/// Whether the graphics backend paints this node's surface instead of cells.
fn raster_owns_surface(node: &crate::node::RetainedNode) -> bool {
    ["radius", "radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"]
        .into_iter()
        .any(|key| matches!(node.styles.get(key), Some(PropertyValue::Integer(radius)) if *radius > 0))
        || matches!(node.styles.get("gradient"), Some(PropertyValue::Gradient(Some(_))))
        || matches!(node.styles.get("opacity"), Some(PropertyValue::Integer(alpha)) if *alpha < 255)
}

pub(crate) fn validate_cell_opacity(
    state: &EngineState,
    layout: Option<&LayoutResult>,
    graphics: Option<&GraphicsFramePlan>,
    legacy_text: bool,
) -> Result<(), FramePipelineError> {
    let active_orders = match layout {
        Some(layout) => layout_opacity_orders(state, layout)?,
        None => BTreeSet::new(),
    };
    let flat_opacity =
        if layout.is_none() { flat_output_has_active_opacity(state, legacy_text)? } else { false };
    let Some(graphics) = graphics else {
        return if active_orders.is_empty() && !flat_opacity {
            Ok(())
        } else {
            Err(cell_opacity_unsupported())
        };
    };
    if flat_opacity {
        return Err(cell_opacity_unsupported());
    }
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

fn flat_output_has_active_opacity(
    state: &EngineState,
    legacy_text: bool,
) -> Result<bool, FramePipelineError> {
    for root in &state.roots {
        let (_, active) = flat_output_subtree(state, *root, legacy_text)?;
        if active {
            return Ok(true);
        }
    }
    Ok(false)
}

fn flat_output_subtree(
    state: &EngineState,
    node_id: NodeId,
    legacy_text: bool,
) -> Result<(bool, bool), FramePipelineError> {
    let node = state
        .nodes
        .get(&node_id)
        .ok_or_else(|| EngineError::internal("retained render node disappeared"))?;
    let own_text = match node.kind {
        NodeKind::Text | NodeKind::Root => node.text.as_deref(),
        NodeKind::View if !legacy_text => {
            node.properties.get("text").and_then(|value| match value {
                PropertyValue::Text(text) => Some(text.as_str()),
                _ => None,
            })
        }
        NodeKind::View => None,
    }
    .is_some_and(|text| !text.is_empty());
    let own_output = own_text || (!legacy_text && flat_graphics_contributes(node));
    let mut has_text = own_output;
    let mut has_opacity = false;
    for child in &node.children {
        let (child_text, child_opacity) = flat_output_subtree(state, *child, legacy_text)?;
        has_text |= child_text;
        has_opacity |= child_opacity;
    }
    if has_text {
        has_opacity |= node_has_cell_opacity(node)?;
    }
    Ok((has_text, has_opacity))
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
    layer: CellLayer,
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

    let clip_chain = crate::CrossPlaneClipChain::new();
    let visibilities = clip_chain
        .resolve_placements(layout)
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.message())))?;
    let overlay_plans = plan_overlay_paint(state, layout, options.profile, &visibilities)?;
    let mut overlay_frames: BTreeMap<OverlayPaintKey, TextFrame> = BTreeMap::new();
    let mut surfaces = Vec::with_capacity(layout.placements.len());
    let mut materialized_frame_bytes = 0_usize;
    let metadata_bytes = overlay_metadata_bytes(layout, overlay_plans.len())?;
    // Boxes the graphics layer paints; it covers the cell backgrounds inside them.
    let mut raster_boxes: Vec<crate::LayoutRect> = Vec::new();
    for (placement, visibility) in layout.placements.iter().zip(&visibilities) {
        if !placement.visible || placement.rect.width == 0 || placement.rect.height == 0 {
            continue;
        }
        let visual_layer =
            if placement.is_overlay { VisualLayer::Popover } else { VisualLayer::Content };
        let Some(node) = retained_paint_source(state, placement)? else {
            continue;
        };
        let raster_surface = layer == CellLayer::UnderGraphics && raster_owns_surface(node);
        if raster_surface {
            raster_boxes.push(placement.rect);
        }
        let under_raster = raster_boxes.iter().any(|raster| rect_within(placement.rect, *raster));
        let background = if raster_surface {
            None
        } else {
            crate::render::compact_background_style_for_node(node)
        };
        if placement.is_overlay {
            let text = visibility.and_then(|_| {
                text_for_node(node).filter(|text| {
                    !text.is_empty()
                        && placement.content_rect.width != 0
                        && placement.content_rect.height != 0
                })
            });
            let frame = if let Some(text) = text {
                overlay_text_frame(
                    node,
                    placement,
                    text,
                    options.profile,
                    &overlay_plans,
                    &mut overlay_frames,
                    &mut materialized_frame_bytes,
                    metadata_bytes,
                )?
            } else if background.is_some() {
                empty_surface_frame(options.profile)?
            } else {
                if !raster_surface {
                    cell_border::append(
                        &mut surfaces,
                        node,
                        placement,
                        visual_layer,
                        options.profile,
                    )?;
                }
                continue;
            };
            let surface =
                surface_for_frame(frame, placement, *visibility, visual_layer, background);
            surfaces.push(if under_raster { surface.with_inverse_hidden() } else { surface });
        } else if let Some(surface) = materialize_surface_for_node(
            node,
            placement,
            *visibility,
            visual_layer,
            raster_surface,
            options.profile,
        )? {
            surfaces.push(if under_raster { surface.with_inverse_hidden() } else { surface });
        }
        if !raster_surface {
            cell_border::append(&mut surfaces, node, placement, visual_layer, options.profile)?;
        }
    }
    Ok(compose(columns, rows, &surfaces)?)
}

/// Whether `inner` lies entirely inside `outer`.
fn rect_within(inner: crate::LayoutRect, outer: crate::LayoutRect) -> bool {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    inner.x >= outer.x
        && inner.y >= outer.y
        && end(inner.x, inner.width) <= end(outer.x, outer.width)
        && end(inner.y, inner.height) <= end(outer.y, outer.height)
}

/// Lay out one overlay's text, reusing an identical overlay's frame and
/// charging new frames against the overlay paint memory limit.
#[allow(clippy::too_many_arguments)]
fn overlay_text_frame(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
    text: &str,
    profile: UnicodeProfile,
    overlay_plans: &BTreeMap<OverlayPaintKey, OverlayPaintPlan>,
    overlay_frames: &mut BTreeMap<OverlayPaintKey, TextFrame>,
    materialized_frame_bytes: &mut usize,
    metadata_bytes: usize,
) -> Result<TextFrame, FramePipelineError> {
    let key = overlay_paint_key(node, placement, profile)?;
    let plan = overlay_plans.get(&key).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::internal(
            "overlay paint plan disappeared during frame build",
        ))
    })?;
    if let Some(frame) = overlay_frames.get(&key) {
        Ok(frame.clone())
    } else {
        let run = text_run_for_node(node, text)?;
        let buffer = TextRunBuffer::new(&[run], profile)?;
        let frame = buffer.layout_with_row_limit_and_alignment(
            plan.width,
            TextLayoutOptions::default(),
            plan.max_rows,
            key.alignment,
        )?;
        *materialized_frame_bytes =
            materialized_frame_bytes.checked_add(frame.memory_bytes()).ok_or_else(|| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "overlay paint resident-byte accounting overflowed",
                ))
            })?;
        if metadata_bytes
            .checked_add(*materialized_frame_bytes)
            .is_none_or(|bytes| bytes > MAX_OVERLAY_PAINT_MEMORY_BYTES)
        {
            return Err(overlay_memory_limit_error(
                metadata_bytes.saturating_add(*materialized_frame_bytes),
            ));
        }
        overlay_frames.insert(key, frame.clone());
        Ok(frame)
    }
}

const MAX_OVERLAY_PAINT_CELLS: usize = crate::MAX_TEXT_CELLS;
const MAX_OVERLAY_PAINT_MEMORY_BYTES: usize = crate::MAX_SCREEN_MEMORY_BYTES.saturating_mul(2);
// Account for allocator metadata on the immutable frame backing allocations.
const OVERLAY_ALLOCATION_OVERHEAD_BYTES: usize = size_of::<usize>().saturating_mul(2);
// Reserve cache-node space not represented by the key/value sizes.
const OVERLAY_MAP_ENTRY_OVERHEAD_BYTES: usize = 128;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct OverlayPaintKey {
    source_id: u64,
    generation: u64,
    width: usize,
    profile_id: &'static str,
    alignment: TextAlign,
}

#[derive(Clone, Copy, Debug)]
struct OverlayPaintPlan {
    width: usize,
    max_rows: usize,
    uses: usize,
    source_bytes: usize,
    estimated_frame_bytes: usize,
}

fn plan_overlay_paint(
    state: &EngineState,
    layout: &LayoutResult,
    profile: UnicodeProfile,
    visibilities: &[Option<crate::CrossPlaneLogicalVisibility>],
) -> Result<BTreeMap<OverlayPaintKey, OverlayPaintPlan>, FramePipelineError> {
    let mut plans = BTreeMap::new();
    for (index, placement) in layout.placements.iter().enumerate() {
        if !placement.is_overlay {
            continue;
        }
        let Some(visibility) = visibilities.get(index).copied().flatten() else {
            continue;
        };
        let Some(content_clip) = visibility.visible_bounds() else { continue };
        if content_clip.width == 0
            || content_clip.height == 0
            || placement.content_rect.width == 0
            || placement.content_rect.height == 0
        {
            continue;
        }
        let Some(node) = retained_paint_source(state, placement)? else {
            continue;
        };
        let Some(text) = text_for_node(node) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        let width = usize::try_from(placement.content_rect.width).map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint width cannot be represented by the frame pipeline",
            ))
        })?;
        let max_rows = materialization_rows(placement, content_clip)?;
        let key = OverlayPaintKey {
            source_id: node.handle.node().get(),
            generation: node.handle.generation().get(),
            width,
            profile_id: profile.id,
            alignment: text_alignment(node)?,
        };
        let entry = plans.entry(key).or_insert(OverlayPaintPlan {
            width,
            max_rows,
            uses: 0,
            source_bytes: text.len(),
            estimated_frame_bytes: 0,
        });
        entry.max_rows = entry.max_rows.max(max_rows);
        entry.uses = entry.uses.checked_add(1).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint use count overflowed",
            ))
        })?;
    }

    let mut resident_cells = 0_usize;
    let mut resident_bytes = overlay_metadata_bytes(layout, plans.len())?;
    for plan in plans.values_mut() {
        let cells_per_surface = plan.width.checked_mul(plan.max_rows).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint surface cell count overflowed",
            ))
        })?;
        let cells = cells_per_surface.checked_mul(plan.uses).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint cell budget overflowed",
            ))
        })?;
        resident_cells = resident_cells.checked_add(cells).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint cell budget overflowed",
            ))
        })?;
        if resident_cells > MAX_OVERLAY_PAINT_CELLS {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
                "overlay paint cells {resident_cells} exceed maximum {MAX_OVERLAY_PAINT_CELLS}"
            ))));
        }
        plan.estimated_frame_bytes =
            estimate_overlay_frame_bytes(plan.source_bytes, plan.width, plan.max_rows, profile)?;
        resident_bytes =
            resident_bytes.checked_add(plan.estimated_frame_bytes).ok_or_else(|| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "overlay paint resident-byte accounting overflowed",
                ))
            })?;
        if resident_bytes > MAX_OVERLAY_PAINT_MEMORY_BYTES {
            return Err(overlay_memory_limit_error(resident_bytes));
        }
    }
    Ok(plans)
}

fn overlay_metadata_bytes(
    layout: &LayoutResult,
    unique_frames: usize,
) -> Result<usize, FramePipelineError> {
    let map_entry_bytes = size_of::<OverlayPaintKey>()
        .saturating_mul(2)
        .saturating_add(size_of::<OverlayPaintPlan>())
        .saturating_add(size_of::<TextFrame>())
        .saturating_add(OVERLAY_MAP_ENTRY_OVERHEAD_BYTES.saturating_mul(2));
    let map_bytes = unique_frames.checked_mul(map_entry_bytes).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint resident-byte accounting overflowed",
        ))
    })?;
    let arc_bytes =
        unique_frames.checked_mul(OVERLAY_ALLOCATION_OVERHEAD_BYTES).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    let surface_bytes =
        layout.placements.len().checked_mul(size_of::<PaintSurface>()).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    map_bytes.checked_add(arc_bytes).and_then(|bytes| bytes.checked_add(surface_bytes)).ok_or_else(
        || {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        },
    )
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

fn estimate_overlay_frame_bytes(
    source_bytes: usize,
    width: usize,
    rows: usize,
    profile: UnicodeProfile,
) -> Result<usize, FramePipelineError> {
    let cells = width.checked_mul(rows).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint resident-byte accounting overflowed",
        ))
    })?;
    let span_count = cells.min(source_bytes);
    let span_capacity =
        if span_count == 0 { 0 } else { span_count.checked_mul(2).unwrap_or(usize::MAX).max(4) };
    let span_text_bytes = source_bytes.checked_mul(profile.tab_size.max(1)).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint resident-byte accounting overflowed",
        ))
    })?;
    let string_allocations = span_count
        .checked_mul(OVERLAY_ALLOCATION_OVERHEAD_BYTES.saturating_mul(2))
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    let grid_bytes = size_of::<crate::CellGrid>()
        .checked_add(cells.checked_mul(size_of::<TextCell>()).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?)
        .and_then(|bytes| bytes.checked_add(span_text_bytes))
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    size_of::<TextFrame>()
        .checked_add(size_of::<crate::CellSpan>())
        .and_then(|bytes| {
            bytes.checked_add(span_capacity.checked_mul(size_of::<crate::CellSpan>())?)
        })
        .and_then(|bytes| bytes.checked_add(span_text_bytes))
        .and_then(|bytes| bytes.checked_add(grid_bytes))
        .and_then(|bytes| bytes.checked_add(string_allocations))
        .and_then(|bytes| bytes.checked_add(OVERLAY_ALLOCATION_OVERHEAD_BYTES.saturating_mul(2)))
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })
}

fn overlay_memory_limit_error(actual: usize) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(format!(
        "overlay paint resident bytes {actual} exceed maximum {MAX_OVERLAY_PAINT_MEMORY_BYTES}"
    )))
}

fn retained_paint_source<'state>(
    state: &'state EngineState,
    placement: &crate::layout::LayoutPlacement,
) -> Result<Option<&'state crate::node::RetainedNode>, FramePipelineError> {
    let source_id = placement.paint_source_id().ok_or_else(|| {
        FramePipelineError::Engine(EngineError::internal(
            "layout overlay is missing its retained paint source",
        ))
    })?;
    let node_id = NodeId::new(source_id).map_err(|_| {
        FramePipelineError::Engine(EngineError::internal(
            "layout placement contains an invalid retained paint source identity",
        ))
    })?;
    let Some(node) = state.nodes.get(&node_id) else {
        if placement.owner_id.is_none() {
            return Ok(None);
        }
        return Err(FramePipelineError::Engine(EngineError::internal(
            "layout placement retained paint source disappeared during frame build",
        )));
    };
    Ok(Some(node))
}

fn overlay_paint_key(
    node: &crate::node::RetainedNode,
    placement: &crate::layout::LayoutPlacement,
    profile: UnicodeProfile,
) -> Result<OverlayPaintKey, FramePipelineError> {
    let width = usize::try_from(placement.content_rect.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint width cannot be represented by the frame pipeline",
        ))
    })?;
    Ok(OverlayPaintKey {
        source_id: node.handle.node().get(),
        generation: node.handle.generation().get(),
        width,
        profile_id: profile.id,
        alignment: text_alignment(node)?,
    })
}

fn materialization_rows(
    placement: &crate::layout::LayoutPlacement,
    content_clip: LayoutRect,
) -> Result<usize, FramePipelineError> {
    let clip_end =
        i64::from(content_clip.y).checked_add(i64::from(content_clip.height)).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint clip bounds overflowed",
            ))
        })?;
    let rows = clip_end.checked_sub(i64::from(placement.content_rect.y)).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint row bounds overflowed",
        ))
    })?;
    let rows = usize::try_from(rows).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint row bounds are invalid",
        ))
    })?;
    if rows == 0 || rows > crate::MAX_TEXT_ROWS {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint row bounds are outside the admitted range",
        )));
    }
    Ok(rows)
}

fn materialize_surface_for_node(
    node: &crate::node::RetainedNode,
    placement: &crate::layout::LayoutPlacement,
    visibility: Option<crate::CrossPlaneLogicalVisibility>,
    layer: VisualLayer,
    raster_surface: bool,
    profile: UnicodeProfile,
) -> Result<Option<PaintSurface>, FramePipelineError> {
    let background =
        if raster_surface { None } else { crate::render::compact_background_style_for_node(node) };
    let Some(text) = visibility.and_then(|_| {
        text_for_node(node).filter(|text| {
            // A focused empty input needs a frame so its caret can be materialized.
            !text.is_empty()
                || (node.kind == NodeKind::Text
                    && matches!(
                        node.properties.get("inputFocused"),
                        Some(PropertyValue::Bool(true))
                    ))
        })
    }) else {
        return background.map_or(Ok(None), |background| {
            Ok(Some(surface_for_frame(
                empty_surface_frame(profile)?,
                placement,
                visibility,
                layer,
                Some(background),
            )))
        });
    };
    if placement.content_rect.width == 0 || placement.content_rect.height == 0 {
        return background.map_or(Ok(None), |background| {
            Ok(Some(surface_for_frame(
                empty_surface_frame(profile)?,
                placement,
                visibility,
                layer,
                Some(background),
            )))
        });
    }
    let width = usize::try_from(placement.content_rect.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout placement width cannot be represented by the frame pipeline",
        ))
    })?;
    let run = text_run_for_node(node, text)?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    let alignment = text_alignment(node)?;
    let layout_options = input_layout_options(node, text, buffer.source_length())?;
    let frame = if let Some((top_line, left_column, wrap)) = input_viewport(node)? {
        let height = usize::try_from(placement.content_rect.height).map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "input placement height cannot be represented by the frame pipeline",
            ))
        })?;
        buffer.layout_with_input_viewport(
            width,
            height,
            top_line,
            left_column,
            wrap,
            layout_options,
        )?
    } else {
        buffer.layout_with_alignment(width, layout_options, alignment)?
    };
    Ok(Some(surface_for_frame(frame, placement, visibility, layer, background)))
}

fn empty_surface_frame(profile: UnicodeProfile) -> Result<TextFrame, FramePipelineError> {
    let run = TextRun::new(String::new(), TextStyle::default())?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    Ok(buffer.layout(1, TextLayoutOptions::default())?)
}

fn text_alignment(node: &crate::node::RetainedNode) -> Result<TextAlign, FramePipelineError> {
    match node.styles.get("text-align").or_else(|| node.styles.get("textAlign")) {
        None => Ok(TextAlign::Start),
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "start" => Ok(TextAlign::Start),
            "center" => Ok(TextAlign::Center),
            "end" => Ok(TextAlign::End),
            _ => Err(FramePipelineError::Engine(EngineError::invalid_input(
                "textAlign must be start, center, or end",
            ))),
        },
        Some(_) => {
            Err(FramePipelineError::Engine(EngineError::invalid_input("textAlign must be text")))
        }
    }
}

pub(crate) fn text_run_for_node(
    node: &crate::node::RetainedNode,
    text: &str,
) -> Result<TextRun, FramePipelineError> {
    let style = crate::render::compact_style_for_node(node);
    let tracked = match node.properties.get(NATIVE_SOURCE_TRACKED) {
        None => true,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source tracking metadata must be boolean",
            )));
        }
    };
    let source_text = match node.properties.get(NATIVE_SOURCE_TEXT) {
        None => None,
        Some(PropertyValue::Text(value)) => Some(value.as_str()),
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source text metadata must be text",
            )));
        }
    };
    let source_map = match node.properties.get(NATIVE_SOURCE_MAP) {
        None => None,
        Some(PropertyValue::Text(value)) => Some(parse_source_map(value.as_str())?),
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source mapping metadata must be text",
            )));
        }
    };
    let selectable = match node.properties.get("selectable") {
        None => false,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "text selectable metadata must be boolean",
            )));
        }
    };
    if let Some(source_map) = source_map {
        let source_text = source_text.ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "native source mapping metadata requires source text",
            ))
        })?;
        if !tracked {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source mappings must remain tracked",
            )));
        }
        return Ok(TextRun::new_with_source_map(text, source_text, source_map, style)?
            .with_selectable(selectable)
            .with_source_owner(node.handle.node().get()));
    }
    if let Some(source_text) = source_text {
        if source_text != text {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source text metadata differs without a source mapping",
            )));
        }
    }
    let run =
        if tracked { TextRun::new(text, style)? } else { TextRun::new_untracked(text, style)? };
    Ok(run.with_selectable(selectable).with_source_owner(node.handle.node().get()))
}

fn parse_source_map(value: &str) -> Result<Vec<SourceMapRange>, FramePipelineError> {
    if value.is_empty() {
        return Ok(Vec::new());
    }
    let mut ranges = Vec::new();
    for record in value.split(';') {
        let mut fields = record.split(',');
        let display_start = parse_source_offset(fields.next())?;
        let display_end = parse_source_offset(fields.next())?;
        let source_start = parse_source_offset(fields.next())?;
        let source_end = parse_source_offset(fields.next())?;
        if fields.next().is_some() {
            return Err(invalid_source_map_error());
        }
        ranges.push(SourceMapRange { display_start, display_end, source_start, source_end });
    }
    Ok(ranges)
}

fn parse_source_offset(value: Option<&str>) -> Result<usize, FramePipelineError> {
    let value = value.ok_or_else(invalid_source_map_error)?;
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(invalid_source_map_error());
    }
    value.parse::<usize>().map_err(|_| invalid_source_map_error())
}

fn invalid_source_map_error() -> FramePipelineError {
    FramePipelineError::Text(TextRunError::InvalidSourceMap)
}

fn input_layout_options(
    node: &crate::node::RetainedNode,
    text: &str,
    source_length: usize,
) -> Result<TextLayoutOptions, FramePipelineError> {
    let selection_start = input_offset(node, "inputSelectionStart", source_length)?;
    let selection_end = input_offset(node, "inputSelectionEnd", source_length)?;
    let selection = match (selection_start, selection_end) {
        (Some(start), Some(end)) => Some(TextSelection::new(start, end)?),
        _ => None,
    };
    let focused = matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(true)));
    let cursor = if focused {
        let offset = input_offset(node, "inputCursor", source_length)?.unwrap_or(source_length);
        Some(TextCursor::new(offset, crate::CursorShape::Bar, true))
    } else {
        None
    };
    if node.properties.contains_key("value") && text.len() != source_length {
        return Err(FramePipelineError::Engine(EngineError::internal(
            "input text source length changed during native materialization",
        )));
    }
    Ok(TextLayoutOptions { selection, cursor })
}

fn input_viewport(
    node: &crate::node::RetainedNode,
) -> Result<Option<(usize, usize, bool)>, FramePipelineError> {
    let top_line = input_offset(node, "inputViewportTopLine", usize::MAX)?;
    let left_column = input_offset(node, "inputViewportLeftColumn", usize::MAX)?;
    match (top_line, left_column) {
        (None, None) => Ok(None),
        (Some(top_line), Some(left_column)) => {
            let wrap = match node.properties.get("inputWrap") {
                None => false,
                Some(PropertyValue::Bool(value)) => *value,
                Some(_) => {
                    return Err(FramePipelineError::Engine(EngineError::invalid_input(
                        "inputWrap must be a boolean",
                    )));
                }
            };
            Ok(Some((top_line, left_column, wrap)))
        }
        _ => Err(FramePipelineError::Engine(EngineError::invalid_input(
            "input viewport requires both top-line and left-column offsets",
        ))),
    }
}

fn input_offset(
    node: &crate::node::RetainedNode,
    name: &str,
    source_length: usize,
) -> Result<Option<usize>, FramePipelineError> {
    let Some(value) = node.properties.get(name) else {
        return Ok(None);
    };
    let PropertyValue::Integer(value) = value else {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} must be a non-negative integer"
        ))));
    };
    let value = usize::try_from(*value).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} must be a non-negative integer"
        )))
    })?;
    if value > source_length {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{name} exceeds the input source length"
        ))));
    }
    Ok(Some(value))
}

fn surface_for_frame(
    frame: TextFrame,
    placement: &crate::layout::LayoutPlacement,
    visibility: Option<crate::CrossPlaneLogicalVisibility>,
    layer: VisualLayer,
    background: Option<TextStyle>,
) -> PaintSurface {
    let mut surface =
        PaintSurface::new(frame, layer, u64::try_from(placement.source_order).unwrap_or(u64::MAX))
            .with_z_index(placement.z_index)
            .with_origin(placement.content_rect.x, placement.content_rect.y);
    if let Some(visibility) = visibility {
        surface = surface.with_logical_visibility(visibility);
    }
    match background {
        Some(style) => {
            let surface = surface.with_background(placement.rect, style);
            match placement.clipped_rect {
                Some(clip) => surface.with_background_clip(clip.into()),
                None => surface,
            }
        }
        None => surface,
    }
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

fn collect_text_runs(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    runs: &mut Vec<TextRun>,
) -> Result<(), FramePipelineError> {
    let text = text_for_node(node);
    if let Some(text) = text {
        if !runs.is_empty() {
            runs.push(TextRun::new("\n", TextStyle::default())?.with_selectable(false));
        }
        runs.push(text_run_for_node(node, text)?);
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
    previous: Option<&crate::CompositeFrame>,
    revision: u64,
    mut composite: CompositeFrame,
    options: &FramePipelineOptions,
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
    })
}
