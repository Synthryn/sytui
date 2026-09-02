//! Cell-only lowering for the isolated style and paint proof of concept.
//!
//! This adapter records the exact cell-safe approximation for every admitted
//! paint node. It does not rasterize, rebuild layout, or encode terminal
//! output. Native surfaces can be handed to the existing compositor after a
//! caller binds their resource references to materialized [`TextFrame`]s.
#![expect(dead_code, reason = "the isolated POC is consumed by later engine tickets")]

use std::{collections::BTreeMap, fmt};

use crate::custom_paint::CustomPaintCellFallback;
use crate::style_ir::{CellFallback, CellOpacityFallback, StyleError, StyleErrorKind, StyleIR};
use crate::{
    CellSurface, CompositeClip, NativeTextPolicy, NativeTextSource, PaintColor, PaintError,
    PaintErrorKind, PaintIR, PaintNode, PaintNodeKind, PaintOrder, PaintOrderEntry,
    PaintOrderError, PaintOrderErrorKind, PaintPoint, PaintRect, PaintResourceRef,
    PaintStackingContextKind, PaintStackingScope, PaintSurface, PaintTransform,
    RasterPromotionMetadata, RasterPromotionReason, StackingMetadata, TextFrame, VisualLayer,
};
use crate::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask, CrossPlaneLogicalVisibility,
};

/// Maximum nodes retained by one cell lowering result.
pub(crate) const MAX_CELL_LOWERING_NODES: usize = crate::MAX_PAINT_NODES;

/// Classification for cell-lowering failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CellLoweringErrorKind {
    /// Input metadata or geometry is inconsistent.
    InvalidInput,
    /// The bounded cell representation cannot retain the requested data.
    LimitExceeded,
    /// Paint stacking analysis could not be represented.
    PaintOrder,
    /// A native resource was not bound to a materialized cell frame.
    MissingResource,
}

/// Error returned while lowering admitted style or paint data to cells.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CellLoweringError {
    kind: CellLoweringErrorKind,
    message: String,
}

impl CellLoweringError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::LimitExceeded, message: message.into() }
    }

    fn order(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::PaintOrder, message: message.into() }
    }

    fn missing(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::MissingResource, message: message.into() }
    }

    /// Return the stable failure classification.
    pub(crate) const fn kind(&self) -> CellLoweringErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    pub(crate) fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for CellLoweringError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for CellLoweringError {}

fn style_error(error: &StyleError) -> CellLoweringError {
    let kind = match error.kind() {
        StyleErrorKind::InvalidValue => CellLoweringErrorKind::InvalidInput,
        StyleErrorKind::LimitExceeded => CellLoweringErrorKind::LimitExceeded,
    };
    CellLoweringError { kind, message: error.message().to_owned() }
}

fn paint_error(error: &PaintError) -> CellLoweringError {
    let kind = match error.kind() {
        PaintErrorKind::LimitExceeded => CellLoweringErrorKind::LimitExceeded,
        PaintErrorKind::InvalidInput
        | PaintErrorKind::InvalidGeometry
        | PaintErrorKind::InvalidResource
        | PaintErrorKind::ArithmeticOverflow => CellLoweringErrorKind::InvalidInput,
    };
    CellLoweringError { kind, message: error.message().to_owned() }
}

fn paint_order_error(error: &PaintOrderError) -> CellLoweringError {
    let kind = match error.kind() {
        PaintOrderErrorKind::LimitExceeded => CellLoweringErrorKind::LimitExceeded,
        PaintOrderErrorKind::Unsupported | PaintOrderErrorKind::ArithmeticOverflow => {
            CellLoweringErrorKind::PaintOrder
        }
    };
    CellLoweringError { kind, message: error.message().to_owned() }
}

/// Stable reason for omitting a node from cell output.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum CellOmissionReason {
    /// No portable cell fallback was declared for a custom node.
    CustomPaint,
    /// Image pixels have no native cell representation.
    Image,
    /// A shadow with blur or spread cannot be represented as a hard cell edge.
    BlurredShadow,
    /// A non-identity transform cannot be applied to native cells.
    Transform,
    /// An opacity group cannot be composited against an unknown cell backdrop.
    Opacity,
    /// A structural clip has no visible intersection.
    EmptyClip,
    /// A graphical node above required native text is downgraded to cells.
    ProtectedNativeText,
}

impl CellOmissionReason {
    /// Return the stable inspector code for this reason.
    pub(crate) const fn code(self) -> &'static str {
        match self {
            Self::CustomPaint => "custom_paint",
            Self::Image => "image",
            Self::BlurredShadow => "blurred_shadow",
            Self::Transform => "transform",
            Self::Opacity => "opacity",
            Self::EmptyClip => "empty_clip",
            Self::ProtectedNativeText => "protected_native_text",
        }
    }
}

impl fmt::Display for CellOmissionReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code())
    }
}

/// Native text metadata retained by a cell fallback.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CellTextFallback {
    baseline: i32,
    policy: NativeTextPolicy,
    source: Option<NativeTextSource>,
    promotion: Option<RasterPromotionMetadata>,
}

impl CellTextFallback {
    /// Return the unchanged source baseline.
    pub(crate) const fn baseline(&self) -> i32 {
        self.baseline
    }

    /// Return the source anchor's native-text policy.
    pub(crate) const fn policy(&self) -> NativeTextPolicy {
        self.policy
    }

    /// Return semantic/source channels retained by the anchor.
    pub(crate) const fn source(&self) -> Option<&NativeTextSource> {
        self.source.as_ref()
    }

    /// Return reasons that would require raster promotion outside cell mode.
    pub(crate) const fn promotion(&self) -> Option<&RasterPromotionMetadata> {
        self.promotion.as_ref()
    }
}

/// Explicit operation emitted by the cell lowerer for one paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum CellLoweredOperation {
    /// Existing native cell content, passed through unchanged.
    NativeCell { surface: CellSurface },
    /// Native text content, including reasons it would be promoted by a
    /// graphics-capable lowerer. Cell mode intentionally keeps it native.
    NativeText { surface: CellSurface, text: CellTextFallback },
    /// Solid cell approximation for rectangles and rounded rectangles.
    Solid { color: PaintColor, opacity: CellOpacityFallback, radius: Option<u32> },
    /// Solid first-stop approximation for a gradient.
    GradientSolid { color: PaintColor, opacity: CellOpacityFallback },
    /// Zero-blur, zero-spread hard-shadow approximation.
    HardShadow { offset: PaintPoint, color: PaintColor, opacity: CellOpacityFallback },
    /// A typed extension-provided portable cell fallback.
    CustomFallback { fallback: CustomPaintCellFallback },
    /// Rectangular clip, or conservative outer bound of a rounded clip.
    Clip { rounded: bool },
    /// A context that does not change the cell interpretation.
    Structural,
    /// A bounded omission with a stable reason.
    Omitted { reason: CellOmissionReason },
}

/// One paint node after cell lowering.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CellLoweredNode {
    kind: PaintNodeKind,
    bounds: PaintRect,
    source_order: usize,
    stacking: StackingMetadata,
    clip: Option<CompositeClip>,
    visibility: CrossPlaneLogicalVisibility,
    mask: Option<CrossPlaneClipMask>,
    visible: bool,
    operation: CellLoweredOperation,
}

impl CellLoweredNode {
    /// Return the source node kind.
    pub(crate) const fn kind(&self) -> PaintNodeKind {
        self.kind
    }

