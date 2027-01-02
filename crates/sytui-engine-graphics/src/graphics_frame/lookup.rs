//! Where a graphics frame plan keeps what, so that a page of thousands of pictures is not searched
//! once for each of them.

use std::collections::{BTreeMap, BTreeSet};

use super::{GraphicsFramePlacement, GraphicsFramePlan, GraphicsFrameResource};
use crate::PaintResourceRef;

/// The positions and identities of the resources and placements of one plan.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) struct PlanLookup {
    resources: BTreeMap<PaintResourceRef, usize>,
    placement_ids: BTreeSet<u64>,
    source_orders: BTreeSet<usize>,
}

impl PlanLookup {
    pub(super) const fn new() -> Self {
        Self {
            resources: BTreeMap::new(),
            placement_ids: BTreeSet::new(),
            source_orders: BTreeSet::new(),
        }
    }

    pub(super) fn has_placement_id(&self, id: u64) -> bool {
        self.placement_ids.contains(&id)
    }
}

impl GraphicsFramePlan {
    /// The resource `reference` names, with its position.
    pub(super) fn resource(
        &self,
        reference: PaintResourceRef,
    ) -> Option<(usize, &GraphicsFrameResource)> {
        let index = *self.lookup.resources.get(&reference)?;
        Some((index, self.resources.get(index)?))
    }

    /// Whether a placement was made from `source_order`.
    pub(super) fn is_placed(&self, source_order: usize) -> bool {
        self.lookup.source_orders.contains(&source_order)
    }

    /// Append a resource the plan does not hold yet; returns its position.
    pub(super) fn append_resource(&mut self, resource: GraphicsFrameResource) -> usize {
        let index = self.resources.len();
        self.lookup.resources.insert(resource.resource(), index);
        self.resources.push(resource);
        self.surface_count += 1;
        index
    }

    /// Append a validated placement; returns its position.
    pub(super) fn append_placement(&mut self, placement: GraphicsFramePlacement) -> usize {
        self.lookup.placement_ids.insert(placement.id());
        self.lookup.source_orders.insert(placement.source_order());
        self.placements.push(placement);
        self.placements.len() - 1
    }
}
