use super::rich_nodes::RichPaintNodes;
use crate::paint::style_color::resolved_paint_color;
use std::collections::BTreeMap;

use sytui_protocol::{PropertyValue, StylePaintColor, StyleShadowValue};

use super::model::{PlacementPaint, contains_rect, intersect_rect};
use super::text::TextRaster;
use super::validation::{end_point, gradient_line};
use crate::raster::{ClipShape, RasterCanvas};
use crate::style_ir::StyleIR;
use crate::{
    EngineError, FramePipelineError, GradientStop, GraphicsBudget, NativeTextSource, PaintClip,
    PaintClipChain, PaintNode, PaintOrder, PaintPoint, PaintRect, PaintResourceRef,
    RasterPromotionContext, RasterPromotionReason, RgbaSurface, StackingMetadata,
};

/// The paint level of a node: twice the z-index of the outermost ancestor-or-self whose `z-index`
/// applies (a positioned element or a flex/grid item), since its subtree stacks as one unit.
/// Positioned boxes at `z-index: auto`/0 take the odd level 1, above non-positioned in-flow boxes
/// (level 0) and below positive z (CSS 2.1 Appendix E step 8). Paint order is one flat
/// `(level, source order)` list, so a nested context's own level is not ordered against its
/// siblings' (shortcut: inner contexts keep source order, upgrade with per-context stacking lists).
fn stack_level(state: &crate::EngineState, node: &crate::node::RetainedNode) -> i32 {
    let mut level = 0;
    let mut any_positioned = false;
    let mut current = Some(node);
    while let Some(node) = current {
        let parent = node.parent.and_then(|parent| state.nodes.get(&parent));
        let positioned = matches!(
            node.styles.get("position"),
            Some(PropertyValue::Text(word)) if word.as_str() != "static"
        );
        let item = parent.is_some_and(|parent| {
            matches!(
                parent.styles.get("display"),
                Some(PropertyValue::Text(word))
                    if matches!(word.as_str(), "flex" | "inline-flex" | "grid" | "inline-grid")
            )
        });
        any_positioned |= positioned;
        if positioned || item {
            if let Some(PropertyValue::Integer(z)) = node.styles.get("z-index") {
                level = i32::try_from(*z).unwrap_or(if *z < 0 { i32::MIN } else { i32::MAX });
            }
        }
        current = parent.map(|parent| &**parent);
    }
    paint_level(level, any_positioned)
}

