//! Where a box solved in units finer than a cell lies beside the cells that stand for it.

use std::sync::Arc;

use super::model::Moved;
use crate::{InlineFragment, LayoutRect, LayoutResult, LayoutUnits, PixelDimensions};

/// A placement as it was solved, in units finer than a cell.
#[derive(Clone)]
pub(crate) struct OffGrid {
    pub(crate) units: LayoutUnits,
    rect: LayoutRect,
    pub(crate) content: LayoutRect,
    /// Its parts of the lines it shares.
    parts: Option<Arc<[InlineFragment]>>,
}

impl OffGrid {
    /// The placement at `index` of `layout`; `None` when layout was solved in cells.
    pub(crate) fn of(layout: &LayoutResult, index: usize) -> Option<Self> {
        let placements = &layout.placements;
        let solved = placements.exact_at(index)?;
        Some(Self {
            units: placements.units(),
            rect: solved.rect,
            content: solved.content_rect,
            parts: placements.exact_parts_at(index),
        })
    }

    /// Device pixels from the top left corner of the content's cells, `cells`, to the content.
    pub(super) fn start(&self, cells: LayoutRect, cell: (i64, i64)) -> (i64, i64) {
        let across = pixel(i64::from(self.content.x), self.units.columns, cell.0);
        let down = pixel(i64::from(self.content.y), self.units.rows, cell.1);
        (across - i64::from(cells.x) * cell.0, down - i64::from(cells.y) * cell.1)
    }

    /// Device pixels from the top of the content to the part of the text at `index`.
    pub(super) fn part_top(&self, index: usize, cell_height: i64) -> Option<i64> {
        let part = self.parts.as_ref()?.get(index)?;
        let edge = |units: i64| pixel(units, self.units.rows, cell_height);
        let top = i64::from(self.rect.y) + i64::from(part.y);
        Some(edge(top) - edge(i64::from(self.content.y)))
    }

    /// Every pixel distance the text's drawing takes from here.
    pub(super) fn offsets(
        &self,
        cells: LayoutRect,
        cell: PixelDimensions,
    ) -> ((i64, i64), Vec<[Option<i64>; 2]>) {
        let cell = (i64::from(cell.width()), i64::from(cell.height()));
        let parts = 0..self.parts.as_ref().map_or(0, |parts| parts.len());
        let part = |index| [self.part_left(index, cell.0), self.part_top(index, cell.1)];
        (self.start(cells, cell), parts.map(part).collect())
    }

    /// Device pixels from the left of the content to the text of the part at `index`.
    pub(super) fn part_left(&self, index: usize, cell_width: i64) -> Option<i64> {
        let part = self.parts.as_ref()?.get(index)?;
        let edge = |units: i64| pixel(units, self.units.columns, cell_width);
        let left = i64::from(self.rect.x) + i64::from(part.x) + i64::from(part.inset);
        Some(edge(left) - edge(i64::from(self.content.x)))
    }

    /// Whether cells would draw the box somewhere else than its pixels, or its text when that
    /// `follows` the box instead of staying with the terminal.
    pub(super) fn moved(&self, follows: impl FnOnce() -> bool) -> Moved {
        let off = |edge: i64, units: u32| {
            let cell = i64::from(units / LayoutUnits::PER_PIXEL).max(1);
            pixel(edge, units, cell).rem_euclid(cell) != 0
        };
        let LayoutUnits { columns, rows, .. } = self.units;
        let (rect, content) = (self.rect, self.content);
        let (left, top) = (i64::from(rect.x), i64::from(rect.y));
        let text = match self.parts.as_deref() {
            Some(parts) => parts.iter().any(|part| {
                off(left + i64::from(part.x) + i64::from(part.inset), columns)
                    || off(top + i64::from(part.y), rows)
            }),
            None => off(i64::from(content.x), columns) || off(i64::from(content.y), rows),
        };
        if text && follows() {
            return Moved::Transform;
        }
        let edges = [(left, columns), (left + i64::from(rect.width), columns)]
            .into_iter()
            .chain([(top, rows), (top + i64::from(rect.height), rows)])
            .any(|(edge, units)| off(edge, units));
        if edges { Moved::Lift } else { Moved::No }
    }
}

/// The device pixel nearest to `edge`, where `units` make a cell of `cell` pixels.
fn pixel(edge: i64, units: u32, cell: i64) -> i64 {
    let units = i64::from(units.max(1));
    (2 * edge * cell + units).div_euclid(2 * units)
}
