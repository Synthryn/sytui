//! What clips a box that a transform moves, and the part of it that is painted.
//!
//! Layout clips a box by all that is around it where layout has them. Under a transform some of
//! those clips go with the box and others stay, so each goes its own way first, and only where
//! all of them end up does it count what fits. A clip that the paint tree sets around the box
//! already, or that is the edge of the window, is left out: with it the picture of a box would be
//! another one at every step past that edge.

use std::collections::BTreeMap;

use super::model::{PlacementPaint, contains_rect, fit_paint_rect, intersect_rect};
use super::transform::Affine;
use super::validation::output_bounds;
use crate::{FramePipelineError, LayoutResult, LayoutUnits, PaintRect, PixelGeometry};

/// Farther than any edge that is drawn: an axis nothing clips.
const OPEN: (i32, i32) = (-1_000_000_000, 1_000_000_000);
const EVERYWHERE: PaintRect = PaintRect::new(OPEN.0, OPEN.0, 2_000_000_000, 2_000_000_000);

/// The clips around a box in device pixels where layout has them, from the inside out, each with
/// the number of the transformed frame it goes with.
#[derive(Clone, Debug)]
pub(super) struct DeviceClips {
    /// The frame this box moves itself.
    pub(super) moves: Option<usize>,
    parts: Vec<(PaintRect, Option<usize>)>,
    within: Option<usize>,
}

impl DeviceClips {
    /// The one that goes with `frame`.
    pub(super) fn with(&self, frame: Option<usize>) -> Option<PaintRect> {
        self.parts.iter().find(|(_, by)| *by == frame).map(|(clip, _)| *clip)
    }

    /// Those of the box at `index`; `None` when no transform moves it.
    pub(super) fn of(
        layout: &LayoutResult,
        index: usize,
        geometry: &PixelGeometry,
    ) -> Result<Option<Self>, FramePipelineError> {
        let Some(clips) = layout.placements.moved_clips(index) else { return Ok(None) };
        let units = layout.placements.units();
        let parts = clips.parts.iter().map(|part| {
            let (left, right) = device_edges(geometry, units, false, part.across)?;
            let (top, bottom) = device_edges(geometry, units, true, part.down)?;
            let rect = PaintRect::new(left, top, right.abs_diff(left), bottom.abs_diff(top));
            Ok::<_, FramePipelineError>((rect, part.moved_by))
        });
        let parts = parts.collect::<Result<_, _>>()?;
        Ok(Some(Self { moves: clips.moves, parts, within: clips.within }))
    }
}

fn device_edges(
    geometry: &PixelGeometry,
    units: LayoutUnits,
    down: bool,
    edges: Option<(i32, i32)>,
) -> Result<(i32, i32), FramePipelineError> {
    let Some(edges) = edges else { return Ok(OPEN) };
    geometry.device_edges(units, down, edges).map_err(|error| {
        FramePipelineError::Engine(crate::EngineError::invalid_input(error.to_string()))
    })
}

/// Where a box or a clip goes.
#[derive(Clone, Copy, PartialEq)]
pub(super) struct Way {
    pub(super) affine: Affine,
    /// How much of its move is parts of a cell that the grid left over, in pixels.
    pub(super) grid: (f64, f64),
}

impl Way {
    pub(super) const STAYS: Self = Self { affine: Affine::IDENTITY, grid: (0.0, 0.0) };

    /// Where the transforms alone take it.
    fn off_grid(self) -> Affine {
        self.affine.without(self.grid)
    }

    /// The same with other parts of a cell.
    fn on_grid(self, grid: (f64, f64)) -> Self {
        Self { affine: self.off_grid().without((-grid.0, -grid.1)), grid }
    }

    /// The same and so many pixels further down, to where the grid left no room.
    pub(super) fn dropped(self, by: f64) -> Self {
        self.on_grid((self.grid.0, self.grid.1 + by))
    }
}

/// A clip where layout has it, and where the box that cuts with it goes.
#[derive(Clone, Copy)]
pub(super) struct Passed {
    clip: PaintRect,
    grid: (f64, f64),
}

