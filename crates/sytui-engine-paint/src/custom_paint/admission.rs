//! Registration and admission of custom paint nodes against their registry and authority.

use std::{
    collections::BTreeMap,
    num::NonZeroU64,
    sync::atomic::{AtomicU64, Ordering},
};

use sytui_protocol::Revision;

use crate::{PaintRect, StackingMetadata};

use super::model::{
    CustomPaintAuthority, CustomPaintError, CustomPaintErrorKind, CustomPaintFallback,
    CustomPaintGeometry, CustomPaintId, CustomPaintNode, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemantics,
    MAX_CUSTOM_PAINT_REGISTRATIONS,
};

static NEXT_REGISTRY_OWNER: AtomicU64 = AtomicU64::new(1);

impl CustomPaintAuthority {
    pub(super) fn issue(generation: NonZeroU64) -> Self {
        let owner = loop {
            let value = NEXT_REGISTRY_OWNER.fetch_add(1, Ordering::Relaxed);
            if let Some(owner) = NonZeroU64::new(value) {
                break owner;
            }
        };
        Self { owner, generation }
    }

    pub(super) const fn is_valid(self) -> bool {
        self.owner.get() != 0 && self.generation.get() != 0
    }
}

impl CustomPaintRegistration {
    /// Construct a registration requiring a safe fallback policy.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or fallback is malformed.
    pub fn new(
        id: impl Into<String>,
        revision: Revision,
        payload: CustomPaintPayloadKind,
        fallback: CustomPaintFallback,
    ) -> Result<Self, CustomPaintError> {
        Self::try_new(id, revision, payload, Some(fallback))
    }

    /// Construct a registration from an optional fallback so omission is
    /// rejected deterministically by [`CustomPaintRegistry::register`].
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or supplied fallback is malformed.
    pub fn try_new(
        id: impl Into<String>,
        revision: Revision,
        payload: CustomPaintPayloadKind,
        fallback: Option<CustomPaintFallback>,
    ) -> Result<Self, CustomPaintError> {
        let id = CustomPaintId::new(id)?;
        if let Some(fallback) = &fallback {
            fallback.validate()?;
        }
        Ok(Self { id, revision, payload, fallback })
    }
}

impl CustomPaintNode {
    /// Construct an unregistered node for diagnostics or registry admission.
    ///
    /// A `PaintIR` list rejects this value until a matching registry creates
    /// it with [`CustomPaintRegistry::instantiate`].
    ///
    /// # Errors
    ///
    /// Returns an error when geometry, semantics, or the typed payload is
    /// malformed.  Registration and revision compatibility are checked when
    /// the node is admitted by a registry.
    pub fn new(
        registration: CustomPaintRegistration,
        payload: CustomPaintPayload,
        geometry: CustomPaintGeometry,
        semantics: CustomPaintSemantics,
    ) -> Result<Self, CustomPaintError> {
        Self::build(registration, payload, geometry, semantics, None)
    }

    pub(super) fn build(
        registration: CustomPaintRegistration,
        payload: CustomPaintPayload,
        geometry: CustomPaintGeometry,
        semantics: CustomPaintSemantics,
        authority: Option<CustomPaintAuthority>,
    ) -> Result<Self, CustomPaintError> {
        geometry.validate()?;
        semantics.validate()?;
        payload.validate(registration.payload, geometry.bounds)?;
        Ok(Self {
            registration,
            payload,
            geometry,
            semantics,
            stacking: StackingMetadata::default(),
            authority,
        })
    }
}

impl CustomPaintRegistry {
    /// Construct an empty registry.
    #[must_use]
    pub fn new() -> Self {
        Self {
            registrations: BTreeMap::new(),
            authority: CustomPaintAuthority::issue(NonZeroU64::MIN),
        }
    }

    /// Register one versioned typed payload schema.
    ///
    /// # Errors
    ///
    /// Returns an error for an incompatible revision, duplicate identity,
    /// missing fallback, or an exhausted registry bound.
    pub fn register(
        &mut self,
        registration: CustomPaintRegistration,
    ) -> Result<(), CustomPaintError> {
        registration.validate()?;
        if self.registrations.contains_key(registration.id()) {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::DuplicateRegistration,
                format!("custom paint registration {} is already registered", registration.id()),
            ));
        }
        if self.registrations.len() >= MAX_CUSTOM_PAINT_REGISTRATIONS {
            return Err(CustomPaintError::limit(format!(
                "custom paint registry exceeds maximum {MAX_CUSTOM_PAINT_REGISTRATIONS} registrations"
            )));
        }
        self.registrations.insert(registration.id.clone(), registration);
        Ok(())
    }

    /// Return a registration by identity.
    #[must_use]
    pub fn get(&self, id: impl AsRef<str>) -> Option<&CustomPaintRegistration> {
        self.registrations
            .iter()
            .find(|(key, _)| key.as_str() == id.as_ref())
            .map(|(_, value)| value)
    }

    /// Return whether an identity is registered.
    #[must_use]
    pub fn contains(&self, id: impl AsRef<str>) -> bool {
        self.get(id).is_some()
    }

    /// Return registrations in stable identity order.
    pub fn registrations(&self) -> impl Iterator<Item = &CustomPaintRegistration> {
        self.registrations.values()
    }

    /// Return the number of registered extensions.
    #[must_use]
    pub fn len(&self) -> usize {
        self.registrations.len()
    }

    /// Return whether no registrations exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.registrations.is_empty()
    }

    /// Instantiate one registry-owned node from typed data.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is unknown, the revision differs
    /// from the registration, or the node data violates its bounds.
    pub fn instantiate(
        &self,
        id: impl AsRef<str>,
        revision: Revision,
        payload: CustomPaintPayload,
        geometry: CustomPaintGeometry,
        semantics: CustomPaintSemantics,
    ) -> Result<CustomPaintNode, CustomPaintError> {
        let id = CustomPaintId::new(id.as_ref())?;
        let registration = self.registrations.get(&id).ok_or_else(|| {
            CustomPaintError::new(
                CustomPaintErrorKind::UnknownRegistration,
                format!("custom paint registration {id} is unknown"),
            )
        })?;
        if registration.revision != revision {
            return Err(CustomPaintError::new(
                CustomPaintErrorKind::IncompatibleRevision,
                format!(
                    "custom paint node revision {} does not match registration {}",
                    revision, registration.revision
                ),
            ));
        }
        CustomPaintNode::build(
            registration.clone(),
            payload,
            geometry,
            semantics,
            Some(self.authority),
        )
    }

    /// Instantiate one node using separate bounds, clip, and damage values.
    ///
    /// # Errors
    ///
    /// Returns an error when registration lookup or any node admission check
    /// fails.
    #[expect(
        clippy::too_many_arguments,
        reason = "separate geometry fields mirror the typed contract"
    )]
    pub fn node(
        &self,
        id: impl AsRef<str>,
        revision: Revision,
        payload: CustomPaintPayload,
        bounds: PaintRect,
        clip: Option<PaintRect>,
        damage: PaintRect,
        semantics: CustomPaintSemantics,
    ) -> Result<CustomPaintNode, CustomPaintError> {
        self.instantiate(
            id,
            revision,
            payload,
            CustomPaintGeometry::new(bounds, clip, damage),
            semantics,
        )
    }
}

impl Default for CustomPaintRegistry {
    fn default() -> Self {
        Self::new()
    }
}
