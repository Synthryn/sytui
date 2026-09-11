//! Retained-scene lowering for the renderer-neutral graphics artifact.
//!
//! The cell compositor and this module consume the same solved placements.
//! Rich retained paint is kept in `PaintIR`; only the bounded pixel surfaces
//! required by the selected styles are copied into the frame plan.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{NodeId, PropertyValue};

use crate::style_ir::{
    OpacityIntent, StyleBorder, StyleGradient, StyleGradientStop, StyleIR, StyleLayout, StylePaint,
    StyleShadow,
};
use crate::{
    EngineError, EngineState, FramePipelineError, GradientStop, GraphicsBudget,
    GraphicsFramePlacement, GraphicsFramePlan, GraphicsFrameResource, LayoutAxis, LayoutInsets,
    LayoutLength, LayoutOverflow, LayoutResult, NativeTextPolicy, NativeTextSource, PaintClip,
    PaintClipChain, PaintColor, PaintNode, PaintOrder, PaintPoint, PaintRect, PaintResourceRef,
    PaintStackingContext, PixelGeometry, RasterPromotionContext, RasterPromotionProfile,
    RgbaSurface, StackingMetadata,
};

const STYLE_DIRECTION: &str = "direction";
const STYLE_WIDTH: &str = "width";
const STYLE_HEIGHT: &str = "height";
const STYLE_GAP: &str = "gap";
const STYLE_PADDING: &str = "padding";
const STYLE_PADDING_TOP: &str = "paddingTop";
const STYLE_PADDING_RIGHT: &str = "paddingRight";
const STYLE_PADDING_BOTTOM: &str = "paddingBottom";
const STYLE_PADDING_LEFT: &str = "paddingLeft";
const STYLE_PADDING_TOP_CLASS: &str = "padding-top";
const STYLE_PADDING_RIGHT_CLASS: &str = "padding-right";
const STYLE_PADDING_BOTTOM_CLASS: &str = "padding-bottom";
const STYLE_PADDING_LEFT_CLASS: &str = "padding-left";
const STYLE_BORDER_WIDTH: &str = "borderWidth";
const STYLE_BORDER_TOP_WIDTH: &str = "borderTopWidth";
const STYLE_BORDER_RIGHT_WIDTH: &str = "borderRightWidth";
const STYLE_BORDER_BOTTOM_WIDTH: &str = "borderBottomWidth";
const STYLE_BORDER_LEFT_WIDTH: &str = "borderLeftWidth";
const STYLE_BORDER_WIDTH_CLASS: &str = "border-width";
const STYLE_BORDER_TOP_WIDTH_CLASS: &str = "border-top-width";
const STYLE_BORDER_RIGHT_WIDTH_CLASS: &str = "border-right-width";
const STYLE_BORDER_BOTTOM_WIDTH_CLASS: &str = "border-bottom-width";
const STYLE_BORDER_LEFT_WIDTH_CLASS: &str = "border-left-width";
const STYLE_OVERFLOW: &str = "overflow";
const STYLE_RADIUS: &str = "radius";
const STYLE_OPACITY: &str = "opacity";
const STYLE_SHADOW: &str = "shadow";
const STYLE_GRADIENT: &str = "gradient";
const STYLE_TEXT_POLICY: &str = "textPolicy";

