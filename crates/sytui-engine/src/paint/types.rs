use std::{collections::BTreeMap, fmt, num::NonZeroU64};

use crate::layout::{
    MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES, MAX_LAYOUT_TOTAL_NODES,
};

/// Maximum nodes in one list, including nested children and the synthetic
/// root, so every layout the layout limit admits can be painted.
pub const MAX_PAINT_NODES: usize = MAX_LAYOUT_TOTAL_NODES;
/// Maximum registered resource identities.
pub const MAX_PAINT_RESOURCES: usize = MAX_LAYOUT_NODES;
/// Maximum clip entries in one immutable clip chain.
pub const MAX_PAINT_CLIPS: usize = MAX_LAYOUT_NODES;
/// Maximum stacking contexts admitted by one paint list.
pub const MAX_PAINT_CONTEXTS: usize = MAX_LAYOUT_NODES;
/// Maximum nested clip/transform depth.
pub const MAX_PAINT_DEPTH: usize = MAX_LAYOUT_DEPTH;
/// Maximum parent depth in one immutable clip chain.
pub const MAX_PAINT_CLIP_DEPTH: usize = MAX_PAINT_DEPTH;
/// Maximum absolute coordinate and dimension.
pub const MAX_PAINT_DIMENSION: u32 = MAX_LAYOUT_DIMENSION;
/// Maximum gradient stops in one gradient.
pub const MAX_PAINT_GRADIENT_STOPS: usize = 256;
/// Maximum affine coefficient magnitude.
pub const MAX_PAINT_TRANSFORM_COMPONENT: i32 = 1_000_000;
/// Integer coefficient used by identity transforms.
pub const PAINT_TRANSFORM_IDENTITY: i32 = 1;
/// Maximum normalized gradient position.
pub const MAX_GRADIENT_POSITION: u16 = 10_000;
/// Maximum bytes returned by paint debug serialization.
pub const MAX_PAINT_DEBUG_BYTES: usize = 16 * 1024;
/// Maximum UTF-8 bytes in one native-text metadata channel or source text.
pub const MAX_PAINT_TEXT_BYTES: usize = crate::unicode::MAX_UNICODE_INPUT_BYTES;
/// Maximum source ranges retained by one native-text anchor.
pub const MAX_PAINT_TEXT_RANGES: usize = crate::unicode::MAX_UNICODE_CLUSTERS;
/// Maximum UTF-8 bytes across display, semantic, copy, and search text channels.
pub const MAX_PAINT_TEXT_METADATA_BYTES: usize = MAX_PAINT_TEXT_BYTES.saturating_mul(4);
/// Maximum cumulative native-text metadata bytes admitted by one paint list.
pub const MAX_PAINT_TEXT_LIST_BYTES: usize = MAX_PAINT_TEXT_METADATA_BYTES;
/// Maximum cumulative native-text source ranges admitted by one paint list.
pub const MAX_PAINT_TEXT_LIST_RANGES: usize = MAX_PAINT_TEXT_RANGES;
/// Maximum distinct reasons attached to one promoted text anchor.
pub const MAX_PAINT_PROMOTION_REASONS: usize = 5;

/// Classification for paint admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintErrorKind {
    /// A value violates the paint schema.
    InvalidInput,
    /// Geometry is outside the bounded paint coordinate space.
    InvalidGeometry,
    /// A resource reference is invalid.
    InvalidResource,
    /// A node, depth, or collection bound was exceeded.
    LimitExceeded,
    /// Checked geometry arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned when paint data cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintError {
    kind: PaintErrorKind,
    message: String,
}

impl PaintError {
    pub(super) fn new(kind: PaintErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidInput, message)
    }

    pub(super) fn geometry(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidGeometry, message)
    }

    pub(super) fn resource(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidResource, message)
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::LimitExceeded, message)
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::ArithmeticOverflow, message)
    }

    /// Return the failure classification.
    #[must_use]
    pub const fn kind(&self) -> PaintErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for PaintError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PaintError {}

