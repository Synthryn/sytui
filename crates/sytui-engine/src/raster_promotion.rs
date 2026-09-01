//! Renderer-neutral, selective promotion of native text into raster groups.
//!
//! The planner decides *where* a graphics lowerer must preserve paint order;
//! it does not rasterize, choose a terminal protocol, or emit frame bytes.
//! Native panels and text stay native unless an admitted stacking context
//! makes that representation observably incorrect.

use std::{
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet},
    fmt,
    mem::size_of,
};

use crate::cell_lowering::{Footprint, axis_aligned, is_graphical, world_footprints};
use crate::{
    MAX_PAINT_CONTEXTS, MAX_PAINT_NODES, MAX_PAINT_PROMOTION_REASONS, NativeTextPolicy,
    NativeTextSource, PaintContextId, PaintError, PaintErrorKind, PaintIR, PaintNode, PaintOrder,
    PaintOrderEntry, PaintOrderError, PaintOrderErrorKind, PaintRect, PaintResourceRef,
    PaintStackingContextKind, PaintStackingScope, PaintTransform, RasterPromotionMetadata,
    RasterPromotionReason, TextSelection,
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

    /// Validate plan-wide ceilings against the engine hard bounds.
    ///
    /// # Errors
    ///
    /// Returns a limit error when any ceiling is zero or exceeds its hard
    /// bound.
    pub fn validate(self) -> Result<(), RasterPromotionError> {
        if self.max_contexts == 0 || self.max_contexts > MAX_RASTER_PROMOTION_CONTEXTS {
            return Err(RasterPromotionError::limit("invalid raster promotion context limit"));
        }
        if self.max_text == 0 || self.max_text > MAX_RASTER_PROMOTION_TEXT {
            return Err(RasterPromotionError::limit("invalid raster promotion text limit"));
        }
        if self.max_text_bytes == 0 || self.max_text_bytes > MAX_RASTER_PROMOTION_TEXT_BYTES {
            return Err(RasterPromotionError::limit("invalid raster promotion text-byte limit"));
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_RASTER_PROMOTION_PIXELS {
            return Err(RasterPromotionError::limit("invalid raster promotion pixel limit"));
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_RASTER_PROMOTION_BYTES {
            return Err(RasterPromotionError::limit("invalid raster promotion byte limit"));
        }
        if self.max_work == 0 || self.max_work > MAX_RASTER_PROMOTION_WORK {
            return Err(RasterPromotionError::limit("invalid raster promotion work limit"));
        }
        if self.max_comparisons == 0 || self.max_comparisons > MAX_RASTER_PROMOTION_COMPARISONS {
            return Err(RasterPromotionError::limit("invalid raster promotion comparison limit"));
        }
        Ok(())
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
    source_order: usize,
    resource: PaintResourceRef,
    bounds: PaintRect,
    baseline: i32,
    policy: NativeTextPolicy,
    source: NativeTextSource,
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

    /// Resolve one framework source selection without consulting raster pixels.
    ///
    /// The returned range retains the display-to-source mapping when the
    /// supplied source metadata can prove one.  Source UTF-8 and UTF-16
    /// offsets are always computed from the retained semantic source.
    ///
    /// # Errors
    ///
    /// Returns an error when the selection is outside the semantic UTF-8
    /// source boundaries.
    pub fn resolve_selection(
        &self,
        selection: TextSelection,
    ) -> Result<RasterPromotionSelection, RasterPromotionError> {
        resolve_source_selection(self.source_order, &self.source, selection)
    }

    /// Return the selected semantic text for one framework source selection.
    ///
    /// A complete-anchor selection uses the explicit copy channel.  Partial
    /// selections use the semantic source slice because an independently
    /// supplied copy channel has no declared partial-range mapping.
    ///
    /// # Errors
    ///
    /// Returns an error when the selection is outside the semantic UTF-8
    /// source boundaries.
    pub fn copy_selection(&self, selection: TextSelection) -> Result<String, RasterPromotionError> {
        let resolved = self.resolve_selection(selection)?;
        Ok(selected_copy_text(&self.source, resolved.source_range())?.to_owned())
    }
}

/// One source selection resolved against a promoted text anchor.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionSelection {
    source_order: usize,
    display_range: Option<(usize, usize)>,
    source_range: (usize, usize),
    source_utf16_range: (usize, usize),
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
    source_order: usize,
    search_range: (usize, usize),
    source_range: Option<(usize, usize)>,
    source_utf16_range: Option<(usize, usize)>,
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
    context: PaintContextId,
    source_order: usize,
    kind: PaintStackingContextKind,
    bounds: PaintRect,
    reasons: RasterPromotionMetadata,
    texts: Vec<RasterPromotionText>,
    source_orders: Vec<usize>,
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
    context: PaintContextId,
    source_order: usize,
    reason: RasterPromotionFallbackReason,
    source: Option<NativeTextSource>,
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
    contexts: Vec<RasterPromotionContext>,
    fallbacks: Vec<RasterPromotionFallback>,
}

impl RasterPromotionPlan {
    /// Return all contexts selected for usable raster promotion.
    #[must_use]
    pub fn promotions(&self) -> &[RasterPromotionContext] {
        &self.contexts
    }

    /// Return every text anchor retained by promoted contexts in source order.
    #[must_use = "iterate the retained promoted text"]
    pub fn promoted_texts(&self) -> impl Iterator<Item = &RasterPromotionText> {
        self.contexts.iter().flat_map(RasterPromotionContext::texts)
    }

    /// Return copy-command text for promoted anchors in deterministic order.
    #[must_use = "iterate the retained copy text"]
    pub fn copy_texts(&self) -> impl Iterator<Item = &str> {
        self.contexts.iter().flat_map(RasterPromotionContext::copy_texts)
    }

    /// Return search-index text for promoted anchors in deterministic order.
    #[must_use = "iterate the retained search text"]
    pub fn search_texts(&self) -> impl Iterator<Item = &str> {
        self.contexts.iter().flat_map(RasterPromotionContext::search_texts)
    }

    /// Return semantic source text for promoted anchors in deterministic order.
    #[must_use = "iterate the retained semantic text"]
    pub fn semantic_texts(&self) -> impl Iterator<Item = &str> {
        self.contexts.iter().flat_map(RasterPromotionContext::semantic_texts)
    }

    /// Resolve copy-command text for one promoted source order.
    #[must_use]
    pub fn copy_text_for(&self, source_order: usize) -> Option<&str> {
        self.promoted_texts()
            .find(|text| text.source_order() == source_order)
            .map(RasterPromotionText::copy_text)
    }

    /// Resolve search-index text for one promoted source order.
    #[must_use]
    pub fn search_text_for(&self, source_order: usize) -> Option<&str> {
        self.promoted_texts()
            .find(|text| text.source_order() == source_order)
            .map(RasterPromotionText::search_text)
    }

    /// Resolve bounded source selections in canonical anchor order.
    ///
    /// Each source order may occur at most once.  This keeps one semantic
    /// publication per anchor even when a caller retries a command with
    /// repeated selections.
    ///
    /// # Errors
    ///
    /// Returns an error when the selection list or a selected range exceeds
    /// its bound, names an unavailable source, or repeats an anchor.
    pub fn resolve_selections(
        &self,
        selections: &[(usize, TextSelection)],
    ) -> Result<Vec<RasterPromotionSelection>, RasterPromotionError> {
        if selections.len() > MAX_RASTER_PROMOTION_TEXT {
            return Err(RasterPromotionError::limit("raster promotion selection limit exceeded"));
        }
        let mut selections = selections.to_vec();
        selections.sort_by_key(|(source_order, selection)| {
            (*source_order, selection.start(), selection.end())
        });
        let mut resolved = Vec::with_capacity(selections.len());
        let mut previous = None;
        for (source_order, selection) in selections {
            if previous == Some(source_order) {
                return Err(RasterPromotionError::invalid(
                    "raster promotion selections must publish each anchor once",
                ));
            }
            previous = Some(source_order);
            if let Some(text) =
                self.promoted_texts().find(|text| text.source_order() == source_order)
            {
                resolved.push(text.resolve_selection(selection)?);
                continue;
            }
            let Some(source) = self
                .fallbacks
                .iter()
                .find(|fallback| fallback.source_order == source_order)
                .and_then(|fallback| fallback.source.as_ref())
            else {
                return Err(RasterPromotionError::invalid(
                    "raster promotion selection references a missing semantic anchor",
                ));
            };
            resolved.push(resolve_source_selection(source_order, source, selection)?);
        }
        Ok(resolved)
    }

    /// Copy selected promoted or native-required anchors through semantic
    /// source text, never through the raster representation.
    ///
    /// Results are ordered by canonical source order and separated by one
    /// newline when more than one anchor contributes text.  The output is
    /// bounded by [`MAX_RASTER_PROMOTION_TEXT_BYTES`].
    ///
    /// # Errors
    ///
    /// Returns an error when a selection is invalid, an anchor is unavailable,
    /// or the resulting text exceeds its bound.
    pub fn copy_selection(
        &self,
        selections: &[(usize, TextSelection)],
    ) -> Result<String, RasterPromotionError> {
        let selections = self.resolve_selections(selections)?;
        let mut output = String::new();
        for selection in selections {
            let source = self
                .source_for(selection.source_order())
                .ok_or_else(|| RasterPromotionError::invalid("selected source disappeared"))?;
            let text = selected_copy_text(source, selection.source_range())?;
            if text.is_empty() {
                continue;
            }
            let separator = usize::from(!output.is_empty());
            let total = output
                .len()
                .checked_add(separator)
                .and_then(|length| length.checked_add(text.len()))
                .ok_or_else(|| RasterPromotionError::limit("raster promotion copy overflowed"))?;
            if total > MAX_RASTER_PROMOTION_TEXT_BYTES {
                return Err(RasterPromotionError::limit(
                    "raster promotion copy text limit exceeded",
                ));
            }
            if separator != 0 {
                output.push('\n');
            }
            output.push_str(text);
        }
        Ok(output)
    }

    /// Return literal search matches from promoted and native-required source
    /// channels in canonical source order.
    ///
    /// # Errors
    ///
    /// Returns an error when the query or match output exceeds its bound.
    pub fn search(
        &self,
        query: &str,
    ) -> Result<Vec<RasterPromotionSearchMatch>, RasterPromotionError> {
        if query.len() > crate::MAX_PAINT_TEXT_BYTES {
            return Err(RasterPromotionError::limit(
                "raster promotion search query exceeds the text bound",
            ));
        }
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut matches = Vec::new();
        for (source_order, source) in self.sources() {
            for (start, matched) in source.search().match_indices(query) {
                if matches.len() >= MAX_RASTER_PROMOTION_TEXT {
                    return Err(RasterPromotionError::limit(
                        "raster promotion search match limit exceeded",
                    ));
                }
                let end = start.saturating_add(matched.len());
                let (source_range, source_utf16_range) = if source.search() == source.semantic() {
                    let source_range = (start, end);
                    let utf16_start = source
                        .semantic_text()
                        .get(..start)
                        .map(|prefix| prefix.encode_utf16().count());
                    let utf16_length = source
                        .semantic_text()
                        .get(start..end)
                        .map(|value| value.encode_utf16().count());
                    let utf16_range =
                        utf16_start.zip(utf16_length).and_then(|(utf16_start, utf16_length)| {
                            utf16_start
                                .checked_add(utf16_length)
                                .map(|utf16_end| (utf16_start, utf16_end))
                        });
                    (Some(source_range), utf16_range)
                } else {
                    (None, None)
                };
                matches.push(RasterPromotionSearchMatch {
                    source_order,
                    search_range: (start, end),
                    source_range,
                    source_utf16_range,
                });
            }
        }
        Ok(matches)
    }

    fn source_for(&self, source_order: usize) -> Option<&NativeTextSource> {
        self.promoted_texts()
            .find(|text| text.source_order() == source_order)
            .map(RasterPromotionText::source)
            .or_else(|| {
                self.fallbacks
                    .iter()
                    .find(|fallback| fallback.source_order == source_order)
                    .and_then(|fallback| fallback.source.as_ref())
            })
    }

    fn sources(&self) -> Vec<(usize, &NativeTextSource)> {
        let mut sources = self
            .promoted_texts()
            .map(|text| (text.source_order(), text.source()))
            .chain(self.fallbacks.iter().filter_map(|fallback| {
                fallback.source.as_ref().map(|source| (fallback.source_order, source))
            }))
            .collect::<Vec<_>>();
        sources.sort_by_key(|(source_order, _)| *source_order);
        sources.dedup_by_key(|(source_order, _)| *source_order);
        sources
    }

    /// Return selected contexts as a compatibility alias for [`Self::promotions`].
    #[must_use]
    pub fn contexts(&self) -> &[RasterPromotionContext] {
        self.promotions()
    }

    /// Return blocked candidates in deterministic source order.
    #[must_use]
    pub fn fallbacks(&self) -> &[RasterPromotionFallback] {
        &self.fallbacks
    }

    /// Return the context selected by identity.
    #[must_use]
    pub fn context(&self, id: PaintContextId) -> Option<&RasterPromotionContext> {
        self.contexts
            .binary_search_by_key(&id, |context| context.context)
            .ok()
            .and_then(|index| self.contexts.get(index))
    }

    /// Return whether no candidate required promotion or fallback.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.contexts.is_empty() && self.fallbacks.is_empty()
    }

    /// Return whether every candidate was representable without promotion.
    #[must_use]
    pub fn is_representable(&self) -> bool {
        self.fallbacks.is_empty()
    }

    /// Return the number of selected contexts.
    #[must_use]
    pub fn len(&self) -> usize {
        self.contexts.len()
    }
}

/// Classification for promotion-planner failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RasterPromotionErrorKind {
    /// Paint input or retained metadata is inconsistent.
    InvalidInput,
    /// Paint order analysis could not be represented.
    PaintOrder,
    /// A bounded collection or work limit was exceeded.
    LimitExceeded,
}