/// Build a graphics artifact under an explicit renderer-neutral budget.
#[expect(
    clippy::too_many_lines,
    reason = "Retained graphics admission keeps style, paint, raster, and placement order atomic."
)]
pub(crate) fn derive_graphics_plan_with_budget(
    state: &EngineState,
    layout: &LayoutResult,
    geometry: &PixelGeometry,
    previous: Option<&GraphicsFramePlan>,
    profile: RasterPromotionProfile,
    revision: u64,
    budget: GraphicsBudget,
) -> Result<GraphicsFramePlan, FramePipelineError> {
    budget.validate().map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    geometry.require_layout(layout).map_err(|error| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "graphics geometry does not match the retained layout: {error}"
        )))
    })?;

    let mut records = Vec::new();
    for placement in &layout.placements {
        let Some(pixel_placement) = geometry.placements().get(placement.source_order) else {
            return Err(FramePipelineError::Engine(EngineError::internal(
                "graphics geometry placement disappeared during retained frame build",
            )));
        };
        let Some(source_id) = placement.paint_source_id() else { continue };
        let Ok(node_id) = NodeId::new(source_id) else {
            continue;
        };
        let Some(node) = state.nodes.get(&node_id) else {
            continue;
        };
        let content_bounds = paint_rect(pixel_placement.content_rect().device());
        let bounds = paint_rect(pixel_placement.rect().device());
        if bounds.width == 0 || bounds.height == 0 {
            continue;
        }
        let Some(clip) = pixel_placement.clipped_rect().map(|value| paint_rect(value.device()))
        else {
            continue;
        };
        let style = computed_style(node, placement)?;
        let clip = style_clip(&style, bounds, clip)?;
        records.push(PlacementPaint {
            placement: *placement,
            node_id,
            style,
            bounds,
            content_bounds,
            clip,
        });
    }
    let normal_ids = records
        .iter()
        .filter(|record| !record.placement.is_overlay)
        .map(|record| record.placement.id)
        .collect::<BTreeSet<_>>();
    let mut children = BTreeMap::<u64, Vec<usize>>::new();
    for (index, record) in records.iter().enumerate() {
        if record.placement.is_overlay {
            continue;
        }
        if let Some(owner_id) = record.placement.owner_id {
            if normal_ids.contains(&owner_id) {
                children.entry(owner_id).or_default().push(index);
            }
        }
    }
    let mut paint_nodes = Vec::new();
    for (index, record) in records.iter().enumerate() {
        let is_child =
            record.placement.owner_id.is_some_and(|owner_id| normal_ids.contains(&owner_id));
        if !is_child || record.placement.is_overlay {
            paint_nodes.extend(build_paint_nodes(&state.nodes, &records, &children, index)?);
        }
    }

    let paint = crate::PaintIR::from_nodes(paint_nodes)
        .map_err(|error| FramePipelineError::Graphics(error.into()))?;
    let promotion = paint.plan_raster_promotions_with_profile(profile).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::promotion(&error))
    })?;
    let order = paint.analyze_stacking().map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::invalid(error.to_string()))
    })?;
    let promoted_source_orders = promotion
        .promotions()
        .iter()
        .flat_map(|context| context.source_orders().iter().copied())
        .collect::<BTreeSet<_>>();
    let direct_graphics = if profile.raster.is_supported() {
        let mut groups = BTreeMap::new();
        for entry in order.entries().iter().copied().filter(|entry| {
            direct_graphics_required(*entry, &order)
                && !promoted_source_orders.contains(&entry.source_order)
        }) {
            let owner = opacity_owner_context(&order, entry.context);
            let (z_index, order_hint) =
                order.context(owner).map_or((entry.z_index, entry.order), |context| {
                    (context.z_index(), context.order())
                });
            groups.entry((owner, z_index, order_hint)).or_insert_with(Vec::new).push(entry);
        }
        let mut direct_groups = Vec::new();
        for ((context, z_index, _), entries) in groups {
            let Some(bounds) = direct_group_bounds(&entries)? else { continue };
            direct_groups.push(DirectRasterGroup {
                context,
                z_index,
                source_order: entries.iter().map(|entry| entry.source_order).min().unwrap_or(0),
                bounds,
                entries,
            });
        }
        direct_groups
    } else {
        Vec::new()
    };
    if profile.raster.is_supported() {
        preflight_raster_work(&promotion, &order, &direct_graphics, budget)?;
    }
    let mut raster_items = Vec::new();
    if profile.raster.is_supported() {
        for context in promotion.promotions() {
            // A context is atomic at the graphics boundary.  If any native
            // text in its source span fell back, retaining only the graphical
            // subset would reorder or hide the exact cell fallback.
            if context.source_orders().iter().any(|source_order| {
                promotion
                    .fallbacks()
                    .iter()
                    .any(|fallback| fallback.source_order() == *source_order)
            }) {
                continue;
            }
            if !context_has_raster_output(context, &order) {
                continue;
            }
            let Some(surface) = raster_promotion_context(context, &order, budget)? else {
                continue;
            };
            let z_index = order.context(context.context()).map_or(0, PaintStackingContext::z_index);
            let visible = context_visible_bounds(
                &order,
                context.context(),
                surface.absolute_bounds(),
                paint_rect(geometry.device_bounds()),
            )?;
            raster_items.push(RasterizedContext {
                source_order: context.source_order(),
                z_index,
                visible,
                surface,
            });
        }
        for group in direct_graphics {
            let Some(surface) =
                raster_graphics_group(&group.entries, group.context, group.bounds, &order, budget)?
            else {
                continue;
            };
            let bounds = surface.absolute_bounds();
            let visible = context_visible_bounds(
                &order,
                group.context,
                bounds,
                paint_rect(geometry.device_bounds()),
            )?;
            raster_items.push(RasterizedContext {
                source_order: group.source_order,
                z_index: group.z_index,
                visible,
                surface,
            });
        }
    }
    raster_items.sort_by_key(|item| item.source_order);

    let mut plan = GraphicsFramePlan::for_geometry_with_paint_profile_and_budget(
        geometry, paint, profile, budget,
    )
    .map_err(FramePipelineError::Graphics)?
    .with_revision(revision);

    for item in raster_items {
        let bounds = item.surface.absolute_bounds();
        let resource_id = u64::try_from(item.source_order)
            .ok()
            .and_then(|value| value.checked_add(1))
            .unwrap_or(u64::MAX);
        let generation = resource_generation(&item.surface);
        let reference = PaintResourceRef::image(resource_id, generation)
            .map_err(|error| FramePipelineError::Graphics(error.into()))?;
        plan.push_resource(
            GraphicsFrameResource::from_surface_owned_with_budget(reference, item.surface, budget)
                .map_err(FramePipelineError::Graphics)?,
        )
        .map_err(FramePipelineError::Graphics)?;
        let visible = item.visible;
        let crop = visible.and_then(|value| source_crop(bounds, value));
        let placement = GraphicsFramePlacement::new(resource_id, reference, bounds)
            .with_visible_destination(visible)
            .with_z_index(item.z_index)
            .with_source_order(item.source_order);
        let placement = match crop {
            Some(crop) => placement.with_crop(crop),
            None => placement,
        };
        plan.push_placement(placement).map_err(FramePipelineError::Graphics)?;
    }

    let scene_damage = crate::plan_cross_plane_damage(
        previous.and_then(GraphicsFramePlan::paint),
        plan.paint(),
    )
    .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.message())))?;
    let mut damage = damage_regions(previous, &plan);
    let viewport = paint_rect(geometry.device_bounds());
    let placement_bounds = placement_damage_bounds(previous, &plan);
    for category in [
        scene_damage.raster(),
        scene_damage.effect_outset(),
        scene_damage.placement(),
        scene_damage.cleanup(),
    ] {
        damage.extend(category.regions().iter().filter_map(|region| {
            let region = intersect_rect(*region, viewport)?;
            match placement_bounds {
                Some(bounds) => intersect_rect(region, bounds),
                None => Some(region),
            }
        }));
    }
    let damage = coalesce_damage(damage);
    plan.set_damage(damage).map_err(FramePipelineError::Graphics)?;
    plan = plan.with_damage_plan(scene_damage);
    plan.validate().map_err(FramePipelineError::Graphics)?;
    Ok(plan)
}

#[derive(Clone, Debug)]
struct PlacementPaint {
    placement: crate::LayoutPlacement,
    node_id: NodeId,
    style: StyleIR,
    bounds: PaintRect,
    content_bounds: PaintRect,
    clip: Option<PaintRect>,
}

