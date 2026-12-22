//! Bounded lowering of paint stacking metadata to Kitty placement order.
//!
//! Kitty exposes one signed `z` value per image placement. It cannot reproduce a native-text node
//! interleaved with graphics in the same footprint, so those nodes are reported for raster
//! promotion instead of being reordered silently.
use std::{
    cmp::Ordering,
    collections::{BTreeSet, HashSet},
};

use crate::capability_composition::PlacementTextLayer;

#[path = "stacking_model/mod.rs"]
mod stacking_model;
pub(crate) use self::stacking_model::lower_kitty_image_only_stacking;
pub use self::stacking_model::{
    KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD, KittyCellBackgroundContext,
    KittyCellBackgroundDecision, KittyCellBackgroundIntent, KittyCellBackgroundProfile,
    KittyCellBackgroundProfileError, KittyCellBackgroundPromotion,
    KittyCellBackgroundPromotionReason, KittyCellBackgroundSafeAction, KittyRasterPromotion,
    KittyRasterPromotionReason, KittyStackingBounds, KittyStackingEntry, KittyStackingError,
    KittyStackingKey, KittyStackingKind, KittyStackingPlan,
    MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES, MAX_KITTY_STACKING_COMPARISONS,
    MAX_KITTY_STACKING_ENTRIES, MAX_KITTY_STACKING_PROMOTION_REFERENCES, lower_cell_background,
    lower_kitty_stacking, lower_kitty_stacking_with_cell_background,
    lower_kitty_stacking_with_profile,
};

include!("stacking_lowering.rs");

#[cfg(test)]
#[path = "stacking_model/tests.rs"]
mod tests;
