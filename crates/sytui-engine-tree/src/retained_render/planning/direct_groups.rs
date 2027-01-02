//! Direct raster groups and the opacity coverage they must preserve.

use super::{
    BTreeMap, BTreeSet, DirectRasterGroup, FramePipelineError, PaintNode, PaintOrder, PaintRect,
    SurfaceGrid, TextRaster, cell_filled_boxes, contains_rect, context_surface,
    direct_graphics_required, effective_context_opacity, graphics_node_bounds,
    opacity_owner_context, opacity_path, paint_rect, promotion_context_admitted, split_group,
    union_rect,
};

/// Direct raster groups, and the boxes (by placement order) whose insides cells fill.
pub(super) type DirectGroups<'a> = (Vec<DirectRasterGroup<'a>>, Vec<(u64, crate::CellInterior)>);

/// What the entries of one group share: the owner context, its z-index and order hint, and
/// the placement order of a flat box or a strip that is a surface of its own, with which strip it
/// is.
pub(super) type GroupKey = (crate::PaintContextId, i32, u64, Option<(u64, usize)>);

/// What names a surface that holds only `entry`, or only the flat box it is a part of.
///
/// A flat box a transform moved (its paint has no arcs) is a surface of its own bounds. In a
/// surface shared with its neighbours it would return to cells whenever the terminal defers that
/// surface, and cells draw it where layout put it. A strip beside cells is one too, so that what
/// lies between the strips costs nothing; a strip beside a fill that is pixels itself, one of the
/// placement orders `pictured`, goes where that fill goes.
///
/// The shade of a modal, a translucent fill over the whole `window`, is one as well. Shared with
/// the dialog it would be a picture of the window with the page blended into it; by itself it is
/// one colour, which takes next to nothing to send and keeps the pictures of the page.
fn alone(
    entry: crate::PaintOrderEntry<'_>,
    window: PaintRect,
    pictured: &std::cell::LazyCell<BTreeSet<u64>, impl FnOnce() -> BTreeSet<u64>>,
) -> Option<(u64, usize)> {
    if let PaintNode::Rect(rect) = entry.node {
        let shade = rect.fill.alpha != u8::MAX && contains_rect(rect.bounds, window);
        return shade.then_some((rect.stacking.order, 0));
    }
    let PaintNode::RoundedRect(rect) = entry.node else { return None };
    let order = rect.stacking.order;
    if rect.outline {
        None
    } else if rect.beside_cells {
        (rect.fill.alpha == u8::MAX && !pictured.contains(&order))
            .then_some((order, entry.source_order))
    } else {
        rect.radii.is_zero().then_some((order, 0))
    }
}

/// Direct paint grouped into surfaces per owner context.
///
/// A surface is stacked as a whole, so a group must not span an entry of
/// another surface: the walk in painter order starts a new group whenever a
/// promoted context or a group of another owner lies between two entries.
/// An opacity owner is the exception; its group opacity composites as one
/// surface, so all of its entries stay together.
///
/// A flat fill is cells unless an earlier box that is pixels as a whole, or an earlier text
/// picture, lies under it; then it is direct paint too, in the surface of the box when nothing
/// else stacks between them.
pub(super) fn direct_raster_groups<'a>(
    order: &PaintOrder<'a>,
    promotion: &crate::RasterPromotionPlan,
    promoted_source_orders: &BTreeSet<usize>,
    text: &TextRaster<'_>,
    (grid, split): (SurfaceGrid<'_>, bool),
) -> Result<DirectGroups<'a>, FramePipelineError> {
    let mut surfaces = BTreeSet::new();
    let mut surface_bounds = BTreeMap::new();
    for context in promotion
        .promotions()
        .iter()
        .filter(|context| promotion_context_admitted(context, promotion, order, text))
    {
        let bounds = context_surface(context, order, text, grid)?;
        surfaces.extend(context.source_orders().iter().copied());
        surface_bounds.extend(context.source_orders().iter().map(|source| (*source, bounds)));
    }
    let filled = cell_filled_boxes(
        order,
        grid,
        split,
        |entry| {
            !promoted_source_orders.contains(&entry.source_order)
                && direct_graphics_required(*entry, order)
        },
        |entry| surface_bounds.get(&entry.source_order).copied(),
        |entry| text.will_draw(order, entry),
    )?;
    // The placement orders whose flat fill is pixels.
    let pictured = std::cell::LazyCell::new(|| {
        let entries =
            filled.raised.iter().filter_map(|&raised| order.entry_with_source_order(raised));
        entries.map(|entry| entry.node.stacking().order).collect::<BTreeSet<u64>>()
    });
    let window = paint_rect(grid.geometry.device_bounds());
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
        let alone = if whole { None } else { alone(entry, window, &pictured) };
        let key = (owner, z_index, order_hint, alone);
        let index = match last {
            Some(index) if groups[index].0 == key => index,
            _ => {
                // Only a translucent owner comes back to an earlier group.
                let earlier = whole.then(|| groups.iter().position(|(known, _)| *known == key));
                if let Some(index) = earlier.flatten() {
                    index
                } else {
                    groups.push((key, Vec::new()));
                    groups.len() - 1
                }
            }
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
            if let Some(parts) = split_group(context, &entries, order, grid, &filled, &pixels)? {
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

pub(super) fn direct_group_bounds(
    entries: &[crate::PaintOrderEntry<'_>],
) -> Result<Option<PaintRect>, FramePipelineError> {
    entries
        .iter()
        .try_fold(None, |bounds, entry| Ok(union_rect(bounds, graphics_node_bounds(entry.node)?)))
}

pub(super) fn direct_group_opacity_coverage(
    group: &DirectRasterGroup<'_>,
    promotion: &crate::RasterPromotionPlan,
    (order, faded): (&PaintOrder<'_>, &[FadedContext]),
) -> Vec<u64> {
    let opacity_orders = opacity_orders_covered_by_context(order, faded, group.context);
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
            !direct_graphics_required(**entry, order) || promotion.falls_back(entry.source_order)
        })
    {
        return Vec::new();
    }
    opacity_orders
}

pub(super) fn direct_group_contexts_representable(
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

/// A translucent context and its paint order.
pub(super) type FadedContext = (crate::PaintContextId, u64);

pub(super) fn faded_contexts(order: &PaintOrder<'_>) -> Vec<FadedContext> {
    order
        .contexts()
        .iter()
        .filter(|context| {
            context.kind() == crate::PaintStackingContextKind::Opacity
                && context.opacity() != u8::MAX
        })
        .map(|context| (context.id(), context.order()))
        .collect()
}

pub(super) fn opacity_orders_covered_by_context(
    order: &PaintOrder<'_>,
    faded: &[FadedContext],
    root: crate::PaintContextId,
) -> Vec<u64> {
    faded
        .iter()
        .filter(|(context, _)| context_is_descendant(order, root, *context))
        .map(|(_, order)| *order)
        .collect()
}

pub(in super::super) fn context_is_descendant(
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
