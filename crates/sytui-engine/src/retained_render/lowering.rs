use super::rich_nodes::RichPaintNodes;
use crate::paint::style_color::resolved_paint_color;
use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::model::{PlacementPaint, contains_rect, intersect_rect};
use super::planning::graphics_node_bounds;
use super::validation::end_point;
use crate::style_ir::StyleIR;
use crate::{
    EngineError, FramePipelineError, GradientStop, GraphicsBudget, NativeTextSource, PaintClip,
    PaintClipChain, PaintColor, PaintNode, PaintOrder, PaintPoint, PaintRect, PaintResourceRef,
    RasterPromotionContext, RgbaSurface, StackingMetadata,
};

#[expect(
    clippy::too_many_lines,
    reason = "One retained placement keeps its paint order and child contexts atomic."
)]
pub(super) fn build_paint_nodes(
    nodes: &BTreeMap<NodeId, crate::node::RetainedNode>,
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
    let node = nodes.get(&record.node_id).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::internal(
            "retained graphics paint source disappeared",
        ))
    })?;
    let bounds = record.bounds;
    let content_bounds = record.content_bounds;
    let style = &record.style;
    let stacking = StackingMetadata::new(
        record.placement.z_index,
        u64::try_from(record.placement.source_order).unwrap_or(u64::MAX),
        false,
    );
    let mut body = RichPaintNodes::new();
    if let Some(shadow) = style.paint().shadow() {
        body.push(
            PaintNode::shadow(
                bounds,
                PaintPoint::new(shadow.offset_x(), shadow.offset_y()),
                shadow.blur_radius(),
                shadow.spread(),
                resolved_paint_color(shadow.color()),
            )
            .with_stacking(stacking),
            rich_budget,
        )?;
    }
    if let Some(gradient) = style.paint().gradient() {
        let end = end_point(bounds, "gradient", "graphics paint")?;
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
        let gradient = PaintNode::gradient(
            bounds,
            PaintPoint::new(bounds.x, bounds.y),
            end,
            gradient
                .stops()
                .iter()
                .map(|stop| GradientStop::new(stop.position(), resolved_paint_color(stop.color())))
                .collect(),
        )
        .with_stacking(stacking);
        body.push(gradient, rich_budget)?;
    } else if style.paint().background().alpha != 0 {
        let background = if style.paint().radius() == 0 {
            PaintNode::rect(bounds, style.paint().background())
        } else {
            PaintNode::rounded_rect(bounds, style.paint().radius(), style.paint().background())
        };
        body.push(background.with_stacking(stacking), rich_budget)?;
    }
    for border in border_nodes(style, bounds, stacking) {
        body.push(border, rich_budget)?;
    }
    if let Some(custom) = &node.custom_paint {
        if !contains_rect(content_bounds, custom.bounds()) {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "custom paint bounds exceed the assigned layout bounds",
            )));
        }
        body.push(PaintNode::custom(custom.clone().with_stacking(stacking)), rich_budget)?;
    }
    if let Some(text) = text_for_node(node) {
        if !text.is_empty() && content_bounds.width != 0 && content_bounds.height != 0 {
            let source = native_text_source(node, text)?;
            let resource = PaintResourceRef::native_text(
                node.handle.node().get(),
                node.handle.generation().get(),
            )
            .map_err(|error| FramePipelineError::Graphics(error.into()))?;
            body.push(
                PaintNode::native_text_with_source(resource, content_bounds, source)
                    .with_policy(style.text())
                    .with_stacking(stacking),
                rich_budget,
            )?;
        }
    }
    if let Some(child_indices) = children.get(&record.placement.id) {
        for child_index in child_indices {
            body.extend(
                build_paint_nodes(nodes, records, children, *child_index, rich_budget)?,
                rich_budget,
            )?;
        }
    }
    if body.nodes.is_empty() {
        return Ok(RichPaintNodes::new());
    }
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
    let body = if style.paint().radius() == 0 {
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
        let clip =
            PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, style.paint().radius()))
                .map_err(|error| FramePipelineError::Graphics(error.into()))?;
        body.wrap(
            |nodes| PaintNode::clip_chain(clip, nodes).with_stacking(stacking),
            scratch,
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
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    budget.check_surface(bounds.width, bounds.height).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let mut surface = RgbaSurface::with_origin(bounds.width, bounds.height, bounds.x, bounds.y)
        .map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })?;
    for entry in entries {
        let alpha = relative_context_opacity(order, entry.context, context);
        let Some(entry_bounds) = graphics_node_bounds(entry.node)? else { continue };
        let nested_clip = context_clip_until(order, entry.context, Some(context))?;
        if let Some(nested_clip) = nested_clip {
            budget.check_surface(entry_bounds.width, entry_bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
            let mut local = RgbaSurface::with_origin(
                entry_bounds.width,
                entry_bounds.height,
                entry_bounds.x,
                entry_bounds.y,
            )
            .map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
            })?;
            raster_graphics_entry(&mut local, entry.node, entry_bounds, alpha, rich_budget)?;
            apply_clip(&mut local, &nested_clip, entry_bounds)?;
            blend_surface(&mut surface, &local);
        } else {
            raster_graphics_entry(&mut surface, entry.node, bounds, alpha, rich_budget)?;
        }
    }
    if let Some(scope) = context_clip(order, context)? {
        let visibility = scope.resolve_with_mask(bounds).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.message()))
        })?;
        if visibility.is_empty() {
            return Ok(None);
        }
        if let Some(mask) = visibility.mask() {
            mask.apply(&mut surface).map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.message()))
            })?;
        } else if let Some(visible) = visibility.visible_bounds() {
            clear_outside(&mut surface, visible);
        }
    }
    scale_surface_alpha(&mut surface, effective_context_opacity(order, context));
    if surface.data().iter().all(|byte| *byte == 0) { Ok(None) } else { Ok(Some(surface)) }
}

