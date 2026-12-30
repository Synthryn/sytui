//! Packs geometry entries into the fixed-width records of [`NativeGeometryPacked`].

use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use crate::error::{BindingError, BindingResult};

use super::super::{
    NativeGeometryHitRegion, NativeGeometryPacked, NativeGeometryPlacement, NativeGeometryRect,
    NativeGeometryTarget, NativeId, NativeInteractionGeometry, NativePointerEvents,
};
use super::geometry_shift::{ShiftRun, is_unseen_move, placement_shift, positional_delta};

const PLACEMENT_WORDS: usize = 43;
const HIT_REGION_WORDS: usize = 42;

impl NativeInteractionGeometry {
    /// Every entry of this snapshot as packed records that replace the host's geometry.
    pub(crate) fn packed_snapshot(&self) -> BindingResult<NativeGeometryPacked> {
        pack(false, &self.placements.to_vec(), &self.hit_regions.to_vec(), (&[], &[]), &[])
    }

    /// The packed entries that differ from `baseline`, the geometry the host last
    /// received. Returns `None` (send a full snapshot) when either side repeats a
    /// key, because a keyed delta could then not reproduce the snapshot. A baseline is
    /// only ever kept once its keys are known to be distinct. When both sides hold the same keys
    /// in the same order, a run of consecutive placements that all moved by one offset is sent
    /// as a shift instead of as entries, and a hit region that is invisible before and after
    /// and only moved is not sent at all (see [`is_unseen_move`]).
    pub(crate) fn packed_delta_from(
        &self,
        baseline: &Self,
    ) -> BindingResult<Option<NativeGeometryPacked>> {
        if self.packed.is_some() || baseline.packed.is_some() {
            return Ok(None);
        }
        let placement_key = |placement: &NativeGeometryPlacement| placement.native_node.get();
        let region_key = |region: &NativeGeometryHitRegion| {
            (region.target.native_node.get(), region.owner.native_node.get())
        };
        let mut shifts = Vec::new();
        let (current_placements, current_regions);
        let (placements, removed_placements) = if let Some(delta) = positional_delta(
            &baseline.placements,
            &self.placements,
            placement_key,
            (|old, new| old == new, placement_shift),
        ) {
            shifts = delta.runs;
            (delta.changed, Vec::new())
        } else if let Some(delta) = {
            current_placements = self.placements.to_vec();
            keyed_delta(
                &baseline.placements.to_vec(),
                &current_placements,
                |placement| Some(placement_key(placement)),
                true,
            )
        } {
            delta
        } else {
            return Ok(None);
        };
        let (hit_regions, removed_hit_regions) = if let Some(delta) = positional_delta(
            &baseline.hit_regions,
            &self.hit_regions,
            region_key,
            (|old, new| old == new || is_unseen_move(old, new), |_, _| None),
        ) {
            (delta.changed, Vec::new())
        } else if let Some(delta) = {
            current_regions = self.hit_regions.to_vec();
            keyed_delta(
                &baseline.hit_regions.to_vec(),
                &current_regions,
                |region| Some(region_key(region)),
                true,
            )
        } {
            delta
        } else {
            return Ok(None);
        };
        pack(true, placements, hit_regions, (&removed_placements, &removed_hit_regions), &shifts)
            .map(Some)
    }
}

fn pack_shifts(runs: &[ShiftRun]) -> Vec<u32> {
    let mut words = Vec::with_capacity(runs.len() * 4);
    for run in runs {
        words.extend([
            u32::try_from(run.start).unwrap_or(u32::MAX),
            u32::try_from(run.count).unwrap_or(u32::MAX),
            signed_word(run.by.0),
            signed_word(run.by.1),
        ]);
    }
    words
}

