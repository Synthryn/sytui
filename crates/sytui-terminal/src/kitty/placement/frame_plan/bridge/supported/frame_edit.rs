//! Changing part of a resident image in place instead of uploading its replacement.
//!
//! Resource identities are content addresses, so text that changes by a word is a new resource
//! of the same size as the one it replaces. When the terminal proves it edits an uploaded
//! image's pixels (`a=f`), the new resource takes over the retiring one's terminal image and
//! only the rectangles that differ are transmitted.

use std::collections::{BTreeMap, BTreeSet};

use super::{
    KittyFrameBridge, KittyFramePlan, KittyFramePlanError, KittyFramePlanErrorKind,
    KittyFrameResource, TerminalImageResidency, TransferLimits, resource_identity,
};
use crate::{
    GraphicsEncoding, GraphicsResourceKey, KittyFormat, KittyProbeCapabilities, KittyTransferFrame,
    KittyTransferPayload, TerminalImageResidencyKey,
};

/// Images smaller than this upload whole: an edit saves too little to be worth finding.
const MIN_EDIT_IMAGE_BYTES: usize = 4 * 1024;
/// Rows left unchanged between two changed rows that still share one rectangle.
const MERGE_ROW_GAP: u32 = 3;
/// More rectangles than this become their bounding box: each costs a command of its own.
const MAX_REGIONS: usize = 8;
/// Pairs of new and retiring images compared per frame; beyond this the rest upload whole.
const MAX_COMPARISONS: usize = 256;
/// Retiring images a new one is compared with to tell what changed in it.
const MAX_REPLACED_CANDIDATES: usize = 16;

/// Resources that leave the frame, by pixel width and height.
pub(in super::super) type RetiringResources = BTreeMap<(u32, u32), Vec<GraphicsResourceKey>>;

/// A pixel rectangle of an image.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in super::super) struct Region {
    pub(in super::super) x: u32,
    pub(in super::super) y: u32,
    pub(in super::super) width: u32,
    pub(in super::super) height: u32,
}

impl Region {
    const fn pixels(self) -> u32 {
        self.width * self.height
    }
}

/// A new resource that takes over the terminal image of a retiring one.
pub(in super::super) struct PlannedEdit {
    pub(in super::super) old: TerminalImageResidency,
    pub(in super::super) regions: Vec<Region>,
}

impl PlannedEdit {
    pub(in super::super) fn pixels(&self) -> u32 {
        self.regions.iter().map(|region| region.pixels()).sum()
    }
}

/// A column and row of the screen.
pub(in super::super) type ScreenCell = (i64, i64);

/// The cell in which each resource of `plan` is first seen.
pub(in super::super) fn first_cells(plan: &KittyFramePlan) -> BTreeMap<(u64, u64), ScreenCell> {
    let cell = (i64::from(plan.geometry.cell_width), i64::from(plan.geometry.cell_height));
    let mut cells = BTreeMap::new();
    for placement in &plan.placements {
        let Some(visible) = placement.visible_destination else { continue };
        cells.entry((placement.resource_id, placement.resource_generation)).or_insert((
            i64::from(visible.x).div_euclid(cell.0),
            i64::from(visible.y).div_euclid(cell.1),
        ));
    }
    cells
}

/// The rectangles in which `new` differs from `old`, two same-sized RGBA images `width` pixels
/// wide: none when they are the same (content addresses differ for pixels that do, such as text
/// a clip hides), and never more than the whole image, so an edit sends no more than an upload
/// would. `None` only when the sizes overflow.
pub(super) fn changed_regions(old: &[u8], new: &[u8], width: u32) -> Option<Vec<Region>> {
    let row_bytes = usize::try_from(width).ok()?.checked_mul(4)?;
    let mut bands: Vec<(u32, u32, u32, u32)> = Vec::new();
    for (row, (before, after)) in
        (0_u32..).zip(old.chunks_exact(row_bytes).zip(new.chunks_exact(row_bytes)))
    {
        if before == after {
            continue;
        }
        let (before, after) = (before.as_chunks::<4>().0, after.as_chunks::<4>().0);
        let first = u32::try_from(before.iter().zip(after).position(|(a, b)| a != b)?).ok()?;
        let last = width
            - 1
            - u32::try_from(before.iter().zip(after).rev().position(|(a, b)| a != b)?).ok()?;
        match bands.last_mut() {
            Some(band) if row - band.3 <= MERGE_ROW_GAP + 1 => {
                band.0 = band.0.min(first);
                band.2 = band.2.max(last);
                band.3 = row;
            }
            _ => bands.push((first, row, last, row)),
        }
    }
    if bands.len() > MAX_REGIONS {
        let (left, right) = bands
            .iter()
            .fold((u32::MAX, 0), |(left, right), band| (left.min(band.0), right.max(band.2)));
        let (top, bottom) = (bands.first()?.1, bands.last()?.3);
        bands = vec![(left, top, right, bottom)];
    }
    let regions = bands
        .into_iter()
        .map(|(left, top, right, bottom)| Region {
            x: left,
            y: top,
            width: right - left + 1,
            height: bottom - top + 1,
        })
        .collect::<Vec<_>>();
    Some(regions)
}

