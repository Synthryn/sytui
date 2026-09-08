//! Bounded, renderer-neutral paint intermediate representation.
//!
//! Paint nodes contain no terminal protocol values, terminal handles, or
//! escape bytes. Native text and cells refer to caller-owned resources by
//! stable identities; raster-capable nodes carry only geometry and paint
//! values. Clip and transform nodes retain children so every renderer can
//! consume one canonical preorder stream.

use std::{collections::BTreeMap, fmt, num::NonZeroU64, slice::Iter};

use crate::custom_paint::{
    CustomPaintAuthority, CustomPaintError, CustomPaintErrorKind, CustomPaintId, CustomPaintNode,
    CustomPaintRegistration, CustomPaintUsage,
};
use crate::layout::{MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES};

/// Maximum nodes in one list, including nested children.
pub const MAX_PAINT_NODES: usize = MAX_LAYOUT_NODES;
/// Maximum registered resource identities.
pub const MAX_PAINT_RESOURCES: usize = MAX_PAINT_NODES;
/// Maximum clip entries in one immutable clip chain.
pub const MAX_PAINT_CLIPS: usize = MAX_PAINT_NODES;
/// Maximum stacking contexts admitted by one paint list.
pub const MAX_PAINT_CONTEXTS: usize = MAX_PAINT_NODES;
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
pub const MAX_PAINT_PROMOTION_REASONS: usize = 4;
const PAINT_DEBUG_TRUNCATION_MARKER: &str = "...[truncated]";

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
    fn new(kind: PaintErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidInput, message)
    }

    fn geometry(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidGeometry, message)
    }

    fn resource(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidResource, message)
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::LimitExceeded, message)
    }

    fn overflow(message: impl Into<String>) -> Self {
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
    kind: PaintResourceKind,
    id: NonZeroU64,
    generation: NonZeroU64,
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
struct ResourceIdentity {
    kind: PaintResourceKind,
    id: NonZeroU64,
}

impl From<PaintResourceRef> for ResourceIdentity {
    fn from(resource: PaintResourceRef) -> Self {
        Self { kind: resource.kind, id: resource.id }
    }
}

/// Owning table for kind- and generation-aware resource references.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct PaintResourceTable {
    generations: BTreeMap<ResourceIdentity, NonZeroU64>,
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

/// Policy describing whether native terminal text must be retained.
///
/// Native text is preferred by default. Raster promotion is a later lowering
/// decision and is only represented here when a lowering rule has supplied an
/// explicit reason.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum NativeTextPolicy {
    /// Native terminal text is required; raster promotion is not allowed.
    Required,
    /// Native terminal text is preferred and may be promoted when necessary.
    #[default]
    Preferred,
    /// Native terminal text may be replaced by a raster representation.
    Allowed,
}

impl NativeTextPolicy {
    /// Return whether the policy permits a raster fallback.
    #[must_use]
    pub const fn allows_raster(self) -> bool {
        !matches!(self, Self::Required)
    }

    /// Return whether native text is the preferred representation.
    #[must_use]
    pub const fn prefers_native(self) -> bool {
        !matches!(self, Self::Allowed)
    }

    /// Return whether native text is mandatory.
    #[must_use]
    pub const fn requires_native(self) -> bool {
        matches!(self, Self::Required)
    }
}

/// Alias for callers that describe this field as a text preference.
pub type NativeTextPreference = NativeTextPolicy;
/// Alias for callers that describe this field as a rendering policy.
pub type TextRenderingPolicy = NativeTextPolicy;

/// Stable reason supplied when native text is promoted to raster output.
#[repr(u8)]
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RasterPromotionReason {
    /// The text is under a transform that native cells cannot reproduce.
    Transform = 1,
    /// The text participates in non-native alpha compositing.
    Opacity = 2,
    /// The text intersects a clip that native cells cannot reproduce.
    Clipping = 3,
    /// The text must be ordered between incompatible native/raster siblings.
    InterleavedStacking = 4,
}

impl RasterPromotionReason {
    /// Every supported reason in deterministic inspector order.
    pub const ALL: [Self; MAX_PAINT_PROMOTION_REASONS] =
        [Self::Transform, Self::Opacity, Self::Clipping, Self::InterleavedStacking];

    /// Return the stable numeric reason code.
    #[must_use]
    pub const fn numeric_code(self) -> u8 {
        self as u8
    }

    /// Return the stable human-readable reason code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Transform => "transform",
            Self::Opacity => "opacity",
            Self::Clipping => "clipping",
            Self::InterleavedStacking => "interleaved_stacking",
        }
    }

    /// Alias for [`Self::code`].
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        self.code()
    }

    /// Resolve a numeric reason code.
    #[must_use]
    pub const fn from_numeric_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::Transform),
            2 => Some(Self::Opacity),
            3 => Some(Self::Clipping),
            4 => Some(Self::InterleavedStacking),
            _ => None,
        }
    }
}

impl TryFrom<u8> for RasterPromotionReason {
    type Error = PaintError;

    fn try_from(code: u8) -> Result<Self, Self::Error> {
        Self::from_numeric_code(code)
            .ok_or_else(|| PaintError::invalid("unknown raster promotion reason code"))
    }
}

/// Alias for the reason code used by a text lowerer.
pub type PromotionReason = RasterPromotionReason;
/// Alias for callers using the text-specific spelling.
pub type TextPromotionReason = RasterPromotionReason;
/// Alias for callers using the paint-specific spelling.
pub type PaintPromotionReason = RasterPromotionReason;

/// Bounded, canonical set of reasons for promoting one native text anchor.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct RasterPromotionMetadata {
    reasons: Vec<RasterPromotionReason>,
}

impl RasterPromotionMetadata {
    /// Construct metadata containing one promotion reason.
    #[must_use]
    pub fn new(reason: RasterPromotionReason) -> Self {
        Self { reasons: vec![reason] }
    }

    /// Construct metadata from reasons, removing duplicates and sorting codes.
    ///
    /// # Errors
    ///
    /// Returns an error when more than [`MAX_PAINT_PROMOTION_REASONS`] unique
    /// reasons are supplied.
    pub fn from_reasons<I>(reasons: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = RasterPromotionReason>,
    {
        let mut metadata = Self::default();
        for reason in reasons {
            metadata.add_reason(reason)?;
        }
        Ok(metadata)
    }

    /// Add one reason while preserving canonical order.
    ///
    /// # Errors
    ///
    /// Returns an error when the bounded reason capacity is exhausted.
    pub fn add_reason(&mut self, reason: RasterPromotionReason) -> Result<(), PaintError> {
        if self.reasons.contains(&reason) {
            return Ok(());
        }
        if self.reasons.len() >= MAX_PAINT_PROMOTION_REASONS {
            return Err(PaintError::limit(format!(
                "raster promotion reasons exceed maximum {MAX_PAINT_PROMOTION_REASONS}"
            )));
        }
        self.reasons.push(reason);
        self.reasons.sort_unstable();
        Ok(())
    }

    /// Add one reason without introducing duplicates.
    #[must_use]
    pub fn with_reason(mut self, reason: RasterPromotionReason) -> Self {
        let _ = self.add_reason(reason);
        self
    }

    /// Return reasons in stable numeric-code order.
    #[must_use]
    pub fn reasons(&self) -> &[RasterPromotionReason] {
        &self.reasons
    }

    /// Return stable string reason codes in canonical order.
    pub fn reason_codes(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.reasons.iter().copied().map(RasterPromotionReason::code)
    }

    /// Return the number of retained reasons.
    #[must_use]
    pub fn len(&self) -> usize {
        self.reasons.len()
    }

    /// Return whether no promotion reason is retained.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.reasons.is_empty()
    }

    /// Return whether this metadata requests raster promotion.
    #[must_use]
    pub fn is_promoted(&self) -> bool {
        !self.is_empty()
    }

    /// Return whether one reason is present.
    #[must_use]
    pub fn contains(&self, reason: RasterPromotionReason) -> bool {
        self.reasons.contains(&reason)
    }

    fn validate(&self) -> Result<(), PaintError> {
        if self.reasons.len() > MAX_PAINT_PROMOTION_REASONS {
            return Err(PaintError::limit(format!(
                "raster promotion reasons exceed maximum {MAX_PAINT_PROMOTION_REASONS}"
            )));
        }
        if self.reasons.windows(2).any(|reasons| reasons[0] >= reasons[1]) {
            return Err(PaintError::invalid("raster promotion reasons must be unique and ordered"));
        }
        Ok(())
    }
}

/// Alias for the promotion metadata retained by a paint node.
pub type PromotionMetadata = RasterPromotionMetadata;
/// Alias for callers using the text-specific spelling.
pub type TextPromotionMetadata = RasterPromotionMetadata;
/// Alias for callers using the paint-specific spelling.
pub type PaintPromotionMetadata = RasterPromotionMetadata;

/// One display-to-source mapping retained with native or promoted text.
///
/// Offsets are UTF-8 byte offsets, matching [`crate::UnicodeCluster`] and the
/// existing text-run source map. The display side identifies text represented
/// by the native resource or raster pixels; the source side identifies the
/// semantic text retained for copy and search.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintTextRange {
    /// Inclusive display-text byte offset.
    pub display_start: usize,
    /// Exclusive display-text byte offset.
    pub display_end: usize,
    /// Inclusive semantic-source byte offset.
    pub source_start: usize,
    /// Exclusive semantic-source byte offset.
    pub source_end: usize,
}

impl PaintTextRange {
    /// Construct and validate a non-empty bounded range.
    ///
    /// UTF-8 boundary validation is performed when the range is admitted with
    /// its display and semantic source text.
    ///
    /// # Errors
    ///
    /// Returns an error when either side is empty or exceeds the text bound.
    pub fn new(
        display_start: usize,
        display_end: usize,
        source_start: usize,
        source_end: usize,
    ) -> Result<Self, PaintError> {
        let range = Self { display_start, display_end, source_start, source_end };
        if display_end <= display_start || source_end <= source_start {
            return Err(PaintError::invalid("native text source range must be non-empty"));
        }
        if display_end > MAX_PAINT_TEXT_BYTES || source_end > MAX_PAINT_TEXT_BYTES {
            return Err(PaintError::limit(format!(
                "native text source range exceeds maximum {MAX_PAINT_TEXT_BYTES} bytes"
            )));
        }
        Ok(range)
    }

    /// Alias for [`Self::new`].
    ///
    /// # Errors
    ///
    /// Returns an error when either side is empty or exceeds the text bound.
    pub fn try_new(
        display_start: usize,
        display_end: usize,
        source_start: usize,
        source_end: usize,
    ) -> Result<Self, PaintError> {
        Self::new(display_start, display_end, source_start, source_end)
    }

    /// Return the display-text byte range.
    #[must_use]
    pub const fn display_range(self) -> (usize, usize) {
        (self.display_start, self.display_end)
    }

    /// Return the semantic-source byte range.
    #[must_use]
    pub const fn source_range(self) -> (usize, usize) {
        (self.source_start, self.source_end)
    }
}

/// Alias matching the source-range terminology used by text runs.
pub type TextSourceRange = PaintTextRange;
/// Alias for a native-text source range.
pub type NativeTextSourceRange = PaintTextRange;
/// Alias for callers using the shorter range spelling.
pub type SourceRange = PaintTextRange;

/// Semantic text retained independently from native glyphs or raster pixels.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct NativeTextSource {
    /// Display text represented by native glyphs or raster pixels.
    pub display_text: String,
    /// Text exposed to semantic consumers.
    pub semantic_text: String,
    /// Text returned by an explicit framework copy command.
    pub copy_text: String,
    /// Text indexed by an explicit framework search command.
    pub search_text: String,
    /// Ordered display-to-source UTF-8 byte mappings.
    pub source_ranges: Vec<PaintTextRange>,
}

impl NativeTextSource {
    /// Construct metadata with display, semantic, copy, and search text equal.
    ///
    /// # Errors
    ///
    /// Returns an error when the text exceeds the retained metadata bound.
    pub fn new<T: AsRef<str>>(semantic_text: T) -> Result<Self, PaintError> {
        let semantic_text = semantic_text.as_ref();
        Self::from_parts(
            semantic_text,
            semantic_text,
            semantic_text,
            semantic_text,
            std::iter::empty(),
        )
    }

    /// Construct metadata with distinct display and semantic text.
    ///
    /// Copy and search channels initially inherit the semantic text.
    ///
    /// # Errors
    ///
    /// Returns an error when the text exceeds the retained metadata bound.
    pub fn new_with_display<D: AsRef<str>, S: AsRef<str>>(
        display_text: D,
        semantic_text: S,
    ) -> Result<Self, PaintError> {
        let semantic_text = semantic_text.as_ref();
        Self::from_parts(
            display_text,
            semantic_text,
            semantic_text,
            semantic_text,
            std::iter::empty(),
        )
    }

    /// Construct metadata from all text channels and source ranges.
    ///
    /// # Errors
    ///
    /// Returns an error when any text channel exceeds its bound, the combined
    /// metadata exceeds its bound, or source ranges are invalid.
    pub fn from_parts<D, S, C, Q, I>(
        display_text: D,
        semantic_text: S,
        copy_text: C,
        search_text: Q,
        source_ranges: I,
    ) -> Result<Self, PaintError>
    where
        D: AsRef<str>,
        S: AsRef<str>,
        C: AsRef<str>,
        Q: AsRef<str>,
        I: IntoIterator<Item = PaintTextRange>,
    {
        let display_text = display_text.as_ref();
        let semantic_text = semantic_text.as_ref();
        let copy_text = copy_text.as_ref();
        let search_text = search_text.as_ref();
        validate_text_channels(display_text, semantic_text, copy_text, search_text)?;
        let source_ranges = collect_bounded_ranges(source_ranges)?;
        validate_source_ranges(display_text, semantic_text, &source_ranges)?;
        Ok(Self {
            display_text: display_text.to_owned(),
            semantic_text: semantic_text.to_owned(),
            copy_text: copy_text.to_owned(),
            search_text: search_text.to_owned(),
            source_ranges,
        })
    }

    /// Replace semantic text.
    ///
    /// # Errors
    ///
    /// Returns an error when the text or resulting metadata exceeds a bound,
    /// or existing source ranges no longer match the semantic text.
    pub fn with_semantic_text<T: AsRef<str>>(
        mut self,
        semantic_text: T,
    ) -> Result<Self, PaintError> {
        let semantic_text = semantic_text.as_ref();
        validate_text_channels(
            &self.display_text,
            semantic_text,
            &self.copy_text,
            &self.search_text,
        )?;
        semantic_text.clone_into(&mut self.semantic_text);
        self.validate()?;
        Ok(self)
    }

    /// Replace copy-command text.
    ///
    /// # Errors
    ///
    /// Returns an error when the text or resulting metadata exceeds a bound.
    pub fn with_copy_text<T: AsRef<str>>(mut self, copy_text: T) -> Result<Self, PaintError> {
        let copy_text = copy_text.as_ref();
        validate_text_channels(
            &self.display_text,
            &self.semantic_text,
            copy_text,
            &self.search_text,
        )?;
        copy_text.clone_into(&mut self.copy_text);
        self.validate()?;
        Ok(self)
    }

    /// Replace search-index text.
    ///
    /// # Errors
    ///
    /// Returns an error when the text or resulting metadata exceeds a bound.
    pub fn with_search_text<T: AsRef<str>>(mut self, search_text: T) -> Result<Self, PaintError> {
        let search_text = search_text.as_ref();
        validate_text_channels(
            &self.display_text,
            &self.semantic_text,
            &self.copy_text,
            search_text,
        )?;
        search_text.clone_into(&mut self.search_text);
        self.validate()?;
        Ok(self)
    }

    /// Replace source mappings.
    ///
    /// # Errors
    ///
    /// Returns an error when the range iterator exceeds its bound or a range
    /// is outside a display/source UTF-8 boundary.
    pub fn with_source_ranges<I>(mut self, source_ranges: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintTextRange>,
    {
        let source_ranges = collect_bounded_ranges(source_ranges)?;
        validate_source_ranges(&self.display_text, &self.semantic_text, &source_ranges)?;
        self.source_ranges = source_ranges;
        Ok(self)
    }

    /// Alias for [`Self::with_source_ranges`].
    ///
    /// # Errors
    ///
    /// Returns an error when the range iterator exceeds its bound or a range
    /// is outside a display/source UTF-8 boundary.
    pub fn with_ranges<I>(self, source_ranges: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintTextRange>,
    {
        self.with_source_ranges(source_ranges)
    }

    /// Replace display text represented by native glyphs or raster pixels.
    ///
    /// # Errors
    ///
    /// Returns an error when the text or resulting metadata exceeds a bound,
    /// or existing display ranges no longer match the display text.
    pub fn with_display_text<T: AsRef<str>>(mut self, display_text: T) -> Result<Self, PaintError> {
        let display_text = display_text.as_ref();
        validate_text_channels(
            display_text,
            &self.semantic_text,
            &self.copy_text,
            &self.search_text,
        )?;
        display_text.clone_into(&mut self.display_text);
        self.validate()?;
        Ok(self)
    }

    /// Return semantic text.
    #[must_use]
    pub fn semantic(&self) -> &str {
        &self.semantic_text
    }

    /// Return display text represented by native glyphs or raster pixels.
    #[must_use]
    pub fn display_text(&self) -> &str {
        &self.display_text
    }

    /// Return the display-text UTF-8 byte length.
    #[must_use]
    pub fn display_len(&self) -> usize {
        self.display_text.len()
    }

    /// Return semantic text using the explicit channel spelling.
    #[must_use]
    pub fn semantic_text(&self) -> &str {
        self.semantic()
    }

    /// Return copy-command text.
    #[must_use]
    pub fn copy(&self) -> &str {
        &self.copy_text
    }

    /// Return copy-command text using the explicit channel spelling.
    #[must_use]
    pub fn copy_text(&self) -> &str {
        self.copy()
    }

    /// Return search-index text.
    #[must_use]
    pub fn search(&self) -> &str {
        &self.search_text
    }

    /// Return search-index text using the explicit channel spelling.
    #[must_use]
    pub fn search_text(&self) -> &str {
        self.search()
    }

    /// Return semantic source text used by source ranges.
    #[must_use]
    pub fn source_text(&self) -> &str {
        &self.semantic_text
    }

    /// Return source mappings in source order.
    #[must_use]
    pub fn ranges(&self) -> &[PaintTextRange] {
        &self.source_ranges
    }

    /// Return source mappings using the explicit channel spelling.
    #[must_use]
    pub fn source_ranges(&self) -> &[PaintTextRange] {
        self.ranges()
    }

    /// Return one source range in the existing UTF-16 offset space.
    #[must_use]
    pub fn source_utf16_range(&self, index: usize) -> Option<(usize, usize)> {
        let range = *self.source_ranges.get(index)?;
        let start = self.semantic_text.get(..range.source_start)?;
        let source = self.semantic_text.get(range.source_start..range.source_end)?;
        let utf16_start = start.encode_utf16().count();
        let utf16_end = utf16_start.checked_add(source.encode_utf16().count())?;
        Some((utf16_start, utf16_end))
    }

    /// Validate text channels and source mappings against paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when text, metadata, or offsets exceed a retained
    /// bound or are not ordered UTF-8 boundaries.
    pub fn validate(&self) -> Result<(), PaintError> {
        validate_native_text_source(self)
    }

    fn metadata_bytes(&self) -> Result<usize, PaintError> {
        validate_text_channels(
            &self.display_text,
            &self.semantic_text,
            &self.copy_text,
            &self.search_text,
        )
    }
}

/// Alias for semantic text metadata attached to a paint anchor.
pub type NativeTextMetadata = NativeTextSource;
/// Alias for callers using the generic text-source spelling.
pub type TextSource = NativeTextSource;
/// Alias for callers using the semantic metadata spelling.
pub type SemanticTextMetadata = NativeTextSource;

/// A signed point in renderer-neutral coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintPoint {
    /// Horizontal coordinate.
    pub x: i32,
    /// Vertical coordinate.
    pub y: i32,
}

impl PaintPoint {
    /// Construct a point without applying admission limits.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }

