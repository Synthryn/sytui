use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

use super::super::model::{KittyFramePlacement, KittyFramePlan};
use super::KittyFrameBridge;

const MAX_FRAME_UPLOAD_BYTES: usize = crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES;
const MAX_RESIDENT_BYTES: usize = 16 * 1024 * 1024;
pub(super) const MAX_FRAME_ENCODED_UPLOAD_BYTES: usize = 8 * 1024 * 1024;

/// Admission bounds decoded work as well as terminal memory. Every valid
/// resource fits one upload frame, so deferred resources can make progress.
#[derive(Clone, Debug, Default)]
pub(super) struct KittyResourceBudget {
    last_used: BTreeMap<(u64, u64), u64>,
    clock: u64,
}

impl KittyFrameBridge {
    /// Choose the resources this frame uploads or keeps resident under the
    /// byte and residency budgets, without recording the choice.
    pub(super) fn select_frame_resources(&self, plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
        let resident = plan.resident_resource_keys();
        let visible = visible_resource_keys(plan);
        let mut resources = plan
            .resources
            .iter()
            .filter(|resource| resident.contains(&(resource.id, resource.generation)))
            .collect::<Vec<_>>();
        // Visible newcomers precede overscan. Within each class, keep the
        // most recently used images and evict the least recently used first.
        resources.sort_unstable_by_key(|resource| {
            let key = (resource.id, resource.generation);
            (
                !visible.contains(&key),
                Reverse(self.resource_budget.last_used.get(&key).copied().unwrap_or(u64::MAX)),
                key,
            )
        });
        let mut upload_bytes = 0;
        let mut resident_bytes = 0;
        let mut admitted = BTreeSet::new();
        for resource in resources {
            let key = (resource.id, resource.generation);
            let upload =
                if self.resource_keys.contains_key(&key) { 0 } else { resource.rgba.len() };
            if upload > MAX_FRAME_UPLOAD_BYTES.saturating_sub(upload_bytes)
                || resource.rgba.len() > MAX_RESIDENT_BYTES.saturating_sub(resident_bytes)
                || admitted.len() >= self.images.limits().max_residencies
            {
                continue;
            }
            upload_bytes += upload;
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

    /// Visible placements whose image this frame will not show because the
    /// budget defers its upload.
    ///
    /// The answer is what `Self::admit_frame_resources` would decide for
    /// `plan` now; asking records nothing, so a cell layer can be composed to
    /// cover the deferred surfaces before the frame is prepared.
    fn deferred_placements<'a>(
        &self,
        plan: &'a KittyFramePlan,
    ) -> impl Iterator<Item = &'a KittyFramePlacement> {
        let admitted = self.select_frame_resources(plan);
        plan.placements.iter().filter(|placement| placement.visible_destination.is_some()).filter(
            move |placement| {
                !admitted.contains(&(placement.resource_id, placement.resource_generation))
            },
        )
    }

    /// Source orders of the placements [`Self::deferred_placements`] names.
    #[must_use]
    pub fn deferred_source_orders(&self, plan: &KittyFramePlan) -> BTreeSet<u64> {
        self.deferred_placements(plan).map(KittyFramePlacement::engine_source_order).collect()
    }

    /// How many placements the budget defers. A surface split into bands is one source order
    /// but several placements, so this is the measure of upload progress.
    #[must_use]
    pub fn deferred_placement_count(&self, plan: &KittyFramePlan) -> usize {
        self.deferred_placements(plan).count()
    }
}

fn visible_resource_keys(plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
    plan.placements
        .iter()
        .filter(|placement| placement.visible_destination.is_some())
        .map(|placement| (placement.resource_id, placement.resource_generation))
        .collect()
}
