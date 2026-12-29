use super::*;
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CellDimensions, ProbeGeneration, WindowPixels,
};
use sytui_engine::SaturatingFrom;

const FOOTPRINT: KittyStackingBounds = KittyStackingBounds::new(0, 0, 2, 1);

fn entry(identity: u64, z_index: i32, source_order: u64) -> KittyStackingEntry {
    KittyStackingEntry::new(identity, KittyStackingKind::Image, z_index, 0, source_order, FOOTPRINT)
}

#[test]
fn z_order_handles_below_above_and_equal_ties_deterministically() -> Result<(), KittyStackingError>
{
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile(
        [entry(3, 0, 2), entry(1, -1, 0).below_text(), entry(2, 1, 1).above_text(), entry(4, 0, 3)],
        &profile,
    )?;
    let identities = plan.entries().iter().map(|entry| entry.identity).collect::<Vec<_>>();
    assert_eq!(identities, [1, 3, 4, 2]);
    Ok(())
}

#[test]
fn alpha_images_preserve_text_and_native_cell_background_layers() -> Result<(), KittyStackingError>
{
    let text = KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT);
    let cell = KittyStackingEntry::new(3, KittyStackingKind::NativeCell, 0, 0, 2, FOOTPRINT);
    let plan = lower_kitty_stacking([
        entry(1, -1, 0).with_alpha(127),
        text,
        cell,
        entry(4, 1, 3).with_alpha(127).above_text(),
    ])?;
    assert_eq!(plan.promotions(), []);
    Ok(())
}

#[test]
fn lowering_without_a_profile_suppresses_unknown_negative_z_images_but_retains_cells()
-> Result<(), KittyStackingError> {
    let plan = lower_kitty_stacking([
        entry(1, -1, 0),
        KittyStackingEntry::new(2, KittyStackingKind::NativeCell, 0, 0, 1, FOOTPRINT),
    ])?;
    assert!(plan.images().next().is_none());
    assert_eq!(plan.native_cells().map(|cell| cell.identity).collect::<Vec<_>>(), [2]);
    assert_eq!(plan.promoted_image_ids().collect::<Vec<_>>(), [1]);
    assert_eq!(
        plan.cell_background_promotions()[0].action,
        KittyCellBackgroundSafeAction::SuppressImageRetainNativeCells
    );
    Ok(())
}

#[test]
fn mismatched_above_text_negative_z_promotes_one_sided_overlap() -> Result<(), KittyStackingError> {
    let text = KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT);
    let image = entry(1, -1, 0).above_text();
    assert!(!image.preserves_text_layer());
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile([image, text], &profile)?;
    assert_eq!(plan.promoted_text_ids().collect::<Vec<_>>(), [2]);
    assert_eq!(plan.promotions()[0].reason, KittyRasterPromotionReason::TextLayerMismatch);
    assert_eq!(plan.promotions()[0].before_graphics, [1]);
    assert_eq!(plan.promotions()[0].after_graphics, [] as [u64; 0]);
    assert!(plan.native_text().next().is_none());
    Ok(())
}

#[test]
fn mismatched_below_text_nonnegative_z_promotes_one_sided_overlap() -> Result<(), KittyStackingError>
{
    let text = KittyStackingEntry::new(1, KittyStackingKind::NativeText, 0, 0, 0, FOOTPRINT);
    let image = entry(2, 1, 1).below_text();
    assert!(!image.preserves_text_layer());
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile([text, image], &profile)?;
    assert_eq!(plan.promoted_text_ids().collect::<Vec<_>>(), [1]);
    assert_eq!(plan.promotions()[0].reason, KittyRasterPromotionReason::TextLayerMismatch);
    assert_eq!(plan.promotions()[0].before_graphics, [] as [u64; 0]);
    assert_eq!(plan.promotions()[0].after_graphics, [2]);
    assert!(plan.native_text().next().is_none());
    Ok(())
}

#[test]
fn image_only_below_text_remap_emits_negative_z_in_image_order() -> Result<(), KittyStackingError> {
    let plan = lower_kitty_image_only_stacking([
        entry(2, 0, 1),
        entry(1, 0, 0),
        entry(3, 2, 2),
        entry(4, -7, 3),
    ])?;
    assert_eq!(plan.entries().iter().map(|entry| entry.identity).collect::<Vec<_>>(), [4, 1, 2, 3]);
    assert_eq!(
        plan.entries().iter().map(|entry| entry.effective_z_index()).collect::<Vec<_>>(),
        [-4096, -3072, -2048, -1024]
    );
    assert!(plan.is_representable());
    Ok(())
}

