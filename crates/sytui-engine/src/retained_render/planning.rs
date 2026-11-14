use super::rich_nodes::{RichPaintNodes, validation_scratch, with_rich_scratch};
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::NodeId;

use super::corner_split::{cell_filled_boxes, holes, inside_orders, split_group};
use super::damage::{coalesce_damage, damage_regions, placement_damage_bounds};
use super::lowering::{
    build_paint_nodes, context_clip_until, context_has_raster_output, context_visible_bounds,
    effective_context_opacity, opacity_owner_context, opacity_path,
};
use super::model::{
    DirectRasterGroup, LengthScale, PlacementPaint, RasterizedContext, Shared, contains_rect,
    intersect_rect, paint_rect, union_rect,
};
use super::raster_cache::RasterOutput;
use super::raster_key::raster_key;
use super::rasterize::{Candidate, RasterResources, Source, resolve};
use super::text::TextRaster;
use super::validation::{
    computed_style, inherited_background, inherits_background, is_hidden, style_clip,
};
use crate::layout_mapping::{LayoutMapper, PaintLengths};
use crate::style_programs::SHADOW_KEYS;
use crate::{
    EngineError, EngineState, FramePipelineError, GraphicsBudget, GraphicsFramePlacement,
    GraphicsFramePlan, LayoutResult, PaintNode, PaintOrder, PaintRect, PixelGeometry,
    RasterPromotionContext, RasterPromotionProfile,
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
    resources: &mut RasterResources<'_, '_>,
) -> Result<GraphicsFramePlan, FramePipelineError> {
    let _span = crate::perf_spans::Span::start(crate::perf_spans::Stage::GraphicsPlan);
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
    let cell = geometry.identity().cell_dimensions();
    let (direct_graphics, cell_interiors) = if profile.raster.is_supported() {
        let split = direct_raster_groups(
            &order,
            &promotion,
            &promoted_source_orders,
            resources.text,
            (geometry, true),
        )?;
        // Splitting trades pixels for placements; a frame the split would push
        // past its budget keeps whole groups.
        let count = promotion.promotions().len().saturating_add(split.0.len());
        if count > budget.max_placements.min(budget.max_resources).min(budget.max_surfaces) {
            direct_raster_groups(
                &order,
                &promotion,
                &promoted_source_orders,
                resources.text,
                (geometry, false),
            )?
        } else {
            split
        }
    } else {
        (Vec::new(), Vec::new())
    };
    if profile.raster.is_supported() {
        preflight_raster_work(&promotion, &order, &direct_graphics, budget, cell, resources.text)?;
    }
    // Identity first: every group is addressed by its content before any
    // pixel work, and only content the cache has not seen is rasterized.
    let mut candidates = Vec::new();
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
            if !context_has_raster_output(context, &order, resources.text) {
                continue;
            }
            let bounds = align_to_cells(context.bounds(), cell)?;
            let holes = holes(&direct_graphics, &order, context.context(), bounds);
            let key = raster_key(
                context_entries(context, &order),
                context.context(),
                bounds,
                &order,
                Some(resources.text),
                cell,
                Shared { corner: false, holes: &holes },
            );
            candidates.push(Candidate { source: Source::Context(context), bounds, key, holes });
        }
        for group in &direct_graphics {
            let bounds = align_to_cells(group.bounds, cell)?;
            let holes = holes(&direct_graphics, &order, group.context, bounds);
            let key = raster_key(
                group.drawn(&order).iter(),
                group.context,
                bounds,
                &order,
                Some(resources.text),
                cell,
                Shared { corner: !group.inside.is_empty(), holes: &holes },
            );
            candidates.push(Candidate { source: Source::Group(group), bounds, key, holes });
        }
    }
    let outputs = resolve(&candidates, &order, budget, resources)?;
    let device = paint_rect(geometry.device_bounds());
    let mut raster_items = Vec::new();
    for (candidate, output) in candidates.iter().zip(outputs) {
        let RasterOutput::Surface(resource) = output else { continue };
        let visible =
            context_visible_bounds(&order, candidate.source.context(), candidate.bounds, device)?;
        let bounds = candidate.bounds;
        raster_items.push(match candidate.source {
            Source::Context(context) => RasterizedContext {
                source_order: context.source_order(),
                painter_position: first_painter_position(
                    &painter,
                    context.source_orders().iter().copied(),
                ),
                visible,
                opacity_orders: opacity_orders_covered_by_context(&order, context.context()),
                text_orders: drawn_text_orders(context, &order, resources.text),
                placement_orders: context_entries(context, &order)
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
                opacity_orders: direct_group_opacity_coverage(group, &promotion, &order),
                text_orders: Vec::new(),
                placement_orders: group
                    .entries
                    .iter()
                    .map(|entry| entry.node.stacking().order)
                    .collect(),
                bounds,
                resource,
                inside: inside_orders(group, &order, resources.text),
            },
        });
    }
    // Surfaces stack in the painter order of the nodes they own, so a nested
    // context never sorts below base content an ancestor layer sits above.
    raster_items.sort_by_key(|item| (item.painter_position, item.source_order));

    let mut plan = with_rich_scratch(rich_budget, scratch, || {
        GraphicsFramePlan::for_geometry_with_budget(geometry, budget)
            .and_then(|plan| {
                plan.with_shared_paint_promotion(snapshot.paint.clone(), profile, promotion)
            })
            .map_err(FramePipelineError::Graphics)
    })?
    .with_revision(revision);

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
    let _span = crate::perf_spans::Span::start(crate::perf_spans::Stage::PaintBuild);
    let mut records = Vec::new();
    let mut records_rich = false;
    let mut records_charge = 0;
    let fallbacks = state.cell_fallback_index();
    let content_sizes: BTreeMap<u64, crate::LayoutSize> = layout
        .placements
        .iter()
        .map(|placement| {
            (
                placement.id,
                crate::LayoutSize {
                    width: placement.content_rect.width,
                    height: placement.content_rect.height,
                },
            )
        })
        .collect();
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
        if if geometry.is_some() {
            fallbacks.ancestor(state, node_id).is_some()
        } else {
            fallbacks.replaced_child(state, node_id)
        } {
            continue;
        }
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
        // border color alone reserves no layout cell, so only a rounded box
        // draws it (see `computed_style`).
        let inherited = if inherits_background(node) {
            inherited_background(&state.nodes, node)
        } else {
            crate::PaintColor::default()
        };
        // Containing boxes resolve percentages as layout does: the owner's content box, or the
        // viewport for roots and overlays.
        let containing = placement
            .owner_id
            .filter(|_| !placement.is_overlay)
            .and_then(|owner| content_sizes.get(&owner).copied())
            .unwrap_or(crate::LayoutSize {
                width: layout.viewport.columns,
                height: layout.viewport.rows,
            });
        let lengths = PaintLengths::new(
            LayoutMapper::new(state.layout_limits()).with_pixel_metrics(state.cell_pixel_metrics),
            layout.viewport,
            Some(containing),
            geometry.is_some(),
        );
        let style = computed_style(
            node,
            placement,
            u32::from(geometry.is_some()),
            inherited,
            &lengths,
            rich_budget,
        )?;
        let scale = LengthScale::new(
            geometry.map_or(LengthScale::LOGICAL_PIXELS_PER_CELL_HEIGHT, |geometry| {
                geometry.identity().cell_dimensions().height()
            }),
        );
        // Outlines and extra shadow layers reach past the box without a bound the style knows.
        let extra_shadow = node.styles.contains_key(SHADOW_KEYS[1].0);
        let clip = style_clip(
            &style,
            bounds,
            clip,
            scale,
            node.styles.contains_key("outline-width") || extra_shadow,
        )?;
        records_rich |=
            style.paint().gradient().is_some() || style.paint().shadow().is_some() || extra_shadow;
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
            pixel: geometry.is_some(),
            hidden: is_hidden(&state.nodes, node),
            transformed: false,
            placement: *placement,
            node_id,
            style,
            bounds,
            content_bounds,
            clip,
            scale,
            levels: super::stacking::StackLevels::default(),
        });
    }
    super::stacking::assign_levels(state, &mut records);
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
    // Cells keep the layout box: only the pixel route moves and scales.
    if geometry.is_some() {
        for index in 0..records.len() {
            let is_child = records.get(index).is_some_and(|record| {
                record.placement.owner_id.is_some_and(|owner_id| normal_ids.contains(&owner_id))
                    && !record.placement.is_overlay
            });
            if !is_child {
                super::transform::apply(state, &mut records, &children, index, None);
            }
        }
    }
    let mut paint_nodes = RichPaintNodes::new();
    // CSS canvas propagation: the root element's background paints every
    // viewport cell that no element paints, beneath all other content.
    if let Some(root) = records.iter().find(|record| {
        !record.placement.is_overlay
            && state.nodes.get(&record.node_id).is_some_and(|node| node.parent.is_none())
    }) {
        let background = root.style.paint().background();
        let viewport = geometry.map_or_else(
            || PaintRect::new(0, 0, layout.viewport.columns, layout.viewport.rows),
            |geometry| paint_rect(geometry.device_bounds()),
        );
        // A root that already covers the viewport has nothing left to fill.
        if background.alpha != 0 && !contains_rect(root.bounds, viewport) {
            paint_nodes.push(
                PaintNode::rect(viewport, background).with_stacking(crate::StackingMetadata::new(
                    i32::MIN,
                    u64::MAX,
                    false,
                )),
                rich_budget,
            )?;
        }
    }
    for (index, record) in records.iter().enumerate() {
        let is_child =
            record.placement.owner_id.is_some_and(|owner_id| normal_ids.contains(&owner_id));
        if !is_child || record.placement.is_overlay {
            paint_nodes.extend(
                build_paint_nodes(state, &records, &children, index, &mut Vec::new(), rich_budget)?,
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
pub(super) fn align_to_cells(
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

/// Placement orders of the text anchors in `context` that its surface draws.
/// Paint entries a promoted context owns, in stacking order.
fn context_entries<'o, 'a>(
    context: &'o RasterPromotionContext,
    order: &'o PaintOrder<'a>,
) -> impl Iterator<Item = &'o crate::PaintOrderEntry<'a>> {
    order.entries().iter().filter(|entry| context.source_orders().contains(&entry.source_order))
}

fn drawn_text_orders(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    text: &TextRaster<'_>,
) -> Vec<u64> {
    order
        .entries()
        .iter()
        .filter(|entry| context.source_orders().contains(&entry.source_order))
        .filter(|entry| text.will_draw(order, entry))
        .map(|entry| entry.node.stacking().order)
        .collect()
}

/// Position of every paint node in global painter order. Analysis lists
/// entries with contexts nested atomically, each context ordered by z-index,
/// order hint and source order.
pub(super) fn painter_positions(order: &PaintOrder<'_>) -> BTreeMap<usize, usize> {
    order
        .entries()
        .iter()
        .enumerate()
        .map(|(position, entry)| (entry.source_order, position))
        .collect()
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

/// Direct raster groups, and the boxes (by placement order) whose insides cells fill.
type DirectGroups<'a> =
    (Vec<DirectRasterGroup<'a>>, Vec<(u64, crate::graphics_frame::CellInterior)>);

/// What the entries of one group share: the owner context, its z-index and order hint, and
/// the placement order of a moved flat box.
type GroupKey = (crate::PaintContextId, i32, u64, Option<u64>);

/// Direct paint grouped into surfaces per owner context.
///
/// A surface is stacked as a whole, so a group must not span an entry of
/// another surface: the walk in painter order starts a new group whenever a
/// promoted context or a group of another owner lies between two entries.
/// An opacity owner is the exception; its group opacity composites as one
/// surface, so all of its entries stay together.
///
/// A flat fill is cells unless an earlier box that is pixels as a whole lies under it; then it
/// is direct paint too, in the surface of the box when nothing else stacks between them.
fn direct_raster_groups<'a>(
    order: &PaintOrder<'a>,
    promotion: &crate::RasterPromotionPlan,
    promoted_source_orders: &BTreeSet<usize>,
    text: &TextRaster<'_>,
    (geometry, split): (&PixelGeometry, bool),
) -> Result<DirectGroups<'a>, FramePipelineError> {
    let mut surfaces = BTreeSet::new();
    let mut surface_bounds = BTreeMap::new();
    for context in promotion
        .promotions()
        .iter()
        .filter(|context| promotion_context_admitted(context, promotion, order, text))
    {
        let bounds = align_to_cells(context.bounds(), geometry.identity().cell_dimensions())?;
        surfaces.extend(context.source_orders().iter().copied());
        surface_bounds.extend(context.source_orders().iter().map(|source| (*source, bounds)));
    }
    let filled = cell_filled_boxes(
        order,
        geometry,
        split,
        |entry| {
            !promoted_source_orders.contains(&entry.source_order)
                && direct_graphics_required(*entry, order)
        },
        |entry| surface_bounds.get(&entry.source_order).copied(),
    )?;
    let mut groups: Vec<(GroupKey, Vec<crate::PaintOrderEntry<'a>>)> = Vec::new();
    // The group of the last surface met in painter order; `None` after a
    // promoted context.
    let mut last: Option<usize> = None;
    for entry in order.entries().iter().copied() {
        if surfaces.contains(&entry.source_order) {
            last = None;
            continue;
        }
        if promoted_source_orders.contains(&entry.source_order)
            || !(direct_graphics_required(entry, order)
                || filled.raised.contains(&entry.source_order))
        {
            continue;
        }
        let owner = opacity_owner_context(order, entry.context);
        let (z_index, order_hint) = order
            .context(owner)
            .map_or((entry.z_index, entry.order), |context| (context.z_index(), context.order()));
        // A translucent owner composites as one surface.
        let whole = order.context(owner).is_some_and(|context| {
            context.kind() == crate::PaintStackingContextKind::Opacity
                && context.opacity() != u8::MAX
        });
        // A flat box a transform moved (its paint has no arcs) is a surface of its own bounds.
        // In a surface shared with its neighbours it would return to cells whenever the
        // terminal defers that surface, and cells draw it where layout put it.
        let moved = match entry.node {
            PaintNode::RoundedRect(rect) if rect.radii.is_zero() && !whole => {
                Some(rect.stacking.order)
            }
            _ => None,
        };
        let key = (owner, z_index, order_hint, moved);
        let index = match last {
            Some(index) if groups[index].0 == key => index,
            _ => match groups.iter().position(|(existing, _)| *existing == key && whole) {
                Some(index) => index,
                None => {
                    groups.push((key, Vec::new()));
                    groups.len() - 1
                }
            },
        };
        groups[index].1.push(entry);
        last = Some(index);
    }
    let mut direct_groups = Vec::new();
    let mut interiors = Vec::new();
    for ((context, _, _, _), entries) in groups {
        // A group with translucent layers of its own composites as one surface. A translucent
        // descendant drawn as another surface does not: it blends over this group's cells.
        if split
            && effective_context_opacity(order, context) == u8::MAX
            && entries.iter().all(|entry| opacity_path(order, entry.context, context).is_empty())
        {
            let pixels = |entry: &crate::PaintOrderEntry<'a>| {
                surfaces.contains(&entry.source_order)
                    || (!promoted_source_orders.contains(&entry.source_order)
                        && (direct_graphics_required(*entry, order)
                            || filled.raised.contains(&entry.source_order)))
            };
            if let Some(parts) = split_group(context, &entries, order, geometry, &filled, &pixels)?
            {
                direct_groups.extend(parts.groups);
                interiors.extend(parts.interiors);
                continue;
            }
        }
        let Some(bounds) = direct_group_bounds(&entries)? else { continue };
        direct_groups.push(DirectRasterGroup {
            context,
            source_order: entries.iter().map(|entry| entry.source_order).min().unwrap_or(0),
            bounds,
            entries,
            inside: Vec::new(),
        });
    }
    Ok((direct_groups, interiors))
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

pub(super) fn context_is_descendant(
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
        let context_work = surface_work(
            context_pixels,
            order
                .entries()
                .iter()
                .filter(|entry| context.source_orders().contains(&entry.source_order))
                .map(|entry| entry.node),
        )?;
        work = checked_graphics_add(work, context_work, crate::GraphicsBudgetArithmetic::Count)?;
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
        let group_work = surface_work(entry_pixels, group.entries.iter().map(|entry| entry.node))?;
        work = checked_graphics_add(work, group_work, crate::GraphicsBudgetArithmetic::Count)?;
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

/// Work to raster one surface: clearing it once plus each node's own area.
/// Nodes rasterize within their own bounds, so a surface spanning the screen
/// must not cost its full area per node.
fn surface_work<'a>(
    surface_pixels: usize,
    nodes: impl Iterator<Item = &'a PaintNode>,
) -> Result<usize, FramePipelineError> {
    let mut work = surface_pixels;
    for node in nodes {
        let Some(own) = graphics_node_bounds(node)? else { continue };
        let own_pixels =
            (own.width as usize).checked_mul(own.height as usize).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::Count,
                    },
                ))
            })?;
        work = checked_graphics_add(work, own_pixels, crate::GraphicsBudgetArithmetic::Count)?;
    }
    Ok(work)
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
        PaintNode::Path(path) => Ok(Some(path.bounds)),
        PaintNode::Image(image) => Ok(image.decoded.as_ref().map(|_| image.bounds)),
        PaintNode::CellSurface(_)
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
        // Without arcs it is the fill of a transformed flat box, which cells cannot place.
        PaintNode::RoundedRect(_) => true,
        PaintNode::Image(image) => image.decoded.is_some(),
        PaintNode::Path(path) => path.is_drawable(),
        PaintNode::Gradient(_) | PaintNode::Shadow(_) => true,
        _ => false,
    }
}
