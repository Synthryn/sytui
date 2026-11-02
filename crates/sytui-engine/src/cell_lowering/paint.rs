use crate::style_ir::{CellOpacityFallback, StyleIR};
use crate::{
    CellSurface, CompositeClip, CrossPlaneLogicalVisibility, NativeTextPolicy, PaintColor, PaintIR,
    PaintNode, PaintNodeKind, PaintOrder, PaintOrderEntry, PaintTransform, RasterPromotionReason,
};

use super::geometry::{
    ClipTransformState, ContextFacts, Footprint, combine_alpha, resolve_visibility,
    world_footprints,
};
use super::model::{
    CellLoweredNode, CellLoweredOperation, CellLoweringError, CellLoweringResult, CellOmission,
    CellOmissionReason, CellTextFallback, MAX_CELL_LOWERING_NODES,
};
use super::text::protected_graphics;
use super::validation::{lower_style, paint_error, paint_order_error};

/// Lower a [`PaintIR`] without a style-associated fallback.
pub(crate) fn lower_paint(paint: &PaintIR) -> Result<CellLoweringResult, CellLoweringError> {
    lower(None, paint)
}

/// Lower one admitted style and paint list to explicit cell operations.
pub(crate) fn lower(
    style: Option<&StyleIR>,
    paint: &PaintIR,
) -> Result<CellLoweringResult, CellLoweringError> {
    let mut style_omissions = Vec::new();
    if let Some(style) = style {
        // `StylePaint::cell_fallback` intentionally collapses a rich shadow
        // to `None`; retain the reason here so no-shadow and omitted-shadow
        // remain distinguishable without widening `style_ir`.
        if style
            .paint()
            .shadow()
            .is_some_and(|shadow| shadow.blur_radius() != 0 || shadow.spread() != 0)
        {
            style_omissions.push(CellOmissionReason::BlurredShadow);
        }
    }
    let style_text_policy = style.map(StyleIR::text);
    let style = style.map(lower_style).transpose()?;
    paint.validate().map_err(|error| paint_error(&error))?;
    if paint.node_count() > MAX_CELL_LOWERING_NODES {
        return Err(CellLoweringError::limit(format!(
            "paint list has {} nodes; maximum cell lowering nodes is {}",
            paint.node_count(),
            MAX_CELL_LOWERING_NODES
        )));
    }
    let order = paint.analyze_stacking().map_err(|error| paint_order_error(&error))?;
    let footprints = world_footprints(paint)?;
    let analysis = CellOrderAnalysis::new(&order, paint.node_count(), footprints)?;
    let protected_graphics = protected_graphics(&order, style_text_policy, &analysis);
    let mut nodes = Vec::with_capacity(paint.node_count());
    let mut node_indexes = vec![None; paint.node_count()];
    let mut omissions = Vec::new();
    for event in paint.events() {
        if !event.is_enter() {
            continue;
        }
        let source_order = event.source_order();
        let node = event.node();
        let mut context = analysis.context_for(source_order)?;
        if let PaintNode::Custom(custom) = node {
            if let Some(clip) = custom.clip() {
                context.add_clip(clip, false)?;
            }
        }
        let entry = analysis.entry_for(source_order);
        let (visibility, mask) = resolve_visibility(node.bounds(), &context)?;
        let operation = if protected_graphics.get(source_order).copied().unwrap_or(false) {
            CellLoweredOperation::Omitted { reason: CellOmissionReason::ProtectedNativeText }
        } else {
            lower_node(node, entry, &context, &analysis, visibility, style_text_policy)?
        };
        let visible =
            visibility.is_visible() || mask.as_ref().is_some_and(|value| !value.is_empty());
        let index = nodes.len();
        if source_order >= node_indexes.len() {
            return Err(CellLoweringError::invalid(
                "paint traversal source order exceeds admitted node count",
            ));
        }
        node_indexes[source_order] = Some(index);
        if let CellLoweredOperation::Omitted { reason } = operation {
            omissions.push(CellOmission {
                source_order,
                kind: node.kind(),
                bounds: node.bounds(),
                reason,
            });
        }
        nodes.push(CellLoweredNode {
            kind: node.kind(),
            bounds: node.bounds(),
            source_order,
            stacking: node.stacking(),
            clip: visibility.clip_bounds().map(CompositeClip::from),
            visibility,
            mask,
            visible,
            operation,
        });
    }
    if nodes.len() != paint.node_count() {
        return Err(CellLoweringError::invalid(
            "paint traversal did not cover every admitted node",
        ));
    }
    let mut paint_order = Vec::with_capacity(order.len());
    for entry in order.entries() {
        let index =
            node_indexes.get(entry.source_order).copied().flatten().ok_or_else(|| {
                CellLoweringError::invalid("paint order references a missing node")
            })?;
        paint_order.push(index);
    }
    Ok(CellLoweringResult { style, style_omissions, nodes, paint_order, omissions })
}

