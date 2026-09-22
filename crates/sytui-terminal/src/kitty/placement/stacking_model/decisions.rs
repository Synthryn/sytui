use std::fmt;

use super::super::{
    build_stacking_plan, collect_stacking_entries, lower_kitty_stacking_inner,
    remap_image_only_below_text_z,
};
use super::{
    evidence::KittyCellBackgroundProfile,
    model::{
        KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD, KittyCellBackgroundIntent, KittyStackingEntry,
        KittyStackingPlan,
    },
    validation::KittyStackingError,
};

/// Executable safe action for an image whose native cell ordering is unsafe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyCellBackgroundSafeAction {
    /// Suppress the image and retain the overlapping native cells.
    SuppressImageRetainNativeCells,
    /// Suppress native placement and request a complete upstream fallback.
    RequireUpstreamFallback,
}

impl KittyCellBackgroundSafeAction {
    /// Return whether the native-cell fallback is sufficient by itself.
    #[must_use]
    pub const fn retains_native_cells(self) -> bool {
        matches!(self, Self::SuppressImageRetainNativeCells)
    }

    /// Return whether an upstream complete fallback artifact is required.
    #[must_use]
    pub const fn requires_upstream_fallback(self) -> bool {
        matches!(self, Self::RequireUpstreamFallback)
    }
}

/// Compatibility spelling for an executable fallback action.
pub type CellBackgroundSafeAction = KittyCellBackgroundSafeAction;

/// Why a cell-background composition cannot stay native.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyCellBackgroundPromotionReason {
    /// No current behavior evidence exists for this profile/intent pair.
    UnknownProfile,
    /// The profile explicitly rejects this behavior.
    UnsupportedProfile,
    /// The footprint contains incompatible inherited cell intents.
    MixedFootprint,
    /// No bounded injective z-index mapping remained below the threshold.
    MappingUnavailable,
}

impl KittyCellBackgroundPromotionReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UnknownProfile => "unknown_profile",
            Self::UnsupportedProfile => "unsupported_profile",
            Self::MixedFootprint => "mixed_footprint",
            Self::MappingUnavailable => "mapping_unavailable",
        }
    }
}

impl fmt::Display for KittyCellBackgroundPromotionReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Native/raster decision for one image placement around native cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyCellBackgroundDecision {
    /// Keep the image in the Kitty placement path with this effective z-index.
    Native { z_index: i32 },
    /// Do not rely on native cell-background ordering for this placement.
    RasterPromotion { reason: KittyCellBackgroundPromotionReason },
}

impl KittyCellBackgroundDecision {
    /// Return whether this decision keeps the placement native.
    #[must_use]
    pub const fn is_native(self) -> bool {
        matches!(self, Self::Native { .. })
    }

    /// Return the effective z-index for a native decision.
    #[must_use]
    pub const fn z_index(self) -> Option<i32> {
        match self {
            Self::Native { z_index } => Some(z_index),
            Self::RasterPromotion { .. } => None,
        }
    }

    /// Return the promotion reason, if native placement is unsafe.
    #[must_use]
    pub const fn promotion_reason(self) -> Option<KittyCellBackgroundPromotionReason> {
        match self {
            Self::Native { .. } => None,
            Self::RasterPromotion { reason } => Some(reason),
        }
    }
}

/// Compatibility spelling for a profile-aware cell-background decision.
pub type CellBackgroundDecision = KittyCellBackgroundDecision;

/// One image placement that must use an executable safe fallback action.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyCellBackgroundPromotion {
    /// Stable image identity from the stacking input.
    pub identity: u64,
    /// Authored or inherited cell-background intent.
    pub intent: KittyCellBackgroundIntent,
    /// Original requested image z-index.
    pub z_index: i32,
    /// Stable reason for leaving native placement.
    pub reason: KittyCellBackgroundPromotionReason,
    /// Executable fallback action.
    pub action: KittyCellBackgroundSafeAction,
}

impl KittyCellBackgroundPromotion {
    /// Return the promoted image identity.
    #[must_use]
    pub const fn image_id(self) -> u64 {
        self.identity
    }

    /// Return the executable safe action.
    #[must_use]
    pub const fn safe_action(self) -> KittyCellBackgroundSafeAction {
        self.action
    }

