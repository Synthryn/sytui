//! The half rows boxes are painted off their cells by, where text is drawn as pixels.
//!
//! [`super::transform`] paints them. [`HalfRows`] gives the same moves for a whole layout, so the
//! pointer finds a box where it is painted.
use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::model::{LengthScale, contains_rect};
use super::stacking::keyword;
use super::transform::{Affine, device, shifted};
use crate::{EngineState, LayoutPlacement, LayoutRect, LayoutResult, PaintRect};

/// The placement's `row_shift` in device rows of pixels.
pub(super) fn row_pixels(scale: LengthScale, placement: &LayoutPlacement) -> i32 {
    device(scale.device(f64::from(placement.row_shift) / 4.0))
}

/// The placement's `paint_lift` in device rows of pixels.
pub(super) fn lift_pixels(scale: LengthScale, placement: &LayoutPlacement) -> i32 {
    device(scale.device(f64::from(placement.paint_lift) / 4.0))
}

/// Whether `outer` has its lift only from `inner`, its one child, which fills it: the child moves
/// its own content then.
pub(super) fn follows(outer: &LayoutPlacement, inner: &LayoutPlacement) -> bool {
    inner.paint_lift == outer.paint_lift && inner.rect.height == outer.content_rect.height
}

pub(super) fn is_on_the_viewport(node: &crate::node::RetainedNode) -> bool {
    keyword(node, "position") == Some("fixed")
        || node.properties.get("overlay") == Some(&PropertyValue::Bool(true))
}

/// Whether the half row the content of the box around `node` moves by leaves `node` where it is.
pub(super) fn is_out_of_flow(node: &crate::node::RetainedNode) -> bool {
    matches!(keyword(node, "position"), Some("absolute" | "fixed"))
}

/// What the boxes inside a box move by.
#[derive(Clone, Copy, Debug, Default)]
struct Move {
    rows: i32,
    /// The box whose overflow clip moves along.
    owner: Option<LayoutRect>,
}

#[derive(Clone, Copy, Debug)]
struct Moved {
    /// How far the box is painted below its cells, in device pixels.
    rows: i32,
    /// How far the clip around it moved.
    clip: i32,
    in_flow: Move,
    out_of_flow: Move,
}

/// How far each box of a layout is painted off its cells.
#[derive(Debug)]
pub struct HalfRows {
    cell: crate::PixelDimensions,
    moved: Vec<Moved>,
}

impl HalfRows {
    /// The pixels of a cell.
    #[must_use]
    pub const fn cell(&self) -> crate::PixelDimensions {
        self.cell
    }

    /// How many pixels below its cells the box at `index` is painted (negative: above); `None` for
    /// one painted on them.
    #[must_use]
    pub fn below(&self, index: usize) -> Option<i32> {
        self.moved.get(index).map(|moved| moved.rows).filter(|rows| *rows != 0)
    }

    /// The first row of pixels `placement`, the one at `index`, is visible on, and the first past
    /// it. `None` for a box painted on its cells, and for one its clip hides.
    #[must_use]
    pub fn visible_rows(&self, index: usize, placement: &LayoutPlacement) -> Option<(i64, i64)> {
        let moved = self.moved.get(index).filter(|moved| moved.rows != 0 || moved.clip != 0)?;
        let edges = |rect: LayoutRect, by: i32| {
            let edge = |row: i64| row * i64::from(self.cell.height()) + i64::from(by);
            (edge(rect.y.into()), edge(i64::from(rect.y) + i64::from(rect.height)))
        };
        let (top, bottom) = edges(placement.shown_rect(), moved.rows);
        let (first, last) = edges(placement.inherited_clip?, moved.clip);
        let (top, bottom) = (top.max(first), bottom.min(last));
        (top < bottom).then_some((top, bottom))
    }
}

/// How far the boxes of a layout are painted off their cells, for the cells under those that a
/// transform moves as well.
pub(crate) enum OffCells {
    /// Text is cells: a box moves alone, around what it holds.
    Lifts(LengthScale),
    Pixels(Option<HalfRows>),
}

impl OffCells {
    pub(crate) fn of(
        state: &EngineState,
        layout: &LayoutResult,
        cell: crate::PixelDimensions,
    ) -> Self {
        if state.pixel_text {
            Self::Pixels(half_rows(state, layout))
        } else {
            Self::Lifts(LengthScale::new(cell.height()))
        }
    }

    /// Where the box of `placement`, the one at `index` with `pixels` at rest, is painted through
    /// `affine`; `None` for one that no half row moves. A lift is rounded to pixels by itself.
    pub(crate) fn painted(
        &self,
        (index, placement): (usize, &LayoutPlacement),
        pixels: PaintRect,
        affine: Affine,
    ) -> Option<PaintRect> {
        match self {
            Self::Lifts(scale) => {
                let lift = lift_pixels(*scale, placement);
                (lift != 0).then(|| shifted(affine.rect(pixels), affine.rows(lift)))
            }
            Self::Pixels(half_rows) => {
                let below = half_rows.as_ref()?.below(index)?;
                Some(affine.after(Affine::shift(0.0, f64::from(below))).rect(pixels))
            }
        }
    }
}

