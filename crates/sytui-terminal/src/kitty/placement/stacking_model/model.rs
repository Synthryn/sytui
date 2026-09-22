use std::fmt;

use super::{
    decisions::{KittyCellBackgroundDecision, KittyCellBackgroundPromotion, lower_cell_background},
    evidence::KittyCellBackgroundProfile,
};
use crate::{KittyField, capability_composition::PlacementTextLayer};

/// Maximum entries admitted by one Kitty stacking lowering.
pub const MAX_KITTY_STACKING_ENTRIES: usize = 65_536;
/// Maximum candidate comparisons admitted by one text-promotion analysis.
pub const MAX_KITTY_STACKING_COMPARISONS: usize = 16 * 1024 * 1024;
/// Maximum image identity references retained while collecting promotions.
pub const MAX_KITTY_STACKING_PROMOTION_REFERENCES: usize = 1024 * 1024;
/// Kitty's signed z boundary below which images are drawn under cell
/// backgrounds with non-default colors.
pub const KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD: i32 = i32::MIN / 2;

/// Maximum bytes retained for a terminal profile label.
pub const MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES: usize = 64;

/// The authored relationship between a native cell and a graphics underlay.
///
/// `Absent` is distinct from `Default`: absent intent can inherit from an
/// overlapping native-cell entry, while an explicit default intent overrides
/// inheritance. A mixed footprint is never guessed at lowering time.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyCellBackgroundIntent {
    /// No explicit cell-background intent was supplied.
    #[default]
    Absent,
    /// No authored cell background was requested.
    Default,
    /// The surface explicitly intends to reveal its underlay.
    Transparent,
    /// An authored non-default cell background must remain above underlays.
    NonDefault,
    /// Overlapping cells carry incompatible explicit intents.
    Mixed,
}

impl KittyCellBackgroundIntent {
    /// Compatibility spelling for the default intent.
    pub const DEFAULT: Self = Self::Default;
    /// Compatibility spelling for intentional transparency.
    pub const TRANSPARENT: Self = Self::Transparent;
    /// Compatibility spelling for an explicitly transparent intent.
    pub const TRANSPARENT_INTENT: Self = Self::Transparent;
    /// Compatibility spelling for an authored background.
    pub const NON_DEFAULT: Self = Self::NonDefault;
    /// Compatibility spelling for an authored non-default background.
    pub const NON_DEFAULT_BACKGROUND: Self = Self::NonDefault;

    /// Return whether no explicit intent was supplied.
    #[must_use]
    pub const fn is_absent(self) -> bool {
        matches!(self, Self::Absent)
    }

    /// Return whether this intent paints an authored cell background.
    #[must_use]
    pub const fn is_non_default(self) -> bool {
        matches!(self, Self::NonDefault)
    }

    /// Return whether this is an explicit default intent.
    #[must_use]
    pub const fn is_default(self) -> bool {
        matches!(self, Self::Default)
    }

    /// Return whether the intent deliberately reveals an underlay.
    #[must_use]
    pub const fn is_transparent(self) -> bool {
        matches!(self, Self::Transparent)
    }

    /// Return whether the intent contains incompatible footprint state.
    #[must_use]
    pub const fn is_mixed(self) -> bool {
        matches!(self, Self::Mixed)
    }

    /// Return the profile slot used for an explicit or inherited intent.
    pub(super) const fn profile_intent(self) -> Option<Self> {
        match self {
            Self::Absent => Some(Self::Default),
            Self::Default | Self::Transparent | Self::NonDefault => Some(self),
            Self::Mixed => None,
        }
    }

    /// Return a stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::Default => "default",
            Self::Transparent => "transparent",
            Self::NonDefault => "non-default",
            Self::Mixed => "mixed",
        }
    }
}

impl fmt::Display for KittyCellBackgroundIntent {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Compatibility spelling for native cell background intent.
pub type CellBackgroundIntent = KittyCellBackgroundIntent;
/// Compatibility spelling that emphasizes the native cell owner.
pub type NativeCellBackgroundIntent = KittyCellBackgroundIntent;

/// A bounded rectangular footprint used when checking text/graphics overlap.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyStackingBounds {
    /// Signed column origin.
    pub x: i32,
    /// Signed row origin.
    pub y: i32,
    /// Covered columns.
    pub width: u32,
    /// Covered rows.
    pub height: u32,
}

impl KittyStackingBounds {
    /// Construct a footprint. Empty footprints never overlap another entry.
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    /// Return whether this footprint has a visible area.
    #[must_use]
    pub const fn is_non_empty(self) -> bool {
        self.width != 0 && self.height != 0
    }

