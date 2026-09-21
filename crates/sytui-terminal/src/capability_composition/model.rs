use std::collections::BTreeMap;

use super::validation::{
    CompositionError, CompositionPlacement, CompositionResult, GraphicsResource,
    GraphicsResourceId, MAX_COMPOSITION_PLACEMENTS, MAX_COMPOSITION_RESOURCES, PlacementAnchor,
    PlacementId, PlacementOffset, PlacementUpdate,
};

/// Retained graphics resources and placements, without rendering behavior.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CompositionModel {
    resources: BTreeMap<GraphicsResourceId, GraphicsResource>,
    placements: BTreeMap<PlacementId, CompositionPlacement>,
    revision: u64,
}

/// Alias for callers that use `Composition` as the model name.
pub type Composition = CompositionModel;

impl CompositionModel {
    /// Create an empty model.
    #[must_use]
    pub const fn new() -> Self {
        Self { resources: BTreeMap::new(), placements: BTreeMap::new(), revision: 0 }
    }

    /// Return the monotonically increasing model revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the number of retained resources.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return the number of retained placements.
    #[must_use]
    pub fn placement_count(&self) -> usize {
        self.placements.len()
    }

    /// Return one resource by identity.
    #[must_use]
    pub fn resource(&self, id: GraphicsResourceId) -> Option<&GraphicsResource> {
        self.resources.get(&id)
    }

    /// Return one placement by identity.
    #[must_use]
    pub fn placement(&self, id: PlacementId) -> Option<&CompositionPlacement> {
        self.placements.get(&id)
    }

    /// Iterate resources in stable identity order.
    pub fn resources(&self) -> impl Iterator<Item = &GraphicsResource> {
        self.resources.values()
    }

    /// Iterate placements in stable identity order.
    pub fn placements(&self) -> impl Iterator<Item = &CompositionPlacement> {
        self.placements.values()
    }

    /// Insert a new resource without inferring any other capability.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata, a duplicate ID, or a full model.
    pub fn insert_resource(&mut self, resource: GraphicsResource) -> CompositionResult<bool> {
        resource.validate()?;
        if self.resources.len() >= MAX_COMPOSITION_RESOURCES {
            return Err(CompositionError::CapacityExceeded);
        }
        if self.resources.contains_key(&resource.id) {
            return Err(CompositionError::DuplicateId);
        }
        self.resources.insert(resource.id, resource);
        self.bump_revision();
        Ok(true)
    }

    /// Replace an existing resource while preserving references to its ID.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata or an unknown resource ID.
    pub fn replace_resource(&mut self, resource: GraphicsResource) -> CompositionResult<bool> {
        resource.validate()?;
        if !self.resources.contains_key(&resource.id) {
            return Err(CompositionError::MissingReference);
        }
        self.resources.insert(resource.id, resource);
        self.bump_revision();
        Ok(true)
    }

    /// Delete an unused resource explicitly.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is unknown or still referenced by a
    /// placement.
    pub fn delete_resource(&mut self, id: GraphicsResourceId) -> CompositionResult<bool> {
        if self.placements.values().any(|placement| placement.resource_id == id) {
            return Err(CompositionError::ResourceInUse);
        }
        if self.resources.remove(&id).is_none() {
            return Err(CompositionError::MissingReference);
        }
        self.bump_revision();
        Ok(true)
    }

    /// Alias for explicit resource deletion.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete_resource`].
    pub fn remove_resource(&mut self, id: GraphicsResourceId) -> CompositionResult<bool> {
        self.delete_resource(id)
    }