#[expect(
    clippy::too_many_lines,
    reason = "One retained placement keeps its paint order and child contexts atomic."
)]
fn build_paint_nodes(
    nodes: &BTreeMap<NodeId, crate::node::RetainedNode>,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
) -> Result<Vec<PaintNode>, FramePipelineError> {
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
    let mut body = Vec::new();
    if let Some(shadow) = style.paint().shadow() {
        body.push(
            PaintNode::shadow(
                bounds,
                shadow.offset(),
                shadow.blur_radius(),
                shadow.spread(),
                shadow.color(),
            )
            .with_stacking(stacking),
        );
    }
    if let Some(gradient) = style.paint().gradient() {
        let end = end_point(bounds, "gradient", "graphics paint")?;
        let gradient = PaintNode::gradient(
            bounds,
            PaintPoint::new(bounds.x, bounds.y),
            end,
            gradient
                .stops()
                .iter()
                .map(|stop| GradientStop::new(stop.position(), stop.color()))
                .collect(),
        )
        .with_stacking(stacking);
        body.push(gradient);
    } else if style.paint().background().alpha != 0 {
        let background = if style.paint().radius() == 0 {
            PaintNode::rect(bounds, style.paint().background())
        } else {
            PaintNode::rounded_rect(bounds, style.paint().radius(), style.paint().background())
        };
        body.push(background.with_stacking(stacking));
    }
    body.extend(border_nodes(style, bounds, stacking));
    if let Some(custom) = &node.custom_paint {
        if !contains_rect(content_bounds, custom.bounds()) {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "custom paint bounds exceed the assigned layout bounds",
            )));
        }
        body.push(PaintNode::custom(custom.clone().with_stacking(stacking)));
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
            );
        }
    }
    if let Some(child_indices) = children.get(&record.placement.id) {
        for child_index in child_indices {
            body.extend(build_paint_nodes(nodes, records, children, *child_index)?);
        }
    }
    if body.is_empty() {
        return Ok(Vec::new());
    }
    let body = if style.paint().opacity().value() == u8::MAX {
        body
    } else {
        vec![
            PaintNode::opacity_group(bounds, style.paint().opacity().value(), body)
                .with_stacking(stacking),
        ]
    };
    let body = if style.paint().radius() == 0 {
        body
    } else {
        let clip =
            PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, style.paint().radius()))
                .map_err(|error| FramePipelineError::Graphics(error.into()))?;
        vec![PaintNode::clip_chain(clip, body).with_stacking(stacking)]
    };
    if let Some(clip) = record.clip {
        Ok(vec![PaintNode::clip(clip, body).with_stacking(stacking)])
    } else {
        Ok(body)
    }
}

struct RasterizedContext {
    source_order: usize,
    z_index: i32,
    visible: Option<PaintRect>,
    surface: RgbaSurface,
}

struct DirectRasterGroup<'a> {
    context: crate::PaintContextId,
    z_index: i32,
    source_order: usize,
    bounds: PaintRect,
    entries: Vec<crate::PaintOrderEntry<'a>>,
}

fn direct_group_bounds(
    entries: &[crate::PaintOrderEntry<'_>],
) -> Result<Option<PaintRect>, FramePipelineError> {
    entries
        .iter()
        .try_fold(None, |bounds, entry| Ok(union_rect(bounds, graphics_node_bounds(entry.node)?)))
}

#[expect(
    clippy::too_many_lines,
    reason = "One preflight pass accounts all retained raster surfaces before allocation."
)]
fn preflight_raster_work(
    promotion: &crate::RasterPromotionPlan,
    order: &PaintOrder<'_>,
    direct_groups: &[DirectRasterGroup<'_>],
    budget: GraphicsBudget,
) -> Result<(), FramePipelineError> {
    let promoted = promotion
        .promotions()
        .iter()
        .filter(|context| promotion_context_admitted(context, promotion, order))
        .collect::<Vec<_>>();
    let count = promoted.len().checked_add(direct_groups.len()).ok_or_else(|| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
            crate::GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            },
        ))
    })?;
    budget.check_resources(count).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    budget.check_placements(count).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let mut pixels = 0_usize;
    let mut bytes = 0_usize;
    let mut work = 0_usize;
    let mut scratch_surfaces = 0_usize;
    for context in promoted {
        let bounds = context.bounds();
        let context_pixels =
            budget.check_dimensions(bounds.width, bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
        pixels =
            checked_graphics_add(pixels, context_pixels, crate::GraphicsBudgetArithmetic::Pixels)?;
        bytes = checked_graphics_add(
            bytes,
            context_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                    },
                ))
            })?,
            crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
        )?;
        work = checked_graphics_add(
            work,
            context_pixels.checked_mul(context.source_orders().len().max(1)).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::Count,
                    },
                ))
            })?,
            crate::GraphicsBudgetArithmetic::Count,
        )?;
    }
    for group in direct_groups {
        let bounds = group.bounds;
        let entry_pixels =
            budget.check_dimensions(bounds.width, bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
        pixels =
            checked_graphics_add(pixels, entry_pixels, crate::GraphicsBudgetArithmetic::Pixels)?;
        bytes = checked_graphics_add(
            bytes,
            entry_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                    },
                ))
            })?,
            crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
        )?;
        work = checked_graphics_add(
            work,
            entry_pixels.checked_mul(group.entries.len().max(1)).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::Count,
                    },
                ))
            })?,
            crate::GraphicsBudgetArithmetic::Count,
        )?;
        for entry in &group.entries {
            if context_clip_until(order, entry.context, Some(group.context))?.is_none() {
                continue;
            }
            let Some(bounds) = graphics_node_bounds(entry.node)? else { continue };
            let scratch_pixels =
                budget.check_dimensions(bounds.width, bounds.height).map_err(|error| {
                    FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
                })?;
            scratch_surfaces =
                checked_graphics_add(scratch_surfaces, 1, crate::GraphicsBudgetArithmetic::Count)?;
            pixels = checked_graphics_add(
                pixels,
                scratch_pixels,
                crate::GraphicsBudgetArithmetic::Pixels,
            )?;
            bytes = checked_graphics_add(
                bytes,
                scratch_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                    FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                        crate::GraphicsBudgetError::ArithmeticOverflow {
                            operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                        },
                    ))
                })?,
                crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
            )?;
            work =
                checked_graphics_add(work, scratch_pixels, crate::GraphicsBudgetArithmetic::Count)?;
        }
    }
    let total_surfaces =
        checked_graphics_add(count, scratch_surfaces, crate::GraphicsBudgetArithmetic::Count)?;
    budget.check_surfaces(total_surfaces).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    budget.check_decoded_bytes(bytes).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    budget.check_pixels(pixels).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    if pixels > crate::MAX_RASTER_PROMOTION_PIXELS {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "retained raster pixel count exceeds the promotion bound",
        )));
    }
    if bytes > crate::MAX_RASTER_PROMOTION_BYTES {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "retained raster byte count exceeds the promotion bound",
        )));
    }
    if work > crate::MAX_RASTER_PROMOTION_WORK {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "retained raster work exceeds the promotion bound",
        )));
    }
    Ok(())
}

fn checked_graphics_add(
    left: usize,
    right: usize,
    operation: crate::GraphicsBudgetArithmetic,
) -> Result<usize, FramePipelineError> {
    left.checked_add(right).ok_or_else(|| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
            crate::GraphicsBudgetError::ArithmeticOverflow { operation },
        ))
    })
}

