//! What the cells under pictures and a pointer on them find where a transform draws a box elsewhere
//! than layout placed it.
//!
//! The terminal draws letters above pictures, so the cells hold a box where its picture is and in
//! the size that has, and take the letters from there and from nowhere else. Where a box is drawn
//! comes from `LayoutPlacements::drawn_box`, which puts the transforms around it together; here it
//! is rounded to cells, and for a pointer that reports pixels to those.

use sytui_protocol::NodeId;

use super::Engine;
use super::cell_translate::cells;
use crate::node::RetainedNode;
use crate::retained_render::{Below, OffCells, device_edge};
use crate::tree::FrameRoute;
use crate::{
    DrawnBox, DrawnRegion, EngineState, LayoutPlacement, LayoutPlacements, LayoutRect,
    LayoutResult, LayoutUnits, PixelDimensions,
};

/// The boxes of `layout` with those that transforms move held by the cells of `cell` pixels
/// they are drawn on; `None` when none of them is moved.
pub(super) fn under_pictures(
    state: &EngineState,
    layout: &LayoutResult,
    cell: PixelDimensions,
) -> Option<LayoutPlacements> {
    let placements = &layout.placements;
    let units = placements.units();
    let off_cells = OffCells::of(state, layout, cell);
    let grid = Grid { cell: (cell.width(), cell.height()), units };
    let held = placements.in_view().iter().filter_map(|index| {
        let drawn = placements.drawn_box(*index)?;
        let placement = placements.at(*index)?;
        let node = node_of(state, &placement)?;
        let keeps = keeps_size(placements, *index, node);
        let below = off_cells.below(*index, &placement);
        Some((*index, grid.holding(&placement, &drawn, keeps, below)))
    });
    let held: Vec<_> = held.collect();
    (!held.is_empty()).then(|| placements.told_as(held))
}

fn node_of<'a>(state: &'a EngineState, placement: &LayoutPlacement) -> Option<&'a RetainedNode> {
    state.nodes.get(&NodeId::new(placement.paint_source_id()?).ok()?).map(|node| &**node)
}

/// Whether the box at `index` keeps its size in cells however large it is drawn, and whether its
/// content does: the parts of an inline box lie where its full size has them, and a letter takes the
/// cells it takes.
fn keeps_size(placements: &LayoutPlacements, index: usize, node: &RetainedNode) -> (bool, bool) {
    let parts = placements.parts_at(index).is_some();
    (parts, parts || crate::frame_pipeline::text_for_node(node).is_some())
}

/// Where a pointer finds a box that a transform moves.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DrawnHit {
    /// The position of its placement.
    pub index: usize,
    /// Its cells.
    pub rect: LayoutRect,
    /// Those that show; `None` when nothing of it does.
    pub clipped_rect: Option<LayoutRect>,
    /// Every cell with something of it that shows, which is more where it ends inside one.
    pub touched: Option<LayoutRect>,
    /// The device pixels that show: left, top, right and bottom.
    pub pixels: [i32; 4],
}

impl Engine {
    /// Where a pointer finds the boxes of `layout`, which is that of the last solve, that transforms
    /// move where pictures are drawn. On the cell route the placements are there themselves.
    #[must_use]
    pub fn drawn_hits(&self, layout: &LayoutResult) -> Vec<DrawnHit> {
        let state = &self.state;
        let Some(cell) =
            state.cell_pixel_metrics.filter(|_| state.frame_route == FrameRoute::Graphics)
        else {
            return Vec::new();
        };
        let solved = &layout.placements;
        let Some(drawn) = crate::retained_render::as_drawn(state, solved, cell) else {
            return Vec::new();
        };
        let grid = Grid { cell: (cell.width(), cell.height()), units: solved.units() };
        // A box that `translate` alone would bring into view can be scaled out of it again.
        let translated = state.translated.as_ref().map_or(&[][..], |moved| moved.moved().in_view());
        let mut looked_at = [drawn.in_view(), translated].concat();
        looked_at.sort_unstable();
        looked_at.dedup();
        let hit = |index: usize| {
            let at = drawn.drawn_box(index)?;
            let placement = drawn.at(index)?;
            let keeps = keeps_size(&drawn, index, node_of(state, &placement)?);
            let held = grid.holding(&placement, &at, keeps, None);
            let pixels = grid.shown(&placement, &at);
            // A sliver at the edge of its clip can round out of it, and still shows.
            let touched = grid.touched(pixels).filter(|_| !at.hidden);
            let clipped_rect = held.clipped_rect.or(touched);
            Some(DrawnHit { index, rect: held.rect, clipped_rect, touched, pixels })
        };
        looked_at.into_iter().filter_map(hit).collect()
    }
}

