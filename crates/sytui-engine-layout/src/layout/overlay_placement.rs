//! Where placed overlays go: beside an anchor, inset from an owner or viewport, or as an arrow.

use super::helpers::IdMap;
use super::work::LayoutShift;
use std::collections::BTreeMap;

use super::limits::LayoutError;
use super::model::LayoutRect;
use super::overlay::natural_box;
use super::overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
use super::placements::frames::Standing;
use super::placements::items::Item;
use super::units::LayoutUnits;

/// Side of its anchor an overlay is placed on.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutOverlaySide {
    /// Above the anchor.
    Top,
    /// Below the anchor.
    Bottom,
    /// Left of the anchor.
    Left,
    /// Right of the anchor.
    Right,
}

/// How an overlay lines up with its anchor along the other axis.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutOverlayAlign {
    /// Leading edges meet.
    Start,
    /// Centres meet, rounded towards the leading edge.
    Center,
    /// Trailing edges meet.
    End,
}

/// Distance in cells from one edge of the owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutOverlayInset {
    /// From the left or top edge.
    Leading(u32),
    /// From the right or bottom edge.
    Trailing(u32),
}

/// Where the border box of an overlay root goes, solved from the layout it is placed in.
///
/// An overlay whose anchor or owner is clipped away by its scroll containers is put outside the
/// viewport, like an absolutely positioned child that scrolled out.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutOverlayRule {
    /// Beside an anchor, inside the viewport.
    Anchored {
        /// Node the overlay is placed beside.
        anchor: u64,
        /// Preferred side.
        side: LayoutOverlaySide,
        /// Alignment along the other axis.
        align: LayoutOverlayAlign,
        /// Cells between the anchor and the overlay.
        offset: i32,
        /// Cells the overlay moves along the other axis.
        cross_offset: i32,
        /// Whether the opposite side is used when the preferred one overflows and has less room.
        flip: bool,
        /// Cells kept free at each viewport edge.
        padding: i32,
    },
    /// Inset from the edges of an owner, inside the viewport.
    Within {
        /// Node the insets start from; the viewport without one.
        owner: Option<u64>,
        /// Horizontal inset.
        column: LayoutOverlayInset,
        /// Vertical inset.
        row: LayoutOverlayInset,
    },
    /// On the border cell of `overlay` that faces the centre of its anchor.
    Arrow {
        /// Root of the overlay the arrow belongs to.
        overlay: u64,
        /// Anchor of that overlay.
        anchor: u64,
        /// Side taken when the overlay covers its anchor.
        side: LayoutOverlaySide,
        /// Whether the arrow takes the free cell between the two instead of a border cell.
        gap: bool,
    },
}

/// A border box in cells, wide enough that no sum of cells overflows.
#[derive(Clone, Copy, Debug)]
struct Cells {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

impl From<LayoutRect> for Cells {
    fn from(rect: LayoutRect) -> Self {
        Self {
            x: rect.x.into(),
            y: rect.y.into(),
            width: rect.width.into(),
            height: rect.height.into(),
        }
    }
}

type Origin = (i64, i64);

/// A node where the tree has it, before any overlay is moved.
#[derive(Clone, Copy, Debug)]
pub(super) struct Natural {
    cells: Cells,
    /// Whether any of it is inside the clips around it.
    shows: bool,
}

impl Natural {
    /// The node of `item`, whose frame stands at `standing`.
    pub(super) fn of(item: &Item, standing: &Standing) -> Self {
        let cells = Cells::from(item.rect);
        Self {
            cells: Cells { x: cells.x + standing.at.0, y: cells.y + standing.at.1, ..cells },
            shows: !natural_box(item).clipped(standing).is_nothing(),
        }
    }
}

/// The origin of every placed overlay root. `natural` finds the nodes of the tree.
pub(super) fn placed_origins(
    overlays: &[LayoutOverlay],
    natural: impl Fn(u64) -> Option<Natural>,
    (viewport, units): (LayoutRect, LayoutUnits),
    shifts: &IdMap<u64, LayoutShift>,
) -> Result<BTreeMap<u64, (i32, i32)>, LayoutError> {
    let mut rules = BTreeMap::new();
    let mut root_of = BTreeMap::new();
    for overlay in overlays {
        if let LayoutOverlayGeometry::Placed { root_id, rule } = overlay.geometry {
            rules.insert(root_id, rule);
            root_of.insert(overlay.owner_id, root_id);
        }
    }
    let mut solver = Solver {
        rules: &rules,
        natural,
        shifts,
        root_of,
        viewport: viewport.into(),
        units: (units.columns.into(), units.rows.into()),
        origins: BTreeMap::new(),
    };
    rules
        .keys()
        .map(|root| {
            let (x, y) = solver.origin(*root)?;
            Ok((*root, (coordinate(x)?, coordinate(y)?)))
        })
        .collect()
}

fn coordinate(value: i64) -> Result<i32, LayoutError> {
    i32::try_from(value).map_err(|_| LayoutError::overflow())
}

struct Solver<'a, F> {
    rules: &'a BTreeMap<u64, LayoutOverlayRule>,
    natural: F,
    shifts: &'a IdMap<u64, LayoutShift>,
    /// The overlay root each projected node belongs to.
    root_of: BTreeMap<u64, u64>,
    viewport: Cells,
    /// How many units a cell of a rule is wide and tall.
    units: (i64, i64),
    /// `None` while the origin is being solved.
    origins: BTreeMap<u64, Option<Origin>>,
}