fn pack<'a>(
    delta: bool,
    placements: impl IntoIterator<Item = &'a NativeGeometryPlacement, IntoIter: ExactSizeIterator>,
    hit_regions: impl IntoIterator<Item = &'a NativeGeometryHitRegion, IntoIter: ExactSizeIterator>,
    (removed_placements, removed_hit_regions): (&[u64], &[(u64, u64)]),
    shifts: &[ShiftRun],
) -> BindingResult<NativeGeometryPacked> {
    let placements = placements.into_iter();
    let hit_regions = hit_regions.into_iter();
    let mut packed = NativeGeometryPacked {
        delta,
        placements: Vec::with_capacity(placements.len().saturating_mul(PLACEMENT_WORDS)),
        hit_regions: Vec::with_capacity(hit_regions.len().saturating_mul(HIT_REGION_WORDS)),
        masks: Vec::new(),
        removed_placements: Vec::with_capacity(removed_placements.len().saturating_mul(2)),
        removed_hit_regions: Vec::with_capacity(removed_hit_regions.len().saturating_mul(4)),
        shifts: pack_shifts(shifts),
        scroll_styles: Vec::new(),
        hit_region_parts: Vec::new(),
        pixel_boxes: Vec::new(),
    };
    for (index, placement) in placements.enumerate() {
        pack_placement(&mut packed.placements, placement);
        pack_scroll_style(&mut packed.scroll_styles, index, placement);
        pack_pixel_box(&mut packed.pixel_boxes, index, placement);
    }
    for (index, region) in hit_regions.enumerate() {
        pack_hit_region(&mut packed.hit_regions, &mut packed.masks, region)?;
        for part in region.parts.iter().flatten() {
            packed.hit_region_parts.push(u32::try_from(index).unwrap_or(u32::MAX));
            push_rect(&mut packed.hit_region_parts, Some(part));
        }
    }
    for native_node in removed_placements {
        packed.removed_placements.extend(id_words(*native_node));
    }
    for (target, owner) in removed_hit_regions {
        packed.removed_hit_regions.extend(id_words(*target));
        packed.removed_hit_regions.extend(id_words(*owner));
    }
    Ok(packed)
}

fn pack_placement(words: &mut Vec<u32>, placement: &NativeGeometryPlacement) {
    let anchor = placement.visible_child_anchor.as_ref();
    words.push(
        flag(0, placement.owner.is_some())
            | flag(1, placement.native_owner.is_some())
            | flag(2, placement.clipped_rect.is_some())
            | flag(3, placement.visible)
            | flag(4, placement.is_overlay)
            | flag(5, placement.backdrop)
            | flag(6, placement.modal_scope.is_some())
            | flag(7, anchor.is_some()),
    );
    push_id(words, Some(placement.node));
    push_id(words, Some(placement.generation));
    push_id(words, placement.owner);
    push_id(words, Some(placement.native_node));
    push_id(words, placement.native_owner);
    push_rect(words, Some(&placement.rect));
    push_rect(words, Some(&placement.content_rect));
    push_rect(words, placement.clipped_rect.as_ref());
    words.extend([
        placement.scroll_extent.width,
        placement.scroll_extent.height,
        placement.scroll_offset.columns,
        placement.scroll_offset.rows,
        signed_word(placement.z_index),
        placement.source_order,
    ]);
    push_target(words, placement.modal_scope.as_ref());
    push_target(words, anchor.map(|anchor| &anchor.child));
    words.extend([
        anchor.map_or(0, |anchor| anchor.intra_child_row),
        anchor.map_or(0, |anchor| anchor.viewport_row),
    ]);
}

fn pack_scroll_style(words: &mut Vec<u32>, index: usize, placement: &NativeGeometryPlacement) {
    let NativeGeometryPlacement { scroll_margin, scroll_padding, scroll_locked, .. } = placement;
    if scroll_margin.is_none() && scroll_padding.is_none() && scroll_locked.is_none() {
        return;
    }
    let locked = scroll_locked.unwrap_or_default();
    words.push(u32::try_from(index).unwrap_or(u32::MAX));
    words.push(flag(0, locked.columns) | flag(1, locked.rows));
    for sides in [scroll_margin, scroll_padding] {
        let sides = sides.unwrap_or_default();
        words.extend([sides.top, sides.right, sides.bottom, sides.left].map(signed_word));
    }
}

fn pack_pixel_box(words: &mut Vec<u32>, index: usize, placement: &NativeGeometryPlacement) {
    let Some(pixels) = placement.pixel_box else { return };
    words.extend([
        u32::try_from(index).unwrap_or(u32::MAX),
        signed_word(pixels.left),
        signed_word(pixels.top),
        pixels.width,
        pixels.height,
        pixels.cell_width,
        pixels.cell_height,
    ]);
}

