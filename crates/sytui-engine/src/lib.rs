//! Framework-neutral retained UI engine entry surface.

mod cell_lowering;
mod compositor;
mod container_query;
mod cross_plane_clip;
mod custom_paint;
mod custom_surface;
mod custom_surface_resource;
mod error;
mod focus;
mod frame_diff;
mod frame_pipeline;
mod graphics_budget;
mod graphics_eviction;
mod graphics_frame;
mod grid;
mod grid_intrinsic;
mod grid_placement;
mod handles;
mod headless;
mod hit_test;
mod inspection;
mod invalidation;
mod layout;
mod layout_mapping;
mod line_layout;
mod motion;
mod motion_interpolation;
mod node;
mod paint;
mod pixel_geometry;
mod raster_gradient;
mod raster_promotion;
mod raster_shadow;
mod raster_solid;
mod render;
mod render_cache;
mod renderer_backend;
mod responsive_variant;
mod retained_render;
mod rgba_surface;
mod runtime;
mod screen;
mod style_bundle;
mod style_cache;
mod style_cascade;
mod style_catalog;
mod style_class_cascade;
mod style_dynamic;
mod style_environment;
mod style_extensions;
mod style_ir;
mod style_local_variants;
mod style_parameters;
mod style_program;
mod style_provenance;
mod style_registry;
mod style_relationship_variants;
mod style_source_scanner;
mod style_theme;
mod style_units;
mod style_utility;
mod style_value_compiler;
mod text_cache;
mod text_delta;
mod text_runs;
mod tree;
mod unicode;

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
pub use custom_surface_resource::{
    CustomCellSurface, CustomCellSurfaceInput, CustomRasterSurface, CustomRasterSurfaceInput,
    CustomSurfaceAdmission, CustomSurfaceInstanceId, CustomSurfaceLedger,
    CustomSurfaceResourceError, CustomSurfaceResourceErrorKind, CustomSurfaceUpdateRate,
    DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND, MAX_CUSTOM_SURFACE_REGISTRATIONS,
    MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES, MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND, RasterSurface,
    RawCellSurface, admit_custom_raster,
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
pub use frame_pipeline::{CommittedFrame, FramePipelineError, FramePipelineOptions};
pub use graphics_budget::{
    GraphicsBudget, GraphicsBudgetArithmetic, GraphicsBudgetError, GraphicsBudgetErrorKind,
    GraphicsBudgetLimit, GraphicsFrameLimits, MAX_GRAPHICS_DAMAGE_REGIONS,
    MAX_GRAPHICS_DECODED_BYTES, MAX_GRAPHICS_ENCODED_BYTES, MAX_GRAPHICS_HEIGHT,
    MAX_GRAPHICS_IN_FLIGHT_UPLOADS, MAX_GRAPHICS_INFLIGHT_UPLOADS, MAX_GRAPHICS_PIXELS,
    MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES, MAX_GRAPHICS_SURFACES, MAX_GRAPHICS_WIDTH,
};
#[expect(
    deprecated,
    reason = "re-export the deprecated cleanup-generation compatibility alias"
)]
pub use graphics_eviction::{
    DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES, GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsCleanupToken,
    GraphicsEvictionError, GraphicsEvictionErrorKind, GraphicsEvictionManager,
    GraphicsEvictionPolicy, GraphicsEvictionResult, GraphicsEvictionStats,
    GraphicsResidencyResource, GraphicsResourceContentHash, GraphicsResourceReclaim,
    GraphicsTerminalPlacementDeletion, MAX_GRAPHICS_CLEANUP_GENERATION,
    MAX_GRAPHICS_EVICTION_GRACE_FRAMES,
};
pub use graphics_frame::{
    GraphicsFrameCrop, GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError,
    GraphicsFramePlanErrorKind, GraphicsFrameResource, MAX_GRAPHICS_FRAME_BYTES,
    MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, MAX_GRAPHICS_FRAME_PLACEMENTS, MAX_GRAPHICS_FRAME_RESOURCES,
    MAX_GRAPHICS_FRAME_SURFACES,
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
    HitRect, HitRegion, HitTestIndex, HitTestResult, InteractionRect, MAX_HIT_REGIONS,
    PointerEvents, ScrollOffset, VisualLayer,
};
pub use inspection::{
    CURRENT_STYLE_INSPECTION_REVISION, DamageInspection, GraphicsInspectionSnapshot,
    MAX_STYLE_INSPECTION_CONTEXTS, MAX_STYLE_INSPECTION_DIAGNOSTICS, MAX_STYLE_INSPECTION_NODES,
    MAX_STYLE_INSPECTION_PROPERTIES, MAX_STYLE_INSPECTION_REGIONS, MAX_STYLE_INSPECTION_VARIANTS,
    PaintContextInspection, PaintIRInspectionSnapshot, PaintInspectionSnapshot,
    PaintNodeInspection, PaintPromotionFallbackInspection, PaintPromotionInspection,
    PaintResourceInspection, PaintTextSourceCategory, RendererFallbackInspection,
    RendererInspectionSnapshot, RendererNodeInspection, ResolvedStyleInspection,
    StyleDegradationInspection, StyleInspectionDiagnostic, StyleInspectionError,
    StyleInspectionErrorKind, StyleInspectionSnapshot, StyleLengthInspection,
    StylePropertyInspection, StyleValueInspection, StyleVariantInspection,
    StyleVariantInspectionSnapshot, StyleVariantInspectionSource, StyleWinnerInspection,
    VariantInspectionSnapshot, inspect_environment_variants, inspect_graphics_frame,
    inspect_local_variants, inspect_paint, inspect_paint_ir, inspect_paint_ir_with_outputs,
    inspect_relationship_variants, inspect_renderer_backend, inspect_resolved_style,
    inspect_responsive_variants, inspect_style, inspect_style_cascade, inspect_theme_style,
    inspect_typed_cascade, inspect_typed_style, inspect_variants,
};
pub use invalidation::{
    DirtyFlags, DirtyKind, DirtyState, EngineRevision, InvalidationRevision, InvalidationState,
    MAX_INVALIDATION_REVISION, NodeInvalidation,
};
pub use layout::{
    IntrinsicMeasurementCache, IntrinsicMeasurementLimits, IntrinsicMeasurementStats,
    LayoutAdapter, LayoutAlign, LayoutAxis, LayoutCache, LayoutCondition, LayoutError,
    LayoutErrorKind, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength, LayoutLimits,
    LayoutNode, LayoutOverflow, LayoutOverlay, LayoutPlacement, LayoutPosition,
    LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutResult, LayoutScroll, LayoutScrollAxes,
    LayoutSize, LayoutViewport, LayoutWorkStats, MAX_INTRINSIC_DEPTH, MAX_INTRINSIC_ENTRIES,
    MAX_INTRINSIC_VISITS, MAX_INTRINSIC_WEIGHT, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION,
    MAX_LAYOUT_NODES, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
pub use line_layout::{
    LineBreakOpportunity, LineLayoutError, MAX_LINE_COLUMNS, WrappedLine, hard_bound,
    truncate_text, truncate_to_cells, wrap_line_breaks, wrap_text, wrap_text_at,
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
    sample_compiled_values, sample_motion_timing,
};
pub use node::{NodeKind, NodeSnapshot};
pub use paint::{
    CellSurface, Clip, ClipChain, ClipChainNode, ClipCoordinateSpace, ClipId, ClipShape, ClipSpace,
    Gradient, GradientStop, Image, MAX_GRADIENT_POSITION, MAX_PAINT_CLIP_DEPTH, MAX_PAINT_CLIPS,
    MAX_PAINT_CONTEXTS, MAX_PAINT_DEBUG_BYTES, MAX_PAINT_DEPTH, MAX_PAINT_DIMENSION,
    MAX_PAINT_GRADIENT_STOPS, MAX_PAINT_NODES, MAX_PAINT_PROMOTION_REASONS, MAX_PAINT_RESOURCES,
    MAX_PAINT_TEXT_BYTES, MAX_PAINT_TEXT_LIST_BYTES, MAX_PAINT_TEXT_LIST_RANGES,
    MAX_PAINT_TEXT_METADATA_BYTES, MAX_PAINT_TEXT_RANGES, MAX_PAINT_TRANSFORM_COMPONENT,
    NativeTextAnchor, NativeTextMetadata, NativeTextPolicy, NativeTextPreference, NativeTextSource,
    NativeTextSourceRange, Opacity, OpacityGroup, PAINT_TRANSFORM_IDENTITY, PaintClip,
    PaintClipChain, PaintClipChainBuilder, PaintClipChainNode, PaintClipEntry, PaintClipId,
    PaintClipKind, PaintClipNode, PaintClipShape, PaintClipSpace, PaintColor, PaintContext,
    PaintContextEntry, PaintContextId, PaintContextItem, PaintCoordinateSpace, PaintError,
    PaintErrorKind, PaintEventIter, PaintIR, PaintIr, PaintLimits, PaintList, PaintNode,
    PaintNodeIter, PaintNodeKind, PaintOrder, PaintOrderEntry, PaintOrderError,
    PaintOrderErrorKind, PaintOrderKey, PaintPoint, PaintPromotionMetadata, PaintPromotionReason,
    PaintRect, PaintResourceId, PaintResourceKind, PaintResourceRef, PaintResourceTable,
    PaintShadow, PaintStack, PaintStacking, PaintStackingContext, PaintStackingContextKind,
    PaintStackingScope, PaintTextRange, PaintTransform, PaintTraversalEvent, PromotionMetadata,
    PromotionReason, RasterPromotionMetadata, RasterPromotionReason, Rect, ResourceRef,
    RoundedRect, SemanticTextMetadata, Shadow, SourceRange, StackingContextKind, StackingMetadata,
    StackingScope, TextPromotionMetadata, TextPromotionReason, TextRenderingPolicy, TextSource,
    TextSourceRange, Transform,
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
    AnsiFrame, AnsiFrameSpan, AnsiStyle, AnsiStyleTable, encode_frame_diff,
    encode_frame_diff_with_options,
};
pub use render_cache::{
    DEFAULT_RENDER_CACHE_ENTRIES, DEFAULT_RENDER_CACHE_WEIGHT, RenderCache, RenderCacheError,
    RenderCacheKey, RenderCacheStats,
};
pub use renderer_backend::{
    CellAlpha, CellArtifact, CellBackend, CellFallbackReason, CellNodeArtifact, CellOperation,
    DeterministicRendererEncoder, FakeRendererBackend, KittyGraphicsBackend,
    MAX_RENDERER_FALLBACKS, MAX_RENDERER_NODE_RESULTS, MAX_RENDERER_PLACEMENT_COMMANDS,
    MAX_RENDERER_RESOURCE_REQUESTS, MediaBackend, RendererBackend, RendererBackendError,
    RendererBackendErrorKind, RendererBackendKind, RendererBackendPlan, RendererByteEncoder,
    RendererCapabilities, RendererCapabilityEvidence, RendererCapabilityState,
    RendererEncodedFrame, RendererEncodingError, RendererEncodingErrorKind, RendererFallback,
    RendererFallbackReason, RendererInput, RendererNodeOutcome, RendererNodeResult,
    RendererPlacementCommand, RendererResourceClass, RendererResourceRequest, RendererSelection,
    RendererUnsupportedReason, plan_renderer_backend,
};
pub use responsive_variant::{
    ContainerVariant, MAX_RESPONSIVE_VARIANT_NAME_BYTES, MAX_RESPONSIVE_VARIANTS, ResponsiveRange,
    ResponsiveVariant, ResponsiveVariantContext, ResponsiveVariantError,
    ResponsiveVariantErrorKind, ResponsiveVariantEvaluation, ResponsiveVariantProgram,
    compile_responsive_variants,
};
pub use rgba_surface::{
    MAX_RGBA_SURFACE_BYTES, MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES,
    MAX_RGBA_SURFACE_PIXELS, OffscreenRgbaSurface, OffscreenSurface, OffscreenSurfaceError,
    OffscreenSurfaceView, OffscreenSurfaceViewMut, RGBA_BYTES_PER_PIXEL, RgbaSurface,
    RgbaSurfaceArithmetic, RgbaSurfaceAxis, RgbaSurfaceError, RgbaSurfaceErrorKind,
    RgbaSurfaceLayout, RgbaSurfaceLimit, RgbaSurfaceLimits, RgbaSurfaceRect, RgbaSurfaceView,
    RgbaSurfaceViewMut,
};
pub use runtime::{
    DEFAULT_RUNTIME_COLUMNS, DEFAULT_RUNTIME_ROWS, DomainHandle, MAX_RUNTIME_EVENT_MEMORY_BYTES,
    MAX_RUNTIME_OUTPUT_BYTES, Runtime, RuntimeCommitReceipt, RuntimeError, RuntimeErrorKind,
    RuntimeEvent, RuntimeFrame, RuntimeId, RuntimeIdentifierKind, RuntimeOutputChunk,
    RuntimeResult, RuntimeSessionOptions, SessionHandle,
};
pub use screen::{
    Cell, CellBuffer, MAX_SCREEN_CELLS, MAX_SCREEN_COLUMNS, MAX_SCREEN_GLYPH_BYTES,
    MAX_SCREEN_GLYPHS, MAX_SCREEN_MEMORY_BYTES, MAX_SCREEN_ROWS, Screen, ScreenBuffer,
    ScreenBufferError, ScreenCell, ScreenGlyph,
};
pub use style_bundle::{
    CURRENT_STYLE_BUNDLE_REVISION, MAX_STYLE_BUNDLE_BYTES, MAX_STYLE_BUNDLE_DIAGNOSTICS,
    MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE, MAX_STYLE_BUNDLE_PROGRAMS, MAX_STYLE_BUNDLE_PROVENANCE,
    MAX_STYLE_BUNDLE_SOURCE_BYTES, MAX_STYLE_BUNDLE_SOURCE_SITES, MAX_STYLE_BUNDLE_STRING_BYTES,
    MAX_STYLE_BUNDLE_THEME_TOKENS, STYLE_BUNDLE_MAGIC, StyleBundle, StyleBundleBuilder,
    StyleBundleDeclaration, StyleBundleDiagnostic, StyleBundleError, StyleBundleErrorKind,
    StyleBundleInputIdentity, StyleBundleParameter, StyleBundleParameterId, StyleBundleProgram,
    StyleBundleProgramId, StyleBundleSourceProvenance, StyleBundleTheme, StyleBundleThemeToken,
    StyleBundleTokenProvenance, StyleBundleValue,
};
pub use style_cache::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCache, StyleCacheContext,
    StyleCacheError, StyleCacheErrorKind, StyleCacheGenerations, StyleCacheNodeIdentity,
    StyleCacheStats,
};
pub use style_cascade::{
    ComputedStyle, MAX_STYLE_CASCADE_DECLARATIONS, StyleCascade, StyleCascadeDeclaration,
    StyleCascadeError, StyleCascadeErrorKind, StyleCascadeInput, StyleCascadeLayer,
    StyleCascadeProvenance, StyleCascadeResult, StyleCascadeTypedDeclaration,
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
pub use style_class_cascade::{
    StyleClassCascadeCompiler, StyleClassCascadeError, StyleClassCascadeErrorKind,
    StyleClassCascadeResult, StyleClassCascadeValue, compile_style_class_cascade,
    compile_style_class_source,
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
    StyleLocalStateKey, StyleLocalVariantCompiler, StyleLocalVariantContext,
    StyleLocalVariantDependencies, StyleLocalVariantDependency, StyleLocalVariantError,
    StyleLocalVariantErrorKind, StyleLocalVariantInvalidation, StyleLocalVariantPredicate,
    StyleLocalVariantResult, compile_style_local_variant_source, compile_style_local_variants,
};
pub use style_parameters::{
    MAX_STYLE_PARAMETER_DECLARATIONS, MAX_STYLE_PARAMETER_NAME_BYTES, MAX_STYLE_PARAMETER_UPDATES,
    StyleParameterBatch, StyleParameterError, StyleParameterErrorKind, StyleParameterId,
    StyleParameterInvalidation, StyleParameterUpdate, StyleProgramId,
};
pub use style_program::{
    MAX_STYLE_PROGRAM_DECLARATIONS, StyleProgram, StyleProgramError, compile_style_program,
    compile_style_program_source, compile_style_program_source_with_extensions,
    compile_style_program_with_extensions,
};
pub use style_provenance::{
    MAX_STYLE_PROVENANCE_ENTRIES, MAX_STYLE_PROVENANCE_ID_BYTES, MAX_STYLE_PROVENANCE_SITES,
    StyleProvenanceError, StyleProvenanceErrorKind, StyleProvenanceMap, StyleProvenanceSite,
    StyleSourceContribution, StyleSourceProvenance, StyleSourceProvenanceMap, StyleSourceSite,
    map_candidate,
};
pub use style_registry::{
    CURRENT_STYLE_REGISTRY_REVISION, MAX_STYLE_ENUM_BYTES, MAX_STYLE_ENUM_VALUES,
    MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_FRONTEND_METADATA_BYTES, MAX_STYLE_INITIAL_BYTES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    MAX_STYLE_REGISTRY_BYTES, MAX_STYLE_REGISTRY_ENTRIES, STYLE_CORE_NAMESPACE,
    STYLE_PROPERTY_ID_CORE_MAX, STYLE_PROPERTY_ID_EXTENSION_MIN, STYLE_PROPERTY_ID_MAX,
    STYLE_PROPERTY_ID_MIN, STYLE_REGISTRY_MAGIC, STYLE_REGISTRY_MANIFEST_DIGEST,
    StyleExtensionRange, StyleFallbackCategory, StyleInheritance, StylePropertyId, StyleRegistry,
    StyleRegistryEntry, StyleRegistryError, StyleRegistryErrorKind, StyleValue, StyleValueKind,
    StyleValueType,
};
pub use style_relationship_variants::{
    MAX_STYLE_RELATIONSHIP_DEPTH, MAX_STYLE_RELATIONSHIP_EDGES, MAX_STYLE_RELATIONSHIP_FANOUT,
    MAX_STYLE_RELATIONSHIP_NODES, MAX_STYLE_RELATIONSHIP_PREDICATES,
    MAX_STYLE_RELATIONSHIP_VARIANTS, RelationshipNode, StyleRelationshipDependencies,
    StyleRelationshipDependency, StyleRelationshipError, StyleRelationshipErrorKind,
    StyleRelationshipEvaluation, StyleRelationshipIndex, StyleRelationshipKind,
    StyleRelationshipLimits, StyleRelationshipMutation, StyleRelationshipPredicate,
    StyleRelationshipProgram, StyleRelationshipUpdateInvalidation, StyleRelationshipVariant,
    StyleRelationshipVariantCompiler, StyleRelationshipVariantInvalidation,
    compile_style_relationship_variant_source, compile_style_relationship_variants,
};
pub use style_source_scanner::{
    DEFAULT_IGNORE_GLOBS, DEFAULT_MAX_CANDIDATES, DEFAULT_MAX_DIAGNOSTICS,
    DEFAULT_MAX_DIRECTORY_DEPTH, DEFAULT_MAX_DIRECTORY_ENTRIES, DEFAULT_MAX_DYNAMIC_SLOT_BYTES,
    DEFAULT_MAX_DYNAMIC_SLOTS, DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_FILES, DEFAULT_MAX_GLOB_BYTES,
    DEFAULT_MAX_GLOBS, DEFAULT_MAX_PATH_BYTES, DEFAULT_MAX_TOKEN_BYTES, DEFAULT_SOURCE_GLOBS,
    SourceCandidate, SourceCandidateKind, SourceDiagnostic, SourceDiagnosticKind,
    SourceDynamicSlot, SourceFile, SourceScan, SourceScanResult, SourceScanner,
    SourceScannerConfig, SourceScannerError, SourceScannerOptions,
};
pub use style_theme::{
    ComputedStyle as ThemeComputedStyle, MAX_STYLE_THEME_BYTES_VALUE,
    MAX_STYLE_THEME_CHANGE_HISTORY, MAX_STYLE_THEME_NAMESPACE_BYTES, MAX_STYLE_THEME_NAMESPACES,
    MAX_STYLE_THEME_REFERENCE_DEPTH, MAX_STYLE_THEME_TOKEN_NAME_BYTES, MAX_STYLE_THEME_TOKENS,
    MAX_STYLE_THEME_VALUE_BYTES, STYLE_THEME_DEFAULT_NAMESPACE, StyleComputedStyle,
    StyleDeclarations, StyleDependencySet, StyleResolver, StyleTheme, StyleThemeChange,
    StyleThemeDiagnostic, StyleThemeDiagnosticCode, StyleThemeError, StyleThemeErrorKind,
    StyleThemeIdentity, StyleThemeResolver, StyleToken, StyleTokenNamespace, StyleTokenReference,
    StyleTokenValue, StyleValueOrigin, StyleValueProvenance, StyleValueResolution,
    StyleValueSource, StyleVariable, StyleVariableReference, ThemeToken, ThemeTokenReference,
    ThemeTokenValue, resolve_style, resolve_style_token,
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
pub use text_runs::{
    CellGrid, CellRole, CellSpan, CursorLocation, CursorShape, GlyphId, MAX_TEXT_BUFFER_BYTES,
    MAX_TEXT_CELLS, MAX_TEXT_ROWS, MAX_TEXT_RUNS, TextCell, TextCursor, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle,
    materialize_text_runs,
};
pub use tree::Engine;
pub(crate) use tree::EngineState;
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

#[cfg(test)]
mod tests {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, Limits, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    use super::{Engine, EngineErrorKind, NodeKind};

    fn handle(node: u64, generation: u64) -> sytui_protocol::HostHandle {
        sytui_protocol::HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }

    fn batch(operations: Vec<Mutation>) -> MutationBatch {
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
    }

    #[test]
    fn first_frame_builds_one_ordered_tree() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let text_node = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("ready") },
                Mutation::Append { parent: view, child: text_node },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("first frame applies");

        assert_eq!(engine.node_count(), 3);
        assert_eq!(engine.roots(), vec![root]);
        let root_snapshot = engine.node(root).expect("root snapshot");
        assert_eq!(root_snapshot.kind(), NodeKind::Root);
        assert_eq!(root_snapshot.children(), &[view]);
        let view_snapshot = engine.node(view).expect("view snapshot");
        assert_eq!(view_snapshot.children(), &[text_node]);
        assert_eq!(engine.node(text_node).expect("text snapshot").text(), Some("ready"));
    }

    #[test]
    fn multiple_roots_and_typed_storage_are_deterministic() {
        let first = handle(1, 1);
        let second = handle(2, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: first },
                Mutation::CreateRoot { handle: second },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("multiple roots apply");

        assert_eq!(engine.roots(), vec![first, second]);
        let snapshot = engine.node(first).expect("root snapshot");
        assert!(snapshot.properties().is_empty());
        assert!(snapshot.styles().is_empty());
    }

    #[test]
    fn second_frame_updates_text_and_callback() {
        let view = handle(2, 1);
        let root = handle(1, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("first frame applies");
        engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: view, text: text("updated") },
                Mutation::CallbackToken {
                    handle: view,
                    token: CallbackToken::new(9).expect("callback"),
                },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("second frame applies");

        let snapshot = engine.node(view).expect("view snapshot");
        assert_eq!(snapshot.text(), Some("updated"));
        assert_eq!(snapshot.callback_token().map(CallbackToken::get), Some(9));
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(2));
    }

    #[test]
    fn callback_removal_replacement_retires_the_stale_native_target() {
        let root = handle(1, 1);
        let previous = handle(2, 1);
        let next = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: previous, parent: root, text: text("stable") },
                Mutation::CallbackToken {
                    handle: previous,
                    token: CallbackToken::new(7).expect("callback"),
                },
                Mutation::Append { parent: root, child: previous },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial callback target applies");
        assert_eq!(
            engine
                .node(previous)
                .expect("initial callback target")
                .callback_token()
                .map(CallbackToken::get),
            Some(7)
        );

        engine
            .apply_batch(&batch(vec![
                Mutation::Delete { handle: previous },
                Mutation::CreateText { handle: next, parent: root, text: text("stable") },
                Mutation::Append { parent: root, child: next },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("callback removal replacement applies");

        assert!(engine.node(previous).is_err());
        assert_eq!(engine.node(next).expect("replacement target").callback_token(), None);
        let stale = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: previous, text: text("stale") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("stale callback target must be rejected");
        assert!(stale.message().contains("does not exist"));
    }

    #[test]
    fn stale_and_cross_session_handles_are_rejected() {
        let root = handle(1, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("root applies");

        let stale = handle(1, 2);
        let error = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: stale, text: text("stale") },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("stale generation must fail");
        assert_eq!(error.kind(), EngineErrorKind::InvalidState);
        assert!(error.message().contains("generation"));

        let foreign = sytui_protocol::HostHandle::new(
            SessionId::new(2).expect("session"),
            NodeId::new(1).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        let error = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: foreign, text: text("foreign") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("cross-session handle must fail");
        assert!(error.message().contains("another session"));
    }

    #[test]
    fn cycle_and_failed_batch_leave_state_unchanged() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let child = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateView { handle: child, parent: view },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");
        let before = engine.node(view).expect("view snapshot");
        let before_count = engine.node_count();

        let cycle = engine
            .apply_batch(&batch(vec![
                Mutation::Append { parent: child, child: view },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("cycle must fail");
        assert!(cycle.message().contains("cycle"));
        assert_eq!(engine.node(view).expect("view snapshot"), before);

        let rollback = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: view, text: text("temporary") },
                Mutation::SetText { handle: handle(99, 1), text: text("fail") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("missing node must roll back");
        assert!(rollback.message().contains("does not exist"));
        assert_eq!(engine.node_count(), before_count);
        assert_eq!(engine.node(view).expect("view snapshot"), before);
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));
    }

    #[test]
    fn limits_bound_nodes_depth_and_text_without_partial_state() {
        let limits = Limits::new(1024, 2, 2, 3, 1024, 1024, 1).expect("limits");
        let root = handle(1, 1);
        let view = handle(2, 1);
        let mut engine = Engine::with_limits(limits);
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("bounded first frame applies");

        let too_deep = engine
            .apply_batch(&batch(vec![
                Mutation::CreateText { handle: handle(3, 1), parent: view, text: text("ok") },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("node limit must reject a third node");
        assert!(too_deep.message().contains("nesting depth"));
        assert_eq!(engine.node_count(), 2);

        let too_long = engine
            .apply_batch(&batch(vec![
                Mutation::SetText { handle: view, text: text("long") },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect_err("text limit must reject oversized text");
        assert!(too_long.message().contains("text limit"));
        assert_eq!(engine.node(view).expect("view snapshot").text(), None);

        let node_limited = Limits::new(1024, 2, 3, 3, 1024, 1024, 1).expect("limits");
        let mut node_engine = Engine::with_limits(node_limited);
        node_engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::Commit { transaction: TransactionId::new(4).expect("transaction") },
            ]))
            .expect("node-limited first frame applies");
        let too_many = node_engine
            .apply_batch(&batch(vec![
                Mutation::CreateText { handle: handle(3, 1), parent: view, text: text("ok") },
                Mutation::Commit { transaction: TransactionId::new(5).expect("transaction") },
            ]))
            .expect_err("node limit must reject a third node");
        assert!(too_many.message().contains("node limit"));
        assert_eq!(node_engine.node_count(), 2);

        let property_limits = Limits::new(1024, 8, 3, 8, 1024, 1024, 1).expect("limits");
        let mut property_engine = Engine::with_limits(property_limits);
        property_engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::Commit { transaction: TransactionId::new(6).expect("transaction") },
            ]))
            .expect("property root applies");
        let property_error = property_engine
            .apply_batch(&batch(vec![
                Mutation::SetProperty {
                    handle: root,
                    name: text("name"),
                    value: PropertyValue::Text(text("value")),
                },
                Mutation::Commit { transaction: TransactionId::new(7).expect("transaction") },
            ]))
            .expect_err("property name and value share the text budget");
        assert!(property_error.message().contains("property limit"));
        assert!(property_engine.node(root).expect("property root").properties().is_empty());
    }

    #[test]
    fn complete_mutation_batch_reparents_orders_and_updates_typed_state() {
        let root = handle(1, 1);
        let first = handle(2, 1);
        let second = handle(3, 1);
        let text_node = handle(4, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: first, parent: root },
                Mutation::CreateView { handle: second, parent: root },
                Mutation::CreateText { handle: text_node, parent: first, text: text("hello") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");

        engine
            .apply_batch(&batch(vec![
                Mutation::SetProperty {
                    handle: first,
                    name: text("label"),
                    value: PropertyValue::Text(text("one")),
                },
                Mutation::SetStyle {
                    handle: first,
                    name: text("weight"),
                    value: PropertyValue::Integer(7),
                },
                Mutation::InsertText { handle: text_node, offset: 5, text: text("!") },
                Mutation::DeleteText { handle: text_node, offset: 0, length: 1 },
                Mutation::Remove { parent: first, child: text_node },
                Mutation::Append { parent: second, child: text_node },
                Mutation::InsertBefore { parent: root, child: second, before: first },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("complete mutation batch applies");

        assert_eq!(engine.node(root).expect("root").children(), &[second, first]);
        assert!(engine.node(first).expect("first").children().is_empty());
        assert_eq!(engine.node(second).expect("second").children(), &[text_node]);
        assert_eq!(engine.node(text_node).expect("text").text(), Some("ello!"));
        assert_eq!(
            engine.node(first).expect("first").properties().get("label"),
            Some(&PropertyValue::Text(text("one")))
        );
        assert_eq!(
            engine.node(first).expect("first").styles().get("weight"),
            Some(&PropertyValue::Integer(7))
        );
    }

    #[test]
    fn remove_retains_top_level_and_delete_releases_subtree_handles() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let child = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: child, parent: view, text: text("kept") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");

        engine
            .apply_batch(&batch(vec![
                Mutation::Remove { parent: root, child: view },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect("remove retains detached subtree");
        assert_eq!(engine.roots(), vec![root]);
        assert_eq!(engine.node(view).expect("view").parent(), None);
        assert_eq!(engine.node(child).expect("child").parent(), Some(view));
        assert!(!engine.render_ansi(20).expect("detached render").as_str().contains("kept"));

        engine
            .apply_batch(&batch(vec![
                Mutation::Delete { handle: view },
                Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
            ]))
            .expect("delete removes detached subtree");
        assert_eq!(engine.node_count(), 1);
        assert_eq!(engine.roots(), vec![root]);
        assert!(engine.node(view).is_err());
        assert!(engine.node(child).is_err());

        let reused = handle(2, 2);
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateView { handle: reused, parent: root },
                Mutation::Commit { transaction: TransactionId::new(4).expect("transaction") },
            ]))
            .expect("released slot can be reused at next generation");
        assert!(engine.node(view).is_err());
        assert_eq!(engine.node(reused).expect("reused").parent(), Some(root));
    }

    #[test]
    fn failed_complete_mutation_batch_is_byte_equivalent() {
        let root = handle(1, 1);
        let view = handle(2, 1);
        let text_node = handle(3, 1);
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("stable") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");
        let before_root = engine.node(root).expect("root");
        let before_view = engine.node(view).expect("view");
        let before_text = engine.node(text_node).expect("text");

        let error = engine
            .apply_batch(&batch(vec![
                Mutation::SetProperty {
                    handle: view,
                    name: text("temporary"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::InsertText { handle: text_node, offset: 6, text: text("!") },
                Mutation::DeleteText { handle: text_node, offset: 1, length: 99 },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("invalid text range must reject the whole batch");
        assert!(error.message().contains("UTF-8 boundary"));
        assert_eq!(engine.node(root).expect("root"), before_root);
        assert_eq!(engine.node(view).expect("view"), before_view);
        assert_eq!(engine.node(text_node).expect("text"), before_text);
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));
    }

    #[test]
    fn reparent_rejects_subtrees_that_would_exceed_depth() {
        let limits = Limits::new(1024, 8, 3, 1024, 1024, 1024, 1).expect("limits");
        let root = handle(1, 1);
        let left = handle(2, 1);
        let right = handle(3, 1);
        let leaf = handle(4, 1);
        let mut engine = Engine::with_limits(limits);
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: left, parent: root },
                Mutation::CreateView { handle: right, parent: root },
                Mutation::CreateText { handle: leaf, parent: right, text: text("leaf") },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("initial tree applies");

        let error = engine
            .apply_batch(&batch(vec![
                Mutation::Append { parent: left, child: right },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ]))
            .expect_err("deep reparent must fail");
        assert!(error.message().contains("nesting depth"));
        assert_eq!(engine.node(root).expect("root").children(), &[left, right]);
        assert_eq!(engine.node(right).expect("right").parent(), Some(root));
        assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));
    }

    #[test]
    fn invalidation_revision_exhaustion_refuses_without_partial_state() {
        let root = handle(1, 1);
        let mut engine = Engine::new();
        engine.set_revision_for_test(super::MAX_INVALIDATION_REVISION);

        let error = engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect_err("revision exhaustion must refuse a changed batch");

        assert!(error.message().contains("invalidation revision exhausted"));
        assert_eq!(engine.revision(), super::MAX_INVALIDATION_REVISION);
        assert!(engine.is_empty());
        assert_eq!(engine.last_transaction(), None);
    }
}
