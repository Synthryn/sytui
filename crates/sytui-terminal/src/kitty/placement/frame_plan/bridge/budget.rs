//! Chooses which images one frame may upload and which resident images stay in the terminal.

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

use super::super::model::{
    KittyFramePlacement, KittyFramePlan, MAX_FRAME_TRANSFER_BYTES, is_uniform, transfer_estimate,
};
use super::KittyFrameBridge;
use sytui_protocol::ClipRect;

const MAX_FRAME_UPLOAD_BYTES: usize = crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES;
/// Pixels that go through a temporary file are neither compressed nor sent over the terminal
/// link, so a whole window of changed surfaces lands in one frame instead of flashing to cells.
const MAX_FRAME_FILE_UPLOAD_BYTES: usize = 8 * MAX_FRAME_UPLOAD_BYTES;
/// Decoded image bytes the terminal may hold for one bridge: the resource ledger's ceiling, far
/// under the storage quota Kitty-protocol terminals grant (320 MiB), and room for a full
/// retina-size window of layered rounded surfaces.
const MAX_RESIDENT_BYTES: usize = 64 * 1024 * 1024;
pub(super) const MAX_FRAME_ENCODED_UPLOAD_BYTES: usize = 8 * 1024 * 1024;

/// Admission bounds decoded work as well as terminal memory. Every valid
/// resource fits one upload frame, so deferred resources can make progress.
#[derive(Clone, Debug)]
pub(in crate::kitty::placement::frame_plan) struct KittyResourceBudget {
    last_used: BTreeMap<(u64, u64), u64>,
    clock: u64,
    /// Decoded image bytes the terminal may hold.
    pub(in crate::kitty::placement::frame_plan) quota: usize,
    /// Set while the terminal is behind with its answers: no image is admitted that it lacks.
    uploads_held: bool,
    file_uploads: bool,
}

impl KittyResourceBudget {
    /// An empty record under the same quota, holding nothing back.
    pub(super) fn cleared(&self) -> Self {
        Self { quota: self.quota, file_uploads: self.file_uploads, ..Self::default() }
    }
}

impl Default for KittyResourceBudget {
    fn default() -> Self {
        Self {
            last_used: BTreeMap::new(),
            clock: 0,
            quota: MAX_RESIDENT_BYTES,
            uploads_held: false,
            file_uploads: false,
        }
    }
}

impl KittyFrameBridge {
    /// Say whether uploads go through temporary files, which widens the per-frame budget.
    pub fn set_file_uploads(&mut self, file_uploads: bool) {
        self.resource_budget.file_uploads = file_uploads;
    }

    /// Hold back or resume image uploads. While held, frames keep showing resident images and
    /// leave every other surface to cells.
    pub fn hold_uploads(&mut self, held: bool) {
        self.resource_budget.uploads_held = held;
    }

    /// Whether image uploads are held back.
    #[must_use]
    pub const fn uploads_held(&self) -> bool {
        self.resource_budget.uploads_held
    }

    /// Choose the resources this frame uploads or keeps resident under the
    /// byte and residency budgets, without recording the choice.
    pub(in crate::kitty::placement::frame_plan) fn select_frame_resources(
        &self,
        plan: &KittyFramePlan,
    ) -> BTreeSet<(u64, u64)> {
        let resident = plan.resident_resource_keys();
        let visible = visible_resource_keys(plan);
        let mut resources = plan
            .resources
            .iter()
            .filter(|resource| resident.contains(&(resource.id, resource.generation)))
            .collect::<Vec<_>>();
        // Visible images precede overscan. Among the visible, a new flat image comes first: a
        // scrim is cheap once tiled, and leaving it to cells takes every image under it along.
        // Then the smaller come first: a frame over the quota then keeps the most surfaces, and
        // the ones left to cells are the large plain backgrounds rather than the text and
        // controls drawn on them. Within overscan, keep the most recently used images and evict
        // the least recently used first.
        resources.sort_by_cached_key(|resource| {
            let key = (resource.id, resource.generation);
            let is_visible = visible.contains(&key);
            let new_flat = is_visible
                && !self.resource_keys.contains_key(&key)
                && !self.keeps(key)
                && is_uniform(&resource.rgba);
            (
                !is_visible,
                !new_flat,
                if is_visible { resource.rgba.len() } else { 0 },
                Reverse(self.resource_budget.last_used.get(&key).copied().unwrap_or(u64::MAX)),
                key,
            )
        });
        let upload_budget = if self.resource_budget.file_uploads {
            MAX_FRAME_FILE_UPLOAD_BYTES
        } else {
            MAX_FRAME_UPLOAD_BYTES
        };
        let mut upload_bytes = 0;
        let mut transfer_left = MAX_FRAME_TRANSFER_BYTES;
        let mut sent_new = false;
        let mut retiring = self.retiring_resources(&resident);
        let mut resident_bytes = 0;
        let mut admitted = BTreeSet::new();
        for resource in resources {
            let key = (resource.id, resource.generation);
            let upload = if self.resource_keys.contains_key(&key) || self.keeps(key) {
                0
            } else {
                resource.rgba.len()
            };
            let costs_link = upload > 0 && !self.resource_budget.file_uploads;
            // A changed surface never waits for the link: cells would replace it meanwhile, for
            // good if it changes in every frame. What changed in it still counts.
            let changed = if costs_link && visible.contains(&key) {
                self.take_replaced(resource, &mut retiring)
            } else {
                None
            };
            let transfer = match changed {
                Some(bytes) => transfer_estimate(resource, bytes).min(bytes),
                None if costs_link => transfer_estimate(resource, transfer_left),
                None => 0,
            };
            // The first new image always goes, so one above the limit makes progress.
            let waits = changed.is_none() && sent_new && transfer > transfer_left;
            if (upload > 0 && self.resource_budget.uploads_held)
                || upload > upload_budget.saturating_sub(upload_bytes)
                || waits
                || resource.rgba.len() > self.resource_budget.quota.saturating_sub(resident_bytes)
                || admitted.len() >= self.images.limits().max_residencies
            {
                continue;
            }
            upload_bytes += upload;
            transfer_left = transfer_left.saturating_sub(transfer);
            sent_new |= costs_link && changed.is_none();
            resident_bytes += resource.rgba.len();
            admitted.insert(key);
        }
        admitted
    }

