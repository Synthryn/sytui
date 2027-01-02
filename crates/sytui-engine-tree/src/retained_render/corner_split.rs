//! Corner-only pixels for opaque rounded boxes.
//!
//! A rounded box needs pixels only in the cells its arcs pass through. A direct
//! raster group that holds such a box is split into one small surface per
//! cluster of those cells, and the cell layer fills the rest of the box. Every
//! other entry keeps its whole bounds as pixels.
//!
//! Images sit above cell backgrounds, so a corner cell keeps the color behind
//! the box and the arc's transparent pixels show it. For the same reason a box
//! with an image beneath it (a shadow, a gradient, a translucent scrim) stays
//! whole pixels: its cells would be hidden under that image.
//!
//! A terminal that continues the first and last column into its window margin would show the
//! fill beside such an arc, outside the box. There the box's whole outermost column joins its
//! corner blocks.

use super::lowering::{effective_context_opacity, opacity_path, scope_shapes};
use super::model::{DirectRasterGroup, intersect_rect, paint_rect, union_rect};
use super::planning::{SurfaceGrid, align_to_cells, context_is_descendant, graphics_node_bounds};
use std::collections::{BTreeMap, BTreeSet};

use crate::CellInterior;
use crate::RasterClipShape;
use crate::{
    CornerRadii, FramePipelineError, NearbyEntries, PaintClipShape, PaintContextId, PaintNode,
    PaintOrder, PaintOrderEntry, PaintRect, PaintStackingContextKind, PaintTransform,
};
use crate::{arcs_clear_of, corner_squares};

/// The boxes of a frame that cells fill, by source order: their corner
/// blocks in pixels and their cells.
pub(super) struct CellFilledBoxes {
    boxes: BTreeMap<usize, (Vec<PaintRect>, CellInterior)>,
    /// Opaque flat fills (by source order) that show over the pixels of an earlier box. Their
    /// cells would be hidden under that image, so they are pixels too.
    pub(super) raised: BTreeSet<usize>,
    /// The first placement identity past every paint node: a split surface has
    /// no node of its own.
    base: usize,
}

/// The bounds the pixels of `node` fill, hiding the cells beneath. A drop shadow lies under
/// its whole box. A translucent flat fill, a border ring, an inset shadow and a vector path
/// leave the cells inside their bounds showing.
fn filled_bounds(node: &PaintNode) -> Option<PaintRect> {
    match node {
        PaintNode::RoundedRect(rect) => {
            (rect.stroke == 0 && rect.fill.alpha != 0).then_some(rect.bounds)
        }
        PaintNode::Gradient(gradient) => Some(gradient.bounds),
        PaintNode::Image(image) => image.decoded.as_ref().map(|_| image.bounds),
        PaintNode::Shadow(shadow) => {
            (!shadow.inset && shadow.color.alpha != 0).then_some(shadow.bounds)
        }
        _ => None,
    }
}

/// Parts of the screen met so far, found by where they are.
struct Areas {
    areas: Vec<PaintRect>,
    nearby: NearbyEntries,
}

impl Areas {
    fn new(grid: SurfaceGrid<'_>) -> Self {
        let screen = paint_rect(grid.geometry.device_bounds());
        Self { areas: Vec::new(), nearby: NearbyEntries::on_page(screen) }
    }

    fn extend(&mut self, areas: impl IntoIterator<Item = PaintRect>) {
        for area in areas {
            self.nearby.add(self.areas.len(), Some(area));
            self.areas.push(area);
        }
    }

    fn near(&self, area: PaintRect) -> impl Iterator<Item = PaintRect> + '_ {
        self.nearby.around(Some(area)).map(|index| self.areas[index])
    }

    fn meet(&self, area: PaintRect) -> bool {
        self.near(area).any(|other| intersect_rect(other, area).is_some())
    }
}

