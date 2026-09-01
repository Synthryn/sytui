//! Bounded application-owned graphics resources.
//!
//! The ledger owns immutable image bytes and application identities. It does
//! not contain terminal image IDs, placements, or transfer state; those are
//! session-specific backend concerns.

use std::{collections::BTreeMap, fmt, num::NonZeroU64, sync::Arc};

use crate::{
    GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind,
    MAX_COMPOSITION_RESOURCES, MAX_GRAPHICS_DIMENSION, MAX_GRAPHICS_PIXELS,
};

/// Number of bytes in the stable content digest.
pub const GRAPHICS_CONTENT_HASH_BYTES: usize = 32;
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
        Self(stable_digest(bytes))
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

/// Borrowed input used to admit one application-owned resource.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResourceInput<'a> {
    /// Stable application identity.
    pub id: GraphicsResourceId,
    /// Semantic kind of the resource.
    pub kind: GraphicsResourceKind,
    /// Declared payload format.
    pub format: GraphicsEncoding,
    /// Pixel dimensions supplied by the caller.
    pub dimensions: GraphicsDimensions,
    /// Borrowed payload bytes copied only after admission succeeds.
    pub bytes: &'a [u8],
}

impl<'a> GraphicsResourceInput<'a> {
    /// Construct a borrowed resource description.
    #[must_use]
    pub const fn new(
        id: GraphicsResourceId,
        kind: GraphicsResourceKind,
        format: GraphicsEncoding,
        width: u32,
        height: u32,
        bytes: &'a [u8],
    ) -> Self {
        Self { id, kind, format, dimensions: GraphicsDimensions { width, height }, bytes }
    }
}

/// Configurable bounds for one application graphics resource ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResourceLimits {
    /// Maximum number of resource identities.
    pub max_resources: usize,
    /// Maximum total unique content bytes.
    pub max_bytes: usize,
    /// Maximum bytes in one content value.
    pub max_payload_bytes: usize,
    /// Maximum width.
    pub max_width: u32,
    /// Maximum height.
    pub max_height: u32,
    /// Maximum pixel area.
    pub max_pixels: u64,
}

impl GraphicsResourceLimits {
    /// Construct limits with default dimension and payload bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either supplied bound is zero or exceeds its hard
    /// ledger bound.
    pub fn new(max_resources: usize, max_bytes: usize) -> Result<Self, GraphicsResourceError> {
        let limits = Self {
            max_resources,
            max_bytes,
            max_payload_bytes: max_bytes.min(MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES),
            max_width: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_height: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_pixels: MAX_GRAPHICS_RESOURCE_PIXELS,
        };
        limits.validate().map(|()| limits)
    }

    /// Construct every bound explicitly.
    ///
    /// # Errors
    ///
    /// Returns an error when a supplied bound is zero or exceeds its hard
    /// ledger bound.
    pub fn with_bounds(
        max_resources: usize,
        max_bytes: usize,
        max_payload_bytes: usize,
        max_width: u32,
        max_height: u32,
        max_pixels: u64,
    ) -> Result<Self, GraphicsResourceError> {
        let limits =
            Self { max_resources, max_bytes, max_payload_bytes, max_width, max_height, max_pixels };
        limits.validate().map(|()| limits)
    }

    /// Validate these limits against the hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`GraphicsResourceError::InvalidLimit`] when any bound is zero
    /// or outside the hard bound.
    pub const fn validate(self) -> Result<(), GraphicsResourceError> {
        if self.max_resources == 0 || self.max_resources > MAX_GRAPHICS_RESOURCE_COUNT {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Resources,
            });
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_GRAPHICS_RESOURCE_BYTES {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Bytes,
            });
        }
        if self.max_payload_bytes == 0
            || self.max_payload_bytes > MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES
        {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::PayloadBytes,
            });
        }
        if self.max_width == 0 || self.max_width > MAX_GRAPHICS_RESOURCE_DIMENSION {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Width,
            });
        }
        if self.max_height == 0 || self.max_height > MAX_GRAPHICS_RESOURCE_DIMENSION {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Height,
            });
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_GRAPHICS_RESOURCE_PIXELS {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Pixels,
            });
        }
        Ok(())
    }
}

