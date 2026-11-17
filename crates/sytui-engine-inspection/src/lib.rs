//! Style, paint and graphics inspection snapshots for the retained UI engine

mod inspection;
#[cfg(test)]
mod style_program_tests;

#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_graphics::*;
use sytui_engine_graphics::{
    CrossPlaneDamage, CrossPlaneDamagePlan, GraphicsFramePlan, MAX_GRAPHICS_FRAME_DAMAGE_REGIONS,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_layout::*;
use sytui_engine_layout::{LayoutLength, ResponsiveVariantEvaluation, ResponsiveVariantProgram};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_paint::*;
use sytui_engine_paint::{
    MAX_PAINT_CONTEXTS, MAX_PAINT_NODES, NativeTextPolicy, NativeTextSource, PaintContextId,
    PaintErrorKind, PaintIR, PaintNode, PaintNodeKind, PaintOrder, PaintOrderErrorKind, PaintRect,
    PaintResourceKind, PaintResourceRef, PaintStackingContextKind, RasterPromotionErrorKind,
    RasterPromotionFallback, RasterPromotionFallbackReason, RasterPromotionPlan, StackingMetadata,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_style::*;
use sytui_engine_style::{
    CompiledStyleValue, ComputedStyle, MAX_STYLE_REGISTRY_ENTRIES, MAX_VARIANT_PREFIXES,
    ParsedUtilityList, STYLE_VARIANT_INVENTORY, StyleCapabilityRequirement, StyleCascade,
    StyleCascadeInput, StyleCascadeLayer, StyleCascadeProvenance, StyleCascadeTypedInput,
    StyleCatalog, StyleCatalogDependency, StyleCatalogEntry, StyleCatalogIdentity,
    StyleContextGeneration, StyleEnvironment, StyleFallbackCategory, StyleLength,
    StyleLengthInspection, StylePaintCellOutcome, StylePaintRichOutcome, StylePropertyFamily,
    StylePropertyId, StyleSemanticColor, StyleThemeDiagnosticCode, StyleValue,
    StyleValueInspection, StyleValueOrigin, StyleValueProvenance, StyleVariantContract,
    StyleVariantReasonCode, ThemeComputedStyle, TypedComputedStyle, canonical_style_catalog,
    storage,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_style_runtime::*;
use sytui_engine_style_runtime::{
    StyleProgram, StyleProgramWinnerCapture, StyleRelationshipEvaluation, StyleRelationshipProgram,
};

pub use inspection::{
    CURRENT_STYLE_INSPECTION_REVISION, DamageInspection, GraphicsInspectionSnapshot,
    MAX_STYLE_INSPECTION_CONTEXTS, MAX_STYLE_INSPECTION_DIAGNOSTICS, MAX_STYLE_INSPECTION_NODES,
    MAX_STYLE_INSPECTION_PROPERTIES, MAX_STYLE_INSPECTION_REGIONS, MAX_STYLE_INSPECTION_VARIANTS,
    MAX_STYLE_MERGE_NAME_BYTES, PaintContextInspection, PaintIRInspectionSnapshot,
    PaintInspectionSnapshot, PaintNodeInspection, PaintPromotionFallbackInspection,
    PaintPromotionInspection, PaintResourceInspection, PaintTextSourceCategory,
    ResolvedStyleInspection, StyleDegradationInspection, StyleInspectionDiagnostic,
    StyleInspectionError, StyleInspectionErrorKind, StyleInspectionProjectionPlan,
    StyleInspectionSnapshot, StyleMergeEntry, StyleMergeInspection, StyleMergeSource,
    StyleProgramSourceInspection, StyleProgramSourceKind, StylePropertyInspection,
    StyleVariantInspection, StyleVariantInspectionSnapshot, StyleVariantInspectionSource,
    StyleWinnerInspection, VariantInspectionSnapshot, inspect_environment_variants,
    inspect_graphics_frame, inspect_paint, inspect_paint_ir, inspect_paint_ir_with_graphics,
    inspect_relationship_variants, inspect_resolved_style, inspect_responsive_variants,
    inspect_style, inspect_style_cascade, inspect_style_program, inspect_theme_style,
    inspect_typed_cascade, inspect_typed_style, inspect_variants,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use inspection::{
    build_canonical_projection, inspect_token_variants, plan_canonical_projection,
};
