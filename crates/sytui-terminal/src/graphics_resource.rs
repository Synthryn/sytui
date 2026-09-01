//! Bounded application-owned graphics resources.
//!
//! The ledger owns immutable image bytes and their application identities. It
//! deliberately does not contain terminal image IDs, placements, or transfer
//! state; those are session-specific concerns of the graphics backend.

use std::{collections::BTreeMap, fmt, num::NonZeroU64, sync::Arc};

use crate::{
    GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind,
    MAX_COMPOSITION_RESOURCES, MAX_GRAPHICS_DIMENSION, MAX_GRAPHICS_PIXELS,
};

/// Number of bytes in the stable content digest.
pub const GRAPHICS_CONTENT_HASH_BYTES: usize = 32;
/// Maximum number of application resources retained by one ledger.
pub const MAX_APPLICATION_GRAPHICS_RESOURCES: usize = MAX_COMPOSITION_RESOURCES;
/// Maximum bytes in one application resource.
pub const MAX_APPLICATION_GRAPHICS_RESOURCE_BYTES: usize = 4 * 1024 * 1024;
/// Maximum bytes owned by one application resource ledger.
pub const MAX_APPLICATION_GRAPHICS_BYTES: usize = 64 * 1024 * 1024;
/// Maximum resident bytes owned by one application resource ledger.
pub const MAX_APPLICATION_GRAPHICS_MEMORY_BYTES: usize = MAX_APPLICATION_GRAPHICS_BYTES;
/// Maximum width or height of one application resource.
pub const MAX_APPLICATION_GRAPHICS_DIMENSION: u32 = MAX_GRAPHICS_DIMENSION;
/// Maximum pixel area of one application resource.
pub const MAX_APPLICATION_GRAPHICS_PIXELS: u64 = MAX_GRAPHICS_PIXELS;

/// Aliases that keep resource bounds discoverable beside the graphics
/// capability bounds.
pub const MAX_GRAPHICS_RESOURCE_COUNT: usize = MAX_APPLICATION_GRAPHICS_RESOURCES;
/// Alias for [`MAX_APPLICATION_GRAPHICS_BYTES`].
pub const MAX_GRAPHICS_RESOURCE_BYTES: usize = MAX_APPLICATION_GRAPHICS_BYTES;
/// Alias for [`MAX_APPLICATION_GRAPHICS_MEMORY_BYTES`].
pub const MAX_GRAPHICS_RESOURCE_MEMORY_BYTES: usize = MAX_APPLICATION_GRAPHICS_MEMORY_BYTES;

/// The limit that rejected an application resource configuration or value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsResourceLimit {
    /// Maximum number of resource identities.
    Resources,
    /// Maximum total bytes across unique content.
    Bytes,
    /// Maximum bytes in one content value.
    ResourceBytes,
    /// Maximum width.
    Width,
    /// Maximum height.
    Height,
    /// Maximum pixel area.
    Pixels,
}

/// Checked arithmetic performed by the application resource ledger.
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

