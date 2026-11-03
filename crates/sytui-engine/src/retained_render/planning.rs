use super::rich_nodes::{RichPaintNodes, validation_scratch, with_rich_scratch};
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::NodeId;

use super::damage::{coalesce_damage, damage_regions, placement_damage_bounds};
use super::lowering::{
    build_paint_nodes, context_clip_until, context_has_raster_output, context_visible_bounds,
    effective_context_opacity, opacity_owner_context, raster_graphics_group, raster_input_key,
    raster_promotion_context,
};
use super::model::{
    DirectRasterGroup, LengthScale, PlacementPaint, RasterOutput, RasterizedContext,
    intersect_rect, paint_rect, resource_generation, union_rect,
};
use super::text::TextRaster;
use super::validation::{computed_style, style_clip};
use crate::{
    EngineError, EngineState, FramePipelineError, GraphicsBudget, GraphicsFramePlacement,
    GraphicsFramePlan, GraphicsFrameResource, LayoutResult, PaintNode, PaintOrder, PaintRect,
    PaintResourceRef, PixelGeometry, RasterPromotionContext, RasterPromotionProfile,
};

/// Build a graphics artifact under an explicit renderer-neutral budget.
#[expect(
    clippy::too_many_lines,
    reason = "Retained graphics admission keeps style, paint, raster, and placement order atomic."
)]
pub(crate) fn derive_graphics_plan_with_budget(
    snapshot: &crate::frame_pipeline::FramePaintSnapshot,
    geometry: &PixelGeometry,
    previous: Option<&GraphicsFramePlan>,
    profile: RasterPromotionProfile,
    revision: u64,
    budgets: (GraphicsBudget, &mut Option<&mut dyn crate::RichStyleBudget>),
    text: &mut TextRaster<'_>,
) -> Result<GraphicsFramePlan, FramePipelineError> {
    let (budget, rich_budget) = budgets;
    budget.validate().map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let paint = snapshot.paint();
    let scratch = snapshot.validation_scratch;
    let promotion = with_rich_scratch(rich_budget, scratch, || {
        paint.plan_raster_promotions_with_profile(profile).map_err(|error| {
            FramePipelineError::Graphics(crate::GraphicsFramePlanError::promotion(&error))
        })
    })?;
    let order = with_rich_scratch(rich_budget, scratch, || {
        paint.analyze_stacking().map_err(|error| {
            FramePipelineError::Graphics(crate::GraphicsFramePlanError::invalid(error.to_string()))
        })
    })?;
    let painter = painter_positions(&order);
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
        for ((context, _, _), entries) in groups {
            let Some(bounds) = direct_group_bounds(&entries)? else { continue };
            direct_groups.push(DirectRasterGroup {
                context,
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
        let cell = geometry.identity().cell_dimensions();
        preflight_raster_work(&promotion, &order, &direct_graphics, budget, cell, text)?;
    }
    let mut raster_items = Vec::new();
    let cell = geometry.identity().cell_dimensions();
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
            if !context_has_raster_output(context, &order, text) {
                continue;
            }
            let bounds = align_to_cells(context.bounds(), cell)?;
            let entries = || {
                order
                    .entries()
                    .iter()
                    .filter(|entry| context.source_orders().contains(&entry.source_order))
            };
            let input = raster_input_key(entries(), context.context(), bounds, &order, Some(text));
            let output = match previous.and_then(|plan| plan.resource_for_raster_input(input)) {
                Some(resource) => RasterOutput::Reused { resource: resource.clone(), bounds },
                None => match raster_promotion_context(context, bounds, &order, budget, text)? {
                    Some(surface) => RasterOutput::Fresh(surface),
                    None => continue,
                },
            };
            let visible = context_visible_bounds(
                &order,
                context.context(),
                output.bounds(),
                paint_rect(geometry.device_bounds()),
            )?;
            raster_items.push(RasterizedContext {
                source_order: context.source_order(),
                painter_position: first_painter_position(
                    &painter,
                    context.source_orders().iter().copied(),
                ),
                visible,
                opacity_orders: opacity_orders_covered_by_context(&order, context.context()),
                text_orders: drawn_text_orders(context, &order, text),
                input,
                output,
            });
        }
        for group in direct_graphics {
            let bounds = align_to_cells(group.bounds, cell)?;
            let input = raster_input_key(group.entries.iter(), group.context, bounds, &order, None);
            let output = match previous.and_then(|plan| plan.resource_for_raster_input(input)) {
                Some(resource) => RasterOutput::Reused { resource: resource.clone(), bounds },
                None => {
                    match raster_graphics_group(
                        &group.entries,
                        group.context,
                        bounds,
                        &order,
                        budget,
                    )? {
                        Some(surface) => RasterOutput::Fresh(surface),
                        None => continue,
                    }
                }
            };
            let visible = context_visible_bounds(
                &order,
                group.context,
                output.bounds(),
                paint_rect(geometry.device_bounds()),
            )?;
            raster_items.push(RasterizedContext {
                source_order: group.source_order,
                painter_position: first_painter_position(
                    &painter,
                    group.entries.iter().map(|entry| entry.source_order),
                ),
                visible,
                opacity_orders: direct_group_opacity_coverage(&group, &promotion, &order),
                text_orders: Vec::new(),
                input,
                output,
            });
        }
    }
    // Surfaces stack in the painter order of the nodes they own, so a nested
    // context never sorts below base content an ancestor layer sits above.
    raster_items.sort_by_key(|item| (item.painter_position, item.source_order));

    let mut plan = with_rich_scratch(rich_budget, scratch, || {
        GraphicsFramePlan::for_geometry_with_budget(geometry, budget)
            .and_then(|plan| plan.with_shared_paint_profile(snapshot.paint.clone(), profile))
            .map_err(FramePipelineError::Graphics)
    })?
    .with_revision(revision);

    for (rank, item) in raster_items.into_iter().enumerate() {
        let source_order = item.source_order;
        let opacity_orders = item.opacity_orders;
        let text_orders = item.text_orders;
        let bounds = item.output.bounds();
        let placement_id = u64::try_from(source_order)
            .ok()
            .and_then(|value| value.checked_add(1))
            .unwrap_or(u64::MAX);
        // Resources are content-addressed: a surface that only moves keeps its
        // identity, so the terminal re-places it instead of uploading it again,
        // and identical surfaces share one upload.
        let resource = match item.output {
            RasterOutput::Fresh(surface) => {
                let generation = resource_generation(&surface);
                let reference = PaintResourceRef::image(generation, generation)
                    .map_err(|error| FramePipelineError::Graphics(error.into()))?;
                GraphicsFrameResource::from_surface_owned_with_budget(reference, surface, budget)
                    .map_err(FramePipelineError::Graphics)?
            }
            RasterOutput::Reused { resource, .. } => resource,
        };
        let reference = resource.resource();
        plan.push_resource(resource).map_err(FramePipelineError::Graphics)?;
        plan.record_raster_input(item.input, reference);
        // The surface covers its whole destination; the terminal adapter
        // derives the source crop for the visible part itself.
        let placement = GraphicsFramePlacement::new(placement_id, reference, bounds)
            .with_visible_destination(item.visible)
            .with_z_index(i32::try_from(rank).unwrap_or(i32::MAX))
            .with_source_order(source_order);
        plan.push_placement(placement).map_err(FramePipelineError::Graphics)?;
        for opacity_order in opacity_orders {
            plan.record_opacity_raster_coverage(opacity_order, source_order);
        }
        for text_order in text_orders {
            plan.record_text_raster_coverage(text_order, source_order);
        }
    }

    let previous_paint = previous.and_then(GraphicsFramePlan::paint);
    let damage_scratch =
        if rich_budget.is_some() { scratch.max(validation_scratch(previous_paint)?) } else { 0 };
    let scene_damage = with_rich_scratch(rich_budget, damage_scratch, || {
        crate::plan_cross_plane_damage(previous_paint, plan.paint()).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.message()))
        })
    })?;
    let viewport = paint_rect(geometry.device_bounds());
    // Effects such as shadows may extend placements past the screen edge;
    // damage only covers what the terminal can show.
    let mut damage: Vec<PaintRect> = damage_regions(previous, &plan)
        .into_iter()
        .filter_map(|region| intersect_rect(region, viewport))
        .collect();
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
    with_rich_scratch(rich_budget, scratch, || {
        plan.validate().map_err(FramePipelineError::Graphics)
    })?;
    Ok(plan)
}

