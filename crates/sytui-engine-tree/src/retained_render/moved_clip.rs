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

/// A box with a transform, for what is in it.
struct Mover {
    /// Where its content goes.
    content: Affine,
    /// The region in which it shows; `None` when nothing around it does.
    near: Option<PaintRect>,
    /// What of that its content still has to be cut to.
    cuts: Option<PaintRect>,
}

/// The transformed boxes met so far, by the frames they move.
#[derive(Default)]
pub(super) struct Movers(BTreeMap<usize, Mover>);

/// Where a box and what is around it go.
pub(super) struct Going<'a> {
    /// The box itself.
    pub(super) own: Affine,
    /// What it holds.
    pub(super) content: Affine,
    /// A clip that stands where the boxes around it do, with the frame they go with.
    pub(super) around: &'a dyn Fn(PaintRect, Option<usize>) -> Option<Affine>,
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
        let mut cut = Some(outer.and_then(|outer| outer.cuts).unwrap_or(EVERYWHERE));
        for (clip, moved_by) in &clips.parts {
            let by = if clips.moves.is_some() && clips.moves == *moved_by {
                going.own
            } else {
                let table = || moved_by.and_then(|frame| self.0.get(&frame)).map(|by| by.content);
                (going.around)(*clip, *moved_by).or_else(table).unwrap_or(Affine::IDENTITY)
            };
            cut = cut.and_then(|cut| intersect_rect(cut, by.rect(*clip)));
        }
        let near = match clips.within {
            // Out of sight with the box around it, it stays as it is for when they come back.
            Some(_) => outer.and_then(|outer| outer.near).and_then(|near| {
                let cut = cut?;
                Some(intersect_rect(near, cut).unwrap_or(cut))
            }),
            None => cut,
        };
        let fitted = near.and_then(|near| {
            Some((
                fit_paint_rect(record.bounds, near)?,
                fit_paint_rect(record.content_bounds, near)?,
            ))
        });
        // The terminal cuts at the edge of the window.
        let cut = cut.filter(|cut| !contains_rect(*cut, window));
        if let Some((bounds, content)) = fitted {
            (record.bounds, record.content_bounds) = (bounds, content);
            let limited = cut.and_then(|cut| intersect_rect(cut, paintable(window)));
            record.clip = match limited {
                Some(clip) => needed_clip(record, node, (bounds, content), clip)?,
                None => None,
            };
        } else {
            record.hidden = true;
            record.bounds = PaintRect::new(window.x, window.y, 1, 1);
            (record.content_bounds, record.clip) = (record.bounds, None);
        }
        if let Some(frame) = clips.moves {
            // The boxes of an overlay paint one by one, so nothing around them cuts them.
            let cuts = cut.filter(|_| record.clip.is_none() || record.placement.is_overlay);
            self.0.insert(frame, Mover { content: going.content, near, cuts });
        }
        Ok(())
    }
}

/// The clip a record needs to stay in `clip`, by its own style.
fn needed_clip(
    record: &PlacementPaint,
    node: &crate::node::RetainedNode,
    (bounds, content): (PaintRect, PaintRect),
    clip: PaintRect,
) -> Result<Option<PaintRect>, FramePipelineError> {
    super::planning::clip_of(node, &record.style, (bounds, content, clip), record.scale)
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