#[expect(clippy::too_many_lines, reason = "one node-kind match keeps cell fallbacks exhaustive")]
fn lower_node(
    node: &PaintNode,
    entry: Option<PaintOrderEntry<'_>>,
    context: &ContextFacts,
    analysis: &CellOrderAnalysis<'_>,
    visibility: CrossPlaneLogicalVisibility,
    style_text_policy: Option<NativeTextPolicy>,
) -> Result<CellLoweredOperation, CellLoweringError> {
    match node {
        PaintNode::Custom(custom) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if context.transformed {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            if context.opacity != u8::MAX {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Opacity });
            }
            match custom.fallback() {
                Some(crate::CustomPaintFallback::Cell(fallback)) => {
                    Ok(CellLoweredOperation::CustomFallback { fallback: fallback.clone() })
                }
                Some(crate::CustomPaintFallback::Unsupported { .. }) | None => {
                    Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::CustomPaint })
                }
            }
        }
        PaintNode::NativeTextAnchor(anchor) => {
            if context.clip_transform == ClipTransformState::Unsupported {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            let mut promotion = anchor.promotion.clone().unwrap_or_default();
            if context.transformed && anchor.policy.allows_raster() {
                promotion
                    .add_reason(RasterPromotionReason::Transform)
                    .map_err(|error| paint_error(&error))?;
            }
            if context.opacity != u8::MAX && anchor.policy.allows_raster() {
                promotion
                    .add_reason(RasterPromotionReason::Opacity)
                    .map_err(|error| paint_error(&error))?;
            }
            if visibility.requires_mask() && anchor.policy.allows_raster() {
                promotion
                    .add_reason(RasterPromotionReason::Clipping)
                    .map_err(|error| paint_error(&error))?;
            }
            if entry.is_some_and(|value| analysis.is_interleaved(value))
                && anchor.policy.allows_raster()
            {
                promotion
                    .add_reason(RasterPromotionReason::InterleavedStacking)
                    .map_err(|error| paint_error(&error))?;
            }
            let promotion = (!promotion.is_empty()).then_some(promotion);
            let surface =
                CellSurface::new(anchor.resource, anchor.bounds).with_stacking(anchor.stacking);
            let policy = if style_text_policy.is_some_and(NativeTextPolicy::requires_native) {
                NativeTextPolicy::Required
            } else {
                anchor.policy
            };
            Ok(CellLoweredOperation::NativeText {
                surface,
                text: CellTextFallback {
                    baseline: anchor.baseline,
                    policy,
                    source: anchor.source.clone(),
                    promotion,
                },
            })
        }
        PaintNode::CellSurface(surface) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if context.transformed {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            if context.opacity != u8::MAX {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Opacity });
            }
            Ok(CellLoweredOperation::NativeCell { surface: surface.clone() })
        }
        PaintNode::Rect(rect) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if context.transformed {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            Ok(CellLoweredOperation::Solid {
                color: rect.fill,
                opacity: opacity_fallback(combine_alpha(rect.fill.alpha, context.opacity)),
                radius: None,
            })
        }
        PaintNode::RoundedRect(rect) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if rect.stroke != 0 {
                return Ok(CellLoweredOperation::Omitted {
                    reason: CellOmissionReason::RoundedStroke,
                });
            }
            if context.transformed {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            Ok(CellLoweredOperation::Solid {
                color: rect.fill,
                opacity: opacity_fallback(combine_alpha(rect.fill.alpha, context.opacity)),
                radius: Some(rect.radius),
            })
        }
        PaintNode::Gradient(gradient) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if context.transformed {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            let color = gradient.stops.first().map_or(PaintColor::default(), |stop| stop.color);
            Ok(CellLoweredOperation::GradientSolid {
                color,
                opacity: opacity_fallback(combine_alpha(color.alpha, context.opacity)),
            })
        }
        PaintNode::Shadow(shadow) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if context.transformed {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform });
            }
            if shadow.inset {
                return Ok(CellLoweredOperation::Omitted {
                    reason: CellOmissionReason::InsetShadow,
                });
            }
            if shadow.blur_radius != 0 || shadow.spread != 0 {
                return Ok(CellLoweredOperation::Omitted {
                    reason: CellOmissionReason::BlurredShadow,
                });
            }
            Ok(CellLoweredOperation::HardShadow {
                offset: shadow.offset,
                color: shadow.color,
                opacity: opacity_fallback(combine_alpha(shadow.color.alpha, context.opacity)),
            })
        }
        PaintNode::Image(_) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Image })
        }
        PaintNode::Clip(_) | PaintNode::ClipChain(_) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            Ok(CellLoweredOperation::Clip { rounded: visibility.requires_mask() })
        }
        PaintNode::Transform(transform) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if transform.transform == PaintTransform::identity() {
                Ok(CellLoweredOperation::Structural)
            } else {
                Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform })
            }
        }
        PaintNode::OpacityGroup(group) => {
            if context.empty_clip {
                return Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::EmptyClip });
            }
            if group.opacity == u8::MAX {
                Ok(CellLoweredOperation::Structural)
            } else {
                Ok(CellLoweredOperation::Omitted { reason: CellOmissionReason::Opacity })
            }
        }
    }
}