fn pack_hit_region(
    words: &mut Vec<u32>,
    masks: &mut Vec<u8>,
    region: &NativeGeometryHitRegion,
) -> BindingResult<()> {
    let pointer_events_none = region.pointer_events == NativePointerEvents::None;
    let mask = region.rounded_mask.as_ref();
    words.push(
        flag(0, region.clip_rect.is_some())
            | flag(1, region.owner_span.is_some())
            | flag(2, region.visible)
            | flag(3, region.backdrop)
            | flag(4, region.modal_scope.is_some())
            | flag(5, pointer_events_none)
            | flag(6, region.disabled)
            | flag(7, mask.is_some()),
    );
    push_target(words, Some(&region.target));
    push_target(words, Some(&region.owner));
    push_rect(words, Some(&region.rect));
    push_rect(words, region.clip_rect.as_ref());
    push_rect(words, region.owner_span.as_ref());
    words.extend([region.scroll_offset.columns, region.scroll_offset.rows, region.paint_order]);
    push_target(words, region.modal_scope.as_ref());
    push_rect(words, mask.map(|mask| &mask.bounds));
    words.push(mask.map_or(0, |mask| mask.depth));
    push_shape_generation(words, mask.map(|mask| mask.shape_generation.as_str()))?;
    let mask_bytes = mask.map_or(&[][..], |mask| mask.data.as_slice());
    words.push(
        u32::try_from(mask_bytes.len())
            .map_err(|_| BindingError::internal("native hit region rounded mask is too large"))?,
    );
    masks.extend_from_slice(mask_bytes);
    Ok(())
}

fn flag(bit: u32, set: bool) -> u32 {
    u32::from(set) << bit
}

fn signed_word(value: i32) -> u32 {
    u32::from_ne_bytes(value.to_ne_bytes())
}

/// The low and the high word of `value`.
fn id_words(value: u64) -> [u32; 2] {
    let [b0, b1, b2, b3, b4, b5, b6, b7] = value.to_le_bytes();
    [u32::from_le_bytes([b0, b1, b2, b3]), u32::from_le_bytes([b4, b5, b6, b7])]
}

fn push_id(words: &mut Vec<u32>, value: Option<NativeId>) {
    words.extend(id_words(value.map_or(0, NativeId::get)));
}

/// A mask's shape generation is the one geometry identity that stays decimal text.
fn push_shape_generation(words: &mut Vec<u32>, value: Option<&str>) -> BindingResult<()> {
    let value = value.map_or(Ok(0), str::parse::<u64>).map_err(|cause| {
        BindingError::internal("native geometry identity is not an unsigned 64-bit integer")
            .with_source(&cause)
    })?;
    words.extend(id_words(value));
    Ok(())
}

fn push_target(words: &mut Vec<u32>, target: Option<&NativeGeometryTarget>) {
    push_id(words, target.map(|target| target.node));
    push_id(words, target.map(|target| target.generation));
    push_id(words, target.map(|target| target.native_node));
}

fn push_rect(words: &mut Vec<u32>, rect: Option<&NativeGeometryRect>) {
    words.extend(rect.map_or([0; 4], |rect| {
        [signed_word(rect.column), signed_word(rect.row), rect.width, rect.height]
    }));
}

/// Entries of `current` that differ from `baseline`, and the keys `baseline`
/// holds that `current` dropped. `None` when an entry has no key, when either
/// side repeats a key, or when applying the delta (drop removed keys, replace
/// changed ones in place, append new ones) would not reproduce the order of
/// `current`. A `unique_baseline` (its keys are known to be distinct) whose keys `current` repeats
/// in the same order is compared entry by entry, with no key indexed.
fn keyed_delta<'a, T: PartialEq, K: Eq + Hash + Ord>(
    baseline: &[T],
    current: &'a [T],
    key: impl Fn(&T) -> Option<K>,
    unique_baseline: bool,
) -> Option<(Vec<&'a T>, Vec<K>)> {
    if unique_baseline && baseline.len() == current.len() {
        let mut changed = Vec::new();
        let mut same_keys = true;
        for (old, item) in baseline.iter().zip(current) {
            if key(old)? != key(item)? {
                same_keys = false;
                break;
            }
            if old != item {
                changed.push(item);
            }
        }
        if same_keys {
            return Some((changed, Vec::new()));
        }
    }
    let mut previous = HashMap::with_capacity(baseline.len());
    for (position, item) in baseline.iter().enumerate() {
        if previous.insert(key(item)?, (position, item)).is_some() {
            return None;
        }
    }
    let mut kept = HashSet::with_capacity(current.len());
    let mut changed = Vec::new();
    let mut last_survivor: Option<usize> = None;
    let mut appended = false;
    for item in current {
        let item_key = key(item)?;
        if let Some((position, old)) = previous.get(&item_key) {
            // Survivors keep their baseline order and precede every new key.
            if appended || last_survivor.is_some_and(|last| last >= *position) {
                return None;
            }
            last_survivor = Some(*position);
            if *old != item {
                changed.push(item);
            }
        } else {
            appended = true;
            changed.push(item);
        }
        if !kept.insert(item_key) {
            return None;
        }
    }
    let mut removed: Vec<K> =
        previous.into_keys().filter(|item_key| !kept.contains(item_key)).collect();
    removed.sort_unstable();
    Some((changed, removed))
}