fn raster_graphics_entry(
    surface: &mut RgbaSurface,
    node: &PaintNode,
    surface_bounds: PaintRect,
    alpha: u8,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<(), FramePipelineError> {
    match node {
        PaintNode::Rect(rect) => {
            crate::raster_solid::fill_rect(surface, rect.bounds, scale_alpha(rect.fill, alpha));
        }
        PaintNode::RoundedRect(rect) => {
            crate::raster_solid::fill_rounded_rect(
                surface,
                rect.bounds,
                rect.radius,
                scale_alpha(rect.fill, alpha),
            );
        }
        PaintNode::Gradient(gradient_node) => {
            raster_gradient_entry(surface, gradient_node, alpha, "direct", rich_budget)?;
        }
        PaintNode::Shadow(shadow) => {
            crate::raster_shadow::raster_shadow(
                surface,
                shadow.bounds,
                shadow.offset,
                shadow.blur_radius,
                shadow.spread,
                scale_alpha(shadow.color, alpha),
                Some(surface_bounds),
            )
            .map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
            })?;
        }
        _ => {}
    }
    Ok(())
}

fn apply_clip(
    surface: &mut RgbaSurface,
    clip: &crate::CrossPlaneClipChain,
    bounds: PaintRect,
) -> Result<(), FramePipelineError> {
    let visibility = clip
        .resolve_with_mask(bounds)
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.message())))?;
    if visibility.is_empty() {
        surface.data_mut().fill(0);
    } else if let Some(mask) = visibility.mask() {
        mask.apply(surface).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.message()))
        })?;
    } else if let Some(visible) = visibility.visible_bounds() {
        clear_outside(surface, visible);
    }
    Ok(())
}

fn blend_surface(destination: &mut RgbaSurface, source: &RgbaSurface) {
    let (destination_x, destination_y) = destination.origin();
    let (source_x, source_y) = source.origin();
    for y in 0..source.height() {
        for x in 0..source.width() {
            let absolute_x = i64::from(source_x) + i64::from(x);
            let absolute_y = i64::from(source_y) + i64::from(y);
            let Ok(destination_x) = u32::try_from(absolute_x - i64::from(destination_x)) else {
                continue;
            };
            let Ok(destination_y) = u32::try_from(absolute_y - i64::from(destination_y)) else {
                continue;
            };
            let Some(source_pixel) = source.pixel(x, y) else { continue };
            let Some(destination_pixel) = destination.pixel_mut(destination_x, destination_y)
            else {
                continue;
            };
            crate::raster_solid::blend_pixel(
                destination_pixel,
                PaintColor::rgba(
                    source_pixel[0],
                    source_pixel[1],
                    source_pixel[2],
                    source_pixel[3],
                ),
            );
        }
    }
}

