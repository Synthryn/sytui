//! Bounded lowering of paint stacking metadata to Kitty placement order.
//!
//! Kitty exposes one signed `z` value for an image placement.  It can order
//! complete image placements, but it cannot reproduce a native-text node that
//! is interleaved by graphics in the same footprint.  This module keeps the
//! source order from the paint analysis, emits signed z values, and reports
//! those text nodes for raster promotion instead of reordering them silently.
//! Profile-aware lowering additionally preserves the distinction between
//! default, intentional transparency, and authored cell backgrounds.
use std::{
    cmp::Ordering,
    collections::{BTreeSet, HashSet},
};

use crate::capability_composition::PlacementTextLayer;

#[path = "stacking_model/mod.rs"]
mod stacking_model;
pub(crate) use self::stacking_model::lower_kitty_image_only_stacking;
pub use self::stacking_model::{
    CellBackgroundDecision, CellBackgroundIntent, CellBackgroundProfile,
    CellBackgroundProfileError, CellBackgroundSafeAction, KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD,
    KittyCellBackgroundContext, KittyCellBackgroundDecision, KittyCellBackgroundIntent,
    KittyCellBackgroundProfile, KittyCellBackgroundProfileError, KittyCellBackgroundPromotion,
    KittyCellBackgroundPromotionReason, KittyCellBackgroundSafeAction, KittyRasterPromotion,
    KittyRasterPromotionReason, KittyStackingBounds, KittyStackingEntry, KittyStackingError,
    KittyStackingErrorKind, KittyStackingKey, KittyStackingKind, KittyStackingPlan,
    MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES, MAX_KITTY_STACKING_COMPARISONS,
    MAX_KITTY_STACKING_ENTRIES, MAX_KITTY_STACKING_PROMOTION_REFERENCES,
    NativeCellBackgroundIntent, NativeCellBackgroundProfile, lower_cell_background,
    lower_cell_background_z, lower_kitty_stacking, lower_kitty_stacking_with_cell_background,
    lower_kitty_stacking_with_profile, resolve_cell_background,
};

include!("stacking_lowering.rs");

#[cfg(test)]
#[path = "stacking_model/tests.rs"]
mod tests;
