//! Where a box solved in units finer than a cell lies beside the cells that stand for it.

use super::model::Moved;
use crate::{
    InlineFragment, LayoutPlacement, LayoutRect, LayoutResult, LayoutUnits, PaintRect,
    PixelDimensions,
};

/// A placement as it was solved, in units finer than a cell.
#[derive(Clone, Copy)]
pub(crate) struct OffGrid<'a> {
    pub(crate) units: LayoutUnits,
    pub(crate) solved: &'a LayoutPlacement,
    /// Its parts of the lines it shares.
    parts: Option<&'a [InlineFragment]>,
}

impl<'a> OffGrid<'a> {
    /// The placement at `index` of `layout`; `None` when layout was solved in cells.
    pub(crate) fn of(layout: &'a LayoutResult, index: usize) -> Option<Self> {
        let (units, placements) = layout.placements.exact()?;
        let solved = placements.get(index)?;
        let parts = placements.fragments(solved.id).map(|parts| &**parts);
        Some(Self { units, solved, parts })
    }

    /// Device pixels from the top left corner of the content's cells, `cells`, to the content.
    pub(super) fn start(&self, cells: LayoutRect, cell: (i64, i64)) -> (i64, i64) {
        let content = self.solved.content_rect;
        let across = pixel(i64::from(content.x), self.units.columns, cell.0);
        let down = pixel(i64::from(content.y), self.units.rows, cell.1);
        (across - i64::from(cells.x) * cell.0, down - i64::from(cells.y) * cell.1)
    }

    /// Device pixels from the top of the content to the part of the text at `index`.
    pub(super) fn part_top(&self, index: usize, cell_height: i64) -> Option<i64> {
        let part = self.parts?.get(index)?;
        let edge = |units: i64| pixel(units, self.units.rows, cell_height);
        let top = i64::from(self.solved.rect.y) + i64::from(part.y);
        Some(edge(top) - edge(i64::from(self.solved.content_rect.y)))
    }

    /// Every pixel distance the text's drawing takes from here.
    pub(super) fn offsets(
        &self,
        cells: LayoutRect,
        cell: PixelDimensions,
    ) -> ((i64, i64), Vec<[Option<i64>; 2]>) {
        let cell = (i64::from(cell.width()), i64::from(cell.height()));
        let parts = 0..self.parts.map_or(0, <[_]>::len);
        let part = |index| [self.part_left(index, cell.0), self.part_top(index, cell.1)];
        (self.start(cells, cell), parts.map(part).collect())
    }

    /// Device pixels from the left of the content to the text of the part at `index`.
    pub(super) fn part_left(&self, index: usize, cell_width: i64) -> Option<i64> {
        let part = self.parts?.get(index)?;
        let edge = |units: i64| pixel(units, self.units.columns, cell_width);
        let left = i64::from(self.solved.rect.x) + i64::from(part.x) + i64::from(part.inset);
        Some(edge(left) - edge(i64::from(self.solved.content_rect.x)))
    }

    /// Whether cells would draw the box somewhere else than its pixels, or its text when that
    /// `follows` the box instead of staying with the terminal.
    pub(super) fn moved(&self, follows: impl FnOnce() -> bool) -> Moved {
        let off = |edge: i64, units: u32| {
            let cell = i64::from(units / LayoutUnits::PER_PIXEL).max(1);
            pixel(edge, units, cell).rem_euclid(cell) != 0
        };
        let LayoutUnits { columns, rows, .. } = self.units;
        let (rect, content) = (self.solved.rect, self.solved.content_rect);
        let (left, top) = (i64::from(rect.x), i64::from(rect.y));
        let text = match self.parts {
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

/// The pixels of a box of whole cells.
pub(super) fn cells_in_pixels(rect: LayoutRect, cell: PixelDimensions) -> PaintRect {
    let start = |at: i32, size: u32| at.saturating_mul(i32::try_from(size).unwrap_or(i32::MAX));
    PaintRect::new(
        start(rect.x, cell.width()),
        start(rect.y, cell.height()),
        rect.width.saturating_mul(cell.width()),
        rect.height.saturating_mul(cell.height()),
    )
}

/// The device pixel nearest to `edge`, where `units` make a cell of `cell` pixels.
fn pixel(edge: i64, units: u32, cell: i64) -> i64 {
    let units = i64::from(units.max(1));
    (2 * edge * cell + units).div_euclid(2 * units)
}

/// Whether the caret can stand in this box: it only stands on whole cells, and so does the text.
pub(super) fn is_input(node: &crate::node::RetainedNode) -> bool {
    // An uncontrolled input has no `value`, only the focus marker.
    node.properties.contains_key("value") || node.properties.contains_key("inputFocused")
}
