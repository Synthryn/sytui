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

use super::lowering::{effective_context_opacity, scope_shapes};
use super::model::{DirectRasterGroup, intersect_rect, paint_rect, union_rect};
use super::planning::{align_to_cells, graphics_node_bounds};
use std::collections::{BTreeMap, BTreeSet};

use crate::graphics_frame::CellInterior;
use crate::paint::{arcs_clear_of, corner_squares};
use crate::raster::ClipShape;
use crate::{
    CornerRadii, FramePipelineError, PaintClipShape, PaintContextId, PaintNode, PaintOrder,
    PaintOrderEntry, PaintRect, PaintStackingContextKind, PaintTransform, PixelGeometry,
};

/// The boxes of a frame that cells fill, by source order: their corner
/// blocks in pixels and their cells.
pub(super) struct CellFilledBoxes {
    boxes: BTreeMap<usize, (Vec<PaintRect>, CellInterior)>,
    /// Opaque flat fills (by source order) that lie over the pixels of an earlier box. Their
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

/// Decide in painter order which rounded boxes cells fill (none unless `split`) and which
/// flat fills an earlier image hides. `direct` says whether an entry is direct graphics;
/// `surface` gives the bounds of the promoted surface an entry is drawn into, if any.
pub(super) fn cell_filled_boxes<'a>(
    order: &PaintOrder<'a>,
    geometry: &PixelGeometry,
    split: bool,
    direct: impl Fn(&PaintOrderEntry<'a>) -> bool,
    surface: impl Fn(&PaintOrderEntry<'a>) -> Option<PaintRect>,
) -> Result<CellFilledBoxes, FramePipelineError> {
    let cell = geometry.identity().cell_dimensions();
    let mut boxes = BTreeMap::new();
    let mut raised = BTreeSet::new();
    // Every image painted so far.
    let mut beneath: Vec<PaintRect> = Vec::new();
    // The bounds pixels fill so far: a cell fill over one of them would not show.
    let mut filled: Vec<PaintRect> = Vec::new();
    let mut base = 0;
    for entry in order.entries() {
        base = base.max(entry.source_order + 1);
        if let Some(bounds) = surface(entry) {
            if !beneath.contains(&bounds) {
                beneath.push(bounds);
            }
            continue;
        }
        if !direct(entry) {
            // A border edge is a line the cells draw as glyphs, which show over an image.
            let PaintNode::Rect(rect) = entry.node else { continue };
            let hidden = |image: &PaintRect| intersect_rect(*image, rect.bounds).is_some();
            if rect.border_edge.is_none() && rect.fill.alpha == u8::MAX && filled.iter().any(hidden)
            {
                raised.insert(entry.source_order);
                beneath.push(align_to_cells(rect.bounds, cell)?);
                filled.push(rect.bounds);
            }
            continue;
        }
        let Some(bounds) = graphics_node_bounds(entry.node)? else { continue };
        let covered = |window: &PaintRect| intersect_rect(*window, bounds).is_some();
        match corner_blocks(entry, order, geometry).filter(|_| split) {
            Some((blocks, interior)) if !beneath.iter().any(covered) => {
                beneath.extend(blocks.iter().copied());
                boxes.insert(entry.source_order, (blocks, interior));
            }
            _ => {
                beneath.push(align_to_cells(bounds, cell)?);
                filled.extend(filled_bounds(entry.node));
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
fn clip_is_cell_exact(shape: &ClipShape<'_>, bounds: PaintRect, radii: CornerRadii) -> bool {
    let clip = match shape {
        ClipShape::Rect(_) => return true,
        ClipShape::Paint(clip) => clip,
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

/// The corner blocks of a box cells can fill, in pixels, and the box in cells.
///
/// Cells can stand in for the inside of a box only when they cover exactly its
/// pixels: the box is opaque, sits where layout put it on the cell grid (a
/// transform moves only the pixels), and no clip cuts it in a way cells cannot.
fn corner_blocks(
    entry: &PaintOrderEntry<'_>,
    order: &PaintOrder<'_>,
    geometry: &PixelGeometry,
) -> Option<(Vec<PaintRect>, CellInterior)> {
    let PaintNode::RoundedRect(rect) = entry.node else { return None };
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

/// Whether any of `window` can show through the clips above `context`. A
/// transformed clip is not followed: the window then counts as showing.
fn shows(order: &PaintOrder<'_>, context: PaintContextId, window: PaintRect) -> bool {
    let mut visible = window;
    for shape in scope_shapes(order, context, None) {
        let bounds = match shape {
            ClipShape::Rect(rect) => rect,
            ClipShape::Paint(clip) => {
                if clip.transform() != PaintTransform::identity() {
                    return true;
                }
                match clip.shape() {
                    PaintClipShape::Rect(rect) => rect,
                    PaintClipShape::RoundedRect { bounds, .. } => bounds,
                    PaintClipShape::Empty => return false,
                }
            }
        };
        match intersect_rect(visible, bounds) {
            Some(rest) => visible = rest,
            None => return false,
        }
    }
    true
}

/// Split the group of `entries` owned by `context`, or `None` when it holds no
/// box cells can fill.
pub(super) fn split_group<'a>(
    context: PaintContextId,
    entries: &[PaintOrderEntry<'a>],
    order: &PaintOrder<'a>,
    geometry: &PixelGeometry,
    filled: &CellFilledBoxes,
) -> Result<Option<SplitGroup<'a>>, FramePipelineError> {
    let cell = geometry.identity().cell_dimensions();
    let viewport = paint_rect(geometry.device_bounds());
    let mut windows = Vec::new();
    let mut interiors = Vec::new();
    for entry in entries {
        if let Some((blocks, interior)) = filled.boxes.get(&entry.source_order) {
            interiors.push((entry.node.stacking().order, interior.clone()));
            windows.extend(blocks.iter().enumerate().map(|(corner, bounds)| Window {
                bounds: *bounds,
                tag: (entry.source_order, corner),
            }));
        } else if let Some(bounds) = graphics_node_bounds(entry.node)? {
            windows.push(Window {
                bounds: align_to_cells(bounds, cell)?,
                tag: (entry.source_order, 0),
            });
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
        if !on_screen.is_some_and(|window| shows(order, context, window)) {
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
        groups.push(DirectRasterGroup {
            context,
            source_order: if index == 0 {
                first
            } else {
                filled.base.saturating_add(source_order.saturating_mul(4)).saturating_add(corner)
            },
            bounds: window.bounds,
            entries: owned,
        });
    }
    Ok(Some(SplitGroup { groups, interiors }))
}
