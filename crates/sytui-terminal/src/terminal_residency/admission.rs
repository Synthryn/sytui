//! Construction and admission of the terminal image residency ledger.

use std::collections::BTreeMap;

use crate::{GraphicsEncoding, GraphicsResourceKey, KittyFormat};

use super::{
    ids::TerminalImageResidencyKey,
    model::{
        ResidencyEntry, TerminalImageResidency, TerminalImageResidencyLedger,
        TerminalImageResidencyState,
    },
    validation::{TerminalImageResidencyError, TerminalImageResidencyLimits},
};

impl TerminalImageResidencyLedger {
    /// Construct an empty ledger with default hard bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits_and_session(TerminalImageResidencyLimits::default(), 0)
    }

    /// Construct an empty ledger for an explicit terminal session generation.
    #[must_use]
    pub fn for_session(session_generation: u64) -> Self {
        Self::with_limits_and_session(TerminalImageResidencyLimits::default(), session_generation)
    }

    /// Construct an empty ledger with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits(
        limits: TerminalImageResidencyLimits,
    ) -> Result<Self, TerminalImageResidencyError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, 0))
    }

    /// Construct an empty ledger with explicit bounds and session generation.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits_for_session(
        limits: TerminalImageResidencyLimits,
        session_generation: u64,
    ) -> Result<Self, TerminalImageResidencyError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, session_generation))
    }

    fn with_limits_and_session(
        limits: TerminalImageResidencyLimits,
        session_generation: u64,
    ) -> Self {
        Self {
            next_id: limits.first_id,
            limits,
            entries: BTreeMap::new(),
            by_id: BTreeMap::new(),
            active_resources: BTreeMap::new(),
            session_generation,
            id_exhausted: false,
        }
    }

    /// Return the configured residency and id bounds.
    #[must_use]
    pub const fn limits(&self) -> TerminalImageResidencyLimits {
        self.limits
    }

    /// Return the current terminal session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Admit or reuse one terminal image residency.
    ///
    /// A new or replaced residency starts as [`TerminalImageResidencyState::Unknown`].
    /// Repeated calls for a current non-lost key return the same terminal id
    /// and preserve its state.  A newer application generation invalidates all
    /// older formats for that application identity before admitting the new
    /// key.  No application payload bytes are copied.
    ///
    /// # Errors
    ///
    /// Returns an error for a stale generation, exhausted id namespace, or
    /// configured residency bound.
    pub fn upload(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        let key = TerminalImageResidencyKey::new(resource, format);
        self.check_upload_generation(resource)?;

        if let Some(entry) = self.entries.get(&key).copied()
            && !entry.state.is_lost()
        {
            return Ok(self.snapshot(key, entry));
        }

        let stale_count = self.stale_key_count(resource);
        let replaces_lost = self.entries.get(&key).is_some_and(|entry| entry.state.is_lost());
        let retained_after = self
            .entries
            .len()
            .saturating_sub(stale_count)
            .saturating_sub(usize::from(replaces_lost));
        let projected = retained_after.saturating_add(1);
        if projected > self.limits.max_residencies {
            return Err(TerminalImageResidencyError::ResidencyLimitExceeded {
                actual: projected,
                maximum: self.limits.max_residencies,
            });
        }

        // Reserve the id before evicting stale records so a failed allocation
        // leaves the existing ledger contents intact.
        let image_id = self.allocate_id()?;
        for stale_key in self.stale_keys(resource) {
            self.remove_entry(stale_key);
        }
        if replaces_lost {
            self.remove_entry(key);
        }
        self.active_resources.insert(resource.id(), resource);
        let entry = ResidencyEntry { image_id, state: TerminalImageResidencyState::Unknown };
        self.entries.insert(key, entry);
        self.by_id.insert(image_id, key);
        Ok(self.snapshot(key, entry))
    }

    /// Move the terminal image of the confirmed residency `old` to `resource`, which takes its
    /// image id and state: the terminal edits that image in place instead of receiving a new one.
    /// `old` is gone afterwards.
    ///
    /// # Errors
    ///
    /// Returns an error when `old` is not current and confirmed, `resource` is a stale
    /// generation, or `resource` already has a residency.
    pub fn adopt(
        &mut self,
        old: TerminalImageResidency,
        resource: GraphicsResourceKey,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        if old.session_generation != self.session_generation {
            return Err(TerminalImageResidencyError::StaleSession {
                expected: self.session_generation,
                actual: old.session_generation,
            });
        }
        let entry = self
            .entries
            .get(&old.key)
            .copied()
            .ok_or(TerminalImageResidencyError::Missing { key: old.key })?;
        if entry.image_id != old.image_id {
            return Err(TerminalImageResidencyError::IdentityCollision { id: old.resource_id() });
        }
        if entry.state != TerminalImageResidencyState::Confirmed {
            return Err(TerminalImageResidencyError::InvalidTransition {
                from: entry.state,
                to: TerminalImageResidencyState::Confirmed,
            });
        }
        self.check_upload_generation(resource)?;
        let key = TerminalImageResidencyKey::new(resource, old.format());
        if self.entries.contains_key(&key) {
            return Err(TerminalImageResidencyError::IdentityCollision { id: resource.id() });
        }
        self.entries.remove(&old.key);
        self.entries.insert(key, entry);
        self.by_id.insert(entry.image_id, key);
        self.active_resources.insert(resource.id(), resource);
        Ok(self.snapshot(key, entry))
    }

    /// Admit or reuse a residency from an application graphics encoding.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::UnsupportedFormat`] for unknown
    /// encodings, or the errors from [`Self::upload`].
    pub fn upload_encoding(
        &mut self,
        resource: GraphicsResourceKey,
        encoding: GraphicsEncoding,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        let format = match encoding {
            GraphicsEncoding::RawRgb => KittyFormat::Rgb,
            GraphicsEncoding::RawRgba => KittyFormat::Rgba,
            GraphicsEncoding::Unknown => {
                return Err(TerminalImageResidencyError::UnsupportedFormat { encoding });
            }
        };
        self.upload(resource, format)
    }

    fn check_upload_generation(
        &self,
        resource: GraphicsResourceKey,
    ) -> Result<(), TerminalImageResidencyError> {
        if let Some(expected) = self.active_resources.get(&resource.id()).copied() {
            if resource.generation() < expected.generation() {
                return Err(TerminalImageResidencyError::StaleGeneration {
                    id: resource.id(),
                    expected: expected.generation(),
                    actual: resource.generation(),
                });
            }
            if resource.generation() == expected.generation() && resource != expected {
                return Err(TerminalImageResidencyError::IdentityCollision { id: resource.id() });
            }
        }
        Ok(())
    }

    fn stale_keys(&self, resource: GraphicsResourceKey) -> Vec<TerminalImageResidencyKey> {
        self.entries
            .keys()
            .filter(|key| {
                key.resource_id() == resource.id() && key.generation() != resource.generation()
            })
            .copied()
            .collect()
    }

    fn stale_key_count(&self, resource: GraphicsResourceKey) -> usize {
        self.entries
            .keys()
            .filter(|key| {
                key.resource_id() == resource.id() && key.generation() != resource.generation()
            })
            .count()
    }
}
