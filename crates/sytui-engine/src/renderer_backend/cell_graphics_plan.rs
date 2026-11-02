//! Cell and graphics artifacts retained by renderer planning.

use super::MAX_RENDERER_NODE_RESULTS;
use crate::custom_paint::CustomPaintCellFallback;
use crate::{
    CompositeClip, GraphicsBudget, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, NativeTextPolicy, PaintColor, PaintIR, PaintNodeKind, PaintPoint,
    PaintRect, PaintResourceRef, PixelGeometryIdentity, RendererBackendError, RendererBackendKind,
    RendererCapabilities, RendererFallbackReason, RendererSelection, RendererUnsupportedReason,
    StackingMetadata,
};

/// Cell fallback classification retained in an inspectable cell artifact.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum CellFallbackReason {
    /// A custom node has no portable cell representation.
    CustomPaint,
    /// Image data has no native cell representation.
    Image,
    /// A blurred or spread shadow is omitted.
    BlurredShadow,
    /// A non-identity transform is omitted.
    Transform,
    /// A non-opaque group is omitted.
    Opacity,
    /// A clip has no visible intersection.
    EmptyClip,
    /// A protected native-text context owns the exact cell output.
    ProtectedNativeText,
    /// A rounded border ring; cells draw borders with box-drawing glyphs.
    RoundedStroke,
    /// An inset shadow paints inside its shape.
    InsetShadow,
}

impl CellFallbackReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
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

/// Alpha treatment required by a cell operation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CellAlpha {
    /// The operation is opaque.
    Opaque,
    /// The operation must be preblended against the cell backdrop.
    Preblend(u8),
}

/// Cell operation retained in a backend plan.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CellOperation {
    /// Existing native cell content.
    NativeCell { resource: PaintResourceRef },
    /// Native text content and its policy.
    NativeText { resource: PaintResourceRef, policy: NativeTextPolicy },
    /// Solid or rounded cell paint.
    Solid { color: PaintColor, alpha: CellAlpha, radius: Option<crate::CornerRadii> },
    /// First-stop gradient cell approximation.
    GradientSolid { color: PaintColor, alpha: CellAlpha },
    /// Hard-shadow cell approximation.
    HardShadow { offset: PaintPoint, color: PaintColor, alpha: CellAlpha },
    /// Typed custom paint cell fallback.
    CustomFallback { fallback: CustomPaintCellFallback },
    /// Rectangular or rounded structural clip.
    Clip { rounded: bool },
    /// Structural node with no additional cell operation.
    Structural,
    /// Explicitly omitted operation and reason.
    Omitted { reason: CellFallbackReason },
}

/// One canonical paint node represented in the cell artifact.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellNodeArtifact {
    pub(super) source_order: usize,
    pub(super) kind: PaintNodeKind,
    pub(super) bounds: PaintRect,
    pub(super) stacking: StackingMetadata,
    pub(super) clip: Option<CompositeClip>,
    pub(super) visible: bool,
    pub(super) operation: CellOperation,
}

impl CellNodeArtifact {
    /// Return the canonical preorder source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the source node kind.
    #[must_use]
    pub const fn kind(&self) -> PaintNodeKind {
        self.kind
    }

    /// Return the unchanged source bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the source stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        self.stacking
    }

    /// Return the conservative cell clip, if one is inherited.
    #[must_use]
    pub const fn clip(&self) -> Option<CompositeClip> {
        self.clip
    }

    /// Return whether the node has visible cell geometry.
    #[must_use]
    pub const fn is_visible(&self) -> bool {
        self.visible
    }

    /// Return the explicit cell operation.
    #[must_use]
    pub const fn operation(&self) -> &CellOperation {
        &self.operation
    }
}

/// Complete cell artifact retained beside optional graphics output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellArtifact {
    pub(super) nodes: Vec<CellNodeArtifact>,
    pub(super) paint_order: Vec<usize>,
}

impl CellArtifact {
    /// Return nodes in canonical preorder.
    #[must_use]
    pub fn nodes(&self) -> &[CellNodeArtifact] {
        &self.nodes
    }

    /// Return canonical source orders in resolved cell paint order.
    #[must_use]
    pub fn paint_order(&self) -> &[usize] {
        &self.paint_order
    }

    /// Return whether no cell nodes were admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return whether the artifact contains no omitted cell operations.
    #[must_use]
    pub fn is_fully_represented(&self) -> bool {
        self.nodes.iter().all(|node| !matches!(node.operation(), CellOperation::Omitted { .. }))
    }

    /// Return all explicitly omitted cell nodes in source order.
    pub fn omissions(&self) -> impl Iterator<Item = &CellNodeArtifact> {
        self.nodes.iter().filter(|node| matches!(node.operation(), CellOperation::Omitted { .. }))
    }

