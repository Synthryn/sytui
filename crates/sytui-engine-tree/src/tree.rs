//! The retained node tree and the engine that owns it.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, Limits, Mutation, MutationBatch, NodeGeneration, NodeId,
    PropertyValue, SessionId,
};
#[cfg(feature = "unsent-mutations")]
use sytui_protocol::{CallbackToken, CustomPaintNodeValue as ProtocolCustomPaintNodeValue};

use crate::layout_mapping::LayoutMapper;
use crate::node::RetainedNode;

const STYLE_CLASS_DIRTY_FLAGS: DirtyFlags =
    DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST);
use crate::{
    CommittedFrame, DirtyFlags, DirtyState, EngineError, EngineResult, FramePipelineError,
    FramePipelineOptions, GraphicsBudget, GraphicsFramePlan, HandleArena, HitRegion, HitTestIndex,
    HitTestResult, IntrinsicMeasurementCache, IntrinsicMeasurementLimits,
    IntrinsicMeasurementStats, InvalidationRevision, LayoutAdapter, LayoutCache, LayoutError,
    LayoutLimits, LayoutOverlay, LayoutRequest, LayoutResult, LayoutScrollIntent, LayoutViewport,
    LayoutVisibleChildAnchor, LayoutWorkStats, MAX_HIT_REGIONS, NodeKind, NodeSnapshot,
    NodeSnapshotRef, PixelGeometry, RasterPromotionProfile, RelationshipNode, RenderCache,
    RenderCacheKey, RenderCacheStats, StyleCacheContext, StyleCacheNodeIdentity, StyleCatalog,
    StyleLocalVariantContext, StyleProgram, StyleProgramId, StyleTheme,
};
#[cfg(feature = "unsent-mutations")]
use crate::{
    StyleDynamicClassCompiler, StyleIR, StyleLocalStateKey, StyleRelationshipKind,
    StyleRelationshipPredicate,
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
    /// Shaped cell text by node, so an unchanged node is not shaped again; shared by clones for
    /// the same reason as `raster_cache`.
    text_frames: std::rc::Rc<std::cell::RefCell<crate::frame_pipeline::TextFrameCache>>,
    /// Opt-in phase timing and frame-producer observations; disarmed by default.
    diagnostics: crate::FrameDiagnostics,
}

impl Engine {
    /// Inspect bounded media failures without changing layout or frame state.
    pub fn rich_media_diagnostics(&self) -> Vec<crate::RichMediaDiagnostic> {
        crate::rich_media_diagnostics::collect(&self.state)
    }
}

std::thread_local! {
    static ENGINE_STATE_CLONE_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl Clone for Engine {
    fn clone(&self) -> Self {
        record_engine_state_clone_for_test();

        Self {
            state: self.state.clone(),
            text_fonts: std::rc::Rc::clone(&self.text_fonts),
            raster_cache: std::rc::Rc::clone(&self.raster_cache),
            text_frames: std::rc::Rc::clone(&self.text_frames),
            diagnostics: self.diagnostics,
        }
    }
}

pub(crate) fn record_engine_state_clone_for_test() {
    ENGINE_STATE_CLONE_COUNT.with(|count| count.set(count.get().saturating_add(1)));
}

/// Return how many times the engine state has been cloned on this thread.
pub fn engine_state_clone_count_for_test() -> usize {
    ENGINE_STATE_CLONE_COUNT.with(std::cell::Cell::get)
}

/// Whether layout is solved in cells or fractions of a pixel; see `Engine::set_pixel_layout`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) enum LayoutGrid {
    #[default]
    Cells,
    Pixels,
}

/// Whether the terminal draws `textScale` text itself; see `Engine::set_text_sizing`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) enum TextSizing {
    #[default]
    Off,
    On,
}

/// Whether graphics or cells draw the terminal's frames; see `Engine::set_pixel_route`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) enum FrameRoute {
    #[default]
    Graphics,
    Cells,
}