/// Spread levels so a positioned zero/auto box sits between z 0 and positive z.
fn paint_level(z_index: i32, positioned: bool) -> i32 {
    match z_index {
        0 => i32::from(positioned),
        z => z.saturating_mul(2),
    }
}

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
    let stacking = StackingMetadata::new(
        // An overlay's layer level (modal above popover) outranks the CSS z-index below it.
        if record.placement.z_index == 0 {
            stack_level(state, node)
        } else {
            paint_level(record.placement.z_index, false)
        },
        u64::try_from(record.placement.source_order).unwrap_or(u64::MAX),
        false,
    );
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
        crate::rich_style_budget::reserve_rich(rich_budget, bytes)
            .map_err(FramePipelineError::Engine)?;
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
        let background = if radii.is_zero() {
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
    if let (Some(color), Ok(last)) = (cell_ring, i32::try_from(bounds.width.saturating_sub(1))) {
        if bounds.width >= 2 {
            let edges = [
                (crate::BorderEdge::Left, bounds.x),
                (crate::BorderEdge::Right, bounds.x.saturating_add(last)),
            ];
            for (side, x) in edges {
                let mut edge =
                    crate::Rect::new(PaintRect::new(x, bounds.y, 1, bounds.height), color)
                        .with_border_edge(side);
                if ascii_lines {
                    edge = edge.with_ascii_lines();
                }
                body.push(PaintNode::Rect(edge).with_stacking(stacking), rich_budget)?;
            }
        }
    }
    let line_styles = border_line_styles(node);
    for border in border_nodes(style, bounds, stacking, scale, ascii_lines, line_styles) {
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
        if let Some(image) = super::image_producer::produce(state, record, node, stacking) {
            body.push(image, rich_budget)?;
        }
        if let Some(custom) = &node.custom_paint {
            if !contains_rect(content_bounds, custom.bounds()) {
                return Err(FramePipelineError::Engine(EngineError::invalid_input(
                    "custom paint bounds exceed the assigned layout bounds",
                )));
            }
            body.push(PaintNode::custom(custom.clone().with_stacking(stacking)), rich_budget)?;
        }
        super::canvas_producer::append(state, record, stacking, &mut body, rich_budget)?;
        super::icon_producer::append(state, record, stacking, &mut body, rich_budget)?;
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
            .with_policy(style.text())
            .with_stacking(stacking);
            let display = super::text::has_display_typography(node);
            // An arc of this box or of a rounded ancestor cuts the text box.
            let cut = record.pixel
                && ((!radii.is_zero()
                    && !crate::paint::arcs_clear_of(bounds, radii, content_bounds))
                    || arcs.iter().any(|(clip, radii)| {
                        !crate::paint::arcs_clear_of(*clip, *radii, content_bounds)
                    }));
            if display || cut {
                // Cells cannot draw the authored weight, family or size, nor
                // clip a glyph along an arc. The text is its own stacking
                // context, so only its own box becomes pixels and everything
                // around it stays cells.
                anchor = anchor
                    .with_stacking(StackingMetadata::isolated(stacking.z_index, stacking.order));
            }
            if display {
                anchor = anchor.with_promotion_reason(RasterPromotionReason::DisplayTypography);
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
            crate::rich_style_budget::reserve_rich(rich_budget, bytes)
                .map_err(FramePipelineError::Engine)?;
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
    entries: &[crate::PaintOrderEntry<'_>],
    context: crate::PaintContextId,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    raster_group(entries.iter(), context, bounds, order, budget, None)
}

/// Rasterize one atomic group: nested opacity contexts composite as layers,
/// descendant clips apply per entry, and the group's own clip and opacity
/// apply once at the end.
fn raster_group<'a, 'b: 'a>(
    entries: impl Iterator<Item = &'a crate::PaintOrderEntry<'b>>,
    root: crate::PaintContextId,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    mut text: Option<&mut TextRaster<'_>>,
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
            pop_layer(&mut layers, &mut base);
        }
        for (context, opacity) in path.into_iter().skip(common) {
            budget.check_surface(bounds.width, bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
            layers.push((context, RasterCanvas::new(bounds)?, opacity));
        }
        let mask = match masks.entry(entry.context) {
            std::collections::btree_map::Entry::Occupied(slot) => slot.into_mut(),
            std::collections::btree_map::Entry::Vacant(slot) => slot.insert(
                crate::raster::clip_mask(bounds, scope_shapes(order, entry.context, Some(root)))?,
            ),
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
        pop_layer(&mut layers, &mut base);
    }
    if let Some(mask) = crate::raster::clip_mask(bounds, group_mask_shapes(order, root, bounds))? {
        base.apply_mask(&mask);
    }
    base.scale_opacity(effective_context_opacity(order, root));
    base.into_surface()
}

fn pop_layer(layers: &mut Vec<(crate::PaintContextId, RasterCanvas, u8)>, base: &mut RasterCanvas) {
    let Some((_, layer, opacity)) = layers.pop() else { return };
    let target = layers.last_mut().map_or(base, |(_, canvas, _)| canvas);
    target.composite(&layer, opacity);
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
) -> Vec<ClipShape<'a>> {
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
    shapes: &mut Vec<ClipShape<'a>>,
    scope: Option<crate::PaintStackingScope<'a>>,
) {
    match scope {
        Some(crate::PaintStackingScope::Clip(rect)) => shapes.push(ClipShape::Rect(rect)),
        Some(crate::PaintStackingScope::ClipChain(chain)) => {
            shapes.extend(chain.clips().iter().map(ClipShape::Paint));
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
) -> Vec<ClipShape<'a>> {
    let mut shapes = scope_shapes(order, root, None);
    shapes.retain(|shape| !cuts_as_rect(shape, bounds));
    shapes
}

/// Whether `shape` keeps of `bounds` exactly what its bounding rectangle keeps:
/// a rectangle, or a rounded rectangle whose arcs pass clear of `bounds`.
fn cuts_as_rect(shape: &ClipShape<'_>, bounds: PaintRect) -> bool {
    let clip = match shape {
        ClipShape::Rect(_) => return true,
        ClipShape::Paint(clip) => clip,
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
                .is_none_or(|kept| crate::paint::arcs_clear_of(clip_bounds, radii, kept))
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

/// Device-pixel corner radii; like CSS, radii that would overlap on a side
/// shrink proportionally, and no corner exceeds half the box's short side.
fn device_radii(
    style: &StyleIR,
    bounds: PaintRect,
    scale: super::model::LengthScale,
) -> crate::CornerRadii {
    let radii = style.paint().radii();
    let limit = bounds.width.min(bounds.height) / 2;
    crate::CornerRadii {
        top_left: scale.px(radii.top_left).min(limit),
        top_right: scale.px(radii.top_right).min(limit),
        bottom_right: scale.px(radii.bottom_right).min(limit),
        bottom_left: scale.px(radii.bottom_left).min(limit),
    }
    .fitted(bounds.width, bounds.height)
}

fn border_nodes(
    style: &StyleIR,
    bounds: PaintRect,
    stacking: StackingMetadata,
    scale: super::model::LengthScale,
    ascii_lines: bool,
    line_styles: [crate::BorderLineStyle; 4],
) -> Vec<PaintNode> {
    let color = style.paint().border().color();
    let widths = style.paint().border().widths();
    let radii = device_radii(style, bounds, scale);
    let uniform = widths.top == widths.right
        && widths.top == widths.bottom
        && widths.top == widths.left
        && widths.top != 0
        && line_styles.iter().all(|line| *line == line_styles[0]);
    // Straight edge rects clipped to a rounded mask leave gaps at the corners;
    // a uniform rounded border is one ring that follows the curve.
    if !radii.is_zero() && uniform && color.alpha != 0 {
        let mut ring = crate::RoundedRect::new(bounds, 0, color)
            .with_radii(radii)
            .with_stroke(scale.px(widths.top))
            .with_line_style(line_styles[0]);
        if ascii_lines {
            ring = ring.with_ascii_lines();
        }
        return vec![PaintNode::RoundedRect(ring).with_stacking(stacking)];
    }
    border_rects(style, bounds, scale)
        .into_iter()
        .map(|(side, edge)| {
            let mut rect = crate::Rect::new(edge, color)
                .with_border_edge(side)
                .with_line_style(line_styles[edge_index(side)]);
            if ascii_lines {
                rect = rect.with_ascii_lines();
            }
            PaintNode::Rect(rect).with_stacking(stacking)
        })
        .collect()
}

const fn edge_index(edge: crate::BorderEdge) -> usize {
    match edge {
        crate::BorderEdge::Top => 0,
        crate::BorderEdge::Right => 1,
        crate::BorderEdge::Bottom => 2,
        crate::BorderEdge::Left => 3,
    }
}

/// Whole cells of `px` logical pixels on an axis whose cells are `unit` pixels (D-05):
/// rounded half-up in magnitude, and a non-zero length is never less than one cell.
fn cells_of(px: i64, unit: u32) -> i32 {
    if px == 0 {
        return 0;
    }
    let unit = i64::from(unit.max(1));
    let magnitude = ((2 * px.abs() + unit) / (2 * unit)).max(1);
    i32::try_from(magnitude * px.signum()).unwrap_or(if px < 0 { i32::MIN } else { i32::MAX })
}

fn line_style_of(word: &str) -> crate::BorderLineStyle {
    match word {
        "dashed" => crate::BorderLineStyle::Dashed,
        "dotted" => crate::BorderLineStyle::Dotted,
        "double" => crate::BorderLineStyle::Double,
        _ => crate::BorderLineStyle::Solid,
    }
}

/// Line styles of the top, right, bottom and left border sides; solid unless retained.
fn border_line_styles(node: &crate::node::RetainedNode) -> [crate::BorderLineStyle; 4] {
    ["top", "right", "bottom", "left"].map(|side| {
        match node.styles.get(format!("border-{side}-style").as_str()) {
            Some(PropertyValue::Text(word)) => line_style_of(word.as_str()),
            _ => crate::BorderLineStyle::Solid,
        }
    })
}

/// The outline of a node in cells: a ring `outline-width` wide that starts `outline-offset`
/// outside the border box, so it never changes layout. Widths and offsets are authored
/// pixels; each axis converts them with its own cell size (D-05). A negative offset draws
/// inside the border box. Colour is `currentcolor` (the text colour) until authored.
fn outline_nodes(
    node: &crate::node::RetainedNode,
    style: &StyleIR,
    bounds: PaintRect,
    stacking: StackingMetadata,
    ascii_lines: bool,
    (cell_width, cell_height): (u32, u32),
) -> Vec<PaintNode> {
    let line = match node.styles.get("outline-style") {
        Some(PropertyValue::Text(word))
            if matches!(word.as_str(), "solid" | "dashed" | "dotted" | "double") =>
        {
            line_style_of(word.as_str())
        }
        _ => return Vec::new(),
    };
    let px = |key| match node.styles.get(key) {
        Some(PropertyValue::Integer(value)) => *value,
        _ => 0,
    };
    let (width_x, width_y) = (
        i64::from(cells_of(px("outline-width"), cell_width)),
        i64::from(cells_of(px("outline-width"), cell_height)),
    );
    if width_x == 0 {
        return Vec::new();
    }
    let color = if node.styles.contains_key("outline-color") {
        super::validation::outline_color(node)
    } else {
        let foreground = style.paint().foreground();
        if foreground.alpha == 0 && foreground.palette.is_none() {
            crate::PaintColor::terminal_default()
        } else {
            foreground
        }
    };
    if color.alpha == 0 && color.palette != Some(crate::PaletteColor::Default) {
        return Vec::new();
    }
    let grow_x = i64::from(cells_of(px("outline-offset"), cell_width)) + width_x;
    let grow_y = i64::from(cells_of(px("outline-offset"), cell_height)) + width_y;
    let left = i64::from(bounds.x) - grow_x;
    let top = i64::from(bounds.y) - grow_y;
    let (Ok(x), Ok(y), Ok(width), Ok(height)) = (
        i32::try_from(left),
        i32::try_from(top),
        u32::try_from(i64::from(bounds.width) + 2 * grow_x),
        u32::try_from(i64::from(bounds.height) + 2 * grow_y),
    ) else {
        return Vec::new();
    };
    let (Ok(width_x), Ok(width_y)) = (u32::try_from(width_x), u32::try_from(width_y)) else {
        return Vec::new();
    };
    edge_rects(
        PaintRect::new(x, y, width, height),
        crate::LayoutInsets { top: width_y, right: width_x, bottom: width_y, left: width_x },
    )
    .into_iter()
    .map(|(side, edge)| {
        let mut rect =
            crate::Rect::new(edge, color).with_border_edge(side).with_line_style(line).as_outline();
        if ascii_lines {
            rect = rect.with_ascii_lines();
        }
        PaintNode::Rect(rect).with_stacking(stacking)
    })
    .collect()
}

pub(super) fn raster_promotion_context(
    context: &RasterPromotionContext,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    text: &mut TextRaster<'_>,
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    let source_orders = context.source_orders();
    raster_group(
        order.entries().iter().filter(|entry| source_orders.contains(&entry.source_order)),
        context.context(),
        bounds,
        order,
        budget,
        Some(text),
    )
}

pub(super) fn effective_context_opacity(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> u8 {
    let mut current = Some(context);
    let mut alpha = u16::from(u8::MAX);
    while let Some(id) = current {
        let Some(context) = order.context(id) else { break };
        alpha = alpha.saturating_mul(u16::from(context.opacity())).saturating_add(127) / 255;
        current = context.parent();
    }
    u8::try_from(alpha).unwrap_or(u8::MAX)
}

pub(super) fn opacity_owner_context(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> crate::PaintContextId {
    let mut owner = context;
    let mut current = Some(context);
    while let Some(id) = current {
        let Some(value) = order.context(id) else { break };
        if value.kind() == crate::PaintStackingContextKind::Opacity {
            owner = id;
        }
        current = value.parent();
    }
    owner
}

fn context_clip(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> Result<Option<crate::CrossPlaneClipChain>, FramePipelineError> {
    context_clip_until(order, context, None)
}

pub(super) fn context_clip_until(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    stop: Option<crate::PaintContextId>,
) -> Result<Option<crate::CrossPlaneClipChain>, FramePipelineError> {
    let mut scopes = Vec::new();
    let mut current = Some(context);
    while let Some(id) = current {
        if stop == Some(id) {
            break;
        }
        let Some(context) = order.context(id) else { break };
        if let Some(scope) = context.scope() {
            scopes.push(scope);
        }
        current = context.parent();
    }
    if scopes.is_empty() {
        return Ok(None);
    }
    let mut chain = crate::CrossPlaneClipChain::new();
    for scope in scopes.into_iter().rev() {
        chain = match scope {
            crate::PaintStackingScope::Clip(rect) => chain.with_rect(rect).map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.message()))
            })?,
            crate::PaintStackingScope::ClipChain(value) => {
                let mut output = chain;
                for clip in value {
                    output = output.with_paint_clip(*clip).map_err(|error| {
                        FramePipelineError::Engine(EngineError::invalid_input(error.message()))
                    })?;
                }
                output
            }
        };
    }
    Ok(Some(chain))
}

/// The visible part of `bounds` when rectangle arithmetic alone decides it,
/// else `None` (the caller then resolves a per-pixel mask).
///
/// That holds when every clip is an untransformed rectangle or a rounded
/// rectangle whose arcs miss what is left of `bounds`. One rounded clip may
/// instead have whole corners inside it: the arc then ends on two edges of the
/// remainder, so its bounding box is unchanged.
fn rectangular_visible_bounds(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    bounds: PaintRect,
    viewport: PaintRect,
) -> Option<Option<PaintRect>> {
    let shapes = scope_shapes(order, context, None);
    let mut visible = intersect_rect(bounds, viewport);
    let mut rounded = Vec::new();
    for shape in &shapes {
        let clip_bounds = match shape {
            ClipShape::Rect(rect) => *rect,
            ClipShape::Paint(clip) => {
                if clip.transform() != crate::PaintTransform::identity()
                    || clip.space() != crate::PaintClipSpace::Local
                {
                    return None;
                }
                match clip.shape() {
                    crate::PaintClipShape::Rect(rect) => rect,
                    crate::PaintClipShape::RoundedRect { bounds, radii } => {
                        rounded.push((bounds, radii));
                        bounds
                    }
                    crate::PaintClipShape::Empty => return Some(None),
                }
            }
        };
        visible = visible.and_then(|rest| intersect_rect(rest, clip_bounds));
    }
    let Some(rest) = visible else { return Some(None) };
    let mut holding_corners = 0;
    for (clip_bounds, radii) in rounded {
        let mut whole = false;
        for square in crate::paint::corner_squares(clip_bounds, radii) {
            match intersect_rect(square, rest) {
                None => {}
                Some(shared) if shared == square => whole = true,
                Some(_) => return None,
            }
        }
        holding_corners += usize::from(whole);
    }
    (holding_corners <= 1).then_some(Some(rest))
}

pub(super) fn context_visible_bounds(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    bounds: PaintRect,
    viewport: PaintRect,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let visible = intersect_rect(bounds, viewport);
    if let Some(visible) = rectangular_visible_bounds(order, context, bounds, viewport) {
        return Ok(visible);
    }
    let Some(scope) = context_clip(order, context)? else { return Ok(visible) };
    let visibility = scope
        .resolve_with_mask(bounds)
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.message())))?;
    Ok(visible
        .and_then(|value| visibility.visible_bounds().and_then(|clip| intersect_rect(value, clip))))
}

