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
use crate::style_ir::StyleIR;

const STYLE_CLASS_DIRTY_FLAGS: DirtyFlags =
    DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST);
use crate::{
    CommittedFrame, DirtyFlags, DirtyState, EngineError, EngineResult, FramePipelineError,
    FramePipelineOptions, GraphicsBudget, GraphicsFramePlan, HandleArena, HitRegion, HitTestIndex,
    HitTestResult, IntrinsicMeasurementCache, IntrinsicMeasurementLimits,
    IntrinsicMeasurementStats, InvalidationRevision, InvalidationState, LayoutAdapter, LayoutCache,
    LayoutError, LayoutLimits, LayoutOverlay, LayoutRequest, LayoutResult, LayoutScrollIntent,
    LayoutViewport, LayoutVisibleChildAnchor, LayoutWorkStats, MAX_HIT_REGIONS, NodeKind,
    NodeSnapshot, NodeSnapshotRef, PixelGeometry, RasterPromotionProfile, RelationshipNode,
    RenderCache, RenderCacheKey, RenderCacheStats, StyleCacheContext, StyleCacheNodeIdentity,
    StyleCatalog, StyleDynamicClassCompiler, StyleLocalStateKey, StyleLocalVariantContext,
    StyleProgram, StyleProgramId, StyleRelationshipKind, StyleRelationshipPredicate, StyleTheme,
};

/// Opaque retained engine state.
#[derive(Debug, Default)]
pub struct Engine {
    state: EngineState,
    /// Fonts and glyphs for text drawn into promoted raster surfaces; kept
    /// beside the state so one frame can read the tree while drawing with them.
    /// A clone shares them: a commit candidate draws with the fonts and glyphs
    /// the presented engine already loaded.
    text_fonts: std::rc::Rc<std::cell::RefCell<crate::retained_render::TextFonts>>,
    /// Rasterized groups addressed by content, so moved or returning content
    /// is placed again instead of painted again. A clone shares the cache:
    /// entries are keyed by what they draw, so a commit candidate reuses the
    /// surfaces of the engine it was cloned from.
    raster_cache: std::rc::Rc<std::cell::RefCell<crate::retained_render::RasterCache>>,
    /// Opt-in phase timing and frame-producer observations; disarmed by default.
    diagnostics: crate::frame_trace::FrameDiagnostics,
}

impl Engine {
    /// Inspect bounded media failures without changing layout or frame state.
    pub fn rich_media_diagnostics(&self) -> Vec<crate::RichMediaDiagnostic> {
        crate::rich_media_diagnostics::collect(&self.state)
    }
}

#[cfg(test)]
std::thread_local! {
    static ENGINE_STATE_CLONE_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl Clone for Engine {
    fn clone(&self) -> Self {
        #[cfg(test)]
        record_engine_state_clone_for_test();

        Self {
            state: self.state.clone(),
            text_fonts: std::rc::Rc::clone(&self.text_fonts),
            raster_cache: std::rc::Rc::clone(&self.raster_cache),
            diagnostics: self.diagnostics,
        }
    }
}

#[cfg(test)]
pub(crate) fn record_engine_state_clone_for_test() {
    ENGINE_STATE_CLONE_COUNT.with(|count| count.set(count.get().saturating_add(1)));
}

#[cfg(test)]
pub(crate) fn engine_state_clone_count_for_test() -> usize {
    ENGINE_STATE_CLONE_COUNT.with(std::cell::Cell::get)
}

#[derive(Clone, Debug)]
pub(crate) struct EngineState {
    limits: Limits,
    retained_node_limit: usize,
    pub(crate) nodes: BTreeMap<NodeId, std::sync::Arc<RetainedNode>>,
    pub(crate) roots: Vec<NodeId>,
    session: Option<SessionId>,
    handles: Option<HandleArena>,
    detached: BTreeSet<NodeId>,
    hit_test: HitTestIndex,
    intrinsic_measurements: IntrinsicMeasurementCache,
    layout_cache: LayoutCache,
    pending_scroll_intents: BTreeSet<LayoutScrollIntent>,
    layout_revision: InvalidationRevision,
    /// Measured terminal cell size; `None` keeps the 8x16 fallback.
    pub(crate) cell_pixel_metrics: Option<crate::PixelDimensions>,
    render_cache: RenderCache,
    last_composite: Option<crate::CompositeFrame>,
    last_graphics: Option<GraphicsFramePlan>,
    pub(crate) native_text_sources: native_text_cache::NativeTextSourceCache,
    pub(crate) decoded_images: crate::retained_render::image_producer::ImageCache,
    last_transaction: Option<sytui_protocol::TransactionId>,
    revision: InvalidationRevision,
    style_programs: BTreeMap<StyleProgramId, StyleProgram>,
    programs: crate::style_programs::ProgramStore,
    program_eval: crate::style_programs::ProgramEval,
    scroll_feel: crate::ScrollFeel,
    /// Nodes that ever carried `scrollThumb`; entries of deleted or changed nodes are skipped.
    scroll_thumbs: BTreeSet<NodeId>,
    style_compiler: Option<StyleDynamicClassCompiler<'static>>,
    style_cache_context: StyleCacheContext,
    style_state_evidence: BTreeMap<u64, (u64, StyleLocalVariantContext)>,
    style_context_changed: bool,
    style_state_changed: bool,
    style_theme: StyleTheme,
    style_capture: Option<style_capture::StyleCaptureState>,
    authoring: crate::style_authoring::StyleAuthoringState,
    custom_paint_registry: crate::CustomPaintRegistry,
}

impl EngineState {
    /// Borrow one retained node for mutation, un-sharing it from any clone first.
    pub(crate) fn node_mut(&mut self, id: &NodeId) -> Option<&mut RetainedNode> {
        self.nodes.get_mut(id).map(std::sync::Arc::make_mut)
    }
}

mod authoring;
#[cfg(test)]
mod authoring_tests;
#[cfg(test)]
mod incremental_mapping_tests;
mod inheritance;
mod model;
mod mutation;
mod native_text_cache;
mod programs;
#[cfg(test)]
mod retention_tests;
mod rich_residency;
mod snapshot;
#[cfg(test)]
mod style_assignment_tests;
mod style_capture;
#[cfg(test)]
mod style_capture_tests;
mod style_rich;
mod traversal;
mod validation;

pub use snapshot::FrameBaseline;
pub use style_capture::{StyleClassCapture, StyleClassProducer, StyleMergeProducer};
