//! Lowering of retained nodes into paint nodes, including raster groups and opacity layers.

use super::rich_nodes::RichPaintNodes;
use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use super::border_gap::MetBorders;
use super::model::{DirectRasterGroup, PlacementPaint, Shared, intersect_rect};
use super::text::TextRaster;
use crate::StyleIR;
use crate::frame_pipeline::drawn_text;
use crate::{
    EngineError, FramePipelineError, GraphicsBudget, NativeTextSource, PaintNode, PaintOrder,
    PaintRect, RasterPromotionContext, RgbaSurface, StackingMetadata,
};
use crate::{RasterCanvas, RasterClipShape};

mod border;
mod context;
mod node_paint;
pub(super) use border::*;
pub(super) use context::*;
use node_paint::NodePaint;

/// Whether an inline box begins at its right edge: a right-to-left one in right-to-left text.
fn begins_at_right(state: &crate::EngineState, node: &crate::node::RetainedNode) -> bool {
    let parent = || node.parent.and_then(|parent| state.nodes.get(&parent));
    node.resolved_rtl && parent().is_some_and(|parent| parent.resolved_rtl)
}

pub(super) fn build_paint_nodes(
    state: &crate::EngineState,
    (records, met): (&[PlacementPaint], &MetBorders),
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
    arcs: &mut Vec<(PaintRect, crate::CornerRadii)>,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<RichPaintNodes, FramePipelineError> {
    let Some(record) = records.get(index) else {
        return Err(FramePipelineError::Engine(EngineError::internal(
            "retained graphics placement index disappeared",
        )));
    };
    let node = state.nodes.get(&record.node_id).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::internal(
            "retained graphics paint source disappeared",
        ))
    })?;
    let bounds = record.bounds;
    let lines = record.line_boxes(begins_at_right(state, node));
    // A box on several lines is no shape to clip its content to.
    let radii =
        if lines.is_empty() { corner_radii(node, record) } else { crate::CornerRadii::default() };
    let order = u64::try_from(record.placement.source_order).unwrap_or(u64::MAX);
    let cell = state.cell_pixel_metrics.map_or((8, 16), |cell| (cell.width(), cell.height()));
    let paint = NodePaint {
        state,
        record,
        node,
        met: met.get(&index).copied(),
        radii,
        stacking: StackingMetadata::new(record.levels.own, order, false),
        content: StackingMetadata::new(record.levels.content, order, false),
        cell,
    };
    let mut body = RichPaintNodes::new();
    let (mut outer, mut outlines) = (Vec::new(), Vec::new());
    let mut decorate = |paint: &NodePaint<'_>| -> Result<(), FramePipelineError> {
        let (shadows, inner, cell_ring) = paint.shadow_layers();
        outer.extend(shadows);
        paint.push_fill(&mut body, rich_budget)?;
        for inset_shadow in inner {
            body.push(inset_shadow, rich_budget)?;
        }
        paint.push_decorations(cell_ring, &mut body, rich_budget)?;
        outlines.extend(paint.outline_layer(cell_ring));
        Ok(())
    };
    if lines.is_empty() {
        decorate(&paint)?;
    }
    for line in &lines {
        let radii = corner_radii(node, line);
        decorate(&NodePaint { record: line, radii, ..paint })?;
    }
    paint.push_content(&mut body, rich_budget)?;
    paint.push_text(arcs, &mut body, rich_budget)?;
    if let Some(child_indices) = children.get(&record.placement.id) {
        if !radii.is_zero() {
            arcs.push((bounds, radii));
        }
        for child_index in child_indices {
            body.extend(
                build_paint_nodes(
                    state,
                    (records, met),
                    children,
                    *child_index,
                    arcs,
                    rich_budget,
                )?,
                rich_budget,
            )?;
        }
        if !radii.is_zero() {
            arcs.pop();
        }
    }
    if body.nodes.is_empty() && outer.is_empty() && outlines.is_empty() {
        return Ok(RichPaintNodes::new());
    }
    paint.compose(body, outer, outlines, rich_budget)
}

pub(super) fn raster_graphics_group(
    group: &DirectRasterGroup<'_>,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    text: Option<&mut TextRaster<'_>>,
    holes: &[PaintRect],
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    let shared = Shared { corner: !group.inside.is_empty(), holes };
    raster_group(group.drawn(order).iter(), group.context, bounds, order, budget, text, shared)
}

