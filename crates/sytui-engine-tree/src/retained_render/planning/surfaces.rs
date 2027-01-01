//! Steps of graphics planning after promotion: surface candidates, their placements and damage.

use std::collections::BTreeSet;

use super::super::corner_split::{holes, inside_orders};
use super::super::damage::{coalesce_damage, damage_regions, placement_damage_bounds};
use super::super::lowering::{context_clip_until, context_visible_bounds};
use super::super::model::{
    DirectRasterGroup, RasterizedContext, Shared, intersect_rect, paint_rect, union_rect,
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
use super::{
    SurfaceGrid, context_entries, context_surface, drawn_text_orders, first_painter_position,
    graphics_node_bounds,
};
use crate::{
    EngineError, FramePipelineError, GraphicsBudget, GraphicsFramePlacement, GraphicsFramePlan,
    PaintNode, PaintOrder, PaintOrderEntry, PaintRect, PixelGeometry,
};

/// The direct raster groups. Splitting trades pixels for placements; a frame the split would
/// push past its budget keeps whole groups, and so does a palette of few colors: its cells would
/// not match the corners.
pub(super) fn direct_groups_within_budget<'a>(
    order: &PaintOrder<'a>,
    promotion: &crate::RasterPromotionPlan,
    promoted_source_orders: &BTreeSet<usize>,
    text: &TextRaster<'_>,
    (grid, budget): (SurfaceGrid<'_>, GraphicsBudget),
) -> Result<DirectGroups<'a>, FramePipelineError> {
    let whole =
        || direct_raster_groups(order, promotion, promoted_source_orders, text, (grid, false));
    if text.cells_have_few_colors() {
        return whole();
    }
    let split = direct_raster_groups(order, promotion, promoted_source_orders, text, (grid, true))?;
    let count = promotion.promotions().len().saturating_add(split.0.len());
    if count > budget.max_placements.min(budget.max_resources).min(budget.max_surfaces) {
        whole()
    } else {
        Ok(split)
    }
}

/// The screen a frame shows, and the parts it takes of surfaces much larger than itself.
///
/// A surface up to [`Screen::WHOLE`] screens long, or short in itself, is one image, which scrolls
/// without being drawn again. A longer one, like the border of a long list, is a grid of parts
/// from its own corner, of which only those on screen are drawn: its images take as much as the
/// screen does, however long the box is, and scrolling draws one more part at a time.
struct Screen<'a, 'o> {
    order: &'a PaintOrder<'o>,
    device: PaintRect,
    cell: crate::PixelDimensions,
}

impl<'a, 'o> Screen<'a, 'o> {
    const WHOLE: u32 = 2;
    /// The length in pixels below which cutting a surface saves nothing worth its parts.
    const SHORT: u32 = 2_048;
    /// Parts to a screen of a surface that stays as it is while it scrolls.
    const PARTS: u32 = 4;
    /// Parts to a screen of one that changes at the edges of its view.
    const CHANGING_PARTS: u32 = 16;
    /// Parts along an axis that have identities of their own; more than are ever on screen.
    const IDENTITIES: usize = 32;

    fn new(order: &'a PaintOrder<'o>, grid: SurfaceGrid<'_>) -> Self {
        Self { order, device: paint_rect(grid.geometry.device_bounds()), cell: grid.cell() }
    }

    /// The width and height of a part, of which `parts` cover the screen, in whole cells.
    fn part(&self, parts: u32) -> (u32, u32) {
        let part = |length: u32, cell: u32| length.div_ceil(cell).div_ceil(parts).max(1) * cell;
        let (width, height) = (self.cell.width().max(1), self.cell.height().max(1));
        (part(self.device.width, width), part(self.device.height, height))
    }

    /// The images that show `surface`, each with the identity of its placement. `owner` is the
    /// identity of the surface as a whole and the context it is drawn in.
    fn parts(
        &self,
        surface: PaintRect,
        owner: (usize, crate::PaintContextId),
    ) -> Result<Vec<(usize, PaintRect)>, FramePipelineError> {
        let long =
            |length: u32, screen: u32| length > screen.saturating_mul(Self::WHOLE).max(Self::SHORT);
        let (width, height) = self.part(Self::PARTS);
        let across = long(surface.width, self.device.width).then_some(width);
        let down = long(surface.height, self.device.height).then_some(height);
        if across.is_none() && down.is_none() {
            return Ok(vec![(owner.0, surface)]);
        }
        self.cut(surface, (across, down), owner)
    }

