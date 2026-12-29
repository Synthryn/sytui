//! CSS `translate` on the cell route: a box and everything in it move by whole cells.
//!
//! The solved placements themselves move, so paint, clips, hit testing and the reported geometry
//! agree; layout stays where it was, as `transform` leaves it in CSS. The pixel route moves by
//! pixels in `retained_render::transform` instead. `scale` has no cell form.
use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::LayoutResult;
use crate::tree::RetainedNode;
use crate::{EngineState, LayoutPlacement, LayoutPosition, LayoutRect, LayoutShift};

/// A logical cell in CSS pixels.
const CELL_WIDTH: f64 = 8.0;
const CELL_HEIGHT: f64 = 16.0;
/// Far past any terminal, and far from overflow.
const LIMIT: f64 = 100_000.0;

/// Where one placement inside a translated box ends up.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CellOffset {
    index: usize,
    own: (i32, i32),
    clip: Option<LayoutRect>,
    /// Kept out of sight whatever its clip, as the source of an overlay is.
    hidden: bool,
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

/// What the boxes inside a moved node inherit from it.
#[derive(Clone, Copy)]
struct Moved {
    by: (i32, i32),
    child_clip: Option<LayoutRect>,
    /// Whether it holds the absolutely positioned boxes below it.
    positioned: bool,
    overlay: bool,
}

/// The clip of a box inside a translated one: what its container, moved, now gives it, or the
/// solved clip when the container did not move.
fn clip_of(
    state: &EngineState,
    moved: &BTreeMap<NodeId, Moved>,
    (node, position): (&RetainedNode, LayoutPosition),
    placement: &LayoutPlacement,
) -> Option<LayoutRect> {
    if position == LayoutPosition::Fixed {
        return placement.inherited_clip;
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
    placement.inherited_clip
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
    let mut moved = BTreeMap::<NodeId, Moved>::new();
    let mut offsets = Vec::new();
    for (index, placement) in result.placements.iter().enumerate() {
        let Some((id, node)) = node_of(placement.paint_source_id()) else { continue };
        // An overlay is a layer of its own: only overlay ancestors move it.
        let inherited = node
            .parent
            .and_then(|parent| moved.get(&parent))
            .filter(|inherited| !placement.is_overlay || inherited.overlay);
        let step = node.styles.get("translate").map_or((0, 0), |value| own(value, placement.rect));
        if step == (0, 0) && inherited.is_none() {
            continue;
        }
        let above = inherited.map_or((0, 0), |inherited| inherited.by);
        let by = (above.0.saturating_add(step.0), above.1.saturating_add(step.1));
        let layout = state.layout_cache.node(id.get(), placement.generation);
        let position = layout.map_or(LayoutPosition::Static, |layout| layout.position);
        let clip = clip_of(state, &moved, (node, position), placement);
        let child_clip = layout
            .map_or(clip, |layout| layout.child_clip(shifted(placement.content_rect, by), clip));
        let positioned = position != LayoutPosition::Static;
        moved.insert(id, Moved { by, child_clip, positioned, overlay: placement.is_overlay });
        if by != (0, 0) || clip != placement.inherited_clip {
            let hidden = !placement.visible
                && placement
                    .inherited_clip
                    .is_some_and(|clip| intersection(clip, placement.shown_rect()).is_some());
            offsets.push(CellOffset { index, own: by, clip, hidden });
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
        placement.rect = shifted(placement.rect, offset.own);
        placement.content_rect = shifted(placement.content_rect, offset.own);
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
            columns: offset.own.0,
            rows: offset.own.1,
            visible: placement.visible,
        });
        Some((node, shift))
    })
}
