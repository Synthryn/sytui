//! Framework-neutral retained UI engine entry surface.

mod cell_lowering;
mod committed_frame;
mod compositor;
#[cfg(test)]
mod config;
mod container_query;
mod cross_plane_clip;
mod custom_paint;
mod custom_surface;
mod error;
mod focus;
mod frame_diff;
mod frame_pipeline;
mod frame_trace;
mod graphics_budget;
mod graphics_content_hash;
mod graphics_frame;
mod grid;
mod grid_intrinsic;
mod grid_placement;
mod handles;
mod headless;
mod hit_test;
pub mod icons;
mod image_decode;
mod inspection;
mod interaction_rect;
mod invalidation;
mod layout;
mod layout_mapping;
mod line_layout;
mod modal_focus;
mod motion;
mod motion_interpolation;
mod node;
mod node_compact;
mod paint;
#[cfg(feature = "perf-spans")]
pub mod perf_spans;
#[cfg(not(feature = "perf-spans"))]
mod perf_spans;
mod pixel_geometry;
mod raster;
mod raster_promotion;
mod render;
mod render_cache;
mod responsive_variant;
mod retained_render;
mod rgba_limits;
mod rgba_surface;
pub mod rich_media;
mod rich_media_diagnostics;
pub use rich_media_diagnostics::RichMediaDiagnostic;
mod rich_style_budget;
mod runtime;
mod screen;
mod scroll_feel;
mod scroll_thumb;
mod style_assignment;
mod style_authoring;
mod style_authoring_data;
mod style_cache;
mod style_cascade;
mod style_catalog;
pub mod style_css;
mod style_dynamic;
mod style_environment;
mod style_extensions;
mod style_ir;
mod style_local_variants;
mod style_parameters;
mod style_program;
mod style_programs;
mod style_registry;
mod style_relationship_variants;
mod style_responsive_threshold;
mod style_theme;
mod style_units;
mod style_utility;
mod style_value_compiler;
mod style_value_residency;
mod text_cache;
mod text_delta;
mod text_raster;
mod text_runs;
mod tree;
mod unicode;