fn opacity_fallback(alpha: u8) -> CellOpacityFallback {
    if alpha == u8::MAX {
        CellOpacityFallback::Opaque
    } else {
        CellOpacityFallback::Preblend(alpha)
    }
}
pub(super) struct CellOrderAnalysis<'a> {
    order: &'a PaintOrder<'a>,
    contexts_by_source: Vec<Option<crate::PaintContextId>>,
    entries_by_source: Vec<Option<PaintOrderEntry<'a>>>,
    facts: Vec<ContextFacts>,
    graphics: Vec<bool>,
    footprints: Vec<Footprint>,
}

impl<'a> CellOrderAnalysis<'a> {
    fn new(
        order: &'a PaintOrder<'a>,
        node_count: usize,
        footprints: Vec<Footprint>,
    ) -> Result<Self, CellLoweringError> {
        if footprints.len() != node_count {
            return Err(CellLoweringError::invalid(
                "paint footprint traversal did not cover every admitted node",
            ));
        }
        let mut contexts_by_source = vec![None; node_count];
        for context in order.contexts() {
            if context.node().is_some() {
                register_context(&mut contexts_by_source, context.source_order(), context.id())?;
            }
        }
        let mut entries_by_source = vec![None; node_count];
        for entry in order.entries() {
            if entry.source_order >= node_count {
                return Err(CellLoweringError::invalid(
                    "paint order source order exceeds admitted node count",
                ));
            }
            contexts_by_source[entry.source_order] = Some(entry.context);
            entries_by_source[entry.source_order] = Some(*entry);
        }
        let mut facts = vec![
            ContextFacts { opacity: u8::MAX, ..ContextFacts::default() };
            order.contexts().len()
        ];
        for context in order.contexts() {
            let mut current = Some(context.id());
            let mut value = ContextFacts { opacity: u8::MAX, ..ContextFacts::default() };
            while let Some(id) = current {
                let context = order.context(id).ok_or_else(|| {
                    CellLoweringError::order("paint order references a missing context")
                })?;
                value = value.add_context(context)?;
                current = context.parent();
            }
            facts[context.id().get()] = value;
        }
        let mut graphics = vec![false; order.contexts().len()];
        for context in order.contexts().iter().rev() {
            let direct = context.nodes().any(|entry| is_graphical(entry.kind()));
            let child =
                context.child_contexts().any(|id| graphics.get(id.get()).copied().unwrap_or(false));
            graphics[context.id().get()] = direct || child;
        }
        Ok(Self { order, contexts_by_source, entries_by_source, facts, graphics, footprints })
    }

