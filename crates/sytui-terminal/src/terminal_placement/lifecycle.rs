use crate::{PlacementOffset, TerminalImageResidencyLedger};

use super::ledger::{PlacementEntry, TerminalPlacementLedger};
use super::validation::{validate_crop, validate_geometry, validate_image};
use super::{TerminalPlacement, TerminalPlacementError, TerminalPlacementUpdate};

impl TerminalPlacementLedger {
    /// Update one placement while preserving its stable placement id.
    ///
    /// The placement's image token is checked against the live image ledger on
    /// every update. If that image was lost, replaced, or evicted, the stale
    /// placement is removed and the image-ledger error is returned.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, missing, identity, image, geometry, or crop
    /// error when the token or update is not current and valid.
    pub fn update(
        &mut self,
        images: &TerminalImageResidencyLedger,
        token: TerminalPlacement,
        update: TerminalPlacementUpdate,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.check_token(token)?;
        let current = self
            .entries
            .get(&token.id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        let image_validation = validate_image(images, self.session_generation, current.image);
        self.invalidate_stale(images);
        if let Err(error) = image_validation {
            self.entries.remove(&token.id);
            return Err(error);
        }
        let mut geometry = update.geometry.unwrap_or(current.geometry);
        if let Some(position) = update.position {
            geometry = geometry.with_position(position);
        }
        validate_geometry(geometry)?;
        let crop = update.crop.unwrap_or(current.crop);
        validate_crop(current.image, crop)?;
        let entry = PlacementEntry {
            image: current.image,
            geometry,
            crop,
            z_index: update.z_index.unwrap_or(current.z_index),
        };
        self.entries.insert(token.id, entry);
        Ok(self.snapshot(token.id, entry))
    }

    /// Move one placement without changing its size, crop, image, or z-index.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update`].
    pub fn move_placement(
        &mut self,
        images: &TerminalImageResidencyLedger,
        token: TerminalPlacement,
        position: PlacementOffset,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.update(images, token, TerminalPlacementUpdate::move_to(position))
    }

    /// Delete one placement without affecting its image residency.
    ///
    /// Deletion is token-correlated but does not require a live image: it is
    /// also the cleanup path for placements whose image was lost.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, missing, or identity error when `token` is no
    /// longer current.
    pub fn delete(
        &mut self,
        token: TerminalPlacement,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.check_token(token)?;
        let entry = self
            .entries
            .remove(&token.id)
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        Ok(self.snapshot(token.id, entry))
    }

    /// Reset terminal placements and advance the session generation.
    pub fn reset(&mut self) {
        self.entries.clear();
        if let Some(next_generation) = self.session_generation.checked_add(1) {
            self.session_generation = next_generation;
            self.next_id = self.limits.first_id;
            self.id_exhausted = false;
        }
    }

    /// Reset placements for an explicitly supplied, strictly newer session.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::SessionGenerationRollback`] when the
    /// requested generation is not newer than the current one.
    pub fn reset_for(&mut self, session_generation: u64) -> Result<(), TerminalPlacementError> {
        if session_generation <= self.session_generation {
            return Err(TerminalPlacementError::SessionGenerationRollback {
                current: self.session_generation,
                requested: session_generation,
            });
        }
        self.entries.clear();
        self.session_generation = session_generation;
        self.next_id = self.limits.first_id;
        self.id_exhausted = false;
        Ok(())
    }

    pub(super) fn check_token(
        &self,
        token: TerminalPlacement,
    ) -> Result<(), TerminalPlacementError> {
        if token.session_generation != self.session_generation {
            return Err(TerminalPlacementError::StaleSession {
                expected: self.session_generation,
                actual: token.session_generation,
            });
        }
        let current = self
            .entries
            .get(&token.id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        if current.image.key() != token.image.key()
            || current.image.image_id() != token.image.image_id()
        {
            return Err(TerminalPlacementError::IdentityCollision { placement_id: token.id });
        }
        Ok(())
    }
}
