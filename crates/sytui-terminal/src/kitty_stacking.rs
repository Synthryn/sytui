//! Bounded lowering of paint stacking metadata to Kitty placement order.
//!
//! Kitty exposes one signed `z` value for an image placement.  It can order
//! complete image placements, but it cannot reproduce a native-text node that
//! is interleaved by graphics in the same footprint.  This module keeps the
//! source order from the paint analysis, emits the signed z value unchanged,
//! and reports those text nodes for raster promotion instead of reordering
//! them silently.
use std::{cmp::Ordering, collections::BTreeSet, fmt};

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

    fn overlaps(self, other: Self) -> bool {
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

    /// Return the signed z value as a typed Kitty field.
    #[must_use]
    pub fn z_field(self) -> KittyField {
        KittyField::ZIndex(i64::from(self.z_index))
    }

    /// Return whether Kitty draws this image under native text.
    #[must_use]
    pub const fn is_below_text(self) -> bool {
        self.kind.is_image() && self.z_index < 0
    }

    /// Return whether this image can be drawn above native text.
    #[must_use]
    pub const fn is_above_text(self) -> bool {
        self.kind.is_image() && self.z_index >= 0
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

    /// Return whether this image is below non-default native cell backgrounds.
    #[must_use]
    pub const fn is_below_cell_background(self) -> bool {
        self.kind.is_image() && self.z_index < KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }

    /// Return whether non-zero alpha can reveal a native cell background.
    #[must_use]
    pub const fn alpha_blends_with_native_cells(self) -> bool {
        self.kind.is_image()
            && self.alpha != 0
            && self.z_index >= KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }
}

/// Why native text must be raster-promoted before Kitty placement.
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

/// Classification for Kitty stacking admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyStackingErrorKind {
    /// More than [`MAX_KITTY_STACKING_ENTRIES`] entries were supplied.
    EntryLimitExceeded,
    /// Two entries use the same caller identity.
    DuplicateIdentity,
    /// Two entries use the same source-order tie breaker.
    DuplicateSourceOrder,
    /// Promotion analysis would inspect too many candidate pairs.
    ComparisonLimitExceeded,
    /// Promotion analysis would retain too many image identity references.
    PromotionReferenceLimitExceeded,
}

/// Error returned when stacking metadata cannot be represented safely.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyStackingError {
    /// The bounded entry limit was exceeded.
    EntryLimitExceeded { actual: usize, maximum: usize },
    /// A caller identity was repeated.
    DuplicateIdentity { identity: u64 },
    /// A source order was repeated, so a deterministic tie cannot be formed.
    DuplicateSourceOrder { source_order: u64 },
    /// Promotion analysis would inspect too many candidate pairs.
    ComparisonLimitExceeded { comparisons: usize, maximum: usize },
    /// Promotion analysis would retain too many image identity references.
    PromotionReferenceLimitExceeded { references: usize, maximum: usize },
}

impl KittyStackingError {
    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(self) -> KittyStackingErrorKind {
        match self {
            Self::EntryLimitExceeded { .. } => KittyStackingErrorKind::EntryLimitExceeded,
            Self::DuplicateIdentity { .. } => KittyStackingErrorKind::DuplicateIdentity,
            Self::DuplicateSourceOrder { .. } => KittyStackingErrorKind::DuplicateSourceOrder,
            Self::ComparisonLimitExceeded { .. } => KittyStackingErrorKind::ComparisonLimitExceeded,
            Self::PromotionReferenceLimitExceeded { .. } => {
                KittyStackingErrorKind::PromotionReferenceLimitExceeded
            }
        }
    }
}

impl fmt::Display for KittyStackingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EntryLimitExceeded { actual, maximum } => {
                write!(formatter, "Kitty stacking entries {actual} exceed maximum {maximum}")
            }
            Self::DuplicateIdentity { identity } => {
                write!(formatter, "Kitty stacking identity {identity} is repeated")
            }
            Self::DuplicateSourceOrder { source_order } => {
                write!(formatter, "Kitty stacking source order {source_order} is repeated")
            }
            Self::ComparisonLimitExceeded { comparisons, maximum } => write!(
                formatter,
                "Kitty stacking promotion comparisons {comparisons} exceed maximum {maximum}"
            ),
            Self::PromotionReferenceLimitExceeded { references, maximum } => write!(
                formatter,
                "Kitty stacking promotion references {references} exceed maximum {maximum}"
            ),
        }
    }
}

