//! Layout in units finer than a cell, and its result as cells.
//!
//! A request says how many units a cell is wide and tall. The lengths and measured texts of its
//! tree are in units; its viewport, conditions and overlays stay in cells. The solver rounds each
//! edge to a unit. What reads a result sees cells, and finds the boxes as they were solved in
//! [`LayoutPlacements::exact`].

use std::sync::Arc;

use super::helpers::{IdMap, intersect, is_visible, shown_rect};
use super::inline::InlineFragment;
use super::model::{
    LayoutInsets, LayoutPlacement, LayoutRect, LayoutResult, LayoutScroll, LayoutSize,
    LayoutViewport,
};
use super::pixel_dimensions::PixelDimensions;
use super::placements::{Fragments, LayoutPlacements};

/// How many layout units one cell is wide and tall.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct LayoutUnits {
    /// Units across a cell.
    pub columns: u32,
    /// Units down a cell.
    pub rows: u32,
}

impl Default for LayoutUnits {
    fn default() -> Self {
        Self::CELL
    }
}

impl LayoutUnits {
    /// One unit a cell: layout on the cell grid.
    pub const CELL: Self = Self { columns: 1, rows: 1 };

    /// Units to a device pixel in [`Self::pixels`], so that thirds and percentages of a box add up
    /// before its edges are rounded to pixels.
    pub const PER_PIXEL: u32 = 64;

    /// How far the words of a line may add up past its room before it breaks, in units finer than
    /// a cell: their widths are not exactly the width of the line.
    pub const SLACK: f32 = 8.0;

    /// Fractions of a device pixel, where a cell is `cell` pixels.
    #[must_use]
    pub const fn pixels(cell: PixelDimensions) -> Self {
        Self {
            columns: cell.width().saturating_mul(Self::PER_PIXEL),
            rows: cell.height().saturating_mul(Self::PER_PIXEL),
        }
    }

    /// Whether boxes are solved on the cell grid.
    #[must_use]
    pub const fn is_cell(self) -> bool {
        self.columns == 1 && self.rows == 1
    }

    /// The whole columns that `width` units hold. Rounding the two edges of a box can leave it a
    /// unit narrower than what it was solved for.
    #[must_use]
    pub const fn whole_columns(self, width: u32) -> u32 {
        if self.is_cell() { width } else { width.saturating_add(1) / self.columns }
    }

    /// A viewport of `cells` in units.
    #[must_use]
    pub const fn viewport(self, cells: LayoutViewport) -> LayoutViewport {
        LayoutViewport {
            columns: cells.columns.saturating_mul(self.columns),
            rows: cells.rows.saturating_mul(self.rows),
        }
    }

    pub(super) fn rect(self, cells: LayoutRect) -> LayoutRect {
        let (x, y) = self.point((cells.x, cells.y));
        LayoutRect {
            x,
            y,
            width: cells.width.saturating_mul(self.columns),
            height: cells.height.saturating_mul(self.rows),
        }
    }

    pub(super) fn point(self, (x, y): (i32, i32)) -> (i32, i32) {
        let units =
            |cells: i32, unit: u32| cells.saturating_mul(i32::try_from(unit).unwrap_or(i32::MAX));
        (units(x, self.columns), units(y, self.rows))
    }

    /// The width and height in device pixels of the cell these units divide.
    #[must_use]
    pub const fn cell_pixels(self) -> (u32, u32) {
        (self.columns / Self::PER_PIXEL, self.rows / Self::PER_PIXEL)
    }

    /// The device pixels a box is drawn on: each edge at the nearest one.
    #[must_use]
    pub fn pixel_rect(self, rect: LayoutRect) -> LayoutRect {
        let edge = |at: i32| nearest(at.into(), Self::PER_PIXEL.into());
        let (left, top) = (edge(rect.x), edge(rect.y));
        LayoutRect {
            x: coordinate(left),
            y: coordinate(top),
            width: extent(edge(rect.x.saturating_add_unsigned(rect.width)) - left),
            height: extent(edge(rect.y.saturating_add_unsigned(rect.height)) - top),
        }
    }

