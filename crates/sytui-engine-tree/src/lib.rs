//! Retained tree, retained render, layout mapping, rich media, modal focus and the cell backend for the retained UI engine

mod frame_pipeline;
mod layout_mapping;
mod modal_focus;
mod node;
mod node_compact;
mod retained_render;
pub mod rich_media;
mod rich_media_diagnostics;
mod scroll_thumb;
#[cfg(test)]
mod style_programs_tests;
mod tree;

#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_core::*;
use sytui_engine_core::{
    BTREE_NODE_ALLOCATION_FLOOR, DirtyFlags, DirtyState, EngineError, EngineErrorKind,
    EngineResult, GraphicsResourceContentHash, HandleArena, InvalidationRevision,
    InvalidationState, RichStyleBudget, RichStyleMeasure, RichStyleScope, Span, Stage,
    release_rich, reserve_rich, reserve_rich_vector, vector_bytes,
};
use sytui_engine_css::style_css;
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_frame::*;
use sytui_engine_frame::{
    AnsiColor, AnsiColorDepth, AnsiStyleTable, COMPACT_STYLE_MARKER, CommittedFrame, CompactColor,
    CompositeClip, CompositeFrame, Fade, FrameDiagnostics, FramePaintSnapshot, FramePhase,
    FramePhaseTrace, FramePipelineError, FramePipelineOptions, FrameProducerInspection,
    FrameWarning, HitRegion, HitTestIndex, HitTestResult, MAX_SCREEN_MEMORY_BYTES, PaintSurface,
    RasterCanvas, RasterClipShape, RenderCache, RenderCacheKey, RenderCacheStats, VisualLayer,
    clip_mask, compact_color, compact_palette_style, compact_reverse_style, compact_rgb_style,
    compact_style_from_parts, compose, finish_frame, property_text, shadow_effect_bounds,
    truecolor_rgba,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_graphics::*;
use sytui_engine_graphics::{
    CellInterior, CrossPlaneClipChain, CrossPlaneLogicalVisibility, GraphicsBudget,
    GraphicsBudgetArithmetic, GraphicsBudgetError, GraphicsDeferral, GraphicsFramePlacement,
    GraphicsFramePlan, GraphicsFramePlanError, GraphicsFrameResource,
    MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, NoGraphicsDeferral, PixelGeometry, PixelRect, RgbaSurface,
    plan_cross_plane_damage,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_inspection::*;
use sytui_engine_inspection::{
    ResolvedStyleInspection, StyleInspectionError, StyleInspectionProjectionPlan,
    StyleMergeInspection, VariantInspectionSnapshot, build_canonical_projection,
    inspect_token_variants, plan_canonical_projection,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_layout::*;
use sytui_engine_layout::{
    FocusGeometryErrorKind, FocusTarget, GeometryFailure, GeometryLookup,
    IntrinsicMeasurementCache, IntrinsicMeasurementLimits, IntrinsicMeasurementStats,
    LayoutAdapter, LayoutAlign, LayoutAspectRatio, LayoutAutoMargin, LayoutAxis, LayoutCache,
    LayoutDisplay, LayoutError, LayoutErrorKind, LayoutGridArea, LayoutGridBound, LayoutGridFlow,
    LayoutGridLine, LayoutGridTrack, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength,
    LayoutLimits, LayoutMargin, LayoutNode, LayoutOverflow, LayoutOverflowWrap, LayoutOverlay,
    LayoutPlacement, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutResult,
    LayoutScrollIntent, LayoutSize, LayoutText, LayoutTextPolicy, LayoutTextTransform,
    LayoutTextWrap, LayoutViewport, LayoutVisibleChildAnchor, LayoutWhiteSpace, LayoutWordBreak,
    LayoutWorkStats, MAX_FOCUS_DEPTH, MAX_HIT_REGIONS, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION,
    MAX_LAYOUT_GRID_TRACKS, MAX_LAYOUT_NODE_CAPACITY, MAX_LAYOUT_NODES, MappingBase,
    PERCENT_BASIS_POINTS_PER_HUNDRED, PixelDimensions, ScrollCommand, ScrollFeel, ScrollRevealMove,
    ScrollRowRequest, geometry_eligible, paint_text, validate_owners, validate_placement,
    validate_target,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_paint::*;
use sytui_engine_paint::{
    BorderEdge, BorderLineStyle, CornerRadii, CustomPaintCapability, CustomPaintCellFallback,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintNode, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry,
    CustomPaintSemanticRole, CustomPaintSemantics, Gradient, GradientShape, GradientStop, Image,
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_WORK,
    NativeTextAnchor, NativeTextPolicy, NativeTextSource, PaintClip, PaintClipChain,
    PaintClipShape, PaintClipSpace, PaintColor, PaintContextId, PaintError, PaintIR, PaintNode,
    PaintOrder, PaintOrderEntry, PaintPoint, PaintRect, PaintResourceRef, PaintStackingContext,
    PaintStackingContextKind, PaintStackingScope, PaintTextRange, PaintTransform, PaletteColor,
    Path, PathCommand, RGBA_BYTES_PER_PIXEL, RasterPromotionContext, RasterPromotionPlan,
    RasterPromotionProfile, RasterPromotionReason, Rect, RoundedRect, Shadow, StackingMetadata,
    arcs_clear_of, canvas_path, corner_squares, is_known, path, style_color,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_style::*;
use sytui_engine_style::{
    CSS_INHERIT_BACKGROUND, GradientDirection, MAX_STYLE_UNIT_DEPTH, OpacityIntent,
    ROOT_THEME_SCOPE, ResolvedStyleLength, StyleAssignmentCause, StyleAssignmentInspection,
    StyleAssignmentRecorder, StyleBorder, StyleCatalog, StyleCatalogIdentity, StyleColorDepth,
    StyleError, StyleIR, StyleLayout, StyleLength, StyleLocalStateKey, StyleLocalVariantContext,
    StyleLocalVariantPredicate, StylePaint, StylePropertyId, StyleResolutionContext,
    StyleSemanticColor, StyleTheme, StyleUnitAxis, StyleUnitErrorKind, StyleValue,
    StyleValueProvenance, ThemeScopeId, UtilityVariantPrefix, btree_entry_bytes,
    canonical_style_catalog, tokenize_utility_list,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_style_runtime::*;
use sytui_engine_style_runtime::{
    ConditionError, ConditionState, ConditionTarget, FLEX_ONLY_PROPERTIES, InheritedPrograms,
    MAX_CONTAINER_UPDATES_PER_FRAME, MAX_STYLE_PROGRAMS, OwnedProgramRecord, ProgramEnvironment,
    ProgramEval, ProgramStore, ProgramStyleStats, RelationshipNode, SHADOW_KEYS,
    StyleAuthoringContext, StyleAuthoringNode, StyleAuthoringState, StyleAuthoringTheme,
    StyleCacheContext, StyleCacheNodeIdentity, StyleDiagnostic, StyleDynamicClassCompiler,
    StyleProgram, StyleProgramId, StyleRelationshipKind, StyleRelationshipMutation,
    StyleRelationshipPredicate, activate_prefix, cascade_rank, compile_style_authoring,
    compile_style_relationship_variants, condition_evidence, project_winners,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_text::*;
use sytui_engine_text::{
    CellGrid, CellSpan, CursorShape, DecodedImage, FontFamily, FontRequest, FontSystem, GlyphAtlas,
    ImageDecodeError, ImageDecodeLimits, MAX_TEXT_CELLS, MAX_TEXT_ROWS, MAX_UNICODE_INPUT_BYTES,
    ShapeError, SourceMapRange, TextAlign, TextCell, TextCursor, TextFrame, TextLayoutOptions,
    TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle, UnicodeClusterKind,
    UnicodeProfile, decode_image, default_unicode_profile, rasterize, segment_utf8,
    try_segment_utf8, validate_unicode_profile,
};

pub use modal_focus::{
    ModalCapture, ModalEntry, ModalEscape, ModalFocusPolicy, ModalFocusScene, ModalGraph,
    ModalInvoker, ModalOperation, ModalPolicyError, ModalProvenance, ModalReturn, ModalScope,
    ModalWorkspace,
};
pub use node::{NodeKind, NodeSnapshot, NodeSnapshotRef};
pub use retained_render::RasterCacheStats;
pub use rich_media_diagnostics::RichMediaDiagnostic;
pub use scroll_thumb::ScrollThumbEdit;
pub use tree::{Engine, FrameBaseline, StyleClassCapture, StyleClassProducer, StyleMergeProducer};

// Sibling seam, not re-exported by `sytui-engine`.
pub use tree::EngineState;
pub use tree::engine_state_clone_count_for_test;
