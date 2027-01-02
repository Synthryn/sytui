//! Where the cells hold a box that `translate` or `scale` draws elsewhere than layout placed it.
//!
//! On the cell route a box and everything in it move by whole cells. The solved placements
//! themselves move, so paint, clips, hit testing and the reported geometry agree; layout stays
//! where it was, as `transform` leaves it in CSS. `scale` has no cell form.
//!
//! The pixel route moves and scales by pixels in `retained_render::transform` instead. Its pictures
//! are under the letters, so the cells beneath take the letters from where a box is drawn: they
//! follow the same [`Affine`], rounded to cells.
use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::LayoutResult;
use crate::retained_render::{Affine, OffCells, UNCLIPPED};
use crate::tree::RetainedNode;
use crate::{
    EngineState, LayoutPlacement, LayoutPosition, LayoutRect, LayoutShift, PaintRect,
    PixelDimensions,
};

/// A logical cell in CSS pixels.
const CELL_WIDTH: u32 = 8;
const CELL_HEIGHT: u32 = 16;
/// Far past any terminal, and far from overflow.
const LIMIT: f64 = 100_000.0;

/// How the boxes are drawn.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Drawn {
    /// As cells.
    Cells,
    /// As pictures, where a cell has this many device pixels.
    Pictures(PixelDimensions),
}

/// How far the edges of a box move.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct Edges {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

/// Where one placement inside a translated box ends up.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CellOffset {
    index: usize,
    rect: Edges,
    content: Edges,
    clip: Option<LayoutRect>,
    /// Kept out of sight whatever its clip, as the source of an overlay is, and what is drawn
    /// outside its clip.
    hidden: bool,
}

/// Half a cell stays where layout put it: a one-row box centred by `-50%` keeps its row.
#[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
fn cells(value: f64) -> i32 {
    (value.abs() - 0.5).ceil().clamp(0.0, LIMIT).copysign(value) as i32
}

/// [`cells`] of `pixels` where a cell has `cell` of them.
#[expect(clippy::cast_precision_loss, reason = "device coordinates are far below 2^52")]
fn whole_cells(pixels: i64, cell: u32) -> i32 {
    cells(pixels as f64 / f64::from(cell))
}

/// The node's own translation of a box of `rect`, from its retained `px percent ch` numbers.
fn own(value: &PropertyValue, rect: LayoutRect) -> (i32, i32) {
    let PropertyValue::Text(text) = value else { return (0, 0) };
    let mut numbers = text.as_str().split(' ').map(|part| part.parse::<f64>().unwrap_or(0.0));
    let [x_px, x_percent, x_ch, y_px, y_percent, y_ch] =
        std::array::from_fn(|_| numbers.next().unwrap_or(0.0));
    let (cell_width, cell_height) = (f64::from(CELL_WIDTH), f64::from(CELL_HEIGHT));
    let x = x_px / cell_width + x_percent / 100.0 * f64::from(rect.width) + x_ch;
    let y = y_px / cell_height
        + y_percent / 100.0 * f64::from(rect.height)
        + y_ch * cell_width / cell_height;
    (cells(x), cells(y))
}

fn end(start: i32, length: u32) -> i32 {
    start.saturating_add_unsigned(length)
}

impl Edges {
    fn of(self, rect: LayoutRect) -> LayoutRect {
        let (x, y) = (rect.x.saturating_add(self.left), rect.y.saturating_add(self.top));
        let length =
            |end: i32, start: i32| u32::try_from(i64::from(end) - i64::from(start)).unwrap_or(0);
        LayoutRect {
            x,
            y,
            width: length(end(rect.x, rect.width).saturating_add(self.right), x),
            height: length(end(rect.y, rect.height).saturating_add(self.bottom), y),
        }
    }
}