    /// Validate this point against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either coordinate is outside the paint bound.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_point(self, MAX_PAINT_DIMENSION, "paint point")
    }
}

/// A non-empty signed rectangle in renderer-neutral coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct PaintRect {
    /// Horizontal origin.
    pub x: i32,
    /// Vertical origin.
    pub y: i32,
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

impl PaintRect {
    /// Construct a rectangle without applying admission limits.
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    /// Construct and validate against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the rectangle is empty or exceeds paint bounds.
    pub fn try_new(x: i32, y: i32, width: u32, height: u32) -> Result<Self, PaintError> {
        let rect = Self::new(x, y, width, height);
        rect.validate()?;
        Ok(rect)
    }

    /// Validate against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the rectangle is empty or exceeds paint bounds.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_rect(self, MAX_PAINT_DIMENSION, "paint rectangle")
    }
}

/// An RGBA color independent of terminal color depth.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct PaintColor {
    /// Red channel.
    pub red: u8,
    /// Green channel.
    pub green: u8,
    /// Blue channel.
    pub blue: u8,
    /// Alpha channel (0 is transparent and 255 is opaque).
    pub alpha: u8,
}

impl PaintColor {
    /// Construct an opaque RGB color.
    #[must_use]
    pub const fn rgb(red: u8, green: u8, blue: u8) -> Self {
        Self { red, green, blue, alpha: u8::MAX }
    }

    /// Construct an RGBA color.
    #[must_use]
    pub const fn rgba(red: u8, green: u8, blue: u8, alpha: u8) -> Self {
        Self { red, green, blue, alpha }
    }
}

/// One normalized color stop in a gradient.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct GradientStop {
    /// Position in the inclusive range `0..=10_000`.
    pub position: u16,
    /// Color at this position.
    pub color: PaintColor,
}

impl GradientStop {
    /// Construct a gradient stop. Position validation occurs on node admission.
    #[must_use]
    pub const fn new(position: u16, color: PaintColor) -> Self {
        Self { position, color }
    }
}

/// Affine transform with integer coefficients.
///
/// A point (x, y) maps to (m11*x + m21*y + tx, m12*x + m22*y + ty).
/// Integer coefficients keep cell and graphics lowerers deterministic.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct PaintTransform {
    /// Horizontal contribution from x.
    pub m11: i32,
    /// Vertical contribution from x.
    pub m12: i32,
    /// Horizontal contribution from y.
    pub m21: i32,
    /// Vertical contribution from y.
    pub m22: i32,
    /// Horizontal translation.
    pub tx: i32,
    /// Vertical translation.
    pub ty: i32,
}

impl PaintTransform {
    /// Construct an affine transform without applying admission limits.
    #[must_use]
    pub const fn new(m11: i32, m12: i32, m21: i32, m22: i32, tx: i32, ty: i32) -> Self {
        Self { m11, m12, m21, m22, tx, ty }
    }

    /// Return the identity transform.
    #[must_use]
    pub const fn identity() -> Self {
        Self::new(PAINT_TRANSFORM_IDENTITY, 0, 0, PAINT_TRANSFORM_IDENTITY, 0, 0)
    }

    /// Return an integer translation transform.
    #[must_use]
    pub const fn translation(x: i32, y: i32) -> Self {
        Self::new(PAINT_TRANSFORM_IDENTITY, 0, 0, PAINT_TRANSFORM_IDENTITY, x, y)
    }

    /// Return an integer scale transform.
    #[must_use]
    pub const fn scale(x: i32, y: i32) -> Self {
        Self::new(x, 0, 0, y, 0, 0)
    }

    /// Validate coefficients and translations against default bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a coefficient or translation is outside bounds.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_transform(self, MAX_PAINT_DIMENSION)
    }

    /// Apply with checked arithmetic.
    ///
    /// # Errors
    ///
    /// Returns an error when the transformed point cannot be represented.
    pub fn apply(self, point: PaintPoint) -> Result<PaintPoint, PaintError> {
        let x = i64::from(self.m11)
            .checked_mul(i64::from(point.x))
            .and_then(|value| value.checked_add(i64::from(self.m21) * i64::from(point.y)))
            .and_then(|value| value.checked_add(i64::from(self.tx)))
            .ok_or_else(|| {
                PaintError::overflow("paint transform horizontal coordinate overflowed")
            })?;
        let y = i64::from(self.m12)
            .checked_mul(i64::from(point.x))
            .and_then(|value| value.checked_add(i64::from(self.m22) * i64::from(point.y)))
            .and_then(|value| value.checked_add(i64::from(self.ty)))
            .ok_or_else(|| {
                PaintError::overflow("paint transform vertical coordinate overflowed")
            })?;
        let x = i32::try_from(x).map_err(|_| {
            PaintError::overflow("paint transform horizontal coordinate overflowed")
        })?;
        let y = i32::try_from(y)
            .map_err(|_| PaintError::overflow("paint transform vertical coordinate overflowed"))?;
        Ok(PaintPoint::new(x, y))
    }
}

impl Default for PaintTransform {
    fn default() -> Self {
        Self::identity()
    }
}

/// Coordinate space from which a clip shape is expressed.
///
/// The clip transform maps the shape into the chain's shared coordinate
/// space. The space is retained as semantic metadata so a later lowerer can
/// distinguish local, parent, and viewport ownership without changing the
/// bounded geometry calculations performed here.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub enum PaintClipSpace {
    /// Coordinates local to the node that owns the clip.
    #[default]
    Local,
    /// Coordinates inherited from the clip's parent.
    Parent,
    /// Coordinates in the root viewport.
    Viewport,
}

/// Alias for callers using the shorter coordinate-space spelling.
pub type ClipSpace = PaintClipSpace;

/// Alias for callers using the generic paint coordinate-space spelling.
pub type PaintCoordinateSpace = PaintClipSpace;

/// Conservative shape retained by an immutable clip chain.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintClipShape {
    /// An axis-aligned rectangular clip.
    Rect(PaintRect),
    /// A rounded rectangular clip. Its outer rectangle is used for bounds.
    RoundedRect {
        /// Outer rectangle of the rounded clip.
        bounds: PaintRect,
        /// Shared corner radius.
        radius: u32,
    },
    /// A clip that contains no points.
    Empty,
}

impl PaintClipShape {
    /// Construct an axis-aligned rectangular shape.
    #[must_use]
    pub const fn rect(bounds: PaintRect) -> Self {
        Self::Rect(bounds)
    }

    /// Construct a rounded rectangular shape.
    #[must_use]
    pub const fn rounded_rect(bounds: PaintRect, radius: u32) -> Self {
        Self::RoundedRect { bounds, radius }
    }

    /// Construct an explicitly empty shape.
    #[must_use]
    pub const fn empty() -> Self {
        Self::Empty
    }

    /// Return the shape kind.
    #[must_use]
    pub const fn kind(self) -> PaintClipKind {
        match self {
            Self::Rect(_) => PaintClipKind::Rect,
            Self::RoundedRect { .. } => PaintClipKind::RoundedRect,
            Self::Empty => PaintClipKind::Empty,
        }
    }

    /// Return the conservative outer bounds, if the shape is non-empty.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        match self {
            Self::Rect(bounds) | Self::RoundedRect { bounds, .. } => Some(bounds),
            Self::Empty => None,
        }
    }

    /// Return the rounded corner radius, if this is a rounded rectangle.
    #[must_use]
    pub const fn radius(self) -> Option<u32> {
        match self {
            Self::RoundedRect { radius, .. } => Some(radius),
            Self::Rect(_) | Self::Empty => None,
        }
    }
}

/// Stable kind of a clip shape.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintClipKind {
    /// An axis-aligned rectangular clip.
    Rect,
    /// A rounded rectangular clip.
    RoundedRect,
    /// An explicitly empty clip.
    Empty,
}

/// Alias for callers using the shorter clip-shape spelling.
pub type ClipShape = PaintClipShape;

/// Alias for callers using the shorter immutable-chain spelling.
pub type ClipChain = PaintClipChain;

/// Alias for callers using the explicit coordinate-space spelling.
pub type ClipCoordinateSpace = PaintClipSpace;

/// Position of an entry in a [`PaintClipChain`].
pub type PaintClipId = usize;

/// Alias for callers using the shorter clip identifier spelling.
pub type ClipId = PaintClipId;

/// Alias for callers using the entry spelling.
pub type PaintClipEntry = PaintClip;

/// Alias for callers using the node spelling.
pub type PaintClipNode = PaintClip;

/// One immutable clip-chain entry.
///
/// A parent is an index into the same chain. Chains only admit parents that
/// have already been written, which makes cycles unrepresentable after
/// admission and keeps effective-bound calculation iterative and bounded.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct PaintClip {
    shape: PaintClipShape,
    transform: PaintTransform,
    space: PaintClipSpace,
    parent: Option<PaintClipId>,
}

impl PaintClip {
    /// Construct a clip entry from a shape in local coordinates.
    #[must_use]
    pub const fn new(shape: PaintClipShape) -> Self {
        Self {
            shape,
            transform: PaintTransform::identity(),
            space: PaintClipSpace::Local,
            parent: None,
        }
    }

    /// Construct a rectangular clip entry.
    #[must_use]
    pub const fn rect(bounds: PaintRect) -> Self {
        Self::new(PaintClipShape::rect(bounds))
    }

    /// Construct a rounded rectangular clip entry.
    #[must_use]
    pub const fn rounded_rect(bounds: PaintRect, radius: u32) -> Self {
        Self::new(PaintClipShape::rounded_rect(bounds, radius))
    }

    /// Construct an explicitly empty clip entry.
    #[must_use]
    pub const fn empty() -> Self {
        Self::new(PaintClipShape::empty())
    }

    /// Replace the parent entry.
    #[must_use]
    pub const fn with_parent(mut self, parent: PaintClipId) -> Self {
        self.parent = Some(parent);
        self
    }

    /// Replace the optional parent entry.
    #[must_use]
    pub const fn with_parent_option(mut self, parent: Option<PaintClipId>) -> Self {
        self.parent = parent;
        self
    }

    /// Make this entry a root entry.
    #[must_use]
    pub const fn without_parent(mut self) -> Self {
        self.parent = None;
        self
    }

    /// Replace the shape-to-chain transform.
    #[must_use]
    pub const fn with_transform(mut self, transform: PaintTransform) -> Self {
        self.transform = transform;
        self
    }

    /// Replace the source coordinate space.
    #[must_use]
    pub const fn with_space(mut self, space: PaintClipSpace) -> Self {
        self.space = space;
        self
    }

    /// Replace the source coordinate space.
    #[must_use]
    pub const fn with_coordinate_space(self, space: PaintClipSpace) -> Self {
        self.with_space(space)
    }

    /// Return the retained shape.
    #[must_use]
    pub const fn shape(self) -> PaintClipShape {
        self.shape
    }

    /// Return the conservative source bounds, if non-empty.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        self.shape.bounds()
    }

    /// Return the shape kind.
    #[must_use]
    pub const fn kind(self) -> PaintClipKind {
        self.shape.kind()
    }

    /// Return the source coordinate space.
    #[must_use]
    pub const fn space(self) -> PaintClipSpace {
        self.space
    }

    /// Return the source coordinate space.
    #[must_use]
    pub const fn coordinate_space(self) -> PaintClipSpace {
        self.space()
    }

    /// Return the shape-to-chain transform.
    #[must_use]
    pub const fn transform(self) -> PaintTransform {
        self.transform
    }

    /// Return the optional parent entry.
    #[must_use]
    pub const fn parent(self) -> Option<PaintClipId> {
        self.parent
    }
}

/// A bounded builder for immutable clip chains.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintClipChainBuilder {
    clips: Vec<PaintClip>,
    limits: PaintLimits,
}

impl PaintClipChainBuilder {
    /// Construct a builder with default paint limits.
    #[must_use]
    pub fn new() -> Self {
        Self { clips: Vec::new(), limits: PaintLimits::default() }
    }

    /// Construct a builder with explicit paint limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self { clips: Vec::new(), limits })
    }

    /// Append a clip below the current last entry when it has no parent.
    ///
    /// Explicit parents are preserved. This is the compact form for the
    /// common linear nested chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip bound is exceeded.
    pub fn push(&mut self, clip: PaintClip) -> Result<PaintClipId, PaintError> {
        let clip = if clip.parent().is_none() && !self.clips.is_empty() {
            clip.with_parent(self.clips.len().saturating_sub(1))
        } else {
            clip
        };
        self.push_with_parent(clip, clip.parent())
    }

    /// Append a root clip without inheriting the current last entry.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip bound is exceeded.
    pub fn push_root(&mut self, clip: PaintClip) -> Result<PaintClipId, PaintError> {
        self.push_with_parent(clip, None)
    }

    /// Append a clip with an explicit parent.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip bound is exceeded.
    pub fn push_with_parent(
        &mut self,
        clip: PaintClip,
        parent: Option<PaintClipId>,
    ) -> Result<PaintClipId, PaintError> {
        if self.clips.len() >= self.limits.max_nodes || self.clips.len() >= MAX_PAINT_CLIPS {
            return Err(PaintError::limit(format!(
                "paint clip chain exceeds maximum {} entries",
                self.limits.max_nodes.min(MAX_PAINT_CLIPS)
            )));
        }
        let index = self.clips.len();
        self.clips.push(clip.with_parent_option(parent));
        Ok(index)
    }

    /// Finish admission and return an immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn finish(self) -> Result<PaintClipChain, PaintError> {
        PaintClipChain::from_clips_with_limits(self.clips, self.limits)
    }

    /// Return the number of pending entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.clips.len()
    }

    /// Return whether no entries are pending.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.clips.is_empty()
    }

    /// Return the configured limits.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }
}

impl Default for PaintClipChainBuilder {
    fn default() -> Self {
        Self::new()
    }
}

/// An immutable, bounded chain of rectangular or rounded clips.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintClipChain {
    clips: Box<[PaintClip]>,
    effective_per_clip: Box<[Option<PaintRect>]>,
    effective_bounds: Option<PaintRect>,
    depth: usize,
    limits: PaintLimits,
}

impl PaintClipChain {
    /// Construct an unconstrained empty chain.
    #[must_use]
    pub fn new() -> Self {
        Self {
            clips: Box::new([]),
            effective_per_clip: Box::new([]),
            effective_bounds: None,
            depth: 0,
            limits: PaintLimits::default(),
        }
    }

    /// Construct a chain from admitted clip entries with default limits.
    ///
    /// Parent links must point to an earlier entry. Entries without parents
    /// are roots; use [`PaintClipChainBuilder::push`] for implicit linear
    /// nesting.
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn from_clips<I>(clips: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintClip>,
    {
        Self::from_clips_with_limits_iter(clips, PaintLimits::default())
    }

    /// Construct a chain from clip entries.
    ///
    /// This is an explicit fallible spelling of [`Self::from_clips`].
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn try_from_clips<I>(clips: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintClip>,
    {
        Self::from_clips(clips)
    }

    /// Construct a chain from one clip entry.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip is invalid.
    pub fn from_clip(clip: PaintClip) -> Result<Self, PaintError> {
        Self::from_clips([clip])
    }

    /// Construct an empty chain with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self {
            clips: Box::new([]),
            effective_per_clip: Box::new([]),
            effective_bounds: None,
            depth: 0,
            limits,
        })
    }

    /// Construct a chain from entries with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn from_clips_with_limits(
        clips: Vec<PaintClip>,
        limits: PaintLimits,
    ) -> Result<Self, PaintError> {
        Self::from_clips_with_limits_iter(clips, limits)
    }

    fn from_clips_with_limits_iter<I>(clips: I, limits: PaintLimits) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintClip>,
    {
        limits.validate()?;
        let mut entries = Vec::new();
        for clip in clips {
            if entries.len() >= limits.max_nodes || entries.len() >= MAX_PAINT_CLIPS {
                return Err(PaintError::limit(format!(
                    "paint clip chain exceeds maximum {} entries",
                    limits.max_nodes.min(MAX_PAINT_CLIPS)
                )));
            }
            entries.push(clip);
        }
        let (effective_per_clip, effective_bounds, depth) = admit_clip_entries(&entries, &limits)?;
        Ok(Self {
            clips: entries.into_boxed_slice(),
            effective_per_clip: effective_per_clip.into_boxed_slice(),
            effective_bounds,
            depth,
            limits,
        })
    }

    /// Construct a builder with default limits.
    #[must_use]
    pub fn builder() -> PaintClipChainBuilder {
        PaintClipChainBuilder::new()
    }

    /// Construct a builder with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn builder_with_limits(limits: PaintLimits) -> Result<PaintClipChainBuilder, PaintError> {
        PaintClipChainBuilder::with_limits(limits)
    }

    /// Append one entry and return a new immutable chain.
    ///
    /// An entry without an explicit parent inherits the previous entry. Use
    /// [`Self::with_root_clip`] to append a root entry instead.
    ///
    /// # Errors
    ///
    /// Returns an error when the resulting chain is invalid.
    pub fn with_clip(&self, clip: PaintClip) -> Result<Self, PaintError> {
        let parent = if clip.parent().is_none() && !self.clips.is_empty() {
            Some(self.clips.len().saturating_sub(1))
        } else {
            clip.parent()
        };
        let mut clips = self.clips.to_vec();
        clips.push(clip.with_parent_option(parent));
        Self::from_clips_with_limits(clips, self.limits)
    }

    /// Append one root entry and return a new immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the resulting chain is invalid.
    pub fn with_root_clip(&self, clip: PaintClip) -> Result<Self, PaintError> {
        let mut clips = self.clips.to_vec();
        clips.push(clip.without_parent());
        Self::from_clips_with_limits(clips, self.limits)
    }

    /// Alias for [`Self::with_clip`].
    ///
    /// # Errors
    ///
    /// Returns an error when the resulting chain is invalid.
    pub fn append(&self, clip: PaintClip) -> Result<Self, PaintError> {
        self.with_clip(clip)
    }

    /// Return entries in deterministic source order.
    #[must_use]
    pub fn clips(&self) -> &[PaintClip] {
        &self.clips
    }

    /// Return an iterator over entries in source order.
    pub fn iter(&self) -> std::slice::Iter<'_, PaintClip> {
        self.clips.iter()
    }

    /// Return configured admission limits.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }

    /// Return the number of entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.clips.len()
    }

    /// Return whether no entries or visible intersection were admitted.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.effective_bounds.is_none()
    }

    /// Return whether this chain has no clip entries and therefore imposes no
    /// clipping restriction.
    #[must_use]
    pub const fn is_unbounded(&self) -> bool {
        self.clips.is_empty()
    }

    /// Return whether the admitted entries have an empty intersection.
    #[must_use]
    pub const fn is_effectively_empty(&self) -> bool {
        !self.clips.is_empty() && self.effective_bounds.is_none()
    }

    /// Return the maximum parent depth in the chain.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return the conservative effective bounds of the full chain.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return the conservative bounds used by allocation and cell fallback.
    #[must_use]
    pub const fn bounds(&self) -> Option<PaintRect> {
        self.effective_bounds()
    }

    /// Return the conservative effective bounds for one entry.
    #[must_use]
    pub fn effective_bounds_for(&self, id: PaintClipId) -> Option<PaintRect> {
        self.effective_per_clip.get(id).copied().flatten()
    }

    /// Return the parent entry for one clip.
    #[must_use]
    pub fn parent(&self, id: PaintClipId) -> Option<PaintClipId> {
        self.clips.get(id).and_then(|clip| clip.parent())
    }

    /// Validate retained metadata and geometry without mutation.
    ///
    /// # Errors
    ///
    /// Returns an error when retained metadata no longer matches the bounded
    /// entries. The private entries make this an invariant check for callers.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.limits.validate()?;
        let (effective_per_clip, effective_bounds, depth) =
            admit_clip_entries(&self.clips, &self.limits)?;
        if effective_per_clip.as_slice() != self.effective_per_clip.as_ref()
            || effective_bounds != self.effective_bounds
            || depth != self.depth
        {
            return Err(PaintError::invalid("paint clip chain admission metadata is inconsistent"));
        }
        Ok(())
    }

    /// Validate this chain under another paint limit set.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain exceeds the supplied limits.
    pub fn validate_with_limits(&self, limits: PaintLimits) -> Result<(), PaintError> {
        self.effective_bounds_for_limits(limits).map(|_| ())
    }

    /// Recalculate effective bounds under another paint limit set.
    ///
    /// This is used when a chain is embedded in a list with stricter limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain exceeds the supplied limits.
    pub fn effective_bounds_for_limits(
        &self,
        limits: PaintLimits,
    ) -> Result<Option<PaintRect>, PaintError> {
        let (_, effective_bounds, _) = admit_clip_entries(&self.clips, &limits)?;
        Ok(effective_bounds)
    }

    /// Return the conservative effective bounds for one entry.
    #[must_use]
    pub fn bounds_for(&self, id: PaintClipId) -> Option<PaintRect> {
        self.effective_bounds_for(id)
    }
}

