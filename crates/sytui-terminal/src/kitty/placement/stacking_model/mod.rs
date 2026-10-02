mod decisions;
mod evidence;
mod model;
mod validation;

pub(crate) use self::decisions::lower_kitty_image_only_stacking;
pub use self::{
    decisions::{
        CellBackgroundDecision, CellBackgroundSafeAction, KittyCellBackgroundDecision,
        KittyCellBackgroundPromotion, KittyCellBackgroundPromotionReason,
        KittyCellBackgroundSafeAction, lower_cell_background, lower_cell_background_z,
        lower_kitty_stacking, lower_kitty_stacking_with_cell_background,
        lower_kitty_stacking_with_profile, resolve_cell_background,
    },
    evidence::{
        CellBackgroundProfile, KittyCellBackgroundContext, KittyCellBackgroundProfile,
        NativeCellBackgroundProfile,
    },
    model::{
        CellBackgroundIntent, KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD, KittyCellBackgroundIntent,
        KittyRasterPromotion, KittyRasterPromotionReason, KittyStackingBounds, KittyStackingEntry,
        KittyStackingKey, KittyStackingKind, KittyStackingPlan,
        MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES, MAX_KITTY_STACKING_COMPARISONS,
        MAX_KITTY_STACKING_ENTRIES, MAX_KITTY_STACKING_PROMOTION_REFERENCES,
        NativeCellBackgroundIntent,
    },
    validation::{
        CellBackgroundProfileError, KittyCellBackgroundProfileError, KittyStackingError,
        KittyStackingErrorKind,
    },
};