    /// The images that show a promoted context. What scrolls into its view or out of it changes
    /// the pixels near the edge of that view, so a context that runs past it is cut along the way
    /// it scrolls even when it is short: the parts between the edges stay the images they were.
    /// One text alone has nothing between its edges that could stay.
    fn context_parts(
        &self,
        context: &crate::RasterPromotionContext,
        text: &TextRaster<'_>,
        grid: SurfaceGrid<'_>,
    ) -> Result<Vec<(usize, PaintRect)>, FramePipelineError> {
        let owner = (context.source_order(), context.context());
        let shown = context_surface(context, self.order, text, grid)?;
        let texts =
            context_entries(context, self.order).filter(|entry| text.drawn(entry).is_some());
        if texts.take(2).count() < 2 {
            return self.parts(shown, owner);
        }
        let whole = grid.surface(whole_context(context, self.order, shown)?)?;
        let (width, height) = self.part(Self::CHANGING_PARTS);
        // One way only: a grid of small parts would be too many images.
        if whole.height > shown.height {
            let surface = PaintRect::new(shown.x, whole.y, shown.width, whole.height);
            self.cut(surface, (None, Some(height)), owner)
        } else if whole.width > shown.width {
            let surface = PaintRect::new(whole.x, shown.y, whole.width, shown.height);
            self.cut(surface, (Some(width), None), owner)
        } else {
            self.parts(shown, owner)
        }
    }

    /// The parts of `surface` on screen, cut at multiples of the lengths of `(across, down)`.
    fn cut(
        &self,
        surface: PaintRect,
        (across, down): (Option<u32>, Option<u32>),
        (source_order, context): (usize, crate::PaintContextId),
    ) -> Result<Vec<(usize, PaintRect)>, FramePipelineError> {
        let Some(shown) = context_visible_bounds(self.order, context, surface, self.device)? else {
            return Ok(Vec::new());
        };
        let columns = across.map_or_else(
            || vec![(0, surface.x, surface.width)],
            |part| spans((surface.x, surface.width), (shown.x, shown.width), part),
        );
        let rows = down.map_or_else(
            || vec![(0, surface.y, surface.height)],
            |part| spans((surface.y, surface.height), (shown.y, shown.height), part),
        );
        // Past every paint node and every surface `corner_split` made from one.
        let nodes = self.order.entries().iter().map(|entry| entry.source_order).max();
        let base = nodes.unwrap_or(0).saturating_add(2).saturating_mul(8);
        let first = base.saturating_add(
            source_order.saturating_mul(Self::IDENTITIES).saturating_mul(Self::IDENTITIES),
        );
        Ok(rows
            .iter()
            .flat_map(|&(row, y, height)| {
                columns.iter().map(move |&(column, x, width)| {
                    let part =
                        row % Self::IDENTITIES * Self::IDENTITIES + column % Self::IDENTITIES;
                    (first.saturating_add(part), PaintRect::new(x, y, width, height))
                })
            })
            .collect())
    }
}

/// `shown`, the part of a promoted context inside its view, and all that the context paints past
/// that view. What a clip within the context cuts off is not part of it.
fn whole_context(
    context: &crate::RasterPromotionContext,
    order: &PaintOrder<'_>,
    shown: PaintRect,
) -> Result<PaintRect, FramePipelineError> {
    let mut whole = Some(shown);
    for entry in context_entries(context, order) {
        let own = match entry.node {
            PaintNode::NativeTextAnchor(anchor) => Some(anchor.bounds),
            node => graphics_node_bounds(node)?,
        };
        let Some(mut own) = own else { continue };
        if let Some(clip) = context_clip_until(order, entry.context, Some(context.context()))? {
            let kept = clip.resolve(own).map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.message()))
            })?;
            let Some(kept) = kept.visible_bounds() else { continue };
            own = kept;
        }
        whole = union_rect(whole, Some(own));
    }
    Ok(whole.unwrap_or(shown))
}

/// The parts of `size` a length is cut into, from its `start`, that reach into `shown`: the index,
/// start and length of each.
fn spans(
    (start, length): (i32, u32),
    (shown, shown_length): (i32, u32),
    size: u32,
) -> Vec<(usize, i32, u32)> {
    let from = shown.saturating_sub(start).max(0).unsigned_abs();
    let first = from / size;
    let last = from.saturating_add(shown_length).min(length).div_ceil(size);
    (first..last)
        .map(|index| {
            let at = index * size;
            let index = usize::try_from(index).unwrap_or(usize::MAX);
            (index, start.saturating_add_unsigned(at), size.min(length - at))
        })
        .collect()
}