#[test]
fn image_only_below_text_remap_normalizes_cell_threshold_and_minimum_z()
-> Result<(), KittyStackingError> {
    let plan = lower_kitty_image_only_stacking([
        entry(1, i32::MIN, 0),
        entry(2, KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD, 1),
    ])?;
    let images = plan.images().collect::<Vec<_>>();
    assert_eq!(images.len(), 2);
    assert_eq!(images[0].effective_z_index(), -2048);
    assert_eq!(images[1].effective_z_index(), -1024);
    assert!(images.iter().all(|image| {
        image.effective_z_index() < 0
            && image.effective_z_index() > KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }));
    assert_ne!(images[0].effective_z_index(), images[1].effective_z_index());
    Ok(())
}

#[test]
fn image_only_mixed_layers_emit_strictly_ordered_below_and_above_text_z_planes()
-> Result<(), KittyStackingError> {
    let plan = lower_kitty_image_only_stacking([
        entry(1, 0, 0).below_text(),
        entry(2, 1, 1).below_text(),
        entry(3, -2, 2).above_text(),
        entry(4, 0, 3).above_text(),
        entry(5, 0, 4).above_text(),
    ])?;
    let z_by_id: Vec<(u64, i32)> =
        plan.images().map(|image| (image.identity, image.effective_z_index())).collect();
    assert_eq!(z_by_id, [(3, 0), (1, -2048), (4, 1), (5, 2), (2, -1024)]);
    // BelowText images are strictly ordered negative, AboveText images strictly ordered
    // non-negative above them.
    let below: Vec<i32> = plan
        .images()
        .filter(|entry| entry.text_layer == PlacementTextLayer::BelowText)
        .map(|entry| entry.effective_z_index())
        .collect();
    let above: Vec<i32> = plan
        .images()
        .filter(|entry| entry.text_layer == PlacementTextLayer::AboveText)
        .map(|entry| entry.effective_z_index())
        .collect();
    assert_eq!(below, [-2048, -1024]);
    assert_eq!(above, [0, 1, 2]);
    assert!(plan.is_representable());
    Ok(())
}

#[test]
fn matching_text_layer_survives_overlapping_two_sided_order() -> Result<(), KittyStackingError> {
    let text = KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT);
    let below = entry(1, -1, 0).below_text();
    let above = entry(3, 1, 2).above_text();
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile([below, text, above], &profile)?;
    assert!(plan.is_representable());
    assert_eq!(plan.promotions(), []);
    Ok(())
}

#[test]
fn matching_sign_with_conflicting_paint_order_reports_interleaving()
-> Result<(), KittyStackingError> {
    let text = KittyStackingEntry::new(1, KittyStackingKind::NativeText, -2, 0, 1, FOOTPRINT);
    let image = entry(2, -1, 0).below_text();
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile([image, text], &profile)?;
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
    assert_eq!(plan.promotions(), []);
    Ok(())
}

fn context(session: u64, route: &str, profile: &str) -> KittyCellBackgroundContext {
    KittyCellBackgroundContext::new(
        ProbeGeneration::new(session, route).expect("generation"),
        profile,
        CellDimensions::new(8, 16),
        WindowPixels::new(80, 80),
    )
    .expect("cell-background context")
}

fn capture_record(session: u64, revision: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::Capture,
        CapabilityConfidence::Observed,
        session,
        revision,
    )
}