/// Stable classification for application resource failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsResourceErrorKind {
    /// A configured bound is invalid.
    InvalidLimit,
    /// A resource generation is zero.
    InvalidGeneration,
    /// The format is not admitted by the graphics contract.
    UnknownFormat,
    /// The dimensions are zero or otherwise malformed.
    InvalidDimensions,
    /// A dimension exceeds its configured bound.
    DimensionLimitExceeded,
    /// Pixel area exceeds its configured bound.
    PixelLimitExceeded,
    /// Raw bytes do not match the declared format and dimensions.
    RawByteLengthMismatch,
    /// A resource byte bound was exceeded.
    ResourceByteLimitExceeded,
    /// The number of identities was exceeded.
    ResourceLimitExceeded,
    /// Total unique content bytes were exceeded.
    MemoryLimitExceeded,
    /// Checked arithmetic failed.
    ArithmeticOverflow,
    /// The ledger's generation namespace is exhausted.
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
    /// Raw bytes do not match the declared dimensions and format.
    RawByteLengthMismatch {
        /// Required raw byte count.
        expected: u64,
        /// Supplied raw byte count.
        actual: usize,
    },
    /// One resource exceeds its byte bound.
    ResourceByteLimitExceeded {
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
        /// Current generation, when one exists.
        expected: u64,
        /// Supplied generation.
        actual: u64,
    },
    /// An identity was reused for different metadata or bytes.
    IdentityCollision {
        /// Application identity involved in the collision.
        id: GraphicsResourceId,
    },
    /// A content digest was reused for different metadata or bytes.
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
            Self::ResourceByteLimitExceeded { .. } => {
                GraphicsResourceErrorKind::ResourceByteLimitExceeded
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
            Self::ResourceByteLimitExceeded { actual, maximum } => {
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
    /// Construct a digest from its exact bytes.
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

    /// Return the digest as a borrowed byte slice.
    #[must_use]
    pub const fn as_slice(&self) -> &[u8; GRAPHICS_CONTENT_HASH_BYTES] {
        &self.0
    }
}

impl fmt::Display for GraphicsContentHash {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        for byte in self.0 {
            write!(formatter, "{byte:02x}")?;
        }
        Ok(())
    }
}

impl AsRef<[u8]> for GraphicsContentHash {
    fn as_ref(&self) -> &[u8] {
        self.0.as_slice()
    }
}

/// A non-zero replacement generation allocated by one application ledger.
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

    /// Alias for [`Self::get`].
    #[must_use]
    pub const fn value(self) -> u64 {
        self.get()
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

    /// Alias for [`Self::id`].
    #[must_use]
    pub const fn resource_id(self) -> GraphicsResourceId {
        self.id()
    }

    /// Return the replacement generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation.get()
    }

    /// Return the typed replacement generation.
    #[must_use]
    pub const fn generation_id(self) -> GraphicsResourceGeneration {
        self.generation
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

    /// Alias for [`Self::hash`].
    #[must_use]
    pub const fn content_hash(self) -> GraphicsContentHash {
        self.hash()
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

    /// Construct a raw RGBA resource description.
    #[must_use]
    pub const fn rgba(
        id: GraphicsResourceId,
        kind: GraphicsResourceKind,
        width: u32,
        height: u32,
        bytes: &'a [u8],
    ) -> Self {
        Self::new(id, kind, GraphicsEncoding::RawRgba, width, height, bytes)
    }

    /// Construct a raw RGB resource description.
    #[must_use]
    pub const fn rgb(
        id: GraphicsResourceId,
        kind: GraphicsResourceKind,
        width: u32,
        height: u32,
        bytes: &'a [u8],
    ) -> Self {
        Self::new(id, kind, GraphicsEncoding::RawRgb, width, height, bytes)
    }

    /// Return the payload byte count.
    #[must_use]
    pub const fn byte_len(self) -> usize {
        self.bytes.len()
    }
}

/// Alias emphasizing that input is application-owned rather than terminal-
/// resident.
pub type ApplicationGraphicsResourceInput<'a> = GraphicsResourceInput<'a>;
/// Alias for callers that use descriptor terminology.
pub type GraphicsResourceDescriptor<'a> = GraphicsResourceInput<'a>;
/// Alias for the format already used by the graphics capability contract.
pub type GraphicsResourceFormat = GraphicsEncoding;

/// Configurable bounds for one application graphics resource ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResourceLimits {
    /// Maximum number of resource identities.
    pub max_resources: usize,
    /// Maximum total unique content bytes.
    pub max_bytes: usize,
    /// Maximum bytes in one content value.
    pub max_resource_bytes: usize,
    /// Maximum width.
    pub max_width: u32,
    /// Maximum height.
    pub max_height: u32,
    /// Maximum pixel area.
    pub max_pixels: u64,
}

