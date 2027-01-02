//! Retained-scene paint construction and renderer-neutral graphics lowering.

pub(crate) mod block_picture;
mod border_gap;
mod canvas_producer;
mod caret;
mod corner_split;
mod damage;
mod demand;
mod flatten;
mod half_rows;
mod icon_producer;
pub(crate) mod image_producer;
mod lowering;
mod model;
mod moved_clip;
mod off_grid;
mod planning;
mod radii;
mod raster_cache;
mod raster_key;
mod rasterize;
mod rich_nodes;
mod stacking;
mod text;
mod transform;
mod under_letters;
mod validation;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod block_picture_tests;

#[cfg(test)]
mod icon_tests;

#[cfg(test)]
mod page_background_tests;
#[cfg(test)]
mod side_border_tests;
#[cfg(test)]
mod stacking_tests;

#[cfg(test)]
mod text_promotion_tests;

#[cfg(test)]
mod transform_tests;

pub use demand::PictureDemand;
pub use half_rows::HalfRows;
pub(crate) use half_rows::{Below, OffCells, half_rows};
pub(crate) use off_grid::OffGrid;
pub(crate) use planning::{
    PlannedRasters, SurfaceGrid, build_retained_paint, derive_graphics_plan_with_budget,
};
pub(crate) use raster_cache::RasterCache;
pub use raster_cache::{PixelCacheStats, RasterCacheStats};
pub(crate) use rasterize::RasterResources;
pub use stacking::PaintLevels;
pub(crate) use stacking::paint_levels;
pub(crate) use text::{
    LineStyle, ProportionalText, TextFonts, TextRaster, approximates_colors, font_request,
};
pub(crate) use transform::{as_drawn, device_edge, drawn_boxes, translated_pixels};
pub(crate) use validation::is_hidden;
