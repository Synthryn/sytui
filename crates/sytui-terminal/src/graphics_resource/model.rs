use std::{collections::BTreeMap, fmt, sync::Arc};

use crate::{
    GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind,
    MAX_COMPOSITION_RESOURCES, MAX_GRAPHICS_DIMENSION, MAX_GRAPHICS_PIXELS,
};

use super::{
    admission::GraphicsResourceLimits,
    ids::{GraphicsContentHash, GraphicsResourceKey},
};

/// Number of bytes in the stable content digest.
pub const GRAPHICS_CONTENT_HASH_BYTES: usize = sytui_engine::GRAPHICS_RESOURCE_DIGEST_BYTES;
/// Maximum number of application identities retained by one ledger.
pub const MAX_GRAPHICS_RESOURCE_COUNT: usize = MAX_COMPOSITION_RESOURCES;
/// Maximum bytes in one resource payload.
pub const MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES: usize = 4 * 1024 * 1024;
/// Maximum bytes owned by one resource ledger.
pub const MAX_GRAPHICS_RESOURCE_BYTES: usize = 64 * 1024 * 1024;
/// Maximum width or height of one resource.
pub const MAX_GRAPHICS_RESOURCE_DIMENSION: u32 = MAX_GRAPHICS_DIMENSION;
/// Maximum pixel area of one resource.
pub const MAX_GRAPHICS_RESOURCE_PIXELS: u64 = MAX_GRAPHICS_PIXELS;

/// The resource bound that rejected a configuration or value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsResourceLimit {
    /// Maximum number of resource identities.
    Resources,
    /// Maximum total bytes across unique content.
    Bytes,
    /// Maximum bytes in one content value.
    PayloadBytes,
    /// Maximum width.
    Width,
    /// Maximum height.
    Height,
    /// Maximum pixel area.
    Pixels,
}

/// Checked arithmetic performed by the resource ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsResourceArithmetic {
    /// Width multiplied by height.
    Pixels,
    /// Pixel area multiplied by bytes per pixel.
    Bytes,
    /// Current bytes plus incoming bytes.
    Memory,
    /// The resource generation reached the end of its namespace.
    Generation,
}

/// Stable classification for resource failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsResourceErrorKind {
    /// A configured bound is invalid.
    InvalidLimit,
    /// A resource generation is zero.
    InvalidGeneration,
    /// The format is not admitted by the graphics contract.
    UnknownFormat,
    /// The dimensions are zero or malformed.
    InvalidDimensions,
    /// A dimension exceeds its configured bound.
    DimensionLimitExceeded,
    /// Pixel area exceeds its configured bound.
    PixelLimitExceeded,
    /// Raw bytes do not match the declared format and dimensions.
    RawByteLengthMismatch,
    /// One resource exceeds its payload byte bound.
    PayloadByteLimitExceeded,
    /// The number of identities was exceeded.
    ResourceLimitExceeded,
    /// Total unique content bytes were exceeded.
    MemoryLimitExceeded,
    /// Checked arithmetic failed.
    ArithmeticOverflow,
    /// The generation namespace is exhausted.
    GenerationExhausted,
    /// The backing byte allocation could not be reserved.
    AllocationFailed,
    /// The requested resource identity is not retained.
    Missing,
    /// The requested generation is no longer current.
    StaleGeneration,
    /// A stable identity or content digest was reused for different data.
    IdentityCollision,
    /// A logical reference count could not be incremented.
    ReferenceCountOverflow,
}