/// Bounds applied while admitting one paint list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintLimits {
    /// Maximum total nodes, including nested children.
    pub max_nodes: usize,
    /// Maximum clip/transform nesting depth.
    pub max_depth: usize,
    /// Maximum absolute coordinate and dimension.
    pub max_dimension: u32,
}

impl PaintLimits {
    /// Construct and validate paint limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds the engine-wide bound.
    pub fn new(max_nodes: usize, max_depth: usize, max_dimension: u32) -> Result<Self, PaintError> {
        let limits = Self { max_nodes, max_depth, max_dimension };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate limits against engine-wide paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds the engine-wide bound.
    pub fn validate(self) -> Result<(), PaintError> {
        if self.max_nodes == 0 {
            return Err(PaintError::invalid("paint node limit must be non-zero"));
        }
        if self.max_nodes > MAX_PAINT_NODES {
            return Err(PaintError::limit(format!(
                "paint node limit {} exceeds maximum {}",
                self.max_nodes, MAX_PAINT_NODES
            )));
        }
        if self.max_depth == 0 {
            return Err(PaintError::invalid("paint depth limit must be non-zero"));
        }
        if self.max_depth > MAX_PAINT_DEPTH {
            return Err(PaintError::limit(format!(
                "paint depth limit {} exceeds maximum {}",
                self.max_depth, MAX_PAINT_DEPTH
            )));
        }
        if self.max_dimension == 0 {
            return Err(PaintError::invalid("paint dimension limit must be non-zero"));
        }
        if self.max_dimension > MAX_PAINT_DIMENSION {
            return Err(PaintError::limit(format!(
                "paint dimension limit {} exceeds maximum {}",
                self.max_dimension, MAX_PAINT_DIMENSION
            )));
        }
        Ok(())
    }
}

impl Default for PaintLimits {
    fn default() -> Self {
        Self {
            max_nodes: MAX_PAINT_NODES,
            max_depth: MAX_PAINT_DEPTH,
            max_dimension: MAX_PAINT_DIMENSION,
        }
    }
}

/// Kind discriminator carried by a paint resource reference.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum PaintResourceKind {
    /// A generic reference retained for an owner that validates the concrete
    /// kind separately.
    Any,
    /// Native text data.
    NativeText,
    /// Native cell data.
    CellSurface,
    /// Raster image data.
    Image,
}

/// Stable renderer-neutral identity for a retained paint resource.
///
/// The kind, identity, and generation are compared together. This prevents a
/// stale replacement or a resource from another node kind from silently
/// aliasing the active resource.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintResourceRef {
    pub(super) kind: PaintResourceKind,
    id: NonZeroU64,
    pub(super) generation: NonZeroU64,
}

impl PaintResourceRef {
    /// Construct a generic generation-one resource reference.
    ///
    /// # Errors
    ///
    /// Returns an error when value is zero.
    pub fn new(value: u64) -> Result<Self, PaintError> {
        Self::new_with_generation(PaintResourceKind::Any, value, 1)
    }

    /// Construct a kind- and generation-aware resource reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or generation is zero.
    pub fn new_with_generation(
        kind: PaintResourceKind,
        value: u64,
        generation: u64,
    ) -> Result<Self, PaintError> {
        let id = NonZeroU64::new(value)
            .ok_or_else(|| PaintError::resource("paint resource identity must be non-zero"))?;
        let generation = NonZeroU64::new(generation)
            .ok_or_else(|| PaintError::resource("paint resource generation must be non-zero"))?;
        Ok(Self { kind, id, generation })
    }

    /// Construct a native text reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or generation is zero.
    pub fn native_text(value: u64, generation: u64) -> Result<Self, PaintError> {
        Self::new_with_generation(PaintResourceKind::NativeText, value, generation)
    }

    /// Construct a cell-surface reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or generation is zero.
    pub fn cell_surface(value: u64, generation: u64) -> Result<Self, PaintError> {
        Self::new_with_generation(PaintResourceKind::CellSurface, value, generation)
    }