impl<F: Fn(u64) -> Option<Natural>> Solver<'_, F> {
    fn origin(&mut self, root: u64) -> Result<Origin, LayoutError> {
        match self.origins.get(&root) {
            Some(Some(origin)) => return Ok(*origin),
            Some(None) => {
                return Err(LayoutError::invalid("overlay placements depend on each other"));
            }
            None => {}
        }
        self.origins.insert(root, None);
        let origin = self.solve(root)?;
        self.origins.insert(root, Some(origin));
        Ok(origin)
    }

    fn natural(&self, node: u64) -> Result<Cells, LayoutError> {
        (self.natural)(node)
            .map(|natural| natural.cells)
            .ok_or_else(|| LayoutError::invalid(format!("overlay anchor {node} has no layout")))
    }

    /// A node's box as it is presented: inside another overlay it moves with that one.
    fn rect(&mut self, node: u64) -> Result<Cells, LayoutError> {
        let mut rect = self.natural(node)?;
        if let Some(shift) = self.shifts.get(&node) {
            rect.x += i64::from(shift.columns);
            rect.y += i64::from(shift.rows);
        }
        let Some(root) = self.root_of.get(&node).copied() else { return Ok(rect) };
        let own = self.natural(root)?;
        let (x, y) = self.origin(root)?;
        Ok(Cells { x: rect.x + x - own.x, y: rect.y + y - own.y, ..rect })
    }

    /// Whether a node is inside the clip of its scroll containers.
    fn shown(&self, node: u64) -> bool {
        self.root_of.contains_key(&node)
            || self.shifts.get(&node).map_or_else(
                || (self.natural)(node).is_none_or(|natural| natural.shows),
                |shift| shift.visible,
            )
    }

    fn solve(&mut self, root: u64) -> Result<Origin, LayoutError> {
        let outside = (self.viewport.width, self.viewport.height);
        let size = self.natural(root)?;
        let Some(rule) = self.rules.get(&root).copied() else { return Ok((size.x, size.y)) };
        match rule {
            LayoutOverlayRule::Within { owner, column, row } => {
                let within = match owner {
                    Some(owner) => self.rect(owner)?,
                    None => self.viewport,
                };
                if owner.is_some_and(|owner| !self.shown(owner)) {
                    return Ok(outside);
                }
                let x = inset(within.x, within.width, size.width, column, self.units.0);
                let y = inset(within.y, within.height, size.height, row, self.units.1);
                Ok((
                    clamp(x, size.width, self.viewport.width, 0),
                    clamp(y, size.height, self.viewport.height, 0),
                ))
            }
            LayoutOverlayRule::Anchored {
                anchor,
                side,
                align,
                offset,
                cross_offset,
                flip,
                padding,
            } => {
                let trigger = self.rect(anchor)?;
                if !self.shown(anchor) {
                    return Ok(outside);
                }
                let vertical = matches!(side, LayoutOverlaySide::Top | LayoutOverlaySide::Bottom);
                let (across, down) = self.units;
                let (main, cross) = if vertical { (down, across) } else { (across, down) };
                let beside = Beside {
                    trigger,
                    size,
                    viewport: self.viewport,
                    offset: i64::from(offset) * main,
                    padding: (i64::from(padding) * across, i64::from(padding) * down),
                };
                Ok(beside.origin(side, align, i64::from(cross_offset) * cross, flip))
            }
            LayoutOverlayRule::Arrow { overlay, anchor, side, gap } => {
                let trigger = self.rect(anchor)?;
                if !self.shown(anchor) {
                    return Ok(outside);
                }
                let popup = self.rect(overlay)?;
                let facing = placed_side(popup, trigger, side);
                Ok(arrow_cell(popup, trigger, facing, gap, self.units))
            }
        }
    }
}

fn inset(start: i64, extent: i64, size: i64, inset: LayoutOverlayInset, unit: i64) -> i64 {
    match inset {
        LayoutOverlayInset::Leading(leading) => start + i64::from(leading) * unit,
        LayoutOverlayInset::Trailing(trailing) => {
            start + extent - size - i64::from(trailing) * unit
        }
    }
}

/// Keeps `[origin, origin + size)` inside the padded viewport, at its start when it cannot fit.
fn clamp(origin: i64, size: i64, limit: i64, padding: i64) -> i64 {
    origin.min(limit - padding - size).max(padding)
}

struct Beside {
    trigger: Cells,
    size: Cells,
    viewport: Cells,
    offset: i64,
    /// Kept free at the left and right, and at the top and bottom of the viewport.
    padding: (i64, i64),
}

