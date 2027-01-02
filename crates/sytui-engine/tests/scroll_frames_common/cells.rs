//! Boxes in units as cells: every edge is rounded where it is on the screen.

use sytui_engine::{LayoutRect, LayoutScroll, LayoutSize, LayoutUnits};

use super::area::{Area, with_overflowing_text};
use super::seen::Seen;

/// The nearest whole number of `unit`, halves up.
const fn nearest(value: i64, unit: i64) -> i64 {
    (2 * value + unit).div_euclid(2 * unit)
}

/// A box on the cells its edges are nearest to, and on one at least if it has a size.
fn of_box(rect: LayoutRect, (across, down): (i64, i64)) -> LayoutRect {
    let area = Area::from(rect);
    let span = |from: i64, to: i64, unit: i64| {
        let (start, end) = (nearest(from, unit), nearest(to, unit));
        (start, if from == to { start } else { end.max(start + 1) })
    };
    let (left, right) = span(area.left, area.right, across);
    let (top, bottom) = span(area.top, area.bottom, down);
    Area { left, top, right, bottom }.rect()
}

/// Every cell `rect` touches.
fn touched(rect: LayoutRect, (across, down): (i64, i64)) -> Area {
    let area = Area::from(rect);
    let up = |value: i64, unit: i64| -(-value).div_euclid(unit);
    Area {
        left: area.left.div_euclid(across),
        top: area.top.div_euclid(down),
        right: up(area.right, across),
        bottom: up(area.bottom, down),
    }
}

/// `exact` as the host is told it.
pub(crate) fn of(units: LayoutUnits, exact: &Seen) -> Seen {
    if units.is_cell() {
        return *exact;
    }
    let unit = (i64::from(units.columns), i64::from(units.rows));
    let rect = of_box(exact.rect, unit);
    let content = of_box(exact.content, unit);
    let clip = exact.clip.map(|clip| touched(clip, unit));
    // A sliver at the edge of its clip still shows when its cell is rounded out of it.
    let shown = exact.shown.map(|shown| {
        clip.and_then(|clip| clip.meet(with_overflowing_text(rect, content)))
            .unwrap_or_else(|| touched(shown, unit))
    });
    let past = |extent: u32, port: u32, unit: u32| (extent - port).div_ceil(unit);
    let (extent, port) = (exact.extent, exact.content);
    Seen {
        rect,
        content,
        clip: clip.map(Area::rect),
        shown: shown.map(Area::rect),
        offset: LayoutScroll {
            columns: exact.offset.columns.div_ceil(units.columns),
            rows: exact.offset.rows.div_ceil(units.rows),
        },
        extent: LayoutSize {
            width: content.width + past(extent.width, port.width, units.columns),
            height: content.height + past(extent.height, port.height, units.rows),
        },
        // The exact box says where it belongs.
        beside_cells: [0; 3],
        ..*exact
    }
}
