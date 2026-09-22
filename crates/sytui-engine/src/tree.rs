use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, CallbackToken,
    CustomPaintCapability as ProtocolCustomPaintCapability,
    CustomPaintCellFallback as ProtocolCustomPaintCellFallback,
    CustomPaintFallback as ProtocolCustomPaintFallback,
    CustomPaintNodeValue as ProtocolCustomPaintNodeValue,
    CustomPaintPathCommand as ProtocolCustomPaintPathCommand,
    CustomPaintPayload as ProtocolCustomPaintPayload,
    CustomPaintSemanticRole as ProtocolCustomPaintSemanticRole, HostHandle, Limits, Mutation,
    MutationBatch, NodeGeneration, NodeId, PropertyValue, ProtocolError, SessionId,
};

use crate::layout_mapping::{LayoutMapper, SYNTHETIC_LAYOUT_ROOT_ID};
use crate::node::RetainedNode;
use crate::render;
use crate::style_ir::StyleIR;

const STYLE_CLASS_DIRTY_FLAGS: DirtyFlags =
    DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST);
use crate::{
    AnsiFrame, CommittedFrame, DirtyFlags, DirtyState, EngineError, EngineResult,
    FramePipelineError, FramePipelineOptions, GraphicsBudget, GraphicsFramePlan,
    GraphicsFramePlanError, HandleArena, HitRegion, HitTestIndex, HitTestResult,
    IntrinsicMeasurementCache, IntrinsicMeasurementLimits, IntrinsicMeasurementStats,
    InvalidationRevision, InvalidationState, LayoutAdapter, LayoutCache, LayoutError, LayoutLimits,
    LayoutOverlay, LayoutRequest, LayoutResult, LayoutViewport, LayoutWorkStats, MAX_HIT_REGIONS,
    NodeKind, NodeSnapshot, PixelGeometry, RasterPromotionProfile, RelationshipNode, RenderCache,
    RenderCacheKey, RenderCacheStats, ScreenBuffer, StyleCacheContext, StyleCacheNodeIdentity,
    StyleCatalog, StyleDynamicClassCompiler, StyleLocalStateKey, StyleLocalVariantContext,
    StyleProgram, StyleProgramId, StyleRelationshipKind, StyleRelationshipPredicate, StyleTheme,
};

/// Opaque retained engine state.
#[derive(Clone, Debug, Default)]
pub struct Engine {
    state: EngineState,
}

#[derive(Clone, Debug)]
pub(crate) struct EngineState {
    limits: Limits,
    pub(crate) nodes: BTreeMap<NodeId, RetainedNode>,
    pub(crate) roots: Vec<NodeId>,
    session: Option<SessionId>,
    handles: Option<HandleArena>,
    detached: BTreeSet<NodeId>,
    hit_test: HitTestIndex,
    intrinsic_measurements: IntrinsicMeasurementCache,
    layout_cache: LayoutCache,
    layout_revision: InvalidationRevision,
    render_cache: RenderCache,
    last_screen: Option<ScreenBuffer>,
    last_graphics: Option<GraphicsFramePlan>,
    last_transaction: Option<sytui_protocol::TransactionId>,
    revision: InvalidationRevision,
    style_programs: BTreeMap<StyleProgramId, StyleProgram>,
    style_compiler: Option<StyleDynamicClassCompiler<'static>>,
    style_cache_context: StyleCacheContext,
    style_state_evidence: BTreeMap<u64, (u64, StyleLocalVariantContext)>,
    style_context_changed: bool,
    style_state_changed: bool,
    style_theme: StyleTheme,
    custom_paint_registry: crate::CustomPaintRegistry,
}

mod model;
mod mutation;
mod snapshot;
mod traversal;
mod validation;