/// Error returned by bounded application graphics resource operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsResourceError {
    /// A configured bound is zero or exceeds the hard bound.
    InvalidLimit {
        /// The invalid bound.
        limit: GraphicsResourceLimit,
    },
    /// A resource generation was zero.
    InvalidGeneration,
    /// An unknown encoding was supplied.
    UnknownFormat {
        /// The supplied encoding.
        format: GraphicsEncoding,
    },
    /// Width or height is zero.
    InvalidDimensions {
        /// Supplied width.
        width: u32,
        /// Supplied height.
        height: u32,
    },
    /// A dimension exceeds the configured bound.
    DimensionLimitExceeded {
        /// Axis that exceeded its bound.
        limit: GraphicsResourceLimit,
        /// Supplied dimension.
        actual: u32,
        /// Configured maximum.
        maximum: u32,
    },
    /// Pixel area exceeds the configured bound.
    PixelLimitExceeded {
        /// Supplied area.
        actual: u64,
        /// Configured maximum.
        maximum: u64,
    },
    /// Raw bytes do not match declared dimensions and format.
    RawByteLengthMismatch {
        /// Required raw byte count.
        expected: u64,
        /// Supplied raw byte count.
        actual: usize,
    },
    /// One resource exceeds its payload byte bound.
    PayloadByteLimitExceeded {
        /// Supplied bytes.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// The resource count exceeds the configured bound.
    ResourceLimitExceeded {
        /// Resulting resource count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Total unique content bytes exceed the configured bound.
    MemoryLimitExceeded {
        /// Resulting unique content bytes.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Checked arithmetic failed.
    ArithmeticOverflow {
        /// Operation that overflowed.
        operation: GraphicsResourceArithmetic,
    },
    /// The backing content allocation could not be reserved.
    AllocationFailed {
        /// Requested bytes.
        bytes: usize,
    },
    /// No current resource has this identity.
    Missing {
        /// Missing application identity.
        id: GraphicsResourceId,
    },
    /// A reference belongs to an older or newer resource generation.
    StaleGeneration {
        /// Application identity.
        id: GraphicsResourceId,
        /// Current generation.
        expected: u64,
        /// Supplied generation.
        actual: u64,
    },
    /// An application identity was reused for different metadata or bytes.
    IdentityCollision {
        /// Application identity involved in the collision.
        id: GraphicsResourceId,
    },
    /// A content digest was reused for different bytes with matching metadata.
    ContentHashCollision,
    /// The generation namespace is exhausted.
    GenerationExhausted,
    /// A retained logical reference count would overflow.
    ReferenceCountOverflow {
        /// Application identity involved in the overflow.
        id: GraphicsResourceId,
    },
}

impl GraphicsResourceError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> GraphicsResourceErrorKind {
        match self {
            Self::InvalidLimit { .. } => GraphicsResourceErrorKind::InvalidLimit,
            Self::InvalidGeneration => GraphicsResourceErrorKind::InvalidGeneration,
            Self::UnknownFormat { .. } => GraphicsResourceErrorKind::UnknownFormat,
            Self::InvalidDimensions { .. } => GraphicsResourceErrorKind::InvalidDimensions,
            Self::DimensionLimitExceeded { .. } => {
                GraphicsResourceErrorKind::DimensionLimitExceeded
            }
            Self::PixelLimitExceeded { .. } => GraphicsResourceErrorKind::PixelLimitExceeded,
            Self::RawByteLengthMismatch { .. } => GraphicsResourceErrorKind::RawByteLengthMismatch,
            Self::PayloadByteLimitExceeded { .. } => {
                GraphicsResourceErrorKind::PayloadByteLimitExceeded
            }
            Self::ResourceLimitExceeded { .. } => GraphicsResourceErrorKind::ResourceLimitExceeded,
            Self::MemoryLimitExceeded { .. } => GraphicsResourceErrorKind::MemoryLimitExceeded,
            Self::ArithmeticOverflow { .. } => GraphicsResourceErrorKind::ArithmeticOverflow,
            Self::GenerationExhausted => GraphicsResourceErrorKind::GenerationExhausted,
            Self::AllocationFailed { .. } => GraphicsResourceErrorKind::AllocationFailed,
            Self::Missing { .. } => GraphicsResourceErrorKind::Missing,
            Self::StaleGeneration { .. } => GraphicsResourceErrorKind::StaleGeneration,
            Self::IdentityCollision { .. } | Self::ContentHashCollision => {
                GraphicsResourceErrorKind::IdentityCollision
            }
            Self::ReferenceCountOverflow { .. } => {
                GraphicsResourceErrorKind::ReferenceCountOverflow
            }
        }
    }
}

impl fmt::Display for GraphicsResourceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid graphics resource {limit:?} limit")
            }
            Self::InvalidGeneration => {
                formatter.write_str("graphics resource generation must be non-zero")
            }
            Self::UnknownFormat { format } => {
                write!(formatter, "graphics format {format:?} is unknown")
            }
            Self::InvalidDimensions { width, height } => {
                write!(formatter, "graphics resource dimensions {width}x{height} must be non-zero")
            }
            Self::DimensionLimitExceeded { limit, actual, maximum } => {
                write!(formatter, "graphics resource {limit:?} {actual} exceeds maximum {maximum}")
            }
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics resource pixel area {actual} exceeds maximum {maximum}")
            }
            Self::RawByteLengthMismatch { expected, actual } => {
                write!(
                    formatter,
                    "graphics resource raw byte length {actual} does not match {expected}"
                )
            }
            Self::PayloadByteLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics resource bytes {actual} exceed maximum {maximum}")
            }
            Self::ResourceLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics resource count {actual} exceeds maximum {maximum}")
            }
            Self::MemoryLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics resource memory {actual} exceeds maximum {maximum}")
            }
            Self::ArithmeticOverflow { operation } => {
                write!(formatter, "graphics resource {operation:?} arithmetic overflowed")
            }
            Self::AllocationFailed { bytes } => {
                write!(formatter, "graphics resource allocation of {bytes} bytes failed")
            }
            Self::Missing { id } => write!(formatter, "graphics resource {id:?} is missing"),
            Self::StaleGeneration { id, expected, actual } => write!(
                formatter,
                "graphics resource {id:?} generation {actual} is stale; expected {expected}"
            ),
            Self::IdentityCollision { id } => {
                write!(formatter, "graphics resource identity {id:?} collides with retained data")
            }
            Self::ContentHashCollision => {
                formatter.write_str("graphics resource content hash collides")
            }
            Self::GenerationExhausted => {
                formatter.write_str("graphics resource generation is exhausted")
            }
            Self::ReferenceCountOverflow { id } => {
                write!(formatter, "graphics resource {id:?} reference count overflowed")
            }
        }
    }
}