/// Identity first: every group is addressed by its content before any pixel work, and only
/// content the cache has not seen is rasterized.
pub(super) fn raster_candidates<'p, 'o>(
    promotion: &'p crate::RasterPromotionPlan,
    order: &PaintOrder<'o>,
    direct_graphics: &'p [DirectRasterGroup<'o>],
    text: &TextRaster<'_>,
    grid: SurfaceGrid<'_>,
) -> Result<Vec<Candidate<'p, 'o>>, FramePipelineError> {
    let mut candidates = Vec::new();
    let screen = Screen::new(order, grid);
    for context in promotion.promotions() {
        // A context is atomic at the graphics boundary: if any native text in its source span
        // fell back, keeping only the graphical subset would reorder or hide the cell fallback.
        if context.source_orders().iter().any(|source_order| {
            promotion.fallbacks().iter().any(|fallback| fallback.source_order() == *source_order)
        }) {
            continue;
        }
        if !super::super::lowering::context_has_raster_output(context, order, text) {
            continue;
        }
        for (source_order, bounds) in screen.context_parts(context, text, grid)? {
            let holes = holes(direct_graphics, order, context.context(), bounds);
            let key = raster_key(
                context_entries(context, order),
                context.context(),
                bounds,
                order,
                Some(text),
                grid.cell(),
                Shared { corner: false, holes: &holes },
            );
            let source = Source::Context(context);
            candidates.push(Candidate { source, source_order, bounds, key, holes });
        }
    }
    for group in direct_graphics {
        let surface = grid.surface(group.bounds)?;
        for (source_order, bounds) in screen.parts(surface, (group.source_order, group.context))? {
            let holes = holes(direct_graphics, order, group.context, bounds);
            let key = raster_key(
                group.drawn(order).iter(),
                group.context,
                bounds,
                order,
                Some(text),
                grid.cell(),
                Shared { corner: !group.inside.is_empty(), holes: &holes },
            );
            let source = Source::Group(group);
            candidates.push(Candidate { source, source_order, bounds, key, holes });
        }
    }
    Ok(candidates)
}

const fn is_outer_shadow(node: &PaintNode) -> bool {
    matches!(node, PaintNode::Shadow(shadow) if !shadow.inset)
}

/// The placement orders of which a picture draws more than the shadow around the box.
fn boxes_in_pictures(
    candidates: &[Candidate<'_, '_>],
    outputs: &[RasterOutput],
    order: &PaintOrder<'_>,
) -> BTreeSet<u64> {
    let mut boxes = BTreeSet::new();
    let mut add = |entry: &PaintOrderEntry<'_>| {
        if !is_outer_shadow(entry.node) {
            boxes.insert(entry.node.stacking().order);
        }
    };
    for (candidate, output) in candidates.iter().zip(outputs) {
        if !matches!(output, RasterOutput::Surface { .. }) {
            continue;
        }
        match candidate.source {
            Source::Context(context) => context_entries(context, order).for_each(&mut add),
            Source::Group(group) => group.entries.iter().for_each(&mut add),
        }
    }
    boxes
}

