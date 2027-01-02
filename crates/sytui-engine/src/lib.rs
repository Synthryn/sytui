//! Framework-neutral retained UI engine entry surface.
#![deny(missing_docs)]

#[cfg(feature = "perf-spans")]
pub use sytui_engine_core::perf_spans;
pub use sytui_engine_core::{
    BTREE_NODE_ALLOCATION_FLOOR, ChunkedMap, DirtyFlags, DirtyKind, EngineError, EngineErrorKind,
    EngineResult, GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsResourceContentHash, IdMap, IdSet,
    InvalidationRevision, MAX_INVALIDATION_REVISION, RichStyleBudget, SHARED_BLOCK, SaturatingFrom,
    SharedList, StageVisits, VisitStage, count_visits, take_visits, uncounted,
};
pub use sytui_engine_frame::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeError, AnsiEncodeOptions, AnsiFrameSpan,
    AnsiStyle, AnsiStyleTable, CellBackground, ClusterWidths, CommittedFrame, CompositeClip,
    CompositeFrame, CompositorError, CoveredGlyph, DiffOperation, ExactArea, FramePhase,
    FramePhaseNanos, FramePhaseTrace, FramePipelineError, FramePipelineOptions,
    FrameProducerInspection, HitRegion, HitTestIndex, HitTestResult,
    MAX_COMPOSITE_BACKGROUND_OVERDRAW, MAX_SCREEN_CELLS, MAX_SCREEN_COLUMNS,
    MAX_SCREEN_GLYPH_BYTES, MAX_SCREEN_ROWS, PaintSurface, PointerEvents, Redraw, RenderCache,
    RenderCacheKey, RenderCacheStats, ScreenBuffer, ScreenBufferError, ScreenCell, ScreenGlyph,
    ScreenPoint, ScreenSelection, ScrollGrid, ScrollOffset, SelectionColors, SentText,
    UnderlineStyle, UnderlineSupport, VisualLayer, cell_background, compose, diff_frames,
    encode_frame_diff, encode_frame_diff_with_options, one_level_off,
};
pub use sytui_engine_graphics::{
    CrossPlaneClipChain, CrossPlaneClipMask, CrossPlaneClipVisibility, GraphicsBudget,
    GraphicsBudgetLimit, GraphicsDeferral, GraphicsFrameCrop, GraphicsFramePlacement,
    GraphicsFramePlan, GraphicsFramePlanErrorKind, GraphicsFrameResource, MAX_GRAPHICS_HEIGHT,
    MAX_GRAPHICS_PIXELS, MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES, MAX_GRAPHICS_SURFACES,
    MAX_GRAPHICS_WIDTH, MAX_PIXEL_GEOMETRY_PLACEMENTS, NoGraphicsDeferral, PictureCaret,
    PixelGeometry, PixelGeometryConfidence, PixelGeometryEvidence, PixelGeometryEvidenceSource,
    PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness, RgbaSurface,
    RgbaSurfaceLimits, SharedPixels, damage_regions, plan_cross_plane_damage,
};
pub use sytui_engine_inspection::{
    ResolvedStyleInspection, StyleInspectionError, StyleInspectionErrorKind, StyleMergeInspection,
    StylePropertyInspection, VariantInspectionSnapshot,
};
pub use sytui_engine_layout::{
    FocusDirection, FocusGeometry, FocusGeometryErrorKind, FocusQuery, FocusScrollAdjustment,
    FocusScrollDelta, FocusTarget, InlineFragment, InteractionRect, IntrinsicMeasurementLimits,
    LayoutAdapter, LayoutAlign, LayoutAutoMargin, LayoutAxis, LayoutCache, LayoutCondition,
    LayoutContentSize, LayoutContentSizes, LayoutDisplay, LayoutErrorKind, LayoutGridArea,
    LayoutGridAreas, LayoutGridLine, LayoutGridNamedArea, LayoutGridRepeat, LayoutGridTemplate,
    LayoutGridTrack, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength, LayoutLimits,
    LayoutNode, LayoutOverflow, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayInset,
    LayoutOverlayRule, LayoutOverlaySide, LayoutPlacement, LayoutPlacements, LayoutPosition,
    LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutResult, LayoutScroll, LayoutScrollAxes,
    LayoutScrollIntent, LayoutScrollMargin, LayoutScrollPadding, LayoutScrollSnap,
    LayoutScrollStyle, LayoutSize, LayoutSnapAlign, LayoutText, LayoutTextPolicy, LayoutUnits,
    LayoutViewport, LayoutVisibleChildAnchor, LayoutWhiteSpace, LayoutWorkStats, LocalClip,
    LocalFrame, LocalPlacement, MAX_FOCUS_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES,
    MAX_SCROLL_COMMANDS, PixelDimensions, ScrollAxis, ScrollCommand, ScrollFeelConfig,
    ScrollIntent, ScrollOffsetRequest, ScrollRevealMove,
};
pub use sytui_engine_paint::{
    CURRENT_CUSTOM_PAINT_REVISION, CellSurface, Clip, CornerRadii, CornerRadius,
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintErrorKind, CustomPaintFallback,
    CustomPaintGeometry, CustomPaintNode, CustomPaintPathCommand, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemanticRole,
    CustomPaintSemantics, CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceLimits,
    CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput,
    CustomSurfaceRunInput, CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle, Gradient,
    GradientStop, Image, MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS, MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES,
    MAX_CUSTOM_PAINT_LIST_TEXT_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES, MAX_PAINT_CLIPS,
    MAX_PAINT_NODES, MAX_PAINT_RESOURCES, NativeTextAnchor, NativeTextPolicy, NativeTextSource,
    OpacityGroup, PaintClip, PaintClipChain, PaintColor, PaintErrorKind, PaintIR, PaintNode,
    PaintNodeKind, PaintPoint, PaintRect, PaintResourceRef, PaintTextRange, PaintTransform,
    PaintTraversalEvent, PaletteColor, Path, PathCap, PathCommand, PathFill, PathFillRule,
    PathJoin, PathStroke, RGBA_BYTES_PER_PIXEL, RasterPromotionContext, RasterPromotionProfile,
    RasterPromotionReason, Rect, RoundedRect, Shadow, StackingMetadata, canvas_path,
    plan_raster_promotions, render_custom_surface,
};
pub use sytui_engine_style::{
    AnimationDeclaration, ByteSpan, CURRENT_STYLE_EXTENSION_REVISION,
    CURRENT_STYLE_REGISTRY_REVISION, CellMetrics, CompiledAnimation, CompiledKeyframes,
    CompiledMotionKeyframe, CompiledMotionProperty, CompiledMotionTimeline, CompiledMotionValue,
    CompiledStyleDeclaration, CompiledStyleValue, CompiledTransition, KeyframeSet,
    MAX_ARBITRARY_NESTING, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS, MAX_MOTION_KEYFRAMES,
    MAX_MOTION_NAME_BYTES, MAX_MOTION_PROPERTIES, MAX_MOTION_TIMELINES,
    MAX_STYLE_DATA_STATE_ENTRIES, MAX_STYLE_ENUM_VALUES, MAX_STYLE_EXTENSION_BYTES,
    MAX_STYLE_EXTENSION_NAME_BYTES, MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS,
    MAX_STYLE_INITIAL_BYTES, MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES,
    MAX_STYLE_PROPERTY_NAME_BYTES, MAX_STYLE_REGISTRY_BYTES, MAX_STYLE_REGISTRY_ENTRIES,
    MAX_STYLE_UNIT_DEPTH, MAX_STYLE_VALUE_FUNCTION_DEPTH, MAX_STYLE_VALUE_SLOTS,
    MAX_THEME_RESOLUTION_DEPTH, MAX_THEME_SCOPE_DEPTH, MAX_THEME_SCOPE_VARIABLES,
    MAX_UTILITY_LENGTH, MotionCompileError, MotionCompiler, MotionDeclarations, MotionDiagnostic,
    MotionDirection, MotionEasing, MotionFill, MotionInterpolationError, MotionKeyframe,
    MotionPlayState, MotionPolicy, MotionPropertyRef, MotionRepeat, MotionSampledValue,
    MotionStatus, MotionTimelinePhase, MotionTiming, MotionTimingSample, MotionValueDeclaration,
    ROOT_THEME_SCOPE, ResolvedStyleLength, STYLE_CORE_NAMESPACE, STYLE_EXTENSION_CONTRACT_ID,
    STYLE_PROPERTY_ID_EXTENSION_MIN, STYLE_UTILITY_INVENTORY, StyleAssignmentEntry,
    StyleAssignmentInspection, StyleCapabilityEvidence, StyleCapabilityRequirement,
    StyleCapabilityTier, StyleCascade, StyleCascadeDeclaration, StyleCascadeErrorKind,
    StyleCascadeInput, StyleCascadeLayer, StyleCascadePriority, StyleCascadeProvenance,
    StyleCascadeTypedDeclaration, StyleCascadeTypedInput, StyleCatalog, StyleCatalogAccess,
    StyleCatalogDependency, StyleCatalogEntry, StyleColorDepth, StyleContextGeneration,
    StyleContextUnknownPolicy, StyleDeclarations, StyleDependencySet, StyleEnvironment,
    StyleEnvironmentGenerations, StyleExtensionError, StyleExtensionErrorKind,
    StyleExtensionProperty, StyleExtensionRange, StyleExtensionRegistry, StyleFallbackCategory,
    StyleGradient, StyleGradientStop, StyleInheritance, StyleInvalidation, StyleLength,
    StyleLocalStateKey, StyleLocalVariantContext, StyleMotionEvidence, StyleMotionPreference,
    StylePaintColor, StylePropertyFamily, StylePropertyId, StyleRegistry, StyleRegistryEntry,
    StyleRegistryError, StyleResolutionContext, StyleResolutionTarget, StyleRouteEvidence,
    StyleRouteKind, StyleSemanticColor, StyleShadow, StyleSupport, StyleTheme,
    StyleThemeDiagnosticCode, StyleThemeResolver, StyleToken, StyleTokenReference, StyleTokenValue,
    StyleUnitAxis, StyleUnitErrorKind, StyleUnresolved, StyleUtilityDefinition,
    StyleUtilityInterner, StyleValue, StyleValueCompileErrorKind, StyleValueCompiler,
    StyleValueInspection, StyleValueKind, StyleValueOrigin, StyleValueProvenance,
    StyleValueSlotExpression, StyleValueSource, StyleValueType, StyleVariantDefinition,
    StyleVariantSource, ThemeConsumer, ThemeScopeDiagnosticCode, ThemeScopeError, ThemeScopeId,
    ThemeScopeUpdate, ThemeScopes, TransitionDeclaration, UtilityParseErrorKind, UtilityPrefixKind,
    UtilityToken, UtilityVariantPrefix, canonical_style_catalog, compile_style_source,
    compile_style_source_with_extensions, compile_style_utility, compile_transition,
    parse_utility_token, resolve_style, sample_compiled_transition_value, sample_motion_timing,
    tokenize_utility_list,
};
#[cfg(feature = "unsent-mutations")]
pub use sytui_engine_style_runtime::StyleCache;
pub use sytui_engine_style_runtime::{
    ConditionAttributeNamespace, ConditionDiagnosticCode, ConditionError, ConditionNodeEvidence,
    ConditionState, ConditionTarget, ContrastPreference, MAX_CONDITION_TREE_DEPTH,
    MAX_STYLE_RELATIONSHIP_NODES, ProgramEnvironment, RelationshipNode, StyleCacheContext,
    StyleCacheNodeIdentity, StyleConditionEngine, StyleDiagnostic, StyleParameterBatch,
    StyleParameterErrorKind, StyleParameterUpdate, StyleProgram, StyleProgramError,
    StyleRelationshipMutation, compile_style_program_source,
    compile_style_program_source_with_extensions, condition_evidence, validate_programs,
};
pub use sytui_engine_text::{
    CJK_WIDE_UNICODE_PROFILE, CellRole, CursorLocation, CursorShape, DEFAULT_UNICODE_PROFILE,
    ImageDecodeLimits, LineLayoutError, MAX_LINE_COLUMNS, MAX_UNICODE_INPUT_BYTES,
    MAX_WRAP_WINDOW_ROWS, SYTUI_EAST_ASIAN_WIDTH_REVISION, SYTUI_GRAPHEME_REVISION,
    SYTUI_LINE_BREAK_REVISION, SYTUI_TAB_SIZE, SYTUI_UNICODE_VERSION, TextCursor, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle,
    UnicodeClusterKind, UnicodeProfile, WrapWindowRequest, WrapWindowRow, decode_image,
    default_unicode_profile, hard_bound, intern_link, rasterize, reads_right_to_left, segment_utf8,
    segment_utf8_at, set_file_links, truncate_text, try_segment_utf8, unicode_profile,
    wrap_row_count, wrap_text, wrap_window,
};
#[cfg(feature = "unsent-mutations")]
pub use sytui_engine_tree::StyleClassProducer;
pub use sytui_engine_tree::{
    CacheCounters, ComputedLength, ComputedValue, Engine, HalfRows, NodeKind, NodeSnapshotRef,
    PaintLevels, PixelCacheStats, ScrollThumbEdit, StyleClassCapture, StyleStates,
};

pub use sytui_engine_css::style_css;
pub use sytui_engine_tree::rich_media;

pub use sytui_protocol::ClipRect;

#[cfg(test)]
mod graphics_frame_reference_tests;
#[cfg(test)]
mod tests;