fn promotion_context_admitted(
    context: &RasterPromotionContext,
    promotion: &crate::RasterPromotionPlan,
    order: &PaintOrder<'_>,
) -> bool {
    !context.source_orders().iter().any(|source_order| {
        promotion.fallbacks().iter().any(|fallback| fallback.source_order() == *source_order)
    }) && context_has_raster_output(context, order)
}

fn graphics_node_bounds(node: &PaintNode) -> Result<Option<PaintRect>, FramePipelineError> {
    match node {
        PaintNode::Shadow(shadow) => crate::raster_shadow::shadow_effect_bounds(
            shadow.bounds,
            shadow.offset,
            shadow.blur_radius,
            shadow.spread,
        )
        .map(Some)
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))),
        PaintNode::Rect(rect) => Ok(Some(rect.bounds)),
        PaintNode::RoundedRect(rect) => Ok(Some(rect.bounds)),
        PaintNode::Gradient(gradient) => Ok(Some(gradient.bounds)),
        PaintNode::Image(_)
        | PaintNode::CellSurface(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_)
        | PaintNode::Custom(_) => Ok(None),
    }
}

fn direct_graphics_required(entry: crate::PaintOrderEntry<'_>, order: &PaintOrder<'_>) -> bool {
    match entry.node {
        PaintNode::Rect(rect) => {
            rect.fill.alpha != u8::MAX || effective_context_opacity(order, entry.context) != u8::MAX
        }
        PaintNode::RoundedRect(rect) => rect.radius != 0,
        PaintNode::Gradient(_) | PaintNode::Shadow(_) => true,
        _ => false,
    }
}

fn raster_graphics_group(
    entries: &[crate::PaintOrderEntry<'_>],
    context: crate::PaintContextId,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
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
            raster_graphics_entry(&mut local, entry.node, entry_bounds, alpha)?;
            apply_clip(&mut local, &nested_clip, entry_bounds)?;
            blend_surface(&mut surface, &local);
        } else {
            raster_graphics_entry(&mut surface, entry.node, bounds, alpha)?;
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
            let gradient = crate::raster_gradient::GradientRaster::linear(
                gradient_node.start,
                gradient_node.end,
                gradient_node
                    .stops
                    .iter()
                    .map(|stop| GradientStop::new(stop.position, scale_alpha(stop.color, alpha))),
            )
            .map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
            })?;
            let Some(local) = surface.to_local_rect(gradient_node.bounds) else { return Ok(()) };
            let clip = crate::RgbaSurfaceRect::new(
                u32::try_from(local.x).map_err(|_| {
                    FramePipelineError::Engine(EngineError::invalid_input(
                        "direct gradient bounds are outside the raster surface",
                    ))
                })?,
                u32::try_from(local.y).map_err(|_| {
                    FramePipelineError::Engine(EngineError::invalid_input(
                        "direct gradient bounds are outside the raster surface",
                    ))
                })?,
                local.width,
                local.height,
            );
            gradient.rasterize(surface, Some(clip)).map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
            })?;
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

fn context_has_raster_output(context: &RasterPromotionContext, order: &PaintOrder<'_>) -> bool {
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

fn computed_style(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
) -> Result<StyleIR, FramePipelineError> {
    let layout = StyleLayout::try_new(
        style_axis(node, STYLE_DIRECTION)?,
        style_length(node, STYLE_WIDTH)?,
        style_length(node, STYLE_HEIGHT)?,
        style_u32(node, STYLE_GAP)?,
        LayoutInsets {
            top: style_padding_edge(node, STYLE_PADDING_TOP_CLASS, STYLE_PADDING_TOP)?,
            right: style_padding_edge(node, STYLE_PADDING_RIGHT_CLASS, STYLE_PADDING_RIGHT)?,
            bottom: style_padding_edge(node, STYLE_PADDING_BOTTOM_CLASS, STYLE_PADDING_BOTTOM)?,
            left: style_padding_edge(node, STYLE_PADDING_LEFT_CLASS, STYLE_PADDING_LEFT)?,
        },
    )
    .map_err(style_error)?;
    let background = style_color(node, "background")?;
    let foreground = style_color(node, "foreground")?;
    let border_widths = LayoutInsets {
        top: style_border_edge(node, STYLE_BORDER_TOP_WIDTH_CLASS, STYLE_BORDER_TOP_WIDTH)?,
        right: style_border_edge(node, STYLE_BORDER_RIGHT_WIDTH_CLASS, STYLE_BORDER_RIGHT_WIDTH)?,
        bottom: style_border_edge(
            node,
            STYLE_BORDER_BOTTOM_WIDTH_CLASS,
            STYLE_BORDER_BOTTOM_WIDTH,
        )?,
        left: style_border_edge(node, STYLE_BORDER_LEFT_WIDTH_CLASS, STYLE_BORDER_LEFT_WIDTH)?,
    };
    let border =
        StyleBorder::try_new(border_widths, style_color(node, "border")?).map_err(style_error)?;
    let gradient = style_gradient(node, placement)?;
    let shadow = style_shadow(node)?;
    let opacity = match node.styles.get(STYLE_OPACITY) {
        None => OpacityIntent::default(),
        Some(PropertyValue::Integer(value)) => {
            let value = u8::try_from(*value).map_err(|_| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "style opacity must be an integer from 0 through 255",
                ))
            })?;
            OpacityIntent::alpha(value)
        }
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "style opacity must be an integer from 0 through 255",
            )));
        }
    };
    let paint = StylePaint::try_new(
        foreground,
        background,
        border,
        style_u32(node, STYLE_RADIUS)?,
        gradient,
        shadow,
        opacity,
    )
    .map_err(style_error)?;
    let overflow = match node.styles.get(STYLE_OVERFLOW) {
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "clip" => LayoutOverflow::Clip,
            "hidden" => LayoutOverflow::Hidden,
            "scroll" => LayoutOverflow::Scroll,
            "visible" => LayoutOverflow::Visible,
            _ => return Err(invalid_style(STYLE_OVERFLOW, "clip, hidden, scroll, or visible")),
        },
        None => LayoutOverflow::Visible,
        Some(_) => return Err(invalid_style(STYLE_OVERFLOW, "clip, hidden, scroll, or visible")),
    };
    StyleIR::try_new(
        layout,
        paint,
        overflow,
        StackingMetadata::new(
            placement.z_index,
            u64::try_from(placement.source_order).unwrap_or(u64::MAX),
            false,
        ),
        style_text_policy(node)?,
    )
    .map_err(style_error)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Style construction errors are consumed by Result::map_err."
)]
fn style_error(error: crate::style_ir::StyleError) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(error.message()))
}