/// Rasterize one atomic group: nested opacity contexts composite as layers,
/// descendant clips apply per entry, and the group's own clip and opacity
/// apply once at the end.
///
/// The corner surface of a rounded box that draws the paint inside it composites those
/// layers over the box alone, where the box is. The box and its clip have the same edge, so
/// a layer blended over everything and cut by the clip on its own would cover the edge
/// pixels twice and leave too little of what lies behind the box.
fn raster_group<'a, 'b: 'a>(
    entries: impl Iterator<Item = &'a crate::PaintOrderEntry<'b>>,
    root: crate::PaintContextId,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    mut text: Option<&mut TextRaster<'_>>,
    shared: Shared<'_>,
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    budget.check_surface(bounds.width, bounds.height).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let mut base = RasterCanvas::new(bounds)?;
    let mut layers: Vec<(crate::PaintContextId, RasterCanvas, u8)> = Vec::new();
    let mut masks: BTreeMap<crate::PaintContextId, Option<tiny_skia::Mask>> = BTreeMap::new();
    for entry in entries {
        if !super::raster_key::reaches(entry, bounds, text.as_deref()) {
            continue;
        }
        let path = opacity_path(order, entry.context, root);
        let common = layers
            .iter()
            .zip(&path)
            .take_while(|((layer, _, _), (context, _))| layer == context)
            .count();
        while layers.len() > common {
            pop_layer(&mut layers, &mut base, shared.corner);
        }
        for (context, opacity) in path.into_iter().skip(common) {
            budget.check_surface(bounds.width, bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
            layers.push((context, RasterCanvas::new(bounds)?, opacity));
        }
        let mask = match masks.entry(entry.context) {
            std::collections::btree_map::Entry::Occupied(slot) => slot.into_mut(),
            std::collections::btree_map::Entry::Vacant(slot) => slot
                .insert(crate::clip_mask(bounds, scope_shapes(order, entry.context, Some(root)))?),
        }
        .as_ref();
        let target = layers.last_mut().map_or(&mut base, |(_, canvas, _)| canvas);
        match (entry.node, text.as_deref_mut()) {
            (PaintNode::NativeTextAnchor(anchor), Some(text)) => {
                if text.will_draw(order, entry) {
                    text.draw(target, anchor, mask)?;
                }
            }
            (node, _) => target.draw(node, mask)?,
        }
    }
    while !layers.is_empty() {
        pop_layer(&mut layers, &mut base, shared.corner);
    }
    if let Some(mask) = crate::clip_mask(bounds, group_mask_shapes(order, root, bounds))? {
        base.apply_mask(&mask);
    }
    base.scale_opacity(effective_context_opacity(order, root));
    for hole in shared.holes {
        base.clear(*hole)?;
    }
    base.into_surface()
}

fn pop_layer(
    layers: &mut Vec<(crate::PaintContextId, RasterCanvas, u8)>,
    base: &mut RasterCanvas,
    inside: bool,
) {
    let Some((_, layer, opacity)) = layers.pop() else { return };
    match layers.last_mut() {
        Some((_, target, _)) => target.composite(&layer, opacity),
        None if inside => base.composite_inside(&layer, opacity),
        None => base.composite(&layer, opacity),
    }
}

/// Opacity contexts strictly inside `root` that enclose `context`, outermost first.
pub(super) fn opacity_path(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    root: crate::PaintContextId,
) -> Vec<(crate::PaintContextId, u8)> {
    let mut path = Vec::new();
    let mut current = Some(context);
    while let Some(id) = current {
        if id == root {
            break;
        }
        let Some(value) = order.context(id) else { break };
        if value.opacity() != u8::MAX {
            path.push((id, value.opacity()));
        }
        current = value.parent();
    }
    path.reverse();
    path
}

/// Clip shapes of every scope from `context` up to, excluding, `stop`.
pub(super) fn scope_shapes<'a>(
    order: &PaintOrder<'a>,
    context: crate::PaintContextId,
    stop: Option<crate::PaintContextId>,
) -> Vec<RasterClipShape<'a>> {
    let mut shapes = Vec::new();
    let mut current = Some(context);
    while let Some(id) = current {
        if stop == Some(id) {
            break;
        }
        let Some(value) = order.context(id) else { break };
        extend_scope_shapes(&mut shapes, value.scope());
        current = value.parent();
    }
    shapes
}