/// Border edges in device pixels; one reserved border cell draws one logical
/// pixel at the outer edge.
pub(super) fn border_rects(
    style: &StyleIR,
    bounds: PaintRect,
    scale: super::model::LengthScale,
) -> Vec<(crate::BorderEdge, PaintRect)> {
    let border = style.paint().border();
    let cells = border.widths();
    let widths = crate::LayoutInsets {
        top: scale.px(cells.top),
        right: scale.px(cells.right),
        bottom: scale.px(cells.bottom),
        left: scale.px(cells.left),
    };
    // A border authored in the terminal's own foreground has no RGBA to paint,
    // but cell renderers still draw its lines.
    let drawn =
        border.color().alpha != 0 || border.color().palette == Some(crate::PaletteColor::Default);
    if !drawn {
        return Vec::new();
    }
    edge_rects(bounds, widths)
}

/// The four edge rectangles of `bounds` at `widths`, clamped to the box; empty ones are dropped.
fn edge_rects(
    bounds: PaintRect,
    widths: crate::LayoutInsets,
) -> Vec<(crate::BorderEdge, PaintRect)> {
    if widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0 {
        return Vec::new();
    }
    let right = i32::try_from(bounds.width).ok().and_then(|width| bounds.x.checked_add(width));
    let bottom = i32::try_from(bounds.height).ok().and_then(|height| bounds.y.checked_add(height));
    let Some(right) = right else { return Vec::new() };
    let Some(bottom) = bottom else { return Vec::new() };
    [
        (
            crate::BorderEdge::Top,
            PaintRect::new(bounds.x, bounds.y, bounds.width, widths.top.min(bounds.height)),
        ),
        (
            crate::BorderEdge::Bottom,
            PaintRect::new(
                bounds.x,
                bottom.saturating_sub(i32::try_from(widths.bottom).unwrap_or(i32::MAX)),
                bounds.width,
                widths.bottom.min(bounds.height),
            ),
        ),
        (
            crate::BorderEdge::Left,
            PaintRect::new(bounds.x, bounds.y, widths.left.min(bounds.width), bounds.height),
        ),
        (
            crate::BorderEdge::Right,
            PaintRect::new(
                right.saturating_sub(i32::try_from(widths.right).unwrap_or(i32::MAX)),
                bounds.y,
                widths.right.min(bounds.width),
                bounds.height,
            ),
        ),
    ]
    .into_iter()
    .filter(|(_, edge)| edge.width != 0 && edge.height != 0)
    .collect()
}