    pub(super) fn validate(&self) -> Result<(), RendererBackendError> {
        if self.nodes.len() > MAX_RENDERER_NODE_RESULTS
            || self.paint_order.len() != self.nodes.len()
        {
            return Err(RendererBackendError::limit(
                "cell artifact exceeds its node or paint-order bound",
            ));
        }
        for (index, node) in self.nodes.iter().enumerate() {
            if self.nodes[..index].iter().any(|current| current.source_order == node.source_order) {
                return Err(RendererBackendError::invalid(
                    "cell artifact source orders must be unique",
                ));
            }
            if !self.paint_order.contains(&node.source_order) {
                return Err(RendererBackendError::invalid(
                    "cell artifact paint order is missing a source order",
                ));
            }
        }
        if self
            .paint_order
            .iter()
            .any(|source_order| !self.nodes.iter().any(|node| node.source_order == *source_order))
        {
            return Err(RendererBackendError::invalid(
                "cell artifact paint order references an unknown source order",
            ));
        }
        Ok(())
    }
}

/// Resource class requested by one selected renderer artifact.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum RendererResourceClass {
    /// A native cell or native text resource.
    Cell,
    /// An immutable RGBA graphics resource.
    Graphics,
}

/// Immutable resource request passed to a backend adapter.
///
/// The identity is an application/engine [`PaintResourceRef`]. Terminal image
/// ids are deliberately absent and are allocated only by the terminal owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererResourceRequest {
    pub(super) resource: PaintResourceRef,
    pub(super) class: RendererResourceClass,
    pub(super) dimensions: Option<(u32, u32)>,
}

impl RendererResourceRequest {
    /// Return the renderer-neutral resource identity.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.resource
    }

    /// Return the artifact class requiring the resource.
    #[must_use]
    pub const fn class(self) -> RendererResourceClass {
        self.class
    }

    /// Return RGBA dimensions for graphics resources.
    #[must_use]
    pub const fn dimensions(self) -> Option<(u32, u32)> {
        self.dimensions
    }
}

/// Renderer-neutral placement command.
///
/// `id` is the stable application placement identity. No command contains a
/// terminal protocol id; the adapter maps these commands to its own ids.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererPlacementCommand {
    /// Display or replace one immutable placement.
    Place { placement: GraphicsFramePlacement },
    /// Retire one previously emitted application placement.
    Retire {
        /// Stable application placement identity.
        id: u64,
        /// Resource associated with the application placement.
        resource: PaintResourceRef,
        /// Canonical source-order tie breaker.
        source_order: usize,
    },
}

impl RendererPlacementCommand {
    /// Return the stable application placement identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        match self {
            Self::Place { placement } => placement.id(),
            Self::Retire { id, .. } => id,
        }
    }

    /// Return the referenced resource, if this command carries one.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        match self {
            Self::Place { placement } => placement.resource(),
            Self::Retire { resource, .. } => resource,
        }
    }

    /// Return whether the command emits visible placement output.
    #[must_use]
    pub const fn is_place(self) -> bool {
        matches!(self, Self::Place { .. })
    }
}

/// Outcome for one canonical paint node under the selected backend.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererNodeOutcome {
    /// The node remains on the cell artifact.
    Cell,
    /// The node is represented by a selected graphics artifact.
    Graphics,
    /// The requested node lowering was reduced to another artifact.
    Fallback {
        /// Safe artifact owning the output.
        target: RendererBackendKind,
        /// Stable reduction reason.
        reason: RendererFallbackReason,
    },
    /// No artifact can represent the requested node under this selection.
    Unsupported { reason: RendererUnsupportedReason },
}

/// Inspectable lowering result for one canonical paint node.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererNodeResult {
    pub(super) source_order: usize,
    pub(super) kind: PaintNodeKind,
    pub(super) outcome: RendererNodeOutcome,
}

impl RendererNodeResult {
    /// Return the canonical preorder source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the source node kind.
    #[must_use]
    pub const fn kind(self) -> PaintNodeKind {
        self.kind
    }

    /// Return the selected artifact outcome.
    #[must_use]
    pub const fn outcome(self) -> RendererNodeOutcome {
        self.outcome
    }
}

/// Explicit backend or node fallback record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererFallback {
    pub(super) source_order: Option<usize>,
    pub(super) node_kind: Option<PaintNodeKind>,
    pub(super) from: RendererBackendKind,
    pub(super) target: RendererBackendKind,
    pub(super) reason: RendererFallbackReason,
}

impl RendererFallback {
    /// Return the affected source order, or `None` for a whole-frame fallback.
    #[must_use]
    pub const fn source_order(self) -> Option<usize> {
        self.source_order
    }

    /// Return the affected node kind, if this is a node fallback.
    #[must_use]
    pub const fn node_kind(self) -> Option<PaintNodeKind> {
        self.node_kind
    }

    /// Return the artifact that could not be used.
    #[must_use]
    pub const fn from(self) -> RendererBackendKind {
        self.from
    }

    /// Return the safe artifact selected instead.
    #[must_use]
    pub const fn target(self) -> RendererBackendKind {
        self.target
    }

    /// Return the stable fallback reason.
    #[must_use]
    pub const fn reason(self) -> RendererFallbackReason {
        self.reason
    }
}