/// How far the ends of `length` cells from `start` move when they are drawn on the `extent` pixels
/// from `to`. What is drawn has a cell, however thin it is.
fn stretch((start, length): (i32, u32), (to, extent): (i32, u32), cell: u32) -> (i32, i32) {
    let (to, extent, size) = (i64::from(to), i64::from(extent), i64::from(cell));
    let end = end(start, length);
    let near = |edge: i32, pixel: i64| {
        edge.saturating_add(whole_cells(pixel - i64::from(edge) * size, cell))
    };
    let (first, last) = (near(start, to), near(end, to + extent));
    let (first, last) = if extent == 0 {
        (first, first)
    } else if first < last {
        (first, last)
    } else {
        let middle = i32::try_from((2 * to + extent).div_euclid(2 * size)).unwrap_or(first);
        (middle, middle.saturating_add(1))
    };
    (first.saturating_sub(start), last.saturating_sub(end))
}

/// How far `length` cells from `start` move with their middle: letters keep their size in cells.
fn carry((start, length): (i32, u32), (to, extent): (i32, u32), cell: u32) -> (i32, i32) {
    if extent == 0 {
        return stretch((start, length), (to, extent), cell);
    }
    let twice = |start: i64, length: u32| 2 * start + i64::from(length);
    let was = twice(i64::from(start), length) * i64::from(cell);
    let by = whole_cells(twice(i64::from(to), extent) - was, 2 * cell);
    (by, by)
}

impl Drawn {
    const fn cell(self) -> (u32, u32) {
        match self {
            Self::Cells => (CELL_WIDTH, CELL_HEIGHT),
            Self::Pictures(cell) => (cell.width(), cell.height()),
        }
    }

    fn pixels(self, rect: LayoutRect) -> PaintRect {
        let (width, height) = self.cell();
        let at =
            |start: i32, cell: u32| start.saturating_mul(i32::try_from(cell).unwrap_or(i32::MAX));
        PaintRect::new(
            at(rect.x, width),
            at(rect.y, height),
            rect.width.saturating_mul(width),
            rect.height.saturating_mul(height),
        )
    }

    /// What the node itself does to its box of `rect`.
    fn own(self, node: &RetainedNode, rect: LayoutRect) -> Affine {
        match self {
            Self::Cells => {
                let (x, y) = node.styles.get("translate").map_or((0, 0), |value| own(value, rect));
                let (width, height) = (f64::from(CELL_WIDTH), f64::from(CELL_HEIGHT));
                Affine::shift(f64::from(x) * width, f64::from(y) * height)
            }
            Self::Pictures(cell) => Affine::of(node, self.pixels(rect), cell),
        }
    }

    /// The device pixels `rect` is drawn on through `affine`.
    fn device(self, rect: LayoutRect, affine: Affine) -> LayoutRect {
        layout_rect(affine.rect(self.pixels(rect)))
    }

    /// How far the edges of `rect` move through `affine`, which scales a box that is not `letters`.
    fn edges(self, rect: LayoutRect, affine: Affine, letters: bool) -> Edges {
        let to = self.device(rect, affine);
        let (width, height) = self.cell();
        let along = if letters { carry } else { stretch };
        let (left, right) = along((rect.x, rect.width), (to.x, to.width), width);
        let (top, bottom) = along((rect.y, rect.height), (to.y, to.height), height);
        Edges { left, top, right, bottom }
    }

    /// `edges` of the box of `rect` that is also half a row off its cells, `painted` with both. Two
    /// halves are a row: it has every row it is painted over and none it is not painted on. A row it
    /// is painted on in part stays as the transform alone has it.
    fn under(self, edges: Edges, rect: LayoutRect, painted: PaintRect) -> Edges {
        if painted.height == 0 {
            return edges;
        }
        let size = i64::from(self.cell().1);
        let from = i64::from(painted.y);
        let until = from + i64::from(painted.height);
        let near = |edge: i32, pixel: i64| {
            let (least, most) = (pixel.div_euclid(size), (pixel + size - 1).div_euclid(size));
            i64::from(edge).clamp(least, most)
        };
        let cells = edges.of(rect);
        let (first, last) = (near(cells.y, from), near(end(cells.y, cells.height), until));
        let (first, last) = if first < last {
            (first, last)
        } else {
            let middle = (from + until).div_euclid(2 * size);
            (middle, middle + 1)
        };
        let by = |to: i64, start: i32| i32::try_from(to - i64::from(start)).unwrap_or(0);
        Edges { top: by(first, rect.y), bottom: by(last, end(rect.y, rect.height)), ..edges }
    }
}