impl Default for PaintClipChain {
    fn default() -> Self {
        Self::new()
    }
}

impl<'a> IntoIterator for &'a PaintClipChain {
    type Item = &'a PaintClip;
    type IntoIter = std::slice::Iter<'a, PaintClip>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl TryFrom<Vec<PaintClip>> for PaintClipChain {
    type Error = PaintError;

    fn try_from(clips: Vec<PaintClip>) -> Result<Self, Self::Error> {
        Self::from_clips(clips)
    }
}

/// Metadata retained for later stacking resolution.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct StackingMetadata {
    /// Author-provided z-index.
    pub z_index: i32,
    /// Stable source order used to break equal z-indices.
    pub order: u64,
    /// Whether this node starts an isolated stacking context.
    pub context: bool,
}

impl StackingMetadata {
    /// Construct stacking metadata for a paint node.
    #[must_use]
    pub const fn new(z_index: i32, order: u64, context: bool) -> Self {
        Self { z_index, order, context }
    }

    /// Construct metadata for an isolated stacking context.
    #[must_use]
    pub const fn isolated(z_index: i32, order: u64) -> Self {
        Self::new(z_index, order, true)
    }

    /// Replace the signed z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Replace the stable source-order hint.
    #[must_use]
    pub const fn with_order(mut self, order: u64) -> Self {
        self.order = order;
        self
    }

    /// Alias for [`Self::with_order`].
    #[must_use]
    pub const fn with_source_order(self, order: u64) -> Self {
        self.with_order(order)
    }

    /// Replace the isolation flag.
    #[must_use]
    pub const fn with_isolation(mut self, isolated: bool) -> Self {
        self.context = isolated;
        self
    }

    /// Return whether the metadata starts an isolated context.
    #[must_use]
    pub const fn is_isolated(self) -> bool {
        self.context
    }

    /// Alias for [`Self::is_isolated`].
    #[must_use]
    pub const fn isolation(self) -> bool {
        self.is_isolated()
    }
}

/// Paint-prefixed spelling for `StackingMetadata`.
pub type PaintStacking = StackingMetadata;

