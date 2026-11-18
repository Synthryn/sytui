use std::collections::BTreeMap;

use crate::{CropRect, KittyPlacementId, TerminalImageResidency, TerminalImageResidencyLedger};

use super::validation::validate_image;
use super::{
    TerminalPlacement, TerminalPlacementError, TerminalPlacementGeometry,
    TerminalPlacementLedgerStats, TerminalPlacementLimits,
};

#[derive(Clone, Copy, Debug)]
pub(super) struct PlacementEntry {
    pub(super) image: TerminalImageResidency,
    pub(super) geometry: TerminalPlacementGeometry,
    pub(super) crop: Option<CropRect>,
    pub(super) z_index: i32,
}

/// Bounded terminal-side placement identities for one Kitty session.
#[derive(Clone, Debug)]
pub struct TerminalPlacementLedger {
    pub(super) limits: TerminalPlacementLimits,
    pub(super) entries: BTreeMap<KittyPlacementId, PlacementEntry>,
    pub(super) session_generation: u64,
    pub(super) next_id: u32,
    pub(super) id_exhausted: bool,
}

impl Default for TerminalPlacementLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalPlacementLedger {
    /// Construct an empty ledger with default hard bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits_and_session(TerminalPlacementLimits::default(), 0)
    }

    /// Construct an empty ledger for an explicit terminal session generation.
    #[must_use]
    pub fn for_session(session_generation: u64) -> Self {
        Self::with_limits_and_session(TerminalPlacementLimits::default(), session_generation)
    }

    /// Construct an empty ledger with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits(limits: TerminalPlacementLimits) -> Result<Self, TerminalPlacementError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, 0))
    }

    /// Construct an empty ledger with explicit bounds and session generation.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits_for_session(
        limits: TerminalPlacementLimits,
        session_generation: u64,
    ) -> Result<Self, TerminalPlacementError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, session_generation))
    }

    fn with_limits_and_session(limits: TerminalPlacementLimits, session_generation: u64) -> Self {
        Self {
            limits,
            entries: BTreeMap::new(),
            session_generation,
            next_id: limits.first_id,
            id_exhausted: false,
        }
    }

    /// Return the configured placement and id bounds.
    #[must_use]
    pub const fn limits(&self) -> TerminalPlacementLimits {
        self.limits
    }

    /// Return the current terminal session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return a current placement by its Kitty id.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::Missing`] when no placement owns the
    /// supplied id.
    pub fn lookup(
        &mut self,
        images: &TerminalImageResidencyLedger,
        placement_id: KittyPlacementId,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.invalidate_stale(images);
        let entry = self
            .entries
            .get(&placement_id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id })?;
        Ok(self.snapshot(placement_id, entry))
    }

    /// Return whether a placement id is currently retained.
    #[must_use]
    pub fn contains(
        &mut self,
        images: &TerminalImageResidencyLedger,
        placement_id: KittyPlacementId,
    ) -> bool {
        self.invalidate_stale(images);
        self.entries.contains_key(&placement_id)
    }

    /// Iterate current placements in stable Kitty-id order.
    pub fn placements<'a>(
        &'a mut self,
        images: &'a TerminalImageResidencyLedger,
    ) -> impl Iterator<Item = TerminalPlacement> + 'a {
        self.invalidate_stale(images);
        let session_generation = self.session_generation;
        self.entries.iter().map(move |(id, entry)| {
            // Keep the live image ledger borrowed for the whole observation.
            #[expect(clippy::let_underscore_must_use, reason = "a rejected or redundant update leaves the owner state unchanged by contract")]
            let _ = images.session_generation();
            TerminalPlacement {
                id: *id,
                image: entry.image,
                geometry: entry.geometry,
                crop: entry.crop,
                z_index: entry.z_index,
                session_generation,
            }
        })
    }

    /// Return bounded placement accounting.
    #[must_use]
    pub fn stats(&mut self, images: &TerminalImageResidencyLedger) -> TerminalPlacementLedgerStats {
        self.invalidate_stale(images);
        TerminalPlacementLedgerStats { placements: self.entries.len() }
    }

    /// Return the number of current placements.
    #[must_use]
    pub fn len(&mut self, images: &TerminalImageResidencyLedger) -> usize {
        self.invalidate_stale(images);
        self.entries.len()
    }

    /// Return whether no current placements exist.
    #[must_use]
    pub fn is_empty(&mut self, images: &TerminalImageResidencyLedger) -> bool {
        self.invalidate_stale(images);
        self.entries.is_empty()
    }

    pub(super) fn snapshot(
        &self,
        id: KittyPlacementId,
        entry: PlacementEntry,
    ) -> TerminalPlacement {
        TerminalPlacement {
            id,
            image: entry.image,
            geometry: entry.geometry,
            crop: entry.crop,
            z_index: entry.z_index,
            session_generation: self.session_generation,
        }
    }

    pub(super) fn invalidate_stale(&mut self, images: &TerminalImageResidencyLedger) {
        let session_generation = self.session_generation;
        self.entries
            .retain(|_, entry| validate_image(images, session_generation, entry.image).is_ok());
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn allocate_id(&mut self) -> Result<KittyPlacementId, TerminalPlacementError> {
        if self.id_exhausted {
            return Err(TerminalPlacementError::IdExhausted);
        }
        let id = KittyPlacementId::new(self.next_id).map_err(|_| {
            self.id_exhausted = true;
            TerminalPlacementError::IdExhausted
        })?;
        if self.entries.contains_key(&id) {
            return Err(TerminalPlacementError::IdentityCollision { placement_id: id });
        }
        if self.next_id == self.limits.max_id {
            self.id_exhausted = true;
        } else {
            self.next_id += 1;
        }
        Ok(id)
    }
}