fn invalid_style(key: &str, expected: &str) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(format!(
        "style {key} must be {expected}"
    )))
}

fn style_clip(
    style: &StyleIR,
    bounds: PaintRect,
    clip: PaintRect,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let output_bounds = if let Some(shadow) = style.paint().shadow() {
        crate::raster_shadow::shadow_effect_bounds(
            bounds,
            shadow.offset(),
            shadow.blur_radius(),
            shadow.spread(),
        )
        .map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })?
    } else {
        bounds
    };
    if contains_rect(clip, output_bounds) { Ok(None) } else { Ok(Some(clip)) }
}

fn style_axis(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<LayoutAxis, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(LayoutAxis::Row),
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "column" => Ok(LayoutAxis::Column),
            "row" => Ok(LayoutAxis::Row),
            _ => Err(invalid_style(key, "row or column")),
        },
        Some(_) => Err(invalid_style(key, "row or column")),
    }
}

fn style_length(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<LayoutLength, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(LayoutLength::auto()),
        Some(PropertyValue::Integer(value)) => u32::try_from(*value)
            .map(LayoutLength::fixed)
            .map_err(|_| invalid_style(key, "a non-negative integer or a length token")),
        Some(PropertyValue::Text(value)) => {
            let value = value.as_str();
            if value == "auto" {
                return Ok(LayoutLength::auto());
            }
            let (kind, raw) = value
                .split_once(':')
                .ok_or_else(|| invalid_style(key, "auto or kind:value length"))?;
            let value =
                raw.parse::<u32>().map_err(|_| invalid_style(key, "auto or kind:value length"))?;
            match kind {
                "cells" => Ok(LayoutLength::fixed(value)),
                "percent" => Ok(LayoutLength::percent(value)),
                "fraction" => Ok(LayoutLength::flex(value, 1)),
                _ => Err(invalid_style(key, "auto or kind:value length")),
            }
        }
        Some(_) => Err(invalid_style(key, "a non-negative integer or a length token")),
    }
}

fn style_u32(node: &crate::node::RetainedNode, key: &str) -> Result<u32, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(key, "a non-negative integer"))
        }
        Some(_) => Err(invalid_style(key, "a non-negative integer")),
    }
}

fn style_padding_edge(
    node: &crate::node::RetainedNode,
    class_key: &str,
    native_key: &str,
) -> Result<u32, FramePipelineError> {
    let value = node
        .inline_styles
        .get(native_key)
        .or_else(|| node.inline_styles.get(class_key))
        .or_else(|| node.inline_styles.get(STYLE_PADDING))
        .or_else(|| node.class_styles.get(class_key))
        .or_else(|| node.class_styles.get(native_key))
        .or_else(|| node.class_styles.get(STYLE_PADDING))
        .or_else(|| node.styles.get(native_key))
        .or_else(|| node.styles.get(class_key))
        .or_else(|| node.styles.get(STYLE_PADDING));
    match value {
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(class_key, "a non-negative integer"))
        }
        Some(_) => Err(invalid_style(class_key, "a non-negative integer")),
    }
}

fn style_border_edge(
    node: &crate::node::RetainedNode,
    class_key: &str,
    native_key: &str,
) -> Result<u32, FramePipelineError> {
    let value = node
        .inline_styles
        .get(native_key)
        .or_else(|| node.inline_styles.get(class_key))
        .or_else(|| node.inline_styles.get(STYLE_BORDER_WIDTH))
        .or_else(|| node.inline_styles.get(STYLE_BORDER_WIDTH_CLASS))
        .or_else(|| node.class_styles.get(class_key))
        .or_else(|| node.class_styles.get(native_key))
        .or_else(|| node.class_styles.get(STYLE_BORDER_WIDTH))
        .or_else(|| node.class_styles.get(STYLE_BORDER_WIDTH_CLASS))
        .or_else(|| node.styles.get(native_key))
        .or_else(|| node.styles.get(class_key))
        .or_else(|| node.styles.get(STYLE_BORDER_WIDTH))
        .or_else(|| node.styles.get(STYLE_BORDER_WIDTH_CLASS));
    match value {
        None if node.styles.contains_key("border") => Ok(1),
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(class_key, "a non-negative integer"))
        }
        Some(_) => Err(invalid_style(class_key, "a non-negative integer")),
    }
}

fn style_color(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<PaintColor, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(PaintColor::default()),
        Some(PropertyValue::Text(value)) => {
            parse_color(value.as_str()).ok_or_else(|| invalid_style(key, "a supported color token"))
        }
        Some(_) => Err(invalid_style(key, "a supported color token")),
    }
}

fn parse_color(value: &str) -> Option<PaintColor> {
    let value = value.trim().to_ascii_lowercase();
    if let Some(hex) = value
        .strip_prefix("truecolor:")
        .or_else(|| value.strip_prefix("truecolor-"))
        .or_else(|| value.strip_prefix("rgb:"))
        .or_else(|| value.strip_prefix("rgb-"))
    {
        return parse_hex_color(hex);
    }
    if let Some(index) = value
        .strip_prefix("ansi256:")
        .or_else(|| value.strip_prefix("ansi256-"))
        .and_then(|value| value.parse::<u8>().ok())
    {
        let (red, green, blue) = ansi256_rgb(index);
        return Some(PaintColor::rgb(red, green, blue));
    }
    if let Some(name) = value.strip_prefix("ansi16:").or_else(|| value.strip_prefix("ansi16-")) {
        return parse_color(name);
    }
    let color = match value.as_str() {
        "default" | "inherit" | "transparent" => return Some(PaintColor::default()),
        "black" => (0, 0, 0),
        "red" => (205, 49, 49),
        "green" => (13, 188, 121),
        "yellow" => (229, 229, 16),
        "blue" => (36, 114, 200),
        "magenta" | "purple" => (188, 63, 188),
        "cyan" => (17, 168, 205),
        "white" => (229, 229, 229),
        "bright-black" | "gray" | "grey" => (102, 102, 102),
        "bright-red" => (241, 76, 76),
        "bright-green" => (35, 209, 139),
        "bright-yellow" => (255, 255, 85),
        "bright-blue" => (59, 142, 234),
        "bright-magenta" => (214, 112, 214),
        "bright-cyan" => (41, 184, 219),
        "bright-white" => (255, 255, 255),
        _ => return parse_hex_color(&value),
    };
    Some(PaintColor::rgb(color.0, color.1, color.2))
}