#[cfg(test)]
mod tests {
    use super::super::super::{
        NativeGeometryAxes, NativeGeometryMask, NativeGeometryPixelBox, NativeGeometryScroll,
        NativeGeometrySides, NativeGeometrySize, NativeGeometryVisibleChildAnchor,
        NativeGeometryWitness,
    };
    use super::*;

    type OwnedDelta = (Vec<(String, u8)>, Vec<String>);

    fn delta(baseline: &[(&str, u8)], current: &[(&str, u8)]) -> Option<OwnedDelta> {
        let own = |items: &[(&str, u8)]| -> Vec<(String, u8)> {
            items.iter().map(|(key, value)| ((*key).to_owned(), *value)).collect()
        };
        let current = own(current);
        let (changed, removed) =
            keyed_delta(&own(baseline), &current, |(key, _)| Some(key.clone()), false)?;
        Some((changed.into_iter().cloned().collect(), removed))
    }

    #[test]
    fn keeps_only_changed_new_and_removed_entries() {
        let (changed, removed) =
            delta(&[("a", 1), ("b", 2), ("c", 3)], &[("a", 1), ("c", 9), ("d", 4)]).expect("delta");
        assert_eq!(changed, [("c".to_owned(), 9), ("d".to_owned(), 4)]);
        assert_eq!(removed, ["b"]);
    }

    #[test]
    fn falls_back_to_a_snapshot_when_a_delta_cannot_reproduce_the_order_or_keys() {
        // Reordered survivors, an entry inserted before a survivor, and repeated keys.
        assert!(delta(&[("a", 1), ("b", 2)], &[("b", 2), ("a", 1)]).is_none());
        assert!(delta(&[("a", 1)], &[("n", 0), ("a", 1)]).is_none());
        assert!(delta(&[("a", 1), ("a", 2)], &[("a", 1)]).is_none());
        assert!(delta(&[("a", 1)], &[("a", 1), ("a", 1)]).is_none());
    }

    #[test]
    fn a_unique_baseline_compared_in_place_gives_the_indexed_delta() {
        let baseline = [("a".to_owned(), 1_u8), ("b".to_owned(), 2), ("c".to_owned(), 3)];
        let current = [("a".to_owned(), 1_u8), ("b".to_owned(), 7), ("c".to_owned(), 9)];
        let key = |(key, _): &(String, u8)| Some(key.clone());
        assert_eq!(
            keyed_delta(&baseline, &current, key, true),
            keyed_delta(&baseline, &current, key, false)
        );
        let moved = [("a".to_owned(), 1_u8), ("c".to_owned(), 3), ("b".to_owned(), 2)];
        assert_eq!(keyed_delta(&baseline, &moved, key, true), None);
    }

    fn target(native: u64) -> NativeGeometryTarget {
        NativeGeometryTarget {
            node: NativeId(native + 1000),
            generation: NativeId(3),
            native_node: NativeId(native),
        }
    }

    fn rect(column: i32, row: i32) -> NativeGeometryRect {
        NativeGeometryRect { column, row, width: 7, height: 9 }
    }

    fn placement(native: u64, row: i32) -> NativeGeometryPlacement {
        NativeGeometryPlacement {
            node: NativeId(native + 1000),
            generation: NativeId(3),
            owner: None,
            native_node: NativeId(native),
            native_owner: None,
            rect: rect(1, row),
            content_rect: rect(2, row),
            clipped_rect: None,
            scroll_extent: NativeGeometrySize { width: 0, height: 0 },
            scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
            visible: false,
            is_overlay: false,
            z_index: 0,
            source_order: 0,
            backdrop: false,
            modal_scope: None,
            visible_child_anchor: None,
            scroll_margin: None,
            scroll_padding: None,
            scroll_locked: None,
            pixel_box: None,
        }
    }

