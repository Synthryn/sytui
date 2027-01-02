//! The half rows boxes are painted off their cells by, where text is drawn as pixels.
//!
//! [`super::transform`] paints them. [`HalfRows`] tells the same moves of the boxes of a layout, so
//! the pointer finds a box where it is painted.
use std::cell::{OnceCell, RefCell};
use std::collections::BTreeMap;

use sytui_engine_core::IdMap;
use sytui_protocol::{NodeId, PropertyValue};

use super::model::{LengthScale, contains_rect};
use super::stacking::keyword;
use super::transform::device;
use crate::{
    EngineState, LayoutPlacement, LayoutRect, LayoutResult, LayoutUnits, PaintRect, VisitStage,
    count_visits,
};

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

#[derive(Clone, Copy, Debug, Default)]
struct Moved {
    /// How far the box is painted below its cells, in device pixels.
    rows: i32,
    /// How far the clip around it moved.
    clip: i32,
    in_flow: Move,
    out_of_flow: Move,
}

/// How far the boxes of a layout are painted off their cells. A box is looked at, with those
/// around it, when it is asked for.
#[derive(Debug)]
pub struct HalfRows<'a> {
    state: &'a EngineState,
    layout: &'a LayoutResult,
    cell: crate::PixelDimensions,
    overlays: OnceCell<Overlays>,
    moved: RefCell<IdMap<usize, Moved>>,
}

/// How far the boxes of a layout are painted off their cells, for the cells under those that a
/// transform moves as well.
pub(crate) enum OffCells<'a> {
    /// Text is cells: a box moves alone, around what it holds.
    Lifts(LengthScale),
    Pixels(Option<HalfRows<'a>>),
}

impl<'a> OffCells<'a> {
    pub(crate) fn of(
        state: &'a EngineState,
        layout: &'a LayoutResult,
        cell: crate::PixelDimensions,
    ) -> Self {
        if state.pixel_text {
            Self::Pixels(half_rows(state, layout))
        } else {
            Self::Lifts(LengthScale::new(cell.height()))
        }
    }

    /// How far below its cells the box of `placement`, the one at `index`, is painted; `None` for
    /// one painted on them.
    pub(crate) fn below(&self, index: usize, placement: &LayoutPlacement) -> Option<Below> {
        match self {
            Self::Lifts(scale) => Some(Below { rows: lift_pixels(*scale, placement), alone: true }),
            Self::Pixels(half_rows) => {
                half_rows.as_ref()?.below(index).map(|rows| Below { rows, alone: false })
            }
        }
        .filter(|below| below.rows != 0)
    }
}

/// How many pixels below its cells a box is painted.
#[derive(Clone, Copy)]
pub(crate) struct Below {
    rows: i32,
    /// It moves the box after the transforms, which are rounded to pixels before.
    alone: bool,
}

impl Below {
    /// The pixels it is in a box drawn `scale` times as high.
    pub(crate) fn scaled(self, scale: f64) -> f64 {
        let rows = scale * f64::from(self.rows);
        if self.alone { f64::from(device(rows)) } else { rows }
    }
}

/// How the boxes of overlays that paint nest.
#[derive(Debug, Default)]
struct Overlays {
    /// By the node they show.
    by_node: BTreeMap<NodeId, usize>,
    /// How many such boxes each of them holds, and the first of them.
    inside: BTreeMap<usize, (usize, usize)>,
}

