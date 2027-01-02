use std::hash::Hash;

use crate::kitty_probe::{release_kitty_runtime_image_id, reserve_kitty_runtime_image_id};
use crate::{
    GRAPHICS_CONTENT_HASH_BYTES, GraphicsContentHash, GraphicsDimensions, GraphicsEncoding,
    GraphicsResourceGeneration, GraphicsResourceId, GraphicsResourceKey, GraphicsResourceKind,
    KittyFormat, KittyQueryId,
};

use super::{model::TerminalImageResidencyLedger, validation::TerminalImageResidencyError};

/// Maximum number of terminal image residencies retained by one ledger.
pub const MAX_TERMINAL_IMAGE_RESIDENCIES: usize = 65_536;
/// First image identifier allocated by a default ledger.
pub const DEFAULT_TERMINAL_IMAGE_ID: u32 = 1;
/// Maximum Kitty image identifier represented by this ledger.
pub const MAX_TERMINAL_IMAGE_ID: u32 = u32::MAX;

/// The stable key for one app-resource generation and terminal format.
///
/// The application key contains the immutable content identity and its
/// generation.  The terminal format is deliberately part of this key because
/// one app resource can have several independently uploaded representations.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct TerminalImageResidencyKey {
    resource: GraphicsResourceKey,
    format: KittyFormat,
}

impl Hash for TerminalImageResidencyKey {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        Hash::hash(&self.resource, state);
        self.format.wire().hash(state);
    }
}

impl TerminalImageResidencyKey {
    /// Construct a residency key without taking ownership of application data.
    #[must_use]
    pub const fn new(resource: GraphicsResourceKey, format: KittyFormat) -> Self {
        Self { resource, format }
    }

    /// The key that sorts before every key of the application identity `id`.
    const fn first_of(id: GraphicsResourceId) -> Self {
        let resource = GraphicsResourceKey::new(
            id,
            GraphicsResourceGeneration::FIRST,
            GraphicsResourceKind::Media,
            GraphicsEncoding::Unknown,
            GraphicsDimensions { width: 0, height: 0 },
            GraphicsContentHash::new([0; GRAPHICS_CONTENT_HASH_BYTES]),
        );
        Self::new(resource, KittyFormat::Rgb)
    }

    /// Return the immutable application resource key.
    #[must_use]
    pub const fn resource(self) -> GraphicsResourceKey {
        self.resource
    }

    /// Return the stable application identity.
    #[must_use]
    pub const fn resource_id(self) -> GraphicsResourceId {
        self.resource.id()
    }

    /// Return the application resource generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.resource.generation()
    }

    /// Return the terminal image format.
    #[must_use]
    pub const fn format(self) -> KittyFormat {
        self.format
    }

    /// Return the immutable resource dimensions.
    #[must_use]
    pub const fn dimensions(self) -> GraphicsDimensions {
        self.resource.dimensions()
    }
}

impl TerminalImageResidencyLedger {
    pub(super) fn allocate_id(&mut self) -> Result<KittyQueryId, TerminalImageResidencyError> {
        loop {
            if self.id_exhausted {
                return Err(TerminalImageResidencyError::IdExhausted);
            }
            let image_id = KittyQueryId::new(self.next_id).map_err(|_| {
                self.id_exhausted = true;
                TerminalImageResidencyError::IdExhausted
            })?;
            if self.by_id.contains_key(&image_id) {
                return Err(TerminalImageResidencyError::IdCollision { image_id });
            }
            // Probe ids are process-retained because delayed replies can outlive
            // this session. Skip them while preserving session-local image ids.
            let reserved = reserve_kitty_runtime_image_id(image_id);
            if self.next_id == self.limits.max_id {
                self.id_exhausted = true;
            } else {
                self.next_id += 1;
            }
            if reserved {
                return Ok(image_id);
            }
        }
    }

    /// The residencies of one application identity, whatever their generation and format.
    pub(super) fn keys_of(
        &self,
        id: GraphicsResourceId,
    ) -> impl Iterator<Item = TerminalImageResidencyKey> {
        self.entries
            .range(TerminalImageResidencyKey::first_of(id)..)
            .map(|(key, _)| *key)
            .take_while(move |key| key.resource_id() == id)
    }

    pub(super) fn remove_entry(&mut self, key: TerminalImageResidencyKey) {
        if let Some(entry) = self.entries.remove(&key) {
            self.by_id.remove(&entry.image_id);
            release_kitty_runtime_image_id(entry.image_id);
            self.forget_generation(key.resource_id());
        }
    }
}
