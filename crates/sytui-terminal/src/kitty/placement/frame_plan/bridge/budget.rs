use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

use super::super::model::KittyFramePlan;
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
    pub(super) fn admit_frame_resources(&mut self, plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
        let resident = plan.resident_resource_keys();
        let visible = plan
            .placements
            .iter()
            .filter(|placement| placement.visible_destination.is_some())
            .map(|placement| (placement.resource_id, placement.resource_generation))
            .collect::<BTreeSet<_>>();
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
        self.resource_budget.clock = self.resource_budget.clock.saturating_add(1);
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
            if visible.contains(&key) || !self.resource_budget.last_used.contains_key(&key) {
                self.resource_budget.last_used.insert(key, self.resource_budget.clock);
            }
        }
        self.resource_budget.last_used.retain(|key, _| admitted.contains(key));
        admitted
    }
}