impl GraphicsResourceLimits {
    /// Construct limits with the default dimension and per-resource bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either supplied bound is zero or exceeds the hard
    /// ledger bound.
    pub fn new(max_resources: usize, max_bytes: usize) -> Result<Self, GraphicsResourceError> {
        let limits = Self {
            max_resources,
            max_bytes,
            max_resource_bytes: max_bytes.min(MAX_APPLICATION_GRAPHICS_RESOURCE_BYTES),
            max_width: MAX_APPLICATION_GRAPHICS_DIMENSION,
            max_height: MAX_APPLICATION_GRAPHICS_DIMENSION,
            max_pixels: MAX_APPLICATION_GRAPHICS_PIXELS,
        };
        limits.validate().map(|()| limits)
    }

    /// Construct all bounds explicitly.
    ///
    /// # Errors
    ///
    /// Returns an error when a supplied bound is zero or exceeds the hard
    /// bound.
    pub fn with_bounds(
        max_resources: usize,
        max_bytes: usize,
        max_resource_bytes: usize,
        max_width: u32,
        max_height: u32,
        max_pixels: u64,
    ) -> Result<Self, GraphicsResourceError> {
        let limits = Self {
            max_resources,
            max_bytes,
            max_resource_bytes,
            max_width,
            max_height,
            max_pixels,
        };
        limits.validate().map(|()| limits)
    }

    /// Validate these bounds against the ledger hard limits.
    ///
    /// # Errors
    ///
    /// Returns [`GraphicsResourceError::InvalidLimit`] when any bound is zero,
    /// outside the hard bound, or inconsistent with another bound.
    pub const fn validate(self) -> Result<(), GraphicsResourceError> {
        if self.max_resources == 0 || self.max_resources > MAX_APPLICATION_GRAPHICS_RESOURCES {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Resources,
            });
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_APPLICATION_GRAPHICS_BYTES {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Bytes,
            });
        }
        if self.max_resource_bytes == 0
            || self.max_resource_bytes > MAX_APPLICATION_GRAPHICS_RESOURCE_BYTES
        {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::ResourceBytes,
            });
        }
        if self.max_width == 0 || self.max_width > MAX_APPLICATION_GRAPHICS_DIMENSION {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Width,
            });
        }
        if self.max_height == 0 || self.max_height > MAX_APPLICATION_GRAPHICS_DIMENSION {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Height,
            });
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_APPLICATION_GRAPHICS_PIXELS {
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
            max_resources: MAX_APPLICATION_GRAPHICS_RESOURCES,
            max_bytes: MAX_APPLICATION_GRAPHICS_BYTES,
            max_resource_bytes: MAX_APPLICATION_GRAPHICS_RESOURCE_BYTES,
            max_width: MAX_APPLICATION_GRAPHICS_DIMENSION,
            max_height: MAX_APPLICATION_GRAPHICS_DIMENSION,
            max_pixels: MAX_APPLICATION_GRAPHICS_PIXELS,
        }
    }
}

/// One immutable resource record retained by the application ledger.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApplicationGraphicsResource {
    key: GraphicsResourceKey,
    bytes: Arc<[u8]>,
    references: usize,
    visible: bool,
}

impl ApplicationGraphicsResource {
    /// Return the complete identity and metadata key.
    #[must_use]
    pub const fn key(&self) -> GraphicsResourceKey {
        self.key
    }

    /// Return the stable application identity.
    #[must_use]
    pub const fn id(&self) -> GraphicsResourceId {
        self.key.id()
    }