pub(super) fn context_has_raster_output(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
) -> bool {
    context.source_orders().iter().any(|source_order| {
        order.entries().iter().any(|entry| {
            entry.source_order == *source_order
                && match entry.node {
                    PaintNode::Rect(rect) => rect.fill.alpha != 0,
                    PaintNode::RoundedRect(rect) => rect.fill.alpha != 0,
                    PaintNode::Gradient(gradient) => {
                        gradient.stops.iter().any(|stop| stop.color.alpha != 0)
                    }
                    PaintNode::Shadow(shadow) => shadow.color.alpha != 0,
                    PaintNode::Image(_)
                    | PaintNode::CellSurface(_)
                    | PaintNode::NativeTextAnchor(_)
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

fn border_nodes(style: &StyleIR, bounds: PaintRect, stacking: StackingMetadata) -> Vec<PaintNode> {
    let color = style.paint().border().color();
    border_rects(style, bounds)
        .into_iter()
        .map(|edge| PaintNode::rect(edge, color).with_stacking(stacking))
        .collect()
}

pub(super) fn raster_promotion_context(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    let bounds = context.bounds();
    budget.check_surface(bounds.width, bounds.height).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let mut surface = RgbaSurface::with_origin(bounds.width, bounds.height, bounds.x, bounds.y)
        .map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })?;
    let source_orders = context.source_orders();
    for entry in order.entries() {
        if !source_orders.contains(&entry.source_order) {
            continue;
        }
        let alpha = relative_context_opacity(order, entry.context, context.context());
        match entry.node {
            PaintNode::Rect(rect) => {
                crate::raster_solid::fill_rect(
                    &mut surface,
                    rect.bounds,
                    scale_alpha(rect.fill, alpha),
                );
            }
            PaintNode::RoundedRect(rect) => {
                crate::raster_solid::fill_rounded_rect(
                    &mut surface,
                    rect.bounds,
                    rect.radius,
                    scale_alpha(rect.fill, alpha),
                );
            }
            PaintNode::Gradient(gradient) => {
                raster_gradient_entry(&mut surface, gradient, alpha, "promoted", rich_budget)?;
            }
            PaintNode::Shadow(shadow) => {
                crate::raster_shadow::raster_shadow(
                    &mut surface,
                    shadow.bounds,
                    shadow.offset,
                    shadow.blur_radius,
                    shadow.spread,
                    scale_alpha(shadow.color, alpha),
                    Some(bounds),
                )
                .map_err(|error| {
                    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
                })?;
            }
            PaintNode::Custom(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Image(_)
            | PaintNode::Clip(_)
            | PaintNode::ClipChain(_)
            | PaintNode::Transform(_)
            | PaintNode::OpacityGroup(_) => {}
        }
    }
    if let Some(scope) = context_clip(order, context.context())? {
        let visibility = scope.resolve_with_mask(bounds).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.message()))
        })?;
        if visibility.is_empty() {
            return Ok(None);
        }
        if let Some(mask) = visibility.mask() {
            mask.apply(&mut surface).map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.message()))
            })?;
        } else if let Some(visible) = visibility.visible_bounds() {
            clear_outside(&mut surface, visible);
        }
    }
    scale_surface_alpha(&mut surface, effective_context_opacity(order, context.context()));
    if surface.data().iter().all(|byte| *byte == 0) { Ok(None) } else { Ok(Some(surface)) }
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