    fn hit_region(native: u64, owner: u64) -> NativeGeometryHitRegion {
        NativeGeometryHitRegion {
            target: target(native),
            owner: target(owner),
            rect: rect(1, 1),
            clip_rect: None,
            owner_span: None,
            parts: None,
            scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
            visible: false,
            paint_order: 0,
            backdrop: false,
            modal_scope: None,
            pointer_events: NativePointerEvents::Auto,
            disabled: false,
            rounded_mask: None,
        }
    }

    fn geometry(
        placements: Vec<NativeGeometryPlacement>,
        hit_regions: Vec<NativeGeometryHitRegion>,
    ) -> NativeInteractionGeometry {
        NativeInteractionGeometry {
            geometry_hash: String::from("1"),
            witness: NativeGeometryWitness {
                transaction: String::from("1"),
                session_generation: String::from("1"),
                scene_revision: String::from("1"),
                root_epoch: String::from("1"),
                columns: 80,
                rows: 24,
            },
            active_conditions: Vec::new(),
            placements: placements.into(),
            hit_regions: hit_regions.into(),
            packed: None,
        }
    }

    #[test]
    fn a_placement_record_holds_every_field_at_its_documented_word() {
        let full = NativeGeometryPlacement {
            node: NativeId(u64::MAX),
            owner: Some(NativeId(5)),
            native_owner: Some(NativeId(6)),
            rect: rect(-4, -2),
            clipped_rect: Some(rect(0, -1)),
            scroll_extent: NativeGeometrySize { width: 11, height: 12 },
            scroll_offset: NativeGeometryScroll { columns: 13, rows: 14 },
            visible: true,
            is_overlay: true,
            z_index: -3,
            source_order: 15,
            backdrop: true,
            modal_scope: Some(target(8)),
            visible_child_anchor: Some(NativeGeometryVisibleChildAnchor {
                child: target(9),
                intra_child_row: 16,
                viewport_row: 17,
            }),
            scroll_margin: Some(NativeGeometrySides { top: 1, right: 2, bottom: 3, left: -4 }),
            scroll_padding: None,
            scroll_locked: Some(NativeGeometryAxes { columns: false, rows: true }),
            pixel_box: Some(NativeGeometryPixelBox {
                left: 2,
                top: -3,
                width: 23,
                height: 22,
                cell_width: 10,
                cell_height: 24,
            }),
            ..placement(7, 20)
        };
        let packed = geometry(vec![placement(1, 0), full], Vec::new())
            .packed_snapshot()
            .expect("packed snapshot");
        assert_eq!(packed.scroll_styles, [1, 2, 1, 2, 3, u32::MAX - 3, 0, 0, 0, 0]);
        assert_eq!(packed.pixel_boxes, [1, 2, u32::MAX - 2, 23, 22, 10, 24]);
        assert!(!packed.delta);
        #[rustfmt::skip]
        let expected = [
            0xff,
            u32::MAX, u32::MAX, 3, 0, 5, 0, 7, 0, 6, 0,
            0xffff_fffc, 0xffff_fffe, 7, 9,
            2, 20, 7, 9,
            0, 0xffff_ffff, 7, 9,
            11, 12, 13, 14, 0xffff_fffd, 15,
            1008, 0, 3, 0, 8, 0,
            1009, 0, 3, 0, 9, 0,
            16, 17,
        ];
        assert_eq!(packed.placements.len(), 2 * PLACEMENT_WORDS);
        assert_eq!(packed.placements[PLACEMENT_WORDS..], expected);
        // Absent optional fields are zero with their flags clear.
        assert_eq!(packed.placements[0], 0);
        assert_eq!(packed.placements[5..7], [0, 0]);
        assert_eq!(packed.placements[19..23], [0; 4]);
        assert_eq!(packed.placements[29..PLACEMENT_WORDS], [0; 14]);
    }

