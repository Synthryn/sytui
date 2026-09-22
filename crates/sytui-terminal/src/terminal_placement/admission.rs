use crate::{KittyPlacementId, TerminalImageResidencyLedger};

use super::ledger::{PlacementEntry, TerminalPlacementLedger};
use super::validation::{validate_crop, validate_geometry, validate_image};
use super::{TerminalPlacement, TerminalPlacementError, TerminalPlacementSpec};

impl TerminalPlacementLedger {
    /// Create one placement from complete geometry, crop, and z-index state.
    ///
    /// The live image ledger is checked before admission. The placement keeps
    /// only the image token; it never owns or deletes image bytes.
    ///
    /// # Errors
    ///
    /// Returns an error for a stale/lost image, invalid geometry, exhausted
    /// ids, or a full placement ledger.
    pub fn create(
        &mut self,
        images: &TerminalImageResidencyLedger,
        spec: TerminalPlacementSpec,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.invalidate_stale(images);
        validate_image(images, self.session_generation, spec.image)?;
        validate_geometry(spec.geometry)?;
        validate_crop(spec.image, spec.crop)?;
        if self.entries.len() >= self.limits.max_placements {
            return Err(TerminalPlacementError::PlacementLimitExceeded {
                actual: self.entries.len().saturating_add(1),
                maximum: self.limits.max_placements,
            });
        }

        // Admission checks happen before id allocation, so a rejected create
        // cannot consume an id or mutate an existing placement.
        let id = self.allocate_id()?;
        let entry = PlacementEntry {
            image: spec.image,
            geometry: spec.geometry,
            crop: spec.crop,
            z_index: spec.z_index,
        };
        self.entries.insert(id, entry);
        Ok(self.snapshot(id, entry))
    }

    /// Validate that a bounded sequence of placement creations can reserve
    /// terminal identifiers without mutating this ledger.
    pub(crate) fn validate_ids_available(
        &self,
        count: usize,
    ) -> Result<(), TerminalPlacementError> {
        let mut next_id = self.next_id;
        let mut id_exhausted = self.id_exhausted;
        for _ in 0..count {
            if id_exhausted {
                return Err(TerminalPlacementError::IdExhausted);
            }
            let placement_id =
                KittyPlacementId::new(next_id).map_err(|_| TerminalPlacementError::IdExhausted)?;
            if self.entries.contains_key(&placement_id) {
                return Err(TerminalPlacementError::IdentityCollision { placement_id });
            }
            if next_id == self.limits.max_id {
                id_exhausted = true;
            } else {
                next_id += 1;
            }
        }
        Ok(())
    }
}
