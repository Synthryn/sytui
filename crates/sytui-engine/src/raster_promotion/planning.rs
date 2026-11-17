//! Paint-order analysis and deterministic promotion planning.

use std::{
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet},
};

use super::{
    admission::{PlanBudget, RasterPromotionModalMarker},
    model::{
        MAX_RASTER_PROMOTION_CONTEXTS, MAX_RASTER_PROMOTION_TEXT, RasterPromotionCapability,
        RasterPromotionContext, RasterPromotionFallback, RasterPromotionFallbackReason,
        RasterPromotionLimits, RasterPromotionPlan, RasterPromotionProfile, RasterPromotionText,
    },
    validation::{
        RasterPromotionError, cell_error, common_context, is_descendant, order_error,
        outermost_context, paint_error, union_rect,
    },
};
use crate::cell_lowering::{Footprint, axis_aligned, is_graphical, world_footprints};
use crate::{
    MAX_PAINT_CONTEXTS, PaintContextId, PaintIR, PaintNode, PaintOrder, PaintOrderEntry, PaintRect,
    PaintStackingContextKind, PaintStackingScope, PaintTransform, RasterPromotionMetadata,
    RasterPromotionReason,
};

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
            if facts.has(FACT_ROUNDED_CLIP)
                && !profile.rounded_clipping.is_supported()
                && !self.arcs_spare(id, entry.node)
            {
                reasons.add_reason(RasterPromotionReason::Clipping).map_err(paint_error)?;
                // A text that is its own stacking context is clipped as its own
                // surface; any other takes the whole clip context with it.
                if !entry.node.stacking().context {
                    target = outermost_context(target, id, &self.order, budget)?;
                }
            }
            context = self.order.context(id).and_then(crate::PaintStackingContext::parent);
        }

        // Text promoted only for clipping is drawn into its clip surface, an
        // image that stacks among the other images by painter order. Only cell
        // text, or text of an effect group that must composite with its
        // neighbours, can interleave.
        let clip_surface = !reasons.is_empty()
            && reasons.reasons().iter().all(|reason| *reason == RasterPromotionReason::Clipping);
        if !clip_surface && !profile.interleaved_stacking.is_supported() {
            let candidates =
                self.interleaving_candidates(entry, profile.cell_background, budget)?;
            let before = candidates.iter().any(|candidate| candidate.before);
            let after = candidates.iter().any(|candidate| !candidate.before);
            if before && after {
                // Plain cell text needs a surface with the graphics under it only: a graphic
                // over it is an image of its own and stacks above that surface by painter
                // order, so it must not pull its context (for a dialog, the whole screen) in.
                // Text of an effect group composites with its neighbours on both sides.
                let plain = reasons.is_empty();
                reasons
                    .add_reason(RasterPromotionReason::InterleavedStacking)
                    .map_err(paint_error)?;
                let shared: Vec<_> = candidates
                    .iter()
                    .copied()
                    .filter(|candidate| candidate.before || !plain)
                    .collect();
                target = self.interleaving_context(entry.context, &shared, budget)?;
            }
        }
        Ok((reasons, target))
    }

    /// Whether every rounded clip of `context` cuts `node` only along its
    /// straight edges, which cells clip exactly.
    fn arcs_spare(&self, context: PaintContextId, node: &PaintNode) -> bool {
        let PaintNode::NativeTextAnchor(anchor) = node else { return false };
        let Some(PaintStackingScope::ClipChain(chain)) =
            self.order.context(context).and_then(crate::PaintStackingContext::scope)
        else {
            return false;
        };
        chain.clips().iter().all(|clip| match clip.shape() {
            crate::PaintClipShape::RoundedRect { bounds, radii } if !radii.is_zero() => {
                clip.transform() == crate::PaintTransform::identity()
                    && crate::paint::arcs_clear_of(bounds, radii, anchor.bounds)
            }
            _ => true,
        })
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
            if self.paints_cells(candidate, entry.node) {
                continue;
            }
            let before = match index.cmp(&text_index) {
                Ordering::Less => true,
                Ordering::Greater => false,
                Ordering::Equal => continue,
            };
            if !before && self.grazes(entry.source_order, candidate) {
                continue;
            }
            // A fill without arcs is a flat box a transform moved: an image of its own bounds
            // that cells cannot follow. Cell text shows above it in a shared surface as well,
            // and that surface would hand the box to cells whenever the terminal defers it.
            if !before
                && matches!(candidate.node, PaintNode::RoundedRect(rect) if rect.radii.is_zero())
            {
                continue;
            }
            candidates.push(InterleavingCandidate { context: candidate.context, before });
        }
        Ok(candidates)
    }

    /// Whether `candidate` is an opaque plain fill outside every opacity group.
    /// Cells paint it, and cells order themselves against cell text: only a
    /// graphic on the pixel plane can end up on the wrong side of the text.
    /// An opaque unstroked rounded fill whose arcs stay clear of the text box
    /// is the same fill for that text: cells paint all of it but the corners.
    fn paints_cells(&self, candidate: &PaintOrderEntry<'a>, text: &PaintNode) -> bool {
        let rounded = match candidate.node {
            PaintNode::Rect(rect) => rect.fill.alpha == u8::MAX,
            PaintNode::RoundedRect(rect) => {
                let PaintNode::NativeTextAnchor(anchor) = text else { return false };
                rect.fill.alpha == u8::MAX
                    && rect.stroke == 0
                    && crate::paint::arcs_clear_of(rect.bounds, rect.radii, anchor.bounds)
            }
            _ => return false,
        };
        if !rounded {
            return false;
        }
        let mut context = Some(candidate.context);
        while let Some(id) = context {
            let moved = self.facts.get(id.get()).is_some_and(|facts| {
                facts.has(FACT_OPACITY)
                    || (matches!(candidate.node, PaintNode::RoundedRect(_))
                        && facts.has(FACT_TRANSFORM))
            });
            if moved {
                return false;
            }
            context = self.order.context(id).and_then(crate::PaintStackingContext::parent);
        }
        true
    }

    /// Whether a later decoration only grazes the text box: the spread of a
    /// neighbour's focus ring or the edge of its shadow, thinner than a quarter
    /// of the box. Glyphs keep clear of the edge of their cells, so the text
    /// can stay cell text above it instead of pulling its whole context into
    /// pixels.
    fn grazes(&self, text: usize, candidate: &PaintOrderEntry<'a>) -> bool {
        let decoration = match candidate.node {
            PaintNode::Shadow(_) => true,
            PaintNode::RoundedRect(rect) => rect.stroke != 0,
            _ => false,
        };
        if !decoration {
            return false;
        }
        let bounds =
            |source: usize| self.footprints.get(source).copied().and_then(Footprint::bounds);
        let (Some(text), Some(other)) = (bounds(text), bounds(candidate.source_order)) else {
            return false;
        };
        let span = |start: i32, extent: u32, other_start: i32, other_extent: u32| {
            let end = i64::from(start) + i64::from(extent);
            let other_end = i64::from(other_start) + i64::from(other_extent);
            end.min(other_end) - i64::from(start.max(other_start))
        };
        let width = span(text.x, text.width, other.x, other.width);
        let height = span(text.y, text.height, other.y, other.height);
        let quarter = i64::from(text.height) / 4;
        width <= quarter || height <= quarter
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
                                crate::PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero()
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
    let mut outermost = vec![None; order.contexts().len()];
    for context in order.contexts() {
        budget.work(1)?;
        // The outermost requested context owns everything beneath it: a
        // nested promotion would draw the same paint a second time, above
        // siblings the ancestor's surface already orders correctly.
        outermost[context.id().get()] = match context
            .parent()
            .and_then(|parent| outermost.get(parent.get()).copied().flatten())
        {
            Some(outer) => Some(outer),
            None => requested.contains(&context.id()).then_some(context.id()),
        };
    }
    let mut coalesced = BTreeMap::<PaintContextId, PromotionRequest>::new();
    for request in by_context.into_values() {
        budget.work(1)?;
        let target =
            outermost.get(request.context.get()).copied().flatten().unwrap_or(request.context);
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
