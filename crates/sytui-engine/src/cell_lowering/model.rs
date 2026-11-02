use std::{collections::BTreeMap, fmt};

use crate::custom_paint::CustomPaintCellFallback;
use crate::style_ir::{CellFallback, CellOpacityFallback};
use crate::{
    CellSurface, CompositeClip, CrossPlaneClipMask, CrossPlaneLogicalVisibility, NativeTextPolicy,
    NativeTextSource, PaintColor, PaintNodeKind, PaintPoint, PaintRect, PaintResourceRef,
    PaintSurface, RasterPromotionMetadata, StackingMetadata, TextFrame, VisualLayer,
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
    pub(super) kind: CellLoweringErrorKind,
    pub(super) message: String,
}

impl CellLoweringError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::LimitExceeded, message: message.into() }
    }

    pub(super) fn order(message: impl Into<String>) -> Self {
        Self { kind: CellLoweringErrorKind::PaintOrder, message: message.into() }
    }

    pub(super) fn missing(message: impl Into<String>) -> Self {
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
    /// A rounded border ring; cells draw borders with box-drawing glyphs.
    RoundedStroke,
    /// An inset shadow paints inside its shape, where cells hold content.
    InsetShadow,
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
            Self::RoundedStroke => "rounded_stroke",
            Self::InsetShadow => "inset_shadow",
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
    pub(super) baseline: i32,
    pub(super) policy: NativeTextPolicy,
    pub(super) source: Option<NativeTextSource>,
    pub(super) promotion: Option<RasterPromotionMetadata>,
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
    Solid { color: PaintColor, opacity: CellOpacityFallback, radius: Option<crate::CornerRadii> },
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
    pub(super) kind: PaintNodeKind,
    pub(super) bounds: PaintRect,
    pub(super) source_order: usize,
    pub(super) stacking: StackingMetadata,
    pub(super) clip: Option<CompositeClip>,
    pub(super) visibility: CrossPlaneLogicalVisibility,
    pub(super) mask: Option<CrossPlaneClipMask>,
    pub(super) visible: bool,
    pub(super) operation: CellLoweredOperation,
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
    pub(super) source_order: usize,
    pub(super) kind: PaintNodeKind,
    pub(super) bounds: PaintRect,
    pub(super) reason: CellOmissionReason,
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
    pub(super) style: Option<CellFallback>,
    pub(super) style_omissions: Vec<CellOmissionReason>,
    pub(super) nodes: Vec<CellLoweredNode>,
    pub(super) paint_order: Vec<usize>,
    pub(super) omissions: Vec<CellOmission>,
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