#[test]
fn profile_support_requires_bound_capture_and_keeps_user_override_distinct() {
    let context = context(7, "route-a", "kitty-profile");
    let mut profile = KittyCellBackgroundProfile::new(context.clone());
    assert!(!profile.supports(KittyCellBackgroundIntent::NonDefault));
    assert!(!profile.is_enabled(KittyCellBackgroundIntent::NonDefault));

    assert_eq!(
        profile
            .observe_for(
                KittyCellBackgroundIntent::NonDefault,
                &context,
                CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Supported,
                    CapabilityEvidenceSource::Configuration,
                    CapabilityConfidence::Confirmed,
                    7,
                    1,
                ),
            )
            .expect_err("configuration is not visual proof"),
        KittyCellBackgroundProfileError::UntrustedEvidence
    );
    profile
        .observe_for(KittyCellBackgroundIntent::NonDefault, &context, capture_record(7, 1))
        .unwrap();
    assert!(profile.supports(KittyCellBackgroundIntent::NonDefault));

    let mut overridden = KittyCellBackgroundProfile::new(context);
    overridden.set_user_override(KittyCellBackgroundIntent::NonDefault, true);
    assert!(!overridden.supports(KittyCellBackgroundIntent::NonDefault));
    assert!(overridden.is_enabled(KittyCellBackgroundIntent::NonDefault));
}

#[test]
fn profile_capture_rejects_stale_or_mismatched_contexts() {
    let active_context = context(7, "route-a", "kitty-profile");
    let other_context = context(7, "route-b", "kitty-profile");
    let mut profile = KittyCellBackgroundProfile::new(active_context.clone());
    assert_eq!(
        profile
            .observe_for(KittyCellBackgroundIntent::Default, &other_context, capture_record(7, 1),)
            .expect_err("route mismatch"),
        KittyCellBackgroundProfileError::ContextMismatch
    );
    assert_eq!(
        profile
            .observe_for(KittyCellBackgroundIntent::Default, &active_context, capture_record(8, 1),)
            .expect_err("session mismatch"),
        KittyCellBackgroundProfileError::StaleEvidence { expected: 7, actual: 8 }
    );
    assert!(!profile.supports(KittyCellBackgroundIntent::Default));
}

#[test]
fn explicit_intent_wins_over_overlapping_inherited_cells() -> Result<(), KittyStackingError> {
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile(
        [
            entry(1, -1, 0).with_cell_background_intent(KittyCellBackgroundIntent::Default),
            KittyStackingEntry::new(2, KittyStackingKind::NativeCell, 0, 0, 1, FOOTPRINT)
                .with_cell_background_intent(KittyCellBackgroundIntent::NonDefault),
        ],
        &profile,
    )?;
    let image = plan.images().next().expect("explicit image");
    assert_eq!(image.cell_background, KittyCellBackgroundIntent::Default);
    assert_eq!(image.effective_z_index(), -1);
    assert_eq!(plan.cell_background_promotions(), []);
    Ok(())
}

#[test]
fn profile_aware_lowering_keeps_default_and_transparent_underlays_native()
-> Result<(), KittyStackingError> {
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    for intent in [KittyCellBackgroundIntent::Default, KittyCellBackgroundIntent::Transparent] {
        let plan = lower_kitty_stacking_with_cell_background(
            [
                entry(1, -1, 0),
                KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT),
            ],
            intent,
            &profile,
        )?;
        assert_eq!(plan.images().next().map(|image| image.z_index), Some(-1));
        assert_eq!(plan.cell_background_promotions(), []);
        assert_eq!(plan.promotions(), []);
    }
    Ok(())
}

#[test]
fn profile_aware_lowering_places_non_default_background_below_cell_threshold()
-> Result<(), KittyStackingError> {
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_cell_background(
        [
            entry(1, -1, 0),
            KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT),
            KittyStackingEntry::new(3, KittyStackingKind::NativeCell, 0, 0, 2, FOOTPRINT),
        ],
        KittyCellBackgroundIntent::NonDefault,
        &profile,
    )?;
    let image = plan.images().next().expect("image entry");
    assert_eq!(
        image.effective_z_index(),
        i32::MIN,
        "the first under-cell image receives the lowest bounded z slot"
    );
    assert_eq!(plan.cell_background_promotions(), []);
    assert_eq!(plan.promotions(), []);
    Ok(())
}

#[test]
fn profile_aware_lowering_inherits_native_cell_background_intent() -> Result<(), KittyStackingError>
{
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile(
        [
            entry(1, -1, 0),
            KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT),
            KittyStackingEntry::new(3, KittyStackingKind::NativeCell, 0, 0, 2, FOOTPRINT)
                .with_cell_background_intent(KittyCellBackgroundIntent::NonDefault),
        ],
        &profile,
    )?;
    let image = plan.images().next().expect("image entry");
    assert_eq!(image.cell_background, KittyCellBackgroundIntent::NonDefault);
    assert_eq!(image.effective_z_index(), i32::MIN);
    Ok(())
}

