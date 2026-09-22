use std::num::NonZeroU64;

use sytui_engine::GraphicsResourceContentHash;

use crate::{GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind};

use super::model::{GRAPHICS_CONTENT_HASH_BYTES, GraphicsResourceError};

/// A stable content digest independent from terminal image identifiers.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct GraphicsContentHash([u8; GRAPHICS_CONTENT_HASH_BYTES]);

impl GraphicsContentHash {
    /// Construct a digest from exact bytes.
    #[must_use]
    pub const fn new(bytes: [u8; GRAPHICS_CONTENT_HASH_BYTES]) -> Self {
        Self(bytes)
    }

    /// Hash an arbitrary byte sequence with the ledger's deterministic digest.
    #[must_use]
    pub fn from_bytes(bytes: &[u8]) -> Self {
        Self(GraphicsResourceContentHash::from_bytes(bytes).as_bytes())
    }

    /// Return the digest bytes.
    #[must_use]
    pub const fn as_bytes(self) -> [u8; GRAPHICS_CONTENT_HASH_BYTES] {
        self.0
    }
}

/// A non-zero replacement generation allocated by one ledger.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct GraphicsResourceGeneration(NonZeroU64);

impl GraphicsResourceGeneration {
    /// Construct a non-zero generation.
    ///
    /// # Errors
    ///
    /// Returns [`GraphicsResourceError::InvalidGeneration`] for zero.
    pub const fn new(value: u64) -> Result<Self, GraphicsResourceError> {
        match NonZeroU64::new(value) {
            Some(value) => Ok(Self(value)),
            None => Err(GraphicsResourceError::InvalidGeneration),
        }
    }

    /// Return the numeric generation.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// Complete immutable key for one retained application resource generation.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct GraphicsResourceKey {
    id: GraphicsResourceId,
    generation: GraphicsResourceGeneration,
    kind: GraphicsResourceKind,
    format: GraphicsEncoding,
    dimensions: GraphicsDimensions,
    hash: GraphicsContentHash,
}

impl GraphicsResourceKey {
    /// Construct a key from validated resource metadata.
    #[must_use]
    pub const fn new(
        id: GraphicsResourceId,
        generation: GraphicsResourceGeneration,
        kind: GraphicsResourceKind,
        format: GraphicsEncoding,
        dimensions: GraphicsDimensions,
        hash: GraphicsContentHash,
    ) -> Self {
        Self { id, generation, kind, format, dimensions, hash }
    }

    /// Return the stable application identity.
    #[must_use]
    pub const fn id(self) -> GraphicsResourceId {
        self.id
    }

    /// Return the replacement generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation.get()
    }

    /// Return the semantic resource kind.
    #[must_use]
    pub const fn kind(self) -> GraphicsResourceKind {
        self.kind
    }

    /// Return the payload format.
    #[must_use]
    pub const fn format(self) -> GraphicsEncoding {
        self.format
    }

    /// Return the pixel dimensions.
    #[must_use]
    pub const fn dimensions(self) -> GraphicsDimensions {
        self.dimensions
    }

    /// Return the stable content digest.
    #[must_use]
    pub const fn hash(self) -> GraphicsContentHash {
        self.hash
    }
}

impl Ord for GraphicsResourceKey {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.id
            .cmp(&other.id)
            .then_with(|| self.generation.cmp(&other.generation))
            .then_with(|| kind_code(self.kind).cmp(&kind_code(other.kind)))
            .then_with(|| format_code(self.format).cmp(&format_code(other.format)))
            .then_with(|| self.dimensions.width.cmp(&other.dimensions.width))
            .then_with(|| self.dimensions.height.cmp(&other.dimensions.height))
            .then_with(|| self.hash.cmp(&other.hash))
    }
}

impl PartialOrd for GraphicsResourceKey {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

const fn kind_code(kind: GraphicsResourceKind) -> u8 {
    match kind {
        GraphicsResourceKind::Media => 1,
        GraphicsResourceKind::Composition => 2,
    }
}

const fn format_code(format: GraphicsEncoding) -> u8 {
    match format {
        GraphicsEncoding::RawRgb => 1,
        GraphicsEncoding::RawRgba => 2,
        GraphicsEncoding::Png => 3,
        GraphicsEncoding::Sixel => 4,
        GraphicsEncoding::Iterm2Image => 5,
        GraphicsEncoding::Unknown => 0,
    }
}
