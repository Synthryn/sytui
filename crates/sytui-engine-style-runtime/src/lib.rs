//! Style parameters, programs, relationship variants, cache, dynamic classes and authoring for the retained UI engine

mod style_authoring;
mod style_cache;
mod style_dynamic;
mod style_parameters;
mod style_program;
#[cfg(test)]
mod style_program_source_tests;
mod style_programs;
mod style_relationship_variants;
mod style_responsive_threshold;

#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_core::*;
use sytui_engine_core::{
    DirtyFlags, EngineError, EngineResult, RichStyleBudget, RichStyleMeasure, RichStyleScope,
    release_rich, reserve_rich, reserve_rich_vector,
};
use sytui_engine_css::style_css;
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_layout::*;
use sytui_engine_layout::{
    LayoutLength, LayoutViewport, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES,
    MAX_RESPONSIVE_VARIANT_NAME_BYTES, ResponsiveRange,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_paint::*;
use sytui_engine_paint::{PaintColor, PaintPoint};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_style::*;
use sytui_engine_style::{
    ByteSpan, CONTAINER_BREAKPOINTS, CSS_COLOR_NAMES, CSS_INHERIT_BACKGROUND,
    CompiledStyleDeclaration, CompiledStyleValue, InternedUtilityList, MAX_CLASS_NAME_TOKENS,
    MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES, MAX_STYLE_DATA_STATE_ENTRIES,
    MAX_STYLE_DATA_STATE_KEY_BYTES, MAX_STYLE_DATA_STATE_VALUE_BYTES, MAX_STYLE_RADIUS,
    MAX_STYLE_THEME_REFERENCE_DEPTH, MAX_STYLE_VALUE_SLOTS, MAX_THEME_SCOPE_DEPTH,
    MAX_UTILITY_LENGTH, MAX_VARIANT_PREFIXES, MOTION_PROGRESS_MAX, MotionEasing, MotionRepeat,
    MotionSampledValue, MotionTimelinePhase, MotionTiming, PALETTE, ParsedUtilityList,
    ROOT_THEME_SCOPE, STYLE_CORE_NAMESPACE, STYLE_THEME_DEFAULT_NAMESPACE,
    StyleCapabilityRequirement, StyleCascade, StyleCascadeInput, StyleCascadeLayer, StyleCatalog,
    StyleCatalogDependency, StyleCatalogIdentity, StyleCatalogValuePolicy, StyleColorDepth,
    StyleComputedStyle, StyleContextGeneration, StyleDeclarations, StyleDependencySet,
    StyleEnvironment, StyleEnvironmentGenerations, StyleExtensionError, StyleExtensionIdentity,
    StyleExtensionRegistry, StyleGradient, StyleGradientStop, StyleIR, StyleLength,
    StyleLocalStateKey, StyleLocalVariantContext, StyleLocalVariantPredicate,
    StyleMotionPreference, StylePaintColor, StylePropertyId, StyleSemanticColor, StyleShadow,
    StyleTheme, StyleThemeChange, StyleThemeDiagnostic, StyleThemeIdentity, StyleThemeResolver,
    StyleToken, StyleTokenReference, StyleTokenValue, StyleUtilityInterner, StyleValue,
    StyleValueCompilation, StyleValueCompileError, StyleValueCompiler, StyleValueSlot,
    StyleValueSlotId, StyleValueSource, StyleValueType, StyleVariantContract, ThemeConsumer,
    ThemeRead, ThemeScopeError, ThemeScopeId, ThemeScopeUpdate, ThemeScopes, UtilityInternId,
    UtilityParseError, UtilityParseErrorKind, UtilityToken, UtilityVariantPrefix, VARIANT_ORDER,
    VIEWPORT_BREAKPOINTS, btree_entry_bytes, canonical_style_catalog, canonical_style_registry,
    compile_single_admitted, compile_style_source, compile_style_source_with_extensions,
    compiled_bytes, is_rich, lower_color, owned_value_bytes, project_authoring_cascade,
    property_map_bytes, sample_motion_timing, tokenize_utility_list, unescape, value_bytes,
};

pub use style_authoring::{
    StyleAuthoringCompilation, StyleAuthoringContext, compile_style_authoring,
};
pub use style_cache::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCache, StyleCacheContext,
    StyleCacheError, StyleCacheErrorKind, StyleCacheGenerations, StyleCacheNodeIdentity,
    StyleCacheStats,
};
pub use style_dynamic::StyleDynamicClassCompiler;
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

// Sibling seam, not re-exported by `sytui-engine`.
pub use style_authoring::{StyleAuthoringNode, StyleAuthoringState, StyleAuthoringTheme};
pub use style_cache::{activate_prefix, captured_compile_count_for_test};
pub use style_program::{MAX_STYLE_PROGRAMS, StyleProgramWinnerCapture};
pub use style_programs::{
    FLEX_ONLY_PROPERTIES, InheritedPrograms, Projection, cascade_rank, condition_evidence,
    project_winners,
};
pub use style_programs::{ProgramEval, SHADOW_KEYS};
