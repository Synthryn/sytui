fn lower_kitty_stacking_inner<I>(
    entries: I,
    profile: &KittyCellBackgroundProfile,
) -> Result<KittyStackingPlan, KittyStackingError>
where
    I: IntoIterator<Item = KittyStackingEntry>,
{
    let mut ordered = collect_stacking_entries(entries)?;
    ordered.sort_by_key(|entry| entry.key());
    let cell_background_promotions = lower_cell_background_entries(&mut ordered, profile)?;

    build_stacking_plan(ordered, cell_background_promotions)
}

fn build_stacking_plan(
    ordered: Vec<KittyStackingEntry>,
    cell_background_promotions: Vec<KittyCellBackgroundPromotion>,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let safe_images = ordered
        .iter()
        .filter(|entry| entry.is_native_eligible() && entry.kind.is_image())
        .map(|entry| entry.identity)
        .collect::<HashSet<_>>();
    let promotions = text_promotions(&ordered)?
        .into_iter()
        .filter_map(|mut promotion| {
            promotion.before_graphics.retain(|identity| safe_images.contains(identity));
            promotion.after_graphics.retain(|identity| safe_images.contains(identity));
            (!promotion.before_graphics.is_empty() || !promotion.after_graphics.is_empty())
                .then_some(promotion)
        })
        .collect::<Vec<_>>();
    let mut entries =
        ordered.into_iter().filter(|entry| entry.is_native_eligible()).collect::<Vec<_>>();
    let promoted_text =
        promotions.iter().map(|promotion| promotion.text_identity).collect::<HashSet<_>>();
    entries.retain(|entry| !promoted_text.contains(&entry.identity));
    // Keep public traversal in authored order; effective z is a protocol
    // emission detail and must not replace the source stacking key.
    entries.sort_by_key(|entry| entry.key());
    Ok(KittyStackingPlan { entries, promotions, cell_background_promotions })
}

fn remap_image_only_below_text_z(ordered: &mut [KittyStackingEntry]) {
    let below_text_count = ordered
        .iter()
        .filter(|entry| entry.kind.is_image() && entry.text_layer == PlacementTextLayer::BelowText)
        .count();
    let mut below_text_rank = 0;
    let mut above_text_prev: Option<i32> = None;
    for entry in ordered.iter_mut() {
        if !entry.kind.is_image() {
            continue;
        }
        match entry.text_layer {
            PlacementTextLayer::BelowText => {
                let slot = below_text_count.saturating_sub(below_text_rank);
                let slot = i32::try_from(slot).unwrap_or(i32::MAX);
                *entry = entry.with_effective_z_index(slot.saturating_neg());
                below_text_rank = below_text_rank.saturating_add(1);
            }
            PlacementTextLayer::AboveText => {
                let base = entry.z_index.max(0);
                let effective = match above_text_prev {
                    Some(previous) => base.max(previous.saturating_add(1)),
                    None => base,
                };
                if effective != entry.z_index {
                    *entry = entry.with_effective_z_index(effective);
                }
                above_text_prev = Some(effective);
            }
        }
    }
}

fn collect_stacking_entries<I>(entries: I) -> Result<Vec<KittyStackingEntry>, KittyStackingError>
where
    I: IntoIterator<Item = KittyStackingEntry>,
{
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
    Ok(ordered)
}