pub use committed_frame::{CommittedFrame, FramePipelineError, FramePipelineOptions, FrameWarning};
pub use compositor::{
    CompositeClip, CompositeFrame, CompositorError, MAX_COMPOSITE_BACKGROUND_OVERDRAW,
    PaintSurface, compose,
};
pub use container_query::{
    ContainerIdentity, ContainerQuery, ContainerQueryAxis, ContainerQueryContainer,
    ContainerQueryDependency, ContainerQueryDependencyKind, ContainerQueryDiagnostic,
    ContainerQueryError, ContainerQueryErrorKind, ContainerQueryEvaluation, ContainerQueryLimits,
    ContainerQueryMeasurement, ContainerQueryPredicate, ContainerQueryResolver,
    ContainerQueryResult, ContainerQueryRuntime, ContainerQueryState, ContainerQueryTarget,
    MAX_CONTAINER_QUERY_CONTAINERS, MAX_CONTAINER_QUERY_NAME_BYTES, MAX_CONTAINER_QUERY_PASSES,
    MAX_CONTAINER_QUERY_PREDICATES, MAX_CONTAINER_QUERY_QUERIES, QueryContainerMeasurement,
};
pub use cross_plane_clip::{
    CrossPlaneClipChain, CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask,
    CrossPlaneClipResult, CrossPlaneClipVisibility, CrossPlaneDamage, CrossPlaneDamageKind,
    CrossPlaneDamagePlan, CrossPlaneDamagePlanner, CrossPlaneLogicalVisibility,
    CrossPlaneVisibility, CrossPlaneVisibilityBinding, MAX_CROSS_PLANE_CLIPS,
    MAX_CROSS_PLANE_DAMAGE_NODES, MAX_CROSS_PLANE_DAMAGE_REGIONS, MAX_CROSS_PLANE_MASK_BYTES,
    MAX_CROSS_PLANE_MASK_DEPTH, MAX_CROSS_PLANE_MASK_PIXELS, MAX_CROSS_PLANE_MASK_WORK_PIXELS,
    ResolvedCrossPlaneClip, RoundedClipMask, RoundedClipVisibility, cross_plane_damage,
    damage_bounds, damage_regions, plan_cross_plane_damage, resolve_clip_chain,
    resolve_clip_chain_with_mask, resolve_cross_plane_clip, resolve_cross_plane_clip_with_mask,
};
pub use custom_paint::{
    CURRENT_CUSTOM_PAINT_REVISION, CUSTOM_PAINT_CONTRACT_ID, CustomPaintAuthority,
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintError, CustomPaintErrorKind,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintId, CustomPaintNode,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration,
    CustomPaintRegistry, CustomPaintSemanticRole, CustomPaintSemantics, CustomPaintUsage,
    MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES, MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES,
    MAX_CUSTOM_PAINT_LIST_TEXT_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_REGISTRATIONS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES,
};
pub use custom_surface::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceError, CustomSurfaceErrorKind,
    CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput,
    CustomSurfaceRenderOutput, CustomSurfaceRunInput, CustomSurfaceRunOutput, CustomSurfaceSpan,
    CustomSurfaceStyle, MAX_CUSTOM_SURFACE_CELLS, MAX_CUSTOM_SURFACE_DIMENSION,
    MAX_CUSTOM_SURFACE_METADATA_BYTES, MAX_CUSTOM_SURFACE_OUTPUT_SPANS, MAX_CUSTOM_SURFACE_RUNS,
    MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES, MAX_CUSTOM_SURFACE_TEXT_BYTES,
    MAX_CUSTOM_SURFACE_TEXT_UNITS, render_custom_surface,
};
pub use error::{EngineError, EngineErrorKind};
pub use focus::{
    FocusCandidate, FocusDirection, FocusGeometry, FocusGeometryError, FocusGeometryErrorKind,
    FocusQuery, FocusScrollAdjustment, FocusScrollDelta, FocusTarget, MAX_FOCUS_DEPTH,
    MAX_FOCUS_TARGETS,
};
pub use frame_diff::{
    DiffOperation, FrameDiff, FrameDiffError, MAX_FRAME_DIFF_OPERATIONS, SpanPatch,
    SpanReplacement, StyleSpanReplacement, diff_frames,
};
pub use frame_trace::{
    FRAME_PHASE_COUNT, FrameCompactObservation, FrameEncoderObservation, FrameLayoutObservation,
    FramePhase, FramePhaseNanos, FramePhaseTrace, FrameProducerInspection,
};
pub use graphics_budget::{
    GraphicsBudget, GraphicsBudgetArithmetic, GraphicsBudgetError, GraphicsBudgetErrorKind,
    GraphicsBudgetLimit, GraphicsFrameLimits, MAX_GRAPHICS_DAMAGE_REGIONS,
    MAX_GRAPHICS_DECODED_BYTES, MAX_GRAPHICS_ENCODED_BYTES, MAX_GRAPHICS_HEIGHT,
    MAX_GRAPHICS_IN_FLIGHT_UPLOADS, MAX_GRAPHICS_INFLIGHT_UPLOADS, MAX_GRAPHICS_PIXELS,
    MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES, MAX_GRAPHICS_SURFACES, MAX_GRAPHICS_WIDTH,
};
pub use graphics_content_hash::{GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsResourceContentHash};
pub use graphics_frame::{
    GraphicsDeferral, GraphicsFrameCrop, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, GraphicsFramePlanErrorKind, GraphicsFrameResource,
    MAX_GRAPHICS_FRAME_BYTES, MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, MAX_GRAPHICS_FRAME_PLACEMENTS,
    MAX_GRAPHICS_FRAME_RESOURCES, MAX_GRAPHICS_FRAME_SURFACES, NoGraphicsDeferral,
};
pub use grid::{
    GridBox, GridError, GridErrorKind, GridLimits, GridPlan, GridPlanner, GridTrack, GridTrackBox,
    GridTrackDefinition, GridTrackPlan, GridTrackPlanner, MAX_GRID_NESTING, MAX_GRID_REPEAT,
    MAX_GRID_TRACKS, plan_grid, plan_grid_tracks,
};
pub use grid_intrinsic::{
    GridContentContribution, GridIntrinsicCache, GridIntrinsicCacheKey, GridIntrinsicCacheStats,
    GridIntrinsicConstraints, GridIntrinsicContribution, GridIntrinsicError,
    GridIntrinsicErrorKind, GridIntrinsicIdentity, GridIntrinsicItem, GridIntrinsicKey,
    GridIntrinsicLimits, GridIntrinsicMeasure, GridIntrinsicMeasurement, GridIntrinsicMeasurer,
    GridIntrinsicPlan, GridIntrinsicPlanner, GridIntrinsicSolveStats, GridTrackContribution,
    MAX_GRID_INTRINSIC_ENTRIES, MAX_GRID_INTRINSIC_ITEMS, MAX_GRID_INTRINSIC_ITERATIONS,
    plan_grid_intrinsic, plan_grid_intrinsic_with_contributions,
};
pub use grid_placement::{
    GridAutoFlow, GridItem, GridLine, GridNamedArea, GridNamedAreas, GridNamedAreasInput,
    GridPlacement, GridPlacementBox, GridPlacementError, GridPlacementErrorKind, GridPlacementItem,
    GridPlacementLimits, GridPlacementLine, GridPlacementPlan, GridPlacementPlanner,
    GridPlacementSpec, GridPlacementValue, MAX_GRID_IMPLICIT_TRACKS, MAX_GRID_NAMED_AREAS,
    MAX_GRID_PLACEMENT_ITEMS, MAX_GRID_PLACEMENT_SPAN, MAX_GRID_PLACEMENT_TRACKS,
    plan_grid_placement, plan_grid_placements,
};
pub use handles::HandleArena;
pub use headless::{HeadlessEngine, HeadlessError, HeadlessFrame};
pub use hit_test::{
    HitRegion, HitTestIndex, HitTestResult, PointerEvents, ScrollOffset, VisualLayer,
};
pub use image_decode::{DecodedImage, ImageDecodeError, ImageDecodeLimits, decode_image};
pub use inspection::{
    CURRENT_STYLE_INSPECTION_REVISION, DamageInspection, GraphicsInspectionSnapshot,
    MAX_STYLE_ASSIGNMENT_CONTRIBUTORS, MAX_STYLE_ASSIGNMENT_ENTRIES, MAX_STYLE_INSPECTION_CONTEXTS,
    MAX_STYLE_INSPECTION_DIAGNOSTICS, MAX_STYLE_INSPECTION_NODES, MAX_STYLE_INSPECTION_PROPERTIES,
    MAX_STYLE_INSPECTION_REGIONS, MAX_STYLE_INSPECTION_VARIANTS, MAX_STYLE_MERGE_NAME_BYTES,
    PaintContextInspection, PaintIRInspectionSnapshot, PaintInspectionSnapshot,
    PaintNodeInspection, PaintPromotionFallbackInspection, PaintPromotionInspection,
    PaintResourceInspection, PaintTextSourceCategory, ResolvedStyleInspection,
    StyleAssignmentCause, StyleAssignmentEntry, StyleAssignmentInspection,
    StyleDegradationInspection, StyleInspectionDiagnostic, StyleInspectionError,
    StyleInspectionErrorKind, StyleInspectionProjectionPlan, StyleInspectionSnapshot,
    StyleLengthInspection, StyleMergeEntry, StyleMergeInspection, StyleMergeSource,
    StyleProgramSourceInspection, StyleProgramSourceKind, StylePropertyInspection,
    StyleValueInspection, StyleVariantInspection, StyleVariantInspectionSnapshot,
    StyleVariantInspectionSource, StyleWinnerInspection, VariantInspectionSnapshot,
    inspect_environment_variants, inspect_graphics_frame, inspect_paint, inspect_paint_ir,
    inspect_paint_ir_with_graphics, inspect_relationship_variants, inspect_resolved_style,
    inspect_responsive_variants, inspect_style, inspect_style_cascade, inspect_style_program,
    inspect_theme_style, inspect_typed_cascade, inspect_typed_style, inspect_variants,
};
pub use interaction_rect::{HitRect, InteractionRect, MAX_HIT_REGIONS};
pub use invalidation::{
    DirtyFlags, DirtyKind, DirtyState, EngineRevision, InvalidationRevision, InvalidationState,
    MAX_INVALIDATION_REVISION, NodeInvalidation,
};
pub use layout::{
    IntrinsicMeasurementCache, IntrinsicMeasurementLimits, IntrinsicMeasurementStats,
    LayoutAdapter, LayoutAlign, LayoutAspectRatio, LayoutAutoMargin, LayoutAxis, LayoutCache,
    LayoutCondition, LayoutDisplay, LayoutError, LayoutErrorKind, LayoutGrid, LayoutGridArea,
    LayoutGridBound, LayoutGridFlow, LayoutGridLine, LayoutGridTrack, LayoutInset, LayoutInsets,
    LayoutJustify, LayoutLength, LayoutLimits, LayoutMargin, LayoutNode, LayoutOverflow,
    LayoutOverflowWrap, LayoutOverlay, LayoutOverlayGeometry, LayoutPercentBounds, LayoutPlacement,
    LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutResult, LayoutScroll,
    LayoutScrollAxes, LayoutScrollIntent, LayoutSize, LayoutText, LayoutTextPolicy,
    LayoutTextTransform, LayoutTextWrap, LayoutViewport, LayoutVisibleChildAnchor,
    LayoutWhiteSpace, LayoutWordBreak, LayoutWorkStats, MAX_INTRINSIC_DEPTH, MAX_INTRINSIC_ENTRIES,
    MAX_INTRINSIC_VISITS, MAX_INTRINSIC_WEIGHT, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION,
    MAX_LAYOUT_NODES, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
pub use line_layout::{
    LineBreakOpportunity, LineLayoutError, MAX_LINE_COLUMNS, MAX_WRAP_WINDOW_ROWS, WrapWindow,
    WrapWindowRequest, WrapWindowRow, WrappedLine, hard_bound, truncate_text, truncate_to_cells,
    wrap_line_breaks, wrap_row_count, wrap_text, wrap_text_at, wrap_window,
};
pub use motion::{
    AnimationDeclaration, CompiledAnimation, CompiledKeyframes, CompiledMotionKeyframe,
    CompiledMotionProperty, CompiledMotionTimeline, CompiledMotionValue, CompiledTransition,
    KeyframeSet, MAX_MOTION_DELAY_MS, MAX_MOTION_DURATION_MS, MAX_MOTION_KEYFRAME_DECLARATIONS,
    MAX_MOTION_KEYFRAMES, MAX_MOTION_NAME_BYTES, MAX_MOTION_OFFSET, MAX_MOTION_PROPERTIES,
    MAX_MOTION_REPEAT, MAX_MOTION_TIMELINES, MotionCompileError, MotionCompileErrorKind,
    MotionCompiler, MotionDeclarations, MotionDiagnostic, MotionDiagnosticCode, MotionDirection,
    MotionEasing, MotionFill, MotionKeyframe, MotionLimits, MotionPlayState, MotionPolicy,
    MotionPropertyMode, MotionPropertyRef, MotionRepeat, MotionStatus, MotionTiming,
    MotionValueDeclaration, TransitionDeclaration, compile_keyframes, compile_motion,
    compile_transition,
};
pub use motion_interpolation::{
    MOTION_PROGRESS_MAX, MotionInterpolationError, MotionInterpolationErrorKind, MotionSample,
    MotionSampleKind, MotionSampledValue, MotionTimelinePhase, MotionTimingSample,
    ease_motion_progress, interpolate_paint_transform, interpolate_paint_transform_with_bounds,
    interpolate_style_value, sample_compiled_keyframes, sample_compiled_keyframes_at,
    sample_compiled_transition_value, sample_compiled_values, sample_motion_timing,
};
pub use node::{NodeKind, NodeSnapshot, NodeSnapshotRef};
pub use paint::{
    BorderEdge, BorderLineStyle, CellSurface, Clip, ClipChain, ClipChainNode, ClipCoordinateSpace,
    ClipId, ClipShape, ClipSpace, CornerRadii, Gradient, GradientShape, GradientStop, Image,
    MAX_GRADIENT_POSITION, MAX_PAINT_CLIP_DEPTH, MAX_PAINT_CLIPS, MAX_PAINT_CONTEXTS,
    MAX_PAINT_DEBUG_BYTES, MAX_PAINT_DEPTH, MAX_PAINT_DIMENSION, MAX_PAINT_GRADIENT_STOPS,
    MAX_PAINT_NODES, MAX_PAINT_PROMOTION_REASONS, MAX_PAINT_RESOURCES, MAX_PAINT_TEXT_BYTES,
    MAX_PAINT_TEXT_LIST_BYTES, MAX_PAINT_TEXT_LIST_RANGES, MAX_PAINT_TEXT_METADATA_BYTES,
    MAX_PAINT_TEXT_RANGES, MAX_PAINT_TRANSFORM_COMPONENT, MAX_PATH_COMMANDS, MAX_PATH_COORDINATE,
    NativeTextAnchor, NativeTextMetadata, NativeTextPolicy, NativeTextPreference, NativeTextSource,
    NativeTextSourceRange, Opacity, OpacityGroup, PAINT_TRANSFORM_IDENTITY, PATH_UNITS, PaintClip,
    PaintClipChain, PaintClipChainBuilder, PaintClipChainNode, PaintClipEntry, PaintClipId,
    PaintClipKind, PaintClipNode, PaintClipShape, PaintClipSpace, PaintColor, PaintContext,
    PaintContextEntry, PaintContextId, PaintContextItem, PaintCoordinateSpace, PaintError,
    PaintErrorKind, PaintEventIter, PaintIR, PaintIr, PaintLimits, PaintList, PaintNode,
    PaintNodeIter, PaintNodeKind, PaintOrder, PaintOrderEntry, PaintOrderError,
    PaintOrderErrorKind, PaintOrderKey, PaintPoint, PaintPromotionMetadata, PaintPromotionReason,
    PaintRect, PaintResourceId, PaintResourceKind, PaintResourceRef, PaintResourceTable,
    PaintShadow, PaintStack, PaintStacking, PaintStackingContext, PaintStackingContextKind,
    PaintStackingScope, PaintTextRange, PaintTransform, PaintTraversalEvent, PaletteColor, Path,
    PathCap, PathCommand, PathFill, PathFillRule, PathJoin, PathStroke, PromotionMetadata,
    PromotionReason, RasterPromotionMetadata, RasterPromotionReason, Rect, ResourceRef,
    RoundedRect, SemanticTextMetadata, Shadow, SourceRange, StackingContextKind, StackingMetadata,
    StackingScope, TextPromotionMetadata, TextPromotionReason, TextRenderingPolicy, TextSource,
    TextSourceRange, Transform, canvas_path,
};
pub use pixel_geometry::{
    MAX_NATIVE_TEXT_ALIGNMENT_EDGES, MAX_PIXEL_GEOMETRY_PLACEMENTS,
    NATIVE_TEXT_ALIGNMENT_TOLERANCE_PIXELS, PixelAlignmentCapture, PixelAlignmentEvidence,
    PixelBounds, PixelCaptureEdge, PixelCaptureProvenance, PixelClipVisibility, PixelDimensions,
    PixelEdgeBox, PixelEdgeSide, PixelEdgeTarget, PixelGeometry, PixelGeometryConfidence,
    PixelGeometryError, PixelGeometryErrorKind, PixelGeometryEvidence, PixelGeometryEvidenceSource,
    PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness, PixelPlacement,
    PixelRect, map_layout_to_pixels,
};
pub use raster_promotion::{
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_COMPARISONS, MAX_RASTER_PROMOTION_CONTEXTS,
    MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_REASONS, MAX_RASTER_PROMOTION_TEXT,
    MAX_RASTER_PROMOTION_TEXT_BYTES, MAX_RASTER_PROMOTION_WORK, PromotionPlan, PromotionPlanner,
    PromotionProfile, RasterPromotionCapability, RasterPromotionContext, RasterPromotionError,
    RasterPromotionErrorKind, RasterPromotionFallback, RasterPromotionFallbackReason,
    RasterPromotionLimits, RasterPromotionModalMarker, RasterPromotionPlan, RasterPromotionPlanner,
    RasterPromotionProfile, RasterPromotionSearchMatch, RasterPromotionSelection,
    RasterPromotionSupport, RasterPromotionText, plan_raster_promotions,
    plan_raster_promotions_with_modal_marker, plan_raster_promotions_with_profile,
};
pub use render::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeError, AnsiEncodeOptions, AnsiEncoder,
    AnsiFrame, AnsiFrameSpan, AnsiStyle, AnsiStyleTable, CellBackground, cell_background,
    encode_frame_diff, encode_frame_diff_with_options,
};
pub use render_cache::{
    DEFAULT_RENDER_CACHE_ENTRIES, DEFAULT_RENDER_CACHE_WEIGHT, RenderCache, RenderCacheError,
    RenderCacheKey, RenderCacheStats,
};
pub use responsive_variant::{
    ContainerVariant, MAX_RESPONSIVE_VARIANT_NAME_BYTES, MAX_RESPONSIVE_VARIANTS, ResponsiveRange,
    ResponsiveVariant, ResponsiveVariantContext, ResponsiveVariantError,
    ResponsiveVariantErrorKind, ResponsiveVariantEvaluation, ResponsiveVariantProgram,
    compile_responsive_variants,
};
pub use retained_render::RasterCacheStats;
pub use rgba_limits::{
    MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES, MAX_RGBA_SURFACE_PIXELS,
    RGBA_BYTES_PER_PIXEL,
};
pub use rgba_surface::{
    MAX_RGBA_SURFACE_BYTES, OffscreenRgbaSurface, OffscreenSurface, OffscreenSurfaceError,
    OffscreenSurfaceView, OffscreenSurfaceViewMut, RgbaSurface, RgbaSurfaceArithmetic,
    RgbaSurfaceAxis, RgbaSurfaceError, RgbaSurfaceErrorKind, RgbaSurfaceLayout, RgbaSurfaceLimit,
    RgbaSurfaceLimits, RgbaSurfaceRect, RgbaSurfaceView, RgbaSurfaceViewMut,
};
pub use rich_style_budget::{BTREE_NODE_ALLOCATION_FLOOR, RichStyleBudget};
pub use runtime::{
    DEFAULT_RUNTIME_COLUMNS, DEFAULT_RUNTIME_ROWS, DomainHandle, MAX_RUNTIME_EVENT_MEMORY_BYTES,
    MAX_RUNTIME_OUTPUT_BYTES, Runtime, RuntimeCommitReceipt, RuntimeError, RuntimeErrorKind,
    RuntimeEvent, RuntimeFrame, RuntimeId, RuntimeIdentifierKind, RuntimeOutputChunk,
    RuntimeResult, RuntimeSessionOptions, SessionHandle,
};
pub use screen::{
    Cell, CellBuffer, MAX_SCREEN_CELLS, MAX_SCREEN_COLUMNS, MAX_SCREEN_GLYPH_BYTES,
    MAX_SCREEN_GLYPHS, MAX_SCREEN_MEMORY_BYTES, MAX_SCREEN_ROWS, Screen, ScreenBuffer,
    ScreenBufferError, ScreenCell, ScreenGlyph, ScreenPoint, ScreenSelection,
};
pub use scroll_feel::{
    DEFAULT_NOTCH_ROWS, GLIDE_FRAME_MICROS, MAX_SCROLL_COMMANDS, MIN_GLIDE_ROWS, NOTCH_GAP_MICROS,
    ScrollCommand, ScrollFeel, ScrollFeelConfig, ScrollIntent, ScrollRevealMove, ScrollRowRequest,
    ease_out_cubic, glide_duration_micros,
};
pub use scroll_thumb::ScrollThumbEdit;
pub use style_authoring::{
    StyleAuthoringCompilation, StyleAuthoringContext, compile_style_authoring,
};
pub use style_cache::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCache, StyleCacheContext,
    StyleCacheError, StyleCacheErrorKind, StyleCacheGenerations, StyleCacheNodeIdentity,
    StyleCacheStats,
};
pub use style_cascade::{
    ComputedStyle, MAX_STYLE_CASCADE_DECLARATIONS, StyleCascade, StyleCascadeDeclaration,
    StyleCascadeError, StyleCascadeErrorKind, StyleCascadeInput, StyleCascadeLayer,
    StyleCascadePriority, StyleCascadeProvenance, StyleCascadeResult, StyleCascadeTypedDeclaration,
    StyleCascadeTypedInput, StyleCascadeTypedResult, StyleCascadeTypedValue, StyleCascadeValue,
    StyleDeclaration, StyleLayer, StyleProvenance, TypedComputedStyle, resolve_style_cascade,
};
pub use style_catalog::{
    CURRENT_STYLE_CATALOG_REVISION, STYLE_CATALOG_ENTRY_COUNT, STYLE_CATALOG_ID_NAME_LOCK,
    STYLE_CATALOG_MANIFEST_DIGEST, STYLE_UTILITY_INVENTORY, STYLE_VARIANT_INVENTORY,
    StyleCapability, StyleCapabilityRequirement, StyleCatalog, StyleCatalogAccess,
    StyleCatalogDependency, StyleCatalogEntry, StyleCatalogValuePolicy, StyleCellOutcome,
    StyleColor, StyleContextGeneration, StyleContextUnknownPolicy, StyleDegradationCategory,
    StyleInvalidation, StyleInvalidationClass, StylePaintCellOutcome, StylePaintCoverage,
    StylePaintDegradation, StylePaintReasonCode, StylePaintRichOutcome, StylePropertyFamily,
    StyleRichOutcome, StyleSemanticColor, StyleSupport, StyleUtilityContract, StyleVariantContract,
    canonical_style_catalog, canonical_style_registry,
};
pub use style_dynamic::StyleDynamicClassCompiler;
pub use style_environment::{
    StyleAppearanceDecision, StyleCapabilityEvidence, StyleCapabilityReasonCode,
    StyleCapabilityTier, StyleColorDepth, StyleEnvironment, StyleEnvironmentGenerations,
    StyleEnvironmentInvalidation, StyleMotionEvidence, StyleMotionKind, StyleMotionPreference,
    StyleMotionReasonCode, StyleRouteEvidence, StyleRouteKind, StyleRouteReasonCode,
    StyleVariantDecision, StyleVariantReasonCode,
};
pub use style_extensions::{
    CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_EXTENSIONS_REVISION, MAX_STYLE_EXTENSION_BYTES,
    MAX_STYLE_EXTENSION_EXPANSION_BYTES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_NAMESPACE_BYTES, MAX_STYLE_EXTENSION_RECURSION,
    MAX_STYLE_EXTENSION_SELECTOR_DEPTH, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS,
    STYLE_EXTENSION_CONTRACT_ID, STYLE_EXTENSION_MAGIC, STYLE_EXTENSIONS_CONTRACT_ID,
    StyleExtensionDefinition, StyleExtensionError, StyleExtensionErrorKind, StyleExtensionIdentity,
    StyleExtensionProperty, StyleExtensionRegistry, StyleExtensionUtility,
    StyleExtensionUtilityContract, StyleExtensionVariant, StyleExtensionVariantContract,
    StyleUtilityDefinition, StyleUtilityExtension, StyleVariantDefinition, StyleVariantExtension,
    StyleVariantSource,
};
pub use style_local_variants::{
    MAX_STYLE_DATA_STATE_ENTRIES, MAX_STYLE_DATA_STATE_KEY_BYTES, MAX_STYLE_DATA_STATE_VALUE_BYTES,
    StyleLocalStateKey, StyleLocalVariantContext, StyleLocalVariantError,
    StyleLocalVariantErrorKind, StyleLocalVariantPredicate,
};
pub use style_parameters::{
    MAX_STYLE_PARAMETER_DECLARATIONS, MAX_STYLE_PARAMETER_NAME_BYTES, MAX_STYLE_PARAMETER_UPDATES,
    StyleParameterBatch, StyleParameterError, StyleParameterErrorKind, StyleParameterId,
    StyleParameterInvalidation, StyleParameterUpdate, StyleProgramId,
};
pub use style_program::{
    MAX_STYLE_PROGRAM_DECLARATIONS, StyleProgram, StyleProgramError, compile_style_program,
    compile_style_program_source, compile_style_program_source_with_extensions,
    compile_style_program_with_extensions, compile_style_program_with_extensions_and_inspection,
    compile_style_program_with_inspection,
};
pub use style_programs::{
    MAX_PROGRAM_ATTACHMENTS, MAX_PROGRAM_STORE_BYTES, MAX_REGISTERED_PROGRAMS, OwnedProgramRecord,
    ProgramEnvironment, ProgramStore, ProgramStyleStats, StyleDiagnostic,
};
pub use style_registry::{
    CURRENT_STYLE_REGISTRY_REVISION, MAX_STYLE_ENUM_BYTES, MAX_STYLE_ENUM_VALUES,
    MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_FRONTEND_METADATA_BYTES, MAX_STYLE_INITIAL_BYTES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    MAX_STYLE_REGISTRY_BYTES, MAX_STYLE_REGISTRY_ENTRIES, STYLE_CORE_NAMESPACE,
    STYLE_PROPERTY_ID_CORE_MAX, STYLE_PROPERTY_ID_EXTENSION_MIN, STYLE_PROPERTY_ID_MAX,
    STYLE_PROPERTY_ID_MIN, STYLE_REGISTRY_MAGIC, STYLE_REGISTRY_MANIFEST_DIGEST,
    StyleExtensionRange, StyleFallbackCategory, StyleGradient, StyleGradientStop, StyleInheritance,
    StylePaintColor, StylePropertyId, StyleRegistry, StyleRegistryEntry, StyleRegistryError,
    StyleRegistryErrorKind, StyleShadow, StyleValue, StyleValueKind, StyleValueType,
};
pub use style_relationship_variants::{
    ConditionAttributeNamespace, ConditionDiagnostic, ConditionDiagnosticCode, ConditionError,
    ConditionInvalidation, ConditionNodeEvidence, ConditionOutcome, ConditionState,
    ConditionTarget, MAX_CONDITION_ATTRIBUTES, MAX_CONDITION_MARKERS, MAX_CONDITION_NAME_BYTES,
    MAX_CONDITION_TREE_DEPTH, MAX_CONDITION_TREE_NODES, MAX_CONDITION_VALUE_BYTES,
    MAX_CONDITION_VISITS, MAX_CONTAINER_UPDATES_PER_FRAME, MAX_STYLE_RELATIONSHIP_DEPTH,
    MAX_STYLE_RELATIONSHIP_EDGES, MAX_STYLE_RELATIONSHIP_FANOUT, MAX_STYLE_RELATIONSHIP_NODES,
    MAX_STYLE_RELATIONSHIP_PREDICATES, MAX_STYLE_RELATIONSHIP_VARIANTS, RelationshipNode,
    StyleConditionEngine, StyleRelationshipDependencies, StyleRelationshipDependency,
    StyleRelationshipError, StyleRelationshipErrorKind, StyleRelationshipEvaluation,
    StyleRelationshipIndex, StyleRelationshipKind, StyleRelationshipLimits,
    StyleRelationshipMutation, StyleRelationshipPredicate, StyleRelationshipProgram,
    StyleRelationshipUpdateInvalidation, StyleRelationshipVariant,
    StyleRelationshipVariantCompiler, StyleRelationshipVariantInvalidation,
    compile_style_relationship_variant_source, compile_style_relationship_variants,
};
pub use style_theme::{
    ComputedStyle as ThemeComputedStyle, MAX_STYLE_THEME_BYTES_VALUE,
    MAX_STYLE_THEME_CHANGE_HISTORY, MAX_STYLE_THEME_NAMESPACE_BYTES, MAX_STYLE_THEME_NAMESPACES,
    MAX_STYLE_THEME_REFERENCE_DEPTH, MAX_STYLE_THEME_TOKEN_NAME_BYTES, MAX_STYLE_THEME_TOKENS,
    MAX_STYLE_THEME_VALUE_BYTES, MAX_THEME_CONSUMER_READS, MAX_THEME_RESOLUTION_DEPTH,
    MAX_THEME_SCOPE_DEPTH, MAX_THEME_SCOPE_VARIABLES, MAX_THEME_SCOPES,
    MAX_THEME_VARIABLE_NAME_BYTES, MAX_THEME_VARIABLE_VALUE_BYTES, ROOT_THEME_SCOPE,
    STYLE_THEME_DEFAULT_NAMESPACE, StyleComputedStyle, StyleDeclarations, StyleDependencySet,
    StyleResolver, StyleTheme, StyleThemeChange, StyleThemeDiagnostic, StyleThemeDiagnosticCode,
    StyleThemeError, StyleThemeErrorKind, StyleThemeIdentity, StyleThemeResolver, StyleToken,
    StyleTokenNamespace, StyleTokenReference, StyleTokenValue, StyleValueOrigin,
    StyleValueProvenance, StyleValueResolution, StyleValueSource, StyleVariable,
    StyleVariableReference, ThemeConsumer, ThemeInvalidation, ThemeRead, ThemeResolution,
    ThemeScopeDiagnostic, ThemeScopeDiagnosticCode, ThemeScopeError, ThemeScopeId,
    ThemeScopeUpdate, ThemeScopes, ThemeToken, ThemeTokenReference, ThemeTokenValue, resolve_style,
    resolve_style_token,
};
pub use style_units::{
    MAX_STYLE_UNIT_DEPTH, MAX_STYLE_UNIT_FLEX_WEIGHT, MAX_STYLE_UNIT_PERCENT_BASIS_POINTS,
    MAX_STYLE_UNIT_PIXEL_LOGICAL, ResolvedStyleLength, StyleAxis, StyleLength, StyleLengthValue,
    StyleResolutionContext, StyleResolutionTarget, StyleSnap, StyleUnit, StyleUnitAxis,
    StyleUnitError, StyleUnitErrorKind, StyleUnresolved,
};
pub use style_utility::{
    ByteSpan, IMPORTANT_MARKERS_ACCEPTED, InternedUtilityList, MAX_ARBITRARY_NESTING,
    MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS, MAX_UTILITY_INTERNED_LISTS, MAX_UTILITY_LENGTH,
    MAX_VARIANT_PREFIXES, ParsedClassList, ParsedUtilityList, ParsedUtilityToken, SourceSpan,
    StyleUtilityInterner, StyleUtilityParser, UtilityInternId, UtilityInterner, UtilityParseError,
    UtilityParseErrorKind, UtilityParser, UtilityPrefixKind, UtilityToken, UtilityTokenList,
    UtilityTokenProvenance, UtilityVariantPrefix, important_markers_accepted, parse_utility_token,
    tokenize_class_list, tokenize_utility_list,
};
pub use style_value_compiler::{
    CompiledStyleDeclaration, CompiledStyleValue, MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES,
    MAX_STYLE_VALUE_FUNCTION_ARGUMENTS, MAX_STYLE_VALUE_FUNCTION_DEPTH, MAX_STYLE_VALUE_SLOTS,
    StyleCatalogIdentity, StyleValueCompilation, StyleValueCompileError,
    StyleValueCompileErrorKind, StyleValueCompiler, StyleValueSlot, StyleValueSlotExpression,
    StyleValueSlotId, compile_style_source, compile_style_source_with_extensions,
    compile_style_utilities, compile_style_utilities_with_extensions, compile_style_utility,
    compile_style_utility_with_extensions,
};
pub use sytui_protocol::{ClipRect, ClipRectError};
pub use text_cache::{
    DEFAULT_TEXT_CACHE_ENTRIES, DEFAULT_TEXT_CACHE_WEIGHT, TextCache, TextCacheError,
    TextCacheStats,
};
pub use text_delta::{
    MAX_TEXT_DELTA_BYTES, TextDelta, TextDeltaBuffer, TextDeltaError, TextDeltaReceipt,
};
pub use text_raster::{
    FontError, FontFamily, FontFeature, FontRequest, FontSystem, GlyphAtlas, LoadedFace,
    RasterText, SearchMatch, ShapeError, ShapedGlyph, ShapedText, rasterize,
};
pub use text_runs::{
    CellGrid, CellRole, CellSpan, CursorLocation, CursorShape, GlyphId, MAX_TEXT_BUFFER_BYTES,
    MAX_TEXT_CELLS, MAX_TEXT_ROWS, MAX_TEXT_RUNS, TextCell, TextCursor, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle,
    materialize_text_runs,
};
pub(crate) use tree::EngineState;
pub use tree::{Engine, FrameBaseline, StyleClassCapture, StyleClassProducer, StyleMergeProducer};
pub use unicode::{
    CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, MAX_UNICODE_CLUSTERS,
    MAX_UNICODE_INPUT_BYTES, REJECTED_LINE_BREAK_CRATE, REJECTED_LINE_BREAK_UNICODE_VERSION,
    SYTUI_EAST_ASIAN_WIDTH_REVISION, SYTUI_GRAPHEME_REVISION, SYTUI_LINE_BREAK_REVISION,
    SYTUI_TAB_SIZE, SYTUI_UNICODE_VERSION, UNICODE_SEGMENTATION_CRATE_VERSION,
    UNICODE_WIDTH_CRATE_VERSION, UnicodeCluster, UnicodeClusterKind, UnicodeInputError,
    UnicodeProfile, UnicodeText, default_unicode_profile, segment_utf8, segment_utf8_at,
    try_segment_utf8, unicode_profile,
};

/// Result type returned by engine operations.
pub type EngineResult<T> = Result<T, EngineError>;

pub use modal_focus::{
    ModalCapture, ModalEntry, ModalEscape, ModalFocusPolicy, ModalFocusScene, ModalGraph,
    ModalInvoker, ModalOperation, ModalPolicyError, ModalProvenance, ModalReturn, ModalScope,
    ModalWorkspace,
};

#[cfg(test)]
mod tests;