    /// Construct an image reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity or generation is zero.
    pub fn image(value: u64, generation: u64) -> Result<Self, PaintError> {
        Self::new_with_generation(PaintResourceKind::Image, value, generation)
    }

    /// Return the resource kind.
    #[must_use]
    pub const fn kind(self) -> PaintResourceKind {
        self.kind
    }

    /// Return the stable numeric identity.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.id.get()
    }

    /// Return the owner generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation.get()
    }
}

impl TryFrom<u64> for PaintResourceRef {
    type Error = PaintError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub(super) struct ResourceIdentity {
    kind: PaintResourceKind,
    id: NonZeroU64,
}

impl From<PaintResourceRef> for ResourceIdentity {
    fn from(resource: PaintResourceRef) -> Self {
        Self { kind: resource.kind, id: resource.id }
    }
}

pub(super) fn validate_resource(
    resource: PaintResourceRef,
    expected: PaintResourceKind,
) -> Result<(), PaintError> {
    if resource.get() == 0 {
        return Err(PaintError::resource("paint resource identity must be non-zero"));
    }
    if expected != PaintResourceKind::Any
        && resource.kind != PaintResourceKind::Any
        && resource.kind != expected
    {
        return Err(PaintError::resource("paint resource kind does not match node kind"));
    }
    Ok(())
}

/// Owning table for kind- and generation-aware resource references.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct PaintResourceTable {
    pub(super) generations: BTreeMap<ResourceIdentity, NonZeroU64>,
}

impl PaintResourceTable {
    /// Construct an empty resource table.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Register an active resource generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the same kind and identity is already registered
    /// with another generation.
    pub fn register(&mut self, resource: PaintResourceRef) -> Result<(), PaintError> {
        validate_resource(resource, PaintResourceKind::Any)?;
        let identity = ResourceIdentity::from(resource);
        if let Some(generation) = self.generations.get(&identity) {
            match resource.generation.cmp(generation) {
                std::cmp::Ordering::Less => {
                    return Err(PaintError::resource("resource generation is stale"));
                }
                std::cmp::Ordering::Equal => return Ok(()),
                std::cmp::Ordering::Greater => {}
            }
        }
        if !self.generations.contains_key(&identity)
            && self.generations.len() >= MAX_PAINT_RESOURCES
        {
            return Err(PaintError::limit(format!(
                "paint resource table exceeds maximum {MAX_PAINT_RESOURCES}"
            )));
        }
        self.generations.insert(identity, resource.generation);
        Ok(())
    }

    /// Remove an active resource generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference is absent or stale.
    pub fn remove(&mut self, resource: PaintResourceRef) -> Result<(), PaintError> {
        let identity = ResourceIdentity::from(resource);
        match self.generations.get(&identity) {
            Some(generation) if *generation == resource.generation => {
                self.generations.remove(&identity);
                Ok(())
            }
            Some(_) => Err(PaintError::resource("resource generation is stale")),
            None => Err(PaintError::resource("resource reference is missing")),
        }
    }

    /// Validate that a reference is present at its active generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference is missing or stale.
    pub fn require(&self, resource: PaintResourceRef) -> Result<(), PaintError> {
        let identity = ResourceIdentity::from(resource);
        match self.generations.get(&identity) {
            Some(generation) if *generation == resource.generation => Ok(()),
            Some(_) => Err(PaintError::resource("resource generation is stale")),
            None => Err(PaintError::resource("resource reference is missing")),
        }
    }

    /// Return whether a reference is present at its active generation.
    #[must_use]
    pub fn contains(&self, resource: PaintResourceRef) -> bool {
        self.require(resource).is_ok()
    }

    /// Return the number of registered resources.
    #[must_use]
    pub fn len(&self) -> usize {
        self.generations.len()
    }

    /// Return whether no resources are registered.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.generations.is_empty()
    }
}

/// Short spelling for `PaintResourceRef`.
pub type ResourceRef = PaintResourceRef;
/// Identity spelling for `PaintResourceRef`.
pub type PaintResourceId = PaintResourceRef;