fn lower_cell_background_entries(
    ordered: &mut [KittyStackingEntry],
    profile: &KittyCellBackgroundProfile,
) -> Result<Vec<KittyCellBackgroundPromotion>, KittyStackingError> {
    let cell_count = ordered.iter().filter(|entry| entry.kind.is_native_cell()).count();
    let image_count = ordered.iter().filter(|entry| entry.kind.is_image()).count();
    let cell_comparisons =
        image_count.checked_mul(cell_count).ok_or(KittyStackingError::ComparisonLimitExceeded {
            comparisons: usize::MAX,
            maximum: MAX_KITTY_STACKING_COMPARISONS,
        })?;
    if cell_comparisons > MAX_KITTY_STACKING_COMPARISONS {
        return Err(KittyStackingError::ComparisonLimitExceeded {
            comparisons: cell_comparisons,
            maximum: MAX_KITTY_STACKING_COMPARISONS,
        });
    }

    let cells =
        ordered.iter().copied().filter(|entry| entry.kind.is_native_cell()).collect::<Vec<_>>();
    let mut cell_background_promotions = Vec::new();
    let mut under_cell_mapping = Vec::new();
    for (index, entry) in ordered.iter_mut().enumerate() {
        if !entry.kind.is_image() {
            continue;
        }
        let resolution = resolve_cell_background_intent(entry, &cells);
        let intent = match resolution {
            CellBackgroundResolution::Intent(intent) => intent,
            CellBackgroundResolution::Mixed => {
                let promoted_entry = *entry;
                *entry = promoted_entry.suppress_native();
                cell_background_promotions.push(cell_background_promotion(
                    promoted_entry,
                    KittyCellBackgroundIntent::Mixed,
                    KittyCellBackgroundPromotionReason::MixedFootprint,
                    &cells,
                ));
                continue;
            }
        };
        entry.cell_background = intent;
        match lower_cell_background(entry.z_index, entry.alpha, intent, profile) {
            KittyCellBackgroundDecision::Native { z_index } => {
                if intent.is_non_default() && entry.alpha != 0 && entry.z_index < 0 {
                    under_cell_mapping.push(index);
                } else if z_index != entry.z_index {
                    *entry = entry.with_effective_z_index(z_index);
                }
            }
            KittyCellBackgroundDecision::RasterPromotion { reason } => {
                let promoted_entry = *entry;
                *entry = promoted_entry.suppress_native();
                cell_background_promotions.push(cell_background_promotion(
                    promoted_entry,
                    intent,
                    reason,
                    &cells,
                ));
            }
        }
    }

    for (rank, index) in under_cell_mapping.into_iter().enumerate() {
        let Some(z_index) = under_cell_z_index(rank) else {
            let entry = ordered[index];
            ordered[index] = entry.suppress_native();
            cell_background_promotions.push(cell_background_promotion(
                entry,
                entry.cell_background,
                KittyCellBackgroundPromotionReason::MappingUnavailable,
                &cells,
            ));
            continue;
        };
        ordered[index] = ordered[index].with_effective_z_index(z_index);
    }

    Ok(cell_background_promotions)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CellBackgroundResolution {
    Intent(KittyCellBackgroundIntent),
    Mixed,
}

fn resolve_cell_background_intent(
    image: &KittyStackingEntry,
    cells: &[KittyStackingEntry],
) -> CellBackgroundResolution {
    // Precedence is explicit image intent, then a uniform set of overlapping
    // native-cell intents, then the profile's default intent. A mixed overlap
    // is promoted rather than collapsed to whichever cell happens to iterate
    // first.
    if !image.cell_background.is_absent() {
        return if image.cell_background.is_mixed() {
            CellBackgroundResolution::Mixed
        } else {
            CellBackgroundResolution::Intent(image.cell_background)
        };
    }

    let mut inherited = None;
    let mut overlaps_cell = false;
    for cell in cells {
        if !cell.bounds.overlaps(image.bounds) {
            continue;
        }
        overlaps_cell = true;
        let intent = if cell.cell_background.is_absent() {
            KittyCellBackgroundIntent::Default
        } else {
            cell.cell_background
        };
        if intent.is_mixed() {
            return CellBackgroundResolution::Mixed;
        }
        match inherited {
            None => inherited = Some(intent),
            Some(previous) if previous != intent => return CellBackgroundResolution::Mixed,
            Some(_) => {}
        }
    }
    if overlaps_cell {
        CellBackgroundResolution::Intent(inherited.unwrap_or(KittyCellBackgroundIntent::Default))
    } else {
        // An absent intent still needs the profile's default-background
        // behavior. The legacy lowerer supplies an unknown profile and thus
        // fails closed even when no native-cell entry was retained.
        CellBackgroundResolution::Intent(KittyCellBackgroundIntent::Absent)
    }
}

fn cell_background_promotion(
    entry: KittyStackingEntry,
    intent: KittyCellBackgroundIntent,
    reason: KittyCellBackgroundPromotionReason,
    cells: &[KittyStackingEntry],
) -> KittyCellBackgroundPromotion {
    let retains_native_cells = cells.iter().any(|cell| cell.bounds.overlaps(entry.bounds));
    KittyCellBackgroundPromotion {
        identity: entry.identity,
        intent,
        z_index: entry.z_index,
        reason,
        action: if retains_native_cells {
            KittyCellBackgroundSafeAction::SuppressImageRetainNativeCells
        } else {
            KittyCellBackgroundSafeAction::RequireUpstreamFallback
        },
    }
}

fn under_cell_z_index(rank: usize) -> Option<i32> {
    let rank = i64::try_from(rank).ok()?;
    i64::from(i32::MIN)
        .checked_add(rank)
        .and_then(|value| i32::try_from(value).ok())
        .filter(|value| *value < KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD)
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