fn ansi256_rgb(index: u8) -> (u8, u8, u8) {
    const ANSI16: [(u8, u8, u8); 16] = [
        (0, 0, 0),
        (205, 49, 49),
        (13, 188, 121),
        (229, 229, 16),
        (36, 114, 200),
        (188, 63, 188),
        (17, 168, 205),
        (229, 229, 229),
        (102, 102, 102),
        (241, 76, 76),
        (35, 209, 139),
        (255, 255, 85),
        (59, 142, 234),
        (214, 112, 214),
        (41, 184, 219),
        (255, 255, 255),
    ];
    if let Some(color) = ANSI16.get(usize::from(index)) {
        return *color;
    }
    if index >= 232 {
        let value = 8_u16.saturating_add(u16::from(index - 232).saturating_mul(10));
        let value = u8::try_from(value).unwrap_or(u8::MAX);
        return (value, value, value);
    }
    let value = index - 16;
    let red = value / 36;
    let green = (value % 36) / 6;
    let blue = value % 6;
    let channel = |channel: u8| if channel == 0 { 0 } else { 55 + channel * 40 };
    (channel(red), channel(green), channel(blue))
}

fn parse_hex_color(value: &str) -> Option<PaintColor> {
    let value = value.strip_prefix('#').unwrap_or(value);
    let (rgb, alpha) = match value.len() {
        6 => (value, u8::MAX),
        8 => (&value[..6], u8::from_str_radix(&value[6..], 16).ok()?),
        _ => return None,
    };
    Some(PaintColor::rgba(
        u8::from_str_radix(&rgb[..2], 16).ok()?,
        u8::from_str_radix(&rgb[2..4], 16).ok()?,
        u8::from_str_radix(&rgb[4..6], 16).ok()?,
        alpha,
    ))
}

fn style_gradient(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
) -> Result<Option<StyleGradient>, FramePipelineError> {
    let value = match node.styles.get(STYLE_GRADIENT) {
        None => return Ok(None),
        Some(PropertyValue::Text(value)) => value,
        Some(_) => return Err(invalid_style(STYLE_GRADIENT, "position:color stops")),
    };
    let mut stops = Vec::new();
    for (index, token) in value.as_str().split(';').enumerate() {
        let (position, color) = token.split_once(':').ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "gradient stop {index} must use position:color"
            )))
        })?;
        let position = position.parse::<u16>().map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "gradient stop position must be an integer",
            ))
        })?;
        let color = parse_color(color).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "gradient stop color is unsupported",
            ))
        })?;
        stops.push(StyleGradientStop::try_new(position, color).map_err(style_error)?);
    }
    if stops.is_empty() {
        return Err(invalid_style(STYLE_GRADIENT, "at least one position:color stop"));
    }
    let start = PaintPoint::new(placement.content_rect.x, placement.content_rect.y);
    let end = PaintPoint::new(
        placement
            .content_rect
            .x
            .saturating_add(i32::try_from(placement.content_rect.width).unwrap_or(i32::MAX)),
        placement
            .content_rect
            .y
            .saturating_add(i32::try_from(placement.content_rect.height).unwrap_or(i32::MAX)),
    );
    StyleGradient::try_new(start, end, stops).map(Some).map_err(style_error)
}

fn style_shadow(
    node: &crate::node::RetainedNode,
) -> Result<Option<StyleShadow>, FramePipelineError> {
    let value = match node.styles.get(STYLE_SHADOW) {
        None => return Ok(None),
        Some(PropertyValue::Text(value)) => value,
        Some(_) => return Err(invalid_style(STYLE_SHADOW, "x,y,blur,spread,color")),
    };
    let mut fields = value.as_str().split(',');
    let x = parse_i32(fields.next(), "shadow x")?;
    let y = parse_i32(fields.next(), "shadow y")?;
    let blur = parse_u32(fields.next(), "shadow blur")?;
    let spread = parse_u32(fields.next(), "shadow spread")?;
    let color = parse_color(
        fields.next().ok_or_else(|| invalid_style(STYLE_SHADOW, "x,y,blur,spread,color"))?,
    )
    .ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input("shadow color is unsupported"))
    })?;
    if fields.next().is_some() {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "shadow has too many fields",
        )));
    }
    StyleShadow::try_new(PaintPoint::new(x, y), blur, spread, color).map(Some).map_err(style_error)
}

fn parse_i32(value: Option<&str>, label: &str) -> Result<i32, FramePipelineError> {
    value
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is missing")))
        })?
        .parse::<i32>()
        .map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is invalid")))
        })
}

fn parse_u32(value: Option<&str>, label: &str) -> Result<u32, FramePipelineError> {
    value
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is missing")))
        })?
        .parse::<u32>()
        .map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is invalid")))
        })
}

fn style_text_policy(
    node: &crate::node::RetainedNode,
) -> Result<NativeTextPolicy, FramePipelineError> {
    match node.styles.get(STYLE_TEXT_POLICY) {
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "required" => Ok(NativeTextPolicy::Required),
            "allowed" => Ok(NativeTextPolicy::Allowed),
            "preferred" => Ok(NativeTextPolicy::Preferred),
            _ => Err(invalid_style(STYLE_TEXT_POLICY, "required, preferred, or allowed")),
        },
        None => Ok(NativeTextPolicy::Preferred),
        Some(_) => Err(invalid_style(STYLE_TEXT_POLICY, "required, preferred, or allowed")),
    }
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

fn paint_rect(rect: crate::PixelRect) -> PaintRect {
    PaintRect::new(rect.x(), rect.y(), rect.width(), rect.height())
}

fn border_nodes(style: &StyleIR, bounds: PaintRect, stacking: StackingMetadata) -> Vec<PaintNode> {
    let color = style.paint().border().color();
    border_rects(style, bounds)
        .into_iter()
        .map(|edge| PaintNode::rect(edge, color).with_stacking(stacking))
        .collect()
}