/// Input borrowed immutably while one backend plan is built.
#[derive(Clone, Copy, Debug)]
pub struct RendererInput<'a> {
    pub(super) paint: &'a PaintIR,
    pub(super) graphics: &'a GraphicsFramePlan,
    pub(super) capabilities: &'a RendererCapabilities,
}

impl<'a> RendererInput<'a> {
    /// Construct one immutable backend input view.
    #[must_use]
    pub const fn new(
        paint: &'a PaintIR,
        graphics: &'a GraphicsFramePlan,
        capabilities: &'a RendererCapabilities,
    ) -> Self {
        Self { paint, graphics, capabilities }
    }

    /// Return the canonical paint IR.
    #[must_use]
    pub const fn paint(self) -> &'a PaintIR {
        self.paint
    }

    /// Return the retained renderer-neutral graphics plan.
    #[must_use]
    pub const fn graphics(self) -> &'a GraphicsFramePlan {
        self.graphics
    }

    /// Return current capability evidence.
    #[must_use]
    pub const fn capabilities(self) -> &'a RendererCapabilities {
        self.capabilities
    }
}

/// Complete immutable cell-plus-graphics backend plan for one frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererBackendPlan {
    pub(super) revision: u64,
    pub(super) paint_identity: u64,
    pub(super) budget: GraphicsBudget,
    pub(super) geometry: Option<PixelGeometryIdentity>,
    pub(super) cell_only_fallback: Option<GraphicsFramePlanError>,
    pub(super) selection: RendererSelection,
    pub(super) cell: CellArtifact,
    pub(super) resource_requests: Vec<RendererResourceRequest>,
    pub(super) placement_commands: Vec<RendererPlacementCommand>,
    pub(super) node_results: Vec<RendererNodeResult>,
    pub(super) fallbacks: Vec<RendererFallback>,
}

impl RendererBackendPlan {
    pub(crate) const fn paint_identity(&self) -> u64 {
        self.paint_identity
    }

    /// Return the engine revision retained by the graphics input.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the graphics budget admitted with this plan.
    #[must_use]
    pub const fn budget(&self) -> GraphicsBudget {
        self.budget
    }

    /// Return the full session/route/resize and pixel geometry identity used
    /// to admit this plan.
    #[must_use]
    pub fn geometry_identity(&self) -> Option<&PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    /// Return the structured graphics admission fallback, if one was retained.
    #[must_use]
    pub const fn fallback_error(&self) -> Option<&GraphicsFramePlanError> {
        self.cell_only_fallback.as_ref()
    }

    /// Return whether this plan intentionally carries a cell-only fallback.
    #[must_use]
    pub const fn is_cell_only_fallback(&self) -> bool {
        self.cell_only_fallback.is_some()
    }

    /// Return whether the adapter must retire any graphics state before
    /// publishing the cell artifact.
    #[must_use]
    pub fn requires_graphics_cleanup(&self) -> bool {
        self.placement_commands.iter().any(|command| !command.is_place())
            || (matches!(self.selected_backend(), RendererBackendKind::Cell)
                && (self.is_cell_only_fallback() || self.selection.is_fallback()))
    }

    /// Compatibility spelling for [`Self::requires_graphics_cleanup`].
    #[must_use]
    pub fn needs_graphics_cleanup(&self) -> bool {
        self.requires_graphics_cleanup()
    }

    /// Return backend selection and any frame-level fallback.
    #[must_use]
    pub const fn selection(&self) -> RendererSelection {
        self.selection
    }

    /// Return the originally requested backend.
    #[must_use]
    pub const fn requested_backend(&self) -> RendererBackendKind {
        self.selection.requested()
    }

    /// Return the backend selected for this frame.
    #[must_use]
    pub const fn selected_backend(&self) -> RendererBackendKind {
        self.selection.selected()
    }

    /// Return whether the requested backend was reduced.
    #[must_use]
    pub const fn is_fallback(&self) -> bool {
        self.selection.is_fallback()
    }

    /// Return the complete cell artifact retained for this frame.
    #[must_use]
    pub const fn cell(&self) -> &CellArtifact {
        &self.cell
    }

    /// Return immutable resource requests in canonical source order.
    #[must_use]
    pub fn resource_requests(&self) -> &[RendererResourceRequest] {
        &self.resource_requests
    }

    /// Return placement commands in canonical source order.
    #[must_use]
    pub fn placement_commands(&self) -> &[RendererPlacementCommand] {
        &self.placement_commands
    }

    /// Return one result for every canonical paint node.
    #[must_use]
    pub fn node_results(&self) -> &[RendererNodeResult] {
        &self.node_results
    }

    /// Return explicit frame and node fallback records.
    #[must_use]
    pub fn fallbacks(&self) -> &[RendererFallback] {
        &self.fallbacks
    }

    /// Look up one node result by canonical source order.
    #[must_use]
    pub fn node_result(&self, source_order: usize) -> Option<RendererNodeResult> {
        self.node_results.iter().find(|node| node.source_order == source_order).copied()
    }
}
