//! Steps of graphics planning after promotion: surface candidates, their placements and damage.

use std::collections::BTreeSet;

use super::super::corner_split::{holes, inside_orders};
use super::super::damage::{coalesce_damage, damage_regions, placement_damage_bounds};
use super::super::lowering::context_visible_bounds;
use super::super::model::{
    DirectRasterGroup, RasterizedContext, Shared, intersect_rect, paint_rect,
};
use super::super::raster_cache::RasterOutput;
use super::super::raster_key::raster_key;
use super::super::rasterize::{Candidate, Source};
use super::super::rich_nodes::{validation_scratch, with_rich_scratch};
use super::super::text::TextRaster;
use super::direct_groups::{
    DirectGroups, direct_group_opacity_coverage, direct_raster_groups,
    opacity_orders_covered_by_context,
};
use super::{align_to_cells, context_entries, drawn_text_orders, first_painter_position};
use crate::{
    EngineError, FramePipelineError, GraphicsBudget, GraphicsFramePlacement, GraphicsFramePlan,
    PaintOrder, PaintRect, PixelGeometry,
};

/// The direct raster groups. Splitting trades pixels for placements; a frame the split would
/// push past its budget keeps whole groups.
pub(super) fn direct_groups_within_budget<'a>(
    order: &PaintOrder<'a>,
    promotion: &crate::RasterPromotionPlan,
    promoted_source_orders: &BTreeSet<usize>,
    text: &TextRaster<'_>,
    (geometry, budget): (&PixelGeometry, GraphicsBudget),
) -> Result<DirectGroups<'a>, FramePipelineError> {
    let split =
        direct_raster_groups(order, promotion, promoted_source_orders, text, (geometry, true))?;
    let count = promotion.promotions().len().saturating_add(split.0.len());
    if count > budget.max_placements.min(budget.max_resources).min(budget.max_surfaces) {
        direct_raster_groups(order, promotion, promoted_source_orders, text, (geometry, false))
    } else {
        Ok(split)
    }
}

/// Identity first: every group is addressed by its content before any pixel work, and only
/// content the cache has not seen is rasterized.
pub(super) fn raster_candidates<'p, 'o>(
    promotion: &'p crate::RasterPromotionPlan,
    order: &PaintOrder<'o>,
    direct_graphics: &'p [DirectRasterGroup<'o>],
    text: &TextRaster<'_>,
    cell: crate::PixelDimensions,
) -> Result<Vec<Candidate<'p, 'o>>, FramePipelineError> {
    let mut candidates = Vec::new();
    for context in promotion.promotions() {
        // A context is atomic at the graphics boundary.  If any native
        // text in its source span fell back, retaining only the graphical
        // subset would reorder or hide the exact cell fallback.
        if context.source_orders().iter().any(|source_order| {
            promotion.fallbacks().iter().any(|fallback| fallback.source_order() == *source_order)
        }) {
            continue;
        }
        if !super::super::lowering::context_has_raster_output(context, order, text) {
            continue;
        }
        let bounds = align_to_cells(context.bounds(), cell)?;
        let holes = holes(direct_graphics, order, context.context(), bounds);
        let key = raster_key(
            context_entries(context, order),
            context.context(),
            bounds,
            order,
            Some(text),
            cell,
            Shared { corner: false, holes: &holes },
        );
        candidates.push(Candidate { source: Source::Context(context), bounds, key, holes });
    }
    for group in direct_graphics {
        let bounds = align_to_cells(group.bounds, cell)?;
        let holes = holes(direct_graphics, order, group.context, bounds);
        let key = raster_key(
            group.drawn(order).iter(),
            group.context,
            bounds,
            order,
            Some(text),
            cell,
            Shared { corner: !group.inside.is_empty(), holes: &holes },
        );
        candidates.push(Candidate { source: Source::Group(group), bounds, key, holes });
    }
    Ok(candidates)
}