    /// Return the current replacement generation.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.key.generation()
    }

    /// Return the semantic resource kind.
    #[must_use]
    pub const fn kind(&self) -> GraphicsResourceKind {
        self.key.kind()
    }

    /// Return the payload format.
    #[must_use]
    pub const fn format(&self) -> GraphicsEncoding {
        self.key.format()
    }

    /// Return the pixel dimensions.
    #[must_use]
    pub const fn dimensions(&self) -> GraphicsDimensions {
        self.key.dimensions()
    }

    /// Return the stable content digest.
    #[must_use]
    pub const fn hash(&self) -> GraphicsContentHash {
        self.key.hash()
    }

    /// Alias for [`Self::hash`].
    #[must_use]
    pub const fn content_hash(&self) -> GraphicsContentHash {
        self.hash()
    }

    /// Return immutable payload bytes.
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        self.bytes.as_ref()
    }

    /// Alias for [`Self::bytes`].
    #[must_use]
    pub fn data(&self) -> &[u8] {
        self.bytes()
    }

    /// Return the payload byte count.
    #[must_use]
    pub fn byte_len(&self) -> usize {
        self.bytes.len()
    }

    /// Return the number of logical owners retained for this identity.
    #[must_use]
    pub const fn references(&self) -> usize {
        self.references
    }

    /// Alias for [`Self::references`].
    #[must_use]
    pub const fn reference_count(&self) -> usize {
        self.references()
    }

    /// Return whether this resource is marked visible by the application.
    #[must_use]
    pub const fn is_visible(&self) -> bool {
        self.visible
    }

    /// Alias for [`Self::is_visible`].
    #[must_use]
    pub const fn visible(&self) -> bool {
        self.is_visible()
    }
}