    pub(in crate::kitty::placement::stacking) fn overlaps(self, other: Self) -> bool {
        if !self.is_non_empty() || !other.is_non_empty() {
            return false;
        }
        let left = i64::from(self.x).max(i64::from(other.x));
        let top = i64::from(self.y).max(i64::from(other.y));
        let right = i64::from(self.x)
            .saturating_add(i64::from(self.width))
            .min(i64::from(other.x).saturating_add(i64::from(other.width)));
        let bottom = i64::from(self.y)
            .saturating_add(i64::from(self.height))
            .min(i64::from(other.y).saturating_add(i64::from(other.height)));
        right > left && bottom > top
    }
}

impl Default for KittyStackingBounds {
    fn default() -> Self {
        Self::new(0, 0, 1, 1)
    }
}

/// The native surface kind participating in a Kitty stacking decision.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyStackingKind {
    /// Native text that can be raster-promoted when Kitty cannot interleave it.
    NativeText,
    /// Native cell content, including its cell background.
    NativeCell,
    /// A Kitty image placement.
    #[default]
    Image,
}

impl KittyStackingKind {
    /// Return whether this kind is native text.
    #[must_use]
    pub const fn is_native_text(self) -> bool {
        matches!(self, Self::NativeText)
    }

    /// Return whether this kind is a Kitty image placement.
    #[must_use]
    pub const fn is_image(self) -> bool {
        matches!(self, Self::Image)
    }

    /// Return whether this kind is native cell content.
    #[must_use]
    pub const fn is_native_cell(self) -> bool {
        matches!(self, Self::NativeCell)
    }
}

/// Deterministic key copied from a paint order's stacking metadata.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct KittyStackingKey {
    /// Signed z-index, preserving negative values.
    pub z_index: i32,
    /// Explicit stacking/source-order hint.
    pub order: u64,
    /// Unique paint preorder position used as the final tie-breaker.
    pub source_order: u64,
}

impl KittyStackingKey {
    /// Construct a key from signed z, explicit order, and paint source order.
    #[must_use]
    pub const fn new(z_index: i32, order: u64, source_order: u64) -> Self {
        Self { z_index, order, source_order }
    }
}

/// One paint-order item admitted by Kitty lowering.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyStackingEntry {
    /// Stable caller-owned identity used in diagnostics and promotion output.
    pub identity: u64,
    /// Native or graphics surface kind.
    pub kind: KittyStackingKind,
    /// Signed z-index copied from paint stacking metadata.
    pub z_index: i32,
    /// Explicit stacking/source-order hint.
    pub order: u64,
    /// Unique source order from paint traversal.
    pub source_order: u64,
    /// Effective image alpha. Zero-alpha images do not affect text ordering.
    pub alpha: u8,
    /// Cell footprint used for interleaving diagnostics.
    pub bounds: KittyStackingBounds,
    /// Explicit below/above-text placement relation for image entries.
    pub text_layer: PlacementTextLayer,
    /// Cell-background intent used when this entry participates in a
    /// profile-aware lowering. It is ignored for non-image entries.
    pub cell_background: KittyCellBackgroundIntent,
    effective_z_index: Option<i32>,
    native_eligible: bool,
}

impl KittyStackingEntry {
    /// Construct an opaque entry with a below-text image relation.
    #[must_use]
    pub const fn new(
        identity: u64,
        kind: KittyStackingKind,
        z_index: i32,
        order: u64,
        source_order: u64,
        bounds: KittyStackingBounds,
    ) -> Self {
        Self {
            identity,
            kind,
            z_index,
            order,
            source_order,
            alpha: u8::MAX,
            bounds,
            text_layer: PlacementTextLayer::BelowText,
            cell_background: KittyCellBackgroundIntent::Absent,
            effective_z_index: None,
            native_eligible: true,
        }
    }

    /// Construct an entry from paint stacking values and an alpha channel.
    #[must_use]
    pub const fn from_stacking(
        identity: u64,
        kind: KittyStackingKind,
        z_index: i32,
        order: u64,
        source_order: u64,
        alpha: u8,
        bounds: KittyStackingBounds,
    ) -> Self {
        Self::new(identity, kind, z_index, order, source_order, bounds).with_alpha(alpha)
    }

    /// Replace the effective alpha without changing stacking metadata.
    #[must_use]
    pub const fn with_alpha(mut self, alpha: u8) -> Self {
        self.alpha = alpha;
        self
    }

