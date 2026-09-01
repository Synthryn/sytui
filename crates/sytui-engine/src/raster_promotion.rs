//! Renderer-neutral, selective promotion of native text into raster groups.
//!
//! The planner decides *where* a graphics lowerer must preserve paint order;
//! it does not rasterize, choose a terminal protocol, or emit frame bytes.
//! Native panels and text stay native unless an admitted stacking context
//! makes that representation observably incorrect.

use std::{cmp::Ordering, fmt};

use crate::cell_lowering::{Footprint, axis_aligned, is_graphical, world_footprints};
use crate::{
    MAX_PAINT_CONTEXTS, MAX_PAINT_NODES, MAX_PAINT_PROMOTION_REASONS,
    MAX_RGBA_SURFACE_MEMORY_BYTES, NativeTextPolicy, NativeTextSource, PaintContextId, PaintError,
    PaintErrorKind, PaintIR, PaintNode, PaintOrder, PaintOrderEntry, PaintOrderError,
    PaintOrderErrorKind, PaintRect, PaintResourceRef, PaintStackingContextKind, PaintStackingScope,
    PaintTransform, RasterPromotionMetadata, RasterPromotionReason, RgbaSurfaceError,
    RgbaSurfaceLayout, RgbaSurfaceLimits,
};

/// Maximum promoted contexts retained by one plan.
pub const MAX_RASTER_PROMOTION_CONTEXTS: usize = MAX_PAINT_CONTEXTS;
/// Maximum promoted text anchors retained by one plan.
pub const MAX_RASTER_PROMOTION_TEXT: usize = MAX_PAINT_NODES;
/// Maximum reason entries retained by one promoted context.
pub const MAX_RASTER_PROMOTION_REASONS: usize = MAX_PAINT_PROMOTION_REASONS;
/// Maximum resident bytes described by one promoted context allocation.
pub const MAX_RASTER_PROMOTION_BYTES: usize = MAX_RGBA_SURFACE_MEMORY_BYTES;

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
/// whether a later lowerer may consume the bounded allocation in a promoted
/// context. No terminal identity or protocol value is accepted here.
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
    /// Whether rounded clipping remains exact in native cells.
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
    /// Rectangular and rounded cell clipping are retained where the engine
    /// already has exact visibility tokens. Group opacity, transforms, and
    /// interleaving require promotion; raster consumption is available to a
    /// graphics-capable lowerer.
    #[must_use]
    pub const fn conservative() -> Self {
        Self {
            raster: RasterPromotionCapability::Supported,
            opacity: RasterPromotionCapability::Unsupported,
            transform: RasterPromotionCapability::Unsupported,
            clipping: RasterPromotionCapability::Supported,
            rounded_clipping: RasterPromotionCapability::Supported,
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
        }
    }
}

impl fmt::Display for RasterPromotionFallbackReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code())
    }
}

/// A bounded, allocation-free description of one promoted context.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionAllocation {
    bounds: PaintRect,
    layout: RgbaSurfaceLayout,
}

impl RasterPromotionAllocation {
    /// Return absolute allocation bounds.
    #[must_use]
    pub const fn bounds(self) -> PaintRect {
        self.bounds
    }

    /// Return the checked pixel allocation layout.
    #[must_use]
    pub const fn layout(self) -> RgbaSurfaceLayout {
        self.layout
    }

    /// Return allocated RGBA bytes.
    #[must_use]
    pub const fn byte_len(self) -> usize {
        self.layout.byte_len()
    }

    /// Return resident bytes.
    #[must_use]
    pub const fn memory_bytes(self) -> usize {
        self.layout.memory_bytes()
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
}

/// One context selected for raster promotion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionContext {
    context: PaintContextId,
    source_order: usize,
    kind: PaintStackingContextKind,
    bounds: PaintRect,
    reasons: RasterPromotionMetadata,
    allocation: RasterPromotionAllocation,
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

