//! Cell-only lowering for the isolated style and paint proof of concept.
//!
//! This adapter records the exact cell-safe approximation for every admitted
//! paint node. It does not rasterize, rebuild layout, or encode terminal
//! output. Native surfaces can be handed to the existing compositor after a
//! caller binds their resource references to materialized [`crate::TextFrame`]s.
#![expect(dead_code, reason = "the isolated POC is consumed by later engine tickets")]

mod geometry;
mod model;
mod paint;
#[cfg(test)]
mod tests;
mod text;
mod validation;

pub(crate) use geometry::{Footprint, axis_aligned, world_footprints};
#[expect(unused_imports, reason = "preserve the cell-lowering module exports")]
pub(crate) use model::{
    CellLoweredNode, CellLoweredOperation, CellLoweringError, CellLoweringErrorKind,
    CellLoweringResult, CellOmission, CellOmissionReason, CellTextFallback,
    MAX_CELL_LOWERING_NODES,
};
pub(crate) use paint::is_graphical;
#[cfg_attr(
    not(test),
    expect(unused_imports, reason = "preserve the cell-lowering module export")
)]
pub(crate) use paint::{lower, lower_paint};
#[cfg_attr(
    not(test),
    expect(unused_imports, reason = "preserve the cell-lowering module export")
)]
pub(crate) use validation::lower_style;