impl std::error::Error for KittyStackingError {}

/// Ordered Kitty placements and explicit text-promotion diagnostics.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyStackingPlan {
    entries: Vec<KittyStackingEntry>,
    promotions: Vec<KittyRasterPromotion>,
}

impl KittyStackingPlan {
    /// Return entries in deterministic `(z, order, source_order)` order.
    #[must_use]
    pub fn entries(&self) -> &[KittyStackingEntry] {
        &self.entries
    }

    /// Iterate entries in deterministic order.
    pub fn iter(&self) -> std::slice::Iter<'_, KittyStackingEntry> {
        self.entries.iter()
    }

    /// Return the image entries in deterministic order.
    pub fn images(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_image())
    }

    /// Return signed z fields for image placements in placement order.
    #[must_use]
    pub fn z_fields(&self) -> Vec<KittyField> {
        self.images().map(|entry| entry.z_field()).collect()
    }

    /// Return native-cell entries in deterministic order.
    pub fn native_cells(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_native_cell())
    }

    /// Return native-text entries in deterministic order.
    pub fn native_text(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_native_text())
    }

    /// Return explicit raster-promotion diagnostics.
    #[must_use]
    pub fn promotions(&self) -> &[KittyRasterPromotion] {
        &self.promotions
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
        self.promotions.is_empty()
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

/// Lower a paint-order sequence into Kitty ordering and promotion metadata.
///
/// The input is already the structural result of the engine's paint-order
/// analysis. This boundary deliberately takes plain metadata rather than a
/// dependency on the engine crate, keeping terminal protocol code below the
/// renderer. Equal z/order values are resolved by `source_order`; repeated
/// source orders are rejected rather than silently reordered.
///
/// # Errors
///
/// Returns an error for duplicate identities, duplicate source orders, or an
/// input larger than the bounded representation.
pub fn lower_kitty_stacking(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let mut ordered = Vec::new();
    let mut identities = BTreeSet::new();
    let mut source_orders = BTreeSet::new();
    for entry in entries {
        if ordered.len() >= MAX_KITTY_STACKING_ENTRIES {
            return Err(KittyStackingError::EntryLimitExceeded {
                actual: ordered.len().saturating_add(1),
                maximum: MAX_KITTY_STACKING_ENTRIES,
            });
        }
        if !identities.insert(entry.identity) {
            return Err(KittyStackingError::DuplicateIdentity { identity: entry.identity });
        }
        if !source_orders.insert(entry.source_order) {
            return Err(KittyStackingError::DuplicateSourceOrder {
                source_order: entry.source_order,
            });
        }
        ordered.push(entry);
    }
    ordered.sort_by_key(|entry| entry.key());

    let promotions = text_promotions(&ordered)?;
    Ok(KittyStackingPlan { entries: ordered, promotions })
}

fn text_promotions(
    entries: &[KittyStackingEntry],
) -> Result<Vec<KittyRasterPromotion>, KittyStackingError> {
    let text_count = entries.iter().filter(|entry| entry.kind.is_native_text()).count();
    let comparisons = text_count.checked_mul(entries.len()).ok_or(
        KittyStackingError::ComparisonLimitExceeded {
            comparisons: usize::MAX,
            maximum: MAX_KITTY_STACKING_COMPARISONS,
        },
    )?;
    if comparisons > MAX_KITTY_STACKING_COMPARISONS {
        return Err(KittyStackingError::ComparisonLimitExceeded {
            comparisons,
            maximum: MAX_KITTY_STACKING_COMPARISONS,
        });
    }

    let mut promotions = Vec::new();
    let mut promotion_references: usize = 0;
    for text in entries {
        if !text.kind.is_native_text() {
            continue;
        }
        let mut before_graphics = Vec::new();
        let mut after_graphics = Vec::new();
        let mut mismatch = false;
        let mut interleaved = false;
        for graphics in entries.iter().filter(|entry| {
            entry.kind.is_image() && entry.alpha != 0 && entry.bounds.overlaps(text.bounds)
        }) {
            let references = promotion_references.checked_add(1).ok_or(
                KittyStackingError::PromotionReferenceLimitExceeded {
                    references: usize::MAX,
                    maximum: MAX_KITTY_STACKING_PROMOTION_REFERENCES,
                },
            )?;
            if references > MAX_KITTY_STACKING_PROMOTION_REFERENCES {
                return Err(KittyStackingError::PromotionReferenceLimitExceeded {
                    references,
                    maximum: MAX_KITTY_STACKING_PROMOTION_REFERENCES,
                });
            }
            promotion_references = references;
            match graphics.key().cmp(&text.key()) {
                Ordering::Less => {
                    before_graphics.push(graphics.identity);
                    mismatch |= graphics.has_text_layer_mismatch();
                    interleaved |= graphics.text_layer == PlacementTextLayer::AboveText;
                }
                Ordering::Greater => {
                    after_graphics.push(graphics.identity);
                    mismatch |= graphics.has_text_layer_mismatch();
                    interleaved |= graphics.text_layer == PlacementTextLayer::BelowText;
                }
                Ordering::Equal => {}
            }
        }
        if mismatch || interleaved {
            promotions.push(KittyRasterPromotion {
                text_identity: text.identity,
                before_graphics,
                after_graphics,
                reason: if mismatch {
                    KittyRasterPromotionReason::TextLayerMismatch
                } else {
                    KittyRasterPromotionReason::InterleavedStacking
                },
            });
        }
    }
    Ok(promotions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::KittyCommand;

    const FOOTPRINT: KittyStackingBounds = KittyStackingBounds::new(0, 0, 2, 1);

    fn entry(identity: u64, z_index: i32, source_order: u64) -> KittyStackingEntry {
        KittyStackingEntry::new(
            identity,
            KittyStackingKind::Image,
            z_index,
            0,
            source_order,
            FOOTPRINT,
        )
    }

    #[test]
    fn signed_z_is_preserved_in_kitty_field() {
        assert_eq!(entry(1, -7, 0).z_field(), KittyField::ZIndex(-7));
        assert_eq!(entry(2, 9, 1).z_field(), KittyField::ZIndex(9));
    }

    #[test]
    fn z_order_handles_below_above_and_equal_ties_deterministically()
    -> Result<(), KittyStackingError> {
        let plan = lower_kitty_stacking([
            entry(3, 0, 2),
            entry(1, -1, 0).below_text(),
            entry(2, 1, 1).above_text(),
            entry(4, 0, 3),
        ])?;
        let identities = plan.entries().iter().map(|entry| entry.identity).collect::<Vec<_>>();
        assert_eq!(identities, [1, 3, 4, 2]);
        Ok(())
    }

    #[test]
    fn alpha_images_preserve_text_and_native_cell_background_layers()
    -> Result<(), KittyStackingError> {
        let text = KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT);
        let cell = KittyStackingEntry::new(3, KittyStackingKind::NativeCell, 0, 0, 2, FOOTPRINT);
        let plan = lower_kitty_stacking([
            entry(1, -1, 0).with_alpha(127),
            text,
            cell,
            entry(4, 1, 3).with_alpha(127).above_text(),
        ])?;
        assert!(plan.promotions().is_empty());
        Ok(())
    }

    #[test]
    fn mismatched_above_text_negative_z_promotes_one_sided_overlap()
    -> Result<(), KittyStackingError> {
        let text = KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT);
        let image = entry(1, -1, 0).above_text();
        assert!(!image.preserves_text_layer());
        let plan = lower_kitty_stacking([image, text])?;
        assert_eq!(plan.promoted_text_ids().collect::<Vec<_>>(), [2]);
        assert_eq!(plan.promotions()[0].reason, KittyRasterPromotionReason::TextLayerMismatch);
        assert_eq!(plan.promotions()[0].before_graphics, [1]);
        assert!(plan.promotions()[0].after_graphics.is_empty());
        Ok(())
    }

    #[test]
    fn mismatched_below_text_nonnegative_z_promotes_one_sided_overlap()
    -> Result<(), KittyStackingError> {
        let text = KittyStackingEntry::new(1, KittyStackingKind::NativeText, 0, 0, 0, FOOTPRINT);
        let image = entry(2, 1, 1).below_text();
        assert!(!image.preserves_text_layer());
        let plan = lower_kitty_stacking([text, image])?;
        assert_eq!(plan.promoted_text_ids().collect::<Vec<_>>(), [1]);
        assert_eq!(plan.promotions()[0].reason, KittyRasterPromotionReason::TextLayerMismatch);
        assert!(plan.promotions()[0].before_graphics.is_empty());
        assert_eq!(plan.promotions()[0].after_graphics, [2]);
        Ok(())
    }

    #[test]
    fn matching_text_layer_survives_overlapping_two_sided_order() -> Result<(), KittyStackingError>
    {
        let text = KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT);
        let below = entry(1, -1, 0).below_text();
        let above = entry(3, 1, 2).above_text();
        let plan = lower_kitty_stacking([below, text, above])?;
        assert!(plan.is_representable());
        assert!(plan.promotions().is_empty());
        Ok(())
    }

    #[test]
    fn matching_sign_with_conflicting_paint_order_reports_interleaving()
    -> Result<(), KittyStackingError> {
        let text = KittyStackingEntry::new(1, KittyStackingKind::NativeText, -2, 0, 1, FOOTPRINT);
        let image = entry(2, -1, 0).below_text();
        let plan = lower_kitty_stacking([image, text])?;
        assert_eq!(plan.promoted_text_ids().collect::<Vec<_>>(), [1]);
        assert_eq!(plan.promotions()[0].reason, KittyRasterPromotionReason::InterleavedStacking);
        Ok(())
    }

    #[test]
    fn transparent_images_do_not_trigger_promotion() -> Result<(), KittyStackingError> {
        let plan = lower_kitty_stacking([
            entry(1, -1, 0).with_alpha(0),
            KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT),
            entry(3, 1, 2).with_alpha(0),
        ])?;
        assert!(!plan.requires_text_promotion());
        Ok(())
    }

    #[test]
    fn alpha_and_cell_background_threshold_are_preserved_in_golden_field() {
        let below_cells = entry(1, KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD - 1, 0);
        assert!(below_cells.is_below_cell_background());
        assert!(!below_cells.alpha_blends_with_native_cells());

        let blended = entry(2, KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD, 1).with_alpha(127);
        assert!(!blended.is_below_cell_background());
        assert!(blended.alpha_blends_with_native_cells());
        let command = KittyCommand::new(crate::KittyAction::Put).with_field(blended.z_field());
        assert_eq!(command.encode(), Ok(b"\x1b_Ga=p,z=-1073741824\x1b\\".to_vec()));
    }

    #[test]
    fn duplicate_source_order_is_not_silently_reordered() {
        assert_eq!(
            lower_kitty_stacking([entry(1, 0, 7), entry(2, 0, 7)]),
            Err(KittyStackingError::DuplicateSourceOrder { source_order: 7 })
        );
    }

    #[test]
    fn comparison_budget_rejects_dense_promotion_analysis() {
        let entry_count = 8_192;
        let text_count = MAX_KITTY_STACKING_COMPARISONS / entry_count + 1;
        assert!(text_count < entry_count);

        let mut entries = Vec::with_capacity(entry_count);
        for source_order in 0..text_count {
            let identity = source_order as u64;
            entries.push(KittyStackingEntry::new(
                identity,
                KittyStackingKind::NativeText,
                0,
                0,
                identity,
                FOOTPRINT,
            ));
        }
        for source_order in text_count..entry_count {
            let identity = source_order as u64;
            entries.push(KittyStackingEntry::new(
                identity,
                KittyStackingKind::NativeCell,
                0,
                0,
                identity,
                FOOTPRINT,
            ));
        }

        assert_eq!(
            lower_kitty_stacking(entries),
            Err(KittyStackingError::ComparisonLimitExceeded {
                comparisons: text_count * entry_count,
                maximum: MAX_KITTY_STACKING_COMPARISONS,
            })
        );
    }

    #[test]
    fn promotion_reference_budget_rejects_dense_overlapping_promotions() {
        let text_count = 17;
        let image_count = MAX_KITTY_STACKING_PROMOTION_REFERENCES / text_count + 1;
        let entry_count = text_count + image_count;
        assert!(entry_count <= MAX_KITTY_STACKING_ENTRIES);
        assert!(text_count * entry_count <= MAX_KITTY_STACKING_COMPARISONS);

        let mut entries = Vec::with_capacity(entry_count);
        for source_order in 0..text_count {
            let identity = source_order as u64;
            entries.push(KittyStackingEntry::new(
                identity,
                KittyStackingKind::NativeText,
                0,
                0,
                identity,
                FOOTPRINT,
            ));
        }
        for source_order in text_count..entry_count {
            let identity = source_order as u64;
            entries.push(entry(identity, -1, identity).above_text());
        }

        assert_eq!(
            lower_kitty_stacking(entries),
            Err(KittyStackingError::PromotionReferenceLimitExceeded {
                references: MAX_KITTY_STACKING_PROMOTION_REFERENCES + 1,
                maximum: MAX_KITTY_STACKING_PROMOTION_REFERENCES,
            })
        );
    }
}