impl Default for GraphicsResourceLimits {
    fn default() -> Self {
        Self {
            max_resources: MAX_GRAPHICS_RESOURCE_COUNT,
            max_bytes: MAX_GRAPHICS_RESOURCE_BYTES,
            max_payload_bytes: MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES,
            max_width: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_height: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_pixels: MAX_GRAPHICS_RESOURCE_PIXELS,
        }
    }
}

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
struct ResourceEntry {
    key: GraphicsResourceKey,
    byte_len: usize,
    references: usize,
    visible: bool,
}

#[derive(Clone, Debug)]
struct ContentBlob {
    kind: GraphicsResourceKind,
    format: GraphicsEncoding,
    dimensions: GraphicsDimensions,
    bytes: Arc<[u8]>,
    resources: usize,
}

/// Bounded ledger for immutable application-owned image content.
#[derive(Clone, Debug)]
pub struct GraphicsResourceLedger {
    limits: GraphicsResourceLimits,
    resources: BTreeMap<GraphicsResourceId, ResourceEntry>,
    content: BTreeMap<GraphicsContentHash, Vec<ContentBlob>>,
    resident_bytes: usize,
    next_generation: u64,
}

impl Default for GraphicsResourceLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl GraphicsResourceLedger {
    /// Construct an empty ledger with default hard-bounded limits.
    #[must_use]
    pub fn new() -> Self {
        Self {
            limits: GraphicsResourceLimits::default(),
            resources: BTreeMap::new(),
            content: BTreeMap::new(),
            resident_bytes: 0,
            next_generation: 1,
        }
    }

    /// Construct an empty ledger with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` is invalid.
    pub fn with_limits(limits: GraphicsResourceLimits) -> Result<Self, GraphicsResourceError> {
        limits.validate()?;
        Ok(Self { limits, ..Self::new() })
    }

    /// Return the configured bounds.
    #[must_use]
    pub const fn limits(&self) -> GraphicsResourceLimits {
        self.limits
    }