    fn context_for(&self, source_order: usize) -> Result<ContextFacts, CellLoweringError> {
        let id = self.contexts_by_source.get(source_order).copied().flatten().unwrap_or_default();
        self.facts
            .get(id.get())
            .cloned()
            .ok_or_else(|| CellLoweringError::order("paint node references a missing context fact"))
    }

    fn entry_for(&self, source_order: usize) -> Option<PaintOrderEntry<'a>> {
        self.entries_by_source.get(source_order).copied().flatten()
    }

    fn is_interleaved(&self, entry: PaintOrderEntry<'a>) -> bool {
        let mut context_id = entry.context;
        let mut child_key = entry.key();
        loop {
            let Some(context) = self.order.context(context_id) else { return false };
            let mut before = false;
            let mut after = false;
            for item in context.items() {
                let (graphical, item_key) = match item {
                    crate::PaintContextItem::Node(value) => (
                        is_graphical(value.kind())
                            && self.may_overlap(value.source_order, entry.source_order),
                        value.key(),
                    ),
                    crate::PaintContextItem::Context(value) => (
                        self.graphics.get(value.context.get()).copied().unwrap_or(false)
                            && self.context_overlaps(value.context, entry.source_order),
                        value.key,
                    ),
                };
                if !graphical {
                    continue;
                }
                match item_key.cmp(&child_key) {
                    std::cmp::Ordering::Less => before = true,
                    std::cmp::Ordering::Greater => after = true,
                    std::cmp::Ordering::Equal => {}
                }
            }
            if before && after {
                return true;
            }
            let Some(parent_id) = context.parent() else { return false };
            let Some(parent) = self.order.context(parent_id) else { return false };
            let Some(parent_item) = parent.items().iter().find_map(|item| match item {
                crate::PaintContextItem::Context(value) if value.context == context_id => {
                    Some(value.key)
                }
                _ => None,
            }) else {
                return false;
            };
            context_id = parent_id;
            child_key = parent_item;
        }
    }

    fn context_overlaps(&self, context_id: crate::PaintContextId, source_order: usize) -> bool {
        let Some(context) = self.order.context(context_id) else { return false };
        context.items().iter().any(|item| match item {
            crate::PaintContextItem::Node(value) => {
                is_graphical(value.kind()) && self.may_overlap(value.source_order, source_order)
            }
            crate::PaintContextItem::Context(value) => {
                self.graphics.get(value.context.get()).copied().unwrap_or(false)
                    && self.context_overlaps(value.context, source_order)
            }
        })
    }

    pub(super) fn may_overlap(&self, left_source_order: usize, right_source_order: usize) -> bool {
        let left = self.footprints.get(left_source_order).copied().unwrap_or(Footprint::Unknown);
        let right = self.footprints.get(right_source_order).copied().unwrap_or(Footprint::Unknown);
        left.may_overlap(right)
    }
}

fn register_context(
    contexts_by_source: &mut [Option<crate::PaintContextId>],
    source_order: usize,
    id: crate::PaintContextId,
) -> Result<(), CellLoweringError> {
    let slot = contexts_by_source.get_mut(source_order).ok_or_else(|| {
        CellLoweringError::invalid("paint context source order exceeds admitted node count")
    })?;
    if slot.is_some_and(|previous| previous != id) {
        return Err(CellLoweringError::order("paint source order maps to multiple contexts"));
    }
    *slot = Some(id);
    Ok(())
}

pub(crate) const fn is_graphical(kind: PaintNodeKind) -> bool {
    matches!(
        kind,
        PaintNodeKind::Rect
            | PaintNodeKind::RoundedRect
            | PaintNodeKind::Gradient
            | PaintNodeKind::Shadow
            | PaintNodeKind::Image
    )
}