/// The surfaces that rasterized to pixels, in the painter order of the nodes they own.
pub(super) fn rasterized_contexts(
    candidates: &[Candidate<'_, '_>],
    outputs: Vec<RasterOutput>,
    order: &PaintOrder<'_>,
    promotion: &crate::RasterPromotionPlan,
    (geometry, text): (&PixelGeometry, &TextRaster<'_>),
) -> Result<Vec<RasterizedContext>, FramePipelineError> {
    let device = paint_rect(geometry.device_bounds());
    let mut raster_items = Vec::new();
    let boxes = boxes_in_pictures(candidates, &outputs, order);
    // A box is in the picture of itself: while the one of its shadow is on its way, cells would
    // draw the border of the box a second time.
    let owned = |entries: &mut dyn Iterator<Item = &PaintOrderEntry<'_>>| -> Vec<u64> {
        entries
            .map(|entry| (entry, entry.node.stacking().order))
            .filter(|(entry, order)| !is_outer_shadow(entry.node) || !boxes.contains(order))
            .map(|(_, order)| order)
            .collect()
    };
    for (candidate, output) in candidates.iter().zip(outputs) {
        let RasterOutput::Surface { resource, .. } = output else { continue };
        let visible =
            context_visible_bounds(order, candidate.source.context(), candidate.bounds, device)?;
        let bounds = candidate.bounds;
        raster_items.push(match candidate.source {
            Source::Context(context) => RasterizedContext {
                source_order: candidate.source_order,
                painter_position: first_painter_position(
                    order,
                    context.source_orders().iter().copied(),
                ),
                visible,
                opacity_orders: opacity_orders_covered_by_context(order, context.context()),
                text_orders: drawn_text_orders(context, order, text),
                placement_orders: owned(&mut context_entries(context, order)),
                bounds,
                resource,
                inside: [Vec::new(), Vec::new(), Vec::new()],
            },
            Source::Group(group) => RasterizedContext {
                source_order: candidate.source_order,
                painter_position: first_painter_position(
                    order,
                    group.entries.iter().map(|entry| entry.source_order),
                ),
                visible,
                opacity_orders: direct_group_opacity_coverage(group, promotion, order),
                text_orders: Vec::new(),
                placement_orders: owned(&mut group.entries.iter()),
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

/// The placement orders of the texts surfaces would draw, had a clip not cut off all their ink.
/// Their cells may still be inside that clip, and would show the letters in the terminal's font.
pub(super) fn unseen_texts(
    candidates: &[Candidate<'_, '_>],
    outputs: &[RasterOutput],
    (order, promotion): (&PaintOrder<'_>, &crate::RasterPromotionPlan),
    geometry: &PixelGeometry,
    text: &mut TextRaster<'_>,
) -> Result<BTreeSet<u64>, FramePipelineError> {
    let device = paint_rect(geometry.device_bounds());
    let mut unseen = BTreeSet::new();
    // A text outside its clip is in no surface.
    for entry in order.entries() {
        let (Some(drawn), PaintNode::NativeTextAnchor(anchor)) = (text.drawn(entry), entry.node)
        else {
            continue;
        };
        let in_cells = |source_order: usize| {
            promotion.fallbacks().iter().any(|fallback| fallback.source_order() == source_order)
        };
        let ink = drawn.grow(anchor.bounds);
        if context_visible_bounds(order, entry.context, ink, device)?.is_none()
            && !in_cells(entry.source_order)
        {
            unseen.insert(anchor.stacking.order);
        }
    }
    // One that only blank rows of are left is in a surface without a pixel.
    for (candidate, output) in candidates.iter().zip(outputs) {
        let (Source::Context(context), RasterOutput::Blank) = (&candidate.source, output) else {
            continue;
        };
        for entry in context_entries(context, order) {
            if let PaintNode::NativeTextAnchor(anchor) = entry.node
                && text.drawn(entry).is_some()
                && !unseen.contains(&anchor.stacking.order)
                && text.has_ink(anchor)?
            {
                unseen.insert(anchor.stacking.order);
            }
        }
    }
    Ok(unseen)
}

/// Record the placement at `source_order` as what draws these paint, opacity and text orders. One
/// drawn by several surfaces belongs to the first that shows, whose image the terminal may defer.
fn cover(
    plan: &mut GraphicsFramePlan,
    shown: &mut [BTreeSet<u64>; 3],
    orders: [&Vec<u64>; 3],
    (source_order, visible): (usize, bool),
) {
    let record = [
        GraphicsFramePlan::record_raster_coverage,
        GraphicsFramePlan::record_opacity_raster_coverage,
        GraphicsFramePlan::record_text_raster_coverage,
    ];
    for ((orders, shown), record) in orders.into_iter().zip(shown).zip(record) {
        for &order in orders {
            if !shown.contains(&order) {
                record(plan, order, source_order);
            }
            if visible {
                shown.insert(order);
            }
        }
    }
}

pub(super) fn place_rasters(
    plan: &mut GraphicsFramePlan,
    raster_items: &[RasterizedContext],
    cell_interiors: &[(u64, crate::CellInterior)],
) -> Result<(), FramePipelineError> {
    let mut inside = Vec::new();
    let mut shown = [BTreeSet::new(), BTreeSet::new(), BTreeSet::new()];
    for (rank, item) in raster_items.iter().enumerate() {
        let source_order = item.source_order;
        let placement_id = u64::try_from(source_order)
            .ok()
            .and_then(|value| value.checked_add(1))
            .unwrap_or(u64::MAX);
        // Resources are content-addressed: a surface that only moves keeps its
        // identity, so the terminal re-places it instead of uploading it again,
        // and identical surfaces share one upload.
        let bounds = item.bounds;
        let reference = item.resource.resource();
        plan.push_resource(item.resource.clone()).map_err(FramePipelineError::Graphics)?;
        // The surface covers its whole destination; the terminal adapter
        // derives the source crop for the visible part itself.
        let placement = GraphicsFramePlacement::new(placement_id, reference, bounds)
            .with_visible_destination(item.visible)
            .with_z_index(i32::try_from(rank).unwrap_or(i32::MAX))
            .with_source_order(source_order);
        plan.push_placement(placement).map_err(FramePipelineError::Graphics)?;
        let orders = [&item.placement_orders, &item.opacity_orders, &item.text_orders];
        cover(plan, &mut shown, orders, (source_order, item.visible.is_some()));
        if item.inside.iter().any(|orders| !orders.is_empty()) {
            inside.push((source_order, item));
        }
    }
    // A corner surface covers the paint it draws for a surface its block left nothing of.
    for (source_order, item) in inside {
        cover(plan, &mut shown, item.inside.each_ref(), (source_order, item.visible.is_some()));
    }

    for (order, interior) in cell_interiors {
        plan.record_cell_interior(*order, interior.clone());
    }
    Ok(())
}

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