    #[test]
    fn a_hit_region_record_holds_every_field_and_its_mask_bytes_in_order() {
        let masked = |native: u64, data: Vec<u8>| NativeGeometryHitRegion {
            clip_rect: Some(rect(3, 4)),
            owner_span: Some(rect(-5, 6)),
            parts: None,
            scroll_offset: NativeGeometryScroll { columns: 10, rows: 11 },
            visible: true,
            paint_order: 12,
            backdrop: true,
            modal_scope: Some(target(8)),
            pointer_events: NativePointerEvents::None,
            disabled: true,
            rounded_mask: Some(NativeGeometryMask {
                bounds: rect(3, 4),
                depth: 2,
                shape_generation: (1_u64 << 32).to_string(),
                data,
            }),
            ..hit_region(native, 2)
        };
        let packed =
            geometry(Vec::new(), vec![masked(1, vec![1, 2]), hit_region(4, 2), masked(5, vec![3])])
                .packed_snapshot()
                .expect("packed snapshot");
        #[rustfmt::skip]
        let expected = [
            0xff,
            1001, 0, 3, 0, 1, 0,
            1002, 0, 3, 0, 2, 0,
            1, 1, 7, 9,
            3, 4, 7, 9,
            0xffff_fffb, 6, 7, 9,
            10, 11, 12,
            1008, 0, 3, 0, 8, 0,
            3, 4, 7, 9,
            2, 0, 1, 2,
        ];
        assert_eq!(packed.hit_regions.len(), 3 * HIT_REGION_WORDS);
        assert_eq!(packed.hit_regions[..HIT_REGION_WORDS], expected);
        assert_eq!(packed.hit_regions[HIT_REGION_WORDS], 0);
        assert_eq!(packed.hit_regions[HIT_REGION_WORDS + 17..2 * HIT_REGION_WORDS], [0; 25]);
        assert_eq!(packed.masks, [1, 2, 3]);
    }

    #[test]
    fn a_delta_packs_only_changed_entries_and_the_removed_keys() {
        let baseline = geometry(
            vec![placement(1, 0), placement(2, 4), placement(3, 8)],
            vec![hit_region(1, 1), hit_region(2, 1), hit_region(3, 1)],
        );
        let current = geometry(
            vec![placement(1, 0), placement(3, 6), placement(1 << 40, 9)],
            vec![hit_region(1, 1), hit_region(3, 1)],
        );
        let packed =
            current.packed_delta_from(&baseline).expect("packed delta").expect("keyed delta");
        assert!(packed.delta);
        let moved = geometry(vec![placement(3, 6), placement(1 << 40, 9)], Vec::new())
            .packed_snapshot()
            .expect("packed snapshot");
        assert_eq!(packed.placements, moved.placements);
        assert_eq!(packed.hit_regions, [] as [u32; 0]);
        assert_eq!(packed.removed_placements, [2, 0]);
        assert_eq!(packed.removed_hit_regions, [2, 0, 1, 0]);
        assert_eq!(packed.placements[PLACEMENT_WORDS + 7..PLACEMENT_WORDS + 9], [0, 1 << 8]);
    }

    #[test]
    fn placements_that_moved_whole_are_sent_as_shift_runs_and_hidden_region_moves_not_at_all() {
        let rows = |shift: i32| -> NativeInteractionGeometry {
            geometry(
                (1..=40)
                    .map(|native| placement(native, i32::try_from(native).unwrap() + shift))
                    .collect(),
                (1..=40)
                    .map(|native| NativeGeometryHitRegion {
                        rect: rect(1, i32::try_from(native).unwrap() + shift),
                        // The fifth region can be hit before and after.
                        visible: native == 5,
                        ..hit_region(native, 99)
                    })
                    .collect(),
            )
        };
        let mut current = rows(-1);
        // One placement changed otherwise, one did not change at all: both stay whole entries.
        current.placements[20].visible = true;
        current.placements[21] = rows(0).placements[21];
        // The ninth region became visible, so its position is sent with it.
        current.hit_regions[8].visible = true;
        let packed = current.packed_delta_from(&rows(0)).expect("packed delta").expect("delta");
        assert_eq!(packed.placements.len(), PLACEMENT_WORDS);
        // The visible fifth and the ninth region are sent; the 38 hidden ones that only moved
        // are not.
        assert_eq!(packed.hit_regions.len(), 2 * HIT_REGION_WORDS);
        let minus_one = u32::MAX;
        assert_eq!(packed.shifts, [0, 20, 0, minus_one, 22, 18, 0, minus_one]);
    }

    #[test]
    fn a_repeated_key_or_an_unpackable_mask_is_not_a_delta() {
        let baseline = geometry(vec![placement(1, 0)], Vec::new());
        let repeated = geometry(vec![placement(1, 0), placement(1, 0)], Vec::new());
        assert_eq!(repeated.packed_delta_from(&baseline).expect("packed delta"), None);
        let mut unnumbered = hit_region(1, 1);
        unnumbered.rounded_mask = Some(NativeGeometryMask {
            bounds: rect(0, 0),
            depth: 1,
            shape_generation: String::from("x"),
            data: Vec::new(),
        });
        geometry(Vec::new(), vec![unnumbered]).packed_snapshot().unwrap_err();
    }
}
