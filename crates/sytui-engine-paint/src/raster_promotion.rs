//! Renderer-neutral, selective promotion of native text into raster groups.
//!
//! The planner decides *where* a graphics lowerer must preserve paint order;
//! it does not rasterize, choose a terminal protocol, or emit frame bytes.
//! Native panels and text stay native unless an admitted stacking context
//! makes that representation observably incorrect.

mod admission;
mod context_facts;
mod lowering;
mod model;
mod planning;
mod validation;

#[cfg(test)]
mod tests;

pub use admission::RasterPromotionModalMarker;
pub use model::{
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_COMPARISONS, MAX_RASTER_PROMOTION_CONTEXTS,
    MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_REASONS, MAX_RASTER_PROMOTION_TEXT,
    MAX_RASTER_PROMOTION_TEXT_BYTES, MAX_RASTER_PROMOTION_WORK, PromotionProfile,
    RasterPromotionCapability, RasterPromotionContext, RasterPromotionFallback,
    RasterPromotionFallbackReason, RasterPromotionLimits, RasterPromotionPlan,
    RasterPromotionProfile, RasterPromotionSearchMatch, RasterPromotionSelection,
    RasterPromotionSupport, RasterPromotionText,
};
pub use planning::{
    PromotionPlan, PromotionPlanner, RasterPromotionPlanner, plan_raster_promotions,
    plan_raster_promotions_with_modal_marker, plan_raster_promotions_with_profile,
};
pub use validation::{RasterPromotionError, RasterPromotionErrorKind};