/// The rows of `region` in `rgba`, an image `width` pixels wide, packed one after another.
fn region_pixels(rgba: &[u8], width: u32, region: Region) -> Option<Vec<u8>> {
    let stride = usize::try_from(width).ok()? * 4;
    let left = usize::try_from(region.x).ok()? * 4;
    let span = usize::try_from(region.width).ok()? * 4;
    let top = usize::try_from(region.y).ok()?;
    let rows = usize::try_from(region.height).ok()?;
    let mut packed = Vec::with_capacity(span * rows);
    for row in top..top + rows {
        let start = row * stride + left;
        packed.extend_from_slice(rgba.get(start..start + span)?);
    }
    Some(packed)
}

impl KittyFrameBridge {
    /// The held resources that `wanted` does not name.
    pub(in super::super) fn retiring_resources(
        &self,
        wanted: &BTreeSet<(u64, u64)>,
    ) -> RetiringResources {
        let mut retiring = RetiringResources::new();
        for (key, resource) in &self.resource_keys {
            if !wanted.contains(key) {
                let size = resource.dimensions();
                retiring.entry((size.width, size.height)).or_default().push(*resource);
            }
        }
        retiring
    }

    /// Take from `retiring` the resource of the same size that `resource` differs least from, and
    /// return the bytes of the pixels that changed; `None` when it replaces none.
    pub(in super::super) fn take_replaced(
        &self,
        resource: &KittyFrameResource,
        retiring: &mut RetiringResources,
    ) -> Option<usize> {
        let candidates = retiring.get_mut(&(resource.width, resource.height))?;
        let (bytes, at) = candidates
            .iter()
            .take(MAX_REPLACED_CANDIDATES)
            .enumerate()
            .filter_map(|(at, old)| {
                let old = self.resources.bytes(*old).ok()?;
                let regions = changed_regions(old, &resource.rgba, resource.width)?;
                let bytes = regions
                    .iter()
                    .map(|region| region.width as usize * region.height as usize * 4)
                    .sum::<usize>();
                Some((bytes, at))
            })
            .min()?;
        candidates.swap_remove(at);
        Some(bytes)
    }

    /// The new resources of `desired` a frame edits in place instead of uploading whole.
    pub(in super::super) fn edited_resources(
        &self,
        plan: &KittyFramePlan,
        desired: &BTreeMap<(u64, u64), &KittyFrameResource>,
    ) -> BTreeSet<(u64, u64)> {
        self.plan_frame_edits(plan, desired).into_keys().collect()
    }

    /// The held resources by the cell they are seen in, or are to be seen in once their frame is.
    pub(in super::super) fn held_by_cell(&self) -> BTreeMap<ScreenCell, Vec<(u64, u64)>> {
        let keys = self
            .resource_keys
            .iter()
            .map(|(key, resource)| (resource_identity(*resource), *key))
            .collect::<BTreeMap<_, _>>();
        let mut held = BTreeMap::<ScreenCell, Vec<(u64, u64)>>::new();
        for (key, cell) in self.progress.awaited_cells() {
            held.entry(cell).or_default().push(key);
        }
        for (id, token) in &self.placement_tokens {
            let key = keys.get(&resource_identity(token.image().resource()));
            if let Some((key, shown)) = key.zip(self.placement_geometry.get(id)) {
                let cell = (i64::from(shown.footprint.x), i64::from(shown.footprint.y));
                held.entry(cell).or_default().push(*key);
            }
        }
        held
    }