    /// Return the unchanged source geometry.
    pub(crate) const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the canonical preorder position.
    pub(crate) const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the unchanged stacking metadata.
    pub(crate) const fn stacking(&self) -> StackingMetadata {
        self.stacking
    }

    /// Return the conservative cell clip, if one is inherited.
    pub(crate) const fn clip(&self) -> Option<CompositeClip> {
        self.clip
    }

    /// Return whether this node has visible cell geometry after clipping.
    pub(crate) const fn visible(&self) -> bool {
        self.visible
    }

    /// Return the retained visibility shared by the cell and graphics paths.
    pub(crate) const fn visibility(&self) -> CrossPlaneLogicalVisibility {
        self.visibility
    }

    /// Return the exact rounded mask, when this node needs one for cell output.
    pub(crate) const fn mask(&self) -> Option<&CrossPlaneClipMask> {
        self.mask.as_ref()
    }

    /// Return the explicit cell operation.
    pub(crate) const fn operation(&self) -> &CellLoweredOperation {
        &self.operation
    }

    /// Return whether this node contributes no cell output.
    pub(crate) const fn is_omitted(&self) -> bool {
        matches!(self.operation, CellLoweredOperation::Omitted { .. })
    }
}

/// One omitted paint node and its bounded deterministic reason.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CellOmission {
    source_order: usize,
    kind: PaintNodeKind,
    bounds: PaintRect,
    reason: CellOmissionReason,
}

impl CellOmission {
    /// Return the canonical preorder position.
    pub(crate) const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the omitted source node kind.
    pub(crate) const fn kind(self) -> PaintNodeKind {
        self.kind
    }

    /// Return the unchanged source geometry.
    pub(crate) const fn bounds(self) -> PaintRect {
        self.bounds
    }

    /// Return the stable omission reason.
    pub(crate) const fn reason(self) -> CellOmissionReason {
        self.reason
    }
}

/// Complete cell lowering output for one style and paint list.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CellLoweringResult {
    style: Option<CellFallback>,
    style_omissions: Vec<CellOmissionReason>,
    nodes: Vec<CellLoweredNode>,
    paint_order: Vec<usize>,
    omissions: Vec<CellOmission>,
}

impl CellLoweringResult {
    /// Return the style's complete cell fallback, if a style was supplied.
    pub(crate) const fn style(&self) -> Option<CellFallback> {
        self.style
    }

    /// Return style-level omissions that are not represented by
    /// [`CellFallback`], such as a blurred or spread shadow.
    pub(crate) fn style_omissions(&self) -> &[CellOmissionReason] {
        &self.style_omissions
    }

    /// Return all nodes in canonical source order, including structural nodes.
    pub(crate) fn nodes(&self) -> &[CellLoweredNode] {
        &self.nodes
    }

    /// Return paintable nodes in resolved stacking order.
    pub(crate) fn ordered_nodes(&self) -> impl Iterator<Item = &CellLoweredNode> {
        self.paint_order.iter().filter_map(|index| self.nodes.get(*index))
    }

    /// Return every node omitted from cell output.
    pub(crate) fn omissions(&self) -> &[CellOmission] {
        &self.omissions
    }

    /// Materialize native surfaces for the unchanged compositor path.
    ///
    /// The map is deliberately supplied by the caller: `PaintIR` owns stable
    /// resource references, while the current cell frame/resource owner owns
    /// materialized [`TextFrame`] values.
    pub(crate) fn native_surfaces(
        &self,
        frames: &BTreeMap<PaintResourceRef, TextFrame>,
    ) -> Result<Vec<PaintSurface>, CellLoweringError> {
        let mut surfaces = Vec::new();
        for (paint_order, node) in self.ordered_nodes().enumerate() {
            if !node.visible() && node.mask().is_none_or(CrossPlaneClipMask::is_empty) {
                continue;
            }
            let (CellLoweredOperation::NativeCell { surface }
            | CellLoweredOperation::NativeText { surface, .. }) = node.operation()
            else {
                continue;
            };
            let frame = frames.get(&surface.resource).ok_or_else(|| {
                CellLoweringError::missing(format!(
                    "cell resource {} generation {} has no materialized frame",
                    surface.resource.get(),
                    surface.resource.generation()
                ))
            })?;
            let paint_order = u64::try_from(paint_order).map_err(|_| {
                CellLoweringError::limit("cell paint order exceeds the surface order bound")
            })?;
            let Some(visible) = node.visibility().visible_bounds() else { continue };
            let output = PaintSurface::new(frame.clone(), VisualLayer::Content, paint_order)
                .with_origin(node.bounds().x, node.bounds().y)
                .with_logical_visibility_and_mask(node.visibility(), node.mask().cloned());
            debug_assert_eq!(
                output.clip(),
                Some(CompositeClip::new(visible.x, visible.y, visible.width, visible.height))
            );
            surfaces.push(output);
        }
        Ok(surfaces)
    }
}

/// Lower a validated [`StyleIR`] to its complete explicit cell fallback.
pub(crate) fn lower_style(style: &StyleIR) -> Result<CellFallback, CellLoweringError> {
    let fallback = style.cell_fallback();
    fallback.validate().map_err(|error| style_error(&error))?;
    Ok(fallback)
}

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

fn combine_alpha(color: u8, context: u8) -> u8 {
    let value = u16::from(color).saturating_mul(u16::from(context)).saturating_add(127) / 255;
    u8::try_from(value).unwrap_or(u8::MAX)
}

fn cross_plane_error(error: &CrossPlaneClipError) -> CellLoweringError {
    match error.kind() {
        CrossPlaneClipErrorKind::LimitExceeded => CellLoweringError::limit(error.message()),
        CrossPlaneClipErrorKind::InvalidInput
        | CrossPlaneClipErrorKind::InvalidGeometry
        | CrossPlaneClipErrorKind::UnsupportedShape
        | CrossPlaneClipErrorKind::UnsupportedTransform
        | CrossPlaneClipErrorKind::ArithmeticOverflow => {
            CellLoweringError::invalid(error.message())
        }
    }
}

fn resolve_visibility(
    bounds: PaintRect,
    context: &ContextFacts,
) -> Result<(CrossPlaneLogicalVisibility, Option<CrossPlaneClipMask>), CellLoweringError> {
    let clip = context.clip.map(|rect| crate::LayoutRect {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
    });
    if context.empty_clip {
        return crate::cross_plane_clip::resolve_logical_visibility(
            crate::LayoutRect {
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
            },
            clip,
            true,
        )
        .map(|visibility| (visibility, None))
        .map_err(|error| cross_plane_error(&error));
    }
    let Some(rounded_chain) = context.rounded_chain.as_ref() else {
        return crate::cross_plane_clip::resolve_logical_visibility(
            crate::LayoutRect {
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
            },
            clip,
            false,
        )
        .map(|visibility| (visibility, None))
        .map_err(|error| cross_plane_error(&error));
    };
    let rounded_chain = if let Some(clip) = clip {
        rounded_chain
            .with_root_rect(crate::PaintRect::new(clip.x, clip.y, clip.width, clip.height))
            .map_err(|error| cross_plane_error(&error))?
    } else {
        rounded_chain.clone()
    };
    let resolved =
        rounded_chain.resolve_with_mask(bounds).map_err(|error| cross_plane_error(&error))?;
    Ok((resolved.logical_visibility(), resolved.mask().cloned()))
}

