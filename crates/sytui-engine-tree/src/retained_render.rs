//! Retained-scene paint construction and renderer-neutral graphics lowering.
//!
//! Every commit retains a `FramePaintSnapshot`, including cell-only frames and
//! graphics-budget fallbacks. Graphics planning shares that immutable list;
//! native text channels and source maps are shared by stable retained source.
//! Paint uses device coordinates with observed geometry, cell coordinates
//! without it. The existing layout-based cell compositor remains the output
//! path until the cell-backend cutover.

mod canvas_producer;
mod corner_split;
mod damage;
mod icon_producer;
pub(crate) mod image_producer;
mod lowering;
mod model;
mod planning;
mod raster_cache;
mod raster_key;
mod rasterize;
mod rich_nodes;
mod stacking;
mod text;
mod transform;
mod validation;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod icon_tests;

#[cfg(test)]
mod side_border_tests;
#[cfg(test)]
mod stacking_tests;

#[cfg(test)]
mod text_promotion_tests;

pub(crate) use planning::{build_retained_paint, derive_graphics_plan_with_budget};
/// Authored pixels in one cell height, for layout and paint alike.
pub(crate) const LOGICAL_PIXELS_PER_CELL_HEIGHT: u32 =
    model::LengthScale::LOGICAL_PIXELS_PER_CELL_HEIGHT;
pub(crate) use raster_cache::RasterCache;
pub use raster_cache::RasterCacheStats;
pub(crate) use rasterize::RasterResources;
pub(crate) use stacking::box_levels;
pub(crate) use text::{
    LineStyle, ProportionalText, TextFonts, TextRaster, approximates_colors, font_request,
};