/// Snapshot of bounded application graphics ledger accounting.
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
    resources: BTreeMap<GraphicsResourceId, ApplicationGraphicsResource>,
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

    /// Construct an empty ledger with explicit count and byte limits.
    ///
    /// # Errors
    ///
    /// Returns an error when either bound is invalid.
    pub fn with_capacity(
        max_resources: usize,
        max_bytes: usize,
    ) -> Result<Self, GraphicsResourceError> {
        Self::with_limits(GraphicsResourceLimits::new(max_resources, max_bytes)?)
    }

    /// Return the configured bounds.
    #[must_use]
    pub const fn limits(&self) -> GraphicsResourceLimits {
        self.limits
    }

    /// Admit a resource, copying bytes only after all bounds pass.
    ///
    /// Identical content under another application identity shares its owned
    /// byte allocation. Reusing an identity for different content is rejected;
    /// call [`Self::replace`] when a new generation is intended.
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
            if resource_matches(existing, input, hash) {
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

        let existing_content = self.find_content(input, hash)?;
        let content_reused = existing_content.is_some();
        if !content_reused {
            self.ensure_memory(input.bytes.len())?;
        }
        let generation = self.peek_generation()?;
        let bytes = match existing_content {
            Some(bytes) => bytes,
            None => Self::allocate_bytes(input.bytes)?,
        };
        let key = GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        );
        if content_reused {
            self.retain_content(hash, input)?;
        } else {
            self.add_content(hash, input, bytes.clone());
            self.resident_bytes = self.resident_bytes.saturating_add(input.bytes.len());
        }
        self.resources.insert(
            input.id,
            ApplicationGraphicsResource { key, bytes, references: 1, visible: false },
        );
        self.commit_generation(generation);
        Ok(key)
    }

    /// Compatibility spelling for [`Self::insert`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::insert`].
    pub fn insert_resource(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        self.insert(input)
    }

    /// Replace the current generation for an application identity.
    ///
    /// Replacing with identical content is idempotent and retains the current
    /// generation. A changed resource always receives a fresh generation,
    /// making every previous key stale while preserving its owner count.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is missing, stale metadata collides,
    /// bounds fail, or allocation fails.
    pub fn replace(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        let current = self
            .resources
            .get(&input.id)
            .cloned()
            .ok_or(GraphicsResourceError::Missing { id: input.id })?;
        if resource_matches(&current, input, hash) {
            return Ok(current.key);
        }

        let existing_content = self.find_content(input, hash)?;
        let content_reused = existing_content.is_some();
        let old_content_unique = self.content_is_unique(current.key.hash());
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
        let bytes = match existing_content {
            Some(bytes) => bytes,
            None => Self::allocate_bytes(input.bytes)?,
        };
        if content_reused {
            self.retain_content(hash, input)?;
        }
        self.remove_content(
            current.key.hash(),
            current.key.kind(),
            current.key.format(),
            current.key.dimensions(),
        );
        if !content_reused {
            self.add_content(hash, input, Arc::clone(&bytes));
        }
        self.resources.insert(
            input.id,
            ApplicationGraphicsResource {
                key: GraphicsResourceKey::new(
                    input.id,
                    generation,
                    input.kind,
                    input.format,
                    input.dimensions,
                    hash,
                ),
                bytes,
                references: current.references,
                visible: current.visible,
            },
        );
        self.resident_bytes = projected;
        self.commit_generation(generation);
        Ok(self.resources[&input.id].key)
    }

    /// Compatibility spelling for [`Self::replace`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::replace`].
    pub fn replace_resource(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        self.replace(input)
    }

    /// Replace only when `current` is the active complete key.
    ///
    /// # Errors
    ///
    /// Returns a stale or collision error before attempting replacement when
    /// the supplied key is not current.
    pub fn replace_if_current(
        &mut self,
        current: GraphicsResourceKey,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        self.require(current)?;
        if input.id != current.id() {
            return Err(GraphicsResourceError::IdentityCollision { id: input.id });
        }
        self.replace(input)
    }

    /// Insert a new identity or replace an existing one.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::insert`] and [`Self::replace`].
    pub fn upsert(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        if self.resources.contains_key(&input.id) {
            self.replace(input)
        } else {
            self.insert(input)
        }
    }

    /// Return the current immutable resource for a complete key.
    ///
    /// # Errors
    ///
    /// Returns `Missing`, `StaleGeneration`, or `IdentityCollision` when the
    /// key is not the exact current key.
    pub fn lookup(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<&ApplicationGraphicsResource, GraphicsResourceError> {
        let Some(resource) = self.resources.get(&key.id) else {
            return Err(GraphicsResourceError::Missing { id: key.id });
        };
        if resource.generation() != key.generation() {
            return Err(GraphicsResourceError::StaleGeneration {
                id: key.id,
                expected: resource.generation(),
                actual: key.generation(),
            });
        }
        if resource.key != key {
            return Err(GraphicsResourceError::IdentityCollision { id: key.id });
        }
        Ok(resource)
    }

    /// Return a current resource, or `None` for a missing/stale/colliding key.
    #[must_use]
    pub fn get(&self, key: GraphicsResourceKey) -> Option<&ApplicationGraphicsResource> {
        self.lookup(key).ok()
    }

    /// Return the current generation for an application identity.
    #[must_use]
    pub fn resource(&self, id: GraphicsResourceId) -> Option<&ApplicationGraphicsResource> {
        self.resources.get(&id)
    }

    /// Require an exact current key.
    ///
    /// # Errors
    ///
    /// Returns `Missing`, `StaleGeneration`, or `IdentityCollision` when the
    /// key is not the exact current key.
    pub fn require(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<&ApplicationGraphicsResource, GraphicsResourceError> {
        self.lookup(key)
    }

    /// Return whether an exact current key is retained.
    #[must_use]
    pub fn contains(&self, key: GraphicsResourceKey) -> bool {
        self.lookup(key).is_ok()
    }

    /// Add one logical owner to a current resource.
    ///
    /// # Errors
    ///
    /// Returns a lookup error for a stale key or when the reference count
    /// would overflow.
    pub fn retain(&mut self, key: GraphicsResourceKey) -> Result<(), GraphicsResourceError> {
        let resource = self.lookup(key)?;
        let id = resource.id();
        let resource = self.resources.get_mut(&id).ok_or(GraphicsResourceError::Missing { id })?;
        resource.references = resource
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
        let resource = self.lookup(key)?.clone();
        if resource.references > 1 {
            let current = self
                .resources
                .get_mut(&resource.id())
                .ok_or(GraphicsResourceError::Missing { id: resource.id() })?;
            current.references -= 1;
            return Ok(());
        }
        self.resources.remove(&resource.id());
        self.remove_content(
            resource.hash(),
            resource.kind(),
            resource.format(),
            resource.dimensions(),
        );
        Ok(())
    }

    /// Alias for [`Self::release`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::release`].
    pub fn remove(&mut self, key: GraphicsResourceKey) -> Result<(), GraphicsResourceError> {
        self.release(key)
    }

    /// Compatibility spelling for [`Self::remove`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::remove`].
    pub fn remove_resource(
        &mut self,
        key: GraphicsResourceKey,
    ) -> Result<(), GraphicsResourceError> {
        self.remove(key)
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
        let resource = self.lookup(key)?;
        let id = resource.id();
        let current = self.resources.get_mut(&id).ok_or(GraphicsResourceError::Missing { id })?;
        current.visible = visible;
        Ok(())
    }

    /// Alias for [`Self::set_visible`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::set_visible`].
    pub fn mark_visible(
        &mut self,
        key: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), GraphicsResourceError> {
        self.set_visible(key, visible)
    }

    /// Iterate resources in stable application identity order.
    pub fn resources(&self) -> impl Iterator<Item = &ApplicationGraphicsResource> {
        self.resources.values()
    }

    /// Iterate visible resources in stable application identity order.
    pub fn visible_resources(&self) -> impl Iterator<Item = &ApplicationGraphicsResource> {
        self.resources.values().filter(|resource| resource.visible())
    }

    /// Return the number of active application identities.
    #[must_use]
    pub fn len(&self) -> usize {
        self.resources.len()
    }

    /// Alias for [`Self::len`].
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.len()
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

    /// Alias for [`Self::resident_bytes`].
    #[must_use]
    pub const fn memory_bytes(&self) -> usize {
        self.resident_bytes()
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
        for resource in self.resources.values() {
            stats.references = stats.references.saturating_add(resource.references());
            if resource.visible() {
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
        if bytes == 0 {
            return Err(GraphicsResourceError::ResourceByteLimitExceeded {
                actual: 0,
                maximum: self.limits.max_resource_bytes,
            });
        }
        if bytes > self.limits.max_resource_bytes {
            return Err(GraphicsResourceError::ResourceByteLimitExceeded {
                actual: bytes,
                maximum: self.limits.max_resource_bytes,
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
        Ok(resource_hash(input))
    }

    fn find_content(
        &self,
        input: GraphicsResourceInput<'_>,
        hash: GraphicsContentHash,
    ) -> Result<Option<Arc<[u8]>>, GraphicsResourceError> {
        let Some(blobs) = self.content.get(&hash) else { return Ok(None) };
        for blob in blobs {
            if blob.kind == input.kind
                && blob.format == input.format
                && blob.dimensions == input.dimensions
                && blob.bytes.as_ref() == input.bytes
            {
                return Ok(Some(Arc::clone(&blob.bytes)));
            }
        }
        Err(GraphicsResourceError::ContentHashCollision)
    }

    fn allocate_bytes(bytes: &[u8]) -> Result<Arc<[u8]>, GraphicsResourceError> {
        let mut owned = Vec::new();
        owned
            .try_reserve_exact(bytes.len())
            .map_err(|_| GraphicsResourceError::AllocationFailed { bytes: bytes.len() })?;
        owned.extend_from_slice(bytes);
        Ok(Arc::from(owned))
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
        blob.resources = blob.resources.saturating_add(1);
        Ok(())
    }

    fn content_is_unique(&self, hash: GraphicsContentHash) -> usize {
        self.content
            .get(&hash)
            .and_then(|blobs| blobs.first().filter(|blob| blobs.len() == 1 && blob.resources == 1))
            .map_or(0, |blob| blob.bytes.len())
    }

    fn remove_content(
        &mut self,
        hash: GraphicsContentHash,
        kind: GraphicsResourceKind,
        format: GraphicsEncoding,
        dimensions: GraphicsDimensions,
    ) {
        let mut remove_hash = false;
        if let Some(blobs) = self.content.get_mut(&hash) {
            if let Some(index) = blobs.iter().position(|blob| {
                blob.kind == kind && blob.format == format && blob.dimensions == dimensions
            }) {
                if blobs[index].resources > 1 {
                    blobs[index].resources -= 1;
                } else {
                    let blob = blobs.remove(index);
                    self.resident_bytes = self.resident_bytes.saturating_sub(blob.bytes.len());
                    remove_hash = blobs.is_empty();
                }
            }
        }
        if remove_hash {
            self.content.remove(&hash);
        }
    }
}

/// Alias for the application-focused ledger name.
pub type ApplicationGraphicsResourceLedger = GraphicsResourceLedger;
/// Alias for callers that use a shorter ledger name.
pub type GraphicsLedger = GraphicsResourceLedger;
/// Alias for an immutable resource record.
pub type GraphicsResourceRecord = ApplicationGraphicsResource;
/// Alias for the complete generation-safe resource key.
pub type GraphicsResourceRef = GraphicsResourceKey;
/// Alias for the complete generation-safe resource key.
pub type GraphicsResourceHandle = GraphicsResourceKey;
/// Alias for the digest spelling used by content-addressed callers.
pub type ContentHash = GraphicsContentHash;

fn resource_matches(
    resource: &ApplicationGraphicsResource,
    input: GraphicsResourceInput<'_>,
    hash: GraphicsContentHash,
) -> bool {
    resource.kind() == input.kind
        && resource.format() == input.format
        && resource.dimensions() == input.dimensions
        && resource.hash() == hash
        && resource.bytes() == input.bytes
}

fn resource_hash(input: GraphicsResourceInput<'_>) -> GraphicsContentHash {
    let mut digest = [0_u8; GRAPHICS_CONTENT_HASH_BYTES];
    let mut lanes = [
        0xcbf2_9ce4_8422_2325_u64,
        0x8422_2325_cbf2_9ce4_u64,
        0x9e37_79b1_85eb_ca87_u64,
        0xd6e8_feb8_6659_fd93_u64,
    ];
    feed_u8(&mut lanes, kind_code(input.kind));
    feed_u8(&mut lanes, format_code(input.format));
    feed_u32(&mut lanes, input.dimensions.width);
    feed_u32(&mut lanes, input.dimensions.height);
    feed_bytes(&mut lanes, input.bytes);
    for (index, lane) in lanes.into_iter().enumerate() {
        digest[index * 8..(index + 1) * 8].copy_from_slice(&lane.to_le_bytes());
    }
    GraphicsContentHash::new(digest)
}

fn stable_digest(bytes: &[u8]) -> [u8; GRAPHICS_CONTENT_HASH_BYTES] {
    let mut lanes = [
        0xcbf2_9ce4_8422_2325_u64,
        0x8422_2325_cbf2_9ce4_u64,
        0x9e37_79b1_85eb_ca87_u64,
        0xd6e8_feb8_6659_fd93_u64,
    ];
    feed_bytes(&mut lanes, bytes);
    let mut digest = [0_u8; GRAPHICS_CONTENT_HASH_BYTES];
    for (index, lane) in lanes.into_iter().enumerate() {
        digest[index * 8..(index + 1) * 8].copy_from_slice(&lane.to_le_bytes());
    }
    digest
}

fn feed_u8(lanes: &mut [u64; 4], value: u8) {
    feed_bytes(lanes, &[value]);
}

fn feed_u32(lanes: &mut [u64; 4], value: u32) {
    feed_bytes(lanes, &value.to_le_bytes());
}

fn feed_bytes(lanes: &mut [u64; 4], bytes: &[u8]) {
    for byte in bytes {
        for lane in lanes.iter_mut() {
            *lane = (*lane ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn id(value: u64) -> GraphicsResourceId {
        GraphicsResourceId::new(value).expect("id")
    }

    fn rgba(value: u64, bytes: &[u8]) -> GraphicsResourceInput<'_> {
        GraphicsResourceInput::rgba(id(value), GraphicsResourceKind::Media, 1, 1, bytes)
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
        assert_eq!(ledger.resource_count(), 2);
        assert_eq!(ledger.stats().unique_content, 1);
        assert_eq!(ledger.resident_bytes(), source.len());

        assert_eq!(ledger.require(first).expect("resource").bytes(), [1, 2, 3, 4]);
    }

    #[test]
    fn repeated_insert_retains_and_release_reclaims_at_zero() {
        let mut ledger = GraphicsResourceLedger::new();
        let key = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("insert");
        let retained = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("dedupe");
        assert_eq!(key, retained);
        assert_eq!(ledger.require(key).expect("resource").references(), 2);
        ledger.release(key).expect("release one");
        assert_eq!(ledger.require(key).expect("resource").references(), 1);
        ledger.release(key).expect("release last");
        assert!(ledger.is_empty());
        assert_eq!(ledger.resident_bytes(), 0);
    }

    #[test]
    fn replacement_fences_stale_generation_and_preserves_bounds() {
        let mut ledger = GraphicsResourceLedger::with_capacity(2, 8).expect("limits");
        let old = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("old");
        let new = ledger.replace(rgba(1, &[5, 6, 7, 8])).expect("new");

        assert_eq!(new.generation(), old.generation() + 1);
        assert!(matches!(ledger.lookup(old), Err(GraphicsResourceError::StaleGeneration { .. })));
        assert_eq!(ledger.require(new).expect("new resource").bytes(), [5, 6, 7, 8]);
        assert_eq!(ledger.resident_bytes(), 4);
    }

    #[test]
    fn remove_then_reinsert_never_reuses_generation() {
        let mut ledger = GraphicsResourceLedger::new();
        let first = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
        ledger.remove(first).expect("remove");
        let second = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("second");
        assert!(second.generation() > first.generation());
        assert!(matches!(ledger.lookup(first), Err(GraphicsResourceError::StaleGeneration { .. })));
    }

    #[test]
    fn hostile_bounds_and_metadata_fail_before_retention() {
        let limits = GraphicsResourceLimits::with_bounds(1, 4, 4, 1, 1, 1).expect("limits");
        let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
        assert_eq!(
            ledger.insert(rgba(1, &[1, 2, 3])).expect_err("raw length"),
            GraphicsResourceError::RawByteLengthMismatch { expected: 4, actual: 3 }
        );
        assert_eq!(ledger.len(), 0);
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
                .expect_err("width"),
            GraphicsResourceError::DimensionLimitExceeded {
                limit: GraphicsResourceLimit::Width,
                actual: 2,
                maximum: 1,
            }
        );
        assert_eq!(ledger.len(), 0);
    }

    #[test]
    fn total_memory_bound_rejects_before_copy() {
        let limits = GraphicsResourceLimits::with_bounds(2, 4, 8, 2, 2, 4).expect("limits");
        let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
        ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
        let source = [5];
        assert_eq!(
            ledger
                .insert(GraphicsResourceInput::new(
                    id(2),
                    GraphicsResourceKind::Media,
                    GraphicsEncoding::Png,
                    1,
                    1,
                    &source,
                ))
                .expect_err("total byte bound"),
            GraphicsResourceError::MemoryLimitExceeded { actual: 5, maximum: 4 }
        );
        assert_eq!(ledger.resource_count(), 1);
        assert_eq!(ledger.resident_bytes(), 4);
    }

    #[test]
    fn identity_collision_requires_explicit_replacement() {
        let mut ledger = GraphicsResourceLedger::new();
        ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
        let error = ledger.insert(rgba(1, &[5, 6, 7, 8])).expect_err("collision");
        assert_eq!(error.kind(), GraphicsResourceErrorKind::IdentityCollision);
    }

    #[test]
    fn visibility_is_metadata_and_stale_keys_cannot_change_it() {
        let mut ledger = GraphicsResourceLedger::new();
        let key = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("insert");
        ledger.set_visible(key, true).expect("visible");
        assert_eq!(ledger.stats().visible, 1);
        ledger.set_visible(key, false).expect("hidden");
        assert_eq!(ledger.stats().visible, 0);
        let forged = GraphicsResourceKey::new(
            key.id(),
            key.generation_id(),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            GraphicsDimensions { width: 1, height: 2 },
            key.hash(),
        );
        assert!(matches!(
            ledger.set_visible(forged, true),
            Err(GraphicsResourceError::IdentityCollision { .. })
        ));
        assert!(!ledger.require(key).expect("current").visible());
    }
}