/// A reference to native text positioned in the paint stream.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeTextAnchor {
    /// Stable text resource reference.
    pub resource: PaintResourceRef,
    /// Bounds reserved by the text resource.
    pub bounds: PaintRect,
    /// Baseline in paint coordinates.
    pub baseline: i32,
    /// Native-versus-raster policy for this text.
    pub policy: NativeTextPolicy,
    /// Semantic text retained separately from native glyphs or raster pixels.
    pub source: Option<NativeTextSource>,
    /// Explicit reason data supplied when this text is raster-promoted.
    pub promotion: Option<RasterPromotionMetadata>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl NativeTextAnchor {
    /// Construct an anchor with default baseline and stacking metadata.
    #[must_use]
    pub const fn new(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self {
            resource,
            bounds,
            baseline: 0,
            policy: NativeTextPolicy::Preferred,
            source: None,
            promotion: None,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace the baseline.
    #[must_use]
    pub const fn with_baseline(mut self, baseline: i32) -> Self {
        self.baseline = baseline;
        self
    }

    /// Replace the native-versus-raster policy.
    #[must_use]
    pub const fn with_policy(mut self, policy: NativeTextPolicy) -> Self {
        self.policy = policy;
        self
    }

    /// Alias for [`Self::with_policy`].
    #[must_use]
    pub const fn with_native_policy(self, policy: NativeTextPolicy) -> Self {
        self.with_policy(policy)
    }

    /// Alias for [`Self::with_policy`].
    #[must_use]
    pub const fn with_preference(self, preference: NativeTextPolicy) -> Self {
        self.with_policy(preference)
    }

    /// Attach semantic/source text metadata.
    #[must_use]
    pub fn with_source(mut self, source: NativeTextSource) -> Self {
        self.source = Some(source);
        self
    }

    /// Alias for [`Self::with_source`].
    #[must_use]
    pub fn with_text_source(self, source: NativeTextSource) -> Self {
        self.with_source(source)
    }

    /// Attach semantic, copy, and search text inherited from one source string.
    ///
    /// # Errors
    ///
    /// Returns an error when the source text exceeds the retained metadata
    /// bound.
    pub fn with_source_text<T: AsRef<str>>(mut self, source_text: T) -> Result<Self, PaintError> {
        self.source = Some(NativeTextSource::new(source_text)?);
        Ok(self)
    }

    /// Attach explicit raster-promotion metadata.
    #[must_use]
    pub fn with_promotion(mut self, promotion: RasterPromotionMetadata) -> Self {
        self.promotion = Some(promotion);
        self
    }

    /// Alias for [`Self::with_promotion`].
    #[must_use]
    pub fn with_raster_promotion(self, promotion: RasterPromotionMetadata) -> Self {
        self.with_promotion(promotion)
    }

    /// Attach one raster-promotion reason.
    #[must_use]
    pub fn with_promotion_reason(mut self, reason: RasterPromotionReason) -> Self {
        let promotion = self.promotion.take().unwrap_or_default().with_reason(reason);
        self.promotion = Some(promotion);
        self
    }

    /// Attach bounded promotion metadata from a reason sequence.
    ///
    /// # Errors
    ///
    /// Returns an error when the reason sequence exceeds its bound.
    pub fn with_promotion_reasons<I>(mut self, reasons: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = RasterPromotionReason>,
    {
        self.promotion = Some(RasterPromotionMetadata::from_reasons(reasons)?);
        Ok(self)
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }

    /// Return this text's native-versus-raster policy.
    #[must_use]
    pub const fn policy(&self) -> NativeTextPolicy {
        self.policy
    }

    /// Alias for [`Self::policy`].
    #[must_use]
    pub const fn native_policy(&self) -> NativeTextPolicy {
        self.policy()
    }

    /// Return semantic/source text metadata, if supplied.
    #[must_use]
    pub const fn source(&self) -> Option<&NativeTextSource> {
        self.source.as_ref()
    }

    /// Return explicit raster-promotion metadata, if supplied.
    #[must_use]
    pub const fn promotion(&self) -> Option<&RasterPromotionMetadata> {
        self.promotion.as_ref()
    }

    /// Alias for [`Self::promotion`].
    #[must_use]
    pub const fn raster_promotion(&self) -> Option<&RasterPromotionMetadata> {
        self.promotion()
    }

    /// Return whether this anchor carries an explicit raster-promotion reason.
    #[must_use]
    pub fn is_promoted(&self) -> bool {
        self.promotion.as_ref().is_some_and(RasterPromotionMetadata::is_promoted)
    }
}

/// A native cell surface referenced from the paint stream.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellSurface {
    /// Stable cell-surface resource reference.
    pub resource: PaintResourceRef,
    /// Bounds reserved by the surface.
    pub bounds: PaintRect,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl CellSurface {
    /// Construct a cell surface with default stacking metadata.
    #[must_use]
    pub const fn new(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self {
            resource,
            bounds,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A solid rectangle paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rect {
    /// Rectangle geometry.
    pub bounds: PaintRect,
    /// Fill color.
    pub fill: PaintColor,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Rect {
    /// Construct a rectangle with default stacking metadata.
    #[must_use]
    pub const fn new(bounds: PaintRect, fill: PaintColor) -> Self {
        Self { bounds, fill, stacking: StackingMetadata { z_index: 0, order: 0, context: false } }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A rounded solid rectangle paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoundedRect {
    /// Rectangle geometry.
    pub bounds: PaintRect,
    /// Radius shared by all four corners.
    pub radius: u32,
    /// Fill color.
    pub fill: PaintColor,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl RoundedRect {
    /// Construct a rounded rectangle with default stacking metadata.
    #[must_use]
    pub const fn new(bounds: PaintRect, radius: u32, fill: PaintColor) -> Self {
        Self {
            bounds,
            radius,
            fill,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A linear gradient paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Gradient {
    /// Gradient output geometry.
    pub bounds: PaintRect,
    /// Start point.
    pub start: PaintPoint,
    /// End point.
    pub end: PaintPoint,
    /// Ordered normalized stops.
    pub stops: Vec<GradientStop>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Gradient {
    /// Construct a linear gradient with default stacking metadata.
    #[must_use]
    pub fn new(
        bounds: PaintRect,
        start: PaintPoint,
        end: PaintPoint,
        stops: Vec<GradientStop>,
    ) -> Self {
        Self { bounds, start, end, stops, stacking: StackingMetadata::default() }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A shadow paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Shadow {
    /// Source geometry to shadow.
    pub bounds: PaintRect,
    /// Signed shadow translation.
    pub offset: PaintPoint,
    /// Blur radius in paint units.
    pub blur_radius: u32,
    /// Expansion around source geometry.
    pub spread: u32,
    /// Shadow color.
    pub color: PaintColor,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Shadow {
    /// Construct a shadow with default stacking metadata.
    #[must_use]
    pub const fn new(
        bounds: PaintRect,
        offset: PaintPoint,
        blur_radius: u32,
        spread: u32,
        color: PaintColor,
    ) -> Self {
        Self {
            bounds,
            offset,
            blur_radius,
            spread,
            color,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// Paint-prefixed spelling for Shadow.
pub type PaintShadow = Shadow;

/// An image resource paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Image {
    /// Stable image resource reference.
    pub resource: PaintResourceRef,
    /// Destination geometry.
    pub bounds: PaintRect,
    /// Optional source crop in resource coordinates.
    pub source: Option<PaintRect>,
    /// Opacity (0 is transparent and 255 is opaque).
    pub opacity: u8,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Image {
    /// Construct an image with full opacity and default stacking metadata.
    #[must_use]
    pub const fn new(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self {
            resource,
            bounds,
            source: None,
            opacity: u8::MAX,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Set an optional source crop.
    #[must_use]
    pub const fn with_source(mut self, source: PaintRect) -> Self {
        self.source = Some(source);
        self
    }

    /// Set opacity.
    #[must_use]
    pub const fn with_opacity(mut self, opacity: u8) -> Self {
        self.opacity = opacity;
        self
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A clip node containing an ordered child sequence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Clip {
    /// Clip rectangle.
    pub rect: PaintRect,
    /// Nodes painted within the clip.
    pub children: Vec<PaintNode>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Clip {
    /// Construct a clip with default stacking metadata.
    #[must_use]
    pub fn new(rect: PaintRect, children: Vec<PaintNode>) -> Self {
        Self { rect, children, stacking: StackingMetadata { z_index: 0, order: 0, context: false } }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A paint node containing children under an immutable clip chain.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintClipChainNode {
    /// Rectangular or rounded clips applied to every child.
    pub chain: PaintClipChain,
    /// Nodes painted under the chain.
    pub children: Vec<PaintNode>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl PaintClipChainNode {
    /// Construct a clip-chain node with default stacking metadata.
    #[must_use]
    pub fn new(chain: PaintClipChain, children: Vec<PaintNode>) -> Self {
        Self { chain, children, stacking: StackingMetadata::default() }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// Short spelling for [`PaintClipChainNode`].
pub type ClipChainNode = PaintClipChainNode;

/// A transform node containing an ordered child sequence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transform {
    /// Bounds reserved by transformed content.
    pub bounds: PaintRect,
    /// Affine transform applied to children.
    pub transform: PaintTransform,
    /// Nodes painted under the transform.
    pub children: Vec<PaintNode>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Transform {
    /// Construct a transform with default stacking metadata.
    #[must_use]
    pub fn new(bounds: PaintRect, transform: PaintTransform, children: Vec<PaintNode>) -> Self {
        Self {
            bounds,
            transform,
            children,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A composited group whose children share one opacity.
///
/// Opacity groups remain structural `PaintIR` nodes. They are not rasterized or
/// lowered here; a renderer can decide whether it supports the group while
/// retaining the ordered child context and its source metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpacityGroup {
    /// Bounds reserved by the group.
    pub bounds: PaintRect,
    /// Group opacity (0 is transparent and 255 is opaque).
    pub opacity: u8,
    /// Nodes composited into the group in source order.
    pub children: Vec<PaintNode>,
    /// Metadata for the group's placement in its parent context.
    pub stacking: StackingMetadata,
}

impl OpacityGroup {
    /// Construct an opacity group with default stacking metadata.
    #[must_use]
    pub fn new(bounds: PaintRect, opacity: u8, children: Vec<PaintNode>) -> Self {
        Self { bounds, opacity, children, stacking: StackingMetadata::default() }
    }

    /// Replace the group opacity.
    #[must_use]
    pub const fn with_opacity(mut self, opacity: u8) -> Self {
        self.opacity = opacity;
        self
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// Short spelling for [`OpacityGroup`].
pub type Opacity = OpacityGroup;

/// Kinds of nodes admitted by `PaintList`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintNodeKind {
    /// A registered extension-owned typed paint node.
    Custom,
    /// A native text resource anchor.
    NativeTextAnchor,
    /// A native cell surface resource.
    CellSurface,
    /// A solid rectangle.
    Rect,
    /// A rounded solid rectangle.
    RoundedRect,
    /// A linear gradient.
    Gradient,
    /// A shadow.
    Shadow,
    /// An image resource.
    Image,
    /// A clip containing child nodes.
    Clip,
    /// An immutable rectangular or rounded clip chain containing child nodes.
    ClipChain,
    /// An affine transform containing child nodes.
    Transform,
    /// A group whose children are composited with one opacity.
    OpacityGroup,
}

/// One renderer-neutral paint operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PaintNode {
    /// Paint one registered extension-owned typed node.
    Custom(CustomPaintNode),
    /// Position a native text resource.
    NativeTextAnchor(NativeTextAnchor),
    /// Paint a native cell surface resource.
    CellSurface(CellSurface),
    /// Paint a solid rectangle.
    Rect(Rect),
    /// Paint a rounded rectangle.
    RoundedRect(RoundedRect),
    /// Paint a linear gradient.
    Gradient(Gradient),
    /// Paint a shadow.
    Shadow(Shadow),
    /// Paint an image resource.
    Image(Image),
    /// Restrict child painting to a rectangle.
    Clip(Clip),
    /// Restrict child painting to an immutable clip chain.
    ClipChain(PaintClipChainNode),
    /// Apply an affine transform to child painting.
    Transform(Transform),
    /// Composite child painting with one opacity.
    OpacityGroup(OpacityGroup),
}

impl PaintNode {
    /// Construct a registered custom paint node.
    #[must_use]
    pub const fn custom(node: CustomPaintNode) -> Self {
        Self::Custom(node)
    }

    /// Alias for [`Self::custom`].
    #[must_use]
    pub const fn custom_paint(node: CustomPaintNode) -> Self {
        Self::Custom(node)
    }

    /// Construct a native text anchor node.
    #[must_use]
    pub const fn native_text_anchor(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::NativeTextAnchor(NativeTextAnchor::new(resource, bounds))
    }

    /// Construct a native text anchor with semantic/source metadata.
    #[must_use]
    pub fn native_text_with_source(
        resource: PaintResourceRef,
        bounds: PaintRect,
        source: NativeTextSource,
    ) -> Self {
        Self::NativeTextAnchor(NativeTextAnchor::new(resource, bounds).with_source(source))
    }

    /// Replace the policy on a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_native_text_policy(mut self, policy: NativeTextPolicy) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.policy = policy;
        }
        self
    }

    /// Alias for [`Self::with_native_text_policy`].
    #[must_use]
    pub fn with_policy(self, policy: NativeTextPolicy) -> Self {
        self.with_native_text_policy(policy)
    }

    /// Attach semantic/source metadata to a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_text_source(mut self, source: NativeTextSource) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.source = Some(source);
        }
        self
    }

    /// Attach one source string to a native text anchor, leaving other nodes intact.
    ///
    /// # Errors
    ///
    /// Returns an error when the source text exceeds the retained metadata
    /// bound.
    pub fn with_source_text<T: AsRef<str>>(mut self, source_text: T) -> Result<Self, PaintError> {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.source = Some(NativeTextSource::new(source_text)?);
        }
        Ok(self)
    }

    /// Attach promotion metadata to a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_raster_promotion(mut self, promotion: RasterPromotionMetadata) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.promotion = Some(promotion);
        }
        self
    }

    /// Attach one promotion reason to a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_promotion_reason(mut self, reason: RasterPromotionReason) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.promotion = Some(node.promotion.take().unwrap_or_default().with_reason(reason));
        }
        self
    }

    /// Construct a native cell surface node.
    #[must_use]
    pub const fn cell_surface(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::CellSurface(CellSurface::new(resource, bounds))
    }

    /// Construct a solid rectangle node.
    #[must_use]
    pub const fn rect(bounds: PaintRect, fill: PaintColor) -> Self {
        Self::Rect(Rect::new(bounds, fill))
    }

    /// Construct a rounded rectangle node.
    #[must_use]
    pub const fn rounded_rect(bounds: PaintRect, radius: u32, fill: PaintColor) -> Self {
        Self::RoundedRect(RoundedRect::new(bounds, radius, fill))
    }

    /// Construct a linear gradient node.
    #[must_use]
    pub fn gradient(
        bounds: PaintRect,
        start: PaintPoint,
        end: PaintPoint,
        stops: Vec<GradientStop>,
    ) -> Self {
        Self::Gradient(Gradient::new(bounds, start, end, stops))
    }

    /// Construct a shadow node.
    #[must_use]
    pub const fn shadow(
        bounds: PaintRect,
        offset: PaintPoint,
        blur_radius: u32,
        spread: u32,
        color: PaintColor,
    ) -> Self {
        Self::Shadow(Shadow::new(bounds, offset, blur_radius, spread, color))
    }

    /// Construct an image node.
    #[must_use]
    pub const fn image(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::Image(Image::new(resource, bounds))
    }

    /// Construct a clip node.
    #[must_use]
    pub fn clip(rect: PaintRect, children: Vec<Self>) -> Self {
        Self::Clip(Clip::new(rect, children))
    }

    /// Construct a node with an immutable clip chain.
    #[must_use]
    pub fn clip_chain(chain: PaintClipChain, children: Vec<Self>) -> Self {
        Self::ClipChain(PaintClipChainNode::new(chain, children))
    }

    /// Apply an immutable clip chain to one existing node.
    #[must_use]
    pub fn with_clip_chain(self, chain: PaintClipChain) -> Self {
        Self::clip_chain(chain, vec![self])
    }

    /// Construct a transform node.
    #[must_use]
    pub fn transform(bounds: PaintRect, transform: PaintTransform, children: Vec<Self>) -> Self {
        Self::Transform(Transform::new(bounds, transform, children))
    }

    /// Construct an opacity group.
    #[must_use]
    pub fn opacity_group(bounds: PaintRect, opacity: u8, children: Vec<Self>) -> Self {
        Self::OpacityGroup(OpacityGroup::new(bounds, opacity, children))
    }

    /// Alias for [`Self::opacity_group`].
    #[must_use]
    pub fn opacity(bounds: PaintRect, opacity: u8, children: Vec<Self>) -> Self {
        Self::opacity_group(bounds, opacity, children)
    }

    /// Replace this node's stacking metadata without changing its paint data.
    #[must_use]
    pub fn with_stacking(self, stacking: StackingMetadata) -> Self {
        match self {
            Self::Custom(node) => Self::Custom(node.with_stacking(stacking)),
            Self::NativeTextAnchor(mut node) => {
                node.stacking = stacking;
                Self::NativeTextAnchor(node)
            }
            Self::CellSurface(mut node) => {
                node.stacking = stacking;
                Self::CellSurface(node)
            }
            Self::Rect(mut node) => {
                node.stacking = stacking;
                Self::Rect(node)
            }
            Self::RoundedRect(mut node) => {
                node.stacking = stacking;
                Self::RoundedRect(node)
            }
            Self::Gradient(mut node) => {
                node.stacking = stacking;
                Self::Gradient(node)
            }
            Self::Shadow(mut node) => {
                node.stacking = stacking;
                Self::Shadow(node)
            }
            Self::Image(mut node) => {
                node.stacking = stacking;
                Self::Image(node)
            }
            Self::Clip(mut node) => {
                node.stacking = stacking;
                Self::Clip(node)
            }
            Self::ClipChain(mut node) => {
                node.stacking = stacking;
                Self::ClipChain(node)
            }
            Self::Transform(mut node) => {
                node.stacking = stacking;
                Self::Transform(node)
            }
            Self::OpacityGroup(mut node) => {
                node.stacking = stacking;
                Self::OpacityGroup(node)
            }
        }
    }

    /// Return this node's stable kind.
    #[must_use]
    pub const fn kind(&self) -> PaintNodeKind {
        match self {
            Self::Custom(_) => PaintNodeKind::Custom,
            Self::NativeTextAnchor(_) => PaintNodeKind::NativeTextAnchor,
            Self::CellSurface(_) => PaintNodeKind::CellSurface,
            Self::Rect(_) => PaintNodeKind::Rect,
            Self::RoundedRect(_) => PaintNodeKind::RoundedRect,
            Self::Gradient(_) => PaintNodeKind::Gradient,
            Self::Shadow(_) => PaintNodeKind::Shadow,
            Self::Image(_) => PaintNodeKind::Image,
            Self::Clip(_) => PaintNodeKind::Clip,
            Self::ClipChain(_) => PaintNodeKind::ClipChain,
            Self::Transform(_) => PaintNodeKind::Transform,
            Self::OpacityGroup(_) => PaintNodeKind::OpacityGroup,
        }
    }

    /// Return this node's declared bounds before transforms or effects.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        match self {
            Self::Custom(node) => node.bounds(),
            Self::NativeTextAnchor(node) => node.bounds,
            Self::CellSurface(node) => node.bounds,
            Self::Rect(node) => node.bounds,
            Self::RoundedRect(node) => node.bounds,
            Self::Gradient(node) => node.bounds,
            Self::Shadow(node) => node.bounds,
            Self::Image(node) => node.bounds,
            Self::Clip(node) => node.rect,
            Self::ClipChain(node) => match node.chain.effective_bounds() {
                Some(bounds) => bounds,
                None => PaintRect::new(0, 0, 0, 0),
            },
            Self::Transform(node) => node.bounds,
            Self::OpacityGroup(node) => node.bounds,
        }
    }

    /// Return checked effective output bounds after transforms and effects.
    ///
    /// A clip with no visible child output returns None. Transform nodes
    /// compose with descendant transforms; shadows include blur, spread, and
    /// offset in their result.
    ///
    /// # Errors
    ///
    /// Returns an error when geometry, resources, or effective bounds exceed
    /// the default paint limits.
    pub fn effective_bounds(&self) -> Result<Option<PaintRect>, PaintError> {
        let limits = PaintLimits::default();
        let mut node_count = 0;
        let mut clip_count = 0;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget::default();
        let mut custom_usage = CustomPaintUsage::default();
        let mut custom_registrations = BTreeMap::new();
        let mut custom_authorities = BTreeMap::new();
        admit_node(
            self,
            &limits,
            1,
            &mut node_count,
            &mut clip_count,
            &mut resources,
            &mut text_budget,
            &mut custom_usage,
            &mut custom_registrations,
            &mut custom_authorities,
        )
    }

    /// Return this node's stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        match self {
            Self::Custom(node) => node.stacking(),
            Self::NativeTextAnchor(node) => node.stacking,
            Self::CellSurface(node) => node.stacking,
            Self::Rect(node) => node.stacking,
            Self::RoundedRect(node) => node.stacking,
            Self::Gradient(node) => node.stacking,
            Self::Shadow(node) => node.stacking,
            Self::Image(node) => node.stacking,
            Self::Clip(node) => node.stacking,
            Self::ClipChain(node) => node.stacking,
            Self::Transform(node) => node.stacking,
            Self::OpacityGroup(node) => node.stacking,
        }
    }

    /// Return direct child nodes, if this is a clip or transform.
    #[must_use]
    pub fn children(&self) -> &[Self] {
        match self {
            Self::Clip(node) => &node.children,
            Self::ClipChain(node) => &node.children,
            Self::Transform(node) => &node.children,
            Self::OpacityGroup(node) => &node.children,
            _ => &[],
        }
    }

    /// Return native text policy when this is a text anchor.
    #[must_use]
    pub const fn native_text_policy(&self) -> Option<NativeTextPolicy> {
        match self {
            Self::NativeTextAnchor(node) => Some(node.policy),
            _ => None,
        }
    }

    /// Return semantic/source metadata when this is a text anchor.
    #[must_use]
    pub const fn text_source(&self) -> Option<&NativeTextSource> {
        match self {
            Self::NativeTextAnchor(node) => node.source(),
            _ => None,
        }
    }

    /// Return raster-promotion metadata when this is a text anchor.
    #[must_use]
    pub const fn raster_promotion(&self) -> Option<&RasterPromotionMetadata> {
        match self {
            Self::NativeTextAnchor(node) => node.promotion(),
            _ => None,
        }
    }

    /// Return whether this node is an explicitly promoted native text anchor.
    #[must_use]
    pub fn is_text_promoted(&self) -> bool {
        self.raster_promotion().is_some_and(RasterPromotionMetadata::is_promoted)
    }

    /// Validate this node and descendants against default limits.
    ///
    /// # Errors
    ///
    /// Returns an error when this node, geometry, or descendants are invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.effective_bounds().map(|_| ())
    }

    /// Return the registered custom payload when this is a custom node.
    #[must_use]
    pub const fn custom_paint_node(&self) -> Option<&CustomPaintNode> {
        match self {
            Self::Custom(node) => Some(node),
            _ => None,
        }
    }
}

/// Canonical ordered sequence of paint nodes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintList {
    nodes: Vec<PaintNode>,
    limits: PaintLimits,
    node_count: usize,
    clip_count: usize,
    resources: BTreeMap<ResourceIdentity, NonZeroU64>,
    text_bytes: usize,
    text_ranges: usize,
    custom_usage: CustomPaintUsage,
    custom_registrations: BTreeMap<CustomPaintId, CustomPaintRegistration>,
    custom_authorities: BTreeMap<CustomPaintId, CustomPaintAuthority>,
    effective_bounds: Option<PaintRect>,
}

/// Alias spelling for the paint intermediate representation.
pub type PaintIr = PaintList;
/// Contract spelling for the paint intermediate representation.
pub type PaintIR = PaintList;

impl PaintList {
    /// Construct an empty list with default bounds.
    #[must_use]
    pub fn new() -> Self {
        Self {
            nodes: Vec::new(),
            limits: PaintLimits::default(),
            node_count: 0,
            clip_count: 0,
            resources: BTreeMap::new(),
            text_bytes: 0,
            text_ranges: 0,
            custom_usage: CustomPaintUsage::default(),
            custom_registrations: BTreeMap::new(),
            custom_authorities: BTreeMap::new(),
            effective_bounds: None,
        }
    }

    /// Construct an empty list with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self {
            nodes: Vec::new(),
            limits,
            node_count: 0,
            clip_count: 0,
            resources: BTreeMap::new(),
            text_bytes: 0,
            text_ranges: 0,
            custom_usage: CustomPaintUsage::default(),
            custom_registrations: BTreeMap::new(),
            custom_authorities: BTreeMap::new(),
            effective_bounds: None,
        })
    }

    /// Construct by admitting nodes in source order.
    ///
    /// # Errors
    ///
    /// Returns an error when a node or list budget is invalid.
    pub fn from_nodes(nodes: Vec<PaintNode>) -> Result<Self, PaintError> {
        let mut list = Self::new();
        for node in nodes {
            list.push(node)?;
        }
        Ok(list)
    }

    /// Return the limits enforced by this list.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }

    /// Return top-level nodes in source order.
    #[must_use]
    pub fn nodes(&self) -> &[PaintNode] {
        &self.nodes
    }

    /// Return an iterator over canonical preorder paint order.
    ///
    /// Cell and graphics lowerers should consume this iterator rather than
    /// inventing a backend-specific traversal.
    #[must_use]
    pub fn iter(&self) -> PaintNodeIter<'_> {
        PaintNodeIter { pending: vec![self.nodes.iter()], max_depth: self.limits.max_depth }
    }

    /// Alias for iter.
    #[must_use]
    pub fn ordered(&self) -> PaintNodeIter<'_> {
        self.iter()
    }

    /// Return structural enter/exit events in canonical preorder.
    ///
    /// Each node receives one unique source order on entry. Depth is zero for
    /// a top-level node and increases by one for each child wrapper.
    #[must_use]
    pub fn events(&self) -> PaintEventIter<'_> {
        PaintEventIter {
            roots: self.nodes.iter(),
            stack: Vec::new(),
            next_source_order: 0,
            max_depth: self.limits.max_depth,
        }
    }

    /// Alias for events.
    #[must_use]
    pub fn traverse(&self) -> PaintEventIter<'_> {
        self.events()
    }

    /// Return native-text sources in canonical preorder.
    ///
    /// The source is retained separately from native glyphs and any raster
    /// output, so a framework command can copy or search text without
    /// inspecting rendered pixels.  Anchors without semantic metadata are
    /// omitted rather than represented by display-only text.
    #[must_use = "iterate the retained native text sources"]
    pub fn native_text_sources(&self) -> impl Iterator<Item = (usize, &NativeTextSource)> + '_ {
        self.events().filter_map(|event| match event {
            PaintTraversalEvent::Enter {
                node: PaintNode::NativeTextAnchor(anchor),
                source_order,
                ..
            } => anchor.source().map(|source| (source_order, source)),
            PaintTraversalEvent::Enter { .. } | PaintTraversalEvent::Exit { .. } => None,
        })
    }

    /// Resolve copy-command text for one canonical source order.
    #[must_use]
    pub fn copy_text_for(&self, source_order: usize) -> Option<&str> {
        self.native_text_sources()
            .find(|(order, _)| *order == source_order)
            .map(|(_, source)| source.copy())
    }

    /// Resolve search-index text for one canonical source order.
    #[must_use]
    pub fn search_text_for(&self, source_order: usize) -> Option<&str> {
        self.native_text_sources()
            .find(|(order, _)| *order == source_order)
            .map(|(_, source)| source.search())
    }

    /// Analyze stacking contexts and paint order without mutating this list.
    ///
    /// The returned view keeps opacity groups, transforms, and isolated
    /// contexts explicit. Nodes with equal z-index are ordered by their
    /// explicit hint and then by the corrected structural source order.
    ///
    /// # Errors
    ///
    /// Returns an error only when the bounded context analysis cannot be
    /// represented. Unsupported flat lowering is reported by
    /// [`PaintOrder::flatten`] instead of being silently applied here.
    pub fn analyze_stacking(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        analyze_stacking(self)
    }

    /// Alias for [`Self::analyze_stacking`].
    ///
    /// # Errors
    ///
    /// Returns a bounded analysis error when the context view cannot be built.
    pub fn stacking_order(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        self.analyze_stacking()
    }

    /// Alias for [`Self::analyze_stacking`].
    ///
    /// # Errors
    ///
    /// Returns a bounded analysis error when the context view cannot be built.
    pub fn paint_order(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        self.analyze_stacking()
    }

    /// Alias for [`Self::analyze_stacking`].
    ///
    /// # Errors
    ///
    /// Returns a bounded analysis error when the context view cannot be built.
    pub fn resolve_paint_order(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        self.analyze_stacking()
    }

    /// Plan the smallest renderer-neutral raster promotions for this list.
    ///
    /// The planner keeps ordinary panels and native text on the cell path and
    /// returns only contexts whose exact order or effect semantics need a
    /// graphics-capable lowerer.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// promotion work cannot be represented.
    pub fn plan_raster_promotions(
        &self,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions(self)
    }

    /// Plan raster promotions using an explicit renderer-neutral profile.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// promotion work cannot be represented.
    pub fn plan_raster_promotions_with_profile(
        &self,
        profile: crate::RasterPromotionProfile,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions_with_profile(self, profile)
    }

    /// Plan raster promotions with an explicit modal-context marker.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, the
    /// marker, or promotion work cannot be represented.
    pub fn plan_raster_promotions_with_modal_marker(
        &self,
        profile: crate::RasterPromotionProfile,
        modal: &crate::RasterPromotionModalMarker,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions_with_modal_marker(self, profile, modal)
    }

    /// Return a flat paint order only when all contexts are representable.
    ///
    /// This is intentionally separate from [`Self::paint_order`]: a caller
    /// that cannot preserve structural groups receives an explicit error.
    ///
    /// # Errors
    ///
    /// Returns an unsupported-order error when a structural group would be
    /// lost by flattening.
    pub fn linear_paint_order(&self) -> Result<Vec<PaintOrderEntry<'_>>, PaintOrderError> {
        let order = self.paint_order()?;
        Ok(order.flatten()?.to_vec())
    }

    /// Admit one node at the end of the list.
    ///
    /// Validation occurs before mutation, so rejection leaves order unchanged.
    ///
    /// # Errors
    ///
    /// Returns an error when the node or resulting list exceeds a bound.
    pub fn push(&mut self, node: PaintNode) -> Result<usize, PaintError> {
        let mut node_count = self.node_count;
        let mut clip_count = self.clip_count;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget { bytes: self.text_bytes, ranges: self.text_ranges };
        let mut custom_usage = self.custom_usage;
        let mut custom_registrations = self.custom_registrations.clone();
        let mut custom_authorities = self.custom_authorities.clone();
        let output = admit_node(
            &node,
            &self.limits,
            1,
            &mut node_count,
            &mut clip_count,
            &mut resources,
            &mut text_budget,
            &mut custom_usage,
            &mut custom_registrations,
            &mut custom_authorities,
        )?;
        for (identity, generation) in &resources {
            if let Some(active) = self.resources.get(identity) {
                if active != generation {
                    return Err(PaintError::resource("resource generation is stale"));
                }
            }
        }
        let effective_bounds =
            union_bounds(self.effective_bounds, output, self.limits.max_dimension, "paint list")?;
        let index = self.nodes.len();
        self.nodes.push(node);
        self.node_count = node_count;
        self.clip_count = clip_count;
        self.effective_bounds = effective_bounds;
        self.text_bytes = text_budget.bytes;
        self.text_ranges = text_budget.ranges;
        self.custom_usage = custom_usage;
        self.custom_registrations = custom_registrations;
        self.custom_authorities = custom_authorities;
        self.resources.extend(resources);
        Ok(index)
    }

    /// Return the number of top-level nodes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Return whether the list has no top-level nodes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return the number of nodes in canonical preorder, including children.
    #[must_use]
    pub fn node_count(&self) -> usize {
        self.node_count
    }

    /// Return the number of immutable clip entries in canonical list order.
    #[must_use]
    pub fn clip_count(&self) -> usize {
        self.clip_count
    }

    /// Return the number of immutable clip entries in canonical list order.
    #[must_use]
    pub fn clip_entry_count(&self) -> usize {
        self.clip_count()
    }

    /// Return the number of distinct resource references.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return cumulative UTF-8 bytes retained by native-text metadata.
    #[must_use]
    pub const fn text_bytes(&self) -> usize {
        self.text_bytes
    }

    /// Return cumulative source ranges retained by native-text metadata.
    #[must_use]
    pub const fn text_range_count(&self) -> usize {
        self.text_ranges
    }

    /// Return aggregate custom payload/path/text/semantic usage.
    #[must_use]
    pub const fn custom_usage(&self) -> CustomPaintUsage {
        self.custom_usage
    }

    /// Return aggregate custom payload bytes.
    #[must_use]
    pub const fn custom_payload_bytes(&self) -> usize {
        self.custom_usage.payload_bytes()
    }

    /// Return aggregate custom path command count.
    #[must_use]
    pub const fn custom_path_commands(&self) -> usize {
        self.custom_usage.path_commands()
    }

    /// Return aggregate custom text bytes.
    #[must_use]
    pub const fn custom_text_bytes(&self) -> usize {
        self.custom_usage.text_bytes()
    }

    /// Return aggregate custom semantic metadata bytes.
    #[must_use]
    pub const fn custom_semantic_bytes(&self) -> usize {
        self.custom_usage.semantic_bytes()
    }

    /// Validate every node and list budget without mutation.
    ///
    /// # Errors
    ///
    /// Returns an error when a node, geometry, or list budget is invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.limits.validate()?;
        let mut node_count = 0;
        let mut clip_count = 0;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget::default();
        let mut custom_usage = CustomPaintUsage::default();
        let mut custom_registrations = BTreeMap::new();
        let mut custom_authorities = BTreeMap::new();
        let mut effective_bounds = None;
        for node in &self.nodes {
            let output = admit_node(
                node,
                &self.limits,
                1,
                &mut node_count,
                &mut clip_count,
                &mut resources,
                &mut text_budget,
                &mut custom_usage,
                &mut custom_registrations,
                &mut custom_authorities,
            )?;
            effective_bounds =
                union_bounds(effective_bounds, output, self.limits.max_dimension, "paint list")?;
        }
        if node_count != self.node_count
            || clip_count != self.clip_count
            || resources != self.resources
            || text_budget.bytes != self.text_bytes
            || text_budget.ranges != self.text_ranges
            || custom_usage != self.custom_usage
            || custom_registrations != self.custom_registrations
            || custom_authorities != self.custom_authorities
            || effective_bounds != self.effective_bounds
        {
            return Err(PaintError::invalid("paint list admission metadata is inconsistent"));
        }
        Ok(())
    }

    /// Return checked effective output bounds for the complete list.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return deterministic diagnostic serialization.
    ///
    /// This is a Rust debug representation, not a wire format. Renderers
    /// consume iter instead.
    #[must_use]
    pub fn serialize_debug(&self) -> String {
        let mut writer = CappedDebugWriter::new(MAX_PAINT_DEBUG_BYTES);
        let _ = fmt::write(&mut writer, format_args!("{self:?}"));
        writer.finish()
    }

    /// Alias for `serialize_debug`.
    #[must_use]
    pub fn debug_string(&self) -> String {
        self.serialize_debug()
    }

    /// Return a snapshot of the list's currently referenced resources.
    #[must_use]
    pub fn resource_table(&self) -> PaintResourceTable {
        PaintResourceTable { generations: self.resources.clone() }
    }
}

impl Default for PaintList {
    fn default() -> Self {
        Self::new()
    }
}

impl<'a> IntoIterator for &'a PaintList {
    type Item = &'a PaintNode;
    type IntoIter = PaintNodeIter<'a>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

/// Bounded preorder iterator for one paint list.
pub struct PaintNodeIter<'a> {
    pending: Vec<Iter<'a, PaintNode>>,
    max_depth: usize,
}

impl<'a> Iterator for PaintNodeIter<'a> {
    type Item = &'a PaintNode;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let iterator = self.pending.last_mut()?;
            let Some(node) = iterator.next() else {
                self.pending.pop();
                continue;
            };
            if !node.children().is_empty() && self.pending.len() < self.max_depth {
                self.pending.push(node.children().iter());
            }
            return Some(node);
        }
    }
}

/// Structural paint traversal event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintTraversalEvent<'a> {
    /// A node is entered before any children are visited.
    Enter {
        /// Node being entered.
        node: &'a PaintNode,
        /// Zero-based nesting depth.
        depth: usize,
        /// Unique canonical source order.
        source_order: usize,
    },
    /// A node is exited after all children are visited.
    Exit {
        /// Node being exited.
        node: &'a PaintNode,
        /// Zero-based nesting depth.
        depth: usize,
        /// Unique canonical source order shared with entry.
        source_order: usize,
    },
}

impl<'a> PaintTraversalEvent<'a> {
    /// Return the referenced node.
    #[must_use]
    pub const fn node(self) -> &'a PaintNode {
        match self {
            Self::Enter { node, .. } | Self::Exit { node, .. } => node,
        }
    }

    /// Return the canonical zero-based depth.
    #[must_use]
    pub const fn depth(self) -> usize {
        match self {
            Self::Enter { depth, .. } | Self::Exit { depth, .. } => depth,
        }
    }

    /// Return the unique source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        match self {
            Self::Enter { source_order, .. } | Self::Exit { source_order, .. } => source_order,
        }
    }

    /// Return whether this is an enter event.
    #[must_use]
    pub const fn is_enter(self) -> bool {
        matches!(self, Self::Enter { .. })
    }

    /// Return whether this is an exit event.
    #[must_use]
    pub const fn is_exit(self) -> bool {
        matches!(self, Self::Exit { .. })
    }
}

struct PaintEventFrame<'a> {
    node: &'a PaintNode,
    children: Iter<'a, PaintNode>,
    depth: usize,
    source_order: usize,
    entered: bool,
}

