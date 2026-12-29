//! Changing part of a resident image in place instead of uploading its replacement.
//!
//! Resource identities are content addresses, so text that changes by a word is a new resource
//! of the same size as the one it replaces. When the terminal proves it edits an uploaded
//! image's pixels (`a=f`), the new resource takes over the retiring one's terminal image and
//! only the rectangles that differ are transmitted.

use std::collections::{BTreeMap, BTreeSet};

use super::{
    KittyFrameBridge, KittyFramePlanError, KittyFramePlanErrorKind, KittyFrameResource,
    TerminalImageResidency, TransferLimits,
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
pub(super) struct Region {
    pub(super) x: u32,
    pub(super) y: u32,
    pub(super) width: u32,
    pub(super) height: u32,
}

/// A new resource that takes over the terminal image of a retiring one.
pub(super) struct PlannedEdit {
    pub(super) old: TerminalImageResidency,
    pub(super) regions: Vec<Region>,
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
    /// The held resources that `wanted` no longer names.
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
        desired: &BTreeMap<(u64, u64), &KittyFrameResource>,
    ) -> BTreeSet<(u64, u64)> {
        self.plan_frame_edits(desired).into_keys().collect()
    }

    /// Pair each new resource with the retiring resource of the same size it differs least from.
    pub(super) fn plan_frame_edits(
        &self,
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
        let mut pairs = Vec::new();
        let mut comparisons = 0;
        'fresh: for (key, resource) in fresh {
            for (old_key, image, old) in &retiring {
                let dimensions = image.dimensions();
                if dimensions.width != resource.width || dimensions.height != resource.height {
                    continue;
                }
                if comparisons == MAX_COMPARISONS {
                    break 'fresh;
                }
                comparisons += 1;
                if let Some(regions) = changed_regions(old, &resource.rgba, resource.width) {
                    let cost =
                        regions.iter().map(|region| region.width * region.height).sum::<u32>();
                    pairs.push((cost, *key, *old_key, PlannedEdit { old: *image, regions }));
                }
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
    pub(super) fn frame_edit_transfers(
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