/// Error returned when a promotion plan cannot be represented safely.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionError {
    kind: RasterPromotionErrorKind,
    message: String,
}

impl RasterPromotionError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: RasterPromotionErrorKind::InvalidInput, message: message.into() }
    }

    fn order(message: impl Into<String>) -> Self {
        Self { kind: RasterPromotionErrorKind::PaintOrder, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: RasterPromotionErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> RasterPromotionErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for RasterPromotionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RasterPromotionError {}

/// Explicit modal-context marker consumed by the promotion planner.
///
/// Generic isolated stacking contexts are not treated as modal. Callers mark
/// the analyzed context identities that carry modal semantics here.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RasterPromotionModalMarker {
    contexts: Vec<PaintContextId>,
}

impl RasterPromotionModalMarker {
    /// Construct a bounded marker from context identities.
    ///
    /// # Errors
    ///
    /// Returns a limit error when too many modal contexts are supplied.
    pub fn new<I>(input: I) -> Result<Self, RasterPromotionError>
    where
        I: IntoIterator<Item = PaintContextId>,
    {
        let mut contexts = Vec::new();
        for context in input {
            if contexts.len() >= MAX_RASTER_PROMOTION_CONTEXTS {
                return Err(RasterPromotionError::limit(
                    "raster promotion modal-context limit exceeded",
                ));
            }
            contexts.push(context);
        }
        contexts.sort_unstable();
        contexts.dedup();
        Ok(Self { contexts })
    }

    /// Return marked modal contexts in deterministic identity order.
    #[must_use]
    pub fn contexts(&self) -> &[PaintContextId] {
        &self.contexts
    }

    fn contains(&self, context: PaintContextId) -> bool {
        self.contexts.binary_search(&context).is_ok()
    }
}

#[derive(Clone, Copy)]
struct PlanBudget {
    limits: RasterPromotionLimits,
    contexts: usize,
    text: usize,
    text_bytes: usize,
    pixels: usize,
    bytes: usize,
    work: usize,
    comparisons: usize,
}

impl PlanBudget {
    const fn new(limits: RasterPromotionLimits) -> Self {
        Self {
            limits,
            contexts: 0,
            text: 0,
            text_bytes: 0,
            pixels: 0,
            bytes: 0,
            work: 0,
            comparisons: 0,
        }
    }

    fn work(&mut self, amount: usize) -> Result<(), RasterPromotionError> {
        self.work = self.work.checked_add(amount).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion work counter overflowed")
        })?;
        if self.work > self.limits.max_work {
            return Err(RasterPromotionError::limit("raster promotion work limit exceeded"));
        }
        Ok(())
    }

    fn comparison(&mut self) -> Result<(), RasterPromotionError> {
        self.comparisons = self.comparisons.checked_add(1).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion comparison counter overflowed")
        })?;
        if self.comparisons > self.limits.max_comparisons {
            return Err(RasterPromotionError::limit("raster promotion comparison limit exceeded"));
        }
        self.work(1)
    }

    fn text(&mut self, source: &NativeTextSource) -> Result<(), RasterPromotionError> {
        self.anchor()?;
        self.source_bytes(source)
    }

    fn anchor(&mut self) -> Result<(), RasterPromotionError> {
        self.text = self.text.checked_add(1).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion text counter overflowed")
        })?;
        if self.text > self.limits.max_text {
            return Err(RasterPromotionError::limit("raster promotion text limit exceeded"));
        }
        self.work(1)
    }

    fn source_bytes(&mut self, source: &NativeTextSource) -> Result<(), RasterPromotionError> {
        let bytes = [
            source.display_text.len(),
            source.semantic_text.len(),
            source.copy_text.len(),
            source.search_text.len(),
        ]
        .into_iter()
        .try_fold(0_usize, usize::checked_add)
        .and_then(|bytes| {
            source
                .source_ranges
                .len()
                .checked_mul(size_of::<crate::PaintTextRange>())
                .and_then(|ranges| bytes.checked_add(ranges))
        })
        .ok_or_else(|| RasterPromotionError::limit("raster promotion text bytes overflowed"))?;
        self.text_bytes = self
            .text_bytes
            .checked_add(bytes)
            .ok_or_else(|| RasterPromotionError::limit("raster promotion text bytes overflowed"))?;
        if self.text_bytes > self.limits.max_text_bytes {
            return Err(RasterPromotionError::limit("raster promotion text-byte limit exceeded"));
        }
        Ok(())
    }

    fn footprint(&mut self, bounds: PaintRect) -> Result<(), RasterPromotionError> {
        let pixels = usize::try_from(bounds.width)
            .ok()
            .and_then(|width| {
                usize::try_from(bounds.height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or_else(|| {
                RasterPromotionError::limit("raster promotion pixel count overflowed")
            })?;
        self.pixels = self.pixels.checked_add(pixels).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion pixel counter overflowed")
        })?;
        if self.pixels > self.limits.max_pixels {
            return Err(RasterPromotionError::limit("raster promotion pixel limit exceeded"));
        }
        let bytes = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion byte counter overflowed")
        })?;
        self.bytes = self.bytes.checked_add(bytes).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion byte counter overflowed")
        })?;
        if self.bytes > self.limits.max_bytes {
            return Err(RasterPromotionError::limit("raster promotion byte limit exceeded"));
        }
        self.work(1)
    }

    fn context(&mut self) -> Result<(), RasterPromotionError> {
        self.contexts = self.contexts.checked_add(1).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion context counter overflowed")
        })?;
        if self.contexts > self.limits.max_contexts {
            return Err(RasterPromotionError::limit("raster promotion context limit exceeded"));
        }
        self.work(1)
    }
}