/// Bounded structural enter/exit iterator.
pub struct PaintEventIter<'a> {
    roots: Iter<'a, PaintNode>,
    stack: Vec<PaintEventFrame<'a>>,
    next_source_order: usize,
    max_depth: usize,
}

impl<'a> Iterator for PaintEventIter<'a> {
    type Item = PaintTraversalEvent<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.stack.is_empty() {
                let node = self.roots.next()?;
                let source_order = self.next_source_order;
                self.next_source_order = self.next_source_order.saturating_add(1);
                self.stack.push(PaintEventFrame {
                    node,
                    children: node.children().iter(),
                    depth: 0,
                    source_order,
                    entered: false,
                });
                continue;
            }

            let stack_depth = self.stack.len();
            let child = {
                let frame = self.stack.last_mut()?;
                if !frame.entered {
                    frame.entered = true;
                    return Some(PaintTraversalEvent::Enter {
                        node: frame.node,
                        depth: frame.depth,
                        source_order: frame.source_order,
                    });
                }
                if stack_depth < self.max_depth {
                    frame.children.next()
                } else {
                    while frame.children.next().is_some() {}
                    None
                }
            };
            if let Some(child) = child {
                let source_order = self.next_source_order;
                self.next_source_order = self.next_source_order.saturating_add(1);
                self.stack.push(PaintEventFrame {
                    node: child,
                    children: child.children().iter(),
                    depth: stack_depth,
                    source_order,
                    entered: false,
                });
                continue;
            }

            let frame = self.stack.pop()?;
            return Some(PaintTraversalEvent::Exit {
                node: frame.node,
                depth: frame.depth,
                source_order: frame.source_order,
            });
        }
    }
}

impl fmt::Debug for PaintEventIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PaintEventIter")
            .field("next_source_order", &self.next_source_order)
            .field("max_depth", &self.max_depth)
            .finish()
    }
}

impl fmt::Debug for PaintNodeIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PaintNodeIter").field("max_depth", &self.max_depth).finish()
    }
}

/// The kind of stacking context represented by a [`PaintStackingContext`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintStackingContextKind {
    /// The implicit context containing the complete paint list.
    Root,
    /// A context requested through [`StackingMetadata::context`].
    Explicit,
    /// A context whose children are composited with one opacity.
    Opacity,
    /// A context whose children are painted under an affine transform.
    Transform,
    /// A context whose children are restricted by one rectangular clip.
    Clip,
    /// A context whose children are restricted by an immutable clip chain.
    ClipChain,
}

/// Short spelling for [`PaintStackingContextKind`].
pub type StackingContextKind = PaintStackingContextKind;

/// Structural clipping scope retained by an analyzed stacking context.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintStackingScope<'a> {
    /// One ordinary rectangular clip.
    Clip(PaintRect),
    /// One immutable clip chain, including its parent and coordinate metadata.
    ClipChain(&'a PaintClipChain),
}

/// Short spelling for [`PaintStackingScope`].
pub type StackingScope<'a> = PaintStackingScope<'a>;

/// Stable identity for one analyzed stacking context.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintContextId(usize);

impl PaintContextId {
    /// Construct an identity from an analyzer-owned index.
    #[must_use]
    pub const fn new(value: usize) -> Self {
        Self(value)
    }

    /// Return the analyzer-owned index.
    #[must_use]
    pub const fn get(self) -> usize {
        self.0
    }
}

/// Sort key for one paint item within a stacking context.
///
/// Signed z-index is ordered first. The explicit order hint is next, and the
/// generated preorder source order is the final tie-breaker. Consequently
/// equal-z nodes are deterministic even when their hints are equal.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintOrderKey {
    /// Signed z-index.
    pub z_index: i32,
    /// Stable author/source-order hint.
    pub order: u64,
    /// Unique preorder position assigned by [`PaintList::events`].
    pub source_order: usize,
}

impl PaintOrderKey {
    /// Construct a key from stacking metadata and a traversal position.
    #[must_use]
    pub const fn new(stacking: StackingMetadata, source_order: usize) -> Self {
        Self { z_index: stacking.z_index, order: stacking.order, source_order }
    }
}

/// Classification for paint-order analysis failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintOrderErrorKind {
    /// A requested linear representation cannot preserve a structural group.
    Unsupported,
    /// The analyzed order exceeds a bounded representation.
    LimitExceeded,
    /// A checked order calculation overflowed.
    ArithmeticOverflow,
}

/// Error returned when a paint order cannot be represented by a requested view.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintOrderError {
    kind: PaintOrderErrorKind,
    message: String,
}

impl PaintOrderError {
    fn unsupported(message: impl Into<String>) -> Self {
        Self { kind: PaintOrderErrorKind::Unsupported, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: PaintOrderErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the failure classification.
    #[must_use]
    pub const fn kind(&self) -> PaintOrderErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for PaintOrderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PaintOrderError {}

/// One paint node in analyzed stacking order.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintOrderEntry<'a> {
    /// Original semantic paint node. Analysis never rewrites this node.
    pub node: &'a PaintNode,
    /// Context that directly owns this node.
    pub context: PaintContextId,
    /// Structural depth from the original paint traversal.
    pub depth: usize,
    /// Stable generated preorder source order.
    pub source_order: usize,
    /// Signed z-index used for ordering.
    pub z_index: i32,
    /// Explicit source-order hint used before `source_order`.
    pub order: u64,
}

impl PaintOrderEntry<'_> {
    /// Return the complete deterministic sort key.
    #[must_use]
    pub const fn key(self) -> PaintOrderKey {
        PaintOrderKey { z_index: self.z_index, order: self.order, source_order: self.source_order }
    }

    /// Return this entry's original node kind.
    #[must_use]
    pub const fn kind(self) -> PaintNodeKind {
        self.node.kind()
    }

    /// Return the source node's stacking metadata.
    #[must_use]
    pub const fn stacking(self) -> StackingMetadata {
        self.node.stacking()
    }
}

/// A child-context reference in its parent's ordered item list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintContextEntry {
    /// Referenced child context.
    pub context: PaintContextId,
    /// Sort key used to place the child context in its parent.
    pub key: PaintOrderKey,
}

/// One item in a stacking context's ordered child list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintContextItem<'a> {
    /// A directly paintable node.
    Node(PaintOrderEntry<'a>),
    /// A nested context kept atomic for ordering and compositing.
    Context(PaintContextEntry),
}

impl PaintContextItem<'_> {
    /// Return this item's deterministic sort key.
    #[must_use]
    pub const fn key(self) -> PaintOrderKey {
        match self {
            Self::Node(entry) => entry.key(),
            Self::Context(entry) => entry.key,
        }
    }

    /// Return whether this item is a direct paint node.
    #[must_use]
    pub const fn is_node(self) -> bool {
        matches!(self, Self::Node(_))
    }

    /// Return whether this item is a nested context.
    #[must_use]
    pub const fn is_context(self) -> bool {
        matches!(self, Self::Context(_))
    }
}

/// One ordered stacking context derived from a [`PaintList`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintStackingContext<'a> {
    id: PaintContextId,
    parent: Option<PaintContextId>,
    node: Option<&'a PaintNode>,
    kind: PaintStackingContextKind,
    depth: usize,
    z_index: i32,
    order: u64,
    source_order: usize,
    opacity: u8,
    transform: PaintTransform,
    isolated: bool,
    scope: Option<PaintStackingScope<'a>>,
    items: Vec<PaintContextItem<'a>>,
}

impl<'a> PaintStackingContext<'a> {
    /// Return this context's stable identity.
    #[must_use]
    pub const fn id(&self) -> PaintContextId {
        self.id
    }

    /// Return the parent context, or None for the root context.
    #[must_use]
    pub const fn parent(&self) -> Option<PaintContextId> {
        self.parent
    }

    /// Return the node that introduced this context, if any.
    #[must_use]
    pub const fn node(&self) -> Option<&PaintNode> {
        self.node
    }

    /// Return this context's structural kind.
    #[must_use]
    pub const fn kind(&self) -> PaintStackingContextKind {
        self.kind
    }

    /// Return the original structural depth of this context.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return the signed z-index used to place this context in its parent.
    #[must_use]
    pub const fn z_index(&self) -> i32 {
        self.z_index
    }

    /// Return the explicit source-order hint used to place this context.
    #[must_use]
    pub const fn order(&self) -> u64 {
        self.order
    }

    /// Return the generated preorder source order of this context.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the local group opacity.
    #[must_use]
    pub const fn opacity(&self) -> u8 {
        self.opacity
    }

    /// Return the local child transform.
    #[must_use]
    pub const fn transform(&self) -> PaintTransform {
        self.transform
    }

    /// Return the retained structural clipping scope, if any.
    #[must_use]
    pub const fn scope(&self) -> Option<PaintStackingScope<'a>> {
        self.scope
    }

    /// Return the ordinary clip rectangle, if this is a clipped context.
    #[must_use]
    pub const fn clip_rect(&self) -> Option<PaintRect> {
        match self.scope {
            Some(PaintStackingScope::Clip(rect)) => Some(rect),
            Some(PaintStackingScope::ClipChain(_)) | None => None,
        }
    }

    /// Return the retained immutable clip chain, if this is a chain context.
    #[must_use]
    pub const fn clip_chain(&self) -> Option<&PaintClipChain> {
        match self.scope {
            Some(PaintStackingScope::ClipChain(chain)) => Some(chain),
            Some(PaintStackingScope::Clip(_)) | None => None,
        }
    }

    /// Return whether this context isolates its children from its parent.
    #[must_use]
    pub const fn is_isolated(&self) -> bool {
        self.isolated
    }

    /// Alias for [`Self::is_isolated`].
    #[must_use]
    pub const fn isolation(&self) -> bool {
        self.is_isolated()
    }

    /// Return whether a renderer must preserve this context as a group.
    #[must_use]
    pub fn requires_group(&self) -> bool {
        self.kind != PaintStackingContextKind::Root
            && (self.isolated
                || self.opacity != u8::MAX
                || self.transform != PaintTransform::identity()
                || self.scope.is_some())
    }

    /// Return direct child items in resolved context order.
    #[must_use]
    pub fn items(&self) -> &[PaintContextItem<'_>] {
        &self.items
    }

    /// Return direct paint nodes in resolved context order.
    pub fn nodes(&self) -> impl Iterator<Item = PaintOrderEntry<'_>> + '_ {
        self.items.iter().filter_map(|item| match item {
            PaintContextItem::Node(entry) => Some(*entry),
            PaintContextItem::Context(_) => None,
        })
    }

    /// Return nested context identities in resolved context order.
    pub fn child_contexts(&self) -> impl Iterator<Item = PaintContextId> + '_ {
        self.items.iter().filter_map(|item| match item {
            PaintContextItem::Node(_) => None,
            PaintContextItem::Context(entry) => Some(entry.context),
        })
    }

    /// Alias for [`Self::child_contexts`].
    pub fn children(&self) -> impl Iterator<Item = PaintContextId> + '_ {
        self.child_contexts()
    }
}

/// Resolved, non-mutating view of a paint list's stacking contexts.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintOrder<'a> {
    contexts: Vec<PaintStackingContext<'a>>,
    entries: Vec<PaintOrderEntry<'a>>,
}

impl<'a> PaintOrder<'a> {
    /// Return all contexts, with the root context at index zero.
    #[must_use]
    pub fn contexts(&self) -> &[PaintStackingContext<'a>] {
        &self.contexts
    }

    /// Return the root context.
    #[must_use]
    pub fn root(&self) -> &PaintStackingContext<'a> {
        &self.contexts[PaintContextId::new(0).get()]
    }

    /// Return a context by stable identity.
    #[must_use]
    pub fn context(&self, id: PaintContextId) -> Option<&PaintStackingContext<'a>> {
        self.contexts.get(id.get())
    }

    /// Return the structurally ordered entries without claiming that groups
    /// can be lowered to one flat stream.
    #[must_use]
    pub fn entries(&self) -> &[PaintOrderEntry<'a>] {
        &self.entries
    }

    /// Return an iterator over the analyzed entries.
    pub fn iter(&self) -> std::slice::Iter<'_, PaintOrderEntry<'a>> {
        self.entries.iter()
    }

    /// Alias for [`Self::iter`].
    pub fn ordered(&self) -> std::slice::Iter<'_, PaintOrderEntry<'a>> {
        self.iter()
    }

    /// Return the original nodes in resolved paint order.
    pub fn nodes(&self) -> impl Iterator<Item = &'a PaintNode> + '_ {
        self.entries.iter().map(|entry| entry.node)
    }

    /// Return the number of analyzed paint nodes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no paint nodes were analyzed.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether all structural contexts can be represented as a flat
    /// node stream without dropping opacity, transform, or isolation.
    #[must_use]
    pub fn is_representable(&self) -> bool {
        self.contexts.iter().all(|context| !context.requires_group())
    }

    /// Return a flat stream only when no structural group would be lost.
    ///
    /// A caller that cannot consume contexts must handle the explicit
    /// unsupported result; `PaintIR` never silently flattens them.
    ///
    /// # Errors
    ///
    /// Returns an unsupported-order error when a context requires grouping.
    pub fn flatten(&self) -> Result<&[PaintOrderEntry<'a>], PaintOrderError> {
        if let Some(context) = self.contexts.iter().find(|context| context.requires_group()) {
            return Err(PaintOrderError::unsupported(format!(
                "paint order requires {:?} context {} to remain grouped",
                context.kind,
                context.id.get()
            )));
        }
        Ok(&self.entries)
    }

    /// Alias for [`Self::flatten`].
    ///
    /// # Errors
    ///
    /// Returns an unsupported-order error when a context requires grouping.
    pub fn linearized(&self) -> Result<&[PaintOrderEntry<'_>], PaintOrderError> {
        self.flatten()
    }
}

impl<'order, 'list> IntoIterator for &'order PaintOrder<'list> {
    type Item = &'order PaintOrderEntry<'list>;
    type IntoIter = std::slice::Iter<'order, PaintOrderEntry<'list>>;

    fn into_iter(self) -> Self::IntoIter {
        self.entries.iter()
    }
}

/// Alias for [`PaintOrder`].
pub type PaintStack<'a> = PaintOrder<'a>;
/// Alias for [`PaintStackingContext`].
pub type PaintContext<'a> = PaintStackingContext<'a>;

#[derive(Clone, Copy)]
struct PaintContextDescriptor<'a> {
    kind: PaintStackingContextKind,
    opacity: u8,
    transform: PaintTransform,
    isolated: bool,
    scope: Option<PaintStackingScope<'a>>,
}

fn analyze_stacking(list: &PaintList) -> Result<PaintOrder<'_>, PaintOrderError> {
    let mut contexts = vec![PaintStackingContext {
        id: PaintContextId::new(0),
        parent: None,
        node: None,
        kind: PaintStackingContextKind::Root,
        depth: 0,
        z_index: 0,
        order: 0,
        source_order: 0,
        opacity: u8::MAX,
        transform: PaintTransform::identity(),
        isolated: false,
        scope: None,
        items: Vec::new(),
    }];
    let mut context_stack: Vec<PaintContextId> = Vec::new();

    for event in list.events() {
        match event {
            PaintTraversalEvent::Enter { node, depth, source_order } => {
                let parent = context_stack.last().copied().unwrap_or_default();
                if let Some(descriptor) = context_descriptor(node) {
                    if contexts.len() >= MAX_PAINT_CONTEXTS {
                        return Err(PaintOrderError::limit(format!(
                            "paint order has {} contexts; maximum is {}",
                            contexts.len().saturating_add(1),
                            MAX_PAINT_CONTEXTS
                        )));
                    }
                    let stacking = node.stacking();
                    let id = PaintContextId::new(contexts.len());
                    let key = PaintOrderKey::new(stacking, source_order);
                    contexts[parent.get()]
                        .items
                        .push(PaintContextItem::Context(PaintContextEntry { context: id, key }));
                    contexts.push(PaintStackingContext {
                        id,
                        parent: Some(parent),
                        node: Some(node),
                        kind: descriptor.kind,
                        depth,
                        z_index: stacking.z_index,
                        order: stacking.order,
                        source_order,
                        opacity: descriptor.opacity,
                        transform: descriptor.transform,
                        isolated: descriptor.isolated,
                        scope: descriptor.scope,
                        items: Vec::new(),
                    });
                    context_stack.push(id);
                    if is_paintable(node) {
                        contexts[id.get()].items.push(PaintContextItem::Node(
                            PaintOrderEntry::new(node, id, depth, source_order),
                        ));
                    }
                } else {
                    let context = context_stack.last().copied().unwrap_or_default();
                    if is_paintable(node) {
                        contexts[context.get()].items.push(PaintContextItem::Node(
                            PaintOrderEntry::new(node, context, depth, source_order),
                        ));
                    }
                    context_stack.push(context);
                }
            }
            PaintTraversalEvent::Exit { .. } => {
                let _ = context_stack.pop();
            }
        }
    }

    for context in &mut contexts {
        context.items.sort_by_key(|item| item.key());
    }

    let mut entries = Vec::with_capacity(list.node_count());
    flatten_context(&contexts, PaintContextId::new(0), 0, &mut entries)?;
    Ok(PaintOrder { contexts, entries })
}

impl<'a> PaintOrderEntry<'a> {
    fn new(
        node: &'a PaintNode,
        context: PaintContextId,
        depth: usize,
        source_order: usize,
    ) -> Self {
        let stacking = node.stacking();
        Self {
            node,
            context,
            depth,
            source_order,
            z_index: stacking.z_index,
            order: stacking.order,
        }
    }
}

