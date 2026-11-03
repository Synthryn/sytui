use super::rich_nodes::RichPaintNodes;
use crate::paint::style_color::resolved_paint_color;
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::PropertyValue;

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

#[expect(
    clippy::too_many_lines,
    reason = "One retained placement keeps its paint order and child contexts atomic."
)]
pub(super) fn build_paint_nodes(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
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
        record.placement.z_index,
        u64::try_from(record.placement.source_order).unwrap_or(u64::MAX),
        false,
    );
    // The shadow paints outside the node's rounded content clip but inside its
    // opacity group, as CSS composites box-shadow with the element. An inset
    // shadow paints over the background and under the border and content.
    let inset = style.paint().shadow_inset();
    let shadow = style.paint().shadow().map(|shadow| {
        PaintNode::Shadow(
            crate::Shadow::new(
                bounds,
                PaintPoint::new(
                    scale.signed_px(shadow.offset_x()),
                    scale.signed_px(shadow.offset_y()),
                ),
                scale.px(shadow.blur_radius()),
                scale.px(shadow.spread()),
                resolved_paint_color(shadow.color()),
            )
            .with_radii(radii)
            .with_inset(inset)
            .with_stacking(stacking),
        )
    });
    let (shadow, inset_shadow) = if inset { (None, shadow) } else { (shadow, None) };
    let mut body = RichPaintNodes::new();
    if let Some(gradient) = style.paint().gradient() {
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
            .with_radial(style.paint().gradient_radial()),
        )
        .with_stacking(stacking);
        body.push(gradient, rich_budget)?;
    } else if style.paint().background().alpha != 0
        || style.paint().background().palette == Some(crate::PaletteColor::Default)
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
    if let Some(inset_shadow) = inset_shadow {
        body.push(inset_shadow, rich_budget)?;
    }
    let ascii_lines = matches!(
        node.styles.get("glyphProfile"),
        Some(PropertyValue::Text(profile)) if profile.as_str() == "ascii"
    );
    for border in border_nodes(style, bounds, stacking, scale, ascii_lines) {
        body.push(border, rich_budget)?;
    }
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
    if let Some(text) = text_for_node(node) {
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
            if super::text::has_display_typography(node) {
                // Cells cannot draw the authored weight, family or size.
                anchor = anchor.with_promotion_reason(RasterPromotionReason::DisplayTypography);
            }
            body.push(anchor, rich_budget)?;
        }
    }
    if let Some(child_indices) = children.get(&record.placement.id) {
        for child_index in child_indices {
            body.extend(
                build_paint_nodes(state, records, children, *child_index, rich_budget)?,
                rich_budget,
            )?;
        }
    }
    if body.nodes.is_empty() && shadow.is_none() {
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
    let body = if let Some(shadow) = shadow {
        let mut outer = RichPaintNodes::new();
        outer.push(shadow, rich_budget)?;
        outer.extend(body, rich_budget)?;
        outer
    } else {
        body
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
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(scope_mask(order, entry.context, Some(root), bounds)?)
            }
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
    if let Some(mask) = scope_mask(order, root, None, bounds)? {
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
fn opacity_path(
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

/// Antialiased coverage of every clip scope from `context` up to `stop`.
fn scope_mask(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    stop: Option<crate::PaintContextId>,
    bounds: PaintRect,
) -> Result<Option<tiny_skia::Mask>, FramePipelineError> {
    let mut shapes = Vec::new();
    let mut current = Some(context);
    while let Some(id) = current {
        if stop == Some(id) {
            break;
        }
        let Some(value) = order.context(id) else { break };
        match value.scope() {
            Some(crate::PaintStackingScope::Clip(rect)) => shapes.push(ClipShape::Rect(rect)),
            Some(crate::PaintStackingScope::ClipChain(chain)) => {
                shapes.extend(chain.clips().iter().map(ClipShape::Paint));
            }
            None => {}
        }
        current = value.parent();
    }
    crate::raster::clip_mask(bounds, shapes)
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
                    PaintNode::Path(path) => {
                        path.fill.is_some_and(|fill| fill.color.alpha != 0)
                            || path
                                .stroke
                                .is_some_and(|stroke| stroke.width > 0 && stroke.color.alpha != 0)
                    }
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
) -> Vec<PaintNode> {
    let color = style.paint().border().color();
    let widths = style.paint().border().widths();
    let radii = device_radii(style, bounds, scale);
    let uniform = widths.top == widths.right
        && widths.top == widths.bottom
        && widths.top == widths.left
        && widths.top != 0;
    // Straight edge rects clipped to a rounded mask leave gaps at the corners;
    // a uniform rounded border is one ring that follows the curve.
    if !radii.is_zero() && uniform && color.alpha != 0 {
        let mut ring = crate::RoundedRect::new(bounds, 0, color)
            .with_radii(radii)
            .with_stroke(scale.px(widths.top));
        if ascii_lines {
            ring = ring.with_ascii_lines();
        }
        return vec![PaintNode::RoundedRect(ring).with_stacking(stacking)];
    }
    border_rects(style, bounds, scale)
        .into_iter()
        .map(|(side, edge)| {
            let mut rect = crate::Rect::new(edge, color).with_border_edge(side);
            if ascii_lines {
                rect = rect.with_ascii_lines();
            }
            PaintNode::Rect(rect).with_stacking(stacking)
        })
        .collect()
}

/// Fingerprint everything a raster group's pixels depend on: its bounds, each
/// painted node and owning context, and every context from those up to the
/// root (clips, transforms, opacity). Equal fingerprints rasterize equally.
pub(super) fn raster_input_key<'a, 'b: 'a>(
    entries: impl Iterator<Item = &'a crate::PaintOrderEntry<'b>>,
    root: crate::PaintContextId,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    text: Option<&TextRaster<'_>>,
) -> u64 {
    use std::fmt::Write as _;
    use std::hash::Hasher as _;

    struct HashWriter(std::collections::hash_map::DefaultHasher);
    impl std::fmt::Write for HashWriter {
        fn write_str(&mut self, text: &str) -> std::fmt::Result {
            self.0.write(text.as_bytes());
            Ok(())
        }
    }
    let mut writer = HashWriter(std::collections::hash_map::DefaultHasher::new());
    let mut contexts = BTreeSet::new();
    contexts.insert(root);
    // Formatting into a hasher cannot fail.
    let _ = write!(writer, "{bounds:?}{root:?}");
    for entry in entries {
        let _ = write!(writer, "{:?}{:?}", entry.context, entry.node);
        if let (PaintNode::NativeTextAnchor(anchor), Some(text)) = (entry.node, text) {
            let _ = write!(writer, "{}", text.fingerprint(anchor));
        }
        contexts.insert(entry.context);
    }
    let mut visited = BTreeSet::new();
    for context in contexts {
        let mut current = Some(context);
        while let Some(id) = current.filter(|id| visited.insert(*id)) {
            let Some(value) = order.context(id) else { break };
            // Only what shapes descendants' pixels; sibling items do not.
            let _ = write!(
                writer,
                "{id:?}{:?}{}{:?}{:?}{:?}{}",
                value.kind(),
                value.opacity(),
                value.transform(),
                value.clip_rect(),
                value.clip_chain(),
                value.is_isolated(),
            );
            current = value.parent();
        }
    }
    writer.0.finish()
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

pub(super) fn context_visible_bounds(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    bounds: PaintRect,
    viewport: PaintRect,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let visible = intersect_rect(bounds, viewport);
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
    if !drawn || (widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0) {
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