impl Passed {
    pub(super) fn new(clip: PaintRect, by: Way) -> Self {
        Self { clip, grid: by.grid }
    }

    /// Where `clip` goes for a box in one that goes `way` and passes this on. It is the clip of an
    /// outer box, which half rows further in leave where it is, or else of that box itself.
    pub(super) fn way_of(passed: Option<Self>, clip: PaintRect, way: Way) -> Way {
        passed.filter(|passed| passed.clip == clip).map_or(way, |passed| way.on_grid(passed.grid))
    }
}

/// A region that cuts what is in it. A box drawn half a row off its cells is still the one layout
/// placed, so what the transforms alone leave whole is not cut for that half row.
#[derive(Clone, Copy)]
struct Cut {
    /// Where the transforms alone have it; empty when nothing is left of it.
    off_grid: PaintRect,
    drawn: PaintRect,
    /// Where layout has it; empty like the other.
    at_rest: PaintRect,
}

impl Cut {
    const NONE: Self = Self::still(EVERYWHERE);

    const fn still(region: PaintRect) -> Self {
        Self { off_grid: region, drawn: region, at_rest: region }
    }

    fn and(self, clip: PaintRect, by: Way) -> Option<Self> {
        self.within(Self {
            off_grid: by.off_grid().rect(clip),
            drawn: by.affine.rect(clip),
            at_rest: clip,
        })
    }

    /// What both leave; `None` when nothing that is drawn is.
    fn within(self, other: Self) -> Option<Self> {
        let both = |a: PaintRect, b| intersect_rect(a, b).unwrap_or(PaintRect::new(a.x, a.y, 0, 0));
        Some(Self {
            off_grid: both(self.off_grid, other.off_grid),
            at_rest: both(self.at_rest, other.at_rest),
            drawn: intersect_rect(self.drawn, other.drawn)?,
        })
    }

    /// The clip of a box that layout showed whole and that paints on `reach`. A side it does not
    /// reach past stays open up to `open`: what is in the box may be painted half a row off there, as
    /// it is at rest.
    fn at_the_sides(self, reach: &[PaintRect], open: PaintRect) -> PaintRect {
        let (edge, drawn, open) = (sides(self.off_grid), sides(self.drawn), sides(open));
        let past = |side: usize| {
            reach.iter().any(|rect| {
                let to = sides(*rect)[side];
                if side < 2 { to < edge[side] } else { to > edge[side] }
            })
        };
        let [left, top, right, bottom] =
            std::array::from_fn(|side| if past(side) { drawn[side] } else { open[side] });
        PaintRect::new(left, top, right.abs_diff(left), bottom.abs_diff(top))
    }
}

/// Left, top, right and bottom.
fn sides(rect: PaintRect) -> [i32; 4] {
    let end = |start: i32, length: u32| start.saturating_add_unsigned(length);
    [rect.x, rect.y, end(rect.x, rect.width), end(rect.y, rect.height)]
}

/// A box with a transform, for what is in it.
struct Mover {
    /// Where its content goes.
    content: Way,
    /// The region in which it shows; `None` when nothing around it does.
    near: Option<PaintRect>,
    /// What of that its content still has to be cut to.
    cuts: Option<Cut>,
}

/// The transformed boxes met so far, by the frames they move.
#[derive(Default)]
pub(super) struct Movers(BTreeMap<usize, Mover>);

/// Where a box and what is around it go.
pub(super) struct Going<'a> {
    /// Its box and its content where layout has them.
    pub(super) at_rest: (PaintRect, PaintRect),
    /// The box itself.
    pub(super) own: Way,
    /// What it holds.
    pub(super) content: Way,
    /// A clip that stands where the boxes around it do, with the frame they go with.
    pub(super) around: &'a dyn Fn(PaintRect, Option<usize>) -> Option<Way>,
}