/// The surfaces that rasterized to pixels, in the painter order of the nodes they own.
pub(super) fn rasterized_contexts(
    candidates: &[Candidate<'_, '_>],
    outputs: Vec<RasterOutput>,
    order: &PaintOrder<'_>,
    promotion: &crate::RasterPromotionPlan,
    (geometry, text): (&PixelGeometry, &TextRaster<'_>),
) -> Result<Vec<RasterizedContext>, FramePipelineError> {
    let painter = super::painter_positions(order);
    let device = paint_rect(geometry.device_bounds());
    let mut raster_items = Vec::new();
    for (candidate, output) in candidates.iter().zip(outputs) {
        let RasterOutput::Surface(resource) = output else { continue };
        let visible =
            context_visible_bounds(order, candidate.source.context(), candidate.bounds, device)?;
        let bounds = candidate.bounds;
        raster_items.push(match candidate.source {
            Source::Context(context) => RasterizedContext {
                source_order: context.source_order(),
                painter_position: first_painter_position(
                    &painter,
                    context.source_orders().iter().copied(),
                ),
                visible,
                opacity_orders: opacity_orders_covered_by_context(order, context.context()),
                text_orders: drawn_text_orders(context, order, text),
                placement_orders: context_entries(context, order)
                    .map(|entry| entry.node.stacking().order)
                    .collect(),
                bounds,
                resource,
                inside: [Vec::new(), Vec::new(), Vec::new()],
            },
            Source::Group(group) => RasterizedContext {
                source_order: group.source_order,
                painter_position: first_painter_position(
                    &painter,
                    group.entries.iter().map(|entry| entry.source_order),
                ),
                visible,
                opacity_orders: direct_group_opacity_coverage(group, promotion, order),
                text_orders: Vec::new(),
                placement_orders: group
                    .entries
                    .iter()
                    .map(|entry| entry.node.stacking().order)
                    .collect(),
                bounds,
                resource,
                inside: inside_orders(group, order, text),
            },
        });
    }
    // Surfaces stack in the painter order of the nodes they own, so a nested
    // context never sorts below base content an ancestor layer sits above.
    raster_items.sort_by_key(|item| (item.painter_position, item.source_order));
    Ok(raster_items)
}

/// Places every surface and records which paint each one covers.
pub(super) fn place_rasters(
    plan: &mut GraphicsFramePlan,
    raster_items: Vec<RasterizedContext>,
    cell_interiors: Vec<(u64, crate::CellInterior)>,
) -> Result<(), FramePipelineError> {
    let mut inside = Vec::new();
    for (rank, item) in raster_items.into_iter().enumerate() {
        let source_order = item.source_order;
        let opacity_orders = item.opacity_orders;
        let text_orders = item.text_orders;
        let placement_id = u64::try_from(source_order)
            .ok()
            .and_then(|value| value.checked_add(1))
            .unwrap_or(u64::MAX);
        // Resources are content-addressed: a surface that only moves keeps its
        // identity, so the terminal re-places it instead of uploading it again,
        // and identical surfaces share one upload.
        let bounds = item.bounds;
        let reference = item.resource.resource();
        plan.push_resource(item.resource).map_err(FramePipelineError::Graphics)?;
        // The surface covers its whole destination; the terminal adapter
        // derives the source crop for the visible part itself.
        let placement = GraphicsFramePlacement::new(placement_id, reference, bounds)
            .with_visible_destination(item.visible)
            .with_z_index(i32::try_from(rank).unwrap_or(i32::MAX))
            .with_source_order(source_order);
        plan.push_placement(placement).map_err(FramePipelineError::Graphics)?;
        for order in item.placement_orders {
            // A box split into several surfaces is covered while any of them shows.
            if !plan.has_raster_coverage(order) {
                plan.record_raster_coverage(order, source_order);
            }
        }
        for opacity_order in opacity_orders {
            plan.record_opacity_raster_coverage(opacity_order, source_order);
        }
        for text_order in text_orders {
            plan.record_text_raster_coverage(text_order, source_order);
        }
        if item.visible.is_some() {
            inside.push((source_order, item.inside));
        }
    }
    // A corner surface covers the paint it draws for a surface its block left nothing of.
    for (source_order, [placements, opacities, texts]) in inside {
        for order in placements {
            if !plan.has_raster_coverage(order) {
                plan.record_raster_coverage(order, source_order);
            }
        }
        for order in opacities {
            if !plan.has_opacity_raster_coverage(order) {
                plan.record_opacity_raster_coverage(order, source_order);
            }
        }
        for order in texts {
            if !plan.has_text_raster_coverage(order) {
                plan.record_text_raster_coverage(order, source_order);
            }
        }
    }

    for (order, interior) in cell_interiors {
        plan.record_cell_interior(order, interior);
    }
    Ok(())
}

/// Computes the plan's damage against the previous frame and validates the result.
pub(super) fn finish_with_damage(
    mut plan: GraphicsFramePlan,
    previous: Option<&GraphicsFramePlan>,
    geometry: &PixelGeometry,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    scratch: usize,
) -> Result<GraphicsFramePlan, FramePipelineError> {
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
