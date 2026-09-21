//! Publicly re-exported promotion data and capability models.

use std::fmt;

use crate::{
    MAX_PAINT_CONTEXTS, MAX_PAINT_NODES, MAX_PAINT_PROMOTION_REASONS, NativeTextPolicy,
    NativeTextSource, PaintContextId, PaintRect, PaintResourceRef, PaintStackingContextKind,
    RasterPromotionMetadata,
};

/// Maximum promoted contexts retained by one plan.
pub const MAX_RASTER_PROMOTION_CONTEXTS: usize = MAX_PAINT_CONTEXTS;
/// Maximum promoted text anchors retained by one plan.
pub const MAX_RASTER_PROMOTION_TEXT: usize = MAX_PAINT_NODES;
/// Maximum reason entries retained by one promoted context.
pub const MAX_RASTER_PROMOTION_REASONS: usize = MAX_PAINT_PROMOTION_REASONS;
/// Maximum source-text bytes retained by one promotion plan.
pub const MAX_RASTER_PROMOTION_TEXT_BYTES: usize = crate::MAX_PAINT_TEXT_LIST_BYTES;
/// Maximum pixel work described by one promotion plan.
pub const MAX_RASTER_PROMOTION_PIXELS: usize = crate::MAX_RGBA_SURFACE_PIXELS;
/// Maximum RGBA byte work described by one promotion plan.
pub const MAX_RASTER_PROMOTION_BYTES: usize = crate::MAX_RGBA_SURFACE_MEMORY_BYTES;
/// Maximum pair comparisons admitted by one promotion plan.
pub const MAX_RASTER_PROMOTION_COMPARISONS: usize = 16 * 1024 * 1024;
/// Maximum analysis work units admitted by one promotion plan.
pub const MAX_RASTER_PROMOTION_WORK: usize = MAX_RASTER_PROMOTION_COMPARISONS.saturating_mul(4);

/// Evidence state for one renderer-neutral native capability.
///
/// `Unknown` is intentionally conservative: it never enables a native
/// operation whose exact behavior has not been established.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RasterPromotionCapability {
    /// The native path is proven to preserve this operation.
    Supported,
    /// The native path is known not to preserve this operation.
    Unsupported,
    /// No trustworthy evidence exists for this operation.
    #[default]
    Unknown,
}

impl RasterPromotionCapability {
    /// Return whether this capability proves native support.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        matches!(self, Self::Supported)
    }

    /// Return whether the native path is explicitly unsupported.
    #[must_use]
    pub const fn is_unsupported(self) -> bool {
        matches!(self, Self::Unsupported)
    }

    /// Return whether no native support evidence exists.
    #[must_use]
    pub const fn is_unknown(self) -> bool {
        matches!(self, Self::Unknown)
    }
}

/// Terminal-brand-independent capabilities used by the promotion planner.
///
/// The effect fields describe the native cell/text path. `raster` describes
/// whether a later lowerer may consume a promoted context. No terminal
/// identity or protocol value is accepted here.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionProfile {
    /// Whether a promoted RGBA context can be consumed downstream.
    pub raster: RasterPromotionCapability,
    /// Whether grouped opacity remains exact in native cells.
    pub opacity: RasterPromotionCapability,
    /// Whether a non-identity transform remains exact in native cells.
    pub transform: RasterPromotionCapability,
    /// Whether rectangular clipping remains exact in native cells.
    pub clipping: RasterPromotionCapability,
    /// Whether a current exact rounded-mask proof permits native text.
    pub rounded_clipping: RasterPromotionCapability,
    /// Whether native text/graphics interleaving remains exact.
    pub interleaved_stacking: RasterPromotionCapability,
    /// Whether an isolated modal boundary may remain native.
    pub modal: RasterPromotionCapability,
    /// Whether image/cell-background ordering is proven at this boundary.
    pub cell_background: RasterPromotionCapability,
}

impl RasterPromotionProfile {
    /// Construct the conservative engine default.
    ///
    /// Rectangular clipping is retained where the engine already has exact
    /// visibility tokens. Rounded clipping remains unknown until a native
    /// text mask proof is supplied. Group opacity, transforms, and
    /// interleaving require promotion; raster consumption is available to a
    /// graphics-capable lowerer.
    #[must_use]
    pub const fn conservative() -> Self {
        Self {
            raster: RasterPromotionCapability::Supported,
            opacity: RasterPromotionCapability::Unsupported,
            transform: RasterPromotionCapability::Unsupported,
            clipping: RasterPromotionCapability::Supported,
            rounded_clipping: RasterPromotionCapability::Unknown,
            interleaved_stacking: RasterPromotionCapability::Unsupported,
            modal: RasterPromotionCapability::Supported,
            cell_background: RasterPromotionCapability::Unknown,
        }
    }

