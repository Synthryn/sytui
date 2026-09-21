use super::super::*;
use super::protocol::{
    kitty_format, validate_crop_for_replacement, validate_geometry_for_replacement,
};

impl KittyRecovery {
    pub(in crate::kitty::recovery) fn create_placement_local(
        &mut self,
        spec: KittyRecoveryPlacementSpec,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Placement)?;
        let metadata = self.resources.lookup(spec.resource)?;
        let expected = kitty_format(metadata.format())?;
        if spec.format != expected {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: metadata.format(),
                requested: spec.format,
            });
        }
        validate_geometry_for_replacement(spec.geometry)?;
        validate_crop_for_replacement(metadata.dimensions(), spec.crop)?;
        let image = self.ensure_residency_internal(spec.resource, spec.format, false)?;
        let id = self.allocate_placement_id()?;
        let placement = self.placements.create(
            &self.images,
            TerminalPlacementSpec {
                image,
                geometry: spec.geometry,
                crop: spec.crop,
                z_index: spec.z_index,
            },
        )?;
        self.intents.insert(id, spec);
        self.current.insert(id, placement);
        self.transmitted_placements.remove(&id);
        self.invalidate_actions();
        Ok(KittyRecoveryPlacement { id, placement })
    }

    /// Create a placement after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::create_placement`].
    pub fn create_placement<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        spec: KittyRecoveryPlacementSpec,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.create_placement_local(spec)
    }

    /// Return the current token for an application placement handle.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::MissingPlacement`] when `id` is unknown.
    pub fn lookup_placement(
        &self,
        id: KittyRecoveryPlacementId,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        let placement =
            self.current.get(&id).copied().ok_or(KittyRecoveryError::MissingPlacement { id })?;
        Ok(KittyRecoveryPlacement { id, placement })
    }

    /// Compatibility spelling for [`Self::lookup_placement`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::lookup_placement`].
    pub fn placement(
        &self,
        id: KittyRecoveryPlacementId,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        self.lookup_placement(id)
    }

    /// Delete one desired placement and its current terminal token.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closing/closed or the terminal
    /// placement token is stale.
    pub(in crate::kitty::recovery) fn delete_placement_local(
        &mut self,
        id: KittyRecoveryPlacementId,
    ) -> Result<bool, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Placement)?;
        if self.deleting_placements.contains(&id) {
            return Ok(false);
        }
        let Some(placement) = self.current.get(&id).copied() else {
            return Ok(false);
        };
        let image = placement.image();
        if self.retiring_resources.contains(&image.resource()) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Placement,
                state: self.state,
            });
        }
        let other_placement = self.current.iter().any(|(other_id, other)| {
            *other_id != id
                && other.image().key() == image.key()
                && other.image_id() == image.image_id()
        });
        let orphan = !other_placement && !self.image_is_desired_except(image, Some(id));
        self.ensure_action_capacity(if orphan { 2 } else { 1 })?;
        let plan = if orphan {
            KittyDeletePlan::for_image(image, [placement])
        } else {
            KittyDeletePlan::for_placement(placement)
        }
        .map_err(|_| KittyRecoveryError::Cleanup)?;
        self.cleanup.push(CleanupWork {
            plan,
            placement: Some(id),
            resource: orphan.then_some(image.resource()),
            replacement: None,
            remove_intents: false,
        });
        self.deleting_placements.insert(id);
        if orphan {
            self.retiring_resources.insert(image.resource());
            self.retire_transmissions(image.resource());
        }
        self.invalidate_actions();
        Ok(true)
    }

    /// Queue placement deletion after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::delete_placement`].
    pub fn delete_placement<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        id: KittyRecoveryPlacementId,
    ) -> Result<bool, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.delete_placement_local(id)
    }

    /// Record a terminal-side residency loss and require a newer session.
    ///
    /// # Errors
    ///
    /// Returns an error when `residency` is stale or the coordinator is closed.
    pub(in crate::kitty::recovery) fn mark_residency_lost_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_not_closed()?;
        self.images.mark_lost(residency)?;
        self.transmitted.remove(&TransmissionToken::new(residency));
        let key = residency.key();
        self.current.retain(|_, placement| placement.image().key() != key);
        self.transmitted_placements.retain(|id| self.current.contains_key(id));
        self.mark_recovery_pending();
        Ok(())
    }

    /// Record a residency loss after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::mark_residency_lost`].
    pub fn mark_residency_lost<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_residency_lost_local(residency)
    }
}