/// Mark graphical nodes that would paint above an overlapping required text
/// span. The cell path keeps the required text native and downgrades only the
/// conflicting graphics instead of silently promoting the protected span.
fn protected_graphics(
    order: &PaintOrder<'_>,
    style_text_policy: Option<NativeTextPolicy>,
    analysis: &CellOrderAnalysis<'_>,
) -> Vec<bool> {
    let entries = order.entries();
    let max_source_order = entries.iter().map(|entry| entry.source_order).max().unwrap_or(0);
    let mut protected = vec![false; max_source_order.saturating_add(1)];
    for (text_index, text) in entries.iter().enumerate() {
        let PaintNode::NativeTextAnchor(anchor) = text.node else { continue };
        if !anchor.policy.requires_native()
            && !style_text_policy.is_some_and(NativeTextPolicy::requires_native)
        {
            continue;
        }
        for graphic in entries.iter().skip(text_index.saturating_add(1)) {
            if !is_graphical(graphic.kind()) {
                continue;
            }
            let overlaps = analysis.may_overlap(text.source_order, graphic.source_order);
            if overlaps {
                if let Some(slot) = protected.get_mut(graphic.source_order) {
                    *slot = true;
                }
            }
        }
    }
    protected
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
struct ContextFacts {
    clip: Option<PaintRect>,
    empty_clip: bool,
    rounded_clip: bool,
    rounded_chain: Option<crate::CrossPlaneClipChain>,
    clip_transform: ClipTransformState,
    transformed: bool,
    opacity: u8,
}

impl ContextFacts {
    fn add_context(
        mut self,
        context: &crate::PaintStackingContext<'_>,
    ) -> Result<Self, CellLoweringError> {
        match context.kind() {
            PaintStackingContextKind::Transform
                if context.transform() != PaintTransform::identity() =>
            {
                self.transformed = true;
            }
            PaintStackingContextKind::Opacity if context.opacity() != u8::MAX => {
                self.opacity = combine_alpha(self.opacity, context.opacity());
            }
            _ => {}
        }
        if let Some(scope) = context.scope() {
            match scope {
                PaintStackingScope::Clip(rect) => self.add_clip(rect, false)?,
                PaintStackingScope::ClipChain(chain) => {
                    if chain.is_effectively_empty() {
                        self.empty_clip = true;
                    } else if let Some(bounds) = chain.effective_bounds() {
                        if chain.clips().iter().any(|clip| {
                            let transform = clip.transform();
                            transform.m12 != 0 || transform.m21 != 0
                        }) {
                            self.clip_transform = ClipTransformState::Unsupported;
                        }
                        let rounded = chain.clips().iter().any(|clip| {
                            matches!(
                                clip.shape(),
                                crate::PaintClipShape::RoundedRect { radius, .. } if radius != 0
                            )
                        });
                        self.add_clip(bounds, rounded)?;
                        if rounded {
                            for clip in chain.clips().iter().copied().filter(|clip| {
                                matches!(
                                    clip.shape(),
                                    crate::PaintClipShape::RoundedRect { radius, .. } if radius != 0
                                )
                            }) {
                                let rounded_chain = self.rounded_chain.take().unwrap_or_default();
                                self.rounded_chain = Some(
                                    rounded_chain
                                        .with_paint_clip(clip)
                                        .map_err(|error| cross_plane_error(&error))?,
                                );
                            }
                        }
                    }
                }
            }
        }
        Ok(self)
    }

    fn add_clip(&mut self, clip: PaintRect, rounded: bool) -> Result<(), CellLoweringError> {
        self.rounded_clip |= rounded;
        self.clip = match self.clip {
            None => Some(clip),
            Some(previous) => crate::cross_plane_clip::intersect_paint_rects(previous, clip)
                .map_err(|error| cross_plane_error(&error))?,
        };
        if self.clip.is_none() {
            self.empty_clip = true;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum ClipTransformState {
    #[default]
    AxisAligned,
    Unsupported,
}

/// A conservative world-space footprint used for cell/native interleaving.
///
/// `Uncertain` retains an outer bound when one is available. Disjoint outer
/// bounds are enough to prove that two entries cannot overlap; otherwise the
/// cell path promotes conservatively instead of guessing through a mask or
/// unsupported transform.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Footprint {
    Empty,
    Known(PaintRect),
    Uncertain(Option<PaintRect>),
    Unknown,
}

impl Footprint {
    pub(crate) fn bounds(self) -> Option<PaintRect> {
        match self {
            Self::Known(bounds) | Self::Uncertain(Some(bounds)) => Some(bounds),
            Self::Empty | Self::Uncertain(None) | Self::Unknown => None,
        }
    }

    pub(crate) fn may_overlap(self, other: Self) -> bool {
        match (self, other) {
            (Self::Empty, _) | (_, Self::Empty) => false,
            (
                Self::Known(left) | Self::Uncertain(Some(left)),
                Self::Known(right) | Self::Uncertain(Some(right)),
            ) => paint_rects_overlap(left, right),
            (Self::Uncertain(None) | Self::Unknown, _)
            | (_, Self::Uncertain(None) | Self::Unknown) => true,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct WorldFootprintContext {
    transform: Option<PaintTransform>,
    clip: Option<PaintRect>,
    empty: bool,
    uncertain: bool,
}

pub(crate) fn world_footprints(paint: &PaintIR) -> Result<Vec<Footprint>, CellLoweringError> {
    let mut footprints = vec![Footprint::Unknown; paint.node_count()];
    let mut source_order = 0;
    let context = WorldFootprintContext {
        transform: Some(PaintTransform::identity()),
        ..WorldFootprintContext::default()
    };
    for node in paint.nodes() {
        collect_world_footprints(node, context, &mut source_order, &mut footprints)?;
    }
    if source_order != paint.node_count() {
        return Err(CellLoweringError::invalid(
            "paint footprint traversal did not cover every admitted node",
        ));
    }
    Ok(footprints)
}

fn collect_world_footprints(
    node: &PaintNode,
    context: WorldFootprintContext,
    source_order: &mut usize,
    footprints: &mut [Footprint],
) -> Result<(), CellLoweringError> {
    let current = *source_order;
    *source_order = (*source_order).saturating_add(1);
    if current >= footprints.len() {
        return Err(CellLoweringError::invalid(
            "paint footprint source order exceeds admitted node count",
        ));
    }
    if is_paintable_node(node) {
        footprints[current] = world_footprint(node, context);
    }
    let child_context = child_footprint_context(node, context);
    for child in node.children() {
        collect_world_footprints(child, child_context, source_order, footprints)?;
    }
    Ok(())
}

fn world_footprint(node: &PaintNode, context: WorldFootprintContext) -> Footprint {
    if context.empty {
        return Footprint::Empty;
    }
    let Some((bounds, node_uncertain)) = local_footprint(node) else {
        return Footprint::Empty;
    };
    let Some(transform) = context.transform else {
        return Footprint::Uncertain(None);
    };
    let Some(bounds) = transform_rect_bounds(bounds, transform) else {
        return Footprint::Empty;
    };
    let local_clip = match node {
        PaintNode::Custom(custom) => {
            custom.clip().and_then(|clip| transform_rect_bounds(clip, transform))
        }
        _ => None,
    };
    let Some(bounds) = intersect_optional(Some(bounds), local_clip) else {
        return Footprint::Empty;
    };
    let Some(bounds) = intersect_optional(Some(bounds), context.clip) else {
        return Footprint::Empty;
    };
    if context.uncertain || node_uncertain {
        Footprint::Uncertain(Some(bounds))
    } else {
        Footprint::Known(bounds)
    }
}

fn local_footprint(node: &PaintNode) -> Option<(PaintRect, bool)> {
    match node {
        PaintNode::Custom(custom) => {
            Some((custom.bounds(), custom.fallback().is_none_or(|fallback| !fallback.is_cell())))
        }
        PaintNode::NativeTextAnchor(anchor) => Some((anchor.bounds, false)),
        PaintNode::CellSurface(surface) => Some((surface.bounds, false)),
        PaintNode::Rect(rect) => (rect.fill.alpha != 0).then_some((rect.bounds, false)),
        PaintNode::RoundedRect(rect) => {
            (rect.fill.alpha != 0).then_some((rect.bounds, rect.radius != 0))
        }
        PaintNode::Gradient(gradient) => gradient
            .stops
            .iter()
            .any(|stop| stop.color.alpha != 0)
            .then_some((gradient.bounds, false)),
        PaintNode::Shadow(shadow) => {
            if shadow.color.alpha == 0 {
                return None;
            }
            shadow_bounds(shadow.bounds, shadow.offset, shadow.blur_radius, shadow.spread)
                .map(|bounds| (bounds, shadow.blur_radius != 0 || shadow.spread != 0))
        }
        PaintNode::Image(image) => (image.opacity != 0).then_some((image.bounds, false)),
        PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_) => None,
    }
}

fn child_footprint_context(
    node: &PaintNode,
    context: WorldFootprintContext,
) -> WorldFootprintContext {
    match node {
        PaintNode::Clip(clip) => {
            clip_context(context, clip.rect, false, PaintTransform::identity())
        }
        PaintNode::ClipChain(clip) => {
            if clip.chain.is_unbounded() {
                return context;
            }
            let Some(bounds) = clip.chain.effective_bounds() else {
                return WorldFootprintContext { empty: true, ..context };
            };
            let masked =
                clip.chain.clips().iter().any(|entry| {
                    matches!(
                        entry.shape(),
                        crate::PaintClipShape::RoundedRect { radius, .. } if radius != 0
                    )
                }) || clip.chain.clips().iter().any(|entry| !axis_aligned(entry.transform()));
            clip_context(context, bounds, masked, PaintTransform::identity())
        }
        PaintNode::Transform(transform) => {
            let combined = context
                .transform
                .and_then(|parent| compose_transforms(parent, transform.transform));
            WorldFootprintContext {
                transform: combined,
                uncertain: context.uncertain
                    || !axis_aligned(transform.transform)
                    || combined.is_none(),
                ..context
            }
        }
        PaintNode::OpacityGroup(group) if group.opacity == 0 => {
            WorldFootprintContext { empty: true, ..context }
        }
        PaintNode::OpacityGroup(_)
        | PaintNode::Custom(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => context,
    }
}

fn clip_context(
    context: WorldFootprintContext,
    bounds: PaintRect,
    masked: bool,
    local_transform: PaintTransform,
) -> WorldFootprintContext {
    if context.empty {
        return context;
    }
    let Some(parent_transform) = context.transform else {
        return WorldFootprintContext { uncertain: true, ..context };
    };
    let Some(transform) = compose_transforms(parent_transform, local_transform) else {
        return WorldFootprintContext { transform: None, uncertain: true, ..context };
    };
    let Some(bounds) = transform_rect_bounds(bounds, transform) else {
        return WorldFootprintContext { empty: true, ..context };
    };
    let clip = intersect_optional(context.clip, Some(bounds));
    WorldFootprintContext {
        clip,
        empty: clip.is_none(),
        uncertain: context.uncertain || masked || !axis_aligned(local_transform),
        ..context
    }
}

fn compose_transforms(parent: PaintTransform, child: PaintTransform) -> Option<PaintTransform> {
    let multiply = |left: i32, right: i32| i64::from(left).checked_mul(i64::from(right));
    let add = |values: [Option<i64>; 3]| {
        values.into_iter().try_fold(0_i64, |sum, value| sum.checked_add(value?))
    };
    let m11 = add([multiply(parent.m11, child.m11), multiply(parent.m21, child.m12), Some(0)])?;
    let m12 = add([multiply(parent.m12, child.m11), multiply(parent.m22, child.m12), Some(0)])?;
    let m21 = add([multiply(parent.m11, child.m21), multiply(parent.m21, child.m22), Some(0)])?;
    let m22 = add([multiply(parent.m12, child.m21), multiply(parent.m22, child.m22), Some(0)])?;
    let tx = add([
        multiply(parent.m11, child.tx),
        multiply(parent.m21, child.ty),
        Some(i64::from(parent.tx)),
    ])?;
    let ty = add([
        multiply(parent.m12, child.tx),
        multiply(parent.m22, child.ty),
        Some(i64::from(parent.ty)),
    ])?;
    Some(PaintTransform::new(
        i32::try_from(m11).ok()?,
        i32::try_from(m12).ok()?,
        i32::try_from(m21).ok()?,
        i32::try_from(m22).ok()?,
        i32::try_from(tx).ok()?,
        i32::try_from(ty).ok()?,
    ))
}

fn transform_rect_bounds(rect: PaintRect, transform: PaintTransform) -> Option<PaintRect> {
    let right = i32::try_from(i64::from(rect.x).checked_add(i64::from(rect.width))?).ok()?;
    let bottom = i32::try_from(i64::from(rect.y).checked_add(i64::from(rect.height))?).ok()?;
    let mut corners = [
        transform.apply(PaintPoint::new(rect.x, rect.y)).ok()?,
        transform.apply(PaintPoint::new(right, rect.y)).ok()?,
        transform.apply(PaintPoint::new(rect.x, bottom)).ok()?,
        transform.apply(PaintPoint::new(right, bottom)).ok()?,
    ]
    .into_iter();
    let first = corners.next()?;
    let (mut min_x, mut max_x) = (i64::from(first.x), i64::from(first.x));
    let (mut min_y, mut max_y) = (i64::from(first.y), i64::from(first.y));
    for corner in corners {
        min_x = min_x.min(i64::from(corner.x));
        max_x = max_x.max(i64::from(corner.x));
        min_y = min_y.min(i64::from(corner.y));
        max_y = max_y.max(i64::from(corner.y));
    }
    if max_x <= min_x || max_y <= min_y {
        return None;
    }
    Some(PaintRect::new(
        i32::try_from(min_x).ok()?,
        i32::try_from(min_y).ok()?,
        u32::try_from(max_x.checked_sub(min_x)?).ok()?,
        u32::try_from(max_y.checked_sub(min_y)?).ok()?,
    ))
}

fn intersect_optional(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let left_edge = i64::from(left.x).checked_add(i64::from(left.width))?;
            let right_edge = i64::from(right.x).checked_add(i64::from(right.width))?;
            let top_edge = i64::from(left.y).checked_add(i64::from(left.height))?;
            let bottom_edge = i64::from(right.y).checked_add(i64::from(right.height))?;
            let x = i64::from(left.x).max(i64::from(right.x));
            let y = i64::from(left.y).max(i64::from(right.y));
            let right = left_edge.min(right_edge);
            let bottom = top_edge.min(bottom_edge);
            (right > x && bottom > y).then_some(PaintRect::new(
                i32::try_from(x).ok()?,
                i32::try_from(y).ok()?,
                u32::try_from(right - x).ok()?,
                u32::try_from(bottom - y).ok()?,
            ))
        }
    }
}

fn shadow_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
) -> Option<PaintRect> {
    let expansion = i64::from(blur_radius).checked_add(i64::from(spread))?;
    let left = i64::from(bounds.x).checked_add(i64::from(offset.x))?.checked_sub(expansion)?;
    let top = i64::from(bounds.y).checked_add(i64::from(offset.y))?.checked_sub(expansion)?;
    let right = i64::from(bounds.x)
        .checked_add(i64::from(bounds.width))?
        .checked_add(i64::from(offset.x))?
        .checked_add(expansion)?;
    let bottom = i64::from(bounds.y)
        .checked_add(i64::from(bounds.height))?
        .checked_add(i64::from(offset.y))?
        .checked_add(expansion)?;
    if right <= left || bottom <= top {
        return None;
    }
    Some(PaintRect::new(
        i32::try_from(left).ok()?,
        i32::try_from(top).ok()?,
        u32::try_from(right - left).ok()?,
        u32::try_from(bottom - top).ok()?,
    ))
}

pub(crate) const fn axis_aligned(transform: PaintTransform) -> bool {
    transform.m12 == 0 && transform.m21 == 0
}

const fn is_paintable_node(node: &PaintNode) -> bool {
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

struct CellOrderAnalysis<'a> {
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

    fn may_overlap(&self, left_source_order: usize, right_source_order: usize) -> bool {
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

fn paint_rects_overlap(left: PaintRect, right: PaintRect) -> bool {
    if left.width == 0 || left.height == 0 || right.width == 0 || right.height == 0 {
        return false;
    }
    let left_edge = i64::from(left.x).saturating_add(i64::from(left.width));
    let right_edge = i64::from(right.x).saturating_add(i64::from(right.width));
    let top_edge = i64::from(left.y).saturating_add(i64::from(left.height));
    let bottom_edge = i64::from(right.y).saturating_add(i64::from(right.height));
    i64::from(left.x) < right_edge
        && i64::from(right.x) < left_edge
        && i64::from(left.y) < bottom_edge
        && i64::from(right.y) < top_edge
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style_ir::{
        CellGradientFallback, CellShadowFallback, OpacityIntent, StyleBorder, StyleGradient,
        StyleGradientStop, StyleLayout, StylePaint,
    };
    use crate::{
        CursorShape, LayoutAxis, LayoutInsets, LayoutLength, LayoutOverflow, PaintClip,
        PaintClipChain, PaintClipChainBuilder, TextCursor, TextLayoutOptions, TextRun,
        TextRunBuffer, TextStyle, compose, default_unicode_profile,
    };

    fn rect() -> PaintRect {
        PaintRect::new(0, 0, 4, 2)
    }

    fn native_resource(value: u64) -> PaintResourceRef {
        PaintResourceRef::native_text(value, 1).expect("native resource")
    }

    fn cell_resource(value: u64) -> PaintResourceRef {
        PaintResourceRef::cell_surface(value, 1).expect("cell resource")
    }

    fn image_resource(value: u64) -> PaintResourceRef {
        PaintResourceRef::image(value, 1).expect("image resource")
    }

    fn valid_style() -> StyleIR {
        let layout = StyleLayout::try_new(
            LayoutAxis::Row,
            LayoutLength::Fixed(4),
            LayoutLength::Fixed(2),
            1,
            LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
        )
        .expect("layout");
        let border = StyleBorder::try_new(
            LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
            PaintColor::rgb(5, 6, 7),
        )
        .expect("border");
        let gradient = StyleGradient::try_new(
            PaintPoint::new(0, 0),
            PaintPoint::new(4, 0),
            [
                StyleGradientStop::try_new(0, PaintColor::rgb(8, 9, 10)).expect("stop"),
                StyleGradientStop::try_new(10_000, PaintColor::rgb(11, 12, 13)).expect("stop"),
            ],
        )
        .expect("gradient");
        let shadow = crate::style_ir::StyleShadow::try_new(
            PaintPoint::new(1, 1),
            0,
            0,
            PaintColor::rgba(20, 21, 22, 128),
        )
        .expect("shadow");
        let paint = StylePaint::try_new(
            PaintColor::rgb(1, 2, 3),
            PaintColor::rgb(4, 5, 6),
            border,
            1,
            Some(gradient),
            Some(shadow),
            OpacityIntent::group(128),
        )
        .expect("paint");
        StyleIR::try_new(
            layout,
            paint,
            LayoutOverflow::Clip,
            StackingMetadata::isolated(2, 3),
            NativeTextPolicy::Preferred,
        )
        .expect("style")
    }

    #[test]
    fn style_lowering_retains_every_cell_fallback_field() {
        let style = valid_style();
        let fallback = lower_style(&style).expect("style lowers");
        assert_eq!(fallback.layout(), style.layout());
        assert_eq!(fallback.overflow(), LayoutOverflow::Clip);
        assert_eq!(fallback.stacking(), StackingMetadata::isolated(2, 3));
        assert_eq!(fallback.text(), NativeTextPolicy::Preferred);
        assert_eq!(fallback.paint().background(), PaintColor::rgb(4, 5, 6));
        assert_eq!(
            fallback.paint().gradient(),
            CellGradientFallback::Solid(PaintColor::rgb(4, 5, 6))
        );
        assert_eq!(
            fallback.paint().shadow(),
            CellShadowFallback::Hard {
                offset: PaintPoint::new(1, 1),
                color: PaintColor::rgba(20, 21, 22, 128),
            }
        );
        assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Preblend(128));
    }

    #[test]
    fn style_shadow_omission_does_not_conflate_with_no_shadow() {
        let no_shadow = StyleIR::try_new(
            StyleLayout::default(),
            StylePaint::default(),
            LayoutOverflow::Visible,
            StackingMetadata::default(),
            NativeTextPolicy::Preferred,
        )
        .expect("style");
        let shadow = crate::style_ir::StyleShadow::try_new(
            PaintPoint::new(0, 0),
            1,
            0,
            PaintColor::rgb(1, 2, 3),
        )
        .expect("shadow");
        let paint = StylePaint::try_new(
            PaintColor::default(),
            PaintColor::default(),
            StyleBorder::none(),
            0,
            None,
            Some(shadow),
            OpacityIntent::Opaque,
        )
        .expect("paint");
        let blurred = StyleIR::try_new(
            StyleLayout::default(),
            paint,
            LayoutOverflow::Visible,
            StackingMetadata::default(),
            NativeTextPolicy::Preferred,
        )
        .expect("style");
        let no_shadow_result = lower(Some(&no_shadow), &PaintIR::default()).expect("lower");
        let blurred_result = lower(Some(&blurred), &PaintIR::default()).expect("lower");
        assert!(no_shadow_result.style_omissions().is_empty());
        assert_eq!(blurred_result.style_omissions(), &[CellOmissionReason::BlurredShadow]);
        assert_eq!(
            no_shadow_result.style().expect("fallback").paint().shadow(),
            CellShadowFallback::None
        );
        assert_eq!(
            blurred_result.style().expect("fallback").paint().shadow(),
            CellShadowFallback::None
        );
    }

    #[test]
    fn every_paint_node_is_fallback_or_bounded_omission() {
        let native = PaintNode::native_text_anchor(native_resource(1), rect());
        let cell = PaintNode::cell_surface(cell_resource(2), rect());
        let solid = PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3));
        let rounded = PaintNode::rounded_rect(rect(), 1, PaintColor::rgb(4, 5, 6));
        let gradient = PaintNode::gradient(
            rect(),
            PaintPoint::new(0, 0),
            PaintPoint::new(4, 0),
            vec![
                crate::GradientStop::new(0, PaintColor::rgb(7, 8, 9)),
                crate::GradientStop::new(10_000, PaintColor::rgb(10, 11, 12)),
            ],
        );
        let hard_shadow =
            PaintNode::shadow(rect(), PaintPoint::new(1, 0), 0, 0, PaintColor::rgb(13, 14, 15));
        let blurred_shadow =
            PaintNode::shadow(rect(), PaintPoint::new(0, 1), 1, 0, PaintColor::rgb(16, 17, 18));
        let image = PaintNode::image(image_resource(3), rect());
        let clipped = PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]);
        let transformed = PaintNode::transform(
            rect(),
            PaintTransform::translation(1, 0),
            vec![PaintNode::rect(rect(), PaintColor::default())],
        );
        let opaque = PaintNode::opacity_group(rect(), u8::MAX, vec![solid.clone()]);
        let list = PaintIR::from_nodes(vec![
            native,
            cell,
            solid,
            rounded,
            gradient,
            hard_shadow,
            blurred_shadow,
            image,
            clipped,
            transformed,
            opaque,
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        assert_eq!(lowered.nodes().len(), list.node_count());
        assert_eq!(lowered.ordered_nodes().count(), 11);
        assert_eq!(lowered.omissions().len(), 4);
        assert_eq!(
            lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
            vec![
                CellOmissionReason::BlurredShadow,
                CellOmissionReason::Image,
                CellOmissionReason::Transform,
                CellOmissionReason::Transform
            ]
        );
    }

    #[test]
    fn promoted_text_falls_back_to_native_with_semantic_source() {
        let source = NativeTextSource::new("界面").expect("source");
        let text = PaintNode::NativeTextAnchor(
            crate::NativeTextAnchor::new(native_resource(4), rect())
                .with_baseline(1)
                .with_source(source.clone())
                .with_policy(NativeTextPolicy::Allowed)
                .with_promotion_reason(RasterPromotionReason::Transform),
        );
        let list = PaintIR::from_nodes(vec![text]).expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let CellLoweredOperation::NativeText { text, .. } = lowered.nodes()[0].operation() else {
            panic!("promoted text must remain a native cell fallback")
        };
        assert_eq!(text.baseline(), 1);
        assert_eq!(text.policy(), NativeTextPolicy::Allowed);
        assert_eq!(text.source(), Some(&source));
        assert_eq!(
            text.promotion()
                .map(RasterPromotionMetadata::reason_codes)
                .into_iter()
                .flatten()
                .collect::<Vec<_>>(),
            vec!["transform"]
        );
    }

    #[test]
    fn required_native_text_protects_overlapping_graphics_above_its_span() {
        let below = PaintNode::rect(PaintRect::new(0, 0, 4, 2), PaintColor::rgb(1, 2, 3))
            .with_stacking(StackingMetadata::new(-1, 0, false));
        let required = PaintNode::native_text_anchor(native_resource(20), rect())
            .with_native_text_policy(NativeTextPolicy::Required)
            .with_stacking(StackingMetadata::new(0, 0, false));
        let above = PaintNode::rect(PaintRect::new(1, 0, 2, 2), PaintColor::rgb(4, 5, 6))
            .with_stacking(StackingMetadata::new(1, 0, false));
        let list = PaintIR::from_nodes(vec![below, required, above]).expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");

        let required_node = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("required text node");
        let CellLoweredOperation::NativeText { text, .. } = required_node.operation() else {
            panic!("required text must remain native in cell fallback")
        };
        assert_eq!(text.policy(), NativeTextPolicy::Required);

        let above_node = lowered
            .nodes()
            .iter()
            .find(|node| node.bounds() == PaintRect::new(1, 0, 2, 2))
            .expect("overlapping graphic node");
        assert_eq!(
            above_node.operation(),
            &CellLoweredOperation::Omitted { reason: CellOmissionReason::ProtectedNativeText }
        );
        assert!(
            lowered
                .omissions()
                .iter()
                .any(|omission| { omission.reason() == CellOmissionReason::ProtectedNativeText })
        );

        let below_node = lowered
            .nodes()
            .iter()
            .find(|node| {
                node.kind() == PaintNodeKind::Rect && node.bounds() == PaintRect::new(0, 0, 4, 2)
            })
            .expect("underlay graphic node");
        assert!(matches!(below_node.operation(), CellLoweredOperation::Solid { .. }));

        let frame = TextRunBuffer::new(
            &[TextRun::new("R", TextStyle::new(30)).expect("required text run")],
            default_unicode_profile(),
        )
        .expect("required text buffer")
        .layout(4, TextLayoutOptions::default())
        .expect("required text frame");
        let mut frames = BTreeMap::new();
        frames.insert(native_resource(20), frame);
        let surfaces = lowered.native_surfaces(&frames).expect("required text surface");
        let composed = compose(4, 2, &surfaces).expect("required text composition");
        assert_eq!(composed.screen().text_at(0, 0), Some("R"));

        let styled_text = PaintNode::native_text_anchor(native_resource(22), rect());
        let styled_graphic = PaintNode::rect(rect(), PaintColor::rgb(10, 11, 12))
            .with_stacking(StackingMetadata::new(1, 0, false));
        let styled_list =
            PaintIR::from_nodes(vec![styled_text, styled_graphic]).expect("paint list");
        let required_style = StyleIR::try_new(
            StyleLayout::default(),
            StylePaint::default(),
            LayoutOverflow::Visible,
            StackingMetadata::default(),
            NativeTextPolicy::Required,
        )
        .expect("required style");
        let styled_lowered = lower(Some(&required_style), &styled_list).expect("styled lowering");
        let styled_text = styled_lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("styled text node");
        let CellLoweredOperation::NativeText { text, .. } = styled_text.operation() else {
            panic!("styled required text must remain native")
        };
        assert_eq!(text.policy(), NativeTextPolicy::Required);
        assert!(
            styled_lowered
                .omissions()
                .iter()
                .any(|omission| { omission.reason() == CellOmissionReason::ProtectedNativeText })
        );
    }

    #[test]
    fn ordinary_native_text_stays_native_when_graphics_fallback_is_misaligned() {
        let text = PaintNode::native_text_anchor(native_resource(21), rect())
            .with_native_text_policy(NativeTextPolicy::Preferred)
            .with_stacking(StackingMetadata::new(0, 0, false));
        let graphic = PaintNode::rect(rect(), PaintColor::rgb(7, 8, 9))
            .with_stacking(StackingMetadata::new(1, 0, false));
        let list = PaintIR::from_nodes(vec![text, graphic]).expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("ordinary text node");
        assert!(matches!(text.operation(), CellLoweredOperation::NativeText { .. }));
        assert!(
            !lowered
                .omissions()
                .iter()
                .any(|omission| { omission.reason() == CellOmissionReason::ProtectedNativeText })
        );
    }

    #[test]
    fn disjoint_graphics_do_not_promote_native_text_for_interleaving() {
        let list = PaintIR::from_nodes(vec![
            PaintNode::image(image_resource(30), PaintRect::new(0, 0, 1, 1)),
            PaintNode::native_text_anchor(native_resource(31), PaintRect::new(1, 0, 1, 1)),
            PaintNode::image(image_resource(32), PaintRect::new(2, 0, 1, 1)),
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("disjoint graphics must not omit native text")
        };
        assert!(text.promotion().is_none());
    }

    #[test]
    fn translated_graphics_use_world_footprints_for_interleaving() {
        let text_bounds = PaintRect::new(1, 0, 1, 1);
        let translated_in = PaintNode::transform(
            PaintRect::new(0, 0, 1, 1),
            PaintTransform::translation(1, 0),
            vec![PaintNode::image(image_resource(33), PaintRect::new(0, 0, 1, 1))],
        );
        let translated_after = PaintNode::transform(
            PaintRect::new(0, 0, 1, 1),
            PaintTransform::translation(1, 0),
            vec![PaintNode::image(image_resource(34), PaintRect::new(0, 0, 1, 1))],
        );
        let list = PaintIR::from_nodes(vec![
            translated_in,
            PaintNode::native_text_anchor(native_resource(35), text_bounds),
            translated_after,
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("translated overlapping graphics must not omit native text")
        };
        assert!(text.promotion().is_some_and(|promotion| {
            promotion.contains(RasterPromotionReason::InterleavedStacking)
        }));
    }

    #[test]
    fn translated_away_graphics_do_not_promote_native_text() {
        let text_bounds = PaintRect::new(1, 0, 1, 1);
        let before = PaintNode::transform(
            PaintRect::new(0, 0, 1, 1),
            PaintTransform::translation(-3, 0),
            vec![PaintNode::image(image_resource(36), PaintRect::new(0, 0, 1, 1))],
        );
        let after = PaintNode::transform(
            PaintRect::new(0, 0, 1, 1),
            PaintTransform::translation(3, 0),
            vec![PaintNode::image(image_resource(37), PaintRect::new(0, 0, 1, 1))],
        );
        let list = PaintIR::from_nodes(vec![
            before,
            PaintNode::native_text_anchor(native_resource(38), text_bounds),
            after,
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("translated-away graphics must not omit native text")
        };
        assert!(text.promotion().is_none());
    }

    #[test]
    fn fully_clipped_graphics_do_not_promote_native_text() {
        let clip = PaintRect::new(8, 0, 1, 1);
        let before = PaintNode::clip(
            clip,
            vec![PaintNode::image(image_resource(39), PaintRect::new(0, 0, 1, 1))],
        );
        let after = PaintNode::clip(
            clip,
            vec![PaintNode::image(image_resource(40), PaintRect::new(0, 0, 1, 1))],
        );
        let list = PaintIR::from_nodes(vec![
            before,
            PaintNode::native_text_anchor(native_resource(41), PaintRect::new(0, 0, 1, 1)),
            after,
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("fully clipped graphics must not omit native text")
        };
        assert!(text.promotion().is_none());
    }

    #[test]
    fn masked_or_rotated_graphics_promote_when_disjointness_is_unproven() {
        let mut clips = PaintClipChainBuilder::new();
        clips.push(PaintClip::rounded_rect(PaintRect::new(0, 0, 2, 2), 1)).expect("rounded clip");
        let chain = clips.finish().expect("clip chain");
        let rounded_before = PaintNode::clip_chain(
            chain,
            vec![PaintNode::image(image_resource(42), PaintRect::new(0, 0, 2, 2))],
        );
        let rotated_after = PaintNode::transform(
            PaintRect::new(0, 0, 1, 1),
            PaintTransform::new(0, 1, -1, 0, 2, 0),
            vec![PaintNode::image(image_resource(43), PaintRect::new(0, 0, 1, 1))],
        );
        let list = PaintIR::from_nodes(vec![
            rounded_before,
            PaintNode::native_text_anchor(native_resource(44), PaintRect::new(1, 0, 1, 1)),
            rotated_after,
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("masked graphics must not omit native text")
        };
        assert!(text.promotion().is_some_and(|promotion| {
            promotion.contains(RasterPromotionReason::InterleavedStacking)
        }));
    }

    #[test]
    fn shadow_effective_bounds_drive_interleaving_promotion() {
        let before = PaintNode::shadow(
            PaintRect::new(0, 0, 1, 1),
            PaintPoint::new(1, 0),
            0,
            0,
            PaintColor::rgb(1, 2, 3),
        );
        let after = PaintNode::shadow(
            PaintRect::new(0, 0, 1, 1),
            PaintPoint::new(1, 0),
            0,
            0,
            PaintColor::rgb(4, 5, 6),
        );
        let list = PaintIR::from_nodes(vec![
            before,
            PaintNode::native_text_anchor(native_resource(45), PaintRect::new(1, 0, 1, 1)),
            after,
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("overlapping shadow graphics must not omit native text")
        };
        assert!(text.promotion().is_some_and(|promotion| {
            promotion.contains(RasterPromotionReason::InterleavedStacking)
        }));
    }

    #[test]
    fn nested_graphical_siblings_mark_text_interleaving_without_reordering_cells() {
        let text = PaintNode::native_text_anchor(native_resource(8), rect());
        let list = PaintIR::from_nodes(vec![
            PaintNode::image(image_resource(9), rect()),
            PaintNode::clip(rect(), vec![text]),
            PaintNode::image(image_resource(10), rect()),
        ])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("text must remain a native fallback")
        };
        assert!(text.promotion().is_some_and(|promotion| {
            promotion.contains(RasterPromotionReason::InterleavedStacking)
        }));
    }

    #[test]
    fn non_native_contexts_omit_cell_surfaces_with_stable_reasons() {
        let cell = PaintNode::cell_surface(cell_resource(11), rect());
        let transformed =
            PaintNode::transform(rect(), PaintTransform::translation(1, 0), vec![cell.clone()]);
        let opacity = PaintNode::opacity_group(rect(), 128, vec![cell]);
        let list = PaintIR::from_nodes(vec![transformed, opacity]).expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        assert_eq!(
            lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
            vec![
                CellOmissionReason::Transform,
                CellOmissionReason::Transform,
                CellOmissionReason::Opacity,
                CellOmissionReason::Opacity
            ]
        );
    }

    #[test]
    fn empty_visual_clip_keeps_promoted_text_metadata_but_materializes_no_surface() {
        let mut builder = PaintClipChainBuilder::new();
        builder.push(PaintClip::rect(PaintRect::new(0, 0, 1, 1))).expect("first clip");
        builder.push(PaintClip::rect(PaintRect::new(3, 0, 1, 1))).expect("second clip");
        let chain = builder.finish().expect("clip chain");
        let source = NativeTextSource::new("semantic").expect("source");
        let resource = native_resource(12);
        let text = PaintNode::NativeTextAnchor(
            crate::NativeTextAnchor::new(resource, PaintRect::new(0, 0, 1, 1))
                .with_baseline(1)
                .with_source(source.clone())
                .with_policy(NativeTextPolicy::Allowed)
                .with_promotion_reason(RasterPromotionReason::Opacity),
        );
        let list = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])])
            .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        assert!(!text.visible());
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("empty clip must retain the native text fallback")
        };
        assert_eq!(text.baseline(), 1);
        assert_eq!(text.source(), Some(&source));
        assert!(
            text.promotion()
                .is_some_and(|promotion| promotion.contains(RasterPromotionReason::Opacity))
        );
        let frames = BTreeMap::new();
        assert!(lowered.native_surfaces(&frames).expect("no visual surface").is_empty());
    }

    #[test]
    fn non_axis_aligned_clip_omits_native_text_in_cell_lowering() {
        for transform in
            [PaintTransform::new(1, 1, 0, 1, 0, 0), PaintTransform::new(0, 1, -1, 0, 0, 0)]
        {
            let chain =
                PaintClipChain::from_clip(PaintClip::rect(rect()).with_transform(transform))
                    .expect("clip chain");
            let text = PaintNode::native_text_anchor(native_resource(21), rect());
            let list = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])])
                .expect("paint list");
            let lowered = lower_paint(&list).expect("paint lowers");
            let text = lowered
                .nodes()
                .iter()
                .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
                .expect("text node");
            assert!(text.is_omitted());
            assert_eq!(
                text.operation(),
                &CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform }
            );
        }
    }

    #[test]
    fn rounded_clip_propagates_conservative_bounds_and_clipping_reason() {
        let mut builder = PaintClipChainBuilder::new();
        builder.push(PaintClip::rounded_rect(rect(), 1)).expect("clip entry");
        let chain = builder.finish().expect("clip chain");
        let text = PaintNode::native_text_anchor(native_resource(5), rect());
        let list = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])])
            .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        assert_eq!(text.clip(), Some(CompositeClip::new(0, 0, 4, 2)));
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("text must remain a native fallback")
        };
        assert!(
            text.promotion()
                .is_some_and(|promotion| promotion.contains(RasterPromotionReason::Clipping))
        );
    }

    #[test]
    fn rounded_clip_uses_exact_atomic_cell_admission_for_required_text() {
        let bounds = PaintRect::new(0, 0, 8, 8);
        let chain =
            PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, 2)).expect("rounded clip");
        let source = NativeTextSource::new("界").expect("semantic source");
        let resource = native_resource(31);
        let text = PaintNode::NativeTextAnchor(
            crate::NativeTextAnchor::new(resource, bounds)
                .with_policy(NativeTextPolicy::Required)
                .with_source(source.clone()),
        );
        let list = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])])
            .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        assert!(text.visible());
        assert!(text.mask().is_some_and(|mask| !mask.is_empty()));
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("required text remains native when exact mask is available")
        };
        assert_eq!(text.source(), Some(&source));
        assert!(text.promotion().is_none());

        let frame = TextRunBuffer::new(
            &[TextRun::new("\n界", TextStyle::new(1)).expect("run")],
            default_unicode_profile(),
        )
        .expect("buffer")
        .layout(4, TextLayoutOptions::default())
        .expect("frame");
        let mut frames = BTreeMap::new();
        frames.insert(resource, frame);
        let surfaces = lowered.native_surfaces(&frames).expect("exact surface");
        let composed = compose(4, 4, &surfaces).expect("exact composition");
        assert_eq!(composed.screen().text_at(1, 0), Some("界"));
        assert_eq!(composed.screen().text_at(1, 1), Some("界"));
        assert!(composed.screen().text_at(0, 0).is_none());
    }

    #[test]
    fn rounded_clip_does_not_promote_text_that_is_interior_only() {
        let bounds = PaintRect::new(0, 0, 8, 8);
        let chain =
            PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, 2)).expect("rounded clip");
        let resource = native_resource(32);
        let text = PaintNode::native_text_anchor(resource, PaintRect::new(2, 2, 1, 1));
        let list = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])])
            .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        assert!(text.visible());
        assert!(text.mask().is_none());
        let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
            panic!("interior text remains native")
        };
        assert!(text.promotion().is_none());
    }

    #[test]
    fn native_surfaces_use_existing_compositor_without_rewriting_the_frame() {
        let resource = native_resource(6);
        let list = PaintIR::from_nodes(vec![PaintNode::native_text_anchor(
            resource,
            PaintRect::new(0, 0, 1, 1),
        )])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let run = TextRun::new("X", TextStyle::new(9)).expect("run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("buffer")
            .layout(1, TextLayoutOptions::default())
            .expect("frame");
        let mut frames = BTreeMap::new();
        frames.insert(resource, frame);
        let surfaces = lowered.native_surfaces(&frames).expect("native surface");
        let composed = compose(1, 1, &surfaces).expect("compose");
        assert_eq!(composed.screen().text_at(0, 0), Some("X"));
        assert_eq!(composed.screen().cell(0, 0).expect("cell").style().id(), 9);
    }

    #[test]
    fn native_surfaces_clip_oversized_frames_and_cursors_to_node_bounds() {
        let resource = native_resource(13);
        let list = PaintIR::from_nodes(vec![PaintNode::native_text_anchor(
            resource,
            PaintRect::new(0, 0, 1, 1),
        )])
        .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let run = TextRun::new("XYZ", TextStyle::new(10)).expect("run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("buffer")
            .layout(
                4,
                TextLayoutOptions {
                    cursor: Some(TextCursor::new(2, CursorShape::Bar, true)),
                    ..TextLayoutOptions::default()
                },
            )
            .expect("frame");
        let mut frames = BTreeMap::new();
        frames.insert(resource, frame);
        let surfaces = lowered.native_surfaces(&frames).expect("surface");
        let composed = compose(4, 1, &surfaces).expect("compose");
        assert_eq!(composed.screen().text_at(0, 0), Some("X"));
        assert_eq!(composed.screen().text_at(0, 1), None);
        assert_eq!(composed.screen().text_at(0, 2), None);
        assert_eq!(composed.cursor(), None);
    }

    #[test]
    fn resolved_paint_order_wins_over_leaf_z_index_in_surface_materialization() {
        let child_resource = native_resource(14);
        let sibling_resource = native_resource(15);
        let child = PaintNode::native_text_anchor(child_resource, PaintRect::new(0, 0, 1, 1))
            .with_stacking(StackingMetadata::new(-10, 0, false));
        let grouped = PaintNode::clip(PaintRect::new(0, 0, 1, 1), vec![child])
            .with_stacking(StackingMetadata::isolated(10, 0));
        let sibling = PaintNode::native_text_anchor(sibling_resource, PaintRect::new(0, 0, 1, 1))
            .with_stacking(StackingMetadata::new(0, 1, false));
        let list = PaintIR::from_nodes(vec![grouped, sibling]).expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let child_run = TextRun::new("C", TextStyle::new(14)).expect("run");
        let sibling_run = TextRun::new("S", TextStyle::new(15)).expect("run");
        let child_frame = TextRunBuffer::new(&[child_run], default_unicode_profile())
            .expect("buffer")
            .layout(1, TextLayoutOptions::default())
            .expect("frame");
        let sibling_frame = TextRunBuffer::new(&[sibling_run], default_unicode_profile())
            .expect("buffer")
            .layout(1, TextLayoutOptions::default())
            .expect("frame");
        let mut frames = BTreeMap::new();
        frames.insert(child_resource, child_frame);
        frames.insert(sibling_resource, sibling_frame);
        let surfaces = lowered.native_surfaces(&frames).expect("surfaces");
        let composed = compose(1, 1, &surfaces).expect("compose");
        assert_eq!(composed.screen().text_at(0, 0), Some("C"));
    }

    #[test]
    fn lowering_is_deterministic_for_same_admitted_inputs() {
        let list = PaintIR::from_nodes(vec![
            PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3))
                .with_stacking(StackingMetadata::new(2, 8, false)),
            PaintNode::image(image_resource(7), rect())
                .with_stacking(StackingMetadata::new(1, 3, false)),
            PaintNode::rect(rect(), PaintColor::rgb(4, 5, 6))
                .with_stacking(StackingMetadata::new(2, 1, false)),
        ])
        .expect("paint list");
        assert_eq!(lower_paint(&list), lower_paint(&list));
    }
}