fn relative_context_opacity(
    order: &PaintOrder<'_>,
    entry: crate::PaintContextId,
    group: crate::PaintContextId,
) -> u8 {
    if entry == group {
        return u8::MAX;
    }
    let mut current = Some(entry);
    let mut alpha = u16::from(u8::MAX);
    while let Some(id) = current {
        if id == group {
            return u8::try_from(alpha).unwrap_or(u8::MAX);
        }
        let Some(context) = order.context(id) else { return u8::MAX };
        alpha = alpha.saturating_mul(u16::from(context.opacity())).saturating_add(127) / 255;
        current = context.parent();
    }
    u8::MAX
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

fn scale_surface_alpha(surface: &mut RgbaSurface, opacity: u8) {
    if opacity == u8::MAX {
        return;
    }
    for pixel in surface.data_mut().chunks_exact_mut(crate::RGBA_BYTES_PER_PIXEL) {
        let alpha = u16::from(pixel[3]).saturating_mul(u16::from(opacity));
        pixel[3] = u8::try_from((alpha + 127) / 255).unwrap_or(u8::MAX);
    }
}

fn clear_outside(surface: &mut RgbaSurface, visible: PaintRect) {
    let (origin_x, origin_y) = surface.origin();
    let right = i64::from(visible.x) + i64::from(visible.width);
    let bottom = i64::from(visible.y) + i64::from(visible.height);
    for y in 0..surface.height() {
        for x in 0..surface.width() {
            let absolute_x = i64::from(origin_x) + i64::from(x);
            let absolute_y = i64::from(origin_y) + i64::from(y);
            if absolute_x < i64::from(visible.x)
                || absolute_x >= right
                || absolute_y < i64::from(visible.y)
                || absolute_y >= bottom
            {
                if let Some(pixel) = surface.pixel_mut(x, y) {
                    *pixel = [0; crate::RGBA_BYTES_PER_PIXEL];
                }
            }
        }
    }
}

fn scale_alpha(color: PaintColor, opacity: u8) -> PaintColor {
    let alpha = u16::from(color.alpha).saturating_mul(u16::from(opacity));
    PaintColor::rgba(
        color.red,
        color.green,
        color.blue,
        u8::try_from((alpha + 127) / 255).unwrap_or(u8::MAX),
    )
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

pub(super) fn border_rects(style: &StyleIR, bounds: PaintRect) -> Vec<PaintRect> {
    let border = style.paint().border();
    let widths = border.widths();
    if border.color().alpha == 0
        || (widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0)
    {
        return Vec::new();
    }
    let right = i32::try_from(bounds.width).ok().and_then(|width| bounds.x.checked_add(width));
    let bottom = i32::try_from(bounds.height).ok().and_then(|height| bounds.y.checked_add(height));
    let Some(right) = right else { return Vec::new() };
    let Some(bottom) = bottom else { return Vec::new() };
    [
        PaintRect::new(bounds.x, bounds.y, bounds.width, widths.top.min(bounds.height)),
        PaintRect::new(
            bounds.x,
            bottom.saturating_sub(i32::try_from(widths.bottom).unwrap_or(i32::MAX)),
            bounds.width,
            widths.bottom.min(bounds.height),
        ),
        PaintRect::new(bounds.x, bounds.y, widths.left.min(bounds.width), bounds.height),
        PaintRect::new(
            right.saturating_sub(i32::try_from(widths.right).unwrap_or(i32::MAX)),
            bounds.y,
            widths.right.min(bounds.width),
            bounds.height,
        ),
    ]
    .into_iter()
    .filter(|edge| edge.width != 0 && edge.height != 0)
    .collect()
}

fn raster_gradient_entry(
    surface: &mut RgbaSurface,
    node: &crate::Gradient,
    alpha: u8,
    label: &str,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<(), FramePipelineError> {
    let bytes =
        node.stops.len().checked_mul(core::mem::size_of::<GradientStop>()).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "gradient raster scratch size overflowed",
            ))
        })?;
    super::rich_nodes::with_rich_scratch(rich_budget, bytes, || {
        let gradient = crate::raster_gradient::GradientRaster::linear(
            node.start,
            node.end,
            node.stops
                .iter()
                .map(|stop| GradientStop::new(stop.position, scale_alpha(stop.color, alpha))),
        )
        .map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })?;
        let Some(local) = surface.to_local_rect(node.bounds) else {
            return Ok(());
        };
        let coordinate_error = || {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "{label} gradient bounds are outside the raster surface"
            )))
        };
        let clip = crate::RgbaSurfaceRect::new(
            u32::try_from(local.x).map_err(|_| coordinate_error())?,
            u32::try_from(local.y).map_err(|_| coordinate_error())?,
            local.width,
            local.height,
        );
        gradient.rasterize(surface, Some(clip)).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })
    })
}