/// Deterministic planner configured with one renderer-neutral profile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionPlanner {
    profile: RasterPromotionProfile,
    limits: RasterPromotionLimits,
}

impl RasterPromotionPlanner {
    /// Construct a planner with the conservative engine profile.
    #[must_use]
    pub fn new() -> Self {
        Self {
            profile: RasterPromotionProfile::conservative(),
            limits: RasterPromotionLimits::default(),
        }
    }

    /// Construct a planner for an explicit capability profile.
    #[must_use]
    pub fn for_profile(profile: RasterPromotionProfile) -> Self {
        Self { profile, limits: RasterPromotionLimits::default() }
    }

    /// Replace the profile.
    #[must_use]
    pub const fn with_profile(mut self, profile: RasterPromotionProfile) -> Self {
        self.profile = profile;
        self
    }

    /// Replace plan-wide work ceilings.
    #[must_use]
    pub const fn with_limits(mut self, limits: RasterPromotionLimits) -> Self {
        self.limits = limits;
        self
    }

    /// Return the configured profile.
    #[must_use]
    pub const fn profile(self) -> RasterPromotionProfile {
        self.profile
    }

    /// Return plan-wide work ceilings.
    #[must_use]
    pub const fn limits(self) -> RasterPromotionLimits {
        self.limits
    }

    /// Plan selective promotions for one validated paint list.
    ///
    /// The returned contexts are sorted by structural source order. A parent
    /// context subsumes any selected descendant so each unsupported relation
    /// is represented by the smallest required atomic group.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// bounded promotion work cannot be represented.
    pub fn plan(&self, paint: &PaintIR) -> Result<RasterPromotionPlan, RasterPromotionError> {
        self.plan_with_modal_marker(paint, &RasterPromotionModalMarker::default())
    }

    /// Plan selective promotions with explicit modal-context markers.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, the
    /// marker, or bounded promotion work cannot be represented.
    #[expect(clippy::too_many_lines, reason = "one pass keeps promotion decisions deterministic")]
    pub fn plan_with_modal_marker(
        &self,
        paint: &PaintIR,
        modal: &RasterPromotionModalMarker,
    ) -> Result<RasterPromotionPlan, RasterPromotionError> {
        self.limits.validate()?;
        paint.validate().map_err(paint_error)?;
        let order = paint.analyze_stacking().map_err(order_error)?;
        for context in modal.contexts() {
            if order.context(*context).is_none() {
                return Err(RasterPromotionError::invalid(
                    "raster promotion modal marker references a missing context",
                ));
            }
        }
        let mut budget = PlanBudget::new(self.limits);
        let analysis = PlannerAnalysis::new(paint, order, &mut budget)?;
        let protected = analysis.protected_constraints(&mut budget)?;
        let mut requests = Vec::new();
        let mut fallbacks = Vec::new();

        for entry in analysis.order.entries() {
            budget.work(1)?;
            let PaintNode::NativeTextAnchor(anchor) = entry.node else { continue };
            let (reasons, target) =
                analysis.text_requirement(*entry, self.profile, modal, &mut budget)?;
            if reasons.is_empty() {
                continue;
            }
            if anchor.policy.requires_native() {
                budget.anchor()?;
                if let Some(source) = &anchor.source {
                    budget.source_bytes(source)?;
                }
                fallbacks.push(RasterPromotionFallback {
                    context: target,
                    source_order: entry.source_order,
                    reason: RasterPromotionFallbackReason::NativeRequired,
                    source: anchor.source.clone(),
                });
                continue;
            }
            let Some(source) = anchor.source.clone() else {
                budget.anchor()?;
                fallbacks.push(RasterPromotionFallback {
                    context: target,
                    source_order: entry.source_order,
                    reason: RasterPromotionFallbackReason::MissingSource,
                    source: None,
                });
                continue;
            };
            budget.text(&source)?;
            requests.push(PromotionRequest {
                context: target,
                source_order: entry.source_order,
                reasons,
                texts: vec![RasterPromotionText {
                    source_order: entry.source_order,
                    resource: anchor.resource,
                    bounds: anchor.bounds,
                    baseline: anchor.baseline,
                    policy: anchor.policy,
                    source,
                }],
            });
        }

        let requests = coalesce_requests(&analysis.order, requests, &mut budget)?;
        let mut contexts = Vec::new();
        for request in requests {
            budget.work(1)?;
            let context = analysis.order.context(request.context).ok_or_else(|| {
                RasterPromotionError::order("promotion request references a missing context")
            })?;
            let bounds =
                analysis.context_bounds(request.context, &mut budget)?.ok_or_else(|| {
                    RasterPromotionError::invalid("promoted context has no visible paint bounds")
                })?;
            if analysis.has_protected_conflict(request.context, bounds, &protected, &mut budget)? {
                for text in &request.texts {
                    fallbacks.push(RasterPromotionFallback {
                        context: request.context,
                        source_order: text.source_order,
                        reason: RasterPromotionFallbackReason::ProtectedConstraint,
                        source: Some(text.source.clone()),
                    });
                }
                continue;
            }
            if !self.profile.raster.is_supported() {
                let reason = if self.profile.raster.is_unknown() {
                    RasterPromotionFallbackReason::UnknownProfile
                } else {
                    RasterPromotionFallbackReason::UnsupportedProfile
                };
                for text in &request.texts {
                    fallbacks.push(RasterPromotionFallback {
                        context: request.context,
                        source_order: text.source_order,
                        reason,
                        source: Some(text.source.clone()),
                    });
                }
                continue;
            }
            budget.footprint(bounds)?;
            budget.context()?;
            contexts.push(RasterPromotionContext {
                context: request.context,
                source_order: context.source_order(),
                kind: context.kind(),
                bounds,
                reasons: request.reasons,
                texts: request.texts,
                source_orders: analysis.context_source_orders(request.context, &mut budget)?,
            });
        }
        budget.work(fallbacks.len())?;
        fallbacks
            .sort_by_key(|fallback| (fallback.source_order, fallback.context, fallback.reason));
        if contexts.len() > MAX_RASTER_PROMOTION_CONTEXTS
            || fallbacks.len() > MAX_RASTER_PROMOTION_TEXT
        {
            return Err(RasterPromotionError::limit(
                "raster promotion plan exceeds its bounded context or text limit",
            ));
        }
        Ok(RasterPromotionPlan { contexts, fallbacks })
    }
}

