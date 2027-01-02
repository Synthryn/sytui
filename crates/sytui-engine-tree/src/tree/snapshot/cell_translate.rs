//! CSS `translate` on the cell route: a box and everything in it move by whole cells.
//!
//! The solved placements themselves move, so paint, clips, hit testing and the reported geometry
//! agree; layout stays where it was, as `transform` leaves it in CSS. The pixel route moves by
//! pixels in `retained_render::transform` instead. `scale` has no cell form.

use sytui_protocol::{NodeId, PropertyValue};

use super::{LayoutError, LayoutOverlay, LayoutResult};
use crate::{
    EngineState, LayoutOverlayGeometry, LayoutOverlayRule, LayoutPlacements, LayoutRect,
    LayoutShift,
};

/// A logical cell in CSS pixels.
const CELL_WIDTH: f64 = 8.0;
const CELL_HEIGHT: f64 = 16.0;
/// Far past any terminal, and far from overflow.
const LIMIT: f64 = 100_000.0;

/// The boxes a `translate` moves, by position among the placements, and how many cells each goes
/// to the right and down.
pub(crate) type CellSteps = Vec<(usize, (i32, i32))>;

/// How the cell route moved the boxes of the last solve.
#[derive(Clone, Debug)]
pub(crate) struct Translated {
    steps: CellSteps,
    solved: LayoutPlacements,
    moved: LayoutPlacements,
}

impl Translated {
    /// `solved` with its boxes moved by `steps`; `held` is kept when it is that.
    pub(crate) fn of(
        solved: &LayoutPlacements,
        steps: CellSteps,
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

    pub(crate) const fn steps(&self) -> &CellSteps {
        &self.steps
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

/// The boxes of `result` that a `translate` moves.
pub(crate) fn cell_steps(state: &EngineState, result: &LayoutResult) -> CellSteps {
    let step = |index: usize| {
        let placement = result.placements.at(index)?;
        let node = state.nodes.get(&NodeId::new(placement.id).ok()?)?;
        let step = own(node.styles.get("translate")?, placement.rect);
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