fn flatten_context<'a>(
    contexts: &[PaintStackingContext<'a>],
    id: PaintContextId,
    depth: usize,
    entries: &mut Vec<PaintOrderEntry<'a>>,
) -> Result<(), PaintOrderError> {
    if depth > MAX_PAINT_DEPTH {
        return Err(PaintOrderError::limit(format!(
            "paint order context depth {depth} exceeds maximum {MAX_PAINT_DEPTH}"
        )));
    }
    let context = contexts
        .get(id.get())
        .ok_or_else(|| PaintOrderError::limit("paint order references a missing context"))?;
    for item in &context.items {
        match item {
            PaintContextItem::Node(entry) => {
                if entries.len() >= MAX_PAINT_NODES {
                    return Err(PaintOrderError::limit(format!(
                        "paint order has {} entries; maximum is {}",
                        entries.len().saturating_add(1),
                        MAX_PAINT_NODES
                    )));
                }
                entries.push(*entry);
            }
            PaintContextItem::Context(entry) => {
                flatten_context(contexts, entry.context, depth.saturating_add(1), entries)?;
            }
        }
    }
    Ok(())
}

fn context_descriptor(node: &PaintNode) -> Option<PaintContextDescriptor<'_>> {
    match node {
        PaintNode::Custom(_) => None,
        PaintNode::Clip(clip) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Clip,
            opacity: u8::MAX,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: Some(PaintStackingScope::Clip(clip.rect)),
        }),
        PaintNode::ClipChain(clip) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::ClipChain,
            opacity: u8::MAX,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: Some(PaintStackingScope::ClipChain(&clip.chain)),
        }),
        PaintNode::OpacityGroup(group) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Opacity,
            opacity: group.opacity,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: None,
        }),
        PaintNode::Transform(transform) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Transform,
            opacity: u8::MAX,
            transform: transform.transform,
            isolated: true,
            scope: None,
        }),
        _ if node.stacking().context => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Explicit,
            opacity: u8::MAX,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: None,
        }),
        _ => None,
    }
}

const fn is_paintable(node: &PaintNode) -> bool {
    matches!(
        node,
        PaintNode::Custom(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Rect(_)
            | PaintNode::RoundedRect(_)
            | PaintNode::Gradient(_)
            | PaintNode::Shadow(_)
            | PaintNode::Image(_)
    )
}

fn custom_paint_error(error: &CustomPaintError) -> PaintError {
    let kind = match error.kind() {
        CustomPaintErrorKind::InvalidBounds | CustomPaintErrorKind::InvalidClip => {
            PaintErrorKind::InvalidGeometry
        }
        CustomPaintErrorKind::LimitExceeded => PaintErrorKind::LimitExceeded,
        CustomPaintErrorKind::ArithmeticOverflow => PaintErrorKind::ArithmeticOverflow,
        CustomPaintErrorKind::InvalidIdentity
        | CustomPaintErrorKind::IncompatibleRevision
        | CustomPaintErrorKind::DuplicateRegistration
        | CustomPaintErrorKind::ConflictingRegistration
        | CustomPaintErrorKind::UnknownRegistration
        | CustomPaintErrorKind::InvalidPayload
        | CustomPaintErrorKind::InvalidDamage
        | CustomPaintErrorKind::InvalidSemantics
        | CustomPaintErrorKind::MissingFallback => PaintErrorKind::InvalidInput,
    };
    PaintError::new(kind, error.message())
}

fn validate_resource(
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

fn admit_resource(
    resource: PaintResourceRef,
    expected: PaintResourceKind,
    resources: &mut BTreeMap<ResourceIdentity, NonZeroU64>,
) -> Result<(), PaintError> {
    validate_resource(resource, expected)?;
    let identity = ResourceIdentity::from(resource);
    if let Some(generation) = resources.get(&identity) {
        if *generation != resource.generation {
            return Err(PaintError::resource("resource generation is stale"));
        }
    } else {
        resources.insert(identity, resource.generation);
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct PaintTextBudget {
    bytes: usize,
    ranges: usize,
}

impl PaintTextBudget {
    fn add_source(&mut self, source: &NativeTextSource) -> Result<(), PaintError> {
        let bytes = source.metadata_bytes()?;
        let total_bytes = self
            .bytes
            .checked_add(bytes)
            .ok_or_else(|| PaintError::overflow("paint text metadata byte count overflowed"))?;
        if total_bytes > MAX_PAINT_TEXT_LIST_BYTES {
            return Err(PaintError::limit(format!(
                "paint text metadata exceeds maximum {MAX_PAINT_TEXT_LIST_BYTES} bytes"
            )));
        }
        let total_ranges = self
            .ranges
            .checked_add(source.source_ranges.len())
            .ok_or_else(|| PaintError::overflow("paint text source range count overflowed"))?;
        if total_ranges > MAX_PAINT_TEXT_LIST_RANGES {
            return Err(PaintError::limit(format!(
                "paint text source ranges exceed maximum {MAX_PAINT_TEXT_LIST_RANGES}"
            )));
        }
        self.bytes = total_bytes;
        self.ranges = total_ranges;
        Ok(())
    }
}

fn validate_text_channel(text: &str, label: &str) -> Result<(), PaintError> {
    if text.len() > MAX_PAINT_TEXT_BYTES {
        return Err(PaintError::limit(format!(
            "native {label} text exceeds maximum {MAX_PAINT_TEXT_BYTES} bytes"
        )));
    }
    Ok(())
}

fn checked_text_metadata_bytes(
    display_text: &str,
    semantic_text: &str,
    copy_text: &str,
    search_text: &str,
) -> Result<usize, PaintError> {
    display_text
        .len()
        .checked_add(semantic_text.len())
        .and_then(|bytes| bytes.checked_add(copy_text.len()))
        .and_then(|bytes| bytes.checked_add(search_text.len()))
        .ok_or_else(|| PaintError::overflow("native text metadata byte count overflowed"))
}

fn validate_text_channels(
    display_text: &str,
    semantic_text: &str,
    copy_text: &str,
    search_text: &str,
) -> Result<usize, PaintError> {
    for (label, text) in [
        ("display", display_text),
        ("semantic", semantic_text),
        ("copy", copy_text),
        ("search", search_text),
    ] {
        validate_text_channel(text, label)?;
    }
    let bytes = checked_text_metadata_bytes(display_text, semantic_text, copy_text, search_text)?;
    if bytes > MAX_PAINT_TEXT_METADATA_BYTES {
        return Err(PaintError::limit(format!(
            "native text metadata exceeds maximum {MAX_PAINT_TEXT_METADATA_BYTES} bytes"
        )));
    }
    Ok(bytes)
}

fn collect_bounded_ranges<I>(ranges: I) -> Result<Vec<PaintTextRange>, PaintError>
where
    I: IntoIterator<Item = PaintTextRange>,
{
    let mut iterator = ranges.into_iter();
    let mut collected = Vec::with_capacity(iterator.size_hint().0.min(MAX_PAINT_TEXT_RANGES));
    for _ in 0..MAX_PAINT_TEXT_RANGES {
        let Some(range) = iterator.next() else { return Ok(collected) };
        collected.push(range);
    }
    if iterator.next().is_some() {
        return Err(PaintError::limit(format!(
            "native text source ranges exceed maximum {MAX_PAINT_TEXT_RANGES}"
        )));
    }
    Ok(collected)
}

fn validate_source_ranges(
    display_text: &str,
    semantic_text: &str,
    ranges: &[PaintTextRange],
) -> Result<(), PaintError> {
    let mut previous_display_end = 0;
    let mut previous_source_end = 0;
    for range in ranges {
        if range.display_start < previous_display_end
            || range.display_end <= range.display_start
            || range.display_end > display_text.len()
            || !display_text.is_char_boundary(range.display_start)
            || !display_text.is_char_boundary(range.display_end)
            || range.source_start < previous_source_end
            || range.source_end <= range.source_start
            || range.source_end > semantic_text.len()
            || !semantic_text.is_char_boundary(range.source_start)
            || !semantic_text.is_char_boundary(range.source_end)
        {
            return Err(PaintError::invalid("native text source ranges are invalid"));
        }
        previous_display_end = range.display_end;
        previous_source_end = range.source_end;
    }
    Ok(())
}

fn validate_native_text_source(source: &NativeTextSource) -> Result<(), PaintError> {
    validate_text_channels(
        &source.display_text,
        &source.semantic_text,
        &source.copy_text,
        &source.search_text,
    )?;
    if source.source_ranges.len() > MAX_PAINT_TEXT_RANGES {
        return Err(PaintError::limit(format!(
            "native text source ranges exceed maximum {MAX_PAINT_TEXT_RANGES}"
        )));
    }
    validate_source_ranges(&source.display_text, &source.semantic_text, &source.source_ranges)
}

#[expect(
    clippy::too_many_lines,
    reason = "one depth-first traversal keeps validation, counts, resources, and bounds atomic"
)]
#[expect(
    clippy::too_many_arguments,
    reason = "one depth-first traversal keeps all admission counters and registries atomic"
)]
fn admit_node(
    node: &PaintNode,
    limits: &PaintLimits,
    depth: usize,
    node_count: &mut usize,
    clip_count: &mut usize,
    resources: &mut BTreeMap<ResourceIdentity, NonZeroU64>,
    text_budget: &mut PaintTextBudget,
    custom_usage: &mut CustomPaintUsage,
    custom_registrations: &mut BTreeMap<CustomPaintId, CustomPaintRegistration>,
    custom_authorities: &mut BTreeMap<CustomPaintId, CustomPaintAuthority>,
) -> Result<Option<PaintRect>, PaintError> {
    if depth > limits.max_depth {
        return Err(PaintError::limit(format!(
            "paint nesting depth {depth} exceeds maximum {}",
            limits.max_depth
        )));
    }
    *node_count = node_count
        .checked_add(1)
        .ok_or_else(|| PaintError::overflow("paint node count overflowed"))?;
    if *node_count > limits.max_nodes {
        return Err(PaintError::limit(format!(
            "paint list has {} nodes; maximum is {}",
            *node_count, limits.max_nodes
        )));
    }
    let dimension = limits.max_dimension;
    match node {
        PaintNode::Custom(value) => {
            value.validate().map_err(|error| custom_paint_error(&error))?;
            let Some(authority) = value.authority() else {
                return Err(PaintError::invalid("custom paint registry authority is missing"));
            };
            validate_rect(value.bounds(), dimension, "custom paint bounds")?;
            if let Some(clip) = value.clip() {
                validate_rect(clip, dimension, "custom paint clip")?;
            }
            validate_rect(value.damage(), dimension, "custom paint damage")?;
            let usage = custom_usage.add_node(value).map_err(|error| custom_paint_error(&error))?;
            if let Some(previous) = custom_registrations.get(value.id()) {
                if previous != value.registration() {
                    return Err(custom_paint_error(&CustomPaintError::conflicting_registration(
                        format!(
                            "custom paint identity {} has conflicting registration schemas",
                            value.id()
                        ),
                    )));
                }
                if custom_authorities.get(value.id()).copied() != Some(authority) {
                    return Err(custom_paint_error(&CustomPaintError::conflicting_registration(
                        format!(
                            "custom paint identity {} has a conflicting registry authority",
                            value.id()
                        ),
                    )));
                }
            } else {
                custom_registrations.insert(value.id().clone(), value.registration().clone());
                custom_authorities.insert(value.id().clone(), authority);
            }
            *custom_usage = usage;
            Ok(value.visible_bounds())
        }
        PaintNode::NativeTextAnchor(value) => {
            admit_resource(value.resource, PaintResourceKind::NativeText, resources)?;
            validate_rect(value.bounds, dimension, "native text bounds")?;
            validate_coordinate(value.baseline, dimension, "native text baseline")?;
            if value.policy.requires_native()
                && value.promotion.as_ref().is_some_and(RasterPromotionMetadata::is_promoted)
            {
                return Err(PaintError::invalid(
                    "native-required text cannot carry raster promotion metadata",
                ));
            }
            if value.promotion.as_ref().is_some_and(RasterPromotionMetadata::is_promoted)
                && value.source.is_none()
            {
                return Err(PaintError::invalid(
                    "raster-promoted text requires semantic source metadata",
                ));
            }
            if let Some(source) = &value.source {
                validate_native_text_source(source)?;
                text_budget.add_source(source)?;
            }
            if let Some(promotion) = &value.promotion {
                promotion.validate()?;
            }
            Ok(Some(value.bounds))
        }
        PaintNode::CellSurface(value) => {
            admit_resource(value.resource, PaintResourceKind::CellSurface, resources)?;
            validate_rect(value.bounds, dimension, "cell surface bounds")?;
            Ok(Some(value.bounds))
        }
        PaintNode::Rect(value) => {
            validate_rect(value.bounds, dimension, "rect bounds")?;
            Ok(Some(value.bounds))
        }
        PaintNode::RoundedRect(value) => {
            validate_rect(value.bounds, dimension, "rounded rect bounds")?;
            let max_radius = value.bounds.width.min(value.bounds.height) / 2;
            if value.radius > max_radius {
                return Err(PaintError::geometry(format!(
                    "rounded rect radius {} exceeds maximum {max_radius}",
                    value.radius
                )));
            }
            Ok(Some(value.bounds))
        }
        PaintNode::Gradient(value) => {
            validate_rect(value.bounds, dimension, "gradient bounds")?;
            validate_point(value.start, dimension, "gradient start")?;
            validate_point(value.end, dimension, "gradient end")?;
            if value.stops.is_empty() {
                return Err(PaintError::invalid("gradient must contain at least one stop"));
            }
            if value.stops.len() > MAX_PAINT_GRADIENT_STOPS {
                return Err(PaintError::limit(format!(
                    "gradient has {} stops; maximum is {}",
                    value.stops.len(),
                    MAX_PAINT_GRADIENT_STOPS
                )));
            }
            let mut previous = 0;
            for (index, stop) in value.stops.iter().enumerate() {
                if stop.position > MAX_GRADIENT_POSITION {
                    return Err(PaintError::invalid(format!(
                        "gradient stop {index} has position {} outside 0..={MAX_GRADIENT_POSITION}",
                        stop.position
                    )));
                }
                if index > 0 && stop.position < previous {
                    return Err(PaintError::invalid("gradient stops must be ordered"));
                }
                previous = stop.position;
            }
            Ok(Some(value.bounds))
        }
        PaintNode::Shadow(value) => {
            validate_rect(value.bounds, dimension, "shadow bounds")?;
            validate_point(value.offset, dimension, "shadow offset")?;
            shadow_bounds(value.bounds, value.offset, value.blur_radius, value.spread, dimension)
                .map(Some)
        }
        PaintNode::Image(value) => {
            admit_resource(value.resource, PaintResourceKind::Image, resources)?;
            validate_rect(value.bounds, dimension, "image bounds")?;
            if let Some(source) = value.source {
                validate_rect(source, dimension, "image source bounds")?;
                if source.x < 0 || source.y < 0 {
                    return Err(PaintError::geometry("image source origin must not be negative"));
                }
            }
            Ok(Some(value.bounds))
        }
        PaintNode::Clip(value) => {
            validate_rect(value.rect, dimension, "clip bounds")?;
            let mut output = None;
            for child in &value.children {
                let child_output = admit_node(
                    child,
                    limits,
                    depth.saturating_add(1),
                    node_count,
                    clip_count,
                    resources,
                    text_budget,
                    custom_usage,
                    custom_registrations,
                    custom_authorities,
                )?;
                output = union_bounds(output, child_output, dimension, "clip output")?;
            }
            intersect_bounds(output, Some(value.rect), dimension, "clip output")
        }
        PaintNode::ClipChain(value) => {
            *clip_count = clip_count
                .checked_add(value.chain.len())
                .ok_or_else(|| PaintError::overflow("paint clip count overflowed"))?;
            if *clip_count > MAX_PAINT_CLIPS {
                return Err(PaintError::limit(format!(
                    "paint list has {} clip entries; maximum is {}",
                    *clip_count, MAX_PAINT_CLIPS
                )));
            }
            let clip_bounds = value.chain.effective_bounds_for_limits(*limits)?;
            let mut output = None;
            for child in &value.children {
                let child_output = admit_node(
                    child,
                    limits,
                    depth.saturating_add(1),
                    node_count,
                    clip_count,
                    resources,
                    text_budget,
                    custom_usage,
                    custom_registrations,
                    custom_authorities,
                )?;
                output = union_bounds(output, child_output, dimension, "clip chain output")?;
            }
            if value.chain.is_unbounded() {
                Ok(output)
            } else {
                intersect_bounds(output, clip_bounds, dimension, "clip chain output")
            }
        }
        PaintNode::Transform(value) => {
            validate_rect(value.bounds, dimension, "transform bounds")?;
            validate_transform(value.transform, dimension)?;
            let mut output = Some(value.bounds);
            for child in &value.children {
                let child_output = admit_node(
                    child,
                    limits,
                    depth.saturating_add(1),
                    node_count,
                    clip_count,
                    resources,
                    text_budget,
                    custom_usage,
                    custom_registrations,
                    custom_authorities,
                )?;
                output = union_bounds(output, child_output, dimension, "transform input")?;
            }
            output
                .map(|bounds| {
                    transform_rect(bounds, value.transform, dimension, "transform output")
                })
                .transpose()
        }
        PaintNode::OpacityGroup(value) => {
            validate_rect(value.bounds, dimension, "opacity group bounds")?;
            let mut output = Some(value.bounds);
            for child in &value.children {
                let child_output = admit_node(
                    child,
                    limits,
                    depth.saturating_add(1),
                    node_count,
                    clip_count,
                    resources,
                    text_budget,
                    custom_usage,
                    custom_registrations,
                    custom_authorities,
                )?;
                output = union_bounds(output, child_output, dimension, "opacity group output")?;
            }
            Ok(output)
        }
    }
}

type ClipAdmission = (Vec<Option<PaintRect>>, Option<PaintRect>, usize);

fn admit_clip_entries(
    clips: &[PaintClip],
    limits: &PaintLimits,
) -> Result<ClipAdmission, PaintError> {
    if clips.len() > limits.max_nodes || clips.len() > MAX_PAINT_CLIPS {
        return Err(PaintError::limit(format!(
            "paint clip chain exceeds maximum {} entries",
            limits.max_nodes.min(MAX_PAINT_CLIPS)
        )));
    }

    let mut effective_per_clip = Vec::with_capacity(clips.len());
    let mut depths: Vec<usize> = Vec::with_capacity(clips.len());
    let mut effective_bounds = None;
    let mut max_depth = 0;
    for (index, clip) in clips.iter().copied().enumerate() {
        let depth = match clip.parent() {
            Some(parent) if parent < index => depths[parent]
                .checked_add(1)
                .ok_or_else(|| PaintError::overflow("paint clip depth overflowed"))?,
            Some(_) => {
                return Err(PaintError::invalid(
                    "paint clip parent must reference an earlier entry",
                ));
            }
            None => 1,
        };
        if depth > limits.max_depth {
            return Err(PaintError::limit(format!(
                "paint clip depth {depth} exceeds maximum {}",
                limits.max_depth
            )));
        }
        validate_clip(clip, limits.max_dimension)?;
        let own_bounds = transform_clip_bounds(clip, limits.max_dimension)?;
        let parent_bounds =
            clip.parent().and_then(|parent| effective_per_clip.get(parent).copied().flatten());
        let effective = if clip.parent().is_some() {
            intersect_bounds(own_bounds, parent_bounds, limits.max_dimension, "paint clip")?
        } else {
            own_bounds
        };
        effective_per_clip.push(effective);
        depths.push(depth);
        max_depth = max_depth.max(depth);
        effective_bounds = if index == 0 {
            effective
        } else {
            intersect_bounds(effective_bounds, effective, limits.max_dimension, "paint clip chain")?
        };
    }
    Ok((effective_per_clip, effective_bounds, max_depth))
}

