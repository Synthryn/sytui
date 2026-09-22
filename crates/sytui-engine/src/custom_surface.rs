//! Native measurement and clipping for extension-owned custom surfaces.
//!
//! The semantic descriptor is deliberately independent from the JavaScript
//! surface API.  Native code owns grapheme segmentation, widths, wrapping and
//! the visual evidence returned to the host.

mod admission;
mod lifecycle;
mod model;
mod rendering;
mod validation;

#[cfg(test)]
mod tests;

#[cfg(test)]
use sytui_protocol::CellSurfaceErrorKind;
pub use sytui_protocol::CellSurfaceErrorKind as CustomSurfaceErrorKind;

pub(crate) use lifecycle::{fingerprint_render_output, validate_render_output};
pub use model::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceError, CustomSurfaceLimits,
    CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput,
    CustomSurfaceRunInput, CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle,
    MAX_CUSTOM_SURFACE_CELLS, MAX_CUSTOM_SURFACE_DIMENSION, MAX_CUSTOM_SURFACE_METADATA_BYTES,
    MAX_CUSTOM_SURFACE_OUTPUT_SPANS, MAX_CUSTOM_SURFACE_RUNS, MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES,
    MAX_CUSTOM_SURFACE_TEXT_BYTES, MAX_CUSTOM_SURFACE_TEXT_UNITS,
};
pub use rendering::render_custom_surface;
pub(crate) use validation::validate_metadata;