#[test]
fn under_cell_mapping_is_monotonic_injective_and_keeps_authored_keys()
-> Result<(), KittyStackingError> {
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_cell_background(
        [
            entry(1, -9, 0),
            entry(2, -1, 1),
            KittyStackingEntry::new(3, KittyStackingKind::NativeCell, 0, 0, 2, FOOTPRINT),
        ],
        KittyCellBackgroundIntent::NonDefault,
        &profile,
    )?;
    let images = plan.images().collect::<Vec<_>>();
    assert_eq!(images.len(), 2);
    assert_eq!(images[0].key(), KittyStackingKey::new(-9, 0, 0));
    assert_eq!(images[1].key(), KittyStackingKey::new(-1, 0, 1));
    assert_eq!(images[0].effective_z_index(), i32::MIN);
    assert_eq!(images[1].effective_z_index(), i32::MIN + 1);
    assert!(images[0].effective_z_index() < images[1].effective_z_index());
    assert_ne!(images[0].effective_z_index(), images[1].effective_z_index());
    Ok(())
}

#[test]
fn mixed_inherited_footprint_suppresses_only_the_overlapping_image()
-> Result<(), KittyStackingError> {
    let profile = KittyCellBackgroundProfile::kitty_protocol(7);
    let plan = lower_kitty_stacking_with_profile(
        [
            entry(1, -1, 0),
            entry(2, -1, 1).with_cell_background_intent(KittyCellBackgroundIntent::NonDefault),
            KittyStackingEntry::new(
                3,
                KittyStackingKind::NativeCell,
                0,
                0,
                2,
                KittyStackingBounds::new(0, 0, 1, 1),
            )
            .with_cell_background_intent(KittyCellBackgroundIntent::Default),
            KittyStackingEntry::new(
                4,
                KittyStackingKind::NativeCell,
                0,
                0,
                3,
                KittyStackingBounds::new(1, 0, 1, 1),
            )
            .with_cell_background_intent(KittyCellBackgroundIntent::Transparent),
        ],
        &profile,
    )?;
    assert_eq!(plan.images().map(|image| image.identity).collect::<Vec<_>>(), [2]);
    assert_eq!(plan.native_cells().map(|cell| cell.identity).collect::<Vec<_>>(), [3, 4]);
    assert_eq!(plan.cell_background_promotions().len(), 1);
    assert_eq!(plan.cell_background_promotions()[0].identity, 1);
    assert_eq!(
        plan.cell_background_promotions()[0].reason,
        KittyCellBackgroundPromotionReason::MixedFootprint
    );
    assert_eq!(
        plan.cell_background_promotions()[0].action,
        KittyCellBackgroundSafeAction::SuppressImageRetainNativeCells
    );
    Ok(())
}

#[test]
fn unknown_profile_promotes_visible_negative_images_without_contrast_claims()
-> Result<(), KittyStackingError> {
    let profile = KittyCellBackgroundProfile::unknown(7);
    let plan = lower_kitty_stacking_with_cell_background(
        [
            entry(1, -1, 0).with_alpha(127),
            KittyStackingEntry::new(2, KittyStackingKind::NativeText, 0, 0, 1, FOOTPRINT),
        ],
        KittyCellBackgroundIntent::Transparent,
        &profile,
    )?;
    assert_eq!(plan.promoted_image_ids().collect::<Vec<_>>(), [1]);
    assert_eq!(
        plan.cell_background_promotions()[0].reason,
        KittyCellBackgroundPromotionReason::UnknownProfile
    );
    assert!(plan.images().next().is_none());
    assert_eq!(plan.promotions(), []);
    assert!(!plan.is_representable());
    Ok(())
}