/// Retained engine state: the node tree, handles and derived indexes.
#[derive(Clone, Debug)]
pub struct EngineState {
    limits: Limits,
    retained_node_limit: usize,
    pub(crate) nodes: NodeMap,
    pub(crate) roots: Vec<NodeId>,
    session: Option<SessionId>,
    handles: Option<HandleArena>,
    detached: BTreeSet<NodeId>,
    hit_test: HitTestIndex,
    /// Nodes the running batch took out of the tree and `hit_test` still holds.
    unhittable: Vec<NodeId>,
    intrinsic_measurements: IntrinsicMeasurementCache,
    layout_cache: LayoutCache,
    pending_scroll_intents: BTreeSet<LayoutScrollIntent>,
    layout_revision: InvalidationRevision,
    /// The callback token given last; `None` while no node ever got one.
    last_callback: Option<sytui_protocol::CallbackToken>,
    /// Measured terminal cell size where frames draw pixels; `None` where they draw cells only.
    pub(crate) cell_pixel_metrics: Option<crate::PixelDimensions>,
    /// The cell size the terminal's window size gives, for layout where frames draw cells only.
    pub(crate) reported_cell: Option<crate::PixelDimensions>,
    /// What draws this terminal's frames; a measured cell alone does not say.
    pub(crate) frame_route: FrameRoute,
    /// The terminal's own default foreground and background; `None` where it reported none.
    pub(crate) default_colors: [Option<[u8; 3]>; 2],
    /// Whether frames draw display typography as pixels, so layout reserves its shaped widths.
    /// Off, every text is laid out one column per character, as cells draw it.
    pub(crate) pixel_text: bool,
    /// What layout is solved in where pixels draw the text.
    pub(crate) layout_grid: LayoutGrid,
    /// Whether `textScale` text is drawn by the terminal at twice the size, so layout reserves
    /// two rows and doubled columns for it. Off, it is laid out at one cell like other text.
    pub(crate) text_sizing: TextSizing,
    render_cache: RenderCache,
    last_composite: Option<crate::CompositeFrame>,
    last_graphics: Option<GraphicsFramePlan>,
    pub(crate) native_text_sources: native_text_cache::NativeTextSourceCache,
    pub(crate) decoded_images: crate::retained_render::image_producer::ImageCache,
    last_transaction: Option<sytui_protocol::TransactionId>,
    revision: InvalidationRevision,
    style_programs: BTreeMap<StyleProgramId, StyleProgram>,
    programs: crate::ProgramStore,
    program_eval: crate::ProgramEval,
    /// Styles resolved from program sets; a clone shares them, as entries are keyed by all that
    /// decides them.
    resolved_styles: std::rc::Rc<std::cell::RefCell<programs::ResolvedStyleCache>>,
    scroll_feel: crate::ScrollFeel,
    /// Where the containers this commit scrolled by itself stood before, by node, generation and
    /// axis.
    scroll_origins: BTreeMap<(NodeId, u64, crate::ScrollAxis), u32>,
    /// Nodes that ever carried `scrollId` or `scrollThumbFor`; entries of deleted or changed nodes are skipped.
    scroll_links: BTreeSet<NodeId>,
    /// The nodes that carry `data-exiting`.
    exiting: BTreeSet<NodeId>,
    #[cfg(feature = "unsent-mutations")]
    style_compiler: Option<StyleDynamicClassCompiler<'static>>,
    style_cache_context: StyleCacheContext,
    style_evidence: style_evidence::StyleEvidence,
    /// The shared list `style_evidence` was last replaced from, while nothing else has
    /// edited the map since: replacing it from that same list again changes nothing.
    style_state_source:
        Option<std::sync::Arc<Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>>>,
    style_context_changed: bool,
    style_state_changed: bool,
    /// Counts restyles that moved what a pointer hits: stacking, visibility or `pointer-events`.
    hit_style_revision: u64,
    /// How the cell route moved the placements of the last solve for `translate`.
    cell_offsets: Vec<snapshot::CellOffset>,
    /// The scroll anchors of the moved boxes; empty while nothing is moved.
    cell_anchors: Vec<LayoutVisibleChildAnchor>,
    style_theme: StyleTheme,
    style_capture: Option<style_capture::StyleCaptureState>,
    #[cfg(feature = "unsent-mutations")]
    authoring: crate::StyleAuthoringState,
    #[cfg(feature = "unsent-mutations")]
    custom_paint_registry: crate::CustomPaintRegistry,
}

impl EngineState {
    /// Borrow one retained node for mutation, un-sharing it from any clone first.
    pub(crate) fn node_mut(&mut self, id: NodeId) -> Option<&mut RetainedNode> {
        self.nodes.get_mut(&id).map(std::sync::Arc::make_mut)
    }
}

#[cfg(feature = "unsent-mutations")]
mod authoring;
#[cfg(test)]
mod authoring_tests;
#[cfg(test)]
mod incremental_mapping_tests;
mod inheritance;
mod model;
mod mutation;
mod native_text_cache;
mod node_map;
pub(crate) use node_map::NodeMap;
#[cfg(test)]
mod program_evidence_tests;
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
mod style_evidence;
#[cfg(test)]
mod style_evidence_tests;
#[cfg(feature = "unsent-mutations")]
mod style_rich;
mod traversal;
mod validation;

pub use snapshot::{ComputedLength, ComputedValue, FrameBaseline};
#[cfg(feature = "unsent-mutations")]
pub use style_capture::StyleClassProducer;
pub use style_capture::{StyleClassCapture, StyleMergeProducer};
