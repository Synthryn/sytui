//! Placement commands the supported bridge emits for each frame.

use super::{
    Arc, BTreeMap, BTreeSet, GraphicsResourceKey, KittyCropResult, KittyDeletePlan,
    KittyFrameBridge, KittyFrameEnvelope, KittyFramePlacement, KittyFramePlanError,
    KittyFramePlanErrorKind, KittyFrameResource, TerminalImageResidency, TerminalPlacementGeometry,
    TerminalPlacementSpec, resource_identity,
};

impl KittyFrameBridge {
    pub(in super::super) fn retire_missing_resources(
        &mut self,
        desired: &BTreeMap<(u64, u64), &KittyFrameResource>,
        kept_images: &BTreeSet<(u64, u64)>,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let stale = self
            .resource_keys
            .keys()
            .copied()
            .filter(|key| !desired.contains_key(key))
            .collect::<Vec<_>>();
        let placement_ids_by_resource = self.placement_ids_by_resource();
        let mut retired_resources = Vec::new();
        for key in stale {
            let Some(old_resource) = self.resource_keys.get(&key).copied() else { continue };
            let old_identity = resource_identity(old_resource);
            for id in placement_ids_by_resource.get(&old_identity).into_iter().flatten().copied() {
                self.delete_current(id, envelope)?;
            }
            if !kept_images.contains(&old_identity) {
                retired_resources.push(old_resource);
            }
            if let Some(resource) = self.resource_keys.remove(&key) {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
                )]
                let _ = Arc::make_mut(&mut self.resources).release(resource);
            }
            self.resource_ids.remove(&key.0);
        }
        self.retire_resource_images_grouped(&retired_resources, envelope)?;
        Ok(())
    }

    pub(super) fn upsert_placement(
        &mut self,
        placement: KittyFramePlacement,
        image: TerminalImageResidency,
        result: KittyCropResult,
        z_index: i32,
        allow_in_place_update: bool,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<crate::TerminalPlacement, KittyFramePlanError> {
        let geometry = TerminalPlacementGeometry::new(
            result.footprint.x,
            result.footprint.y,
            result.footprint.columns,
            result.footprint.rows,
        );
        if let Some(current) = self.placement_tokens.get(&placement.id).copied() {
            if current.image().key() == image.key()
                && current.geometry() == geometry
                && current.crop() == Some(result.source)
                && current.z_index() == z_index
            {
                return Ok(current);
            }
            if current.image().key() != image.key() {
                // Application placement ids may be recycled by a virtualized
                // list. Retire the old terminal placement before binding the
                // id to its new image instead of leaving a stale placement.
                self.delete_current(placement.id, envelope)?;
                let token = self
                    .placements
                    .create(
                        &self.images,
                        TerminalPlacementSpec::new(image, geometry)
                            .with_crop(result.source)
                            .with_z_index(z_index),
                    )
                    .map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Geometry,
                            error.to_string(),
                        )
                    })?;
                self.placement_tokens.insert(placement.id, token);
                self.placement_geometry.insert(placement.id, result);
                return Ok(token);
            }
            if !allow_in_place_update {
                self.delete_current(placement.id, envelope)?;
                let token = self
                    .placements
                    .create(
                        &self.images,
                        TerminalPlacementSpec::new(image, geometry)
                            .with_crop(result.source)
                            .with_z_index(z_index),
                    )
                    .map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Geometry,
                            error.to_string(),
                        )
                    })?;
                self.placement_tokens.insert(placement.id, token);
                self.placement_geometry.insert(placement.id, result);
                return Ok(token);
            }
            let updated = self
                .placements
                .update(
                    &self.images,
                    current,
                    crate::TerminalPlacementUpdate {
                        geometry: Some(geometry),
                        crop: Some(Some(result.source)),
                        z_index: Some(z_index),
                        ..crate::TerminalPlacementUpdate::default()
                    },
                )
                .map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
            self.placement_tokens.insert(placement.id, updated);
            self.placement_geometry.insert(placement.id, result);
            return Ok(updated);
        }
        let token = self
            .placements
            .create(
                &self.images,
                TerminalPlacementSpec::new(image, geometry)
                    .with_crop(result.source)
                    .with_z_index(z_index),
            )
            .map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        self.placement_tokens.insert(placement.id, token);
        self.placement_geometry.insert(placement.id, result);
        Ok(token)
    }

    /// Hand each terminal placement whose id left the frame, or now names another image, to an
    /// id that shows the same image and has no placement of it yet.
    ///
    /// Ids follow paint order, which shifts whenever content scrolls in or out of view, while
    /// the images are addressed by content. Without this every scrolled image would be deleted
    /// under its old id and placed under a new one instead of moved.
    pub(super) fn rebind_placements(
        &mut self,
        desired: &BTreeMap<u64, (KittyFramePlacement, TerminalImageResidency, KittyCropResult)>,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let shows = |tokens: &BTreeMap<u64, crate::TerminalPlacement>, id: &u64| {
            let token = tokens.get(id)?;
            let (_, image, _) = desired.get(id)?;
            (token.image().key() == image.key()).then_some(())
        };
        let mut free = BTreeMap::<(u64, u64), Vec<u64>>::new();
        for (id, token) in &self.placement_tokens {
            if shows(&self.placement_tokens, id).is_none() {
                free.entry(resource_identity(token.image().resource())).or_default().push(*id);
            }
        }
        if free.is_empty() {
            return Ok(());
        }
        let mut moves = Vec::new();
        for (id, (_, image, _)) in desired {
            if shows(&self.placement_tokens, id).is_some() {
                continue;
            }
            let source = free
                .get_mut(&resource_identity(image.resource()))
                .and_then(|ids| ids.iter().position(|from| from != id).map(|at| ids.remove(at)));
            if let Some(from) = source {
                moves.push((from, *id));
            }
        }
        // Every source is taken out before any target is written, so a chain of moves through
        // the same id cannot overwrite a placement that is still to be moved.
        let mut taken = Vec::with_capacity(moves.len());
        for (from, to) in moves {
            if let Some(token) = self.placement_tokens.remove(&from) {
                taken.push((to, token, self.placement_geometry.remove(&from)));
            }
        }
        for (to, token, geometry) in taken {
            // What the target id still holds is a placement of another image nobody took.
            self.delete_current(to, envelope)?;
            self.placement_tokens.insert(to, token);
            if let Some(geometry) = geometry {
                self.placement_geometry.insert(to, geometry);
            }
        }
        Ok(())
    }

    pub(super) fn placement_matches(
        &self,
        id: u64,
        image: TerminalImageResidency,
        result: KittyCropResult,
        z_index: i32,
    ) -> bool {
        let geometry = TerminalPlacementGeometry::new(
            result.footprint.x,
            result.footprint.y,
            result.footprint.columns,
            result.footprint.rows,
        );
        self.placement_tokens.get(&id).is_some_and(|current| {
            self.placement_geometry.get(&id).copied() == Some(result)
                && current.image().key() == image.key()
                && current.geometry() == geometry
                && current.crop() == Some(result.source)
                && current.z_index() == z_index
        })
    }

    pub(super) fn placement_ids_by_resource(&self) -> BTreeMap<(u64, u64), Vec<u64>> {
        let mut grouped = BTreeMap::new();
        for (id, placement) in &self.placement_tokens {
            grouped
                .entry(resource_identity(placement.image().resource()))
                .or_insert_with(Vec::new)
                .push(*id);
        }
        grouped
    }

    pub(super) fn delete_current(
        &mut self,
        id: u64,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let Some(token) = self.placement_tokens.remove(&id) else {
            self.placement_geometry.remove(&id);
            return Ok(());
        };
        self.placement_geometry.remove(&id);
        let plan = KittyDeletePlan::for_placement(token).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        for command in plan.commands() {
            envelope.push_command(command).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        }
        self.placements.delete(token).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        Ok(())
    }

    pub(super) fn cleanup_unreferenced_images(
        &mut self,
        desired_resource_keys: &BTreeSet<(u64, u64)>,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let used = self
            .placement_tokens
            .values()
            .map(|placement| placement.image().key())
            .collect::<std::collections::BTreeSet<_>>();
        let stale = self
            .images
            .residencies()
            .filter(|image| {
                !used.contains(&image.key())
                    && !desired_resource_keys.contains(&resource_identity(image.resource()))
            })
            .collect::<Vec<_>>();
        for image in stale {
            if image.is_confirmed() {
                let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
                for command in plan.commands() {
                    envelope.push_command(command).map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Geometry,
                            error.to_string(),
                        )
                    })?;
                }
                let lost = self.images.mark_lost(image).map_err(|error| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        error.to_string(),
                    )
                })?;
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
                )]
                let _ = self.images.remove(lost);
                continue;
            }
            if let Ok(lost) = self.images.mark_lost(image) {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
                )]
                let _ = self.images.remove(lost);
            }
        }
        Ok(())
    }

    pub(in super::super) fn cleanup_all_images(
        &mut self,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let images = self.images.residencies().collect::<Vec<_>>();
        for image in images {
            let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
            for command in plan.commands() {
                envelope.push_command(command).map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
            }
            let lost = if image.is_lost() {
                image
            } else {
                self.images.mark_lost(image).map_err(|error| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        error.to_string(),
                    )
                })?
            };
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.images.remove(lost);
        }
        Ok(())
    }

    pub(super) fn retire_resource_images_grouped(
        &mut self,
        resources: &[GraphicsResourceKey],
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let resource_ids =
            resources.iter().map(|resource| resource_identity(*resource)).collect::<BTreeSet<_>>();
        let images = self
            .images
            .residencies()
            .filter(|image| resource_ids.contains(&resource_identity(image.resource())))
            .collect::<Vec<_>>();
        for image in images {
            let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
            for command in plan.commands() {
                envelope.push_command(command).map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
            }
            let lost = if image.is_lost() {
                image
            } else {
                self.images.mark_lost(image).map_err(|error| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        error.to_string(),
                    )
                })?
            };
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.images.remove(lost);
        }
        Ok(())
    }
}