fn extend_scope_shapes<'a>(
    shapes: &mut Vec<RasterClipShape<'a>>,
    scope: Option<crate::PaintStackingScope<'a>>,
) {
    match scope {
        Some(crate::PaintStackingScope::Clip(rect)) => shapes.push(RasterClipShape::Rect(rect)),
        Some(crate::PaintStackingScope::ClipChain(chain)) => {
            shapes.extend(chain.clips().iter().map(RasterClipShape::Paint));
        }
        None => {}
    }
}

/// Clips that shape the pixels of a group at `bounds`: those of the group's
/// root context and its ancestors that do not cut it as a rectangle would. A
/// rectangular cut only hides pixels the placement's visible destination
/// already crops, so leaving it out lets a group that moves under a fixed
/// viewport, rounded or not, keep its pixels.
pub(super) fn group_mask_shapes<'a>(
    order: &PaintOrder<'a>,
    root: crate::PaintContextId,
    bounds: PaintRect,
) -> Vec<RasterClipShape<'a>> {
    let mut shapes = scope_shapes(order, root, None);
    shapes.retain(|shape| !cuts_as_rect(shape, bounds));
    shapes
}

/// Whether `shape` keeps of `bounds` exactly what its bounding rectangle keeps:
/// a rectangle, or a rounded rectangle whose arcs pass clear of `bounds`.
fn cuts_as_rect(shape: &RasterClipShape<'_>, bounds: PaintRect) -> bool {
    let clip = match shape {
        RasterClipShape::Rect(_) => return true,
        RasterClipShape::Paint(clip) => clip,
    };
    if clip.transform() != crate::PaintTransform::identity()
        || clip.space() != crate::PaintClipSpace::Local
    {
        return false;
    }
    match clip.shape() {
        crate::PaintClipShape::Rect(_) => true,
        crate::PaintClipShape::RoundedRect { bounds: clip_bounds, radii } => {
            intersect_rect(clip_bounds, bounds)
                .is_none_or(|kept| crate::arcs_clear_of(clip_bounds, radii, kept))
        }
        crate::PaintClipShape::Empty => false,
    }
}

pub(super) fn context_has_raster_output(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    text: &TextRaster<'_>,
) -> bool {
    context.source_orders().iter().any(|source_order| {
        order.entry_with_source_order(*source_order).is_some_and(|entry| match entry.node {
            PaintNode::Path(path) => path.is_drawable(),
            PaintNode::Rect(rect) => rect.fill.alpha != 0,
            PaintNode::RoundedRect(rect) => rect.fill.alpha != 0,
            PaintNode::Gradient(gradient) => {
                gradient.stops.iter().any(|stop| stop.color.alpha != 0)
            }
            PaintNode::Shadow(shadow) => shadow.color.alpha != 0,
            PaintNode::NativeTextAnchor(_) => text.will_draw(order, entry),
            PaintNode::Image(image) => image.decoded.is_some(),
            PaintNode::CellSurface(_)
            | PaintNode::Clip(_)
            | PaintNode::ClipChain(_)
            | PaintNode::Transform(_)
            | PaintNode::OpacityGroup(_)
            | PaintNode::Custom(_) => false,
        })
    })
}

fn native_text_source(
    node: &crate::node::RetainedNode,
    text: &str,
) -> Result<NativeTextSource, FramePipelineError> {
    let run = crate::frame_pipeline::text_run_for_node(node, text)?;
    let semantic = std::str::from_utf8(run.source_bytes()).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "native source text is not valid UTF-8",
        ))
    })?;
    let ranges = run.source_map().into_iter().flatten().map(|range| {
        crate::PaintTextRange::new(
            range.display_start,
            range.display_end,
            range.source_start,
            range.source_end,
        )
        .map_err(|error| FramePipelineError::Graphics(error.into()))
    });
    let ranges = ranges.collect::<Result<Vec<_>, _>>()?;
    NativeTextSource::from_parts(text, semantic, semantic, semantic, ranges)
        .map_err(|error| FramePipelineError::Graphics(error.into()))
}