fn validate_clip(clip: PaintClip, dimension: u32) -> Result<(), PaintError> {
    validate_transform(clip.transform(), dimension)?;
    match clip.shape {
        PaintClipShape::Rect(bounds) => validate_rect(bounds, dimension, "paint clip bounds"),
        PaintClipShape::RoundedRect { bounds, radius } => {
            validate_rect(bounds, dimension, "paint rounded clip bounds")?;
            let max_radius = bounds.width.min(bounds.height) / 2;
            if radius > max_radius {
                return Err(PaintError::geometry(format!(
                    "paint rounded clip radius {radius} exceeds maximum {max_radius}"
                )));
            }
            Ok(())
        }
        PaintClipShape::Empty => Ok(()),
    }
}

fn transform_clip_bounds(clip: PaintClip, dimension: u32) -> Result<Option<PaintRect>, PaintError> {
    let Some(bounds) = clip.bounds() else {
        return Ok(None);
    };
    transform_rect_optional(bounds, clip.transform(), dimension, "paint clip output")
}

fn validate_point(point: PaintPoint, dimension: u32, label: &str) -> Result<(), PaintError> {
    if i64::from(point.x).abs() > i64::from(dimension)
        || i64::from(point.y).abs() > i64::from(dimension)
    {
        return Err(PaintError::geometry(format!("{label} is outside paint bounds")));
    }
    Ok(())
}

fn validate_coordinate(value: i32, dimension: u32, label: &str) -> Result<(), PaintError> {
    if i64::from(value).abs() > i64::from(dimension) {
        return Err(PaintError::geometry(format!("{label} is outside paint bounds")));
    }
    Ok(())
}

fn validate_rect(rect: PaintRect, dimension: u32, label: &str) -> Result<(), PaintError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(PaintError::geometry(format!("{label} must be non-empty")));
    }
    if rect.width > dimension || rect.height > dimension {
        return Err(PaintError::geometry(format!("{label} exceeds paint dimensions")));
    }
    validate_coordinate(rect.x, dimension, label)?;
    validate_coordinate(rect.y, dimension, label)?;
    let right = i64::from(rect.x)
        .checked_add(i64::from(rect.width))
        .ok_or_else(|| PaintError::overflow(format!("{label} horizontal extent overflowed")))?;
    let bottom = i64::from(rect.y)
        .checked_add(i64::from(rect.height))
        .ok_or_else(|| PaintError::overflow(format!("{label} vertical extent overflowed")))?;
    if right.abs() > i64::from(dimension) || bottom.abs() > i64::from(dimension) {
        return Err(PaintError::geometry(format!("{label} extent is outside paint bounds")));
    }
    Ok(())
}

fn rect_edges(rect: PaintRect) -> (i64, i64, i64, i64) {
    (
        i64::from(rect.x),
        i64::from(rect.y),
        i64::from(rect.x) + i64::from(rect.width),
        i64::from(rect.y) + i64::from(rect.height),
    )
}

fn rect_from_edges(
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
    dimension: u32,
    label: &str,
) -> Result<PaintRect, PaintError> {
    if right <= left || bottom <= top {
        return Err(PaintError::geometry(format!("{label} is empty")));
    }
    let x = i32::try_from(left)
        .map_err(|_| PaintError::overflow(format!("{label} horizontal origin overflowed")))?;
    let y = i32::try_from(top)
        .map_err(|_| PaintError::overflow(format!("{label} vertical origin overflowed")))?;
    let width = u32::try_from(right - left)
        .map_err(|_| PaintError::overflow(format!("{label} width overflowed")))?;
    let height = u32::try_from(bottom - top)
        .map_err(|_| PaintError::overflow(format!("{label} height overflowed")))?;
    let rect = PaintRect::new(x, y, width, height);
    validate_rect(rect, dimension, label)?;
    Ok(rect)
}

fn union_bounds(
    left: Option<PaintRect>,
    right: Option<PaintRect>,
    dimension: u32,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    match (left, right) {
        (None, bounds) | (bounds, None) => Ok(bounds),
        (Some(left), Some(right)) => {
            let (left_x, left_y, left_right, left_bottom) = rect_edges(left);
            let (right_x, right_y, right_right, right_bottom) = rect_edges(right);
            rect_from_edges(
                left_x.min(right_x),
                left_y.min(right_y),
                left_right.max(right_right),
                left_bottom.max(right_bottom),
                dimension,
                label,
            )
            .map(Some)
        }
    }
}

fn intersect_bounds(
    left: Option<PaintRect>,
    right: Option<PaintRect>,
    dimension: u32,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    match (left, right) {
        (None, _) | (_, None) => Ok(None),
        (Some(left), Some(right)) => {
            let (left_x, left_y, left_right, left_bottom) = rect_edges(left);
            let (right_x, right_y, right_right, right_bottom) = rect_edges(right);
            let x = left_x.max(right_x);
            let y = left_y.max(right_y);
            let right = left_right.min(right_right);
            let bottom = left_bottom.min(right_bottom);
            if right <= x || bottom <= y {
                return Ok(None);
            }
            rect_from_edges(x, y, right, bottom, dimension, label).map(Some)
        }
    }
}

fn shadow_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
    dimension: u32,
) -> Result<PaintRect, PaintError> {
    let expansion = i64::from(blur_radius)
        .checked_add(i64::from(spread))
        .ok_or_else(|| PaintError::overflow("shadow expansion overflowed"))?;
    let (left, top, right, bottom) = rect_edges(bounds);
    let left = left
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_sub(expansion))
        .ok_or_else(|| PaintError::overflow("shadow horizontal bounds overflowed"))?;
    let top = top
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_sub(expansion))
        .ok_or_else(|| PaintError::overflow("shadow vertical bounds overflowed"))?;
    let right = right
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_add(expansion))
        .ok_or_else(|| PaintError::overflow("shadow horizontal bounds overflowed"))?;
    let bottom = bottom
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_add(expansion))
        .ok_or_else(|| PaintError::overflow("shadow vertical bounds overflowed"))?;
    rect_from_edges(left, top, right, bottom, dimension, "shadow output")
}

fn validate_transform(transform: PaintTransform, dimension: u32) -> Result<(), PaintError> {
    for (value, label) in [
        (transform.m11, "m11"),
        (transform.m12, "m12"),
        (transform.m21, "m21"),
        (transform.m22, "m22"),
    ] {
        if value.unsigned_abs() > MAX_PAINT_TRANSFORM_COMPONENT as u32 {
            return Err(PaintError::geometry(format!(
                "paint transform {label} exceeds coefficient bound"
            )));
        }
    }
    validate_coordinate(transform.tx, dimension, "paint transform tx")?;
    validate_coordinate(transform.ty, dimension, "paint transform ty")?;
    Ok(())
}

fn transform_rect(
    bounds: PaintRect,
    transform: PaintTransform,
    dimension: u32,
    label: &str,
) -> Result<PaintRect, PaintError> {
    let (min_x, min_y, max_x, max_y) = transform_rect_edges(bounds, transform, label)?;
    rect_from_edges(min_x, min_y, max_x, max_y, dimension, label)
}

fn transform_rect_optional(
    bounds: PaintRect,
    transform: PaintTransform,
    dimension: u32,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    let (min_x, min_y, max_x, max_y) = transform_rect_edges(bounds, transform, label)?;
    if max_x <= min_x || max_y <= min_y {
        return Ok(None);
    }
    rect_from_edges(min_x, min_y, max_x, max_y, dimension, label).map(Some)
}

fn transform_rect_edges(
    bounds: PaintRect,
    transform: PaintTransform,
    label: &str,
) -> Result<(i64, i64, i64, i64), PaintError> {
    let (_left, _top, right, bottom) = rect_edges(bounds);
    let right = i32::try_from(right)
        .map_err(|_| PaintError::overflow(format!("{label} horizontal edge overflowed")))?;
    let bottom = i32::try_from(bottom)
        .map_err(|_| PaintError::overflow(format!("{label} vertical edge overflowed")))?;
    let corners = [
        PaintPoint::new(bounds.x, bounds.y),
        PaintPoint::new(right, bounds.y),
        PaintPoint::new(bounds.x, bottom),
        PaintPoint::new(right, bottom),
    ];
    let mut transformed = corners.into_iter().map(|point| transform.apply(point));
    let first =
        transformed.next().ok_or_else(|| PaintError::invalid("transform requires bounds"))??;
    let mut min_x = i64::from(first.x);
    let mut min_y = i64::from(first.y);
    let mut max_x = min_x;
    let mut max_y = min_y;
    for point in transformed {
        let point = point?;
        min_x = min_x.min(i64::from(point.x));
        min_y = min_y.min(i64::from(point.y));
        max_x = max_x.max(i64::from(point.x));
        max_y = max_y.max(i64::from(point.y));
    }
    Ok((min_x, min_y, max_x, max_y))
}

struct CappedDebugWriter {
    output: String,
    limit: usize,
    truncated: bool,
}

impl CappedDebugWriter {
    fn new(limit: usize) -> Self {
        Self { output: String::new(), limit, truncated: false }
    }

    fn finish(mut self) -> String {
        if self.truncated {
            if self.limit >= PAINT_DEBUG_TRUNCATION_MARKER.len() {
                let prefix = self.limit - PAINT_DEBUG_TRUNCATION_MARKER.len();
                self.output.truncate(prefix.min(self.output.len()));
                self.output.push_str(PAINT_DEBUG_TRUNCATION_MARKER);
            } else {
                self.output.truncate(self.limit);
            }
        }
        self.output
    }
}