    /// Return whether the caller must provide a complete upstream fallback.
    #[must_use]
    pub const fn requires_upstream_fallback(self) -> bool {
        self.action.requires_upstream_fallback()
    }
}

#[must_use]
pub fn lower_cell_background(
    z_index: i32,
    alpha: u8,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> KittyCellBackgroundDecision {
    if alpha == 0 || z_index >= 0 {
        return KittyCellBackgroundDecision::Native { z_index };
    }
    if intent.is_mixed() {
        return KittyCellBackgroundDecision::RasterPromotion {
            reason: KittyCellBackgroundPromotionReason::MixedFootprint,
        };
    }
    if !profile.is_enabled(intent) {
        let evidence = profile.evidence(intent);
        let reason = if evidence.state.is_unsupported() {
            KittyCellBackgroundPromotionReason::UnsupportedProfile
        } else {
            KittyCellBackgroundPromotionReason::UnknownProfile
        };
        return KittyCellBackgroundDecision::RasterPromotion { reason };
    }
    let z_index = if intent.is_non_default() && z_index >= KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD {
        KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD.saturating_sub(1)
    } else {
        z_index
    };
    KittyCellBackgroundDecision::Native { z_index }
}

/// Alias emphasizing that this operation only changes the placement z-index.
#[must_use]
pub fn lower_cell_background_z(
    z_index: i32,
    alpha: u8,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> KittyCellBackgroundDecision {
    lower_cell_background(z_index, alpha, intent, profile)
}

/// Compatibility spelling for the profile-aware cell-background lowering.
#[must_use]
pub fn resolve_cell_background(
    z_index: i32,
    alpha: u8,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> KittyCellBackgroundDecision {
    lower_cell_background(z_index, alpha, intent, profile)
}

/// Why native text must be raster-promoted before Kitty placement.
/// Lower a paint-order sequence into proven-native Kitty ordering.
///
/// The input is already the structural result of the engine's paint-order
/// analysis. This boundary deliberately takes plain metadata rather than a
/// dependency on the engine crate, keeping terminal protocol code below the
/// renderer. Equal z/order values are resolved by `source_order`; repeated
/// source orders are rejected rather than silently reordered.
///
/// The legacy entry point has no behavior profile, so overlapping negative-z
/// images are conservatively suppressed and reported as fallback candidates.
///
/// # Errors
///
/// Returns an error for duplicate identities, duplicate source orders, or an
/// input larger than the bounded representation.
pub fn lower_kitty_stacking(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let profile = KittyCellBackgroundProfile::unknown(0);
    lower_kitty_stacking_inner(entries, &profile)
}

/// Lower an image-only frame while preserving below-text placement intent.
///
/// The regular lowerer must fail closed when cell-background behavior is not
/// proven. An image-only frame has no native stacking entries to analyze, so
/// its below-text images can instead use bounded negative z slots. Slots are
/// assigned in authored-key order, retaining image order while ensuring every
/// `BelowText` image is emitted below text and above Kitty's cell-background
/// threshold.
pub(crate) fn lower_kitty_image_only_stacking(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let mut ordered = collect_stacking_entries(entries)?;
    ordered.sort_by_key(|entry| entry.key());
    remap_image_only_below_text_z(&mut ordered);
    build_stacking_plan(ordered, Vec::new())
}

/// Lower stacking while applying an explicit cell-background intent and
/// behavior profile.
///
/// The profile is required only for visible negative-z images. Unknown or
/// unsupported behavior is retained as bounded promotion metadata; no image
/// is silently moved across a cell background and no readability claim is
/// made for native text.
///
/// # Errors
///
/// Returns the same bounded duplicate, limit, and promotion-analysis errors as
/// [`lower_kitty_stacking`].
pub fn lower_kitty_stacking_with_cell_background(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let entries = entries.into_iter().map(move |entry| {
        if intent.is_absent() { entry } else { entry.with_cell_background_intent(intent) }
    });
    lower_kitty_stacking_inner(entries, profile)
}

/// Lower stacking from per-entry cell-background intents and one profile.
///
/// # Errors
///
/// Returns the same bounded duplicate, limit, and promotion-analysis errors as
/// [`lower_kitty_stacking`].
pub fn lower_kitty_stacking_with_profile(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
    profile: &KittyCellBackgroundProfile,
) -> Result<KittyStackingPlan, KittyStackingError> {
    lower_kitty_stacking_inner(entries, profile)
}