impl Default for RasterPromotionPlanner {
    fn default() -> Self {
        Self::new()
    }
}

/// Short spelling for [`RasterPromotionPlan`].
pub type PromotionPlan = RasterPromotionPlan;
/// Short spelling for [`RasterPromotionPlanner`].
pub type PromotionPlanner = RasterPromotionPlanner;

/// Plan selective promotions using the conservative engine profile.
///
/// # Errors
///
/// Returns a bounded planning error when paint admission, stacking, or raster
/// bounded promotion work cannot be represented.
pub fn plan_raster_promotions(
    paint: &PaintIR,
) -> Result<RasterPromotionPlan, RasterPromotionError> {
    RasterPromotionPlanner::new().plan(paint)
}

/// Plan selective promotions using an explicit renderer-neutral profile.
///
/// # Errors
///
/// Returns a bounded planning error when paint admission, stacking, or raster
/// bounded promotion work cannot be represented.
pub fn plan_raster_promotions_with_profile(
    paint: &PaintIR,
    profile: RasterPromotionProfile,
) -> Result<RasterPromotionPlan, RasterPromotionError> {
    RasterPromotionPlanner::for_profile(profile).plan(paint)
}

/// Plan selective promotions using an explicit profile and modal marker.
///
/// # Errors
///
/// Returns a bounded planning error when paint admission, stacking, the
/// marker, or bounded promotion work cannot be represented.
pub fn plan_raster_promotions_with_modal_marker(
    paint: &PaintIR,
    profile: RasterPromotionProfile,
    modal: &RasterPromotionModalMarker,
) -> Result<RasterPromotionPlan, RasterPromotionError> {
    RasterPromotionPlanner::for_profile(profile).plan_with_modal_marker(paint, modal)
}

fn resolve_source_selection(
    source_order: usize,
    source: &NativeTextSource,
    selection: TextSelection,
) -> Result<RasterPromotionSelection, RasterPromotionError> {
    let (start, end) = (selection.start(), selection.end());
    if end > source.semantic_text().len()
        || !source.semantic_text().is_char_boundary(start)
        || !source.semantic_text().is_char_boundary(end)
    {
        return Err(RasterPromotionError::invalid(
            "raster promotion selection is outside semantic UTF-8 boundaries",
        ));
    }
    let semantic_prefix = source.semantic_text().get(..start).ok_or_else(|| {
        RasterPromotionError::invalid("raster promotion selection has an invalid source start")
    })?;
    let semantic_selection = source.semantic_text().get(start..end).ok_or_else(|| {
        RasterPromotionError::invalid("raster promotion selection has an invalid source end")
    })?;
    let source_utf16_start = semantic_prefix.encode_utf16().count();
    let source_utf16_end = source_utf16_start
        .checked_add(semantic_selection.encode_utf16().count())
        .ok_or_else(|| RasterPromotionError::limit("raster promotion UTF-16 range overflowed"))?;
    let display_range = display_range_for_source(source, start, end);
    Ok(RasterPromotionSelection {
        source_order,
        display_range,
        source_range: (start, end),
        source_utf16_range: (source_utf16_start, source_utf16_end),
    })
}

fn display_range_for_source(
    source: &NativeTextSource,
    source_start: usize,
    source_end: usize,
) -> Option<(usize, usize)> {
    if source.ranges().is_empty() {
        return (source.display_text() == source.semantic_text())
            .then_some((source_start, source_end));
    }
    let mut display_start: Option<usize> = None;
    let mut display_end: Option<usize> = None;
    for range in source.ranges() {
        if range.source_end <= source_start || range.source_start >= source_end {
            continue;
        }
        display_start =
            Some(display_start.map_or(range.display_start, |value| value.min(range.display_start)));
        display_end =
            Some(display_end.map_or(range.display_end, |value| value.max(range.display_end)));
    }
    display_start.zip(display_end)
}

fn selected_copy_text(
    source: &NativeTextSource,
    source_range: (usize, usize),
) -> Result<&str, RasterPromotionError> {
    let (start, end) = source_range;
    if start == 0 && end == source.semantic_text().len() {
        return Ok(source.copy());
    }
    source.semantic_text().get(start..end).ok_or_else(|| {
        RasterPromotionError::invalid("raster promotion copy selection is not valid UTF-8")
    })
}

#[derive(Clone, Debug)]
struct PromotionRequest {
    context: PaintContextId,
    source_order: usize,
    reasons: RasterPromotionMetadata,
    texts: Vec<RasterPromotionText>,
}

#[derive(Clone, Copy)]
struct ProtectedConstraint {
    context: PaintContextId,
    footprint: Footprint,
}

#[derive(Clone, Copy)]
struct InterleavingCandidate {
    context: PaintContextId,
    before: bool,
}

struct PlannerAnalysis<'a> {
    order: PaintOrder<'a>,
    facts: Vec<ContextFacts>,
    footprints: Vec<Footprint>,
    bounds: Vec<Option<PaintRect>>,
    entry_positions: Vec<Option<usize>>,
}

impl<'a> PlannerAnalysis<'a> {
    fn new(
        paint: &'a PaintIR,
        order: PaintOrder<'a>,
        budget: &mut PlanBudget,
    ) -> Result<Self, RasterPromotionError> {
        if order.contexts().len() > MAX_PAINT_CONTEXTS {
            return Err(RasterPromotionError::limit(
                "paint order contexts exceed promotion planner bound",
            ));
        }
        let mut node_count = 0_usize;
        for event in paint.events() {
            if event.is_enter() {
                budget.work(1)?;
                node_count = node_count.checked_add(1).ok_or_else(|| {
                    RasterPromotionError::limit("paint traversal node count overflowed")
                })?;
            }
        }
        if node_count != paint.node_count() {
            return Err(RasterPromotionError::invalid(
                "paint traversal did not cover every promotion planner node",
            ));
        }
        let mut entry_positions = vec![None; paint.node_count()];
        for (position, entry) in order.entries().iter().enumerate() {
            budget.work(1)?;
            if entry.source_order >= paint.node_count() {
                return Err(RasterPromotionError::invalid(
                    "paint order source order exceeds promotion planner bound",
                ));
            }
            entry_positions[entry.source_order] = Some(position);
        }
        let mut facts = vec![ContextFacts::default(); order.contexts().len()];
        for context in order.contexts() {
            budget.work(1)?;
            let mut value = ContextFacts::default();
            value.add(context, budget)?;
            facts[context.id().get()] = value;
        }
        let footprints = world_footprints(paint).map_err(cell_error)?;
        let mut bounds = vec![None; order.contexts().len()];
        for entry in order.entries() {
            budget.work(1)?;
            if let Some(value) =
                footprints.get(entry.source_order).copied().and_then(Footprint::bounds)
            {
                let slot = bounds.get_mut(entry.context.get()).ok_or_else(|| {
                    RasterPromotionError::order("paint entry references a missing context bound")
                })?;
                *slot = union_rect(*slot, Some(value));
            }
        }
        for context in order.contexts().iter().rev() {
            budget.work(1)?;
            let Some(parent) = context.parent() else { continue };
            let child = bounds.get(context.id().get()).copied().flatten();
            if child.is_some() {
                let slot = bounds.get_mut(parent.get()).ok_or_else(|| {
                    RasterPromotionError::order("paint context references a missing parent bound")
                })?;
                *slot = union_rect(*slot, child);
            }
        }
        Ok(Self { order, facts, footprints, bounds, entry_positions })
    }

