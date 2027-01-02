//! Boxes that lie against a border, on the pixel route.
//!
//! Layout keeps a whole cell for a border, and pixels draw it as a line at the outer edge of that
//! cell. A box that fills its bordered parent would stop most of a cell short of the line, where
//! CSS lets the two touch. Here such a box takes in what is left of the border's cell, and follows
//! the inner curve of a rounded border. Only its paint grows: its text, its children's places and
//! the cells a pointer hits stay where layout put them.
//!
//! A border box that cuts what it holds cuts it at the line too: what is moved into the border's
//! cell and stays inside the line shows.
//!
//! A box grows only when it lies against both ends of an axis: a row, a column or the whole of its
//! parent. A badge in a corner would change its shape, and so would a box with rounded corners of
//! its own, like the highlight of a menu item, unless it fills a parent with a border on every side.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::PropertyValue;

use super::lowering::corner_radii;
use super::model::{PlacementPaint, paint_rect};
use super::transform::is_transformed;
use crate::frame_pipeline::drawn_text;
use crate::{CornerRadii, CornerRadius, EngineState, PaintRect, PixelGeometry};

const TOP: usize = 0;
const RIGHT: usize = 1;
const BOTTOM: usize = 2;
const LEFT: usize = 3;
/// The sides that meet in each corner, clockwise from the top-left.
const CORNERS: [[usize; 2]; 4] = [[TOP, LEFT], [TOP, RIGHT], [BOTTOM, RIGHT], [BOTTOM, LEFT]];

/// Positions of the top, right, bottom and left edge of a box, in device pixels.
type Edges = [i64; 4];

/// A fill that was extended to a border.
#[derive(Clone, Copy, Debug)]
pub(super) struct MetBorder {
    /// The part of the box on its own cells, which cells can fill.
    pub(super) cells: PaintRect,
    /// The corners of the extended box: its own, or the inner curve of the border.
    pub(super) radii: CornerRadii,
}

/// The extended fills, by the position of their box among the records.
pub(super) type MetBorders = BTreeMap<usize, MetBorder>;

/// A clip of a box with a transform that was moved to the line of a border. It cuts all that is in
/// the box, and what runs past the line stays cut where the clip was.
#[derive(Clone, Copy)]
struct MovedClip {
    clip: Edges,
    /// Where the clip was and the line, on the sides that moved.
    sides: [Option<(i64, i64)>; 4],
}

/// What the children of a box can lie against.
#[derive(Clone, Copy)]
struct Inner {
    /// The inner edges layout gave the box.
    layout: Edges,
    /// The inner edge of the border line, on the sides that have one short of `layout`.
    line: [Option<i64>; 4],
    /// Whether one of those lines is that of a border further out: the box itself has none there.
    passed_on: bool,
    /// The inner curve of the border.
    radii: CornerRadii,
    /// What cuts the box itself.
    clip: Option<PaintRect>,
}

fn edges(rect: PaintRect) -> Edges {
    let (left, top) = (i64::from(rect.x), i64::from(rect.y));
    [top, left + i64::from(rect.width), top + i64::from(rect.height), left]
}

fn rect_between([top, right, bottom, left]: Edges) -> Option<PaintRect> {
    Some(PaintRect::new(
        i32::try_from(left).ok()?,
        i32::try_from(top).ok()?,
        u32::try_from(right - left).ok().filter(|width| *width > 0)?,
        u32::try_from(bottom - top).ok().filter(|height| *height > 0)?,
    ))
}

/// How far `edge` lies outside of `from` on `side`; negative inside it.
const fn outside(side: usize, edge: i64, from: i64) -> i64 {
    if side == TOP || side == LEFT { from - edge } else { edge - from }
}

/// `edge` moved outward by `by` pixels on `side`.
const fn outward(side: usize, edge: i64, by: i64) -> i64 {
    if side == TOP || side == LEFT { edge - by } else { edge + by }
}

