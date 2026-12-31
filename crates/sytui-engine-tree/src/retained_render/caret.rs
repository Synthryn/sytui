//! The caret of the focused field as a picture of its own, where its text is one.
//!
//! The text stands between two rows and its letters between two columns, where the terminal's
//! cursor cannot go. A small image does: moving the caret moves the image, and nothing is sent
//! but its new place. The terminal's cursor follows it unseen, for the window of an input method.

use std::hash::Hash;

use super::flatten::repainted;
use super::lowering::{context_visible_bounds, effective_context_opacity, opacity_beside};
use super::model::{RasterizedContext, paint_rect};
use super::planning::SurfaceGrid;
use super::raster_key::RasterKey;
use super::rasterize::RasterResources;
use super::text::{Caret, TextRaster};
use crate::{
    FramePipelineError, GraphicsBudget, NativeTextAnchor, PaintContextId, PaintNode, PaintOrder,
    PaintOrderEntry, PaintRect, PictureCaret, RasterPromotionPlan,
};

/// The last place in the source order, past every node. The placement's id is one more, and tmux
/// keeps 24 bits of that.
const LAST_SOURCE_ORDER: usize = 0x00ff_fffe;

/// A place in the source order for a picture that no node paints. The parts of a cut surface are
/// numbered past the nodes too.
pub(super) fn free_source_order(items: &[RasterizedContext]) -> usize {
    let is_free = |id: &usize| items.iter().all(|item| item.source_order != *id);
    (0..=LAST_SOURCE_ORDER).rev().find(is_free).unwrap_or(LAST_SOURCE_ORDER)
}

/// Add the caret of the focused field to `items`, over the text it stands in and under whatever is
/// over that. Returned with the order of that text; `None` leaves the caret to the terminal's cursor.
pub(super) fn place(
    items: &mut Vec<RasterizedContext>,
    order: &PaintOrder<'_>,
    promotion: &RasterPromotionPlan,
    (grid, budget): (SurfaceGrid<'_>, GraphicsBudget),
    resources: &mut RasterResources<'_, '_>,
) -> Result<Option<(PictureCaret, u64)>, FramePipelineError> {
    let Some((position, entry, anchor)) = focused_text(order, resources.text) else {
        return Ok(None);
    };
    let on_cells = !resources.text.will_draw(order, entry)
        || promotion.fallbacks().iter().any(|text| text.source_order() == entry.source_order);
    let room = budget.max_placements.min(budget.max_resources).min(budget.max_surfaces);
    if on_cells || items.len() >= room {
        return Ok(None);
    }
    let Some(caret) = resources.text.caret(anchor)? else { return Ok(None) };
    let Caret { bounds, color: [red, green, blue], alpha } = caret;
    let text = entry.node.stacking().order;
    let device = paint_rect(grid.geometry.device_bounds());
    let opacity = effective_context_opacity(order, entry.context);
    let shown = context_visible_bounds(order, entry.context, bounds, device)?;
    let Some(shown) = shown.filter(|_| opacity != 0) else {
        return Ok(Some((PictureCaret::Unseen, text)));
    };
    if is_covered(order, (position, entry.context), shown)? {
        return Ok(Some((PictureCaret::Unseen, text)));
    }
    let surface = grid.surface(bounds)?;
    let alpha = u8::try_from(u32::from(alpha) * u32::from(opacity) / 255).unwrap_or(u8::MAX);
    let pixel = [red, green, blue, alpha];
    let inset = (bounds.x.abs_diff(surface.x), bounds.y.abs_diff(surface.y));
    let key = RasterKey::derived(|hasher| {
        "caret".hash(hasher);
        pixel.hash(hasher);
        inset.hash(hasher);
        (bounds.width, bounds.height, surface.width, surface.height).hash(hasher);
    });
    let resource = repainted(surface, key, resources.cache, || {
        let inside = |at: u32, start: u32, length: u32| (start..start + length).contains(&at);
        let rows = (0..surface.height).flat_map(|y| (0..surface.width).map(move |x| (x, y)));
        let pixels = rows.map(|(x, y)| {
            let caret = inside(x, inset.0, bounds.width) && inside(y, inset.1, bounds.height);
            if caret { pixel } else { [0; 4] }
        });
        Some(pixels.flatten().collect())
    })?;
    let Some(resource) = resource else { return Ok(None) };
    let source_order = free_source_order(items);
    let caret = RasterizedContext {
        source_order,
        painter_position: position,
        visible: context_visible_bounds(order, entry.context, surface, device)?,
        opacity_orders: Vec::new(),
        text_orders: Vec::new(),
        placement_orders: Vec::new(),
        bounds: surface,
        resource,
        inside: [Vec::new(), Vec::new(), Vec::new()],
    };
    let above = items.partition_point(|item| item.painter_position <= position);
    items.insert(above, caret);
    Ok(Some((PictureCaret::Drawn(source_order), text)))
}

/// The text of the focused field, and its painter position.
pub(super) fn focused_text<'o, 'a>(
    order: &'o PaintOrder<'a>,
    text: &TextRaster<'_>,
) -> Option<(usize, &'o PaintOrderEntry<'a>, &'a NativeTextAnchor)> {
    order.entries().iter().enumerate().rev().find_map(|(position, entry)| {
        let PaintNode::NativeTextAnchor(anchor) = entry.node else { return None };
        text.is_focused(anchor).then_some((position, entry, anchor))
    })
}

/// Whether an opaque box painted after the field, at `position` in `field`, lies over `caret`. Cells
/// may draw that box, and every picture is above the cells. In a translucent parent of both, the box
/// hides the field as it does in an opaque one.
fn is_covered(
    order: &PaintOrder<'_>,
    (position, field): (usize, PaintContextId),
    caret: PaintRect,
) -> Result<bool, FramePipelineError> {
    for entry in &order.entries()[position + 1..] {
        let (bounds, fill) = match entry.node {
            // Borders and outlines are lines around what they leave open.
            PaintNode::Rect(rect) if rect.border_edge.is_none() => (rect.bounds, rect.fill),
            PaintNode::RoundedRect(rect) if rect.stroke == 0 => (rect.bounds, rect.fill),
            _ => continue,
        };
        if fill.alpha == u8::MAX
            && opacity_beside(order, entry.context, field) == u8::MAX
            && context_visible_bounds(order, entry.context, bounds, caret)?.is_some()
        {
            return Ok(true);
        }
    }
    Ok(false)
}
