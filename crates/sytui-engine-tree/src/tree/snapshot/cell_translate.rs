//! CSS `translate`: a box and everything in it move, and layout stays where it was, as `transform`
//! leaves it in CSS.
//!
//! The solved placements themselves move, so clips, hit testing and the reported geometry agree with
//! what is drawn. On the cell route they move by whole cells and paint reads them too. Where
//! pictures are drawn they move by whole device pixels, and paint transforms each picture in
//! `retained_render::transform`; the cells under those are in `cells_under`.

use sytui_protocol::{NodeId, PropertyValue};

use super::{LayoutError, LayoutOverlay, LayoutResult};
use crate::node::RetainedNode;
use crate::{
    EngineState, LayoutOverlayGeometry, LayoutOverlayRule, LayoutPlacements, LayoutRect,
    LayoutShift, LayoutUnits,
};

/// A logical cell in CSS pixels.
const CELL_WIDTH: f64 = 8.0;
const CELL_HEIGHT: f64 = 16.0;
/// Far past any terminal, and far from overflow.
const LIMIT: f64 = 100_000.0;
const PIXEL_LIMIT: f64 = 16_000_000.0;

/// The boxes a `translate` moves, by position among the placements, and how far each goes to the
/// right and down in the units of the solve.
pub(crate) type Steps = Vec<(usize, (i32, i32))>;

/// The boxes of the last solve where they are drawn.
#[derive(Clone, Debug)]
pub(crate) struct Translated {
    steps: Steps,
    solved: LayoutPlacements,
    moved: LayoutPlacements,
}

impl Translated {
    /// `solved` with its boxes moved by `steps`; `held` is kept when it is that.
    pub(crate) fn of(
        solved: &LayoutPlacements,
        steps: Steps,
        held: Option<Self>,
    ) -> Result<Option<Self>, LayoutError> {
        if steps.is_empty() {
            return Ok(None);
        }
        if let Some(held) =
            held.filter(|held| held.steps == steps && held.solved.shares_array_with(solved))
        {
            return Ok(Some(held));
        }
        Ok(Some(Self { moved: solved.moved(&steps)?, solved: solved.clone(), steps }))
    }

    /// The moved boxes of `solved`, when these are they.
    pub(crate) fn moved_from(&self, solved: &LayoutPlacements) -> Option<&LayoutPlacements> {
        self.solved.shares_array_with(solved).then_some(&self.moved)
    }

    /// `solved`, which these moves are of, told how far each box goes.
    pub(crate) fn told(&self, solved: &LayoutPlacements) -> LayoutPlacements {
        let units = solved.units();
        let by = |id: u64, _| {
            let index = solved.index_of(id)?;
            let held = self.steps.binary_search_by_key(&index, |(index, _)| *index).ok()?;
            let (_, (across, down)) = *self.steps.get(held)?;
            let shift = (
                f64::from(across) * f64::from(units.columns),
                f64::from(down) * f64::from(units.rows),
            );
            Some(crate::LayoutTransform { scale: (1.0, 1.0), shift })
        };
        solved.transformed(by).unwrap_or_else(|| solved.clone())
    }

    pub(crate) const fn moved(&self) -> &LayoutPlacements {
        &self.moved
    }
}

/// Half a cell stays where layout put it: a one-row box centred by `-50%` keeps its row.
#[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
pub(super) fn cells(value: f64) -> i32 {
    (value.abs() - 0.5).ceil().clamp(0.0, LIMIT).copysign(value) as i32
}

/// The units of the whole device pixels nearest to `value` of them. Half a pixel goes right and down,
/// as it does where paint rounds an edge it moved on the screen.
#[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
fn pixels(value: f64) -> i32 {
    ((value + 0.5).floor().clamp(-PIXEL_LIMIT, PIXEL_LIMIT) * f64::from(LayoutUnits::PER_PIXEL))
        as i32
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

/// The boxes of `result` that a `translate` moves on the cell route.
pub(crate) fn cell_steps(state: &EngineState, result: &LayoutResult) -> Steps {
    let units = result.placements.units();
    steps(state, result, |node, index| {
        let rect = result.placements.at(index)?.rect;
        Some(units.point(own(node.styles.get("translate")?, rect)))
    })
}

/// The boxes of `result` that a `translate` moves where pictures are drawn, a cell being `cell`
/// pixels. Boxes that stand on cells stay on them.
pub(crate) fn pixel_steps(
    state: &EngineState,
    result: &LayoutResult,
    cell: crate::PixelDimensions,
) -> Steps {
    let units = result.placements.units();
    let (width, height) = (f64::from(cell.width()), f64::from(cell.height()));
    steps(state, result, |node, index| {
        if !node.styles.contains_key("translate") {
            return None;
        }
        let Some(solved) = result.placements.exact_at(index) else {
            let rect = result.placements.at(index)?.rect;
            let size = (f64::from(rect.width) * width, f64::from(rect.height) * height);
            let (x, y) = crate::retained_render::translated_pixels(node, size, cell);
            return Some((cells(x / width), cells(y / height)));
        };
        let drawn = units.pixel_rect(solved.rect);
        let size = (f64::from(drawn.width), f64::from(drawn.height));
        let (x, y) = crate::retained_render::translated_pixels(node, size, cell);
        Some((pixels(x), pixels(y)))
    })
}

fn steps(
    state: &EngineState,
    result: &LayoutResult,
    of: impl Fn(&RetainedNode, usize) -> Option<(i32, i32)>,
) -> Steps {
    let step = |index: usize| {
        let node = NodeId::new(result.placements.local_at(index)?.id).ok()?;
        let step = of(state.nodes.get(&node)?, index)?;
        (step != (0, 0)).then_some((index, step))
    };
    result.placements.translated().filter_map(step).collect()
}

/// Where the boxes that placed overlays stand by are drawn, when that is not where `placements`
/// were laid out. The copy of a box in an overlay speaks for it, moved or not.
pub(crate) fn shifts<'a>(
    placements: &'a LayoutPlacements,
    overlays: &'a [LayoutOverlay],
) -> impl Iterator<Item = (u64, Option<LayoutShift>)> + 'a {
    let named = |overlay: &LayoutOverlay| match overlay.geometry {
        LayoutOverlayGeometry::Placed { rule, .. } => match rule {
            LayoutOverlayRule::Anchored { anchor, .. } => [Some(anchor), None],
            LayoutOverlayRule::Within { owner, .. } => [owner, None],
            LayoutOverlayRule::Arrow { overlay, anchor, .. } => [Some(overlay), Some(anchor)],
        },
        _ => [None, None],
    };
    let nodes = overlays.iter().flat_map(named).flatten();
    nodes.map(|node| (node, placements.drawn_shift(node)))
}