impl std::error::Error for GraphicsResourceError {}

/// Metadata returned for one current resource without exposing owned bytes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResourceMetadata {
    key: GraphicsResourceKey,
    byte_len: usize,
    references: usize,
    visible: bool,
}

impl GraphicsResourceMetadata {
    /// Return the complete generation-safe key.
    #[must_use]
    pub const fn key(self) -> GraphicsResourceKey {
        self.key
    }

    /// Return the stable application identity.
    #[must_use]
    pub const fn id(self) -> GraphicsResourceId {
        self.key.id()
    }

    /// Return the replacement generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.key.generation()
    }

    /// Return the semantic resource kind.
    #[must_use]
    pub const fn kind(self) -> GraphicsResourceKind {
        self.key.kind()
    }

    /// Return the payload format.
    #[must_use]
    pub const fn format(self) -> GraphicsEncoding {
        self.key.format()
    }

    /// Return the pixel dimensions.
    #[must_use]
    pub const fn dimensions(self) -> GraphicsDimensions {
        self.key.dimensions()
    }

    /// Return the stable content digest.
    #[must_use]
    pub const fn hash(self) -> GraphicsContentHash {
        self.key.hash()
    }

    /// Return the payload byte count.
    #[must_use]
    pub const fn byte_len(self) -> usize {
        self.byte_len
    }

    /// Return the number of logical owners retained for this identity.
    #[must_use]
    pub const fn references(self) -> usize {
        self.references
    }

    /// Return whether this resource is marked visible.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible
    }
}

/// Snapshot of bounded ledger accounting.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct GraphicsResourceLedgerStats {
    /// Number of active application identities.
    pub resources: usize,
    /// Number of logical references across identities.
    pub references: usize,
    /// Number of visible identities.
    pub visible: usize,
    /// Number of unique content blobs.
    pub unique_content: usize,
    /// Bytes owned by unique content blobs.
    pub bytes: usize,
}

#[derive(Clone, Debug)]
pub(super) struct ResourceEntry {
    pub(super) key: GraphicsResourceKey,
    pub(super) byte_len: usize,
    pub(super) references: usize,
    pub(super) visible: bool,
}

#[derive(Clone, Debug)]
pub(super) struct ContentBlob {
    pub(super) kind: GraphicsResourceKind,
    pub(super) format: GraphicsEncoding,
    pub(super) dimensions: GraphicsDimensions,
    pub(super) bytes: Arc<[u8]>,
    pub(super) resources: usize,
}

/// Bounded ledger for immutable application-owned image content.
#[derive(Clone, Debug)]
pub struct GraphicsResourceLedger {
    pub(super) limits: GraphicsResourceLimits,
    pub(super) resources: BTreeMap<GraphicsResourceId, ResourceEntry>,
    pub(super) content: BTreeMap<GraphicsContentHash, Vec<ContentBlob>>,
    pub(super) resident_bytes: usize,
    pub(super) next_generation: u64,
}

pub(super) fn metadata(entry: &ResourceEntry) -> GraphicsResourceMetadata {
    GraphicsResourceMetadata {
        key: entry.key,
        byte_len: entry.byte_len,
        references: entry.references,
        visible: entry.visible,
    }
}