    /// Construct an all-supported fixture.
    #[must_use]
    pub const fn supported() -> Self {
        let supported = RasterPromotionCapability::Supported;
        Self {
            raster: supported,
            opacity: supported,
            transform: supported,
            clipping: supported,
            rounded_clipping: supported,
            interleaved_stacking: supported,
            modal: supported,
            cell_background: supported,
        }
    }

    /// Construct a profile with no usable raster or native-effect evidence.
    #[must_use]
    pub const fn unknown() -> Self {
        Self {
            raster: RasterPromotionCapability::Unknown,
            opacity: RasterPromotionCapability::Unknown,
            transform: RasterPromotionCapability::Unknown,
            clipping: RasterPromotionCapability::Unknown,
            rounded_clipping: RasterPromotionCapability::Unknown,
            interleaved_stacking: RasterPromotionCapability::Unknown,
            modal: RasterPromotionCapability::Unknown,
            cell_background: RasterPromotionCapability::Unknown,
        }
    }

    /// Construct a profile that cannot consume promoted output.
    #[must_use]
    pub const fn unsupported() -> Self {
        let unsupported = RasterPromotionCapability::Unsupported;
        Self {
            raster: unsupported,
            opacity: unsupported,
            transform: unsupported,
            clipping: unsupported,
            rounded_clipping: unsupported,
            interleaved_stacking: unsupported,
            modal: unsupported,
            cell_background: unsupported,
        }
    }

    /// Replace raster-consumption evidence.
    #[must_use]
    pub const fn with_raster(mut self, value: RasterPromotionCapability) -> Self {
        self.raster = value;
        self
    }

    /// Replace opacity evidence.
    #[must_use]
    pub const fn with_opacity(mut self, value: RasterPromotionCapability) -> Self {
        self.opacity = value;
        self
    }

    /// Replace transform evidence.
    #[must_use]
    pub const fn with_transform(mut self, value: RasterPromotionCapability) -> Self {
        self.transform = value;
        self
    }

    /// Replace rectangular-clipping evidence.
    #[must_use]
    pub const fn with_clipping(mut self, value: RasterPromotionCapability) -> Self {
        self.clipping = value;
        self
    }

    /// Replace rounded-clipping evidence.
    #[must_use]
    pub const fn with_rounded_clipping(mut self, value: RasterPromotionCapability) -> Self {
        self.rounded_clipping = value;
        self
    }

    /// Replace interleaving evidence.
    #[must_use]
    pub const fn with_interleaved_stacking(mut self, value: RasterPromotionCapability) -> Self {
        self.interleaved_stacking = value;
        self
    }

    /// Replace modal-boundary evidence.
    #[must_use]
    pub const fn with_modal(mut self, value: RasterPromotionCapability) -> Self {
        self.modal = value;
        self
    }

    /// Replace cell-background evidence.
    #[must_use]
    pub const fn with_cell_background(mut self, value: RasterPromotionCapability) -> Self {
        self.cell_background = value;
        self
    }
}

impl Default for RasterPromotionProfile {
    fn default() -> Self {
        Self::conservative()
    }
}

/// Short spelling for [`RasterPromotionCapability`].
pub type RasterPromotionSupport = RasterPromotionCapability;
/// Short spelling for [`RasterPromotionProfile`].
pub type PromotionProfile = RasterPromotionProfile;

/// Checked plan-wide work ceilings.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionLimits {
    /// Maximum selected contexts.
    pub max_contexts: usize,
    /// Maximum retained text anchors.
    pub max_text: usize,
    /// Maximum retained source-text bytes.
    pub max_text_bytes: usize,
    /// Maximum described raster pixels across all promoted contexts.
    pub max_pixels: usize,
    /// Maximum described RGBA bytes across all promoted contexts.
    pub max_bytes: usize,
    /// Maximum bounded planner work units.
    pub max_work: usize,
    /// Maximum bounded candidate comparisons.
    pub max_comparisons: usize,
}

impl RasterPromotionLimits {
    /// Construct default plan-wide ceilings.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            max_contexts: MAX_RASTER_PROMOTION_CONTEXTS,
            max_text: MAX_RASTER_PROMOTION_TEXT,
            max_text_bytes: MAX_RASTER_PROMOTION_TEXT_BYTES,
            max_pixels: MAX_RASTER_PROMOTION_PIXELS,
            max_bytes: MAX_RASTER_PROMOTION_BYTES,
            max_work: MAX_RASTER_PROMOTION_WORK,
            max_comparisons: MAX_RASTER_PROMOTION_COMPARISONS,
        }
    }
}

impl Default for RasterPromotionLimits {
    fn default() -> Self {
        Self::new()
    }
}