    pub(super) fn admit_frame_resources(&mut self, plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
        let visible = visible_resource_keys(plan);
        let admitted = self.select_frame_resources(plan);
        self.resource_budget.clock = self.resource_budget.clock.saturating_add(1);
        for key in &admitted {
            if visible.contains(key) || !self.resource_budget.last_used.contains_key(key) {
                self.resource_budget.last_used.insert(*key, self.resource_budget.clock);
            }
        }
        self.resource_budget.last_used.retain(|key, _| admitted.contains(key));
        admitted
    }

    /// Source orders of the surfaces this frame leaves to the engine to paint with cells.
    ///
    /// The answer is what `Self::admit_frame_resources` would decide for
    /// `plan` now; asking records nothing, so a cell layer can be composed to
    /// cover the deferred surfaces before the frame is prepared.
    #[must_use]
    pub fn deferred_source_orders(&self, plan: &KittyFramePlan) -> BTreeSet<u64> {
        deferred_orders(plan, &self.select_frame_resources(plan))
    }

    /// How many visible placements wait for their image. A surface split into bands is one
    /// source order but several placements, so this is the measure of upload progress.
    #[must_use]
    pub fn deferred_placement_count(&self, plan: &KittyFramePlan) -> usize {
        let admitted = self.select_frame_resources(plan);
        unadmitted(plan, &admitted).count()
    }
}

fn unadmitted<'a>(
    plan: &'a KittyFramePlan,
    admitted: &'a BTreeSet<(u64, u64)>,
) -> impl Iterator<Item = &'a KittyFramePlacement> {
    plan.placements.iter().filter(|placement| placement.visible_destination.is_some()).filter(
        |placement| !admitted.contains(&(placement.resource_id, placement.resource_generation)),
    )
}

/// The source orders of the surfaces drawn by cells: those with a visible placement whose image
/// `admitted` leaves out, and every surface under one of them that shares a cell with it. Images
/// cover cell backgrounds and text, so a scrim in cells would dim nothing an image shows, and a
/// popover in cells would vanish behind the card below it.
///
/// A surface goes whole: an admitted band of it would draw its text a second time over the cells.
pub(super) fn deferred_orders(
    plan: &KittyFramePlan,
    admitted: &BTreeSet<(u64, u64)>,
) -> BTreeSet<u64> {
    let mut deferred = unadmitted(plan, admitted)
        .map(KittyFramePlacement::engine_source_order)
        .collect::<BTreeSet<_>>();
    if deferred.is_empty() {
        return deferred;
    }
    let mut surfaces = BTreeMap::<(i32, u64), Vec<ClipRect>>::new();
    for placement in &plan.placements {
        if let Some(visible) = placement.visible_destination {
            surfaces
                .entry((placement.z_index, placement.engine_source_order()))
                .or_default()
                .push(cells_of(visible, plan));
        }
    }
    let mut covered = Vec::<ClipRect>::new();
    for ((_, order), cells) in surfaces.into_iter().rev() {
        if deferred.contains(&order)
            || cells.iter().any(|cell| covered.iter().any(|above| above.intersect(*cell).is_some()))
        {
            deferred.insert(order);
            covered.extend(cells);
        }
    }
    deferred
}

/// The cells a pixel rectangle touches, as a rectangle counted in cells.
fn cells_of(pixels: ClipRect, plan: &KittyFramePlan) -> ClipRect {
    let width = plan.geometry.cell_width.max(1);
    let height = plan.geometry.cell_height.max(1);
    let left = pixels.x.div_euclid(width.cast_signed());
    let top = pixels.y.div_euclid(height.cast_signed());
    let right = pixels.x.saturating_add_unsigned(pixels.width.saturating_add(width - 1));
    let bottom = pixels.y.saturating_add_unsigned(pixels.height.saturating_add(height - 1));
    ClipRect::new(
        left,
        top,
        right.div_euclid(width.cast_signed()).abs_diff(left),
        bottom.div_euclid(height.cast_signed()).abs_diff(top),
    )
}

fn visible_resource_keys(plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
    plan.placements
        .iter()
        .filter(|placement| placement.visible_destination.is_some())
        .map(|placement| (placement.resource_id, placement.resource_generation))
        .collect()
}