    /// Insert a placement whose resource and relative references are retained.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid placement data, duplicate IDs, missing
    /// references, or a full model.
    pub fn insert_placement(&mut self, placement: CompositionPlacement) -> CompositionResult<bool> {
        placement.validate()?;
        if self.placements.len() >= MAX_COMPOSITION_PLACEMENTS {
            return Err(CompositionError::CapacityExceeded);
        }
        if self.placements.contains_key(&placement.id) {
            return Err(CompositionError::DuplicateId);
        }
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(placement.id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Replace a placement while preserving its identity and references.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid placement data or unknown references.
    pub fn replace_placement(
        &mut self,
        placement: CompositionPlacement,
    ) -> CompositionResult<bool> {
        placement.validate()?;
        if !self.placements.contains_key(&placement.id) {
            return Err(CompositionError::MissingReference);
        }
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(placement.id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Apply an explicit update to one placement.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown placement, invalid update data, or
    /// missing references.
    pub fn update_placement(
        &mut self,
        id: PlacementId,
        update: PlacementUpdate,
    ) -> CompositionResult<bool> {
        let mut placement =
            self.placements.get(&id).cloned().ok_or(CompositionError::MissingReference)?;
        update.apply(&mut placement)?;
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Move one placement to a signed viewport-relative origin.
    ///
    /// # Errors
    ///
    /// Returns an error when `id` is unknown.
    pub fn move_placement(
        &mut self,
        id: PlacementId,
        position: PlacementOffset,
    ) -> CompositionResult<bool> {
        self.update_placement(id, PlacementUpdate::move_to(position))
    }

    /// Delete one placement.
    ///
    /// # Errors
    ///
    /// Returns an error when `id` is unknown.
    pub fn delete_placement(&mut self, id: PlacementId) -> CompositionResult<bool> {
        if !self.placements.contains_key(&id) {
            return Err(CompositionError::MissingReference);
        }
        if self.placements.values().any(|placement| {
            placement.relative.is_some_and(|relative| {
                matches!(relative.anchor, PlacementAnchor::Placement(anchor) if anchor == id)
            })
        }) {
            return Err(CompositionError::AnchorInUse);
        }
        if self.placements.remove(&id).is_none() {
            return Err(CompositionError::MissingReference);
        }
        self.bump_revision();
        Ok(true)
    }

    /// Alias for explicit placement deletion.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete_placement`].
    pub fn remove_placement(&mut self, id: PlacementId) -> CompositionResult<bool> {
        self.delete_placement(id)
    }

    fn validate_references(&self, placement: &CompositionPlacement) -> CompositionResult<()> {
        if !self.resources.contains_key(&placement.resource_id) {
            return Err(CompositionError::MissingReference);
        }
        if let Some(relative) = placement.relative {
            match relative.anchor {
                PlacementAnchor::Viewport => {}
                PlacementAnchor::Placement(id) => {
                    if !self.placements.contains_key(&id) {
                        return Err(CompositionError::MissingReference);
                    }
                }
                PlacementAnchor::Resource(id) => {
                    if !self.resources.contains_key(&id) {
                        return Err(CompositionError::MissingReference);
                    }
                }
            }
        }
        Ok(())
    }

    fn validate_relative_graph(&self, candidate: &CompositionPlacement) -> CompositionResult<()> {
        let mut ids = self.placements.keys().copied().collect::<Vec<_>>();
        if !self.placements.contains_key(&candidate.id) {
            ids.push(candidate.id);
        }
        let mut states = BTreeMap::new();
        for start in ids {
            if states.contains_key(&start) {
                continue;
            }
            let mut path = Vec::new();
            let mut current = start;
            loop {
                match states.get(&current) {
                    Some(true) => return Err(CompositionError::RelativeCycle),
                    Some(false) => break,
                    None => {
                        states.insert(current, true);
                        path.push(current);
                    }
                }
                let Some(next) = self.relative_anchor(current, candidate) else {
                    break;
                };
                current = next;
            }
            for id in path {
                states.insert(id, false);
            }
        }
        Ok(())
    }

    fn relative_anchor(
        &self,
        id: PlacementId,
        candidate: &CompositionPlacement,
    ) -> Option<PlacementId> {
        let placement = if id == candidate.id { candidate } else { self.placements.get(&id)? };
        match placement.relative.map(|relative| relative.anchor) {
            Some(PlacementAnchor::Placement(anchor)) => Some(anchor),
            Some(PlacementAnchor::Viewport | PlacementAnchor::Resource(_)) | None => None,
        }
    }

    fn bump_revision(&mut self) {
        self.revision = self.revision.saturating_add(1);
    }
}