/// Decide in painter order which rounded boxes cells fill (none unless `split`) and which
/// flat fills an earlier picture hides. `direct` says whether an entry is direct graphics;
/// `surface` gives the bounds of the promoted surface an entry is drawn into, if any, and
/// `pictured` whether that surface draws the entry's text.
pub(super) fn cell_filled_boxes<'a>(
    order: &PaintOrder<'a>,
    grid: SurfaceGrid<'_>,
    split: bool,
    direct: impl Fn(&PaintOrderEntry<'a>) -> bool,
    surface: impl Fn(&PaintOrderEntry<'a>) -> Option<PaintRect>,
    pictured: impl Fn(&PaintOrderEntry<'a>) -> bool,
) -> Result<CellFilledBoxes, FramePipelineError> {
    let mut boxes = BTreeMap::new();
    let mut raised = BTreeSet::new();
    // Every image painted so far.
    let mut beneath = Areas::new(grid);
    // The bounds pixels fill so far: a cell fill over one of them would not show.
    let mut filled = Areas::new(grid);
    // The cell-filled boxes with their context, until a window over them draws them in pixels.
    let mut cell_boxes: Vec<(PaintContextId, PaintRect)> = Vec::new();
    // A translucent border edge or an inset shadow is an image that claims its box's whole
    // placement from the cells, so the box's own opaque fill must be pixels in the same image.
    let edged: BTreeSet<u64> = order
        .entries()
        .iter()
        .filter(|entry| direct(entry))
        .filter_map(|entry| match entry.node {
            PaintNode::Rect(rect) if rect.border_edge.is_some() => Some(rect.stacking.order),
            PaintNode::Shadow(shadow) if shadow.inset => Some(shadow.stacking.order),
            _ => None,
        })
        .collect();
    let mut base = 0;
    for entry in order.entries() {
        base = base.max(entry.source_order + 1);
        if let Some(bounds) = surface(entry) {
            if !beneath.near(bounds).any(|window| window == bounds) {
                beneath.extend([bounds]);
            }
            // A text picture stays above cell backgrounds, so a later fill over it is pixels too.
            if let PaintNode::NativeTextAnchor(anchor) = entry.node
                && pictured(entry)
            {
                filled.extend(visible(order, entry.context, anchor.bounds));
            }
            continue;
        }
        if !direct(entry) {
            // A border edge is a line the cells draw as glyphs, which show over an image.
            let PaintNode::Rect(rect) = entry.node else { continue };
            let shown = visible(order, entry.context, rect.bounds);
            let hidden = || shown.is_some_and(|shown| filled.meet(shown));
            if rect.border_edge.is_none()
                && rect.fill.alpha == u8::MAX
                && (edged.contains(&rect.stacking.order) || hidden())
            {
                raised.insert(entry.source_order);
                beneath.extend([grid.surface(rect.bounds)?]);
                filled.extend(shown);
            }
            continue;
        }
        let Some(bounds) = graphics_node_bounds(entry.node)? else { continue };
        match corner_blocks(entry, order, grid).filter(|_| split) {
            Some((blocks, interior)) if !beneath.meet(bounds) => {
                // A later fill may cross an outermost column, and would not show over its picture.
                let columns = blocks.iter().filter(|block| grid.reaches_margin(**block));
                filled.extend(columns.filter_map(|block| visible(order, entry.context, *block)));
                beneath.extend(blocks.iter().copied());
                cell_boxes.push((entry.context, bounds));
                boxes.insert(entry.source_order, (blocks, interior));
            }
            _ => {
                let window = grid.surface(bounds)?;
                // Windows merge, and a surface draws every box it touches in pixels over the
                // cells, so a box under this one is a fill that hides what cells put over it.
                cell_boxes.retain(|&(context, under)| {
                    let Some(drawn) = intersect_rect(under, window) else { return true };
                    filled.extend(visible(order, context, drawn));
                    false
                });
                beneath.extend([window]);
                let shown = |bounds| visible(order, entry.context, bounds);
                filled.extend(filled_bounds(entry.node).and_then(shown));
            }
        }
    }
    Ok(CellFilledBoxes { boxes, raised, base })
}

/// The surfaces of one split group and the boxes its cells fill.
pub(super) struct SplitGroup<'a> {
    pub(super) groups: Vec<DirectRasterGroup<'a>>,
    /// Stacking order of every box the cell layer fills, with its bounds and
    /// corner blocks in cells.
    pub(super) interiors: Vec<(u64, CellInterior)>,
}

/// Whether the arcs of a box with `radii` pass clear of the part of `inner`
/// inside it. A scrolled box may reach past its clip, and only what the bounding
/// rectangle of the clip keeps is drawn, by cells and pixels alike.
fn solid_over(bounds: PaintRect, radii: CornerRadii, inner: PaintRect) -> bool {
    intersect_rect(bounds, inner).is_none_or(|kept| arcs_clear_of(bounds, radii, kept))
}

/// Whether cells clip `bounds` with `radii` exactly as `shape` does: a
/// rectangle, the box's own rounding, or a rounded ancestor whose arcs pass
/// clear of the box.
fn clip_is_cell_exact(shape: &RasterClipShape<'_>, bounds: PaintRect, radii: CornerRadii) -> bool {
    let clip = match shape {
        RasterClipShape::Rect(_) => return true,
        RasterClipShape::Paint(clip) => clip,
    };
    if clip.transform() != PaintTransform::identity() {
        return false;
    }
    match clip.shape() {
        PaintClipShape::Rect(_) => true,
        PaintClipShape::RoundedRect { bounds: clip_bounds, radii: clip_radii } => {
            (clip_bounds == bounds && clip_radii == radii)
                || solid_over(clip_bounds, clip_radii, bounds)
        }
        PaintClipShape::Empty => false,
    }
}

/// Join the blocks in each outermost column of the window into one as tall as the box, where the
/// terminal continues that column into its margin. A side without a rounded corner has none: its
/// fill runs on to the window's edge.
fn join_edge_columns(blocks: &mut Vec<PaintRect>, bounds: PaintRect, grid: SurfaceGrid<'_>) {
    let (at_edge, inside): (Vec<_>, Vec<_>) =
        blocks.iter().copied().partition(|block| grid.reaches_margin(*block));
    *blocks = inside;
    for block in at_edge {
        let column = PaintRect::new(block.x, bounds.y, block.width, bounds.height);
        if !blocks.contains(&column) {
            blocks.push(column);
        }
    }
}

/// The corner blocks of a box cells can fill, in pixels, and the box in cells.
///
/// Cells can stand in for the inside of a box only when they cover exactly its
/// pixels: the box is opaque, sits where layout put it on the cell grid (a
/// transform moves only the pixels), and no clip cuts it in a way cells cannot.
fn corner_blocks(
    entry: &PaintOrderEntry<'_>,
    order: &PaintOrder<'_>,
    grid: SurfaceGrid<'_>,
) -> Option<(Vec<PaintRect>, CellInterior)> {
    let PaintNode::RoundedRect(rect) = entry.node else { return None };
    let geometry = grid.geometry;
    let cell = geometry.identity().cell_dimensions();
    let bounds = rect.bounds;
    let layout_box = usize::try_from(rect.stacking.order)
        .ok()
        .and_then(|placement| geometry.placements().get(placement))
        .map(|placement| paint_rect(placement.rect().device()));
    let (cell_width, cell_height) = (cell.width(), cell.height());
    let (step_x, step_y) = (i32::try_from(cell_width).ok()?, i32::try_from(cell_height).ok()?);
    if layout_box != Some(bounds)
        || cell_width == 0
        || cell_height == 0
        || rect.stroke != 0
        || rect.fill.alpha != u8::MAX
        || rect.radii.is_zero()
        || bounds.x.rem_euclid(step_x) != 0
        || bounds.y.rem_euclid(step_y) != 0
        || bounds.width % cell_width != 0
        || bounds.height % cell_height != 0
        || effective_context_opacity(order, entry.context) != u8::MAX
        || !scope_shapes(order, entry.context, None)
            .iter()
            .all(|shape| clip_is_cell_exact(shape, bounds, rect.radii))
    {
        return None;
    }
    let mut current = Some(entry.context);
    while let Some(id) = current {
        let Some(context) = order.context(id) else { break };
        if context.kind() == PaintStackingContextKind::Transform {
            return None;
        }
        current = context.parent();
    }
    // A block is the whole cells its corner square touches.
    let mut blocks = Vec::with_capacity(4);
    for square in corner_squares(bounds, rect.radii) {
        blocks.push(intersect_rect(align_to_cells(square, cell).ok()?, bounds)?);
    }
    join_edge_columns(&mut blocks, bounds, grid);
    let cells = |rect: PaintRect| {
        PaintRect::new(
            rect.x / step_x,
            rect.y / step_y,
            rect.width / cell_width,
            rect.height / cell_height,
        )
    };
    let interior = CellInterior {
        bounds: cells(bounds),
        corners: blocks.iter().copied().map(cells).collect(),
    };
    Some((blocks, interior))
}

/// One pixel window: its bounds and a stable tag (the least source order and
/// corner it grew from).
#[derive(Clone, Copy)]
struct Window {
    bounds: PaintRect,
    tag: (usize, usize),
}

/// Join windows that overlap until none do.
fn merge(windows: &mut Vec<Window>) {
    let mut changed = true;
    while changed {
        changed = false;
        let mut index = 0;
        while index < windows.len() {
            let mut other = index + 1;
            while other < windows.len() {
                if intersect_rect(windows[index].bounds, windows[other].bounds).is_some() {
                    let absorbed = windows.swap_remove(other);
                    let window = &mut windows[index];
                    if let Some(joined) = union_rect(Some(window.bounds), Some(absorbed.bounds)) {
                        window.bounds = joined;
                    }
                    window.tag = window.tag.min(absorbed.tag);
                    changed = true;
                } else {
                    other += 1;
                }
            }
            index += 1;
        }
    }
}

/// The part of `window` that can show through the clips above `context`, as their bounding
/// rectangles cut it. A transformed clip is not followed: the whole window then counts.
fn visible(
    order: &PaintOrder<'_>,
    context: PaintContextId,
    window: PaintRect,
) -> Option<PaintRect> {
    let mut visible = window;
    for shape in scope_shapes(order, context, None) {
        let bounds = match shape {
            RasterClipShape::Rect(rect) => rect,
            RasterClipShape::Paint(clip) => {
                if clip.transform() != PaintTransform::identity() {
                    return Some(window);
                }
                match clip.shape() {
                    PaintClipShape::Rect(rect) => rect,
                    PaintClipShape::RoundedRect { bounds, .. } => bounds,
                    PaintClipShape::Empty => return None,
                }
            }
        };
        visible = intersect_rect(visible, bounds)?;
    }
    Some(visible)
}

/// The paint of other surfaces inside the box of `context` that touches its corner `block`,
/// or nothing unless some of it is translucent.
///
/// Two images cannot show translucent paint over a rounded box along its arc: each is cut by
/// the arc on its own, so the pixels the arc partly covers would be covered twice. The
/// corner surface therefore draws that paint itself, with everything else that is pixels
/// inside the box there so that the painter order holds, and the surfaces that own the
/// paint leave the block out (`holes`).
fn inside<'a>(
    order: &PaintOrder<'a>,
    context: PaintContextId,
    block: PaintRect,
    pixels: &dyn Fn(&PaintOrderEntry<'a>) -> bool,
) -> Result<Vec<PaintOrderEntry<'a>>, FramePipelineError> {
    let mut inside = Vec::new();
    let mut translucent = false;
    for entry in order.entries() {
        let bounds = match entry.node {
            PaintNode::NativeTextAnchor(anchor) => Some(anchor.bounds),
            node => graphics_node_bounds(node)?,
        };
        // The bounds rule out nearly every entry of the frame before the walk up its contexts.
        if bounds.is_some_and(|bounds| intersect_rect(bounds, block).is_some())
            && entry.context != context
            && pixels(entry)
            && context_is_descendant(order, context, entry.context)
        {
            translucent |= !opacity_path(order, entry.context, context).is_empty();
            inside.push(*entry);
        }
    }
    Ok(if translucent { inside } else { Vec::new() })
}