    fn protected_constraints(
        &self,
        budget: &mut PlanBudget,
    ) -> Result<Vec<ProtectedConstraint>, RasterPromotionError> {
        let mut protected = Vec::new();
        for entry in self.order.entries() {
            budget.work(1)?;
            let PaintNode::NativeTextAnchor(anchor) = entry.node else { continue };
            if !anchor.policy.requires_native() && anchor.source.is_some() {
                continue;
            }
            if protected.len() >= MAX_RASTER_PROMOTION_TEXT {
                return Err(RasterPromotionError::limit(
                    "raster promotion protected-anchor limit exceeded",
                ));
            }
            protected.push(ProtectedConstraint {
                context: entry.context,
                footprint: self
                    .footprints
                    .get(entry.source_order)
                    .copied()
                    .unwrap_or(Footprint::Unknown),
            });
        }
        Ok(protected)
    }

    fn text_requirement(
        &self,
        entry: PaintOrderEntry<'a>,
        profile: RasterPromotionProfile,
        modal: &RasterPromotionModalMarker,
        budget: &mut PlanBudget,
    ) -> Result<(RasterPromotionMetadata, PaintContextId), RasterPromotionError> {
        if self
            .footprints
            .get(entry.source_order)
            .is_some_and(|footprint| matches!(footprint, Footprint::Empty))
        {
            return Ok((RasterPromotionMetadata::default(), entry.context));
        }
        let mut reasons = RasterPromotionMetadata::default();
        if let PaintNode::NativeTextAnchor(anchor) = entry.node {
            if let Some(explicit) = &anchor.promotion {
                for reason in explicit.reasons() {
                    reasons.add_reason(*reason).map_err(paint_error)?;
                }
            }
        }
        let direct_context = entry.context;
        let mut target = direct_context;
        let mut context = Some(direct_context);
        while let Some(id) = context {
            budget.work(1)?;
            let facts = self.facts.get(id.get()).ok_or_else(|| {
                RasterPromotionError::order("promotion text references missing context facts")
            })?;
            if facts.empty {
                return Ok((RasterPromotionMetadata::default(), direct_context));
            }
            if modal.contains(id) && !profile.modal.is_supported() {
                reasons
                    .add_reason(RasterPromotionReason::InterleavedStacking)
                    .map_err(paint_error)?;
                target = outermost_context(target, id, &self.order, budget)?;
            }
            if facts.has(FACT_OPACITY) && !profile.opacity.is_supported() {
                reasons.add_reason(RasterPromotionReason::Opacity).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order, budget)?;
            }
            if facts.has(FACT_TRANSFORM) && !profile.transform.is_supported() {
                reasons.add_reason(RasterPromotionReason::Transform).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order, budget)?;
            }
            if facts.has(FACT_CLIP) && !profile.clipping.is_supported() {
                reasons.add_reason(RasterPromotionReason::Clipping).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order, budget)?;
            }
            if facts.has(FACT_ROUNDED_CLIP) && !profile.rounded_clipping.is_supported() {
                reasons.add_reason(RasterPromotionReason::Clipping).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order, budget)?;
            }
            context = self.order.context(id).and_then(crate::PaintStackingContext::parent);
        }

        if !profile.interleaved_stacking.is_supported() {
            let candidates =
                self.interleaving_candidates(entry, profile.cell_background, budget)?;
            let before = candidates.iter().any(|candidate| candidate.before);
            let after = candidates.iter().any(|candidate| !candidate.before);
            if before && after {
                reasons
                    .add_reason(RasterPromotionReason::InterleavedStacking)
                    .map_err(paint_error)?;
                target = self.interleaving_context(entry.context, &candidates, budget)?;
            }
        }
        Ok((reasons, target))
    }

    fn interleaving_candidates(
        &self,
        entry: PaintOrderEntry<'a>,
        cell_background: RasterPromotionCapability,
        budget: &mut PlanBudget,
    ) -> Result<Vec<InterleavingCandidate>, RasterPromotionError> {
        let text_index = self.entry_positions.get(entry.source_order).copied().flatten();
        let Some(text_index) = text_index else { return Ok(Vec::new()) };
        let mut candidates = Vec::new();
        for (index, candidate) in self.order.entries().iter().enumerate() {
            budget.comparison()?;
            if !is_graphical(candidate.kind())
                || !self.may_overlap(entry.source_order, candidate.source_order)
            {
                continue;
            }
            if matches!(candidate.node, PaintNode::Image(_)) && cell_background.is_supported() {
                continue;
            }
            let before = match index.cmp(&text_index) {
                Ordering::Less => true,
                Ordering::Greater => false,
                Ordering::Equal => continue,
            };
            candidates.push(InterleavingCandidate { context: candidate.context, before });
        }
        Ok(candidates)
    }

    fn interleaving_context(
        &self,
        initial: PaintContextId,
        candidates: &[InterleavingCandidate],
        budget: &mut PlanBudget,
    ) -> Result<PaintContextId, RasterPromotionError> {
        let mut target = initial;
        for candidate in candidates {
            budget.work(1)?;
            target = common_context(&self.order, target, candidate.context, budget)?;
        }
        Ok(target)
    }

    fn context_bounds(
        &self,
        id: PaintContextId,
        budget: &mut PlanBudget,
    ) -> Result<Option<PaintRect>, RasterPromotionError> {
        budget.work(1)?;
        Ok(self.bounds.get(id.get()).copied().flatten())
    }

    fn context_source_orders(
        &self,
        id: PaintContextId,
        budget: &mut PlanBudget,
    ) -> Result<Vec<usize>, RasterPromotionError> {
        let mut orders = Vec::new();
        for entry in self.order.entries() {
            budget.work(1)?;
            if is_descendant(&self.order, id, entry.context, budget)? {
                orders.push(entry.source_order);
            }
        }
        orders.sort_unstable();
        Ok(orders)
    }

    fn has_protected_conflict(
        &self,
        context: PaintContextId,
        bounds: PaintRect,
        protected: &[ProtectedConstraint],
        budget: &mut PlanBudget,
    ) -> Result<bool, RasterPromotionError> {
        for constraint in protected {
            budget.comparison()?;
            if (is_descendant(&self.order, context, constraint.context, budget)?
                || is_descendant(&self.order, constraint.context, context, budget)?)
                && constraint.footprint.may_overlap(Footprint::Known(bounds))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn may_overlap(&self, left: usize, right: usize) -> bool {
        self.footprints
            .get(left)
            .copied()
            .unwrap_or(Footprint::Unknown)
            .may_overlap(self.footprints.get(right).copied().unwrap_or(Footprint::Unknown))
    }
}

const FACT_OPACITY: u8 = 1;
const FACT_TRANSFORM: u8 = 1 << 1;
const FACT_CLIP: u8 = 1 << 2;
const FACT_ROUNDED_CLIP: u8 = 1 << 3;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct ContextFacts {
    empty: bool,
    features: u8,
}

impl ContextFacts {
    const fn has(self, feature: u8) -> bool {
        self.features & feature != 0
    }
}

impl ContextFacts {
    fn add(
        &mut self,
        context: &crate::PaintStackingContext<'_>,
        budget: &mut PlanBudget,
    ) -> Result<(), RasterPromotionError> {
        if context.kind() == PaintStackingContextKind::Opacity && context.opacity() != u8::MAX {
            self.features |= FACT_OPACITY;
            if context.opacity() == 0 {
                self.empty = true;
            }
        }
        if context.kind() == PaintStackingContextKind::Transform
            && context.transform() != PaintTransform::identity()
        {
            self.features |= FACT_TRANSFORM;
        }
        if let Some(scope) = context.scope() {
            match scope {
                PaintStackingScope::Clip(_) => self.features |= FACT_CLIP,
                PaintStackingScope::ClipChain(chain) => {
                    budget.work(chain.len())?;
                    if chain.is_effectively_empty() {
                        self.empty = true;
                    } else if !chain.is_unbounded() {
                        self.features |= FACT_CLIP;
                        if chain.clips().iter().any(|entry| !axis_aligned(entry.transform())) {
                            self.features |= FACT_TRANSFORM;
                        }
                        if chain.clips().iter().any(|entry| {
                            matches!(
                                entry.shape(),
                                crate::PaintClipShape::RoundedRect { radius, .. } if radius != 0
                            )
                        }) {
                            self.features |= FACT_ROUNDED_CLIP;
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

fn union_rect(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let right_edge = i64::from(left.x)
                .checked_add(i64::from(left.width))?
                .max(i64::from(right.x).checked_add(i64::from(right.width))?);
            let bottom = i64::from(left.y)
                .checked_add(i64::from(left.height))?
                .max(i64::from(right.y).checked_add(i64::from(right.height))?);
            let x = i64::from(left.x).min(i64::from(right.x));
            let y = i64::from(left.y).min(i64::from(right.y));
            Some(PaintRect::new(
                i32::try_from(x).ok()?,
                i32::try_from(y).ok()?,
                u32::try_from(right_edge - x).ok()?,
                u32::try_from(bottom - y).ok()?,
            ))
        }
    }
}

fn is_descendant(
    order: &PaintOrder<'_>,
    ancestor: PaintContextId,
    mut current: PaintContextId,
    budget: &mut PlanBudget,
) -> Result<bool, RasterPromotionError> {
    loop {
        if current == ancestor {
            return Ok(true);
        }
        budget.work(1)?;
        let Some(context) = order.context(current) else { return Ok(false) };
        let Some(parent) = context.parent() else { return Ok(false) };
        current = parent;
    }
}

fn common_context(
    order: &PaintOrder<'_>,
    left: PaintContextId,
    right: PaintContextId,
    budget: &mut PlanBudget,
) -> Result<PaintContextId, RasterPromotionError> {
    let mut current = left;
    while !is_descendant(order, current, right, budget)? {
        budget.work(1)?;
        let Some(parent) = order.context(current).and_then(crate::PaintStackingContext::parent)
        else {
            return Ok(PaintContextId::new(0));
        };
        current = parent;
    }
    Ok(current)
}

fn outermost_context(
    current: PaintContextId,
    candidate: PaintContextId,
    order: &PaintOrder<'_>,
    budget: &mut PlanBudget,
) -> Result<PaintContextId, RasterPromotionError> {
    if is_descendant(order, candidate, current, budget)? { Ok(candidate) } else { Ok(current) }
}

fn coalesce_requests(
    order: &PaintOrder<'_>,
    requests: Vec<PromotionRequest>,
    budget: &mut PlanBudget,
) -> Result<Vec<PromotionRequest>, RasterPromotionError> {
    let mut by_context = BTreeMap::<PaintContextId, PromotionRequest>::new();
    for request in requests {
        budget.work(1)?;
        if let Some(existing) = by_context.get_mut(&request.context) {
            merge_request(existing, request)?;
        } else {
            by_context.insert(request.context, request);
        }
    }
    let requested = by_context.keys().copied().collect::<BTreeSet<_>>();
    let mut nearest = vec![None; order.contexts().len()];
    for context in order.contexts() {
        budget.work(1)?;
        nearest[context.id().get()] = if requested.contains(&context.id()) {
            Some(context.id())
        } else {
            context.parent().and_then(|parent| nearest.get(parent.get()).copied().flatten())
        };
    }
    let mut coalesced = BTreeMap::<PaintContextId, PromotionRequest>::new();
    for request in by_context.into_values() {
        budget.work(1)?;
        let target =
            nearest.get(request.context.get()).copied().flatten().unwrap_or(request.context);
        if let Some(existing) = coalesced.get_mut(&target) {
            let mut request = request;
            request.context = target;
            merge_request(existing, request)?;
        } else {
            coalesced.insert(target, PromotionRequest { context: target, ..request });
        }
    }
    for request in coalesced.values_mut() {
        budget.work(request.texts.len())?;
        request.texts.sort_by_key(|text| text.source_order);
    }
    Ok(coalesced.into_values().collect())
}

fn merge_request(
    existing: &mut PromotionRequest,
    request: PromotionRequest,
) -> Result<(), RasterPromotionError> {
    for reason in request.reasons.reasons() {
        existing.reasons.add_reason(*reason).map_err(paint_error)?;
    }
    if request.source_order < existing.source_order {
        existing.source_order = request.source_order;
    }
    existing.texts.extend(request.texts);
    Ok(())
}

#[expect(clippy::needless_pass_by_value, reason = "map_err supplies owned bounded error values")]
fn paint_error(error: PaintError) -> RasterPromotionError {
    let kind = match error.kind() {
        PaintErrorKind::LimitExceeded => RasterPromotionErrorKind::LimitExceeded,
        PaintErrorKind::InvalidInput
        | PaintErrorKind::InvalidGeometry
        | PaintErrorKind::InvalidResource
        | PaintErrorKind::ArithmeticOverflow => RasterPromotionErrorKind::InvalidInput,
    };
    RasterPromotionError { kind, message: error.message().to_owned() }
}

#[expect(clippy::needless_pass_by_value, reason = "maps the owned lowerer error from Result")]
fn cell_error(error: crate::cell_lowering::CellLoweringError) -> RasterPromotionError {
    let kind = match error.kind() {
        crate::cell_lowering::CellLoweringErrorKind::LimitExceeded => {
            RasterPromotionErrorKind::LimitExceeded
        }
        crate::cell_lowering::CellLoweringErrorKind::InvalidInput
        | crate::cell_lowering::CellLoweringErrorKind::PaintOrder
        | crate::cell_lowering::CellLoweringErrorKind::MissingResource => {
            RasterPromotionErrorKind::InvalidInput
        }
    };
    RasterPromotionError { kind, message: error.message().to_owned() }
}

#[expect(clippy::needless_pass_by_value, reason = "map_err supplies owned bounded error values")]
fn order_error(error: PaintOrderError) -> RasterPromotionError {
    let kind = match error.kind() {
        PaintOrderErrorKind::LimitExceeded => RasterPromotionErrorKind::LimitExceeded,
        PaintOrderErrorKind::Unsupported | PaintOrderErrorKind::ArithmeticOverflow => {
            RasterPromotionErrorKind::PaintOrder
        }
    };
    RasterPromotionError { kind, message: error.message().to_owned() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PaintNodeKind;

    fn text_resource(id: u64) -> PaintResourceRef {
        PaintResourceRef::native_text(id, 1)
            .unwrap_or_else(|_| PaintResourceRef::new(id).expect("resource"))
    }

    fn image_resource(id: u64) -> PaintResourceRef {
        PaintResourceRef::image(id, 1).expect("resource")
    }

    fn bounds() -> PaintRect {
        PaintRect::new(0, 0, 8, 4)
    }

    fn text(id: u64, bounds: PaintRect) -> PaintNode {
        PaintNode::native_text_with_source(
            text_resource(id),
            bounds,
            NativeTextSource::new("semantic").expect("source"),
        )
    }

    #[test]
    fn common_text_and_panels_stay_native() {
        let paint = PaintIR::from_nodes(vec![
            PaintNode::rect(bounds(), crate::PaintColor::rgb(1, 2, 3)),
            text(1, bounds()),
        ])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.is_empty());
        assert!(plan.is_representable());
    }

    #[test]
    fn opacity_selects_the_opacity_context_and_retains_source() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![text(2, bounds())],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let promotion = &plan.promotions()[0];
        assert_eq!(promotion.kind(), PaintStackingContextKind::Opacity);
        assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::Opacity]);
        assert_eq!(promotion.texts()[0].semantic_text(), "semantic");
        assert_eq!(promotion.bounds(), bounds());
        assert_eq!(promotion.source_orders(), &[1]);
    }

    #[test]
    fn promoted_text_copy_and_search_use_retained_unicode_source_metadata() {
        let source = NativeTextSource::from_parts(
            "x",
            "界😀",
            "界 copy",
            "界 search",
            [crate::PaintTextRange::new(0, 1, 0, "界".len()).expect("range")],
        )
        .expect("source");
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![PaintNode::native_text_with_source(text_resource(36), bounds(), source)],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let promoted = plan.promoted_texts().next().expect("promoted text");

        assert_eq!(promoted.source_text(), "界😀");
        assert_eq!(promoted.copy_text(), "界 copy");
        assert_eq!(promoted.search_text(), "界 search");
        assert_eq!(
            promoted.source_ranges(),
            &[crate::PaintTextRange::new(0, 1, 0, 3).expect("range")]
        );
        assert_eq!(promoted.source_utf16_range(0), Some((0, 1)));
        assert!(!promoted.supports_native_selection());
        assert!(promoted.requires_explicit_copy());
        assert_eq!(plan.copy_text_for(promoted.source_order()), Some("界 copy"));
        assert_eq!(plan.search_text_for(promoted.source_order()), Some("界 search"));
    }

    #[test]
    fn native_and_promoted_copy_routes_keep_source_order_without_duplicate_text() {
        let native = PaintNode::native_text_with_source(
            text_resource(37),
            bounds(),
            NativeTextSource::from_parts(
                "native display",
                "native semantic",
                "native copy",
                "native search",
                std::iter::empty(),
            )
            .expect("native source"),
        );
        let promoted = PaintNode::opacity_group(
            bounds(),
            128,
            vec![PaintNode::native_text_with_source(
                text_resource(38),
                bounds(),
                NativeTextSource::from_parts(
                    "raster display",
                    "raster semantic",
                    "raster copy",
                    "raster search",
                    std::iter::empty(),
                )
                .expect("promoted source"),
            )],
        );
        let paint = PaintIR::from_nodes(vec![native, promoted]).expect("paint");

        let sources = paint
            .native_text_sources()
            .map(|(source_order, source)| (source_order, source.copy(), source.search()))
            .collect::<Vec<_>>();
        assert_eq!(
            sources,
            [(0, "native copy", "native search"), (2, "raster copy", "raster search")]
        );

        let plan = plan_raster_promotions(&paint).expect("plan");
        assert_eq!(plan.copy_texts().collect::<Vec<_>>(), ["raster copy"]);
        assert_eq!(plan.search_texts().collect::<Vec<_>>(), ["raster search"]);
        assert_eq!(paint.copy_text_for(0), Some("native copy"));
        assert_eq!(paint.copy_text_for(2), Some("raster copy"));
        assert_eq!(paint.search_text_for(0), Some("native search"));
        assert_eq!(paint.search_text_for(2), Some("raster search"));
    }

    #[test]
    fn partial_clip_and_multiple_anchors_retain_all_copy_sources() {
        let first = PaintNode::native_text_with_source(
            text_resource(39),
            bounds(),
            NativeTextSource::new("first").expect("source"),
        );
        let second = PaintNode::native_text_with_source(
            text_resource(40),
            PaintRect::new(4, 0, 4, 4),
            NativeTextSource::new("second").expect("source"),
        );
        let paint = PaintIR::from_nodes(vec![PaintNode::clip(
            PaintRect::new(2, 0, 4, 4),
            vec![PaintNode::opacity_group(bounds(), 128, vec![first, second])],
        )])
        .expect("paint");

        let plan = plan_raster_promotions(&paint).expect("plan");
        let promotion = &plan.promotions()[0];
        assert_eq!(promotion.bounds(), PaintRect::new(2, 0, 4, 4));
        assert_eq!(promotion.copy_texts().collect::<Vec<_>>(), ["first", "second"]);
        assert_eq!(promotion.search_texts().collect::<Vec<_>>(), ["first", "second"]);
        assert_eq!(
            promotion.texts().iter().map(RasterPromotionText::source_order).collect::<Vec<_>>(),
            [2, 3]
        );
    }

    #[test]
    fn selection_resolves_source_utf8_utf16_and_display_ranges() {
        let source = NativeTextSource::from_parts(
            "x",
            "a界😀",
            "copy",
            "search",
            [crate::PaintTextRange::new(0, 1, 1, 4).expect("range")],
        )
        .expect("source");
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![PaintNode::native_text_with_source(text_resource(41), bounds(), source)],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let selection = TextSelection::new(1, 4).expect("selection");
        let resolved = plan
            .promoted_texts()
            .next()
            .expect("promoted text")
            .resolve_selection(selection)
            .expect("resolved selection");

        assert_eq!(resolved.source_range(), (1, 4));
        assert_eq!(resolved.source_utf16_range(), (1, 2));
        assert_eq!(resolved.display_range(), Some((0, 1)));
    }

    #[test]
    fn partial_and_multi_anchor_copy_use_semantic_source_once_in_source_order() {
        let first = PaintNode::native_text_with_source(
            text_resource(42),
            bounds(),
            NativeTextSource::from_parts("a😀b", "a😀b", "first copy", "a😀b", std::iter::empty())
                .expect("first source"),
        );
        let second = PaintNode::native_text_with_source(
            text_resource(43),
            bounds(),
            NativeTextSource::from_parts(
                "界",
                "界",
                "second copy",
                "界 second",
                std::iter::empty(),
            )
            .expect("second source"),
        );
        let paint =
            PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![first, second])])
                .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let selections = [
            (2, TextSelection::new(0, 3).expect("second selection")),
            (1, TextSelection::new(1, 5).expect("first selection")),
        ];
        let resolved = plan.resolve_selections(&selections).expect("selections");
        assert_eq!(
            resolved.iter().map(|selection| selection.source_order()).collect::<Vec<_>>(),
            [1, 2]
        );
        assert_eq!(plan.copy_selection(&selections).expect("copy"), "😀\nsecond copy");

        let duplicate = [
            (1, TextSelection::new(1, 5).expect("selection")),
            (1, TextSelection::new(1, 5).expect("selection")),
        ];
        assert_eq!(
            plan.resolve_selections(&duplicate)
                .expect_err("duplicate anchor must not publish twice")
                .kind(),
            RasterPromotionErrorKind::InvalidInput
        );
    }

    #[test]
    fn required_native_fallback_remains_copyable_without_duplicate_cell_text() {
        let required = PaintNode::native_text_with_source(
            text_resource(44),
            bounds(),
            NativeTextSource::new("required").expect("source"),
        )
        .with_native_text_policy(NativeTextPolicy::Required);
        let paint =
            PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![required])])
                .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.promotions().is_empty());
        let source_order = plan.fallbacks()[0].source_order();
        let selection = TextSelection::new(0, "required".len()).expect("selection");
        assert_eq!(plan.copy_selection(&[(source_order, selection)]).expect("copy"), "required");
        assert_eq!(plan.search("required").expect("search").len(), 1);

        let lowered = crate::cell_lowering::lower_paint(&paint).expect("cell lowering");
        assert_eq!(
            lowered
                .nodes()
                .iter()
                .filter(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
                .count(),
            1
        );
    }

    #[test]
    fn search_reports_unicode_source_and_utf16_ranges() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![PaintNode::native_text_with_source(
                text_resource(45),
                bounds(),
                NativeTextSource::new("a😀界").expect("source"),
            )],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let matches = plan.search("😀界").expect("search");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].search_range(), (1, 8));
        assert_eq!(matches[0].source_range(), Some((1, 8)));
        assert_eq!(matches[0].source_utf16_range(), Some((1, 4)));
    }

    #[test]
    fn nested_effects_choose_the_outermost_required_context_once() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![PaintNode::transform(
                bounds(),
                PaintTransform::translation(1, 0),
                vec![text(12, bounds())],
            )],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let promotions = plan.promotions();
        assert_eq!(promotions.len(), 1);
        assert_eq!(promotions[0].kind(), PaintStackingContextKind::Opacity);
        assert_eq!(promotions[0].texts().len(), 1);
        assert_eq!(
            promotions[0].reasons().reasons(),
            &[RasterPromotionReason::Transform, RasterPromotionReason::Opacity]
        );
    }

    #[test]
    fn interleaving_selects_the_smallest_common_context() {
        let paint = PaintIR::from_nodes(vec![
            PaintNode::image(image_resource(3), bounds()),
            text(4, bounds()),
            PaintNode::image(image_resource(5), bounds()),
        ])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let promotion = &plan.promotions()[0];
        assert_eq!(promotion.context(), PaintContextId::new(0));
        assert!(promotion.reasons().contains(RasterPromotionReason::InterleavedStacking));
        assert_eq!(promotion.source_orders(), &[0, 1, 2]);
    }

    #[test]
    fn decision_table_keeps_supported_effects_native() {
        let cases = [
            (
                PaintNode::opacity_group(bounds(), 128, vec![text(17, bounds())]),
                RasterPromotionProfile::supported(),
                false,
            ),
            (
                PaintNode::transform(
                    bounds(),
                    PaintTransform::translation(1, 0),
                    vec![text(18, bounds())],
                ),
                RasterPromotionProfile::conservative(),
                true,
            ),
            (
                PaintNode::opacity_group(bounds(), 128, vec![text(19, bounds())]),
                RasterPromotionProfile::conservative(),
                true,
            ),
        ];
        for (node, profile, promoted) in cases {
            let paint = PaintIR::from_nodes(vec![node]).expect("paint");
            let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
            assert_eq!(!plan.promotions().is_empty(), promoted);
        }
    }

    #[test]
    fn proven_cell_background_order_does_not_force_text_promotion() {
        let paint = PaintIR::from_nodes(vec![
            PaintNode::image(image_resource(20), bounds()),
            text(21, bounds()),
            PaintNode::image(image_resource(22), bounds()),
        ])
        .expect("paint");
        let profile = RasterPromotionProfile::conservative()
            .with_cell_background(RasterPromotionCapability::Supported);
        let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
        assert!(plan.is_empty());
    }

    #[test]
    fn plan_limits_reject_checked_pixel_byte_and_comparison_work() {
        let paint = PaintIR::from_nodes(vec![
            PaintNode::image(image_resource(29), bounds()),
            text(30, bounds()),
            PaintNode::image(image_resource(31), bounds()),
        ])
        .expect("paint");
        let pixel_limited = RasterPromotionPlanner::new().with_limits(RasterPromotionLimits {
            max_pixels: 1,
            ..RasterPromotionLimits::default()
        });
        assert_eq!(
            pixel_limited.plan(&paint).expect_err("pixels must be bounded").kind(),
            RasterPromotionErrorKind::LimitExceeded
        );

        let byte_limited = RasterPromotionPlanner::new().with_limits(RasterPromotionLimits {
            max_bytes: 4,
            ..RasterPromotionLimits::default()
        });
        assert_eq!(
            byte_limited.plan(&paint).expect_err("bytes must be bounded").kind(),
            RasterPromotionErrorKind::LimitExceeded
        );

        let comparison_limited = RasterPromotionPlanner::new().with_limits(RasterPromotionLimits {
            max_comparisons: 1,
            ..RasterPromotionLimits::default()
        });
        assert_eq!(
            comparison_limited.plan(&paint).expect_err("comparisons must be bounded").kind(),
            RasterPromotionErrorKind::LimitExceeded
        );
    }

    #[test]
    fn plan_limits_reject_source_bytes_and_analysis_work() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![text(32, bounds())],
        )])
        .expect("paint");
        let bytes_limited = RasterPromotionPlanner::new().with_limits(RasterPromotionLimits {
            max_text_bytes: 1,
            ..RasterPromotionLimits::default()
        });
        assert_eq!(
            bytes_limited.plan(&paint).expect_err("source bytes must be bounded").kind(),
            RasterPromotionErrorKind::LimitExceeded
        );

        let work_limited = RasterPromotionPlanner::new()
            .with_limits(RasterPromotionLimits { max_work: 1, ..RasterPromotionLimits::default() });
        assert_eq!(
            work_limited.plan(&paint).expect_err("analysis work must be bounded").kind(),
            RasterPromotionErrorKind::LimitExceeded
        );
    }

    #[test]
    fn one_context_retains_all_promoted_sources_in_source_order() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![text(13, PaintRect::new(0, 0, 2, 1)), text(14, PaintRect::new(2, 0, 2, 1))],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        let promotion = &plan.promotions()[0];
        assert_eq!(
            promotion.texts().iter().map(RasterPromotionText::resource).collect::<Vec<_>>(),
            [text_resource(13), text_resource(14),]
        );
    }

    #[test]
    fn required_native_text_is_not_promoted() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![text(6, bounds()).with_native_text_policy(NativeTextPolicy::Required)],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.promotions().is_empty());
        assert_eq!(plan.fallbacks()[0].reason(), RasterPromotionFallbackReason::NativeRequired);
    }

    #[test]
    fn required_text_protects_an_overlapping_allowed_promotion() {
        let required = text(25, bounds()).with_native_text_policy(NativeTextPolicy::Required);
        let allowed = text(26, bounds());
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![required, allowed],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.promotions().is_empty());
        assert!(plan.fallbacks().iter().any(
            |fallback| fallback.reason() == RasterPromotionFallbackReason::ProtectedConstraint
        ));
    }

    #[test]
    fn source_less_text_is_protected_before_an_overlapping_promotion() {
        let source_less = PaintNode::native_text_anchor(text_resource(27), bounds());
        let allowed = text(28, bounds());
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![source_less, allowed],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.promotions().is_empty());
        assert!(
            plan.fallbacks()
                .iter()
                .any(|fallback| fallback.reason() == RasterPromotionFallbackReason::MissingSource)
        );
        assert!(plan.fallbacks().iter().any(
            |fallback| fallback.reason() == RasterPromotionFallbackReason::ProtectedConstraint
        ));
    }

    #[test]
    fn protected_descendant_suppresses_an_ancestor_promotion() {
        let required = text(33, bounds())
            .with_native_text_policy(NativeTextPolicy::Required)
            .with_stacking(crate::StackingMetadata::isolated(1, 0));
        let allowed = text(34, bounds());
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![required, allowed],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.promotions().is_empty());
        assert!(plan.fallbacks().iter().any(
            |fallback| fallback.reason() == RasterPromotionFallbackReason::ProtectedConstraint
        ));
    }

    #[test]
    fn unsupported_profile_reports_fallback_without_promotion() {
        let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds(),
            128,
            vec![text(7, bounds())],
        )])
        .expect("paint");
        let plan =
            plan_raster_promotions_with_profile(&paint, RasterPromotionProfile::unsupported())
                .expect("plan");
        assert_eq!(plan.fallbacks()[0].reason(), RasterPromotionFallbackReason::UnsupportedProfile);
    }

    #[test]
    fn rounded_clip_can_remain_native_when_exact_support_is_proven() {
        let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
            .expect("clip");
        let paint =
            PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text(8, bounds())])])
                .expect("paint");
        let plan = plan_raster_promotions_with_profile(&paint, RasterPromotionProfile::supported())
            .expect("plan");
        assert!(plan.is_empty());
    }

    #[test]
    fn rounded_clip_without_mask_proof_promotes_allowed_text() {
        let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
            .expect("clip");
        let paint =
            PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text(23, bounds())])])
                .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert_eq!(plan.promotions().len(), 1);
        assert!(plan.promotions()[0].reasons().contains(RasterPromotionReason::Clipping));
    }

    #[test]
    fn rounded_clip_without_mask_proof_falls_back_for_required_text() {
        let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
            .expect("clip");
        let paint = PaintIR::from_nodes(vec![PaintNode::clip_chain(
            chain,
            vec![text(24, bounds()).with_native_text_policy(NativeTextPolicy::Required)],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.promotions().is_empty());
        assert_eq!(plan.fallbacks()[0].reason(), RasterPromotionFallbackReason::NativeRequired);
    }

    #[test]
    fn empty_world_visibility_skips_promotion_and_fallback() {
        let paint = PaintIR::from_nodes(vec![PaintNode::clip(
            PaintRect::new(20, 20, 1, 1),
            vec![PaintNode::opacity_group(bounds(), 128, vec![text(35, bounds())])],
        )])
        .expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert!(plan.is_empty());
    }

    #[test]
    fn unsupported_rounded_clip_promotes_only_its_clip_context() {
        let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
            .expect("clip");
        let paint =
            PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text(15, bounds())])])
                .expect("paint");
        let profile = RasterPromotionProfile::conservative()
            .with_rounded_clipping(RasterPromotionCapability::Unsupported);
        let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
        let promotion = &plan.promotions()[0];
        assert_eq!(promotion.kind(), PaintStackingContextKind::ClipChain);
        assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::Clipping]);
    }

    #[test]
    fn unsupported_modal_boundary_stays_atomic() {
        let modal_text = text(16, bounds()).with_stacking(crate::StackingMetadata::isolated(10, 0));
        let paint = PaintIR::from_nodes(vec![modal_text]).expect("paint");
        let profile = RasterPromotionProfile::conservative()
            .with_modal(RasterPromotionCapability::Unsupported);
        let context = paint.paint_order().expect("order").contexts()[1].id();
        let marker = RasterPromotionModalMarker::new([context]).expect("marker");
        assert!(
            plan_raster_promotions_with_profile(&paint, profile).expect("unmarked plan").is_empty()
        );
        let plan =
            plan_raster_promotions_with_modal_marker(&paint, profile, &marker).expect("plan");
        let promotion = &plan.promotions()[0];
        assert_eq!(promotion.kind(), PaintStackingContextKind::Explicit);
        assert!(promotion.reasons().contains(RasterPromotionReason::InterleavedStacking));
    }

    #[test]
    fn repeated_plans_are_deterministic() {
        let paint = PaintIR::from_nodes(vec![
            PaintNode::image(image_resource(9), bounds()),
            text(10, bounds()),
            PaintNode::image(image_resource(11), bounds()),
        ])
        .expect("paint");
        assert_eq!(
            plan_raster_promotions(&paint).expect("first"),
            plan_raster_promotions(&paint).expect("second")
        );
    }
}