const fn layout_rect(PaintRect { x, y, width, height }: PaintRect) -> LayoutRect {
    LayoutRect { x, y, width, height }
}

fn intersection(a: LayoutRect, b: LayoutRect) -> Option<LayoutRect> {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let end = |start: i32, length: u32| i64::from(start) + i64::from(length);
    let width = end(a.x, a.width).min(end(b.x, b.width)) - i64::from(x);
    let height = end(a.y, a.height).min(end(b.y, b.height)) - i64::from(y);
    let width = u32::try_from(width).ok().filter(|width| *width > 0)?;
    let height = u32::try_from(height).ok().filter(|height| *height > 0)?;
    Some(LayoutRect { x, y, width, height })
}

/// What a box shows through. A box thinner than a cell still takes one, so only the pixels tell
/// whether any of it is in view.
#[derive(Clone, Copy)]
struct Window {
    cells: LayoutRect,
    pixels: LayoutRect,
}

/// What the boxes inside a moved node inherit from it.
#[derive(Clone, Copy)]
struct Moved {
    through: Affine,
    child_clip: Option<Window>,
    /// Whether it holds the absolutely positioned boxes below it.
    positioned: bool,
    overlay: bool,
}

/// The clip of a box inside a translated one: what its container, moved, now gives it, or the
/// solved clip when the container did not move.
fn clip_of(
    (state, drawn): (&EngineState, Drawn),
    moved: &BTreeMap<NodeId, Moved>,
    (node, position): (&RetainedNode, LayoutPosition),
    placement: &LayoutPlacement,
) -> Option<Window> {
    let solved = || {
        let cells = placement.inherited_clip?;
        Some(Window { cells, pixels: drawn.device(cells, Affine::IDENTITY) })
    };
    if position == LayoutPosition::Fixed {
        return solved();
    }
    let mut at = node.parent;
    while let Some(id) = at {
        let Some(container) =
            moved.get(&id).filter(|container| !placement.is_overlay || container.overlay)
        else {
            break;
        };
        at = state.nodes.get(&id).and_then(|node| node.parent);
        if position != LayoutPosition::Absolute || container.positioned || at.is_none() {
            return container.child_clip;
        }
    }
    solved()
}