/// The placement, opacity and text orders of the paint `group` draws for other surfaces.
pub(super) fn inside_orders(
    group: &DirectRasterGroup<'_>,
    order: &PaintOrder<'_>,
    text: &super::text::TextRaster<'_>,
) -> [Vec<u64>; 3] {
    let mut orders = [Vec::new(), Vec::new(), Vec::new()];
    for entry in &group.inside {
        orders[0].push(entry.node.stacking().order);
        for (context, _) in opacity_path(order, entry.context, group.context) {
            orders[1].extend(order.context(context).map(crate::PaintStackingContext::order));
        }
        if text.will_draw(order, entry) {
            orders[2].push(entry.node.stacking().order);
        }
    }
    orders
}

/// The corner blocks among `groups` that draw the paint a surface of `context` has in
/// `bounds`.
pub(super) fn holes(
    groups: &[DirectRasterGroup<'_>],
    order: &PaintOrder<'_>,
    context: PaintContextId,
    bounds: PaintRect,
) -> Vec<PaintRect> {
    groups
        .iter()
        .filter(|group| {
            !group.inside.is_empty()
                && group.context != context
                && context_is_descendant(order, group.context, context)
        })
        .filter_map(|group| intersect_rect(group.bounds, bounds))
        .collect()
}

/// Split the group of `entries` owned by `context`, or `None` when it holds no
/// box cells can fill. `pixels` says whether a surface draws an entry.
pub(super) fn split_group<'a>(
    context: PaintContextId,
    entries: &[PaintOrderEntry<'a>],
    order: &PaintOrder<'a>,
    grid: SurfaceGrid<'_>,
    filled: &CellFilledBoxes,
    pixels: &dyn Fn(&PaintOrderEntry<'a>) -> bool,
) -> Result<Option<SplitGroup<'a>>, FramePipelineError> {
    let viewport = paint_rect(grid.geometry.device_bounds());
    let mut windows = Vec::new();
    let mut corners = Vec::new();
    let mut interiors = Vec::new();
    for entry in entries {
        if let Some((blocks, interior)) = filled.boxes.get(&entry.source_order) {
            interiors.push((entry.node.stacking().order, interior.clone()));
            corners.extend(blocks.iter().copied());
            windows.extend(blocks.iter().enumerate().map(|(corner, bounds)| Window {
                bounds: *bounds,
                tag: (entry.source_order, corner),
            }));
        } else if let Some(bounds) = graphics_node_bounds(entry.node)? {
            windows.push(Window { bounds: grid.surface(bounds)?, tag: (entry.source_order, 0) });
        }
    }
    if interiors.is_empty() {
        return Ok(None);
    }
    merge(&mut windows);
    windows.sort_by_key(|window| window.tag);
    let first = entries.iter().map(|entry| entry.source_order).min().unwrap_or(0);
    let mut groups = Vec::with_capacity(windows.len());
    for (index, window) in windows.into_iter().enumerate() {
        // A window scrolled or clipped out of sight costs nothing until it shows.
        let on_screen = intersect_rect(window.bounds, viewport);
        if on_screen.is_none_or(|window| visible(order, context, window).is_none()) {
            continue;
        }
        let mut owned = Vec::new();
        for entry in entries {
            let touches = graphics_node_bounds(entry.node)?
                .is_some_and(|bounds| intersect_rect(bounds, window.bounds).is_some());
            if touches {
                owned.push(*entry);
            }
        }
        if owned.is_empty() {
            continue;
        }
        let (source_order, corner) = window.tag;
        let arc = |corner: &PaintRect| intersect_rect(*corner, window.bounds).is_some();
        groups.push(DirectRasterGroup {
            context,
            source_order: if index == 0 {
                first
            } else {
                filled.base.saturating_add(source_order.saturating_mul(4)).saturating_add(corner)
            },
            bounds: window.bounds,
            entries: owned,
            inside: if corners.iter().any(arc) {
                inside(order, context, window.bounds, pixels)?
            } else {
                Vec::new()
            },
        });
    }
    Ok(Some(SplitGroup { groups, interiors }))
}