impl Beside {
    /// The preferred side is used unless the overlay overflows it and the opposite one leaves
    /// more room; the cross axis then shifts to stay inside the viewport.
    fn origin(
        &self,
        preferred: LayoutOverlaySide,
        align: LayoutOverlayAlign,
        cross_offset: i64,
        flip: bool,
    ) -> Origin {
        let Self { trigger, size, viewport, padding, .. } = *self;
        let vertical = matches!(preferred, LayoutOverlaySide::Top | LayoutOverlaySide::Bottom);
        let wanted = if vertical { size.height } else { size.width };
        let room = self.room(preferred);
        let opposite = opposite(preferred);
        let side =
            if flip && wanted > room && self.room(opposite) > room { opposite } else { preferred };
        let main = self.main(side);
        let cross = cross_offset
            + if vertical {
                aligned(align, trigger.x, trigger.width, size.width)
            } else {
                aligned(align, trigger.y, trigger.height, size.height)
            };
        let (x, y) = if vertical { (cross, main) } else { (main, cross) };
        (
            clamp(x, size.width, viewport.width, padding.0),
            clamp(y, size.height, viewport.height, padding.1),
        )
    }

    /// Cells between the anchor with its offset and the padded viewport edge.
    fn room(&self, side: LayoutOverlaySide) -> i64 {
        let Self { trigger, viewport, offset, padding, .. } = *self;
        match side {
            LayoutOverlaySide::Bottom => {
                viewport.height - padding.1 - (trigger.y + trigger.height + offset)
            }
            LayoutOverlaySide::Top => trigger.y - offset - padding.1,
            LayoutOverlaySide::Right => {
                viewport.width - padding.0 - (trigger.x + trigger.width + offset)
            }
            LayoutOverlaySide::Left => trigger.x - offset - padding.0,
        }
    }

    fn main(&self, side: LayoutOverlaySide) -> i64 {
        let Self { trigger, size, offset, .. } = *self;
        match side {
            LayoutOverlaySide::Bottom => trigger.y + trigger.height + offset,
            LayoutOverlaySide::Top => trigger.y - size.height - offset,
            LayoutOverlaySide::Right => trigger.x + trigger.width + offset,
            LayoutOverlaySide::Left => trigger.x - size.width - offset,
        }
    }
}

const fn opposite(side: LayoutOverlaySide) -> LayoutOverlaySide {
    match side {
        LayoutOverlaySide::Top => LayoutOverlaySide::Bottom,
        LayoutOverlaySide::Bottom => LayoutOverlaySide::Top,
        LayoutOverlaySide::Left => LayoutOverlaySide::Right,
        LayoutOverlaySide::Right => LayoutOverlaySide::Left,
    }
}

fn aligned(align: LayoutOverlayAlign, start: i64, extent: i64, size: i64) -> i64 {
    match align {
        LayoutOverlayAlign::Start => start,
        LayoutOverlayAlign::End => start + extent - size,
        LayoutOverlayAlign::Center => start + (extent - size).div_euclid(2),
    }
}

/// The side of `trigger` the placed `overlay` lies on, or `requested` when they overlap.
fn placed_side(overlay: Cells, trigger: Cells, requested: LayoutOverlaySide) -> LayoutOverlaySide {
    if overlay.y >= trigger.y + trigger.height {
        LayoutOverlaySide::Bottom
    } else if overlay.y + overlay.height <= trigger.y {
        LayoutOverlaySide::Top
    } else if overlay.x >= trigger.x + trigger.width {
        LayoutOverlaySide::Right
    } else if overlay.x + overlay.width <= trigger.x {
        LayoutOverlaySide::Left
    } else {
        requested
    }
}

/// The border cell of `overlay` facing the centre of `trigger`, off the corners where a glyph
/// would replace a corner piece; with `gap`, the free cell between the two instead.
fn arrow_cell(
    overlay: Cells,
    trigger: Cells,
    side: LayoutOverlaySide,
    gap: bool,
    (across, down): (i64, i64),
) -> Origin {
    let gap = i64::from(gap);
    let along = |start: i64, extent: i64, centre: i64, cell: i64| {
        let lowest = cell.min(extent - cell);
        // The middle of the arrow's cell faces the centre.
        let wanted = centre - start - cell.div_euclid(2);
        start + wanted.min(lowest.max(extent - 2 * cell)).max(lowest)
    };
    let row = along(overlay.y, overlay.height, trigger.y + trigger.height.div_euclid(2), down);
    let column = along(overlay.x, overlay.width, trigger.x + trigger.width.div_euclid(2), across);
    match side {
        LayoutOverlaySide::Bottom => (column, overlay.y - gap * down),
        LayoutOverlaySide::Top => (column, overlay.y + overlay.height - down + gap * down),
        LayoutOverlaySide::Right => (overlay.x - gap * across, row),
        LayoutOverlaySide::Left => (overlay.x + overlay.width - across + gap * across, row),
    }
}

#[cfg(test)]
#[path = "overlay_placement_tests.rs"]
mod tests;
