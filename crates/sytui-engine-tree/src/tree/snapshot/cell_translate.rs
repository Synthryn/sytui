//! CSS `translate` on the cell route: a box and everything in it move by whole cells.
//!
//! The solved placements themselves move, so paint, clips, hit testing and the reported geometry
//! agree; layout stays where it was, as `transform` leaves it in CSS. The pixel route moves by
//! pixels in `retained_render::transform` instead. `scale` has no cell form.
use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::{LayoutResult, LayoutViewport};
use crate::{EngineState, LayoutRect};

/// A logical cell in CSS pixels.
const CELL_WIDTH: f64 = 8.0;
const CELL_HEIGHT: f64 = 16.0;
/// Far past any terminal, and far from overflow.
const LIMIT: f64 = 100_000.0;

/// The cells one placement moves by; `owner_clip` is set when its inherited clip is the overflow
/// of a box that moved, which then moves with it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CellOffset {
    index: usize,
    own: (i32, i32),
    clip: (i32, i32),
}

/// Half a cell stays where layout put it: a one-row box centred by `-50%` keeps its row.
#[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
fn cells(value: f64) -> i32 {
    (value.abs() - 0.5).ceil().clamp(0.0, LIMIT).copysign(value) as i32
}

/// The node's own translation of a box of `rect`, from its retained `px percent ch` numbers.
fn own(value: &PropertyValue, rect: LayoutRect) -> (i32, i32) {
    let PropertyValue::Text(text) = value else { return (0, 0) };
    let mut numbers = text.as_str().split(' ').map(|part| part.parse::<f64>().unwrap_or(0.0));
    let [x_px, x_percent, x_ch, y_px, y_percent, y_ch] =
        std::array::from_fn(|_| numbers.next().unwrap_or(0.0));
    let x = x_px / CELL_WIDTH + x_percent / 100.0 * f64::from(rect.width) + x_ch;
    let y = y_px / CELL_HEIGHT
        + y_percent / 100.0 * f64::from(rect.height)
        + y_ch * CELL_WIDTH / CELL_HEIGHT;
    (cells(x), cells(y))
}

fn contains(outer: LayoutRect, inner: LayoutRect) -> bool {
    let end = |start: i32, length: u32| i64::from(start) + i64::from(length);
    inner.x >= outer.x
        && inner.y >= outer.y
        && end(inner.x, inner.width) <= end(outer.x, outer.width)
        && end(inner.y, inner.height) <= end(outer.y, outer.height)
}

fn shifted(rect: LayoutRect, (x, y): (i32, i32)) -> LayoutRect {
    LayoutRect { x: rect.x.saturating_add(x), y: rect.y.saturating_add(y), ..rect }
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

fn viewport_rect(viewport: LayoutViewport) -> LayoutRect {
    LayoutRect { x: 0, y: 0, width: viewport.columns, height: viewport.rows }
}

/// What the boxes inside a node inherit from it.
#[derive(Clone, Copy)]
struct Moved {
    by: (i32, i32),
    /// The layout box of the nearest box that moved itself.
    owner: LayoutRect,
    overlay: bool,
}

/// The placements of `result` that a `translate` moves.
pub(crate) fn cell_offsets(state: &EngineState, result: &LayoutResult) -> Vec<CellOffset> {
    let node_of = |id: Option<u64>| {
        let id = NodeId::new(id?).ok()?;
        state.nodes.get(&id).map(|node| (id, node))
    };
    let translated = result.placements.iter().any(|placement| {
        node_of(placement.paint_source_id())
            .is_some_and(|(_, node)| node.styles.contains_key("translate"))
    });
    if !translated {
        return Vec::new();
    }
    let viewport = viewport_rect(result.viewport);
    let mut moved = BTreeMap::<NodeId, Moved>::new();
    let mut offsets = Vec::new();
    for (index, placement) in result.placements.iter().enumerate() {
        let Some((id, node)) = node_of(placement.paint_source_id()) else { continue };
        // An overlay is a layer of its own: only overlay ancestors move it.
        let inherited = node
            .parent
            .and_then(|parent| moved.get(&parent))
            .copied()
            .filter(|inherited| !placement.is_overlay || inherited.overlay);
        let step = node.styles.get("translate").map_or((0, 0), |value| own(value, placement.rect));
        let above = inherited.map_or((0, 0), |inherited| inherited.by);
        let by = (above.0.saturating_add(step.0), above.1.saturating_add(step.1));
        let clip_moves = inherited
            .zip(placement.inherited_clip)
            .is_some_and(|(inherited, clip)| clip != viewport && contains(inherited.owner, clip));
        let owner = if step == (0, 0) {
            inherited.map(|inherited| inherited.owner)
        } else {
            Some(placement.rect)
        };
        if let Some(owner) = owner {
            moved.insert(id, Moved { by, owner, overlay: placement.is_overlay });
        }
        if by != (0, 0) || (clip_moves && above != (0, 0)) {
            let clip = if clip_moves { above } else { (0, 0) };
            offsets.push(CellOffset { index, own: by, clip });
        }
    }
    offsets
}

/// `result` with `offsets` applied; untouched, and still shared, without any.
pub(crate) fn moved(mut result: LayoutResult, offsets: &[CellOffset]) -> LayoutResult {
    if offsets.is_empty() {
        return result;
    }
    let viewport = viewport_rect(result.viewport);
    for offset in offsets {
        let Some(placement) = result.placements.get_mut(offset.index) else { continue };
        placement.rect = shifted(placement.rect, offset.own);
        placement.content_rect = shifted(placement.content_rect, offset.own);
        if offset.clip != (0, 0) {
            placement.inherited_clip = placement
                .inherited_clip
                .and_then(|clip| intersection(shifted(clip, offset.clip), viewport));
        }
        placement.clipped_rect =
            placement.inherited_clip.and_then(|clip| intersection(clip, placement.rect));
        placement.visible = placement.clipped_rect.is_some();
    }
    result
}