/// Edges in device pixels or in cells: left, top, right and bottom.
type Edges = [i32; 4];

struct Grid {
    cell: (u32, u32),
    units: LayoutUnits,
}

impl Grid {
    /// The device pixels a region is drawn on.
    fn pixels(&self, region: DrawnRegion) -> Edges {
        let across = f64::from(self.cell.0) / f64::from(self.units.columns);
        let down = f64::from(self.cell.1) / f64::from(self.units.rows);
        [
            device_edge(region.left * across),
            device_edge(region.top * down),
            device_edge(region.right * across),
            device_edge(region.bottom * down),
        ]
    }

    /// `placement` in the cells it is `drawn` on. A box of `parts` of lines keeps its size, and so
    /// does the content of one of `letters`. The box is painted so far `below` its cells,
    /// which the transforms scale as well.
    fn holding(
        &self,
        placement: &LayoutPlacement,
        drawn: &DrawnBox,
        (parts, letters): (bool, bool),
        below: Option<Below>,
    ) -> LayoutPlacement {
        let pixels = self.pixels(drawn.rect);
        let painted = self.painted(placement, drawn, below);
        let mut rect = self.held(placement.rect, pixels, parts);
        if below.is_some() && !parts {
            rect = self.under(rect, painted);
        }
        let content_rect =
            self.held(placement.content_rect, self.pixels(drawn.content), parts || letters);
        let window = self.pixels(drawn.clip);
        // What it holds is cut by the same window, so that is told whole.
        let inherited_clip = self.touched(window);
        // A box thinner than a cell still takes one, so only the pixels tell whether it shows.
        let shows = !drawn.hidden && (letters || rect_of(common(window, painted)).is_some());
        let clipped_rect = inherited_clip.filter(|_| shows).and_then(|clip| {
            let told = LayoutPlacement { rect, content_rect, ..*placement };
            let reach = if placement.is_overlay { rect } else { told.shown_rect() };
            rect_of(common(edges(clip), edges(reach)))
        });
        LayoutPlacement {
            rect,
            content_rect,
            inherited_clip,
            clipped_rect,
            visible: clipped_rect.is_some(),
            ..*placement
        }
    }

    /// The pixels of the box where it is painted `below` the cells it has before it is transformed.
    fn painted(
        &self,
        placement: &LayoutPlacement,
        drawn: &DrawnBox,
        below: Option<Below>,
    ) -> Edges {
        let Some(below) = below.filter(|_| placement.rect.height != 0) else {
            return self.pixels(drawn.rect);
        };
        let DrawnRegion { left, top, right, bottom } = drawn.rect;
        let rows = f64::from(placement.rect.height) * f64::from(self.units.rows);
        let by = below.scaled((bottom - top) / rows) * f64::from(self.units.rows)
            / f64::from(self.cell.1);
        self.pixels(DrawnRegion { left, top: top + by, right, bottom: bottom + by })
    }

    /// `rect` of a box that is `painted` half a row off it. Half a row from layout and half a row
    /// from a transform are a whole one: it has every row it is painted over and none it is not
    /// painted on. A row it is painted on in part stays as the transform alone has it.
    fn under(&self, rect: LayoutRect, [_, top, _, bottom]: Edges) -> LayoutRect {
        if top >= bottom {
            return rect;
        }
        let size = signed(self.cell.1);
        let near =
            |edge: i32, pixel: i32| edge.clamp(pixel.div_euclid(size), -(-pixel).div_euclid(size));
        let [_, first, _, last] = edges(rect);
        let (first, last) = (near(first, top), near(last, bottom));
        let (first, last) = if first < last {
            (first, last)
        } else {
            let middle = (top + bottom).div_euclid(2 * size);
            (middle, middle + 1)
        };
        LayoutRect { y: first, height: last.abs_diff(first), ..rect }
    }

