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

    /// [`Self::from_bytes`] that asks `stop` before every `stride` bytes and gives up with
    /// `None` once it answers yes.
    pub(crate) fn from_bytes_until(
        bytes: &[u8],
        stride: usize,
        stop: &mut dyn FnMut() -> bool,
    ) -> Option<Self> {
        // The engine's digest has no resumable form, so its lanes are repeated here; the ledger
        // checks every digest it is handed against the engine's in debug and test builds.
        let mut lanes = [
            0xcbf2_9ce4_8422_2325_u64,
            0x8422_2325_cbf2_9ce4_u64,
            0x9e37_79b1_85eb_ca87_u64,
            0xd6e8_feb8_6659_fd93_u64,
        ];
        for chunk in bytes.chunks(stride.max(1)) {
            if stop() {
                return None;
            }
            for byte in chunk {
                for lane in &mut lanes {
                    *lane = (*lane ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
                }
            }
        }
        let mut digest = [0_u8; GRAPHICS_CONTENT_HASH_BYTES];
        for (bytes, lane) in digest.as_chunks_mut::<8>().0.iter_mut().zip(lanes) {
            bytes.copy_from_slice(&lane.to_le_bytes());
        }
        Some(Self(digest))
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
    pub(crate) const FIRST: Self = Self(NonZeroU64::MIN);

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
        GraphicsEncoding::Unknown => 0,
    }
}
