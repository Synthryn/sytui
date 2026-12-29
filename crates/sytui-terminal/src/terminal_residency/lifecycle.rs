//! Confirmation, loss and release of terminal-resident images.

use std::sync::Arc;

use crate::GraphicsResourceKey;
use crate::kitty_probe::{release_kitty_runtime_image_id, retain_kitty_runtime_image_id};

use super::{
    ids::TerminalImageResidencyKey,
    model::{TerminalImageResidency, TerminalImageResidencyLedger, TerminalImageResidencyState},
    validation::TerminalImageResidencyError,
};

impl Clone for TerminalImageResidencyLedger {
    fn clone(&self) -> Self {
        for entry in self.entries.values() {
            retain_kitty_runtime_image_id(entry.image_id);
        }
        Self {
            limits: self.limits,
            entries: self.entries.clone(),
            by_id: self.by_id.clone(),
            active_resources: self.active_resources.clone(),
            session_generation: self.session_generation,
            next_id: self.next_id,
            id_exhausted: self.id_exhausted,
        }
    }
}

impl Drop for TerminalImageResidencyLedger {
    fn drop(&mut self) {
        for entry in self.entries.values() {
            release_kitty_runtime_image_id(entry.image_id);
        }
    }
}

impl Default for TerminalImageResidencyLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalImageResidencyLedger {
    /// Confirm a matching current-generation terminal upload.
    ///
    /// A duplicate confirmation is idempotent.  A token from an older app or
    /// terminal generation can never confirm a current residency.
    ///
    /// # Errors
    ///
    /// Returns a stale-generation, stale-session, identity, missing, or
    /// invalid-transition error when the token is not current.
    pub fn confirm(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.transition(token, TerminalImageResidencyState::Confirmed)
    }

    /// Mark a matching current-generation terminal upload as lost.
    ///
    /// Repeated loss notifications are idempotent.  A lost entry is removed
    /// by the next [`Self::upload`] for that key, which allocates a fresh image
    /// id instead of risking acknowledgement aliasing.
    ///
    /// # Errors
    ///
    /// Returns a stale-generation, stale-session, identity, or missing error
    /// when the token is not current.
    pub fn mark_lost(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.transition(token, TerminalImageResidencyState::Lost)
    }

    /// Remove a lost residency after its terminal cleanup has completed.
    ///
    /// Unlike [`Self::mark_lost`], this drops the local tombstone and permits
    /// the bounded ledger to reclaim the residency slot. The complete token
    /// is still required so an older session cannot remove a reused image id.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, stale-generation, identity, or missing error
    /// when `token` is not current.
    pub(crate) fn remove(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        if token.session_generation != self.session_generation {
            return Err(TerminalImageResidencyError::StaleSession {
                expected: self.session_generation,
                actual: token.session_generation,
            });
        }
        self.check_lookup_generation(token.resource())?;
        let current = self
            .entries
            .get(&token.key)
            .copied()
            .ok_or(TerminalImageResidencyError::Missing { key: token.key })?;
        if current.image_id != token.image_id {
            return Err(TerminalImageResidencyError::IdentityCollision { id: token.resource_id() });
        }
        if current.state != TerminalImageResidencyState::Lost || !token.is_lost() {
            return Err(TerminalImageResidencyError::InvalidTransition {
                from: current.state,
                to: TerminalImageResidencyState::Lost,
            });
        }
        self.remove_entry(token.key);
        Ok(self.snapshot(token.key, current))
    }

    /// Return a current residency by its complete key.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::StaleGeneration`] when an older
    /// generation for the same app identity is queried, or `Missing` when no
    /// matching format has been admitted.
    pub fn lookup(
        &self,
        key: TerminalImageResidencyKey,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.check_lookup_generation(key.resource())?;
        let entry =
            self.entries.get(&key).copied().ok_or(TerminalImageResidencyError::Missing { key })?;
        Ok(self.snapshot(key, entry))
    }

    /// Return whether a complete residency key is currently retained.
    #[must_use]
    pub fn contains(&self, key: TerminalImageResidencyKey) -> bool {
        self.entries.contains_key(&key)
    }

    /// Iterate current residencies in stable resource/format order.
    pub fn residencies(&self) -> impl Iterator<Item = TerminalImageResidency> + '_ {
        self.entries.iter().map(move |(key, entry)| self.snapshot(*key, *entry))
    }

    /// Return the number of current residencies.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no current residencies exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Reset terminal residency and advance the session generation.
    ///
    /// All prior tokens become stale.  The bounded id allocator starts again
    /// only when the session generation can advance; at `u64::MAX` it keeps
    /// its monotonic namespace rather than creating an aliasing generation.
    pub fn reset(&mut self) {
        for entry in self.entries.values() {
            release_kitty_runtime_image_id(entry.image_id);
        }
        self.entries.clear();
        self.by_id.clear();
        self.active_resources = Arc::default();
        if let Some(next_generation) = self.session_generation.checked_add(1) {
            self.session_generation = next_generation;
            self.next_id = self.limits.first_id;
            self.id_exhausted = false;
        }
    }

    fn transition(
        &mut self,
        token: TerminalImageResidency,
        target: TerminalImageResidencyState,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        if token.session_generation != self.session_generation {
            return Err(TerminalImageResidencyError::StaleSession {
                expected: self.session_generation,
                actual: token.session_generation,
            });
        }
        self.check_lookup_generation(token.resource())?;
        let updated = {
            let Some(entry) = self.entries.get_mut(&token.key) else {
                return Err(TerminalImageResidencyError::Missing { key: token.key });
            };
            if entry.image_id != token.image_id {
                return Err(TerminalImageResidencyError::IdentityCollision {
                    id: token.resource_id(),
                });
            }
            if target == TerminalImageResidencyState::Confirmed
                && entry.state == TerminalImageResidencyState::Lost
            {
                return Err(TerminalImageResidencyError::InvalidTransition {
                    from: entry.state,
                    to: target,
                });
            }
            entry.state = target;
            *entry
        };
        Ok(self.snapshot(token.key, updated))
    }

    fn check_lookup_generation(
        &self,
        resource: GraphicsResourceKey,
    ) -> Result<(), TerminalImageResidencyError> {
        if let Some(expected) = self.active_resources.get(&resource.id()).copied() {
            if resource.generation() != expected.generation() {
                return Err(TerminalImageResidencyError::StaleGeneration {
                    id: resource.id(),
                    expected: expected.generation(),
                    actual: resource.generation(),
                });
            }
            if resource != expected {
                return Err(TerminalImageResidencyError::IdentityCollision { id: resource.id() });
            }
        }
        Ok(())
    }
}
