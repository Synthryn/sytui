//! Lowering of retained nodes into paint nodes, including raster groups and opacity layers.

use super::rich_nodes::RichPaintNodes;
use crate::style_color::resolved_paint_color;
use std::collections::BTreeMap;

use sytui_protocol::{PropertyValue, StylePaintColor, StyleShadowValue};

use super::model::{DirectRasterGroup, PlacementPaint, Shared, contains_rect, intersect_rect};
use super::text::TextRaster;
use super::validation::{end_point, gradient_line};
use crate::StyleIR;
use crate::{
    EngineError, FramePipelineError, GradientStop, GraphicsBudget, NativeTextSource, PaintClip,
    PaintClipChain, PaintNode, PaintOrder, PaintPoint, PaintRect, PaintResourceRef,
    RasterPromotionContext, RasterPromotionReason, RgbaSurface, StackingMetadata,
};
use crate::{RasterCanvas, RasterClipShape};

mod border;
mod context;
pub(super) use border::*;
pub(super) use context::*;

#[expect(
    clippy::too_many_lines,
    reason = "One retained placement keeps its paint order and child contexts atomic."
)]
pub(super) fn build_paint_nodes(
    state: &crate::EngineState,
    records: &[PlacementPaint],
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
    let content_bounds = record.content_bounds;
    let style = &record.style;
    let scale = record.scale;
    let radii = device_radii(style, bounds, scale);
    let order = u64::try_from(record.placement.source_order).unwrap_or(u64::MAX);
    let stacking = StackingMetadata::new(record.levels.own, order, false);
    let content = StackingMetadata::new(record.levels.content, order, false);
    let hidden = record.hidden;
    // The shadows paint outside the node's rounded content clip but inside its opacity group,
    // as CSS composites box-shadow with the element. An inset shadow paints over the
    // background and under the border and content. The first layer is the topmost.
    let (cell_width, cell_height) =
        state.cell_pixel_metrics.map_or((8, 16), |cell| (cell.width(), cell.height()));
    let layer = |shadow: StyleShadowValue, inset: bool| {
        let color = match shadow.color() {
            // `currentcolor` is the node's own text colour; the terminal's own foreground has
            // no RGB to composite.
            StylePaintColor::TerminalDefault => {
                let foreground = style.paint().foreground();
                if foreground.alpha == 0 {
                    return None;
                }
                foreground
            }
            color => resolved_paint_color(color),
        };
        // A cell paint list is in cells: the shadow's authored pixels become whole cells
        // here (D-05), so the cell backend never sees a length that rounds to nothing.
        let (offset, blur, spread) = if record.pixel {
            (
                PaintPoint::new(
                    scale.signed_px(shadow.offset_x()),
                    scale.signed_px(shadow.offset_y()),
                ),
                scale.px(shadow.blur_radius()),
                scale.px(shadow.spread()),
            )
        } else {
            (
                PaintPoint::new(
                    cells_of(i64::from(shadow.offset_x()), cell_width),
                    cells_of(i64::from(shadow.offset_y()), cell_height),
                ),
                cells_of(i64::from(shadow.blur_radius()), cell_height).unsigned_abs(),
                cells_of(i64::from(shadow.spread()), cell_height).unsigned_abs(),
            )
        };
        Some(PaintNode::Shadow(
            crate::Shadow::new(bounds, offset, blur, spread, color)
                .with_radii(radii)
                .with_inset(inset)
                .with_stacking(stacking),
        ))
    };
    // Bottom layer first: each later node paints over the one before it.
    let (mut outer, mut inner) = (Vec::new(), Vec::new());
    // Cells cannot draw a ring (a spread with no blur or offset) around a box
    // without covering its neighbours, so the box wears it on its own two edges.
    let mut cell_ring = None;
    if !hidden {
        let first = style.paint().shadow().map(|shadow| (shadow, style.paint().shadow_inset()));
        for (shadow, inset) in first.into_iter().chain(super::validation::extra_shadows(node)).rev()
        {
            let ring = !inset
                && shadow.spread() != 0
                && shadow.blur_radius() == 0
                && shadow.offset_x() == 0
                && shadow.offset_y() == 0;
            if ring && !record.pixel {
                cell_ring = match shadow.color() {
                    StylePaintColor::TerminalDefault => Some(style.paint().foreground()),
                    color => Some(resolved_paint_color(color)),
                }
                .filter(|color| color.alpha != 0);
                continue;
            }
            if let Some(node) = layer(shadow, inset) {
                if inset { inner.push(node) } else { outer.push(node) }
            }
        }
    }
    let mut body = RichPaintNodes::new();
    if let Some(gradient) = style.paint().gradient().filter(|_| !hidden) {
        let (start, end) = match style.paint().gradient_direction() {
            Some(direction) => gradient_line(bounds, direction),
            None => (
                PaintPoint::new(bounds.x, bounds.y),
                end_point(bounds, "gradient", "graphics paint")?,
            ),
        };
        let bytes =
            gradient.stops().len().checked_mul(core::mem::size_of::<GradientStop>()).ok_or_else(
                || {
                    FramePipelineError::Engine(EngineError::invalid_input(
                        "rich paint stop storage overflowed",
                    ))
                },
            )?;
        crate::reserve_rich(rich_budget, bytes).map_err(FramePipelineError::Engine)?;
        let gradient = PaintNode::Gradient(
            crate::Gradient::new(
                bounds,
                start,
                end,
                gradient
                    .stops()
                    .iter()
                    .map(|stop| {
                        GradientStop::new(stop.position(), resolved_paint_color(stop.color()))
                    })
                    .collect(),
            )
            .with_shape(style.paint().gradient_shape()),
        )
        .with_stacking(stacking);
        body.push(gradient, rich_budget)?;
    } else if !hidden
        && (style.paint().background().alpha != 0
            || style.paint().background().palette == Some(crate::PaletteColor::Default))
    {
        // An explicit `default` has no RGBA to paint, but cell renderers
        // still clear what lies beneath it with the terminal's background.
        // Cells cannot sit off the layout box, so a transformed flat box is a surface:
        // a rounded rect without arcs.
        let background = if radii.is_zero() && !record.transformed {
            PaintNode::rect(bounds, style.paint().background())
        } else {
            PaintNode::RoundedRect(
                crate::RoundedRect::new(bounds, 0, style.paint().background()).with_radii(radii),
            )
        };
        body.push(background.with_stacking(stacking), rich_budget)?;
    }
    for inset_shadow in inner {
        body.push(inset_shadow, rich_budget)?;
    }
    let ascii_lines = matches!(
        node.styles.get("glyphProfile"),
        Some(PropertyValue::Text(profile)) if profile.as_str() == "ascii"
    );
    if let (Some(color), Ok(last), Ok(bottom)) = (
        cell_ring,
        i32::try_from(bounds.width.saturating_sub(1)),
        i32::try_from(bounds.height.saturating_sub(1)),
    ) && bounds.width >= 2
    {
        // A one-row box has no row to spare: the text would be the line.
        let mut edges = vec![
            (crate::BorderEdge::Left, PaintRect::new(bounds.x, bounds.y, 1, bounds.height)),
            (
                crate::BorderEdge::Right,
                PaintRect::new(bounds.x.saturating_add(last), bounds.y, 1, bounds.height),
            ),
        ];
        if bounds.height >= 3 {
            edges.extend([
                (crate::BorderEdge::Top, PaintRect::new(bounds.x, bounds.y, bounds.width, 1)),
                (
                    crate::BorderEdge::Bottom,
                    PaintRect::new(bounds.x, bounds.y.saturating_add(bottom), bounds.width, 1),
                ),
            ]);
        }
        for (side, rect) in edges {
            let mut edge = crate::Rect::new(rect, color).with_border_edge(side);
            if ascii_lines {
                edge = edge.with_ascii_lines();
            }
            body.push(PaintNode::Rect(edge).with_stacking(stacking), rich_budget)?;
        }
    }
    let line_styles = border_line_styles(node);
    for border in
        border_nodes(style, bounds, stacking, scale, ascii_lines, line_styles, record.transformed)
    {
        if !hidden {
            body.push(border, rich_budget)?;
        }
    }
    if !hidden && !record.pixel {
        for outline in
            outline_nodes(node, style, bounds, stacking, ascii_lines, (cell_width, cell_height))
        {
            body.push(outline, rich_budget)?;
        }
    }
    if !hidden {
        if let Some(image) = super::image_producer::produce(state, record, node, content) {
            body.push(image, rich_budget)?;
        }
        if let Some(custom) = &node.custom_paint {
            if !contains_rect(content_bounds, custom.bounds()) {
                return Err(FramePipelineError::Engine(EngineError::invalid_input(
                    "custom paint bounds exceed the assigned layout bounds",
                )));
            }
            body.push(PaintNode::custom(custom.clone().with_stacking(content)), rich_budget)?;
        }
        super::canvas_producer::append(state, record, content, &mut body, rich_budget)?;
        super::icon_producer::append(state, record, content, &mut body, rich_budget)?;
    }
    if let Some(text) = text_for_node(node).filter(|_| !hidden) {
        // A focused empty input still anchors its caret.
        let focused_input = node.kind == crate::NodeKind::Text
            && matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(true)));
        if (!text.is_empty() || focused_input)
            && content_bounds.width != 0
            && content_bounds.height != 0
        {
            let source = state
                .native_text_sources
                .get_or_build(record.node_id, || native_text_source(node, text))?;
            let resource = PaintResourceRef::native_text(
                node.handle.node().get(),
                node.handle.generation().get(),
            )
            .map_err(|error| FramePipelineError::Graphics(error.into()))?;
            let mut anchor = PaintNode::native_text_with_source(
                resource,
                content_bounds,
                source.as_ref().clone(),
            )
            .with_native_text_policy(style.text())
            .with_stacking(content);
            let display = super::text::has_display_typography(node);
            // An arc of this box or of a rounded ancestor cuts the text box.
            let cut = record.pixel
                && ((!radii.is_zero() && !crate::arcs_clear_of(bounds, radii, content_bounds))
                    || arcs
                        .iter()
                        .any(|(clip, radii)| !crate::arcs_clear_of(*clip, *radii, content_bounds)));
            // Cells sit on the layout box: the text of a box a transform moved is pixels,
            // drawn where the box is.
            let moved = record.pixel && record.transformed;
            if display || cut || moved {
                // Cells cannot draw the authored weight, family or size, nor
                // clip a glyph along an arc. The text is its own stacking
                // context, so only its own box becomes pixels and everything
                // around it stays cells.
                anchor = anchor
                    .with_stacking(StackingMetadata::isolated(content.z_index, content.order));
            }
            if display {
                anchor = anchor.with_promotion_reason(RasterPromotionReason::DisplayTypography);
            }
            if moved {
                anchor = anchor.with_promotion_reason(RasterPromotionReason::Transform);
            }
            body.push(anchor, rich_budget)?;
        }
    }
    if let Some(child_indices) = children.get(&record.placement.id) {
        if !radii.is_zero() {
            arcs.push((bounds, radii));
        }
        for child_index in child_indices {
            body.extend(
                build_paint_nodes(state, records, children, *child_index, arcs, rich_budget)?,
                rich_budget,
            )?;
        }
        if !radii.is_zero() {
            arcs.pop();
        }
    }
    if body.nodes.is_empty() && outer.is_empty() {
        return Ok(RichPaintNodes::new());
    }
    let body = if radii.is_zero() || body.nodes.is_empty() {
        body
    } else {
        let scratch = if body.rich {
            // Single-clip validation's depth scratch dies before the immutable clip is allocated.
            let bytes =
                core::mem::size_of::<PaintClip>() + core::mem::size_of::<Option<PaintRect>>();
            crate::reserve_rich(rich_budget, bytes).map_err(FramePipelineError::Engine)?;
            core::mem::size_of::<Option<PaintRect>>() + core::mem::size_of::<usize>()
        } else {
            0
        };
        let clip = PaintClipChain::from_clip(PaintClip::rounded_rect_corners(bounds, radii))
            .map_err(|error| FramePipelineError::Graphics(error.into()))?;
        body.wrap(
            |nodes| PaintNode::clip_chain(clip, nodes).with_stacking(stacking),
            scratch,
            rich_budget,
        )?
    };
    let body = if outer.is_empty() {
        body
    } else {
        let mut with_shadows = RichPaintNodes::new();
        for shadow in outer {
            with_shadows.push(shadow, rich_budget)?;
        }
        with_shadows.extend(body, rich_budget)?;
        with_shadows
    };
    let body = if style.paint().opacity().value() == u8::MAX {
        body
    } else {
        body.wrap(
            |nodes| {
                PaintNode::opacity_group(bounds, style.paint().opacity().value(), nodes)
                    .with_stacking(stacking)
            },
            0,
            rich_budget,
        )?
    };
    if let Some(clip) = record.clip {
        body.wrap(|nodes| PaintNode::clip(clip, nodes).with_stacking(stacking), 0, rich_budget)
    } else {
        Ok(body)
    }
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
        order.entries().iter().any(|entry| {
            entry.source_order == *source_order
                && match entry.node {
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
                }
        })
    })
}

fn text_for_node(node: &crate::node::RetainedNode) -> Option<&str> {
    match node.kind {
        crate::NodeKind::Text => Some(node.text.as_deref().unwrap_or_default()),
        crate::NodeKind::Root => node.text.as_deref(),
        crate::NodeKind::View => node.properties.get("text").and_then(|value| match value {
            PropertyValue::Text(value) => Some(value.as_str()),
            _ => None,
        }),
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