impl HalfRows<'_> {
    /// The pixels of a cell.
    #[must_use]
    pub const fn cell(&self) -> crate::PixelDimensions {
        self.cell
    }

    /// How many pixels below its cells the box at `index` is painted (negative: above); `None` for
    /// one painted on them.
    #[must_use]
    pub fn below(&self, index: usize) -> Option<i32> {
        Some(self.moved(index).rows).filter(|rows| *rows != 0)
    }

    /// The first row of pixels `placement`, the one at `index`, is visible on, and the first past
    /// it. `None` for a box painted on its cells, and for one its clip hides.
    #[must_use]
    pub fn visible_rows(&self, index: usize, placement: &LayoutPlacement) -> Option<(i64, i64)> {
        let moved = Some(self.moved(index)).filter(|moved| moved.rows != 0 || moved.clip != 0)?;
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

fn paints(placement: &LayoutPlacement) -> bool {
    placement.inherited_clip.is_some() && placement.rect.width != 0 && placement.rect.height != 0
}

impl HalfRows<'_> {
    fn node(&self, placement: &LayoutPlacement) -> Option<(NodeId, &crate::node::RetainedNode)> {
        let id = NodeId::new(placement.paint_source_id()?).ok()?;
        self.state.nodes.get(&id).map(|node| (id, &**node))
    }

    fn overlays(&self) -> &Overlays {
        self.overlays.get_or_init(|| {
            // Overlays stand behind the boxes of the page.
            let placements = &self.layout.placements;
            let overlay =
                |index: usize| placements.at(index).filter(|placement| placement.is_overlay);
            let mut boxes: Vec<_> = (0..placements.len())
                .rev()
                .map_while(|index| Some((index, overlay(index)?)))
                .filter(|(_, placement)| paints(placement))
                .filter_map(|(index, placement)| Some((index, self.node(&placement)?)))
                .collect();
            boxes.reverse();
            let by_node: BTreeMap<_, _> =
                boxes.iter().map(|(index, (id, _))| (*id, *index)).collect();
            let mut inside = BTreeMap::new();
            for (index, (_, node)) in &boxes {
                if let Some(outer) = node.parent.and_then(|parent| by_node.get(&parent)) {
                    inside.entry(*outer).or_insert((0, *index)).0 += 1;
                }
            }
            Overlays { by_node, inside }
        })
    }

    /// The box around the one at `index`, as painting nests them.
    fn around(&self, index: usize) -> Option<usize> {
        let placements = &self.layout.placements;
        let placement = placements.at(index)?;
        if placement.is_overlay {
            return self.overlays().by_node.get(&self.node(&placement)?.1.parent?).copied();
        }
        let owner = self.state.layout_cache.placement_index(placement.owner_id?)?;
        placements.at(owner).filter(paints).map(|_| owner)
    }

    /// The one box that paints in `outer`, the box at `index`; `None` for more or fewer.
    fn only_inside(&self, index: usize, outer: &LayoutPlacement) -> Option<LayoutPlacement> {
        let placements = &self.layout.placements;
        if outer.is_overlay {
            let (_, only) = self.overlays().inside.get(&index).filter(|(count, _)| *count == 1)?;
            return placements.at(*only);
        }
        let range = |id| self.state.layout_cache.placement_range(id);
        let end = range(outer.id)?.end;
        let mut next = index + 1;
        let mut inside = std::iter::from_fn(|| {
            let inner = placements.at(next).filter(|_| next < end)?;
            next = range(inner.id)?.end;
            Some(inner)
        })
        .filter(paints);
        inside.next().filter(|_| inside.next().is_none())
    }

    fn moved(&self, index: usize) -> Moved {
        let mut path = Vec::new();
        let mut around = None;
        let mut next = Some(index);
        while let Some(at) = next {
            around = self.moved.borrow().get(&at).copied();
            if around.is_some() {
                break;
            }
            path.push(at);
            next = self.around(at);
        }
        count_visits(VisitStage::Paint, path.len());
        for at in path.into_iter().rev() {
            let moved = self.moved_in(at, around);
            self.moved.borrow_mut().insert(at, moved);
            around = Some(moved);
        }
        around.unwrap_or_default()
    }

    /// How the box at `index` moves inside a box that moved as `around`.
    fn moved_in(&self, index: usize, around: Option<Moved>) -> Moved {
        let Some(placement) = self.layout.placements.at(index) else { return Moved::default() };
        let placement = &placement;
        let scale = LengthScale::new(self.cell.height());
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
        let rows = inherited.rows.saturating_add(row_pixels(scale, placement));
        let clips = |owner: LayoutRect| {
            placement.inherited_clip.is_some_and(|clip| contains_rect(paint(owner), paint(clip)))
        };
        let clip = if inherited.owner.is_some_and(clips) { inherited.rows } else { 0 };
        let owner = (rows != 0).then(|| inherited.owner.unwrap_or(placement.rect));
        let lift = lift_pixels(scale, placement);
        let only = || self.only_inside(index, placement);
        let stays = lift == 0 || only().is_some_and(|inner| follows(placement, &inner));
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

/// The half rows `layout`, the one the state retains, is painted with; `None` where every box is
/// painted on its cells.
pub(crate) fn half_rows<'a>(
    state: &'a EngineState,
    layout: &'a LayoutResult,
) -> Option<HalfRows<'a>> {
    // Layout in pixels puts a box on its own pixels, so its cells are never half a row off.
    let placements = &layout.placements;
    if !state.pixel_text || placements.units() != LayoutUnits::CELL {
        return None;
    }
    let cell = state.cell_pixel_metrics?;
    placements.have_half_rows().then(|| HalfRows {
        state,
        layout,
        cell,
        overlays: OnceCell::new(),
        moved: RefCell::default(),
    })
}