/// Why a candidate could not be emitted as a raster promotion.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RasterPromotionFallbackReason {
    /// Raster consumption was explicitly rejected.
    UnsupportedProfile,
    /// Raster consumption was not proven.
    UnknownProfile,
    /// The candidate text had no semantic/source channel to retain.
    MissingSource,
    /// Native text policy forbids raster promotion.
    NativeRequired,
    /// Another protected native/source-less anchor overlaps this candidate.
    ProtectedConstraint,
}

impl RasterPromotionFallbackReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::UnsupportedProfile => "unsupported_profile",
            Self::UnknownProfile => "unknown_profile",
            Self::MissingSource => "missing_source",
            Self::NativeRequired => "native_required",
            Self::ProtectedConstraint => "protected_constraint",
        }
    }
}

impl fmt::Display for RasterPromotionFallbackReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code())
    }
}

/// Native text retained by a promoted context for later rasterization and
/// semantic publication.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionText {
    pub(super) source_order: usize,
    pub(super) resource: PaintResourceRef,
    pub(super) bounds: PaintRect,
    pub(super) baseline: i32,
    pub(super) policy: NativeTextPolicy,
    pub(super) source: NativeTextSource,
}

impl RasterPromotionText {
    /// Return canonical paint source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the native text resource identity.
    #[must_use]
    pub const fn resource(&self) -> PaintResourceRef {
        self.resource
    }

    /// Return text bounds before raster transforms.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the text baseline.
    #[must_use]
    pub const fn baseline(&self) -> i32 {
        self.baseline
    }

    /// Return the source text policy.
    #[must_use]
    pub const fn policy(&self) -> NativeTextPolicy {
        self.policy
    }

    /// Return retained semantic/source channels.
    #[must_use]
    pub const fn source(&self) -> &NativeTextSource {
        &self.source
    }

    /// Return display text retained with the promotion.
    #[must_use]
    pub fn display_text(&self) -> &str {
        &self.source.display_text
    }

    /// Return semantic text retained with the promotion.
    #[must_use]
    pub fn semantic_text(&self) -> &str {
        &self.source.semantic_text
    }

    /// Return the text supplied to an explicit framework copy command.
    ///
    /// This is deliberately sourced from [`NativeTextSource`] rather than
    /// from the pixels a later raster lowerer produces.  A promoted text item
    /// is not natively selectable by the terminal, so callers must route copy
    /// through this semantic channel.
    #[must_use]
    pub fn copy_text(&self) -> &str {
        self.source.copy()
    }

    /// Alias for [`Self::copy_text`].
    #[must_use]
    pub fn copy(&self) -> &str {
        self.copy_text()
    }

    /// Return the search-index text retained with the promotion.
    #[must_use]
    pub fn search_text(&self) -> &str {
        self.source.search()
    }

    /// Alias for [`Self::search_text`].
    #[must_use]
    pub fn search(&self) -> &str {
        self.search_text()
    }

    /// Return the semantic/source text retained with the promotion.
    #[must_use]
    pub fn source_text(&self) -> &str {
        self.source.source_text()
    }

    /// Return source mappings retained independently of raster pixels.
    #[must_use]
    pub fn source_ranges(&self) -> &[crate::PaintTextRange] {
        self.source.ranges()
    }

    /// Alias for [`Self::source_ranges`].
    #[must_use]
    pub fn ranges(&self) -> &[crate::PaintTextRange] {
        self.source_ranges()
    }

    /// Return one retained source mapping in UTF-16 offsets.
    #[must_use]
    pub fn source_utf16_range(&self, index: usize) -> Option<(usize, usize)> {
        self.source.source_utf16_range(index)
    }

    /// Return whether the terminal can natively select this promoted text.
    ///
    /// Raster promotion intentionally does not emit hidden duplicate text to
    /// imitate terminal selection.  Framework copy commands should use
    /// [`Self::copy_text`] instead.
    #[must_use]
    pub const fn supports_native_selection(&self) -> bool {
        false
    }

    /// Return whether copying must use the explicit semantic route.
    #[must_use]
    pub const fn requires_explicit_copy(&self) -> bool {
        true
    }
}

/// One source selection resolved against a promoted text anchor.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionSelection {
    pub(super) source_order: usize,
    pub(super) display_range: Option<(usize, usize)>,
    pub(super) source_range: (usize, usize),
    pub(super) source_utf16_range: (usize, usize),
}

impl RasterPromotionSelection {
    /// Return the canonical paint source order of the selected anchor.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the mapped display-text byte range, when it is provable.
    #[must_use]
    pub const fn display_range(self) -> Option<(usize, usize)> {
        self.display_range
    }

    /// Return the selected semantic-source UTF-8 byte range.
    #[must_use]
    pub const fn source_range(self) -> (usize, usize) {
        self.source_range
    }

    /// Return the selected semantic-source UTF-16 range.
    #[must_use]
    pub const fn source_utf16_range(self) -> (usize, usize) {
        self.source_utf16_range
    }
}