impl Movers {
    /// Cut `record`, which is where it is drawn, to what shows of it there.
    pub(super) fn settle(
        &mut self,
        record: &mut PlacementPaint,
        node: &crate::node::RetainedNode,
        window: PaintRect,
        going: &Going<'_>,
    ) -> Result<(), FramePipelineError> {
        let Some(clips) = record.moved_clips.take() else { return Ok(()) };
        let outer = clips.within.and_then(|frame| self.0.get(&frame));
        let mut cut = Some(outer.and_then(|outer| outer.cuts).unwrap_or(Cut::NONE));
        for (clip, moved_by) in &clips.parts {
            let by = if clips.moves.is_some() && clips.moves == *moved_by {
                going.own
            } else {
                let table = || moved_by.and_then(|frame| self.0.get(&frame)).map(|by| by.content);
                (going.around)(*clip, *moved_by).or_else(table).unwrap_or(Way::STAYS)
            };
            cut = cut.and_then(|cut| cut.and(*clip, by));
        }
        let near = match clips.within {
            // Out of sight with the box around it, it stays as it is for when they come back.
            Some(_) => outer.and_then(|outer| outer.near).and_then(|near| {
                let cut = cut?.drawn;
                Some(intersect_rect(near, cut).unwrap_or(cut))
            }),
            None => cut.map(|cut| cut.drawn),
        };
        let fitted = near.and_then(|near| {
            Some((
                fit_paint_rect(record.bounds, near)?,
                fit_paint_rect(record.content_bounds, near)?,
            ))
        });
        // The terminal cuts at the edge of the window.
        let cut = cut.filter(|cut| !contains_rect(cut.drawn, window));
        let mut opened = false;
        if let Some((bounds, content)) = fitted {
            (record.bounds, record.content_bounds) = (bounds, content);
            let open = paintable(window);
            let limited = cut.and_then(|cut| cut.within(Cut::still(open)));
            record.clip = match limited {
                Some(cut) => needed_clip(record, node, &cut, (going, open))?,
                None => None,
            };
            opened = limited.is_some_and(|cut| record.clip.is_some_and(|clip| clip != cut.drawn));
        } else {
            record.hidden = true;
            record.bounds = PaintRect::new(window.x, window.y, 1, 1);
            (record.content_bounds, record.clip) = (record.bounds, None);
        }
        if let Some(frame) = clips.moves {
            // The boxes of an overlay paint one by one, so nothing around them cuts them.
            let cuts =
                cut.filter(|_| opened || record.clip.is_none() || record.placement.is_overlay);
            self.0.insert(frame, Mover { content: going.content, near, cuts });
        }
        Ok(())
    }
}

/// The clip a record needs to stay in `cut`, by its own style. Sides it leaves open end at `open`.
fn needed_clip(
    record: &PlacementPaint,
    node: &crate::node::RetainedNode,
    cut: &Cut,
    (going, open): (&Going<'_>, PaintRect),
) -> Result<Option<PaintRect>, FramePipelineError> {
    let (style, scale) = (&record.style, record.scale);
    let needed = |(bounds, content), clip| {
        super::planning::clip_of(node, style, (bounds, content, clip), scale)
    };
    let by = going.own.off_grid();
    // A box past the paint limit is the part of it that is painted.
    let fitted = |rect, near, or| fit_paint_rect(rect, near).unwrap_or(or);
    let (bounds, content) = going.at_rest;
    let boxes = (
        fitted(by.rect(bounds), cut.drawn, record.bounds),
        fitted(by.rect(content), cut.drawn, record.content_bounds),
    );
    if needed(boxes, cut.off_grid)?.is_none() {
        return Ok(None);
    }
    let at_rest = (
        fitted(bounds, cut.at_rest, record.bounds),
        fitted(content, cut.at_rest, record.content_bounds),
    );
    if needed(at_rest, cut.at_rest)?.is_some() {
        return Ok(Some(cut.drawn));
    }
    let reach = [boxes.0, boxes.1, output_bounds(style, boxes.0, scale)?];
    Ok(Some(cut.at_the_sides(&reach, open)))
}

/// As far around the window as a clip may reach.
fn paintable(window: PaintRect) -> PaintRect {
    let most = sytui_engine_paint::MAX_PAINT_DIMENSION;
    let back = most / 2;
    PaintRect::new(
        window.x.saturating_sub_unsigned(back),
        window.y.saturating_sub_unsigned(back),
        most,
        most,
    )
}