    /// The scroll offset as the host is told it: the last cell is reached with the last unit.
    pub(super) fn scroll_cells(self, units: LayoutScroll) -> LayoutScroll {
        if sytui_engine_core::has_fault(11) {
            return LayoutScroll {
                columns: units.columns / self.columns,
                rows: units.rows / self.rows,
            };
        }
        LayoutScroll {
            columns: units.columns.div_ceil(self.columns),
            rows: units.rows.div_ceil(self.rows),
        }
    }

    /// A scroll offset in the units of `from` in these.
    pub(super) fn scroll_from(self, from: Self, scroll: LayoutScroll) -> LayoutScroll {
        LayoutScroll {
            columns: converted(scroll.columns, from.columns, self.columns),
            rows: self.rows_from(from, scroll.rows),
        }
    }

    /// Rows in the units of `from` in these.
    pub(super) fn rows_from(self, from: Self, rows: u32) -> u32 {
        converted(rows, from.rows, self.rows)
    }

    /// The cells of a box: each edge at the nearest one, and at least one cell for a box that has
    /// a size.
    fn box_cells(self, rect: LayoutRect) -> LayoutRect {
        let (x, width) = nearest_span(rect.x, rect.width, self.columns);
        let (y, height) = nearest_span(rect.y, rect.height, self.rows);
        LayoutRect { x, y, width, height }
    }

    /// Every cell a clip touches, so that nothing it shows is lost.
    fn clip_cells(self, rect: LayoutRect) -> LayoutRect {
        let span = |start: i32, size: u32, unit: u32| {
            let (start, unit) = (i64::from(start), i64::from(unit));
            let first = start.div_euclid(unit);
            let end = -(-(start + i64::from(size))).div_euclid(unit);
            (coordinate(first), extent(end - first))
        };
        let (x, width) = span(rect.x, rect.width, self.columns);
        let (y, height) = span(rect.y, rect.height, self.rows);
        LayoutRect { x, y, width, height }
    }

    fn placement(self, exact: &LayoutPlacement) -> LayoutPlacement {
        let rect = self.box_cells(exact.rect);
        let content_rect = self.box_cells(exact.content_rect);
        let inherited_clip = exact.inherited_clip.map(|clip| self.clip_cells(clip));
        // A sliver at the edge of its clip can round out of it, and still shows.
        let clipped_rect = exact.clipped_rect.map(|clipped| {
            intersect(inherited_clip, shown_rect(rect, content_rect))
                .filter(|shown| !exact.visible || is_visible(Some(*shown)))
                .unwrap_or_else(|| self.clip_cells(clipped))
        });
        let hidden = |extent: u32, port: u32, unit: u32| extent.saturating_sub(port).div_ceil(unit);
        let (extent, port) = (exact.scroll_extent, exact.content_rect);
        let inset = |side: u32, unit: u32| self::extent(nearest(side.into(), unit.into()));
        LayoutPlacement {
            rect,
            content_rect,
            clipped_rect,
            inherited_clip,
            scroll_extent: LayoutSize {
                width: content_rect.width + hidden(extent.width, port.width, self.columns),
                height: content_rect.height + hidden(extent.height, port.height, self.rows),
            },
            scroll_offset: self.scroll_cells(exact.scroll_offset),
            padding: LayoutInsets {
                top: inset(exact.padding.top, self.rows),
                right: inset(exact.padding.right, self.columns),
                bottom: inset(exact.padding.bottom, self.rows),
                left: inset(exact.padding.left, self.columns),
            },
            paint_lift: 0,
            column_shift: 0,
            row_shift: 0,
            ..*exact
        }
    }