    /// The device pixels that show of `placement` where it is `drawn`: of its box, and of its text past
    /// that.
    fn shown(&self, placement: &LayoutPlacement, drawn: &DrawnBox) -> Edges {
        let mut pixels = self.pixels(drawn.rect);
        if !placement.is_overlay
            && placement.content_rect.width > 0
            && placement.content_rect.height > 0
        {
            let content = self.pixels(drawn.content);
            pixels[2] = pixels[2].max(content[2]);
            pixels[3] = pixels[3].max(content[3]);
        }
        common(self.pixels(drawn.clip), pixels)
    }

    /// The cells of a box that layout gave `rect` and that is drawn on `pixels`. One that `keeps`
    /// its size moves with its middle.
    fn held(&self, rect: LayoutRect, pixels: Edges, keeps: bool) -> LayoutRect {
        let along = if keeps { carried } else { stretched };
        let [left, top, right, bottom] = pixels;
        let (x, width) = along((rect.x, rect.width), (left, right), self.cell.0);
        let (y, height) = along((rect.y, rect.height), (top, bottom), self.cell.1);
        LayoutRect { x, y, width, height }
    }

    /// Every cell that has some of `pixels`.
    fn touched(&self, pixels: Edges) -> Option<LayoutRect> {
        let cell = [self.cell.0, self.cell.1];
        let first = |at: usize| pixels[at].div_euclid(signed(cell[at % 2]));
        let end = |at: usize| -(-pixels[at]).div_euclid(signed(cell[at % 2]));
        rect_of([pixels[0], pixels[1], pixels[2], pixels[3]])?;
        rect_of([first(0), first(1), end(2), end(3)])
    }
}

fn signed(cells: u32) -> i32 {
    i32::try_from(cells).unwrap_or(i32::MAX).max(1)
}

const fn edges(rect: LayoutRect) -> Edges {
    let right = rect.x.saturating_add_unsigned(rect.width);
    [rect.x, rect.y, right, rect.y.saturating_add_unsigned(rect.height)]
}

fn common(a: Edges, b: Edges) -> Edges {
    [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])]
}

fn rect_of([left, top, right, bottom]: Edges) -> Option<LayoutRect> {
    (left < right && top < bottom).then(|| LayoutRect {
        x: left,
        y: top,
        width: right.abs_diff(left),
        height: bottom.abs_diff(top),
    })
}

/// How many cells of `cell` pixels so many pixels are; half a cell stays where layout has it.
#[expect(clippy::cast_precision_loss, reason = "device coordinates are far below 2^52")]
fn whole_cells(pixels: i64, cell: u32) -> i32 {
    cells(pixels as f64 / f64::from(cell))
}

/// The first cell and the number of cells that stand for `length` cells from `start` where those
/// are drawn from the pixel `first` to `last`. What is drawn has a cell, however thin it is.
fn stretched((start, length): (i32, u32), (first, last): (i32, i32), cell: u32) -> (i32, u32) {
    let near = |edge: i32, pixel: i32| {
        let by = i64::from(pixel) - i64::from(edge) * i64::from(cell);
        edge.saturating_add(whole_cells(by, cell))
    };
    let (from, to) = (near(start, first), near(start.saturating_add_unsigned(length), last));
    if first >= last {
        (from, 0)
    } else if from < to {
        (from, to.abs_diff(from))
    } else {
        let middle = (i64::from(first) + i64::from(last)).div_euclid(2 * i64::from(cell));
        (i32::try_from(middle).unwrap_or(from), 1)
    }
}

/// The same for letters, which keep their size in cells and go with their middle.
fn carried((start, length): (i32, u32), (first, last): (i32, i32), cell: u32) -> (i32, u32) {
    if first >= last {
        return stretched((start, length), (first, last), cell);
    }
    let was = (2 * i64::from(start) + i64::from(length)) * i64::from(cell);
    let by = whole_cells(i64::from(first) + i64::from(last) - was, 2 * cell);
    (start.saturating_add(by), length)
}