    /// Return the checked bounded raster allocation, when available.
    #[must_use]
    pub const fn allocation(&self) -> RasterPromotionAllocation {
        self.allocation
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

    /// Return whether this context has a usable raster allocation.
    #[must_use]
    pub const fn is_promoted(&self) -> bool {
        true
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
        self.contexts.iter().find(|context| context.context == id)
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
    /// A bounded collection or allocation limit was exceeded.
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

/// Deterministic planner configured with one renderer-neutral profile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RasterPromotionPlanner {
    profile: RasterPromotionProfile,
    limits: RgbaSurfaceLimits,
}

impl RasterPromotionPlanner {
    /// Construct a planner with the conservative engine profile.
    #[must_use]
    pub fn new() -> Self {
        Self {
            profile: RasterPromotionProfile::conservative(),
            limits: RgbaSurfaceLimits::default(),
        }
    }

    /// Construct a planner for an explicit capability profile.
    #[must_use]
    pub fn for_profile(profile: RasterPromotionProfile) -> Self {
        Self { profile, limits: RgbaSurfaceLimits::default() }
    }

    /// Replace the profile.
    #[must_use]
    pub const fn with_profile(mut self, profile: RasterPromotionProfile) -> Self {
        self.profile = profile;
        self
    }

    /// Replace bounded raster allocation limits.
    #[must_use]
    pub const fn with_limits(mut self, limits: RgbaSurfaceLimits) -> Self {
        self.limits = limits;
        self
    }

    /// Return the configured profile.
    #[must_use]
    pub const fn profile(self) -> RasterPromotionProfile {
        self.profile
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
    /// raster allocation cannot be represented.
    #[expect(clippy::too_many_lines, reason = "one pass keeps promotion decisions deterministic")]
    pub fn plan(&self, paint: &PaintIR) -> Result<RasterPromotionPlan, RasterPromotionError> {
        paint.validate().map_err(paint_error)?;
        let order = paint.analyze_stacking().map_err(order_error)?;
        let analysis = PlannerAnalysis::new(paint, order)?;
        let mut requests = Vec::new();
        let mut fallbacks = Vec::new();

        for entry in analysis.order.entries() {
            let PaintNode::NativeTextAnchor(anchor) = entry.node else { continue };
            let (reasons, target) = analysis.text_requirement(*entry, self.profile)?;
            if reasons.is_empty() {
                continue;
            }
            if anchor.policy.requires_native() {
                fallbacks.push(RasterPromotionFallback {
                    context: target,
                    source_order: entry.source_order,
                    reason: RasterPromotionFallbackReason::NativeRequired,
                    source: anchor.source.clone(),
                });
                continue;
            }
            let Some(source) = anchor.source.clone() else {
                fallbacks.push(RasterPromotionFallback {
                    context: target,
                    source_order: entry.source_order,
                    reason: RasterPromotionFallbackReason::MissingSource,
                    source: None,
                });
                continue;
            };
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

        let requests = coalesce_requests(&analysis.order, requests)?;
        let mut contexts = Vec::new();
        for request in requests {
            let context = analysis.order.context(request.context).ok_or_else(|| {
                RasterPromotionError::order("promotion request references a missing context")
            })?;
            let bounds = analysis.context_bounds(request.context).ok_or_else(|| {
                RasterPromotionError::invalid("promoted context has no visible paint bounds")
            })?;
            let Some(allocation) = (match self.profile.raster {
                RasterPromotionCapability::Supported => {
                    let layout =
                        RgbaSurfaceLayout::with_limits(bounds.width, bounds.height, self.limits)
                            .map_err(|error| surface_error(error, bounds))?;
                    if layout.memory_bytes() > MAX_RASTER_PROMOTION_BYTES {
                        return Err(RasterPromotionError::limit(format!(
                            "promoted context {} allocation {} exceeds maximum {}",
                            request.context.get(),
                            layout.memory_bytes(),
                            MAX_RASTER_PROMOTION_BYTES
                        )));
                    }
                    Some(RasterPromotionAllocation { bounds, layout })
                }
                RasterPromotionCapability::Unsupported | RasterPromotionCapability::Unknown => None,
            }) else {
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
            };
            contexts.push(RasterPromotionContext {
                context: request.context,
                source_order: context.source_order(),
                kind: context.kind(),
                bounds,
                reasons: request.reasons,
                allocation,
                texts: request.texts,
                source_orders: analysis.context_source_orders(request.context),
            });
        }
        contexts.sort_by_key(|context| (context.source_order, context.context));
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
/// allocation cannot be represented.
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
/// allocation cannot be represented.
pub fn plan_raster_promotions_with_profile(
    paint: &PaintIR,
    profile: RasterPromotionProfile,
) -> Result<RasterPromotionPlan, RasterPromotionError> {
    RasterPromotionPlanner::for_profile(profile).plan(paint)
}

#[derive(Clone, Debug)]
struct PromotionRequest {
    context: PaintContextId,
    source_order: usize,
    reasons: RasterPromotionMetadata,
    texts: Vec<RasterPromotionText>,
}

struct PlannerAnalysis<'a> {
    order: PaintOrder<'a>,
    facts: Vec<ContextFacts>,
    footprints: Vec<Footprint>,
}

impl<'a> PlannerAnalysis<'a> {
    fn new(paint: &'a PaintIR, order: PaintOrder<'a>) -> Result<Self, RasterPromotionError> {
        if order.contexts().len() > MAX_PAINT_CONTEXTS {
            return Err(RasterPromotionError::limit(
                "paint order contexts exceed promotion planner bound",
            ));
        }
        let mut node_count = 0_usize;
        for event in paint.events() {
            if event.is_enter() {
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
        for entry in order.entries() {
            if entry.source_order >= paint.node_count() {
                return Err(RasterPromotionError::invalid(
                    "paint order source order exceeds promotion planner bound",
                ));
            }
        }
        let mut facts = vec![ContextFacts::default(); order.contexts().len()];
        for context in order.contexts() {
            let mut value = ContextFacts::default();
            value.add(context);
            facts[context.id().get()] = value;
        }
        let footprints = world_footprints(paint).map_err(cell_error)?;
        Ok(Self { order, facts, footprints })
    }

    fn text_requirement(
        &self,
        entry: PaintOrderEntry<'a>,
        profile: RasterPromotionProfile,
    ) -> Result<(RasterPromotionMetadata, PaintContextId), RasterPromotionError> {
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
            let facts = self.facts.get(id.get()).ok_or_else(|| {
                RasterPromotionError::order("promotion text references missing context facts")
            })?;
            if facts.empty {
                return Ok((RasterPromotionMetadata::default(), direct_context));
            }
            if self
                .order
                .context(id)
                .is_some_and(|value| value.kind() == PaintStackingContextKind::Explicit)
                && !profile.modal.is_supported()
            {
                reasons
                    .add_reason(RasterPromotionReason::InterleavedStacking)
                    .map_err(paint_error)?;
                target = outermost_context(target, id, &self.order);
            }
            if facts.has(FACT_OPACITY) && !profile.opacity.is_supported() {
                reasons.add_reason(RasterPromotionReason::Opacity).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order);
            }
            if facts.has(FACT_TRANSFORM) && !profile.transform.is_supported() {
                reasons.add_reason(RasterPromotionReason::Transform).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order);
            }
            if facts.has(FACT_CLIP) && !profile.clipping.is_supported() {
                reasons.add_reason(RasterPromotionReason::Clipping).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order);
            }
            if facts.has(FACT_ROUNDED_CLIP) && !profile.rounded_clipping.is_supported() {
                reasons.add_reason(RasterPromotionReason::Clipping).map_err(paint_error)?;
                target = outermost_context(target, id, &self.order);
            }
            context = self.order.context(id).and_then(crate::PaintStackingContext::parent);
        }

        if !profile.interleaved_stacking.is_supported()
            && self.is_interleaved(entry, profile.cell_background)
        {
            reasons.add_reason(RasterPromotionReason::InterleavedStacking).map_err(paint_error)?;
            target = self.interleaving_context(entry);
        }
        Ok((reasons, target))
    }

    fn is_interleaved(
        &self,
        entry: PaintOrderEntry<'a>,
        cell_background: RasterPromotionCapability,
    ) -> bool {
        let mut before = false;
        let mut after = false;
        let text_index = self
            .order
            .entries()
            .iter()
            .position(|candidate| candidate.source_order == entry.source_order);
        let Some(text_index) = text_index else { return false };
        for (index, candidate) in self.order.entries().iter().enumerate() {
            if !is_graphical(candidate.kind())
                || !self.may_overlap(entry.source_order, candidate.source_order)
            {
                continue;
            }
            if matches!(candidate.node, PaintNode::Image(_)) && cell_background.is_supported() {
                continue;
            }
            match index.cmp(&text_index) {
                Ordering::Less => before = true,
                Ordering::Greater => after = true,
                Ordering::Equal => {}
            }
            if before && after {
                return true;
            }
        }
        false
    }

    fn interleaving_context(&self, entry: PaintOrderEntry<'a>) -> PaintContextId {
        let Some(text_index) = self
            .order
            .entries()
            .iter()
            .position(|candidate| candidate.source_order == entry.source_order)
        else {
            return entry.context;
        };
        let mut target = entry.context;
        for (index, candidate) in self.order.entries().iter().enumerate() {
            if !is_graphical(candidate.kind())
                || !self.may_overlap(entry.source_order, candidate.source_order)
            {
                continue;
            }
            if index != text_index {
                target = common_context(&self.order, target, candidate.context);
            }
        }
        target
    }

    fn context_bounds(&self, id: PaintContextId) -> Option<PaintRect> {
        self.order
            .entries()
            .iter()
            .filter(|entry| is_descendant(&self.order, id, entry.context))
            .filter_map(|entry| self.footprints.get(entry.source_order).copied())
            .filter_map(Footprint::bounds)
            .fold(None, |current, bounds| union_rect(current, Some(bounds)))
    }

    fn context_source_orders(&self, id: PaintContextId) -> Vec<usize> {
        let mut orders = self
            .order
            .entries()
            .iter()
            .filter(|entry| is_descendant(&self.order, id, entry.context))
            .map(|entry| entry.source_order)
            .collect::<Vec<_>>();
        orders.sort_unstable();
        orders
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
    fn add(&mut self, context: &crate::PaintStackingContext<'_>) {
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
) -> bool {
    loop {
        if current == ancestor {
            return true;
        }
        let Some(context) = order.context(current) else { return false };
        let Some(parent) = context.parent() else { return false };
        current = parent;
    }
}

fn common_context(
    order: &PaintOrder<'_>,
    left: PaintContextId,
    right: PaintContextId,
) -> PaintContextId {
    let mut current = left;
    while !is_descendant(order, current, right) {
        let Some(parent) = order.context(current).and_then(crate::PaintStackingContext::parent)
        else {
            return PaintContextId::new(0);
        };
        current = parent;
    }
    current
}

fn outermost_context(
    current: PaintContextId,
    candidate: PaintContextId,
    order: &PaintOrder<'_>,
) -> PaintContextId {
    if is_descendant(order, candidate, current) { candidate } else { current }
}

fn coalesce_requests(
    order: &PaintOrder<'_>,
    mut requests: Vec<PromotionRequest>,
) -> Result<Vec<PromotionRequest>, RasterPromotionError> {
    requests.sort_by_key(|request| (request.context, request.source_order));
    let mut coalesced: Vec<PromotionRequest> = Vec::new();
    for request in requests {
        let existing = coalesced.iter_mut().find(|candidate| {
            candidate.context == request.context
                || is_descendant(order, candidate.context, request.context)
                || is_descendant(order, request.context, candidate.context)
        });
        let Some(existing) = existing else {
            coalesced.push(request);
            continue;
        };
        let target = if is_descendant(order, existing.context, request.context) {
            existing.context
        } else {
            request.context
        };
        existing.context = target;
        for reason in request.reasons.reasons() {
            existing.reasons.add_reason(*reason).map_err(paint_error)?;
        }
        if request.source_order < existing.source_order {
            existing.source_order = request.source_order;
        }
        existing.texts.extend(request.texts);
        existing.texts.sort_by_key(|text| text.source_order);
    }
    // Keep every anchor, not only the first one retained by the compact request.
    Ok(coalesced)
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

fn surface_error(error: RgbaSurfaceError, bounds: PaintRect) -> RasterPromotionError {
    RasterPromotionError::limit(format!(
        "promoted context allocation at ({},{}) {}x{} rejected: {error}",
        bounds.x, bounds.y, bounds.width, bounds.height
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(promotion.allocation().bounds(), bounds());
        assert_eq!(promotion.source_orders(), &[1]);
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
    fn unsupported_profile_reports_fallback_without_allocation() {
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
        let plan =
            plan_raster_promotions_with_profile(&paint, RasterPromotionProfile::conservative())
                .expect("plan");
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
        let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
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
