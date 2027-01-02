//! Selective promotion of native text into raster groups.
//!
//! The planner only decides where a graphics lowerer must preserve paint order. Panels and text
//! stay native unless a stacking context would make that observably incorrect.

mod admission;
mod context_facts;
mod lowering;
mod model;
mod nearby;
mod planning;
mod validation;

#[cfg(test)]
mod tests;

pub use admission::RasterPromotionModalMarker;
pub use model::{
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_COMPARISONS, MAX_RASTER_PROMOTION_CONTEXTS,
    MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_TEXT, MAX_RASTER_PROMOTION_WORK,
    RasterPromotionCapability, RasterPromotionContext, RasterPromotionFallback,
    RasterPromotionFallbackReason, RasterPromotionLimits, RasterPromotionPlan,
    RasterPromotionProfile, RasterPromotionSearchMatch, RasterPromotionSelection,
    RasterPromotionText,
};
pub use nearby::NearbyEntries;
pub use planning::{
    RasterPromotionPlanner, plan_raster_promotions, plan_raster_promotions_with_modal_marker,
    plan_raster_promotions_with_profile,
};
pub use validation::{RasterPromotionError, RasterPromotionErrorKind};