/// Extend every box that lies against a border around it. `records` hold a box before those in it.
pub(super) fn close(
    state: &EngineState,
    geometry: &PixelGeometry,
    records: &mut [PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
) -> MetBorders {
    let mut met = MetBorders::new();
    // Most boxes have no border: only those with one, and what they hold, are looked at.
    let mut seen = BTreeSet::new();
    for index in 0..records.len() {
        if border_widths(&records[index]) != [0; 4] && !seen.contains(&index) {
            descend(
                state,
                geometry,
                records,
                (children, &mut seen, &mut met),
                (index, None, None, None),
            );
        }
    }
    met
}

fn border_widths(record: &PlacementPaint) -> [u32; 4] {
    let widths = record.style.paint().border().widths();
    [widths.top, widths.right, widths.bottom, widths.left]
}

fn descend(
    state: &EngineState,
    geometry: &PixelGeometry,
    records: &mut [PlacementPaint],
    (children, seen, met): (&BTreeMap<u64, Vec<usize>>, &mut BTreeSet<usize>, &mut MetBorders),
    (index, around, cut, held): (usize, Option<Inner>, Option<Inner>, Option<MovedClip>),
) {
    let Some(record) = records.get_mut(index) else { return };
    let id = record.placement.id;
    if border_widths(record) != [0; 4] {
        seen.insert(index);
    }
    // The boxes of an overlay paint one by one, so nothing around them cuts them.
    let held = held.filter(|_| !record.placement.is_overlay);
    if let Some(held) = held {
        cut_inside(record, &held);
    }
    let sides = cut.map_or([None; 4], |cut| cut_at_line(record, &cut));
    let held = passed_on(state, record, sides, held);
    let (extended, inner) = extend(state, geometry, record, around);
    if let Some(extended) = extended {
        met.insert(index, extended);
    }
    let cut = inner.filter(|_| border_widths(record) != [0; 4]).or(cut);
    if inner.is_none() && cut.is_none() && held.is_none() {
        return;
    }
    for &child in children.get(&id).map_or(&[][..], Vec::as_slice) {
        let next = (child, inner, cut, held);
        descend(state, geometry, records, (children, &mut *seen, &mut *met), next);
    }
}

/// Move a clip that the bordered box `around` set to its line, for a box that would end between
/// the two. What runs further, as scrolled lines do, stays cut where it was. Returns where the clip
/// was and the line, for the sides that moved.
fn cut_at_line(record: &mut PlacementPaint, around: &Inner) -> [Option<(i64, i64)>; 4] {
    let mut sides = [None; 4];
    let Some(mut clip) = record.clip.map(edges) else { return sides };
    let bounds = edges(record.bounds);
    let limit = around.clip.map(edges);
    for side in [TOP, RIGHT, BOTTOM, LEFT] {
        let Some(line) = around.line[side] else { continue };
        if clip[side] == around.layout[side]
            && outside(side, bounds[side], clip[side]) > 0
            && outside(side, bounds[side], line) <= 0
            && limit.is_none_or(|limit| outside(side, line, limit[side]) <= 0)
        {
            sides[side] = Some((clip[side], line));
            clip[side] = line;
        }
    }
    if sides != [None; 4] {
        record.clip = rect_between(clip).or(record.clip);
    }
    sides
}

/// What cuts the boxes in `record`, whose clip moved on `sides` and which a clip `held` around it
/// cuts too.
fn passed_on(
    state: &EngineState,
    record: &PlacementPaint,
    sides: [Option<(i64, i64)>; 4],
    held: Option<MovedClip>,
) -> Option<MovedClip> {
    let transformed = || state.nodes.get(&record.node_id).is_some_and(|node| is_transformed(node));
    if sides == [None; 4] || record.placement.is_overlay || !transformed() {
        return held;
    }
    let outer = held.map_or([None; 4], |held| held.sides);
    let sides = std::array::from_fn(|side| sides[side].or(outer[side]));
    Some(MovedClip { clip: edges(record.clip?), sides })
}

/// Cut a box that runs past the line in a box whose clip was `held` there to where that clip was.
fn cut_inside(record: &mut PlacementPaint, held: &MovedClip) {
    let bounds = edges(record.bounds);
    let mut clip = record.clip.map_or(held.clip, edges);
    let mut cut = false;
    for side in [TOP, RIGHT, BOTTOM, LEFT] {
        let Some((edge, line)) = held.sides[side] else { continue };
        if outside(side, bounds[side], line) > 0 && outside(side, clip[side], edge) > 0 {
            clip[side] = edge;
            cut = true;
        }
    }
    if cut {
        // Nothing between the edges is nothing that shows.
        match rect_between(clip) {
            Some(clip) => record.clip = Some(clip),
            None => record.hidden = true,
        }
    }
}

/// Extend the box to the border `around` it. Returns what that made of it, and what its children
/// can lie against; `None` when no border is near.
fn extend(
    state: &EngineState,
    geometry: &PixelGeometry,
    record: &mut PlacementPaint,
    around: Option<Inner>,
) -> (Option<MetBorder>, Option<Inner>) {
    let widths = border_widths(record);
    let (Some(placement), Some(node)) =
        (geometry.placement(record.placement.source_order), state.nodes.get(&record.node_id))
    else {
        return (None, None);
    };
    let mut met = None;
    let layout = edges(paint_rect(placement.rect().device()));
    let clip = placement.inherited_clip().map(|clip| edges(paint_rect(clip.device())));
    let mut radii = corner_radii(node, record);
    let mut touched = [false; 4];
    if let Some(around) = around.filter(|_| keeps_its_place(record, node)) {
        touched = std::array::from_fn(|side| touches(record, side, layout, &around, clip));
        // An edge far off screen, where a very long box is cut, is not the one at the border.
        let shown = edges(record.bounds);
        let cell = geometry.identity().cell_dimensions();
        let far = 4 * i64::from(cell.width().max(cell.height()));
        let near = |side: usize| {
            layout[side] != around.layout[side]
                || around.line[side]
                    .is_none_or(|line| (0..=far).contains(&outside(side, line, shown[side])))
        };
        let spans = (touched[TOP] && touched[BOTTOM]) || (touched[LEFT] && touched[RIGHT]);
        // In a wrapper without a border of its own a box fills only that wrapper, not the border.
        let fills =
            touched == [true; 4] && !around.passed_on && around.line.iter().all(Option::is_some);
        if !spans || (!fills && !radii.is_zero()) {
            touched = [false; 4];
        }
        for (corner, sides) in CORNERS.into_iter().enumerate() {
            if sides.into_iter().all(|side| touched[side] && near(side)) {
                let curve = around.radii.to_array()[corner];
                let own = corner_of(&mut radii, corner);
                *own = CornerRadius { x: own.x.max(curve.x), y: own.y.max(curve.y) };
            }
        }
        let moved = std::array::from_fn(|side| touched[side] && near(side));
        met = reach(record, node, (layout, clip), &around, moved, radii);
    }
    let shown = edges(record.bounds);
    let cell = geometry.identity().cell_dimensions();
    let reserved = reserved_cells(record);
    let mut inner = Inner {
        layout,
        line: [None; 4],
        passed_on: false,
        radii: radii.inset(widths.map(|width| record.scale.px(width))),
        clip: record.clip,
    };
    for side in [TOP, RIGHT, BOTTOM, LEFT] {
        let cell =
            i64::from(if side == TOP || side == BOTTOM { cell.height() } else { cell.width() });
        inner.layout[side] = outward(side, layout[side], -(reserved[side] * cell));
        let line = i64::from(record.scale.px(widths[side]));
        if widths[side] != 0 && reserved[side] == 1 {
            inner.line[side] = Some(outward(side, shown[side], -line.min(cell)));
        } else if widths[side] == 0
            && reserved[side] == 0
            && touched[side]
            && let Some(around) = around
        {
            inner.layout[side] = around.layout[side];
            inner.line[side] = around.line[side];
            inner.passed_on |= around.line[side].is_some();
        }
    }
    (met, inner.line.iter().any(Option::is_some).then_some(inner))
}

fn corner_of(radii: &mut CornerRadii, corner: usize) -> &mut CornerRadius {
    match corner {
        0 => &mut radii.top_left,
        1 => &mut radii.top_right,
        2 => &mut radii.bottom_right,
        _ => &mut radii.bottom_left,
    }
}

/// Whether the box stands where the flow around it put it, as a box of its own.
fn keeps_its_place(record: &PlacementPaint, node: &crate::node::RetainedNode) -> bool {
    record.parts.is_none()
        && !node.styles.contains_key("translate")
        && !node.styles.contains_key("scale")
        && node.properties.get("overlay") != Some(&PropertyValue::Bool(true))
}

/// Whether the box lies against the inner edge of what is `around` it on `side`, or runs past
/// that edge and is cut there. A box that stands a part of a cell off the grid does neither.
fn touches(
    record: &PlacementPaint,
    side: usize,
    layout: Edges,
    around: &Inner,
    clip: Option<Edges>,
) -> bool {
    let placement = &record.placement;
    let off_grid = if side == TOP || side == BOTTOM {
        placement.paint_lift != 0 || placement.row_shift != 0
    } else {
        placement.column_shift != 0
    };
    let past = outside(side, layout[side], around.layout[side]);
    !off_grid && (past == 0 || past > 0 && is_cut(side, around, clip))
}

fn is_cut(side: usize, around: &Inner, clip: Option<Edges>) -> bool {
    clip.is_some_and(|clip| clip[side] == around.layout[side])
}

/// Move the `moved` edges of the box, and those of the clip that cut it there, to the line.
fn reach(
    record: &mut PlacementPaint,
    node: &crate::node::RetainedNode,
    (layout, clip): (Edges, Option<Edges>),
    around: &Inner,
    moved: [bool; 4],
    radii: CornerRadii,
) -> Option<MetBorder> {
    let limit = around.clip.map(edges);
    let (mut bounds, mut cells) = (edges(record.bounds), edges(record.bounds));
    let mut cut = record.clip.map(edges);
    let crops = is_flat_fill(record, node);
    let has_text = drawn_text(node, None).is_some_and(|text| !text.is_empty());
    for side in [TOP, RIGHT, BOTTOM, LEFT] {
        let Some(line) = around.line[side].filter(|_| moved[side]) else { continue };
        let is_cut = is_cut(side, around, clip);
        let line = match limit.filter(|_| is_cut) {
            Some(limit) if outside(side, line, limit[side]) > 0 => limit[side],
            _ => line,
        };
        let runs_past = layout[side] != around.layout[side];
        // The lines of text that scrolled past the edge would show in the gap.
        if runs_past && has_text {
            continue;
        }
        if let Some(cut) = cut.as_mut().filter(|_| is_cut) {
            if runs_past && crops {
                cells[side] = cut[side];
                bounds[side] = line;
            }
            cut[side] = line;
        }
        if !runs_past {
            bounds[side] = line;
        }
    }
    let (Some(bounds), Some(cells)) = (rect_between(bounds), rect_between(cells)) else {
        return None;
    };
    record.clip = cut.and_then(rect_between).or(record.clip);
    if bounds == record.bounds {
        return None;
    }
    record.bounds = bounds;
    Some(MetBorder { cells, radii: radii.fitted(bounds.width, bounds.height) })
}

/// Whether the box paints one flat colour with square corners: cutting it off at an edge it
/// runs past changes nothing that shows.
fn is_flat_fill(record: &PlacementPaint, node: &crate::node::RetainedNode) -> bool {
    let paint = record.style.paint();
    paint.gradient().is_none()
        && paint.shadow().is_none()
        && paint.radii().to_array().iter().all(|radius| radius.x == 0)
        && paint.opacity().value() == u8::MAX
        && super::lowering::pixel_border_colors(node, &record.style).is_none()
        && !node.styles.contains_key("outline-style")
        && super::radii::corner_fractions(node).iter().all(Option::is_none)
}

/// The cells between the edge of the box and its padding on each side: its border, and a
/// scrollbar's gutter.
fn reserved_cells(record: &PlacementPaint) -> Edges {
    let crate::LayoutPlacement { rect, content_rect, padding, .. } = record.placement;
    let as_edges =
        |rect: crate::LayoutRect| edges(PaintRect::new(rect.x, rect.y, rect.width, rect.height));
    let (rect, content) = (as_edges(rect), as_edges(content_rect));
    let padding = [padding.top, padding.right, padding.bottom, padding.left];
    std::array::from_fn(|side| {
        (outside(side, rect[side], content[side]) - i64::from(padding[side])).max(0)
    })
}
