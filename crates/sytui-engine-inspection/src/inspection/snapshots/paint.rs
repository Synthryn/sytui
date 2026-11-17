use super::helpers::{paint_context_kind_code, paint_node_kind_code, paint_resource_kind_code};
use super::{
    GraphicsInspectionSnapshot, PaintNodeKind, PaintRect, PaintResourceKind, PaintResourceRef,
    Revision,
};

/// Redacted resource identity retained by a `PaintIR` node projection.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct PaintResourceInspection {
    pub(in crate::inspection) kind: PaintResourceKind,
    pub(in crate::inspection) id: u64,
    pub(in crate::inspection) generation: u64,
}

impl PaintResourceInspection {
    pub(in crate::inspection) fn from_ref(resource: PaintResourceRef) -> Self {
        Self { kind: resource.kind(), id: resource.get(), generation: resource.generation() }
    }

    /// Return the resource kind.
    #[must_use]
    pub const fn kind(self) -> PaintResourceKind {
        self.kind
    }

    /// Return the stable resource-kind code.
    #[must_use]
    pub const fn kind_code(self) -> &'static str {
        paint_resource_kind_code(self.kind)
    }

    /// Return the stable resource identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id
    }

    /// Return the resource generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }
}

/// Semantic source category for a native or promoted text anchor.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum PaintTextSourceCategory {
    /// No source metadata was attached.
    Missing,
    /// Display metadata exists but semantic text is empty.
    DisplayOnly,
    /// Semantic source metadata exists.
    Semantic,
}

impl PaintTextSourceCategory {
    /// Return the stable source category code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::DisplayOnly => "display-only",
            Self::Semantic => "semantic",
        }
    }
}

/// One bounded raster-promotion decision for native text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintPromotionInspection {
    pub(in crate::inspection) source_order: usize,
    pub(in crate::inspection) context: Option<usize>,
    pub(in crate::inspection) bounds: PaintRect,
    pub(in crate::inspection) policy: crate::NativeTextPolicy,
    pub(in crate::inspection) reasons: Vec<&'static str>,
    pub(in crate::inspection) source: PaintTextSourceCategory,
}

impl PaintPromotionInspection {
    /// Return the canonical `PaintIR` source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the promoted stacking-context identity, when selected.
    #[must_use]
    pub const fn context(&self) -> Option<usize> {
        self.context
    }

    /// Return text bounds without text payload.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the native-versus-raster policy.
    #[must_use]
    pub const fn policy(&self) -> crate::NativeTextPolicy {
        self.policy
    }

    /// Return stable promotion reason codes.
    #[must_use]
    pub fn reasons(&self) -> &[&'static str] {
        &self.reasons
    }

    /// Return the semantic source category.
    #[must_use]
    pub const fn source(&self) -> PaintTextSourceCategory {
        self.source
    }
}

/// One text candidate retained on a cell fallback path.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintPromotionFallbackInspection {
    pub(in crate::inspection) source_order: usize,
    pub(in crate::inspection) context: usize,
    pub(in crate::inspection) reason: crate::RasterPromotionFallbackReason,
    pub(in crate::inspection) source: PaintTextSourceCategory,
}

impl PaintPromotionFallbackInspection {
    /// Return the canonical `PaintIR` source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the target context identity.
    #[must_use]
    pub const fn context(self) -> usize {
        self.context
    }

    /// Return the stable fallback reason.
    #[must_use]
    pub const fn reason(self) -> crate::RasterPromotionFallbackReason {
        self.reason
    }

    /// Return the stable fallback reason code.
    #[must_use]
    pub const fn reason_code(self) -> &'static str {
        self.reason.code()
    }

    /// Return the semantic source category.
    #[must_use]
    pub const fn source(self) -> PaintTextSourceCategory {
        self.source
    }
}

/// One `PaintIR` node's bounded geometry and lowering evidence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintNodeInspection {
    pub(in crate::inspection) source_order: usize,
    pub(in crate::inspection) depth: usize,
    pub(in crate::inspection) kind: PaintNodeKind,
    pub(in crate::inspection) bounds: PaintRect,
    pub(in crate::inspection) resource: Option<PaintResourceInspection>,
    pub(in crate::inspection) text_source: Option<PaintTextSourceCategory>,
    pub(in crate::inspection) promotion_reasons: Vec<&'static str>,
    pub(in crate::inspection) stacking: crate::StackingMetadata,
}

impl PaintNodeInspection {
    /// Return canonical preorder source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return structural depth.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return source node kind.
    #[must_use]
    pub const fn kind(&self) -> PaintNodeKind {
        self.kind
    }