/// The placements of `result` that are `drawn` elsewhere than layout placed them.
pub(crate) fn cell_offsets(
    state: &EngineState,
    result: &LayoutResult,
    drawn: Drawn,
) -> Vec<CellOffset> {
    let moving = state.nodes.moving();
    if !(moving.translate || moving.scale && matches!(drawn, Drawn::Pictures(_))) {
        return Vec::new();
    }
    let node_of = |id: Option<u64>| {
        let id = NodeId::new(id?).ok()?;
        state.nodes.get(&id).map(|node| (id, node))
    };
    let off_cells = match drawn {
        Drawn::Cells => None,
        Drawn::Pictures(cell) => Some(OffCells::of(state, result, cell)),
    };
    let mut moved = BTreeMap::<NodeId, Moved>::new();
    let mut offsets = Vec::new();
    for (index, placement) in result.placements.iter().enumerate() {
        let Some((id, node)) = node_of(placement.paint_source_id()) else { continue };
        // An overlay is a layer of its own: only overlay ancestors move it.
        let inherited = node
            .parent
            .and_then(|parent| moved.get(&parent))
            .filter(|inherited| !placement.is_overlay || inherited.overlay);
        let own = drawn.own(node, placement.rect);
        if own == Affine::IDENTITY && inherited.is_none() {
            continue;
        }
        let above = inherited.map_or(Affine::IDENTITY, |inherited| inherited.through);
        let through = above.after(own);
        // The parts of an inline box lie where its full size has them.
        let parts = result.placements.fragments(placement.id).is_some();
        let letters = parts || crate::frame_pipeline::text_for_node(node).is_some();
        let painted = off_cells.as_ref().and_then(|off_cells| {
            off_cells.painted((index, placement), drawn.pixels(placement.rect), through)
        });
        let mut rect = drawn.edges(placement.rect, through, parts);
        if let Some(painted) = painted.filter(|_| !parts) {
            rect = drawn.under(rect, placement.rect, painted);
        }
        let content = drawn.edges(placement.content_rect, through, letters);
        let layout = state.layout_cache.node(id.get(), placement.generation);
        let position = layout.map_or(LayoutPosition::Static, |layout| layout.position);
        let window = clip_of((state, drawn), &moved, (node, position), placement);
        let child_clip = layout.map_or(window, |layout| {
            let own = layout.child_clip(placement.content_rect, Some(UNCLIPPED))?;
            let cells = drawn.edges(own, through, false).of(own);
            let window = window?;
            Some(Window {
                cells: intersection(cells, window.cells)?,
                pixels: intersection(drawn.device(own, through), window.pixels)?,
            })
        });
        let positioned = position != LayoutPosition::Static;
        moved.insert(id, Moved { through, child_clip, positioned, overlay: placement.is_overlay });
        let stays = Edges::default();
        let clip = window.map(|window| window.cells);
        let cut_away = !letters
            && window.is_some_and(|window| {
                let to = painted.map_or_else(|| drawn.device(placement.rect, through), layout_rect);
                intersection(to, window.pixels).is_none()
            });
        if rect != stays || content != stays || clip != placement.inherited_clip {
            let source = !placement.visible
                && placement
                    .inherited_clip
                    .is_some_and(|clip| intersection(clip, placement.shown_rect()).is_some());
            let hidden = source || cut_away;
            offsets.push(CellOffset { index, rect, content, clip, hidden });
        }
    }
    offsets
}

/// `result` with `offsets` applied; untouched, and still shared, without any.
pub(crate) fn moved(mut result: LayoutResult, offsets: &[CellOffset]) -> LayoutResult {
    if offsets.is_empty() {
        return result;
    }
    for offset in offsets {
        let Some(placement) = result.placements.get_mut(offset.index) else { continue };
        placement.rect = offset.rect.of(placement.rect);
        placement.content_rect = offset.content.of(placement.content_rect);
        placement.inherited_clip = offset.clip;
        placement.clipped_rect = offset
            .clip
            .filter(|_| !offset.hidden)
            .and_then(|clip| intersection(clip, placement.shown_rect()));
        placement.visible = placement.clipped_rect.is_some();
    }
    result
}

/// Where the boxes `offsets` moved are drawn, for the overlays placed against them. The copy of
/// a box in an overlay speaks for it, moved or not.
pub(crate) fn shifts<'a>(
    result: &'a LayoutResult,
    offsets: &'a [CellOffset],
) -> impl Iterator<Item = (u64, Option<LayoutShift>)> + 'a {
    let mut pending = offsets.iter().peekable();
    result.placements.iter().enumerate().filter_map(move |(index, placement)| {
        let offset = pending.next_if(|offset| offset.index == index);
        if offset.is_none() && !placement.is_overlay {
            return None;
        }
        let node = placement.paint_source_id()?;
        let shift = offset.map(|offset| LayoutShift {
            columns: offset.rect.left,
            rows: offset.rect.top,
            visible: placement.visible,
        });
        Some((node, shift))
    })
}
