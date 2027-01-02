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

/// Room left between the values of images that cover one another, so that one can later come
/// between or above them without renumbering any.
const Z_GAP: i32 = 1 << 10;
/// Values below this are numbered anew, long before they could reach the cell backgrounds.
const LOWEST_KEPT_Z: i32 = -(1 << 29);

/// Rows the screen is folded into to find the images that share one.
const ROW_BUCKETS: u32 = 64;

/// Images by the rows they cover, so that one is compared with its neighbours and not with every
/// image of the page. An image of several rows is found once for each.
struct ByRow<T>(Vec<Vec<(KittyStackingBounds, T)>>);

impl<T: Copy> ByRow<T> {
    fn new() -> Self {
        Self(std::iter::repeat_with(Vec::new).take(ROW_BUCKETS as usize).collect())
    }

    fn buckets(bounds: KittyStackingBounds) -> impl Iterator<Item = usize> {
        let first = bounds.y.rem_euclid(ROW_BUCKETS.cast_signed()).unsigned_abs();
        (0..bounds.height.min(ROW_BUCKETS)).map(move |row| ((first + row) % ROW_BUCKETS) as usize)
    }

    fn add(&mut self, bounds: KittyStackingBounds, value: T) {
        for bucket in Self::buckets(bounds) {
            self.0[bucket].push((bounds, value));
        }
    }

    /// The values of the images that overlap `bounds`, some of them more than once.
    fn overlapping(&self, bounds: KittyStackingBounds) -> impl Iterator<Item = T> + '_ {
        Self::buckets(bounds)
            .flat_map(|bucket| &self.0[bucket])
            .filter(move |(other, _)| bounds.overlaps(*other))
            .map(|(_, value)| *value)
    }
}

/// Number each image by the images it covers or is covered by only, so a picture entering or
/// leaving elsewhere on the screen does not renumber, and so re-place, the others. An image keeps
/// the value its placement has unless it would then stack wrongly.
fn remap_image_only_below_text_z(ordered: &mut [KittyStackingEntry]) {
    let below = PlacementTextLayer::BelowText;
    // What the images below the text were placed at before, with their rank in `ordered`.
    let mut previous = ByRow::<(usize, i32)>::new();
    for (index, entry) in ordered.iter().enumerate() {
        if entry.text_layer == below && let Some(z) = entry.previous_z_index() {
            previous.add(entry.bounds, (index, z));
        }
    }
    let mut placed = ByRow::<i32>::new();
    for index in (0..ordered.len()).rev() {
        let entry = ordered[index];
        if !entry.kind.is_image() || entry.text_layer != below {
            continue;
        }
        let ceiling = placed.overlapping(entry.bounds).min().unwrap_or(0);
        let kept = entry.previous_z_index().filter(|&z| z < ceiling && z > LOWEST_KEPT_Z);
        let z = kept.unwrap_or_else(|| {
            let step = ceiling.saturating_sub(Z_GAP);
            let under = previous.overlapping(entry.bounds).filter(|(rank, _)| *rank < index);
            let floor = under.map(|(_, z)| z).max();
            match floor {
                Some(floor) if floor < ceiling - 1 => step.max(floor + (ceiling - floor) / 2),
                _ => step,
            }
        });
        placed.add(entry.bounds, z);
        ordered[index] = entry.with_effective_z_index(z);
    }
    let mut placed = ByRow::<i32>::new();
    for entry in ordered.iter_mut() {
        if entry.kind.is_image() && entry.text_layer != below {
            let under = placed.overlapping(entry.bounds).map(|z| z.saturating_add(1));
            let floor = under.max().unwrap_or(0);
            let z = entry.z_index.max(floor).max(0);
            placed.add(entry.bounds, z);
            if z != entry.z_index {
                *entry = entry.with_effective_z_index(z);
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
    // Explicit image intent wins, then a uniform intent of the overlapping cells, then the
    // profile's default. A mixed overlap is promoted, not collapsed to the first cell seen.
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
        // An absent intent still takes the profile's default-background behavior, so an unknown
        // profile fails closed even without an overlapping native cell.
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