    /// The parts of a node at `exact`, relative to its box in cells at `cells`.
    fn parts(
        self,
        parts: &[InlineFragment],
        exact: LayoutRect,
        cells: LayoutRect,
    ) -> Arc<[InlineFragment]> {
        let from =
            |start: i32, at: i32| u32::try_from(i64::from(at) - i64::from(start)).unwrap_or(0);
        let unit = i64::from(self.columns);
        let lefts = |part: &InlineFragment| {
            let left = exact.x.saturating_add_unsigned(part.x);
            (left, i64::from(left.saturating_add_unsigned(part.inset)))
        };
        let starts: Vec<i64> = parts.iter().map(|part| lefts(part).1).collect();
        let end = i64::from(cells.x) + i64::from(cells.width);
        let columns = own_columns(parts, &starts, unit, end);
        parts
            .iter()
            .zip(columns)
            .map(|(part, column)| {
                let (left, text) = lefts(part);
                let (x, width) = nearest_span(left, part.width, self.columns);
                let (y, height) =
                    nearest_span(exact.y.saturating_add_unsigned(part.y), part.height, self.rows);
                let lead = (text - column * unit) * 64 / unit;
                let start = x.min(coordinate(column));
                InlineFragment {
                    x: from(cells.x, start),
                    y: from(cells.y, y),
                    width: width.saturating_add(x.abs_diff(start)),
                    height,
                    inset: from(start, coordinate(column)),
                    lead: i32::try_from(lead).unwrap_or(0),
                    // Pixels are painted from the exact boxes.
                    edges: (0, 0),
                    text: Arc::clone(&part.text),
                    turned: part.turned,
                }
            })
            .collect()
    }

    /// `solved`, in units, as cells that keep the boxes they came from.
    pub(super) fn cell_view(self, solved: &LayoutResult) -> LayoutResult {
        let items: Vec<LayoutPlacement> =
            solved.placements.iter().map(|placement| self.placement(placement)).collect();
        let mut fragments = IdMap::default();
        for (exact, cells) in solved.placements.iter().zip(&items) {
            if let Some(parts) = solved.placements.fragments(exact.id) {
                fragments.insert(exact.id, self.parts(parts, exact.rect, cells.rect));
            }
        }
        LayoutResult {
            viewport: LayoutViewport {
                columns: solved.viewport.columns / self.columns,
                rows: solved.viewport.rows / self.rows,
            },
            placements: LayoutPlacements::from(items)
                .with_fragments(Fragments::new(fragments))
                .with_exact(self, solved.placements.clone()),
            active_conditions: solved.active_conditions.clone(),
        }
    }
}

/// `value` of `from` units a cell at `to` units a cell, to the nearest one.
fn converted(value: u32, from: u32, to: u32) -> u32 {
    if from == to {
        return value;
    }
    extent(nearest(i64::from(value) * i64::from(to), i64::from(from.max(1))))
}

fn coordinate(value: i64) -> i32 {
    i32::try_from(value).unwrap_or(if value < 0 { i32::MIN } else { i32::MAX })
}

fn extent(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
}

/// The cell edge nearest to `value` units; halves go up.
fn nearest(value: i64, unit: i64) -> i64 {
    (2 * value + unit - if sytui_engine_core::has_fault(5) { 1 } else { 0 }).div_euclid(2 * unit)
}

fn nearest_span(start: i32, size: u32, unit: u32) -> (i32, u32) {
    let (start, unit) = (i64::from(start), i64::from(unit));
    let first = nearest(start, unit);
    let end = nearest(start + i64::from(size), unit);
    (coordinate(first), extent(if size == 0 { 0 } else { (end - first).max(1) }))
}

/// The column each part's text starts on, from where it starts exactly, in cells of `unit`. The
/// texts of one line that are narrower than a cell still have one each, before the cell at `end`.
fn own_columns(parts: &[InlineFragment], starts: &[i64], unit: i64, end: i64) -> Vec<i64> {
    let mut columns: Vec<i64> = starts.iter().map(|start| nearest(*start, unit)).collect();
    let mut order: Vec<usize> = (0..parts.len()).filter(|at| !parts[*at].text.is_empty()).collect();
    // The parts of a right-to-left line are listed from its right end.
    order.sort_by_key(|at| (parts[*at].y, starts[*at]));
    for line in order.chunk_by(|part, next| parts[*part].y == parts[*next].y) {
        for pair in line.windows(2) {
            columns[pair[1]] = columns[pair[1]].max(columns[pair[0]] + 1);
        }
        if line.len() > 1 {
            let mut limit = end;
            for at in line.iter().rev() {
                limit = columns[*at].min(limit - 1);
                columns[*at] = limit;
            }
        }
    }
    columns
}