    /// Replace the explicit image/text relation.
    #[must_use]
    pub const fn with_text_layer(mut self, text_layer: PlacementTextLayer) -> Self {
        self.text_layer = text_layer;
        self
    }

    /// Attach the authored cell-background intent for profile-aware lowering.
    #[must_use]
    pub const fn with_cell_background_intent(mut self, intent: KittyCellBackgroundIntent) -> Self {
        self.cell_background = intent;
        self
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_background_intent(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_cell_background(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_native_cell_background(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_background(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Mark this image as below native text.
    #[must_use]
    pub const fn below_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::BelowText)
    }

    /// Mark this image as above native text.
    #[must_use]
    pub const fn above_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::AboveText)
    }

    /// Return the complete deterministic key.
    #[must_use]
    pub const fn key(self) -> KittyStackingKey {
        KittyStackingKey::new(self.z_index, self.order, self.source_order)
    }

    /// Return the effective z-index that will be emitted for this entry.
    #[must_use]
    pub const fn effective_z_index(self) -> i32 {
        match self.effective_z_index {
            Some(z_index) => z_index,
            None => self.z_index,
        }
    }

    /// Return the signed z value as a typed Kitty field.
    #[must_use]
    pub fn z_field(self) -> KittyField {
        KittyField::ZIndex(i64::from(self.effective_z_index()))
    }

    /// Alias for [`Self::z_field`] emphasizing emission semantics.
    #[must_use]
    pub fn effective_z_field(self) -> KittyField {
        self.z_field()
    }

    /// Return whether Kitty draws this image under native text.
    #[must_use]
    pub const fn is_below_text(self) -> bool {
        self.kind.is_image() && self.effective_z_index() < 0
    }

    /// Return whether this image can be drawn above native text.
    #[must_use]
    pub const fn is_above_text(self) -> bool {
        self.kind.is_image() && self.effective_z_index() >= 0
    }

    /// Return whether Kitty's signed z value preserves this image's explicit
    /// below/above-text relation.
    #[must_use]
    pub const fn preserves_text_layer(self) -> bool {
        if !self.kind.is_image() {
            return true;
        }
        match self.text_layer {
            PlacementTextLayer::BelowText => self.z_index < 0,
            PlacementTextLayer::AboveText => self.z_index >= 0,
        }
    }

    /// Return whether the image's text-layer relation disagrees with `z`.
    #[must_use]
    pub const fn has_text_layer_mismatch(self) -> bool {
        !self.preserves_text_layer()
    }

    /// Return the cell-background intent attached to this entry.
    #[must_use]
    pub const fn cell_background_intent(self) -> KittyCellBackgroundIntent {
        self.cell_background
    }

    /// Resolve native versus raster lowering for this image entry.
    #[must_use]
    pub fn cell_background_decision(
        self,
        profile: &KittyCellBackgroundProfile,
    ) -> KittyCellBackgroundDecision {
        lower_cell_background(self.z_index, self.alpha, self.cell_background, profile)
    }

    /// Return whether this image is below non-default native cell backgrounds.
    #[must_use]
    pub const fn is_below_cell_background(self) -> bool {
        self.kind.is_image() && self.effective_z_index() < KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }

    /// Return whether non-zero alpha can reveal a native cell background.
    #[must_use]
    pub const fn alpha_blends_with_native_cells(self) -> bool {
        self.kind.is_image()
            && self.alpha != 0
            && self.effective_z_index() >= KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }

    pub(in crate::kitty::placement::stacking) const fn with_effective_z_index(
        mut self,
        z_index: i32,
    ) -> Self {
        self.effective_z_index = Some(z_index);
        self
    }

    pub(in crate::kitty::placement::stacking) const fn suppress_native(mut self) -> Self {
        self.native_eligible = false;
        self
    }

    pub(in crate::kitty::placement::stacking) const fn is_native_eligible(self) -> bool {
        self.native_eligible
    }
}

/// Lower one image z-index against an authored native cell background.
///
/// A zero-alpha image has no visible interaction with cells. Positive z
/// values are already above both text and cell backgrounds. For a visible
/// negative-z image, the profile must prove the relevant behavior; otherwise
/// callers receive an explicit raster-promotion decision instead of relying on
/// a terminal identity or an assumed palette. A bound profile may explicitly
/// opt into a user override; that override is not reported as confirmation.
/// Bulk lowering uses a monotonic injective mapping for multiple under-cell
/// images.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyRasterPromotionReason {
    /// Graphics and native text cannot retain their requested paint relation.
    InterleavedStacking,
    /// The explicit below/above-text relation disagrees with signed z.
    TextLayerMismatch,
}