#[expect(
    clippy::too_many_lines,
    reason = "One promotion surface keeps the primitive and clip pass atomic."
)]
fn raster_promotion_context(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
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
                let gradient = crate::raster_gradient::GradientRaster::linear(
                    gradient.start,
                    gradient.end,
                    gradient.stops.iter().map(|stop| {
                        GradientStop::new(stop.position, scale_alpha(stop.color, alpha))
                    }),
                )
                .map_err(|error| {
                    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
                })?;
                let Some(local) = surface.to_local_rect(entry.node.bounds()) else {
                    continue;
                };
                let clip = crate::RgbaSurfaceRect::new(
                    u32::try_from(local.x).map_err(|_| {
                        FramePipelineError::Engine(EngineError::invalid_input(
                            "promoted gradient bounds are outside the raster surface",
                        ))
                    })?,
                    u32::try_from(local.y).map_err(|_| {
                        FramePipelineError::Engine(EngineError::invalid_input(
                            "promoted gradient bounds are outside the raster surface",
                        ))
                    })?,
                    local.width,
                    local.height,
                );
                gradient.rasterize(&mut surface, Some(clip)).map_err(|error| {
                    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
                })?;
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

fn effective_context_opacity(order: &PaintOrder<'_>, context: crate::PaintContextId) -> u8 {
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

fn opacity_owner_context(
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

fn intersect_rect(left: PaintRect, right: PaintRect) -> Option<PaintRect> {
    let left_right = i64::from(left.x).checked_add(i64::from(left.width))?;
    let right_right = i64::from(right.x).checked_add(i64::from(right.width))?;
    let left_bottom = i64::from(left.y).checked_add(i64::from(left.height))?;
    let right_bottom = i64::from(right.y).checked_add(i64::from(right.height))?;
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let max_x = left_right.min(right_right);
    let max_y = left_bottom.min(right_bottom);
    if max_x <= i64::from(x) || max_y <= i64::from(y) {
        return None;
    }
    Some(PaintRect::new(
        x,
        y,
        u32::try_from(max_x.checked_sub(i64::from(x))?).ok()?,
        u32::try_from(max_y.checked_sub(i64::from(y))?).ok()?,
    ))
}

fn union_rect(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let left_right = i64::from(left.x) + i64::from(left.width);
            let right_right = i64::from(right.x) + i64::from(right.width);
            let left_bottom = i64::from(left.y) + i64::from(left.height);
            let right_bottom = i64::from(right.y) + i64::from(right.height);
            let x = left.x.min(right.x);
            let y = left.y.min(right.y);
            Some(PaintRect::new(
                x,
                y,
                u32::try_from(left_right.max(right_right) - i64::from(x)).ok()?,
                u32::try_from(left_bottom.max(right_bottom) - i64::from(y)).ok()?,
            ))
        }
    }
}

fn contains_rect(container: PaintRect, value: PaintRect) -> bool {
    let container_right = i64::from(container.x) + i64::from(container.width);
    let container_bottom = i64::from(container.y) + i64::from(container.height);
    let value_right = i64::from(value.x) + i64::from(value.width);
    let value_bottom = i64::from(value.y) + i64::from(value.height);
    i64::from(value.x) >= i64::from(container.x)
        && i64::from(value.y) >= i64::from(container.y)
        && value_right <= container_right
        && value_bottom <= container_bottom
}

fn source_crop(bounds: PaintRect, visible: PaintRect) -> Option<crate::GraphicsFrameCrop> {
    if visible == bounds {
        return None;
    }
    let x = u32::try_from(i64::from(visible.x).checked_sub(i64::from(bounds.x))?).ok()?;
    let y = u32::try_from(i64::from(visible.y).checked_sub(i64::from(bounds.y))?).ok()?;
    Some(crate::GraphicsFrameCrop::new(x, y, visible.width, visible.height))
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

fn end_point(bounds: PaintRect, axis: &str, label: &str) -> Result<PaintPoint, FramePipelineError> {
    let width = i32::try_from(bounds.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{label} {axis} width exceeds the admitted coordinate range"
        )))
    })?;
    let height = i32::try_from(bounds.height).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{label} {axis} height exceeds the admitted coordinate range"
        )))
    })?;
    let x =
        bounds.x.checked_add(width).and_then(|value| value.checked_sub(1)).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "{label} {axis} width exceeds the admitted coordinate range"
            )))
        })?;
    let y =
        bounds.y.checked_add(height).and_then(|value| value.checked_sub(1)).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "{label} {axis} height exceeds the admitted coordinate range"
            )))
        })?;
    Ok(PaintPoint::new(x, y))
}

