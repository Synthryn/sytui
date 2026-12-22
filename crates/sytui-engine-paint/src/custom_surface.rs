//! Native measurement, wrapping and clipping for extension-owned custom surfaces.

mod admission;
mod lifecycle;
mod model;
mod rendering;
mod validation;

#[cfg(test)]
mod tests;

pub use sytui_protocol::CellSurfaceErrorKind as CustomSurfaceErrorKind;

pub use model::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceError, CustomSurfaceLimits,
    CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput,
    CustomSurfaceRunInput, CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle,
    MAX_CUSTOM_SURFACE_CELLS, MAX_CUSTOM_SURFACE_DIMENSION, MAX_CUSTOM_SURFACE_METADATA_BYTES,
    MAX_CUSTOM_SURFACE_OUTPUT_SPANS, MAX_CUSTOM_SURFACE_RUNS, MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES,
    MAX_CUSTOM_SURFACE_TEXT_BYTES, MAX_CUSTOM_SURFACE_TEXT_UNITS,
};
pub use rendering::render_custom_surface;