/// A native text item whose source stacking or requested text layer cannot be
/// represented by one Kitty image z-order.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyRasterPromotion {
    /// Identity of the text item to promote.
    pub text_identity: u64,
    /// Graphics identities before the text in paint order.
    pub before_graphics: Vec<u64>,
    /// Graphics identities after the text in paint order.
    pub after_graphics: Vec<u64>,
    /// Stable promotion reason.
    pub reason: KittyRasterPromotionReason,
}

impl KittyRasterPromotion {
    /// Return the promoted text identity.
    #[must_use]
    pub const fn text_id(&self) -> u64 {
        self.text_identity
    }

    /// Return whether this promotion was caused by text interleaving.
    #[must_use]
    pub const fn is_text_interleaving(&self) -> bool {
        matches!(self.reason, KittyRasterPromotionReason::InterleavedStacking)
    }

    /// Return whether signed z disagrees with the explicit text layer.
    #[must_use]
    pub const fn is_text_layer_mismatch(&self) -> bool {
        matches!(self.reason, KittyRasterPromotionReason::TextLayerMismatch)
    }
}

/// Proven-native Kitty placements and explicit fallback diagnostics.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyStackingPlan {
    pub(in crate::kitty::placement::stacking) entries: Vec<KittyStackingEntry>,
    pub(in crate::kitty::placement::stacking) promotions: Vec<KittyRasterPromotion>,
    pub(in crate::kitty::placement::stacking) cell_background_promotions:
        Vec<KittyCellBackgroundPromotion>,
}

impl KittyStackingPlan {
    /// Return proven-native entries in deterministic authored-key order.
    #[must_use]
    pub fn entries(&self) -> &[KittyStackingEntry] {
        &self.entries
    }

    /// Iterate entries in deterministic order.
    pub fn iter(&self) -> std::slice::Iter<'_, KittyStackingEntry> {
        self.entries.iter()
    }

    /// Return proven-native image entries in deterministic authored-key order.
    pub fn images(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_image())
    }

    /// Return proven-native image entries in authored-key order.
    pub fn native_images(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_image())
    }

    /// Return signed z fields for image placements in placement order.
    #[must_use]
    pub fn z_fields(&self) -> Vec<KittyField> {
        self.images().map(|entry| entry.z_field()).collect()
    }

    /// Return proven-native cell entries in deterministic authored-key order.
    pub fn native_cells(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_native_cell())
    }

    /// Return proven-native text entries in deterministic authored-key order.
    pub fn native_text(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_native_text())
    }

    /// Return explicit raster-promotion diagnostics.
    #[must_use]
    pub fn promotions(&self) -> &[KittyRasterPromotion] {
        &self.promotions
    }

    /// Return image candidates whose cell-background ordering was not proven.
    #[must_use]
    pub fn cell_background_promotions(&self) -> &[KittyCellBackgroundPromotion] {
        &self.cell_background_promotions
    }

    /// Return the identities of image candidates requiring a cell fallback.
    pub fn promoted_image_ids(&self) -> impl Iterator<Item = u64> + '_ {
        self.cell_background_promotions.iter().map(|promotion| promotion.identity)
    }

    /// Return whether any image requires a cell-background fallback.
    #[must_use]
    pub fn requires_cell_background_promotion(&self) -> bool {
        !self.cell_background_promotions.is_empty()
    }

    /// Return whether the caller must retain the native cell fallback for one
    /// or more image entries.
    #[must_use]
    pub fn requires_cell_fallback(&self) -> bool {
        self.requires_cell_background_promotion()
    }

    /// Return the identities of all text entries requiring raster promotion.
    pub fn promoted_text_ids(&self) -> impl Iterator<Item = u64> + '_ {
        self.promotions.iter().map(|promotion| promotion.text_identity)
    }

    /// Return whether the plan contains a text-interleaving promotion.
    #[must_use]
    pub fn requires_text_promotion(&self) -> bool {
        !self.promotions.is_empty()
    }

    /// Return whether every admitted image preserves its text-layer relation.
    #[must_use]
    pub fn is_representable(&self) -> bool {
        self.promotions.is_empty() && self.cell_background_promotions.is_empty()
    }

    /// Return the number of ordered entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no entries were admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl<'a> IntoIterator for &'a KittyStackingPlan {
    type Item = &'a KittyStackingEntry;
    type IntoIter = std::slice::Iter<'a, KittyStackingEntry>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}