struct Boxes<'a> {
    state: &'a EngineState,
    placements: &'a [LayoutPlacement],
    scale: LengthScale,
    /// The boxes that paint, by their own ID, and those of overlays by the node they show.
    by_id: BTreeMap<u64, usize>,
    overlays: BTreeMap<NodeId, usize>,
    /// How many boxes each box holds, and the first of them.
    inside: BTreeMap<usize, (usize, usize)>,
}

fn paints(placement: &LayoutPlacement) -> bool {
    placement.inherited_clip.is_some() && placement.rect.width != 0 && placement.rect.height != 0
}

impl Boxes<'_> {
    fn node(&self, placement: &LayoutPlacement) -> Option<(NodeId, &crate::node::RetainedNode)> {
        let id = NodeId::new(placement.paint_source_id()?).ok()?;
        self.state.nodes.get(&id).map(|node| (id, &**node))
    }

    /// The box around the one at `index`, as painting nests them.
    fn around(&self, index: usize) -> Option<usize> {
        let placement = &self.placements[index];
        if placement.is_overlay {
            return self.overlays.get(&self.node(placement)?.1.parent?).copied();
        }
        self.by_id.get(&placement.owner_id?).copied()
    }

    /// How the box at `index` moves inside a box that moved as `around`.
    fn moved(&self, index: usize, around: Option<Moved>) -> Moved {
        let placement = &self.placements[index];
        let node = self.node(placement).map(|(_, node)| node);
        let inherited = match (around, node) {
            (Some(around), Some(node)) if !is_on_the_viewport(node) => {
                if is_out_of_flow(node) {
                    around.out_of_flow
                } else {
                    around.in_flow
                }
            }
            _ => Move::default(),
        };
        let rows = inherited.rows.saturating_add(row_pixels(self.scale, placement));
        let clips = |owner: LayoutRect| {
            placement.inherited_clip.is_some_and(|clip| contains_rect(paint(owner), paint(clip)))
        };
        let clip = if inherited.owner.is_some_and(clips) { inherited.rows } else { 0 };
        let owner = (rows != 0).then(|| inherited.owner.unwrap_or(placement.rect));
        let lift = lift_pixels(self.scale, placement);
        let only = self.inside.get(&index).filter(|(count, _)| *count == 1);
        let stays = lift == 0
            || only.is_some_and(|(_, inner)| follows(placement, &self.placements[*inner]));
        let out_of_flow = Move { rows, owner };
        let in_flow = if stays {
            out_of_flow
        } else {
            Move { rows: rows.saturating_sub(lift), owner: Some(placement.rect) }
        };
        Moved { rows, clip, in_flow, out_of_flow }
    }
}

const fn paint(rect: LayoutRect) -> PaintRect {
    PaintRect::new(rect.x, rect.y, rect.width, rect.height)
}

/// The half rows `layout` is painted with; `None` where every box is painted on its cells.
pub(crate) fn half_rows(state: &EngineState, layout: &LayoutResult) -> Option<HalfRows> {
    let placements = &*layout.placements;
    let shifts =
        |placement: &LayoutPlacement| placement.row_shift != 0 || placement.paint_lift != 0;
    if !state.pixel_text || !placements.iter().any(shifts) {
        return None;
    }
    let cell = state.cell_pixel_metrics?;
    let mut boxes = Boxes {
        state,
        placements,
        scale: LengthScale::new(cell.height()),
        by_id: BTreeMap::new(),
        overlays: BTreeMap::new(),
        inside: BTreeMap::new(),
    };
    for (index, placement) in placements.iter().enumerate().filter(|(_, item)| paints(item)) {
        if !placement.is_overlay {
            boxes.by_id.insert(placement.id, index);
        } else if let Some((id, _)) = boxes.node(placement) {
            boxes.overlays.insert(id, index);
        }
    }
    let around: Vec<Option<usize>> =
        (0..placements.len()).map(|index| boxes.around(index)).collect();
    for (index, outer) in around.iter().enumerate() {
        if let Some(outer) = outer.filter(|_| paints(&placements[index])) {
            boxes.inside.entry(outer).or_insert((0, index)).0 += 1;
        }
    }
    let mut moved: Vec<Option<Moved>> = vec![None; placements.len()];
    let mut path = Vec::new();
    for start in 0..placements.len() {
        let mut next = Some(start);
        while let Some(index) = next.filter(|index| moved[*index].is_none()) {
            path.push(index);
            next = around[index];
        }
        while let Some(index) = path.pop() {
            moved[index] = Some(boxes.moved(index, around[index].and_then(|outer| moved[outer])));
        }
    }
    Some(HalfRows { cell, moved: moved.into_iter().flatten().collect() })
}
