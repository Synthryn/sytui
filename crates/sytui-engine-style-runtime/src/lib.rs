//! Style parameters, programs, relationship variants, cache, dynamic classes and authoring for the retained UI engine
#![deny(missing_docs)]

#[cfg(feature = "unsent-mutations")]
mod style_authoring;
mod style_cache;
#[cfg(feature = "unsent-mutations")]
mod style_dynamic;
mod style_parameters;
mod style_program;
#[cfg(test)]
mod style_program_source_tests;
mod style_programs;
mod style_relationship_variants;
#[cfg(feature = "unsent-mutations")]
mod style_responsive_threshold;

#[cfg(test)]
use sytui_engine_core::*;
use sytui_engine_core::{
    DirtyFlags, EngineError, EngineResult, RichStyleBudget, RichStyleMeasure, RichStyleScope,
    release_rich, reserve_rich,
};
use sytui_engine_css::style_css;
use sytui_engine_layout::{LayoutViewport, MAX_LAYOUT_DEPTH, MAX_LAYOUT_NODES};
#[cfg(test)]
use sytui_engine_style::*;
use sytui_engine_style::{
    ByteSpan, CompiledStyleDeclaration, CompiledStyleValue, MAX_CLASS_NAME_TOKENS,
    MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES, MAX_STYLE_DATA_STATE_ENTRIES,
    MAX_STYLE_DATA_STATE_KEY_BYTES, MAX_STYLE_DATA_STATE_VALUE_BYTES, MAX_STYLE_RADIUS,
    MAX_STYLE_VALUE_SLOTS, MAX_THEME_SCOPE_DEPTH, MAX_UTILITY_LENGTH, MAX_VARIANT_PREFIXES,
    MOTION_PROGRESS_MAX, MotionEasing, MotionRepeat, MotionTimelinePhase, MotionTiming,
    ParsedUtilityList, ROOT_THEME_SCOPE, STYLE_CORE_NAMESPACE, StyleCapabilityRequirement,
    StyleCatalog, StyleCatalogDependency, StyleCatalogIdentity, StyleCatalogValuePolicy,
    StyleColorDepth, StyleComputedStyle, StyleContextGeneration, StyleDeclarations,
    StyleDependencySet, StyleEnvironment, StyleEnvironmentGenerations, StyleExtensionError,
    StyleExtensionIdentity, StyleExtensionRegistry, StyleLength, StyleLocalStateKey,
    StyleLocalVariantContext, StyleLocalVariantPredicate, StylePropertyId, StyleTheme,
    StyleThemeDiagnostic, StyleThemeResolver, StyleValue, StyleValueCompilation,
    StyleValueCompileError, StyleValueSlot, StyleValueSlotId, StyleValueSource, StyleValueType,
    ThemeConsumer, ThemeRead, ThemeScopeError, ThemeScopeId, ThemeScopeUpdate, ThemeScopes,
    UtilityParseError, UtilityVariantPrefix, btree_entry_bytes, compile_style_source,
    compile_style_source_with_extensions, is_rich, property_map_bytes, sample_motion_timing,
    tokenize_utility_list, value_bytes,
};
// What only class compilation and style authoring use.
#[cfg(feature = "unsent-mutations")]
use {
    sytui_engine_core::reserve_rich_vector,
    sytui_engine_layout::{
        LayoutLength, MAX_LAYOUT_DIMENSION, MAX_RESPONSIVE_VARIANT_NAME_BYTES, ResponsiveRange,
    },
    sytui_engine_paint::{PaintColor, PaintPoint},
    sytui_engine_style::{
        CONTAINER_BREAKPOINTS, CSS_COLOR_NAMES, CSS_INHERIT_BACKGROUND, InternedUtilityList,
        MAX_STYLE_THEME_REFERENCE_DEPTH, MotionSampledValue, PALETTE,
        STYLE_THEME_DEFAULT_NAMESPACE, StyleCascade, StyleCascadeInput, StyleCascadeLayer,
        StyleGradient, StyleGradientStop, StyleIR, StyleMotionPreference, StylePaintColor,
        StyleSemanticColor, StyleShadow, StyleThemeChange, StyleToken, StyleTokenReference,
        StyleTokenValue, StyleUtilityInterner, StyleValueCompiler, StyleVariantContract,
        UtilityInternId, UtilityParseErrorKind, UtilityToken, VARIANT_ORDER, VIEWPORT_BREAKPOINTS,
        canonical_style_catalog, canonical_style_registry, compile_single_admitted, compiled_bytes,
        lower_color, owned_value_bytes, project_authoring_cascade, unescape,
    },
};

#[cfg(feature = "unsent-mutations")]
pub use style_authoring::{
    StyleAuthoringCompilation, StyleAuthoringContext, compile_style_authoring,
};
#[cfg(feature = "unsent-mutations")]
pub use style_cache::StyleCache;
pub use style_cache::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCacheContext, StyleCacheError,
    StyleCacheErrorKind, StyleCacheNodeIdentity, StyleCacheStats,
};
#[cfg(feature = "unsent-mutations")]
pub use style_dynamic::StyleDynamicClassCompiler;
pub use style_parameters::{
    MAX_STYLE_PARAMETER_DECLARATIONS, MAX_STYLE_PARAMETER_NAME_BYTES, MAX_STYLE_PARAMETER_UPDATES,
    StyleParameterBatch, StyleParameterError, StyleParameterErrorKind, StyleParameterId,
    StyleParameterInvalidation, StyleParameterUpdate, StyleProgramId,
};
pub use style_program::{
    MAX_STYLE_PROGRAM_DECLARATIONS, StyleProgram, StyleProgramError, compile_style_program,
    compile_style_program_source, compile_style_program_source_with_extensions,
    compile_style_program_with_extensions, compile_style_program_with_inspection,
};
pub use style_programs::{
    ContrastPreference, MAX_PROGRAM_ATTACHMENTS, MAX_PROGRAM_STORE_BYTES, MAX_REGISTERED_PROGRAMS,
    OwnedProgramRecord, ProgramEnvironment, ProgramStore, ProgramStyleStats, StyleDiagnostic,
    validate_programs,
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
#[cfg(feature = "unsent-mutations")]
pub use style_authoring::{StyleAuthoringNode, StyleAuthoringState, StyleAuthoringTheme};
#[cfg(feature = "unsent-mutations")]
pub use style_cache::{activate_prefix, captured_compile_count_for_test};
pub use style_program::{MAX_STYLE_PROGRAMS, StyleProgramWinnerCapture};
pub use style_programs::{
    FLEX_ONLY_PROPERTIES, InheritedPrograms, Limit, Projection, WRITING_DIRECTION, cascade_rank,
    condition_evidence, project_winners,
};
pub use style_programs::{ProgramEval, SHADOW_KEYS};