fn context_clip(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> Result<Option<crate::CrossPlaneClipChain>, FramePipelineError> {
    context_clip_until(order, context, None)
}

fn context_clip_until(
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

fn context_visible_bounds(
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

fn border_rects(style: &StyleIR, bounds: PaintRect) -> Vec<PaintRect> {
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

fn resource_generation(surface: &RgbaSurface) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in surface.data() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    let hash = hash ^ u64::from(surface.width()).rotate_left(17) ^ u64::from(surface.height());
    if hash == 0 { 1 } else { hash }
}

fn damage_regions(
    previous: Option<&GraphicsFramePlan>,
    current: &GraphicsFramePlan,
) -> Vec<PaintRect> {
    let mut damage = Vec::new();
    let previous = previous.map_or(&[][..], GraphicsFramePlan::placements);
    for old in previous {
        let next = current.placements().iter().find(|placement| placement.id() == old.id());
        if next.is_none_or(|next| {
            next.resource() != old.resource()
                || next.destination() != old.destination()
                || next.visible_destination() != old.visible_destination()
                || next.crop() != old.crop()
                || next.z_index() != old.z_index()
                || next.source_order() != old.source_order()
        }) {
            if let Some(bounds) = old.visible_destination() {
                push_damage(&mut damage, bounds);
            }
        }
    }
    for next in current.placements() {
        let old = previous.iter().find(|placement| placement.id() == next.id());
        if old.is_none_or(|old| {
            old.resource() != next.resource()
                || old.destination() != next.destination()
                || old.visible_destination() != next.visible_destination()
                || old.crop() != next.crop()
                || old.z_index() != next.z_index()
                || old.source_order() != next.source_order()
        }) {
            if let Some(bounds) = next.visible_destination() {
                push_damage(&mut damage, bounds);
            }
        }
    }
    coalesce_damage(damage)
}

fn placement_damage_bounds(
    previous: Option<&GraphicsFramePlan>,
    current: &GraphicsFramePlan,
) -> Option<PaintRect> {
    let mut bounds = None;
    for placement in previous
        .into_iter()
        .flat_map(GraphicsFramePlan::placements)
        .chain(current.placements().iter())
    {
        let Some(visible) = placement.visible_destination() else { continue };
        bounds = Some(match bounds {
            Some(bounds) => union_damage(bounds, visible),
            None => visible,
        });
    }
    bounds
}

fn push_damage(damage: &mut Vec<PaintRect>, rect: PaintRect) {
    if !damage.contains(&rect) {
        damage.push(rect);
    }
}

fn coalesce_damage(mut damage: Vec<PaintRect>) -> Vec<PaintRect> {
    damage.sort_by_key(|rect| (rect.y, rect.x, rect.width, rect.height));
    let mut index = 0;
    while index < damage.len() {
        let mut merged = false;
        for next in index.saturating_add(1)..damage.len() {
            if damage_touches(damage[index], damage[next]) {
                damage[index] = union_damage(damage[index], damage[next]);
                damage.remove(next);
                merged = true;
                break;
            }
        }
        if !merged {
            index = index.saturating_add(1);
        }
    }
    while damage.len() > crate::MAX_GRAPHICS_FRAME_DAMAGE_REGIONS {
        let mut best = (0_usize, 1_usize, u128::MAX);
        for left in 0..damage.len() {
            for right in left.saturating_add(1)..damage.len() {
                let merged = union_damage(damage[left], damage[right]);
                let area = u128::from(merged.width) * u128::from(merged.height);
                if area < best.2 {
                    best = (left, right, area);
                }
            }
        }
        let (left, right, _) = best;
        damage[left] = union_damage(damage[left], damage[right]);
        damage.remove(right);
    }
    damage.sort_by_key(|rect| (rect.y, rect.x, rect.width, rect.height));
    damage
}

fn damage_touches(left: PaintRect, right: PaintRect) -> bool {
    let left_right = i64::from(left.x) + i64::from(left.width);
    let right_right = i64::from(right.x) + i64::from(right.width);
    let left_bottom = i64::from(left.y) + i64::from(left.height);
    let right_bottom = i64::from(right.y) + i64::from(right.height);
    i64::from(left.x) <= right_right
        && i64::from(right.x) <= left_right
        && i64::from(left.y) <= right_bottom
        && i64::from(right.y) <= left_bottom
}

fn union_damage(left: PaintRect, right: PaintRect) -> PaintRect {
    let x = i64::from(left.x).min(i64::from(right.x));
    let y = i64::from(left.y).min(i64::from(right.y));
    let right_edge = (i64::from(left.x) + i64::from(left.width))
        .max(i64::from(right.x) + i64::from(right.width));
    let bottom = (i64::from(left.y) + i64::from(left.height))
        .max(i64::from(right.y) + i64::from(right.height));
    PaintRect::new(
        i32::try_from(x).unwrap_or(if x.is_negative() { i32::MIN } else { i32::MAX }),
        i32::try_from(y).unwrap_or(if y.is_negative() { i32::MIN } else { i32::MAX }),
        u32::try_from(right_edge.saturating_sub(x)).unwrap_or(u32::MAX),
        u32::try_from(bottom.saturating_sub(y)).unwrap_or(u32::MAX),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::node::NodeKind;
    use sytui_protocol::{BoundedText, HostHandle, NodeGeneration, NodeId, SessionId};

    #[test]
    fn rich_style_uses_kebab_class_padding_and_inline_native_precedence() {
        let session = SessionId::new(1).expect("session");
        let id = NodeId::new(1).expect("node");
        let generation = NodeGeneration::new(1).expect("generation");
        let mut node = crate::node::RetainedNode::new(
            HostHandle::new(session, id, generation),
            NodeKind::View,
            None,
        );
        node.class_styles.insert(STYLE_PADDING_TOP_CLASS.to_owned(), PropertyValue::Integer(2));
        node.class_styles.insert(STYLE_PADDING_RIGHT_CLASS.to_owned(), PropertyValue::Integer(3));
        node.class_styles.insert(STYLE_PADDING_BOTTOM_CLASS.to_owned(), PropertyValue::Integer(4));
        node.class_styles.insert(STYLE_PADDING_LEFT_CLASS.to_owned(), PropertyValue::Integer(5));
        node.inline_styles.insert(STYLE_PADDING_TOP.to_owned(), PropertyValue::Integer(7));
        node.styles.extend(node.class_styles.clone());
        node.styles.extend(node.inline_styles.clone());

        let style = computed_style(&node, &crate::LayoutPlacement::default()).expect("rich style");
        assert_eq!(style.layout().padding(), LayoutInsets { top: 7, right: 3, bottom: 4, left: 5 });
    }

    #[test]
    fn rich_style_retains_physical_border_widths_and_inline_precedence() {
        let session = SessionId::new(1).expect("session");
        let id = NodeId::new(1).expect("node");
        let generation = NodeGeneration::new(1).expect("generation");
        let mut node = crate::node::RetainedNode::new(
            HostHandle::new(session, id, generation),
            NodeKind::View,
            None,
        );
        node.class_styles.insert(STYLE_BORDER_WIDTH_CLASS.to_owned(), PropertyValue::Integer(1));
        node.class_styles
            .insert(STYLE_BORDER_RIGHT_WIDTH_CLASS.to_owned(), PropertyValue::Integer(2));
        node.class_styles
            .insert(STYLE_BORDER_BOTTOM_WIDTH_CLASS.to_owned(), PropertyValue::Integer(3));
        node.class_styles
            .insert(STYLE_BORDER_LEFT_WIDTH_CLASS.to_owned(), PropertyValue::Integer(4));
        node.inline_styles.insert(STYLE_BORDER_TOP_WIDTH.to_owned(), PropertyValue::Integer(5));
        node.styles.insert(
            "border".to_owned(),
            PropertyValue::Text(
                BoundedText::try_from_str("white", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("border color"),
            ),
        );
        node.styles.extend(node.class_styles.clone());
        node.styles.extend(node.inline_styles.clone());

        let style = computed_style(&node, &crate::LayoutPlacement::default()).expect("rich style");
        assert_eq!(
            style.paint().border().widths(),
            LayoutInsets { top: 5, right: 2, bottom: 3, left: 4 }
        );
        assert_eq!(
            border_rects(&style, PaintRect::new(0, 0, 10, 6)),
            vec![
                PaintRect::new(0, 0, 10, 5),
                PaintRect::new(0, 3, 10, 3),
                PaintRect::new(0, 0, 4, 6),
                PaintRect::new(8, 0, 2, 6),
            ]
        );
    }
}