/// One bounded literal search match in promoted semantic text.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionSearchMatch {
    pub(super) source_order: usize,
    pub(super) search_range: (usize, usize),
    pub(super) source_range: Option<(usize, usize)>,
    pub(super) source_utf16_range: Option<(usize, usize)>,
}

impl RasterPromotionSearchMatch {
    /// Return the canonical paint source order containing the match.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the UTF-8 byte range in the retained search channel.
    #[must_use]
    pub const fn search_range(self) -> (usize, usize) {
        self.search_range
    }

    /// Return the corresponding semantic UTF-8 range when search text maps to
    /// the semantic source channel.
    #[must_use]
    pub const fn source_range(self) -> Option<(usize, usize)> {
        self.source_range
    }

    /// Return the corresponding semantic UTF-16 range when it is available.
    #[must_use]
    pub const fn source_utf16_range(self) -> Option<(usize, usize)> {
        self.source_utf16_range
    }
}

/// One context selected for raster promotion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionContext {
    pub(super) context: PaintContextId,
    pub(super) source_order: usize,
    pub(super) kind: PaintStackingContextKind,
    pub(super) bounds: PaintRect,
    pub(super) reasons: RasterPromotionMetadata,
    pub(super) texts: Vec<RasterPromotionText>,
    pub(super) source_orders: Vec<usize>,
}

impl RasterPromotionContext {
    /// Return the selected stacking context.
    #[must_use]
    pub const fn context(&self) -> PaintContextId {
        self.context
    }

    /// Alias for [`Self::context`].
    #[must_use]
    pub const fn context_id(&self) -> PaintContextId {
        self.context()
    }

    /// Return the context's preorder source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the context kind.
    #[must_use]
    pub const fn kind(&self) -> PaintStackingContextKind {
        self.kind
    }

    /// Return absolute bounds of all retained context output.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return stable promotion reasons in canonical order.
    #[must_use]
    pub const fn reasons(&self) -> &RasterPromotionMetadata {
        &self.reasons
    }

    /// Return retained text anchors in source order.
    #[must_use]
    pub fn texts(&self) -> &[RasterPromotionText] {
        &self.texts
    }

    /// Alias for [`Self::texts`].
    #[must_use]
    pub fn text(&self) -> &[RasterPromotionText] {
        self.texts()
    }

    /// Return every paint-node source order retained by this context.
    #[must_use]
    pub fn source_orders(&self) -> &[usize] {
        &self.source_orders
    }

    /// Alias for [`Self::source_orders`].
    #[must_use]
    pub fn nodes(&self) -> &[usize] {
        self.source_orders()
    }

    /// Return copy-command text for retained anchors in deterministic order.
    #[must_use = "iterate the retained copy text"]
    pub fn copy_texts(&self) -> impl Iterator<Item = &str> {
        self.texts.iter().map(RasterPromotionText::copy_text)
    }

    /// Return search-index text for retained anchors in deterministic order.
    #[must_use = "iterate the retained search text"]
    pub fn search_texts(&self) -> impl Iterator<Item = &str> {
        self.texts.iter().map(RasterPromotionText::search_text)
    }

    /// Return semantic source text for retained anchors in deterministic order.
    #[must_use = "iterate the retained semantic text"]
    pub fn semantic_texts(&self) -> impl Iterator<Item = &str> {
        self.texts.iter().map(RasterPromotionText::source_text)
    }
}

/// A text candidate retained when promotion was blocked.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionFallback {
    pub(super) context: PaintContextId,
    pub(super) source_order: usize,
    pub(super) reason: RasterPromotionFallbackReason,
    pub(super) source: Option<NativeTextSource>,
}

impl RasterPromotionFallback {
    /// Return the candidate's context.
    #[must_use]
    pub const fn context(&self) -> PaintContextId {
        self.context
    }

    /// Return the candidate's text source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the stable fallback reason.
    #[must_use]
    pub const fn reason(&self) -> RasterPromotionFallbackReason {
        self.reason
    }

    /// Return semantic/source metadata when it existed.
    #[must_use]
    pub const fn source(&self) -> Option<&NativeTextSource> {
        self.source.as_ref()
    }

    /// Return copy-command text when the blocked candidate had a source.
    #[must_use]
    pub fn copy_text(&self) -> Option<&str> {
        self.source.as_ref().map(NativeTextSource::copy)
    }

    /// Return search-index text when the blocked candidate had a source.
    #[must_use]
    pub fn search_text(&self) -> Option<&str> {
        self.source.as_ref().map(NativeTextSource::search)
    }
}

/// Complete deterministic result of one promotion-planner pass.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionPlan {
    pub(super) contexts: Vec<RasterPromotionContext>,
    pub(super) fallbacks: Vec<RasterPromotionFallback>,
}