/// Build paint from solved placements, using cells when no pixel witness exists.
pub(crate) fn build_retained_paint(
    state: &EngineState,
    layout: &LayoutResult,
    geometry: Option<&PixelGeometry>,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<crate::frame_pipeline::FramePaintSnapshot, FramePipelineError> {
    let mut records = Vec::new();
    let mut records_rich = false;
    let mut records_charge = 0;
    for placement in &layout.placements {
        let pixel_placement = match geometry {
            Some(geometry) => {
                Some(geometry.placements().get(placement.source_order).ok_or_else(|| {
                    FramePipelineError::Engine(EngineError::internal(
                        "graphics geometry placement disappeared during retained frame build",
                    ))
                })?)
            }
            None => None,
        };
        let Some(source_id) = placement.paint_source_id() else { continue };
        let Ok(node_id) = NodeId::new(source_id) else {
            continue;
        };
        let Some(node) = state.nodes.get(&node_id) else {
            continue;
        };
        let cell_rect =
            |rect: crate::LayoutRect| PaintRect::new(rect.x, rect.y, rect.width, rect.height);
        let content_bounds = pixel_placement.map_or_else(
            || cell_rect(placement.content_rect),
            |pixel| paint_rect(pixel.content_rect().device()),
        );
        let bounds = pixel_placement
            .map_or_else(|| cell_rect(placement.rect), |pixel| paint_rect(pixel.rect().device()));
        if bounds.width == 0 || bounds.height == 0 {
            continue;
        }
        if placement.clipped_rect.is_none() {
            continue;
        }
        // Shadows extend past the node and are clipped only by the viewport
        // and ancestor overflow, as in CSS.
        let Some(clip) = pixel_placement.map_or_else(
            || placement.inherited_clip.map(cell_rect),
            |pixel| pixel.inherited_clip().map(|value| paint_rect(value.device())),
        ) else {
            continue;
        };
        // Without a pixel witness one authored length unit is one cell, and a
        // border color alone reserves no layout cell, so it paints no edge.
        let style = computed_style(node, placement, u32::from(geometry.is_some()), rich_budget)?;
        let scale = LengthScale::new(
            geometry.map_or(LengthScale::LOGICAL_PIXELS_PER_CELL_HEIGHT, |geometry| {
                geometry.identity().cell_dimensions().height()
            }),
        );
        let clip = style_clip(&style, bounds, clip, scale)?;
        records_rich |= style.paint().gradient().is_some() || style.paint().shadow().is_some();
        if records_rich {
            if let Some(owner) = rich_budget.as_mut() {
                crate::rich_style_budget::reserve_rich_vector(
                    &mut records,
                    1,
                    &mut records_charge,
                    *owner,
                )
                .map_err(FramePipelineError::Engine)?;
            }
        }
        records.push(PlacementPaint {
            placement: *placement,
            node_id,
            style,
            bounds,
            content_bounds,
            clip,
            scale,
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
    let mut paint_nodes = RichPaintNodes::new();
    for (index, record) in records.iter().enumerate() {
        let is_child =
            record.placement.owner_id.is_some_and(|owner_id| normal_ids.contains(&owner_id));
        if !is_child || record.placement.is_overlay {
            paint_nodes.extend(
                build_paint_nodes(state, &records, &children, index, rich_budget)?,
                rich_budget,
            )?;
        }
    }

    let scratch = paint_nodes.validation_scratch;
    let paint = with_rich_scratch(rich_budget, scratch, || {
        crate::PaintIR::from_nodes(paint_nodes.nodes)
            .map_err(|error| FramePipelineError::Graphics(error.into()))
    })?;
    Ok(crate::frame_pipeline::FramePaintSnapshot::new(
        paint,
        scratch,
        geometry.map(PixelGeometry::identity),
    ))
}

/// Expand raster bounds to whole cells. Kitty scales an image to the cells it
/// is placed on, so a surface whose edges fall inside a cell, such as one
/// widened by a shadow, would be stretched instead of shown pixel for pixel.
fn align_to_cells(
    bounds: PaintRect,
    cell: crate::PixelDimensions,
) -> Result<PaintRect, FramePipelineError> {
    let overflow = || {
        FramePipelineError::Engine(EngineError::invalid_input(
            "raster bounds cannot be aligned to the cell grid",
        ))
    };
    let (cell_width, cell_height) = (i64::from(cell.width()), i64::from(cell.height()));
    let left = i64::from(bounds.x).div_euclid(cell_width) * cell_width;
    let top = i64::from(bounds.y).div_euclid(cell_height) * cell_height;
    let right = i64::from(bounds.x) + i64::from(bounds.width);
    let bottom = i64::from(bounds.y) + i64::from(bounds.height);
    let right = -(-right).div_euclid(cell_width) * cell_width;
    let bottom = -(-bottom).div_euclid(cell_height) * cell_height;
    Ok(PaintRect::new(
        i32::try_from(left).map_err(|_| overflow())?,
        i32::try_from(top).map_err(|_| overflow())?,
        u32::try_from(right - left).map_err(|_| overflow())?,
        u32::try_from(bottom - top).map_err(|_| overflow())?,
    ))
}

/// Position of every paint node in global painter order: contexts nest
/// atomically, and each context lists its nodes and child contexts by
/// z-index, order hint and source order.
/// Placement orders of the text anchors in `context` that its surface draws.
fn drawn_text_orders(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    text: &TextRaster<'_>,
) -> Vec<u64> {
    context_anchors(context, order)
        .filter(|anchor| text.can_draw(anchor))
        .map(|anchor| anchor.stacking.order)
        .collect()
}

fn context_anchors<'a>(
    context: &'a RasterPromotionContext,
    order: &'a PaintOrder<'_>,
) -> impl Iterator<Item = &'a crate::NativeTextAnchor> + 'a {
    order
        .entries()
        .iter()
        .filter(|entry| context.source_orders().contains(&entry.source_order))
        .filter_map(|entry| match entry.node {
            PaintNode::NativeTextAnchor(anchor) => Some(anchor),
            _ => None,
        })
}

pub(super) fn painter_positions(order: &PaintOrder<'_>) -> BTreeMap<usize, usize> {
    let mut positions = BTreeMap::new();
    let mut stack = vec![(order.root(), 0_usize)];
    while let Some((context, next)) = stack.pop() {
        let Some(item) = context.items().get(next) else { continue };
        stack.push((context, next + 1));
        match item {
            crate::PaintContextItem::Node(entry) => {
                let position = positions.len();
                positions.insert(entry.source_order, position);
            }
            crate::PaintContextItem::Context(child) => {
                if let Some(child) = order.context(child.context) {
                    stack.push((child, 0));
                }
            }
        }
    }
    positions
}

fn first_painter_position(
    painter: &BTreeMap<usize, usize>,
    source_orders: impl Iterator<Item = usize>,
) -> usize {
    source_orders
        .filter_map(|source_order| painter.get(&source_order).copied())
        .min()
        .unwrap_or(usize::MAX)
}

fn direct_group_bounds(
    entries: &[crate::PaintOrderEntry<'_>],
) -> Result<Option<PaintRect>, FramePipelineError> {
    entries
        .iter()
        .try_fold(None, |bounds, entry| Ok(union_rect(bounds, graphics_node_bounds(entry.node)?)))
}

fn direct_group_opacity_coverage(
    group: &DirectRasterGroup<'_>,
    promotion: &crate::RasterPromotionPlan,
    order: &PaintOrder<'_>,
) -> Vec<u64> {
    let opacity_orders = opacity_orders_covered_by_context(order, group.context);
    if opacity_orders.is_empty() {
        return opacity_orders;
    }
    let entries = order
        .entries()
        .iter()
        .filter(|entry| context_is_descendant(order, group.context, entry.context))
        .collect::<Vec<_>>();
    if entries.len() != group.entries.len()
        || !direct_group_contexts_representable(group.context, order)
        || entries.iter().any(|entry| {
            !direct_graphics_required(**entry, order)
                || promotion
                    .fallbacks()
                    .iter()
                    .any(|fallback| fallback.source_order() == entry.source_order)
        })
    {
        return Vec::new();
    }
    opacity_orders
}

fn direct_group_contexts_representable(
    root: crate::PaintContextId,
    order: &PaintOrder<'_>,
) -> bool {
    order.contexts().iter().filter(|context| context_is_descendant(order, root, context.id())).all(
        |context| match context.kind() {
            crate::PaintStackingContextKind::Transform => {
                context.transform() == crate::PaintTransform::identity()
            }
            crate::PaintStackingContextKind::Explicit => !context.is_isolated(),
            _ => true,
        },
    )
}

fn opacity_orders_covered_by_context(
    order: &PaintOrder<'_>,
    root: crate::PaintContextId,
) -> Vec<u64> {
    order
        .contexts()
        .iter()
        .filter(|context| {
            context.kind() == crate::PaintStackingContextKind::Opacity
                && context.opacity() != u8::MAX
                && context_is_descendant(order, root, context.id())
        })
        .map(crate::PaintStackingContext::order)
        .collect()
}

fn context_is_descendant(
    order: &PaintOrder<'_>,
    ancestor: crate::PaintContextId,
    mut current: crate::PaintContextId,
) -> bool {
    loop {
        if current == ancestor {
            return true;
        }
        let Some(parent) = order.context(current).and_then(crate::PaintStackingContext::parent)
        else {
            return false;
        };
        current = parent;
    }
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
    cell: crate::PixelDimensions,
    text: &TextRaster<'_>,
) -> Result<(), FramePipelineError> {
    let promoted = promotion
        .promotions()
        .iter()
        .filter(|context| promotion_context_admitted(context, promotion, order, text))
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
    // Budget the cell-padded surfaces that are actually allocated.
    for context in promoted {
        let bounds = align_to_cells(context.bounds(), cell)?;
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
        let bounds = align_to_cells(group.bounds, cell)?;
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
    text: &TextRaster<'_>,
) -> bool {
    !context.source_orders().iter().any(|source_order| {
        promotion.fallbacks().iter().any(|fallback| fallback.source_order() == *source_order)
    }) && context_has_raster_output(context, order, text)
}

pub(super) fn graphics_node_bounds(
    node: &PaintNode,
) -> Result<Option<PaintRect>, FramePipelineError> {
    match node {
        PaintNode::Shadow(shadow) if shadow.inset => Ok(Some(shadow.bounds)),
        PaintNode::Shadow(shadow) => crate::raster::shadow_effect_bounds(
            shadow.bounds,
            shadow.offset,
            shadow.blur_radius,
            shadow.spread,
        )
        .map(Some),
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
            rect.fill.alpha != 0
                && (rect.fill.alpha != u8::MAX
                    || effective_context_opacity(order, entry.context) != u8::MAX)
        }
        PaintNode::RoundedRect(rect) => !rect.radii.is_zero(),
        PaintNode::Gradient(_) | PaintNode::Shadow(_) => true,
        _ => false,
    }
}