#[test]
fn unsupported_intent_and_stale_profile_evidence_fail_closed() {
    let mut profile = KittyCellBackgroundProfile::unknown(7);
    let record = profile.observe(
        KittyCellBackgroundIntent::NonDefault,
        CapabilityEvidence::Unsupported,
        CapabilityEvidenceSource::Capture,
        CapabilityConfidence::Observed,
    );
    assert!(!profile.supports(KittyCellBackgroundIntent::NonDefault));
    assert!(matches!(
        lower_cell_background(-1, 127, KittyCellBackgroundIntent::NonDefault, &profile),
        KittyCellBackgroundDecision::RasterPromotion {
            reason: KittyCellBackgroundPromotionReason::UnsupportedProfile
        }
    ));
    profile
        .merge(
            KittyCellBackgroundIntent::NonDefault,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::Capture,
                CapabilityConfidence::Observed,
                8,
                record.revision,
            ),
        )
        .unwrap_err();
    assert!(!profile.supports(KittyCellBackgroundIntent::NonDefault));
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

#[expect(
    clippy::disallowed_methods,
    reason = "The linearity guard measures real elapsed time against a wall-clock bound."
)]
#[test]
fn dense_images_without_native_cells_lower_in_linear_time() -> Result<(), KittyStackingError> {
    // 61_681 images and 17 text entries admit zero image/native-cell pairs. A
    // scan that visits every entry for every image costs billions of predicate
    // calls (minutes in a debug build); the bounded scan finishes in well under
    // the generous deadline even on a loaded runner.
    const IMAGES: u64 = 61_681;
    const TEXTS: u64 = 17;
    let mut entries = Vec::new();
    for order in 0..IMAGES {
        entries.push(KittyStackingEntry::new(
            order,
            KittyStackingKind::Image,
            0,
            0,
            order,
            KittyStackingBounds::new(i32::try_from(order).unwrap_or(i32::MAX), 0, 1, 1),
        ));
    }
    for order in IMAGES..IMAGES + TEXTS {
        entries.push(KittyStackingEntry::new(
            order,
            KittyStackingKind::NativeText,
            0,
            0,
            order,
            KittyStackingBounds::new(-10, -10, 1, 1),
        ));
    }
    let started = std::time::Instant::now();
    let plan =
        lower_kitty_stacking_with_profile(entries, &KittyCellBackgroundProfile::kitty_protocol(7))?;
    assert!(started.elapsed() < std::time::Duration::from_secs(20), "lowering was not linear");
    assert_eq!(plan.images().count(), usize::saturating_from(IMAGES));
    assert_eq!(plan.cell_background_promotions(), []);
    Ok(())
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

#[test]
fn a_picture_elsewhere_on_the_screen_does_not_renumber_the_others() -> Result<(), KittyStackingError>
{
    let away = |identity, x, source_order| {
        let bounds = KittyStackingBounds::new(x, 0, 1, 1);
        KittyStackingEntry::new(identity, KittyStackingKind::Image, 0, 0, source_order, bounds)
    };
    let plan = lower_kitty_image_only_stacking([away(1, 0, 0), away(2, 8, 1), away(3, 0, 2)])?;
    let z: Vec<(u64, i32)> =
        plan.images().map(|image| (image.identity, image.effective_z_index())).collect();
    assert_eq!(z, [(1, -2048), (2, -1024), (3, -1024)]);
    Ok(())
}

/// The values of images that all lie over one another, listed bottom first with what each
/// placement holds.
fn renumbered(held: &[(u64, Option<i32>)]) -> Result<Vec<i32>, KittyStackingError> {
    let entries = held.iter().zip(0_u64..).map(|(&(identity, previous), source_order)| {
        entry(identity, 0, source_order).with_previous_z_index(previous)
    });
    let plan = lower_kitty_image_only_stacking(entries)?;
    Ok(plan.images().map(|image| image.effective_z_index()).collect())
}

#[test]
fn images_keep_their_values_when_others_come_above_between_or_leave()
-> Result<(), KittyStackingError> {
    let page = [(1, Some(-2048)), (2, Some(-1024))];
    // One opens on top, one comes between, the top one leaves.
    assert_eq!(renumbered(&[page[0], page[1], (3, None)])?, [-2048, -1024, -512]);
    assert_eq!(renumbered(&[page[0], (3, None), page[1]])?, [-2048, -1536, -1024]);
    assert_eq!(renumbered(&[page[0]])?, [-2048]);
    // Two that would now stack wrongly: only the lower one is numbered again.
    assert_eq!(renumbered(&[page[1], page[0]])?, [-3072, -2048]);
    Ok(())
}