impl fmt::Write for CappedDebugWriter {
    fn write_str(&mut self, value: &str) -> fmt::Result {
        if self.truncated {
            return Ok(());
        }
        let remaining = self.limit.saturating_sub(self.output.len());
        if value.len() <= remaining {
            self.output.push_str(value);
            return Ok(());
        }
        let mut length = remaining;
        while length > 0 && !value.is_char_boundary(length) {
            length -= 1;
        }
        self.output.push_str(&value[..length]);
        self.truncated = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resource(value: u64) -> PaintResourceRef {
        PaintResourceRef::new(value).expect("resource")
    }

    fn rect() -> PaintRect {
        PaintRect::new(0, 0, 8, 4)
    }

    #[test]
    fn constructs_every_node_kind_and_preserves_preorder() {
        let color = PaintColor::rgba(10, 20, 30, 255);
        let child = PaintNode::rect(rect(), color);
        let nodes = vec![
            PaintNode::native_text_anchor(resource(1), rect()),
            PaintNode::cell_surface(resource(2), rect()),
            PaintNode::rect(rect(), color),
            PaintNode::rounded_rect(rect(), 1, color),
            PaintNode::gradient(
                rect(),
                PaintPoint::new(0, 0),
                PaintPoint::new(8, 0),
                vec![GradientStop::new(0, color), GradientStop::new(10_000, color)],
            ),
            PaintNode::shadow(rect(), PaintPoint::new(1, 1), 2, 0, color),
            PaintNode::image(resource(3), rect()),
            PaintNode::clip(rect(), vec![child.clone()]),
            PaintNode::transform(rect(), PaintTransform::identity(), vec![child]),
        ];
        let list = PaintList::from_nodes(nodes).expect("all nodes are valid");
        let kinds = list.ordered().map(PaintNode::kind).collect::<Vec<_>>();
        assert_eq!(kinds.len(), 11);
        assert_eq!(kinds[0], PaintNodeKind::NativeTextAnchor);
        assert_eq!(kinds[7], PaintNodeKind::Clip);
        assert_eq!(kinds[8], PaintNodeKind::Rect);
        assert_eq!(kinds[9], PaintNodeKind::Transform);
        assert_eq!(kinds[10], PaintNodeKind::Rect);
        assert_eq!(list.resource_count(), 3);
    }

    #[test]
    fn rejected_nodes_do_not_change_order_or_counts() {
        let limits = PaintLimits::new(2, 2, 32).expect("limits");
        let mut list = PaintList::with_limits(limits).expect("list");
        assert_eq!(list.push(PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3))), Ok(0));
        let error = list
            .push(PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]))
            .expect_err("third node exceeds list limit");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 1);
        assert_eq!(list.nodes()[0].kind(), PaintNodeKind::Rect);
    }

    #[test]
    fn geometry_and_recursion_limits_reject_malformed_nodes() {
        let bad_rect = PaintNode::rect(PaintRect::new(0, 0, 0, 2), PaintColor::default());
        let error = PaintList::from_nodes(vec![bad_rect]).expect_err("empty geometry is invalid");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);

        let limits = PaintLimits::new(8, 1, 32).expect("limits");
        let nested = PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]);
        let mut list = PaintList::with_limits(limits).expect("list");
        let error = list.push(nested).expect_err("nested depth exceeds one");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);

        let unsorted = PaintNode::gradient(
            rect(),
            PaintPoint::new(0, 0),
            PaintPoint::new(8, 0),
            vec![
                GradientStop::new(9_000, PaintColor::default()),
                GradientStop::new(1, PaintColor::default()),
            ],
        );
        let error = PaintList::from_nodes(vec![unsorted]).expect_err("stop order is invalid");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn debug_serialization_is_deterministic_and_renderer_neutral() {
        let list = PaintList::from_nodes(vec![PaintNode::image(resource(7), rect())])
            .expect("image is valid");
        let debug = list.serialize_debug();
        assert_eq!(debug, list.debug_string());
        assert!(!debug.contains('\u{1b}'));
        assert!(debug.contains("PaintResourceRef"));
        assert!(debug.contains("Image"));
    }

    #[test]
    fn transform_and_resource_validation_are_bounded() {
        assert_eq!(
            PaintResourceRef::new(0).expect_err("zero is malformed").kind(),
            PaintErrorKind::InvalidResource
        );
        assert!(PaintTransform::translation(1, 2).validate().is_ok());
        let node = PaintNode::transform(
            PaintRect::new(0, 0, MAX_PAINT_DIMENSION, 1),
            PaintTransform::scale(2, 2),
            vec![PaintNode::rect(rect(), PaintColor::default())],
        );
        let error = PaintList::from_nodes(vec![node]).expect_err("transformed bounds exceed limit");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }

    #[test]
    fn wide_tree_stops_at_the_node_budget_without_partial_admission() {
        let limits = PaintLimits::new(4, 2, 32).expect("limits");
        let children = (0..32).map(|_| PaintNode::rect(rect(), PaintColor::default())).collect();
        let mut list = PaintList::with_limits(limits).expect("list");
        let error = list
            .push(PaintNode::clip(rect(), children))
            .expect_err("wide tree exceeds node budget");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 0);
        assert!(list.is_empty());
    }

    #[test]
    fn max_list_admits_exactly_the_configured_number_of_nodes() {
        let limits = PaintLimits::new(3, 1, 32).expect("limits");
        let mut list = PaintList::with_limits(limits).expect("list");
        for _ in 0..3 {
            list.push(PaintNode::rect(rect(), PaintColor::default())).expect("node fits");
        }
        let error = list
            .push(PaintNode::rect(rect(), PaintColor::default()))
            .expect_err("fourth node exceeds budget");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 3);
    }

    #[test]
    fn effective_bounds_compose_nested_transforms() {
        let inner = PaintNode::transform(
            PaintRect::new(0, 0, 4, 4),
            PaintTransform::scale(2, 2),
            vec![PaintNode::rect(PaintRect::new(0, 0, 4, 4), PaintColor::default())],
        );
        let outer = PaintNode::transform(
            PaintRect::new(0, 0, 8, 8),
            PaintTransform::translation(2, 3),
            vec![inner],
        );
        assert_eq!(
            outer.effective_bounds().expect("nested transform is valid"),
            Some(PaintRect::new(2, 3, 8, 8))
        );
    }

    #[test]
    fn shadow_effective_bounds_include_offset_blur_and_spread() {
        let shadow = PaintNode::shadow(
            PaintRect::new(10, 10, 4, 4),
            PaintPoint::new(2, -1),
            3,
            1,
            PaintColor::default(),
        );
        assert_eq!(
            shadow.effective_bounds().expect("shadow is valid"),
            Some(PaintRect::new(8, 5, 12, 12))
        );

        let edge = PaintNode::shadow(
            PaintRect::new(i32::try_from(MAX_PAINT_DIMENSION - 2).expect("dimension"), 0, 2, 2),
            PaintPoint::new(0, 0),
            1,
            0,
            PaintColor::default(),
        );
        let error = edge.effective_bounds().expect_err("shadow expansion exceeds edge");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }

    #[test]
    fn structural_events_have_scope_depth_and_unique_source_order() {
        let child_a = PaintNode::Rect(
            Rect::new(rect(), PaintColor::default()).with_stacking(StackingMetadata {
                z_index: 1,
                order: 7,
                context: false,
            }),
        );
        let child_b = PaintNode::Rect(
            Rect::new(rect(), PaintColor::default()).with_stacking(StackingMetadata {
                z_index: 1,
                order: 7,
                context: false,
            }),
        );
        let list = PaintList::from_nodes(vec![PaintNode::clip(rect(), vec![child_a, child_b])])
            .expect("scope is valid");
        let events = list.events().collect::<Vec<_>>();
        assert_eq!(events.len(), 6);
        assert!(events[0].is_enter());
        assert!(events[3].is_enter());
        assert!(events[5].is_exit());
        assert_eq!(events[0].depth(), 0);
        assert_eq!(events[1].depth(), 1);
        assert_eq!(events[3].depth(), 1);
        assert_eq!(events[0].source_order(), 0);
        assert_eq!(events[1].source_order(), 1);
        assert_eq!(events[2].source_order(), 1);
        assert_eq!(events[3].source_order(), 2);
        assert_eq!(events[4].source_order(), 2);
        assert_eq!(events[5].source_order(), 0);
        assert_eq!(
            events
                .iter()
                .filter(|event| event.is_enter())
                .map(|event| event.source_order())
                .collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
    }

    #[test]
    fn resource_kind_generation_and_missing_entries_are_rejected() {
        let text = PaintResourceRef::native_text(9, 1).expect("text resource");
        let image = PaintResourceRef::image(9, 1).expect("image resource");
        let stale = PaintResourceRef::native_text(9, 2).expect("stale resource");
        let mut table = PaintResourceTable::new();
        table.register(text).expect("text registers");
        table.register(image).expect("different kind does not collide");
        assert_eq!(table.len(), 2);
        assert!(table.require(text).is_ok());
        assert!(table.require(stale).is_err());
        assert!(table.require(PaintResourceRef::image(10, 1).expect("missing")).is_err());
        table.register(stale).expect("new generation replaces the active one");
        assert!(table.require(text).is_err());
        assert!(table.require(stale).is_ok());

        let mut list = PaintList::new();
        list.push(PaintNode::native_text_anchor(text, rect())).expect("text node");
        let error = list
            .push(PaintNode::native_text_anchor(stale, rect()))
            .expect_err("stale generation is rejected");
        assert_eq!(error.kind(), PaintErrorKind::InvalidResource);
        let error = list
            .push(PaintNode::image(stale, rect()))
            .expect_err("cross-kind stale identity is rejected");
        assert_eq!(error.kind(), PaintErrorKind::InvalidResource);
        let wrong_kind = PaintNode::image(text, rect());
        assert_eq!(
            PaintList::from_nodes(vec![wrong_kind])
                .expect_err("text reference cannot back an image")
                .kind(),
            PaintErrorKind::InvalidResource
        );
    }

    #[test]
    fn native_text_defaults_to_preferred_without_promotion() {
        let node = PaintNode::native_text_anchor(resource(1), rect());
        assert_eq!(node.native_text_policy(), Some(NativeTextPolicy::Preferred));
        assert!(node.raster_promotion().is_none());

        assert!(NativeTextPolicy::Required.requires_native());
        assert!(!NativeTextPolicy::Required.allows_raster());
        assert!(NativeTextPolicy::Preferred.prefers_native());
        assert!(NativeTextPolicy::Preferred.allows_raster());
        assert!(!NativeTextPolicy::Allowed.prefers_native());
    }

    #[test]
    fn promotion_reasons_are_bounded_and_canonical() {
        let promotion = RasterPromotionMetadata::from_reasons([
            RasterPromotionReason::InterleavedStacking,
            RasterPromotionReason::Transform,
            RasterPromotionReason::Clipping,
            RasterPromotionReason::Opacity,
            RasterPromotionReason::Opacity,
        ])
        .expect("known reasons fit the bound");
        assert_eq!(
            promotion.reasons(),
            &[
                RasterPromotionReason::Transform,
                RasterPromotionReason::Opacity,
                RasterPromotionReason::Clipping,
                RasterPromotionReason::InterleavedStacking,
            ]
        );
        assert_eq!(
            promotion.reason_codes().collect::<Vec<_>>(),
            ["transform", "opacity", "clipping", "interleaved_stacking"]
        );
        assert_eq!(RasterPromotionReason::Transform.numeric_code(), 1);
        assert_eq!(
            RasterPromotionReason::try_from(4).expect("known reason"),
            RasterPromotionReason::InterleavedStacking
        );
        assert!(RasterPromotionReason::try_from(5).is_err());
    }

    #[test]
    fn promoted_text_retains_source_channels_and_unicode_byte_ranges() {
        let source = NativeTextSource::new("界面")
            .expect("source")
            .with_display_text("xy")
            .expect("display text")
            .with_copy_text("界面 copy")
            .expect("copy text")
            .with_search_text("界面 search")
            .expect("search text")
            .with_source_ranges(vec![PaintTextRange::new(0, 2, 0, 3).expect("range")])
            .expect("source range");
        assert_eq!(source.semantic(), "界面");
        assert_eq!(source.copy(), "界面 copy");
        assert_eq!(source.search(), "界面 search");
        assert_eq!(source.ranges()[0].source_range(), (0, 3));
        source.validate().expect("Unicode byte range is valid");

        let emoji = NativeTextSource::new("a😀b")
            .expect("emoji source")
            .with_source_ranges([PaintTextRange::new(0, 1, 1, 5).expect("emoji range")])
            .expect("emoji range");
        assert_eq!(emoji.source_utf16_range(0), Some((1, 3)));

        let promotion = RasterPromotionMetadata::new(RasterPromotionReason::Transform);
        let node = PaintNode::native_text_with_source(resource(2), rect(), source)
            .with_native_text_policy(NativeTextPolicy::Allowed)
            .with_raster_promotion(promotion.clone());
        assert_eq!(node.raster_promotion(), Some(&promotion));
        assert_eq!(node.text_source().expect("source").copy(), "界面 copy");
        PaintList::from_nodes(vec![node]).expect("promoted source is admitted");
    }

    #[test]
    fn required_native_text_rejects_promotion_and_invalid_source_ranges() {
        let node = PaintNode::native_text_anchor(resource(3), rect())
            .with_policy(NativeTextPolicy::Required)
            .with_promotion_reason(RasterPromotionReason::Opacity);
        let error = PaintList::from_nodes(vec![node]).expect_err("required text cannot promote");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);

        let source = NativeTextSource::new("界")
            .expect("source")
            .with_source_ranges(vec![PaintTextRange::new(0, 1, 0, 1).expect("range")]);
        let error = source.expect_err("range must end on a UTF-8 boundary");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn text_metadata_builders_are_fallible_and_bounded() {
        let oversized = "x".repeat(MAX_PAINT_TEXT_BYTES + 1);
        let error = NativeTextSource::new(&oversized).expect_err("oversized text is rejected");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);

        let range = PaintTextRange::new(0, 1, 0, 1).expect("range");
        let error = NativeTextSource::new("x")
            .expect("source")
            .with_source_ranges(std::iter::repeat(range).take(MAX_PAINT_TEXT_RANGES + 1))
            .expect_err("range iterator is capped before collection");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
    }

    #[test]
    fn source_ranges_require_display_utf8_boundaries_and_end_within_display_text() {
        let range = PaintTextRange::new(0, 1, 0, 1).expect("range");
        let error = NativeTextSource::new_with_display("界", "x")
            .expect("source")
            .with_source_ranges([range])
            .expect_err("display range splits a codepoint");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);

        let range = PaintTextRange::new(0, 4, 0, 1).expect("range");
        let error = NativeTextSource::new_with_display("abc", "x")
            .expect("source")
            .with_source_ranges([range])
            .expect_err("display range exceeds the display text");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn paint_list_rejects_cumulative_native_text_metadata_exhaustion() {
        let text = "x".repeat(MAX_PAINT_TEXT_METADATA_BYTES / 8);
        let source = NativeTextSource::new(text).expect("source");
        let source_bytes = source.display_len() * 4;
        assert_eq!(source_bytes * 2, MAX_PAINT_TEXT_LIST_BYTES);
        let mut list = PaintList::new();
        for id in [10, 11] {
            let node = PaintNode::native_text_with_source(resource(id), rect(), source.clone());
            list.push(node).expect("two anchors fit the aggregate budget");
        }
        assert_eq!(list.text_bytes(), MAX_PAINT_TEXT_LIST_BYTES);
        assert_eq!(list.text_range_count(), 0);

        let third = PaintNode::native_text_with_source(resource(12), rect(), source);
        let error = list.push(third).expect_err("aggregate text budget is bounded");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.len(), 2);
        assert_eq!(list.text_bytes(), MAX_PAINT_TEXT_LIST_BYTES);
    }

    #[test]
    fn debug_output_is_capped_with_a_deterministic_marker() {
        let children = (0..256).map(|_| PaintNode::rect(rect(), PaintColor::default())).collect();
        let list = PaintList::from_nodes(vec![PaintNode::clip(rect(), children)])
            .expect("wide debug fixture is valid");
        let debug = list.serialize_debug();
        assert!(debug.len() <= MAX_PAINT_DEBUG_BYTES);
        assert!(debug.ends_with(PAINT_DEBUG_TRUNCATION_MARKER));
        assert_eq!(debug, list.debug_string());
    }

    #[test]
    fn clip_chain_intersects_nested_rectangular_and_rounded_entries() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(PaintRect::new(0, 0, 10, 10)),
            PaintClip::rounded_rect(PaintRect::new(1, 2, 10, 10), 2)
                .with_parent(0)
                .with_transform(PaintTransform::translation(1, 1))
                .with_space(PaintClipSpace::Viewport),
        ])
        .expect("nested clips are valid");

        assert_eq!(chain.len(), 2);
        assert_eq!(chain.depth(), 2);
        assert_eq!(chain.parent(1), Some(0));
        assert_eq!(chain.clips()[1].kind(), PaintClipKind::RoundedRect);
        assert_eq!(chain.clips()[1].space(), PaintClipSpace::Viewport);
        assert_eq!(chain.effective_bounds_for(0), Some(PaintRect::new(0, 0, 10, 10)));
        assert_eq!(chain.effective_bounds_for(1), Some(PaintRect::new(2, 3, 8, 7)));
        assert_eq!(chain.effective_bounds(), Some(PaintRect::new(2, 3, 8, 7)));
        chain.validate().expect("immutable chain metadata is consistent");
    }

    #[test]
    fn clip_chain_preserves_empty_and_unbounded_states() {
        let empty = PaintClipChain::from_clip(PaintClip::empty()).expect("empty clip is valid");
        assert!(empty.is_empty());
        assert!(empty.is_effectively_empty());
        assert!(!empty.is_unbounded());
        assert_eq!(empty.effective_bounds(), None);

        let unbounded = PaintClipChain::new();
        assert!(unbounded.is_empty());
        assert!(unbounded.is_unbounded());
        assert!(!unbounded.is_effectively_empty());
        let node =
            PaintNode::clip_chain(unbounded, vec![PaintNode::rect(rect(), PaintColor::default())]);
        assert_eq!(node.effective_bounds().expect("unbounded chain is valid"), Some(rect()));

        let node =
            PaintNode::clip_chain(empty, vec![PaintNode::rect(rect(), PaintColor::default())]);
        assert_eq!(node.effective_bounds().expect("empty chain is valid"), None);
    }

    #[test]
    fn clip_chain_builder_is_linear_by_default_and_keeps_roots_explicit() {
        let mut builder = PaintClipChain::builder();
        assert_eq!(builder.push(PaintClip::rect(rect())).expect("root fits"), 0);
        assert_eq!(
            builder.push(PaintClip::rect(PaintRect::new(2, 1, 4, 2))).expect("child fits"),
            1
        );
        assert_eq!(
            builder.push_root(PaintClip::rect(PaintRect::new(10, 0, 2, 2))).expect("root fits"),
            2
        );
        let chain = builder.finish().expect("builder output is valid");

        assert_eq!(chain.parent(0), None);
        assert_eq!(chain.parent(1), Some(0));
        assert_eq!(chain.parent(2), None);
        assert_eq!(chain.effective_bounds(), None);

        let appended =
            chain.with_clip(PaintClip::rect(PaintRect::new(3, 1, 2, 1))).expect("append fits");
        assert_eq!(appended.parent(3), Some(2));
    }

    #[test]
    fn clip_chain_rejects_forward_parents_and_excessive_depth() {
        let forward = PaintClipChain::from_clips([PaintClip::rect(rect()).with_parent(1)])
            .expect_err("forward parent can never be admitted");
        assert_eq!(forward.kind(), PaintErrorKind::InvalidInput);

        let limits = PaintLimits::new(8, 2, 32).expect("limits");
        let mut builder = PaintClipChain::builder_with_limits(limits).expect("builder");
        builder.push(PaintClip::rect(rect())).expect("root fits");
        builder.push(PaintClip::rect(rect())).expect("child fits");
        builder.push(PaintClip::rect(rect())).expect("pending entry fits node budget");
        let error = builder.finish().expect_err("third nested entry exceeds depth");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
    }

    #[test]
    fn clip_chain_transforms_have_conservative_bounds_and_drive_paint_output() {
        let transformed = PaintClipChain::from_clip(
            PaintClip::rounded_rect(PaintRect::new(1, 2, 4, 3), 1)
                .with_transform(PaintTransform::scale(2, 2))
                .with_space(PaintClipSpace::Local),
        )
        .expect("transformed clip is valid");
        assert_eq!(transformed.effective_bounds(), Some(PaintRect::new(2, 4, 8, 6)));

        let collapsed = PaintClipChain::from_clip(
            PaintClip::rect(rect()).with_transform(PaintTransform::scale(0, 1)),
        )
        .expect("collapsed clip is an empty output");
        assert!(collapsed.is_effectively_empty());

        let node = PaintNode::clip_chain(
            transformed,
            vec![PaintNode::rect(PaintRect::new(0, 0, 32, 32), PaintColor::default())],
        );
        let list = PaintList::from_nodes(vec![node]).expect("clip chain node is valid");
        assert_eq!(list.effective_bounds(), Some(PaintRect::new(2, 4, 8, 6)));
        assert_eq!(
            list.ordered().map(PaintNode::kind).collect::<Vec<_>>(),
            vec![PaintNodeKind::ClipChain, PaintNodeKind::Rect,]
        );
    }

    #[test]
    fn clip_chain_nodes_retain_structural_events_and_resources() {
        let chain = PaintClipChain::from_clip(PaintClip::rect(rect())).expect("clip is valid");
        let list = PaintList::from_nodes(vec![PaintNode::clip_chain(
            chain,
            vec![PaintNode::image(resource(11), rect())],
        )])
        .expect("clip chain resource is valid");
        let events = list.events().collect::<Vec<_>>();

        assert_eq!(list.resource_count(), 1);
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].node().kind(), PaintNodeKind::ClipChain);
        assert_eq!(events[1].node().kind(), PaintNodeKind::Image);
        assert_eq!(events[1].depth(), 1);
        assert_eq!(events[2].source_order(), events[1].source_order());
        assert_eq!(events[3].source_order(), events[0].source_order());
    }

    #[test]
    fn paint_list_rejects_clip_work_after_the_aggregate_budget() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(rect()),
            PaintClip::rect(rect()).with_parent(0),
        ])
        .expect("two-entry chain is valid");
        let mut list = PaintList::new();
        let node = || PaintNode::clip_chain(chain.clone(), Vec::new());
        let accepted = MAX_PAINT_CLIPS / 2;
        for _ in 0..accepted {
            list.push(node()).expect("clip work fits aggregate budget");
        }
        assert_eq!(list.clip_count(), MAX_PAINT_CLIPS);
        let error = list.push(node()).expect_err("aggregate clip work is bounded");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.len(), accepted);
        assert_eq!(list.clip_count(), MAX_PAINT_CLIPS);
    }

    #[test]
    fn clip_transforms_use_the_supplied_dimension_before_empty_output() {
        let limits = PaintLimits::new(8, 2, 8).expect("small limits");
        let empty = PaintClipChain::from_clip(
            PaintClip::empty().with_transform(PaintTransform::translation(9, 0)),
        )
        .expect("default limits admit the empty shape");
        let error = empty
            .effective_bounds_for_limits(limits)
            .expect_err("empty clip transform exceeds the supplied dimension");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);

        let collapsed = PaintClipChain::from_clip(
            PaintClip::rect(rect()).with_transform(PaintTransform::new(0, 0, 0, 0, 9, 0)),
        )
        .expect("default limits admit the degenerate transform");
        let error = collapsed
            .effective_bounds_for_limits(limits)
            .expect_err("collapsed clip validates translation before early return");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }

    #[test]
    fn stacking_order_sorts_signed_z_and_uses_source_order_for_ties() {
        let first = PaintNode::Rect(
            Rect::new(rect(), PaintColor::rgb(1, 0, 0))
                .with_stacking(StackingMetadata::new(1, 4, false)),
        );
        let negative = PaintNode::Rect(
            Rect::new(rect(), PaintColor::rgb(0, 1, 0))
                .with_stacking(StackingMetadata::new(-2, 0, false)),
        );
        let tied = PaintNode::Rect(
            Rect::new(rect(), PaintColor::rgb(0, 0, 1))
                .with_stacking(StackingMetadata::new(1, 4, false)),
        );
        let list = PaintList::from_nodes(vec![first, negative, tied]).expect("order is valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(
            order.entries().iter().map(|entry| entry.z_index).collect::<Vec<_>>(),
            vec![-2, 1, 1]
        );
        assert_eq!(
            order.entries().iter().map(|entry| entry.source_order).collect::<Vec<_>>(),
            vec![1, 0, 2]
        );
        assert_eq!(list.nodes()[0].stacking().z_index, 1);
        assert_eq!(list.nodes()[1].stacking().z_index, -2);
    }

    #[test]
    fn stacking_analysis_keeps_nested_opacity_and_transform_contexts() {
        let leaf = PaintNode::rect(rect(), PaintColor::default());
        let opacity = PaintNode::opacity_group(
            rect(),
            128,
            vec![PaintNode::transform(rect(), PaintTransform::translation(2, 3), vec![leaf])],
        );
        let list = PaintList::from_nodes(vec![opacity]).expect("contexts are valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(order.contexts().len(), 3);
        assert_eq!(order.root().child_contexts().collect::<Vec<_>>(), vec![PaintContextId::new(1)]);
        let opacity_context = order.context(PaintContextId::new(1)).expect("opacity context");
        assert_eq!(opacity_context.kind(), PaintStackingContextKind::Opacity);
        assert_eq!(opacity_context.opacity(), 128);
        assert!(opacity_context.is_isolated());
        assert_eq!(
            opacity_context.child_contexts().collect::<Vec<_>>(),
            vec![PaintContextId::new(2)]
        );
        let transform_context = order.context(PaintContextId::new(2)).expect("transform context");
        assert_eq!(transform_context.kind(), PaintStackingContextKind::Transform);
        assert_eq!(transform_context.transform(), PaintTransform::translation(2, 3));
        assert_eq!(order.entries().len(), 1);
        assert_eq!(order.entries()[0].kind(), PaintNodeKind::Rect);
    }

    #[test]
    fn unsupported_flattening_reports_the_context_instead_of_dropping_it() {
        let list = PaintList::from_nodes(vec![PaintNode::opacity_group(
            rect(),
            127,
            vec![PaintNode::rect(rect(), PaintColor::default())],
        )])
        .expect("opacity group is valid");
        let order = list.paint_order().expect("stacking analysis");

        assert!(!order.is_representable());
        let error = order.flatten().expect_err("opacity cannot be flattened");
        assert_eq!(error.kind(), PaintOrderErrorKind::Unsupported);
        assert!(error.message().contains("Opacity"));
        assert_eq!(order.entries().len(), 1);
        assert_eq!(order.contexts()[1].opacity(), 127);
    }

    #[test]
    fn clip_and_clip_chain_scopes_keep_descendants_atomic_with_siblings() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(PaintRect::new(0, 0, 6, 4)),
            PaintClip::rect(PaintRect::new(1, 1, 4, 2)).with_parent(0),
        ])
        .expect("clip chain is valid");
        let clipped = PaintNode::clip(
            PaintRect::new(0, 0, 8, 4),
            vec![
                PaintNode::rect(rect(), PaintColor::default())
                    .with_stacking(StackingMetadata::new(3, 0, false)),
            ],
        )
        .with_stacking(StackingMetadata::new(1, 0, false));
        let chained = PaintNode::clip_chain(
            chain,
            vec![
                PaintNode::rect(rect(), PaintColor::default())
                    .with_stacking(StackingMetadata::new(-2, 0, false)),
            ],
        )
        .with_stacking(StackingMetadata::new(-1, 0, false));
        let sibling = PaintNode::rect(rect(), PaintColor::default())
            .with_stacking(StackingMetadata::new(0, 0, false));
        let list =
            PaintList::from_nodes(vec![clipped, sibling, chained]).expect("scopes are valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(order.contexts().len(), 3);
        assert_eq!(
            order.root().child_contexts().collect::<Vec<_>>(),
            vec![PaintContextId::new(2), PaintContextId::new(1),]
        );
        let clip_context = order.context(PaintContextId::new(1)).expect("clip context");
        assert_eq!(clip_context.kind(), PaintStackingContextKind::Clip);
        assert_eq!(clip_context.clip_rect(), Some(PaintRect::new(0, 0, 8, 4)));
        let chain_context = order.context(PaintContextId::new(2)).expect("chain context");
        assert_eq!(chain_context.kind(), PaintStackingContextKind::ClipChain);
        assert_eq!(chain_context.clip_chain().expect("chain scope").len(), 2);
        assert_eq!(
            order.nodes().map(PaintNode::kind).collect::<Vec<_>>(),
            vec![PaintNodeKind::Rect, PaintNodeKind::Rect, PaintNodeKind::Rect]
        );
        assert_eq!(order.entries()[0].z_index, -2);
        assert_eq!(order.entries()[1].z_index, 0);
        assert_eq!(order.entries()[2].z_index, 3);
        let error = order.flatten().expect_err("clip scopes cannot be dropped");
        assert_eq!(error.kind(), PaintOrderErrorKind::Unsupported);
        assert!(error.message().contains("Clip"));
    }

    #[test]
    fn translucent_image_keeps_intrinsic_opacity_without_a_synthetic_group() {
        let image = PaintNode::Image(Image::new(resource(12), rect()).with_opacity(127));
        let list = PaintList::from_nodes(vec![image]).expect("image is valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(order.contexts().len(), 1);
        assert_eq!(order.entries().len(), 1);
        assert_eq!(order.entries()[0].context, PaintContextId::new(0));
        assert!(matches!(order.entries()[0].node, PaintNode::Image(image) if image.opacity == 127));
        assert!(order.linearized().is_ok());
        assert!(list.validate().is_ok());
    }
}
