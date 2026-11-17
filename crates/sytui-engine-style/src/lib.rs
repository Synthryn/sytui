//! Style IR, catalog, registry, cascade, theme, value compiler, units, extensions, environment and motion.

mod motion;
mod motion_interpolation;
mod style_assignment;
mod style_authoring_data;
mod style_cascade;
mod style_catalog;
mod style_environment;
mod style_extensions;
mod style_ir;
mod style_local_variants;
mod style_registry;
mod style_theme;
mod style_units;
mod style_utility;
mod style_value_compiler;
mod style_value_residency;

use sytui_engine_core::{
    BTREE_NODE_ALLOCATION_FLOOR, DirtyFlags, DirtyKind, EngineError, EngineResult, RichStyleBudget,
    RichStyleMeasure, RichStyleScope, release_rich, reserve_rich, reserve_rich_vector,
    vector_bytes,
};
use sytui_engine_layout::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength, LayoutOverflow, LayoutSize,
    LayoutViewport, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, PERCENT_BASIS_POINTS_PER_HUNDRED,
    PixelDimensions,
};
use sytui_engine_paint::{
    CornerRadii, GradientShape, MAX_PAINT_DIMENSION, NativeTextPolicy, PaintColor, PaintPoint,
    PaintRect, PaintTransform, StackingMetadata, style_color,
};
use sytui_engine_text::TextAlign;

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

pub use style_assignment::{
    MAX_STYLE_ASSIGNMENT_CONTRIBUTORS, MAX_STYLE_ASSIGNMENT_ENTRIES, StyleAssignmentCause,
    StyleAssignmentEntry, StyleAssignmentInspection, StyleLengthInspection, StyleValueInspection,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use style_assignment::{StyleAssignmentRecorder, storage};
pub use style_authoring_data::{
    CONTAINER_BREAKPOINTS, CSS_COLOR_NAMES, PALETTE, VARIANT_ORDER, VIEWPORT_BREAKPOINTS,
};
pub use style_catalog::CSS_INHERIT_BACKGROUND;
pub use style_ir::{
    GradientDirection, MAX_STYLE_RADIUS, OpacityIntent, StyleBorder, StyleError, StyleIR,
    StyleLayout, StylePaint, lower_color, project_authoring_cascade,
};
pub use style_utility::unescape;
pub use style_value_compiler::{compile_single_admitted, compiled_bytes};
pub use style_value_residency::{
    btree_entry_bytes, is_rich, owned_value_bytes, property_map_bytes, value_bytes,
};
