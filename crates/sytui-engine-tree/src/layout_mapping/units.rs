//! Lengths of a layout solved in units finer than a cell.
//!
//! A number of cells is multiplied by the units of its axis. A lowered length resolves with one
//! unit in place of the cell, so it keeps its fractions of a pixel.

use crate::{
    CellMetrics, LayoutSize, LayoutUnits, LayoutViewport, StyleResolutionContext, StyleUnitAxis,
};

use super::model::LayoutMapper;

impl LayoutMapper {
    /// Map lengths to `units`; paint and the cell route keep to cells.
    #[must_use]
    pub(crate) fn with_units(self, units: LayoutUnits) -> Self {
        Self { units, ..self }
    }

    const fn units_on(&self, axis: StyleUnitAxis) -> u32 {
        match axis {
            StyleUnitAxis::Width => self.units.columns,
            StyleUnitAxis::Height => self.units.rows,
        }
    }

    /// `cells` along `axis`, in units.
    pub(super) fn on(&self, axis: StyleUnitAxis, cells: u32) -> u32 {
        self.bound_dimension(cells.saturating_mul(self.units_on(axis)))
    }

    pub(super) fn signed_on(&self, axis: StyleUnitAxis, cells: i64) -> i64 {
        cells.saturating_mul(self.units_on(axis).into())
    }

    /// `size` in cells, in units.
    pub(super) fn size_on(&self, size: LayoutSize) -> LayoutSize {
        LayoutSize {
            width: self.on(StyleUnitAxis::Width, size.width),
            height: self.on(StyleUnitAxis::Height, size.height),
        }
    }

    /// The largest length, in units.
    pub(super) fn longest(&self) -> u32 {
        let units = self.units.columns.max(self.units.rows);
        self.limits.max_dimension.saturating_mul(units).min(i32::MAX.unsigned_abs())
    }

    /// `units` along `axis` as cells for what reads them there; a nonzero length keeps one.
    pub(super) fn whole_cells(&self, axis: StyleUnitAxis, units: i32) -> i32 {
        let unit = i32::try_from(self.units_on(axis)).unwrap_or(i32::MAX);
        if unit == 1 || units == 0 {
            return units;
        }
        let nearest = (units.abs() / unit + i32::from(units.abs() % unit * 2 >= unit)).max(1);
        nearest * units.signum()
    }

    /// The width of a border is a whole number of device pixels, at least one, as paint draws it.
    pub(super) fn whole_pixels(&self, key: &str, length: u32) -> u32 {
        const PIXEL: u32 = LayoutUnits::PER_PIXEL;
        if self.units.is_cell() || length == 0 || !key.starts_with("border") {
            return length;
        }
        (length.saturating_add(PIXEL / 2) / PIXEL).max(1) * PIXEL
    }

    /// The size of what lengths are counted in.
    pub(super) const fn metrics(&self) -> Option<CellMetrics> {
        if self.units.is_cell() { self.pixel_metrics } else { Some(CellMetrics::unit(self.units)) }
    }

    /// `context` with its sizes in cells, for a length that only resolves to cells.
    pub(super) fn in_cells(&self, context: &StyleResolutionContext) -> StyleResolutionContext {
        if self.units.is_cell() {
            return *context;
        }
        let LayoutUnits { columns, rows } = self.units;
        let size = |size: LayoutSize| LayoutSize {
            width: size.width / columns,
            height: size.height / rows,
        };
        StyleResolutionContext {
            containing: size(context.containing),
            viewport: LayoutViewport {
                columns: context.viewport.columns / columns,
                rows: context.viewport.rows / rows,
            },
            container: context.container.map(size),
            intrinsic: context.intrinsic.map(size),
            pixel_metrics: self.pixel_metrics,
            units: LayoutUnits::CELL,
            ..*context
        }
    }
}