    /// Pair each new resource with the retiring resource of the same size it differs least from.
    /// What stood in the same place comes first, and is taken unseen by the others when little of
    /// it changed.
    pub(in super::super) fn plan_frame_edits(
        &self,
        plan: &KittyFramePlan,
        desired: &BTreeMap<(u64, u64), &KittyFrameResource>,
    ) -> BTreeMap<(u64, u64), PlannedEdit> {
        let fresh = desired
            .iter()
            .filter(|(key, resource)| {
                !self.resource_keys.contains_key(key)
                    && !self.keeps(**key)
                    && resource.rgba.len() >= MIN_EDIT_IMAGE_BYTES
            })
            .collect::<Vec<_>>();
        if fresh.is_empty() {
            return BTreeMap::new();
        }
        let retiring = self
            .resource_keys
            .iter()
            .filter(|(key, _)| !desired.contains_key(key))
            .filter(|(_, resource)| resource.format() == GraphicsEncoding::RawRgba)
            .filter_map(|(key, resource)| {
                let image = self
                    .images
                    .lookup(TerminalImageResidencyKey::new(*resource, KittyFormat::Rgba))
                    .ok()?;
                let bytes = self.resources.bytes(*resource).ok()?;
                image.is_confirmed().then_some((*key, image, bytes))
            })
            .collect::<Vec<_>>();
        if retiring.is_empty() {
            return BTreeMap::new();
        }
        let cells = first_cells(plan);
        let held = self.held_by_cell();
        let pair = |key: (u64, u64), resource: &KittyFrameResource, at: usize| {
            let (old_key, image, old) = retiring.get(at)?;
            let dimensions = image.dimensions();
            if dimensions.width != resource.width || dimensions.height != resource.height {
                return None;
            }
            let regions = changed_regions(old, &resource.rgba, resource.width)?;
            let edit = PlannedEdit { old: *image, regions };
            Some((edit.pixels(), key, *old_key, edit))
        };
        let mut pairs = Vec::new();
        let mut comparisons = 0;
        'fresh: for (key, resource) in fresh {
            let in_place = cells.get(key).and_then(|cell| held.get(cell)).into_iter().flatten();
            let in_place = in_place
                .filter_map(|old| retiring.binary_search_by_key(old, |(key, _, _)| *key).ok())
                .filter_map(|at| pair(*key, resource, at))
                .min_by_key(|(cost, _, old_key, _)| (*cost, *old_key));
            if let Some(found) = in_place {
                let slight = found.0 <= resource.width * resource.height / 4;
                pairs.push(found);
                if slight {
                    continue;
                }
            }
            for (at, (_, image, _)) in retiring.iter().enumerate() {
                let dimensions = image.dimensions();
                if dimensions.width != resource.width || dimensions.height != resource.height {
                    continue;
                }
                if comparisons == MAX_COMPARISONS {
                    break 'fresh;
                }
                comparisons += 1;
                pairs.extend(pair(*key, resource, at));
            }
        }
        pairs.sort_by_key(|(cost, key, old_key, _)| (*cost, *key, *old_key));
        let mut taken = BTreeSet::new();
        let mut edits = BTreeMap::new();
        for (_, key, old_key, edit) in pairs {
            if !edits.contains_key(&key) && taken.insert(old_key) {
                edits.insert(key, edit);
            }
        }
        edits
    }

    /// The transfers that write each of `regions` of `resource` into terminal image `image`.
    pub(in super::super) fn frame_edit_transfers(
        &self,
        resource: &KittyFrameResource,
        image: TerminalImageResidency,
        regions: &[Region],
        graphics: &KittyProbeCapabilities,
    ) -> Result<Vec<KittyTransferFrame>, KittyFramePlanError> {
        regions
            .iter()
            .map(|region| {
                let pixels =
                    region_pixels(&resource.rgba, resource.width, *region).ok_or_else(|| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::InvalidInput,
                            "Kitty frame edit region lies outside its resource".to_owned(),
                        )
                    })?;
                let payload = KittyTransferPayload::rgba(
                    region.width,
                    region.height,
                    self.image_color_space.encode(&pixels),
                )
                .and_then(|payload| payload.choose_compression(&graphics.encoding))
                .map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Framing, error.to_string())
                })?;
                KittyTransferFrame::frame_edit(
                    &payload,
                    TransferLimits::default_for(crate::TransferMedia::Chunked),
                    image.image_id(),
                    (region.x, region.y),
                )
                .map_err(KittyFramePlanError::from)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIDTH: usize = 16;

    fn paint(image: &mut [u8], row: usize, from: usize, to: usize) {
        for column in from..to {
            image[(row * WIDTH + column) * 4] = 255;
        }
    }

    fn region(x: u32, y: u32, width: u32, height: u32) -> Region {
        Region { x, y, width, height }
    }

    #[test]
    fn adjacent_changed_rows_share_one_rectangle() {
        let blank = vec![0_u8; WIDTH * 4 * 12];
        let mut touched = blank.clone();
        paint(&mut touched, 2, 3, 5);
        paint(&mut touched, 3, 6, 8);
        assert_eq!(changed_regions(&blank, &touched, 16), Some(vec![region(3, 2, 5, 2)]));
    }

    #[test]
    fn rows_far_apart_stay_separate_rectangles() {
        let blank = vec![0_u8; WIDTH * 4 * 12];
        let mut apart = blank.clone();
        paint(&mut apart, 0, 1, 2);
        paint(&mut apart, 10, 9, 10);
        assert_eq!(
            changed_regions(&blank, &apart, 16),
            Some(vec![region(1, 0, 1, 1), region(9, 10, 1, 1)])
        );
    }

    #[test]
    fn many_rectangles_become_their_bounding_box() {
        let blank = vec![0_u8; WIDTH * 4 * 64];
        let mut speckled = blank.clone();
        for row in (0..64).step_by(6) {
            paint(&mut speckled, row, row % 5, row % 5 + 1);
        }
        let regions = changed_regions(&blank, &speckled, 16).expect("a small edit");
        assert_eq!(regions, vec![region(0, 0, 5, 61)]);
    }

    #[test]
    fn identical_images_have_nothing_to_edit_and_a_changed_one_never_more_than_itself() {
        let blank = vec![0_u8; WIDTH * 4 * 12];
        assert_eq!(changed_regions(&blank, &blank, 16), Some(Vec::new()));
        let mut all = blank.clone();
        for row in 0..12 {
            paint(&mut all, row, 0, 16);
        }
        assert_eq!(changed_regions(&blank, &all, 16), Some(vec![region(0, 0, 16, 12)]));
    }

    #[test]
    fn a_region_packs_its_rows() {
        let mut image = vec![0_u8; WIDTH * 4 * 4];
        paint(&mut image, 1, 2, 4);
        paint(&mut image, 2, 3, 5);
        let packed = region_pixels(&image, 16, region(2, 1, 3, 2)).expect("inside");
        assert_eq!(packed.len(), 3 * 2 * 4);
        let reds = packed.as_chunks::<4>().0.iter().map(|pixel| pixel[0]).collect::<Vec<_>>();
        assert_eq!(reds, [255, 255, 0, 0, 255, 255]);
        assert_eq!(region_pixels(&image, 16, region(15, 3, 2, 1)), None);
    }

    #[test]
    fn applying_the_regions_to_the_old_image_leaves_no_stale_pixels() {
        let mut old = vec![0_u8; WIDTH * 4 * 40];
        let mut new = old.clone();
        paint(&mut old, 3, 1, 9);
        paint(&mut old, 30, 2, 14);
        paint(&mut new, 5, 4, 12);
        paint(&mut new, 30, 0, 3);
        let mut edited = old.clone();
        for region in changed_regions(&old, &new, 16).expect("a small edit") {
            let packed = region_pixels(&new, 16, region).expect("inside");
            for (row, line) in packed.chunks_exact(region.width as usize * 4).enumerate() {
                let start = ((region.y as usize + row) * WIDTH + region.x as usize) * 4;
                edited[start..start + line.len()].copy_from_slice(line);
            }
        }
        assert_eq!(edited, new);
    }
}
