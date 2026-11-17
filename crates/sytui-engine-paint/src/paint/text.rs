use std::sync::Arc;

use super::{
    types::{MAX_PAINT_PROMOTION_REASONS, MAX_PAINT_TEXT_BYTES, PaintError},
    validation::{
        collect_bounded_ranges, validate_native_text_source, validate_source_ranges,
        validate_text_channels,
    },
};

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
    /// The text carries authored display typography (weight, family or size)
    /// that terminal cells cannot draw.
    DisplayTypography = 5,
}

impl RasterPromotionReason {
    /// Every supported reason in deterministic inspector order.
    pub const ALL: [Self; MAX_PAINT_PROMOTION_REASONS] = [
        Self::Transform,
        Self::Opacity,
        Self::Clipping,
        Self::InterleavedStacking,
        Self::DisplayTypography,
    ];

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
            Self::DisplayTypography => "display_typography",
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
            5 => Some(Self::DisplayTypography),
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
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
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

    pub(super) fn validate(&self) -> Result<(), PaintError> {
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
///
/// Immutable channels and mappings are shared by paint snapshots, promotion
/// plans and cell lowering. Replacing a channel never mutates older frames.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct NativeTextSource {
    /// Display text represented by native glyphs or raster pixels.
    pub display_text: Arc<str>,
    /// Text exposed to semantic consumers.
    pub semantic_text: Arc<str>,
    /// Text returned by an explicit framework copy command.
    pub copy_text: Arc<str>,
    /// Text indexed by an explicit framework search command.
    pub search_text: Arc<str>,
    /// Ordered display-to-source UTF-8 byte mappings.
    pub source_ranges: Arc<[PaintTextRange]>,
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
        let display_text: Arc<str> = Arc::from(display_text);
        let semantic_text = if semantic_text == display_text.as_ref() {
            Arc::clone(&display_text)
        } else {
            Arc::from(semantic_text)
        };
        let copy_text = if copy_text == semantic_text.as_ref() {
            Arc::clone(&semantic_text)
        } else if copy_text == display_text.as_ref() {
            Arc::clone(&display_text)
        } else {
            Arc::from(copy_text)
        };
        let search_text = if search_text == semantic_text.as_ref() {
            Arc::clone(&semantic_text)
        } else if search_text == display_text.as_ref() {
            Arc::clone(&display_text)
        } else if search_text == copy_text.as_ref() {
            Arc::clone(&copy_text)
        } else {
            Arc::from(search_text)
        };
        Ok(Self {
            display_text,
            semantic_text,
            copy_text,
            search_text,
            source_ranges: source_ranges.into(),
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
        self.semantic_text = Arc::from(semantic_text);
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
        self.copy_text = Arc::from(copy_text);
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
        self.search_text = Arc::from(search_text);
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
        self.source_ranges = source_ranges.into();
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
        self.display_text = Arc::from(display_text);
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

    pub(super) fn metadata_bytes(&self) -> Result<usize, PaintError> {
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