    /// Return the stable node-kind code.
    #[must_use]
    pub const fn kind_code(&self) -> &'static str {
        paint_node_kind_code(self.kind)
    }

    /// Return unchanged source bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return redacted resource identity, when one is referenced.
    #[must_use]
    pub const fn resource(&self) -> Option<PaintResourceInspection> {
        self.resource
    }

    /// Return semantic source category for text nodes.
    #[must_use]
    pub const fn text_source(&self) -> Option<PaintTextSourceCategory> {
        self.text_source
    }

    /// Return promotion reason codes for a text node.
    #[must_use]
    pub fn promotion_reasons(&self) -> &[&'static str] {
        &self.promotion_reasons
    }

    /// Return source stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> crate::StackingMetadata {
        self.stacking
    }
}

/// One `PaintIR` stacking context with payload-free ordering metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintContextInspection {
    pub(in crate::inspection) id: usize,
    pub(in crate::inspection) parent: Option<usize>,
    pub(in crate::inspection) kind: crate::PaintStackingContextKind,
    pub(in crate::inspection) depth: usize,
    pub(in crate::inspection) z_index: i32,
    pub(in crate::inspection) order: u64,
    pub(in crate::inspection) source_order: usize,
    pub(in crate::inspection) opacity: u8,
    pub(in crate::inspection) isolated: bool,
    pub(in crate::inspection) requires_group: bool,
    pub(in crate::inspection) item_count: usize,
}

impl PaintContextInspection {
    /// Return context identity.
    #[must_use]
    pub const fn id(self) -> usize {
        self.id
    }

    /// Return parent context identity.
    #[must_use]
    pub const fn parent(self) -> Option<usize> {
        self.parent
    }

    /// Return structural context kind.
    #[must_use]
    pub const fn kind(self) -> crate::PaintStackingContextKind {
        self.kind
    }

    /// Return the stable context-kind code.
    #[must_use]
    pub const fn kind_code(self) -> &'static str {
        paint_context_kind_code(self.kind)
    }

    /// Return structural depth.
    #[must_use]
    pub const fn depth(self) -> usize {
        self.depth
    }

    /// Return signed z-index.
    #[must_use]
    pub const fn z_index(self) -> i32 {
        self.z_index
    }

    /// Return explicit source-order hint.
    #[must_use]
    pub const fn order(self) -> u64 {
        self.order
    }

    /// Return generated context source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return local opacity scalar.
    #[must_use]
    pub const fn opacity(self) -> u8 {
        self.opacity
    }

    /// Return whether the context is isolated.
    #[must_use]
    pub const fn is_isolated(self) -> bool {
        self.isolated
    }

    /// Return whether the context must remain grouped.
    #[must_use]
    pub const fn requires_group(self) -> bool {
        self.requires_group
    }

    /// Return direct item count.
    #[must_use]
    pub const fn item_count(self) -> usize {
        self.item_count
    }
}

/// A bounded projection of one `PaintIR` and its promotion analysis.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintInspectionSnapshot {
    pub(in crate::inspection) revision: Revision,
    pub(in crate::inspection) nodes: Vec<PaintNodeInspection>,
    pub(in crate::inspection) contexts: Vec<PaintContextInspection>,
    pub(in crate::inspection) promotions: Vec<PaintPromotionInspection>,
    pub(in crate::inspection) promotion_fallbacks: Vec<PaintPromotionFallbackInspection>,
    pub(in crate::inspection) effective_bounds: Option<PaintRect>,
    pub(in crate::inspection) node_count: usize,
    pub(in crate::inspection) resource_count: usize,
    pub(in crate::inspection) truncated: bool,
    pub(in crate::inspection) graphics: Option<GraphicsInspectionSnapshot>,
}

/// Compatibility spelling for `PaintIR` inspection snapshots.
pub type PaintIRInspectionSnapshot = PaintInspectionSnapshot;

impl PaintInspectionSnapshot {
    /// Return this projection's immutable revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return bounded `PaintIR` nodes in canonical preorder.
    #[must_use]
    pub fn nodes(&self) -> &[PaintNodeInspection] {
        &self.nodes
    }

    /// Return bounded stacking contexts in analyzer identity order.
    #[must_use]
    pub fn contexts(&self) -> &[PaintContextInspection] {
        &self.contexts
    }

    /// Return selected raster promotions in source order.
    #[must_use]
    pub fn promotions(&self) -> &[PaintPromotionInspection] {
        &self.promotions
    }

    /// Return blocked promotion candidates in source order.
    #[must_use]
    pub fn promotion_fallbacks(&self) -> &[PaintPromotionFallbackInspection] {
        &self.promotion_fallbacks
    }

    /// Return checked effective `PaintIR` bounds.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return total `PaintIR` node count before projection.
    #[must_use]
    pub const fn node_count(&self) -> usize {
        self.node_count
    }

    /// Return total distinct resource count before projection.
    #[must_use]
    pub const fn resource_count(&self) -> usize {
        self.resource_count
    }

    /// Return optional graphics-frame damage and promotion projection.
    #[must_use]
    pub const fn graphics(&self) -> Option<&GraphicsInspectionSnapshot> {
        self.graphics.as_ref()
    }

    /// Return whether any source collection was bounded.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}