    /// Admit a resource, copying bytes only after all bounds pass.
    ///
    /// Identical content shares one ledger-owned byte buffer. Reusing an
    /// application identity for different content is rejected; call
    /// [`Self::replace`] when a new generation is intended.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata, bounds, collisions, or failed
    /// allocation.
    pub fn insert(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        if let Some(existing) = self.resources.get(&input.id) {
            if entry_matches(existing.key, input, hash, &self.content) {
                let key = existing.key;
                self.retain(key)?;
                return Ok(key);
            }
            return Err(GraphicsResourceError::IdentityCollision { id: input.id });
        }
        if self.resources.len() >= self.limits.max_resources {
            return Err(GraphicsResourceError::ResourceLimitExceeded {
                actual: self.resources.len().saturating_add(1),
                maximum: self.limits.max_resources,
            });
        }

        let content_reused = self.find_content(input, hash)?;
        let generation = self.peek_generation()?;
        if content_reused {
            self.retain_content(hash, input)?;
        } else {
            self.ensure_memory(input.bytes.len())?;
            let bytes = Self::allocate_bytes(input.bytes)?;
            self.add_content(hash, input, bytes);
            self.resident_bytes += input.bytes.len();
        }
        let key = GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        );
        self.resources.insert(
            input.id,
            ResourceEntry { key, byte_len: input.bytes.len(), references: 1, visible: false },
        );
        self.commit_generation(generation);
        Ok(key)
    }

    /// Replace the current generation for an application identity.
    ///
    /// Replacing with identical content is idempotent. A changed resource
    /// receives a fresh generation while preserving its owner and visibility
    /// counts; every previous key becomes stale.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is missing, bounds fail, a digest
    /// collides, or allocation fails.
    pub fn replace(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        let Some(current) = self.resources.get(&input.id) else {
            return Err(GraphicsResourceError::Missing { id: input.id });
        };
        let current_key = current.key;
        let current_references = current.references;
        let current_visible = current.visible;
        if entry_matches(current_key, input, hash, &self.content) {
            return Ok(current_key);
        }

        let content_reused = self.find_content(input, hash)?;
        let old_content_unique = self.content_is_unique(current_key);
        let new_content_bytes = if content_reused { 0 } else { input.bytes.len() };
        let projected = self
            .resident_bytes
            .checked_sub(old_content_unique)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?
            .checked_add(new_content_bytes)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?;
        if projected > self.limits.max_bytes {
            return Err(GraphicsResourceError::MemoryLimitExceeded {
                actual: projected,
                maximum: self.limits.max_bytes,
            });
        }
        let generation = self.peek_generation()?;
        if content_reused {
            self.retain_content(hash, input)?;
        } else {
            let bytes = Self::allocate_bytes(input.bytes)?;
            self.remove_content(current_key);
            self.add_content(hash, input, bytes);
        }
        if content_reused {
            self.remove_content(current_key);
        }
        let key = GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        );
        self.resources.insert(
            input.id,
            ResourceEntry {
                key,
                byte_len: input.bytes.len(),
                references: current_references,
                visible: current_visible,
            },
        );
        self.resident_bytes = projected;
        self.commit_generation(generation);
        Ok(key)
    }

    /// Return metadata for an exact current key without exposing owned bytes.
    ///
    /// # Errors
    ///
    /// Returns `Missing`, `StaleGeneration`, or `IdentityCollision` when the
    /// key is not the exact current key.
    pub fn lookup(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<GraphicsResourceMetadata, GraphicsResourceError> {
        let entry = self.lookup_entry(key)?;
        Ok(metadata(entry))
    }

    pub(crate) fn validate_replacement(
        &self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<(), GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        let current =
            self.resources.get(&input.id).ok_or(GraphicsResourceError::Missing { id: input.id })?;
        if entry_matches(current.key, input, hash, &self.content) {
            return Ok(());
        }
        let content_reused = self.find_content(input, hash)?;
        let old_content_unique = self.content_is_unique(current.key);
        let new_content_bytes = if content_reused { 0 } else { input.bytes.len() };
        let projected = self
            .resident_bytes
            .checked_sub(old_content_unique)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?
            .checked_add(new_content_bytes)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?;
        if projected > self.limits.max_bytes {
            return Err(GraphicsResourceError::MemoryLimitExceeded {
                actual: projected,
                maximum: self.limits.max_bytes,
            });
        }
        self.peek_generation().map(|_| ())
    }

    pub(crate) fn replacement_key(
        &self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        let current =
            self.resources.get(&input.id).ok_or(GraphicsResourceError::Missing { id: input.id })?;
        if entry_matches(current.key, input, hash, &self.content) {
            return Ok(current.key);
        }
        self.validate_replacement(input)?;
        let generation = self.peek_generation()?;
        Ok(GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        ))
    }

    /// Return immutable bytes borrowed from the ledger for an exact current key.
    ///
    /// The returned slice cannot outlive `self`, so removal or clearing cannot
    /// leave an externally owned payload behind.
    ///
    /// # Errors
    ///
    /// Returns the same lookup errors as [`Self::lookup`].
    pub fn bytes(&self, key: GraphicsResourceKey) -> Result<&[u8], GraphicsResourceError> {
        let entry = self.lookup_entry(key)?;
        self.content_bytes(entry.key)
    }

    /// Add one logical owner to a current resource.
    ///
    /// # Errors
    ///
    /// Returns a lookup error for a stale key or when the reference count would
    /// overflow.
    pub fn retain(&mut self, key: GraphicsResourceKey) -> Result<(), GraphicsResourceError> {
        let id = self.lookup_entry(key)?.key.id();
        let entry = self.resources.get_mut(&id).ok_or(GraphicsResourceError::Missing { id })?;
        entry.references = entry
            .references
            .checked_add(1)
            .ok_or(GraphicsResourceError::ReferenceCountOverflow { id })?;
        Ok(())
    }

    /// Release one logical owner and reclaim content at zero references.
    ///
    /// # Errors
    ///
    /// Returns a lookup error when `key` is stale or missing.
    pub fn release(&mut self, key: GraphicsResourceKey) -> Result<(), GraphicsResourceError> {
        let current = self.lookup_entry(key)?.key;
        let remove = self.resources.get(&current.id()).is_some_and(|entry| entry.references == 1);
        if !remove {
            let entry = self
                .resources
                .get_mut(&current.id())
                .ok_or(GraphicsResourceError::Missing { id: current.id() })?;
            entry.references -= 1;
            return Ok(());
        }
        self.resources.remove(&current.id());
        self.remove_content(current);
        Ok(())
    }

    /// Mark a current resource visible or hidden without changing ownership.
    ///
    /// # Errors
    ///
    /// Returns a lookup error when `key` is stale or missing.
    pub fn set_visible(
        &mut self,
        key: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), GraphicsResourceError> {
        let id = self.lookup_entry(key)?.key.id();
        let entry = self.resources.get_mut(&id).ok_or(GraphicsResourceError::Missing { id })?;
        entry.visible = visible;
        Ok(())
    }

    /// Iterate metadata in stable application identity order.
    pub fn resources(&self) -> impl Iterator<Item = GraphicsResourceMetadata> + '_ {
        self.resources.values().map(metadata)
    }

    /// Iterate visible metadata in stable application identity order.
    pub fn visible_resources(&self) -> impl Iterator<Item = GraphicsResourceMetadata> + '_ {
        self.resources.values().filter(|entry| entry.visible).map(metadata)
    }

    /// Return the number of active application identities.
    #[must_use]
    pub fn len(&self) -> usize {
        self.resources.len()
    }

    /// Return whether no identities are active.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.resources.is_empty()
    }

    /// Return bytes owned by unique content blobs.
    #[must_use]
    pub const fn resident_bytes(&self) -> usize {
        self.resident_bytes
    }

    /// Return bounded ledger accounting.
    #[must_use]
    pub fn stats(&self) -> GraphicsResourceLedgerStats {
        let mut stats = GraphicsResourceLedgerStats {
            resources: self.resources.len(),
            unique_content: self.content.values().map(Vec::len).sum(),
            bytes: self.resident_bytes,
            ..GraphicsResourceLedgerStats::default()
        };
        for entry in self.resources.values() {
            stats.references = stats.references.saturating_add(entry.references);
            if entry.visible {
                stats.visible = stats.visible.saturating_add(1);
            }
        }
        stats
    }

    /// Remove all active resources while retaining the generation namespace.
    pub fn clear(&mut self) {
        self.resources.clear();
        self.content.clear();
        self.resident_bytes = 0;
    }

    fn lookup_entry(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<&ResourceEntry, GraphicsResourceError> {
        let Some(entry) = self.resources.get(&key.id()) else {
            return Err(GraphicsResourceError::Missing { id: key.id() });
        };
        if entry.key.generation() != key.generation() {
            return Err(GraphicsResourceError::StaleGeneration {
                id: key.id(),
                expected: entry.key.generation(),
                actual: key.generation(),
            });
        }
        if entry.key != key {
            return Err(GraphicsResourceError::IdentityCollision { id: key.id() });
        }
        Ok(entry)
    }

    fn validate_input(
        &self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsContentHash, GraphicsResourceError> {
        if !input.format.is_known() {
            return Err(GraphicsResourceError::UnknownFormat { format: input.format });
        }
        let width = input.dimensions.width;
        let height = input.dimensions.height;
        if width == 0 || height == 0 {
            return Err(GraphicsResourceError::InvalidDimensions { width, height });
        }
        if width > self.limits.max_width {
            return Err(GraphicsResourceError::DimensionLimitExceeded {
                limit: GraphicsResourceLimit::Width,
                actual: width,
                maximum: self.limits.max_width,
            });
        }
        if height > self.limits.max_height {
            return Err(GraphicsResourceError::DimensionLimitExceeded {
                limit: GraphicsResourceLimit::Height,
                actual: height,
                maximum: self.limits.max_height,
            });
        }
        let pixels = u64::from(width).checked_mul(u64::from(height)).ok_or(
            GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Pixels,
            },
        )?;
        if pixels > self.limits.max_pixels {
            return Err(GraphicsResourceError::PixelLimitExceeded {
                actual: pixels,
                maximum: self.limits.max_pixels,
            });
        }
        let bytes = input.bytes.len();
        if bytes == 0 || bytes > self.limits.max_payload_bytes {
            return Err(GraphicsResourceError::PayloadByteLimitExceeded {
                actual: bytes,
                maximum: self.limits.max_payload_bytes,
            });
        }
        if let Some(bytes_per_pixel) = input.format.bytes_per_pixel() {
            let expected = pixels.checked_mul(bytes_per_pixel).ok_or(
                GraphicsResourceError::ArithmeticOverflow {
                    operation: GraphicsResourceArithmetic::Bytes,
                },
            )?;
            if expected != u64::try_from(bytes).unwrap_or(u64::MAX) {
                return Err(GraphicsResourceError::RawByteLengthMismatch {
                    expected,
                    actual: bytes,
                });
            }
        }
        Ok(GraphicsContentHash::from_bytes(input.bytes))
    }

    fn find_content(
        &self,
        input: GraphicsResourceInput<'_>,
        hash: GraphicsContentHash,
    ) -> Result<bool, GraphicsResourceError> {
        let Some(blobs) = self.content.get(&hash) else { return Ok(false) };
        for blob in blobs {
            let same_metadata = blob.kind == input.kind
                && blob.format == input.format
                && blob.dimensions == input.dimensions;
            if same_metadata && blob.bytes.as_ref() == input.bytes {
                return Ok(true);
            }
            if same_metadata {
                return Err(GraphicsResourceError::ContentHashCollision);
            }
        }
        Ok(false)
    }

    fn content_bytes(&self, key: GraphicsResourceKey) -> Result<&[u8], GraphicsResourceError> {
        let Some(blobs) = self.content.get(&key.hash()) else {
            return Err(GraphicsResourceError::IdentityCollision { id: key.id() });
        };
        blobs
            .iter()
            .find(|blob| {
                blob.kind == key.kind()
                    && blob.format == key.format()
                    && blob.dimensions == key.dimensions()
            })
            .map(|blob| blob.bytes.as_ref())
            .ok_or(GraphicsResourceError::IdentityCollision { id: key.id() })
    }

    fn allocate_bytes(bytes: &[u8]) -> Result<Arc<[u8]>, GraphicsResourceError> {
        let mut owned = Vec::new();
        owned
            .try_reserve_exact(bytes.len())
            .map_err(|_| GraphicsResourceError::AllocationFailed { bytes: bytes.len() })?;
        owned.extend_from_slice(bytes);
        Ok(Arc::from(owned.into_boxed_slice()))
    }

    fn ensure_memory(&self, bytes: usize) -> Result<(), GraphicsResourceError> {
        let actual = self.resident_bytes.checked_add(bytes).ok_or(
            GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            },
        )?;
        if actual > self.limits.max_bytes {
            return Err(GraphicsResourceError::MemoryLimitExceeded {
                actual,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(())
    }

    fn peek_generation(&self) -> Result<GraphicsResourceGeneration, GraphicsResourceError> {
        if self.next_generation == 0 {
            return Err(GraphicsResourceError::GenerationExhausted);
        }
        GraphicsResourceGeneration::new(self.next_generation)
    }

    fn commit_generation(&mut self, generation: GraphicsResourceGeneration) {
        self.next_generation = generation.get().checked_add(1).unwrap_or(0);
    }

    fn add_content(
        &mut self,
        hash: GraphicsContentHash,
        input: GraphicsResourceInput<'_>,
        bytes: Arc<[u8]>,
    ) {
        self.content.entry(hash).or_default().push(ContentBlob {
            kind: input.kind,
            format: input.format,
            dimensions: input.dimensions,
            bytes,
            resources: 1,
        });
    }

    fn retain_content(
        &mut self,
        hash: GraphicsContentHash,
        input: GraphicsResourceInput<'_>,
    ) -> Result<(), GraphicsResourceError> {
        let Some(blobs) = self.content.get_mut(&hash) else {
            return Err(GraphicsResourceError::ContentHashCollision);
        };
        let Some(blob) = blobs.iter_mut().find(|blob| {
            blob.kind == input.kind
                && blob.format == input.format
                && blob.dimensions == input.dimensions
                && blob.bytes.as_ref() == input.bytes
        }) else {
            return Err(GraphicsResourceError::ContentHashCollision);
        };
        blob.resources =
            blob.resources.checked_add(1).ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?;
        Ok(())
    }

    fn content_is_unique(&self, key: GraphicsResourceKey) -> usize {
        self.content
            .get(&key.hash())
            .and_then(|blobs| {
                blobs.iter().find(|blob| {
                    blob.kind == key.kind()
                        && blob.format == key.format()
                        && blob.dimensions == key.dimensions()
                })
            })
            .filter(|blob| blob.resources == 1)
            .map_or(0, |blob| blob.bytes.len())
    }

    fn remove_content(&mut self, key: GraphicsResourceKey) {
        let mut remove_hash = false;
        if let Some(blobs) = self.content.get_mut(&key.hash()) {
            if let Some(index) = blobs.iter().position(|blob| {
                blob.kind == key.kind()
                    && blob.format == key.format()
                    && blob.dimensions == key.dimensions()
            }) {
                if blobs[index].resources > 1 {
                    blobs[index].resources -= 1;
                } else {
                    let blob = blobs.remove(index);
                    self.resident_bytes -= blob.bytes.len();
                    remove_hash = blobs.is_empty();
                }
            }
        }
        if remove_hash {
            self.content.remove(&key.hash());
        }
    }
}

fn metadata(entry: &ResourceEntry) -> GraphicsResourceMetadata {
    GraphicsResourceMetadata {
        key: entry.key,
        byte_len: entry.byte_len,
        references: entry.references,
        visible: entry.visible,
    }
}

fn entry_matches(
    key: GraphicsResourceKey,
    input: GraphicsResourceInput<'_>,
    hash: GraphicsContentHash,
    content: &BTreeMap<GraphicsContentHash, Vec<ContentBlob>>,
) -> bool {
    key.kind() == input.kind
        && key.format() == input.format
        && key.dimensions() == input.dimensions
        && key.hash() == hash
        && content.get(&hash).is_some_and(|blobs| {
            blobs.iter().any(|blob| {
                blob.kind == input.kind
                    && blob.format == input.format
                    && blob.dimensions == input.dimensions
                    && blob.bytes.as_ref() == input.bytes
            })
        })
}

fn stable_digest(bytes: &[u8]) -> [u8; GRAPHICS_CONTENT_HASH_BYTES] {
    let mut lanes = [
        0xcbf2_9ce4_8422_2325_u64,
        0x8422_2325_cbf2_9ce4_u64,
        0x9e37_79b1_85eb_ca87_u64,
        0xd6e8_feb8_6659_fd93_u64,
    ];
    for byte in bytes {
        for lane in &mut lanes {
            *lane = (*lane ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    let mut digest = [0_u8; GRAPHICS_CONTENT_HASH_BYTES];
    for (index, lane) in lanes.into_iter().enumerate() {
        digest[index * 8..(index + 1) * 8].copy_from_slice(&lane.to_le_bytes());
    }
    digest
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

#[cfg(test)]
mod tests {
    use super::*;

    fn id(value: u64) -> GraphicsResourceId {
        GraphicsResourceId::new(value).expect("id")
    }

    fn rgba(value: u64, bytes: &[u8]) -> GraphicsResourceInput<'_> {
        GraphicsResourceInput::new(
            id(value),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            bytes,
        )
    }

    #[test]
    fn identical_content_deduplicates_without_terminal_identity() {
        let mut ledger = GraphicsResourceLedger::new();
        let mut source = [1, 2, 3, 4];
        let same = source;
        let first = ledger.insert(rgba(1, &source)).expect("first");
        source[0] = 9;
        let second = ledger.insert(rgba(2, &same)).expect("second");

        assert_ne!(first.id(), second.id());
        assert_eq!(first.hash(), second.hash());
        assert_eq!(ledger.len(), 2);
        assert_eq!(ledger.stats().unique_content, 1);
        assert_eq!(ledger.resident_bytes(), same.len());
        assert_eq!(ledger.bytes(first).expect("bytes"), [1, 2, 3, 4]);
    }

    #[test]
    fn replacement_fences_stale_generation_and_preserves_metadata() {
        let mut ledger = GraphicsResourceLedger::with_limits(
            GraphicsResourceLimits::with_bounds(2, 8, 8, 2, 2, 4).expect("limits"),
        )
        .expect("ledger");
        let old = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("old");
        ledger.set_visible(old, true).expect("visible");
        ledger.retain(old).expect("retain");
        let new = ledger.replace(rgba(1, &[5, 6, 7, 8])).expect("new");

        assert_eq!(new.generation(), old.generation() + 1);
        assert!(matches!(ledger.lookup(old), Err(GraphicsResourceError::StaleGeneration { .. })));
        let metadata = ledger.lookup(new).expect("metadata");
        assert_eq!(metadata.references(), 2);
        assert!(metadata.is_visible());
        assert_eq!(ledger.bytes(new).expect("bytes"), [5, 6, 7, 8]);
    }

    #[test]
    fn release_and_clear_reclaim_only_ledger_owned_payloads() {
        let mut ledger = GraphicsResourceLedger::new();
        let first = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
        let second = ledger.insert(rgba(2, &[1, 2, 3, 4])).expect("second");
        ledger.release(first).expect("release first");
        assert_eq!(ledger.resident_bytes(), 4);
        assert_eq!(ledger.bytes(second).expect("shared bytes"), [1, 2, 3, 4]);
        ledger.clear();
        assert!(ledger.is_empty());
        assert_eq!(ledger.resident_bytes(), 0);
        assert!(matches!(ledger.lookup(second), Err(GraphicsResourceError::Missing { .. })));
    }

    #[test]
    fn remove_then_reinsert_never_reuses_generation() {
        let mut ledger = GraphicsResourceLedger::new();
        let first = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
        ledger.release(first).expect("release");
        let second = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("second");
        assert!(second.generation() > first.generation());
        assert!(matches!(ledger.lookup(first), Err(GraphicsResourceError::StaleGeneration { .. })));
    }

    #[test]
    fn hostile_bounds_and_identity_collisions_fail_closed() {
        let limits = GraphicsResourceLimits::with_bounds(1, 4, 4, 1, 1, 1).expect("limits");
        let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
        assert_eq!(
            ledger.insert(rgba(1, &[1, 2, 3])).expect_err("raw length"),
            GraphicsResourceError::RawByteLengthMismatch { expected: 4, actual: 3 }
        );
        assert_eq!(ledger.len(), 0);
        ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
        assert_eq!(
            ledger.insert(rgba(1, &[5, 6, 7, 8])).expect_err("identity collision").kind(),
            GraphicsResourceErrorKind::IdentityCollision
        );
        assert_eq!(ledger.len(), 1);
    }

    #[test]
    fn generation_and_dimension_inputs_fail_before_retention() {
        assert_eq!(
            GraphicsResourceGeneration::new(0).expect_err("zero generation"),
            GraphicsResourceError::InvalidGeneration
        );
        let limits = GraphicsResourceLimits::with_bounds(1, 4, 4, 1, 1, 1).expect("limits");
        let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
        assert_eq!(
            ledger
                .insert(GraphicsResourceInput::new(
                    id(1),
                    GraphicsResourceKind::Media,
                    GraphicsEncoding::Png,
                    2,
                    1,
                    &[1],
                ))
                .expect_err("dimension"),
            GraphicsResourceError::DimensionLimitExceeded {
                limit: GraphicsResourceLimit::Width,
                actual: 2,
                maximum: 1,
            }
        );
        assert!(ledger.is_empty());
    }
}
