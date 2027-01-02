//! Retained tree, retained render, layout mapping, rich media and the cell backend for the retained UI engine
#![deny(missing_docs)]

mod frame_pipeline;
mod layout_mapping;
mod node;
mod node_compact;
mod retained_render;
pub mod rich_media;
mod rich_media_diagnostics;
mod scroll_thumb;
#[cfg(test)]
mod style_programs_tests;
mod tree;

use sytui_engine_core::{
    BTREE_NODE_ALLOCATION_FLOOR, Chunk, ChunkedMap, DirtyFlags, DirtyState, EngineError,
    EngineErrorKind, EngineResult, GraphicsResourceContentHash, HandleArena, InvalidationRevision,
    RichStyleBudget, RichStyleMeasure, RichStyleScope, Span, Stage, VisitStage, count_visits,
    release_rich, reserve_rich, reserve_rich_vector, vector_bytes,
};
use sytui_engine_css::style_css;
#[cfg(test)]
use sytui_engine_frame::ScreenPoint;
use sytui_engine_frame::{
    AnsiColor, AnsiColorDepth, AnsiStyle, AnsiStyleTable, COMPACT_STYLE_MARKER, CommittedFrame,
    CompactColor, CompositeClip, CompositeFrame, DefaultColors, Fade, FrameDiagnostics,
    FramePaintSnapshot, FramePhase, FramePhaseTrace, FramePipelineError, FramePipelineOptions,
    FrameProducerInspection, FrameWarning, HitRegion, HitTestIndex, HitTestResult, PaintSurface,
    RasterCanvas, RasterClipShape, RenderCache, RenderCacheKey, RenderCacheStats, ScreenSelection,
    SelectionColors, SentText, UnderlineStyle, Veil, VisualLayer, ansi_rgb, ansi_text_color,
    clip_mask, compact_color, compact_palette_style, compact_reverse_style, compact_rgb_style,
    compact_style_from_parts, compose, finish_frame, property_text, shadow_effect_bounds,
    truecolor_rgba, with_text_scale2, without_text_scale,
};
#[cfg(test)]
use sytui_engine_graphics::*;
use sytui_engine_graphics::{
    CellInterior, CrossPlaneClipChain, CrossPlaneLogicalVisibility, GraphicsBudget,
    GraphicsBudgetArithmetic, GraphicsBudgetError, GraphicsDeferral, GraphicsFramePlacement,
    GraphicsFramePlan, GraphicsFramePlanError, GraphicsFrameResource,
    MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, NoGraphicsDeferral, PictureCaret, PixelGeometry,
    PixelPlacement, PixelRect, RgbaSurface, plan_cross_plane_damage,
};
use sytui_engine_inspection::StyleMergeInspection;
#[cfg(test)]
use sytui_engine_inspection::*;
#[cfg(feature = "unsent-mutations")]
use sytui_engine_inspection::{
    ResolvedStyleInspection, StyleInspectionError, StyleInspectionProjectionPlan,
    VariantInspectionSnapshot, build_canonical_projection, inspect_token_variants,
    plan_canonical_projection,
};
use sytui_engine_layout::{
    DrawnBox, DrawnRegion, InlineFragment, IntrinsicMeasurementCache, IntrinsicMeasurementLimits,
    IntrinsicMeasurementStats, LayoutAdapter, LayoutAlign, LayoutAspectRatio, LayoutAutoMargin,
    LayoutAxis, LayoutCache, LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutContentSize,
    LayoutContentSizes, LayoutDisplay, LayoutError, LayoutErrorKind, LayoutGridArea,
    LayoutGridAreas, LayoutGridBound, LayoutGridFlow, LayoutGridLine, LayoutGridNamedArea,
    LayoutGridRepeat, LayoutGridTemplate, LayoutGridTrack, LayoutInlineFlow, LayoutInset,
    LayoutInsets, LayoutJustify, LayoutLength, LayoutLimits, LayoutMargin, LayoutNode,
    LayoutOverflow, LayoutOverflowWrap, LayoutOverlay, LayoutOverlayGeometry, LayoutOverlayRule,
    LayoutPlacement, LayoutPlacements, LayoutPosition, LayoutPositionInsets, LayoutRect,
    LayoutRequest, LayoutResult, LayoutScroll, LayoutScrollAsk, LayoutScrollAxes,
    LayoutScrollIntent, LayoutScrollSnap, LayoutShift, LayoutSize, LayoutSnapAlign, LayoutText,
    LayoutTextAlign, LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutTransform,
    LayoutUnits, LayoutUsedBox, LayoutUsedLength, LayoutViewport, LayoutVisibleChildAnchor,
    LayoutWhiteSpace, LayoutWordBreak, LayoutWorkStats, LineMeasure, MAX_HIT_REGIONS,
    MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_GRID_TRACKS, MAX_LAYOUT_NODES,
    MAX_LAYOUT_TOTAL_NODES, MappingBase, PERCENT_BASIS_POINTS_PER_HUNDRED, PixelDimensions,
    ScrollAxis, ScrollCommand, ScrollFeel, ScrollOffsetRequest, ScrollRevealMove, TextMeasure,
    mirrored_mark, paint_text, right_to_left_parts,
};
#[cfg(test)]
use sytui_engine_paint::*;
use sytui_engine_paint::{
    BorderEdge, BorderLineStyle, CornerRadii, CornerRadius, CustomPaintCellFallback,
    CustomPaintFallback, CustomPaintNode, Gradient, GradientShape, GradientStop, Image,
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_WORK,
    NativeTextAnchor, NativeTextPolicy, NativeTextSource, NearbyEntries, PaintClip, PaintClipChain,
    PaintClipShape, PaintClipSpace, PaintColor, PaintContextId, PaintError, PaintIR, PaintNode,
    PaintOrder, PaintOrderEntry, PaintPoint, PaintRect, PaintResourceRef, PaintStackingContext,
    PaintStackingContextKind, PaintStackingScope, PaintTextRange, PaintTransform, PaletteColor,
    Path, PathCommand, RGBA_BYTES_PER_PIXEL, RasterPromotionContext, RasterPromotionPlan,
    RasterPromotionProfile, RasterPromotionReason, Rect, RoundedRect, Shadow, StackingMetadata,
    arcs_clear_of, canvas_path, corner_squares, glyph, is_known, path, style_color,
};
#[cfg(feature = "unsent-mutations")]
use sytui_engine_paint::{
    CustomPaintCapability, CustomPaintGeometry, CustomPaintPathCommand, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemanticRole,
    CustomPaintSemantics,
};
#[cfg(test)]
use sytui_engine_style::*;
use sytui_engine_style::{
    CSS_INHERIT_BACKGROUND, CellMetrics, GradientDirection, MAX_STYLE_UNIT_DEPTH, OpacityIntent,
    ROOT_THEME_SCOPE, ResolvedStyleLength, SpacingRounding, StyleBorder, StyleCatalog,
    StyleCatalogIdentity, StyleError, StyleIR, StyleLayout, StyleLength, StyleLocalStateKey,
    StyleLocalVariantContext, StylePaint, StyleResolutionContext, StyleTheme, StyleUnitAxis,
    StyleUnitErrorKind, ThemeRead, ThemeScopeId, btree_entry_bytes,
};
#[cfg(feature = "unsent-mutations")]
use sytui_engine_style::{
    StyleAssignmentCause, StyleAssignmentInspection, StyleAssignmentRecorder, StyleColorDepth,
    StyleLocalVariantPredicate, StylePropertyId, StyleSemanticColor, StyleValue,
    StyleValueProvenance, UtilityVariantPrefix, canonical_style_catalog, tokenize_utility_list,
};
#[cfg(test)]
use sytui_engine_style_runtime::*;
use sytui_engine_style_runtime::{
    ConditionError, ConditionNodeEvidence, ConditionState, ConditionTarget, FLEX_ONLY_PROPERTIES,
    InheritedPrograms, MAX_CONTAINER_UPDATES_PER_FRAME, MAX_STYLE_PROGRAMS, OwnedProgramRecord,
    ProgramEnvironment, ProgramEval, ProgramStore, ProgramStyleStats, RelationshipNode,
    SHADOW_KEYS, StyleCacheContext, StyleCacheNodeIdentity, StyleDiagnostic, StyleProgram,
    StyleProgramId, StyleRelationshipMutation, WRITING_DIRECTION, cascade_rank, condition_evidence,
    project_winners,
};
#[cfg(feature = "unsent-mutations")]
use sytui_engine_style_runtime::{
    StyleAuthoringContext, StyleAuthoringNode, StyleAuthoringState, StyleAuthoringTheme,
    StyleDynamicClassCompiler, StyleRelationshipKind, StyleRelationshipPredicate, activate_prefix,
    compile_style_authoring, compile_style_relationship_variants,
};
use sytui_engine_text::{
    CellSpan, CursorShape, DecodedImage, FontFamily, FontRequest, FontSystem, GlyphAtlas,
    ImageDecodeError, ImageDecodeLimits, MAX_LINE_COLUMNS, MAX_TEXT_CELLS, MAX_TEXT_ROWS,
    MAX_UNICODE_INPUT_BYTES, RasterText, RowSeat, ShapeError, ShapedText, SourceMapRange,
    TextAlign, TextCursor, TextFrame, TextLayoutOptions, TextRun, TextRunBuffer, TextRunError,
    TextSelection, TextStyle, UnicodeClusterKind, UnicodeProfile, decode_image,
    default_unicode_profile, is_line_break, pixels_draw, rasterize, segment_utf8, try_segment_utf8,
    validate_unicode_profile,
};

pub use node::{NodeKind, NodeSnapshot, NodeSnapshotRef};
pub use retained_render::{
    HalfRows, PaintLevels, PictureDemand, PixelCacheStats, RasterCacheStats,
};
pub use rich_media_diagnostics::RichMediaDiagnostic;
pub use scroll_thumb::ScrollThumbEdit;
pub use sytui_engine_text::{CacheCounters, prepare_installed_fonts};
#[cfg(feature = "unsent-mutations")]
pub use tree::StyleClassProducer;
pub use tree::{
    ComputedLength, ComputedValue, DrawnHit, Engine, FrameBaseline, StyleClassCapture,
    StyleMergeProducer, StyleStates,
};

// For sibling crates only; `sytui-engine` does not re-export these.
pub use tree::EngineState;
pub use tree::engine_state_clone_count_for_test;
