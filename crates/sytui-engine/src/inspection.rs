//! Bounded, redacted inspection projections for style and paint decisions.
//!
//! Inspection is deliberately a projection rather than a debug dump.  It
//! retains stable identities, decision codes, and small scalar summaries while
//! omitting source tokens, theme values, paint payloads, resource bytes, and
//! terminal protocol data.  Every collection is hard bounded so this API is
//! safe to leave available in production builds.

pub(in crate::inspection) use std::{collections::BTreeMap, fmt};

pub(in crate::inspection) use sytui_protocol::Revision;

pub(in crate::inspection) use crate::{
    CompiledStyleValue, ComputedStyle, CrossPlaneDamage, CrossPlaneDamagePlan, GraphicsFramePlan,
    LayoutLength, PaintIR, PaintNode, PaintNodeKind, PaintOrder, PaintRect, PaintResourceKind,
    PaintResourceRef, RasterPromotionFallback, RasterPromotionPlan, StyleCapabilityRequirement,
    StyleCascadeLayer, StyleCascadeProvenance, StyleCatalog, StyleCatalogDependency,
    StyleCatalogEntry, StyleContextGeneration, StyleEnvironment, StyleLocalVariantResult,
    StylePaintCellOutcome, StylePaintRichOutcome, StylePropertyId, StyleRelationshipEvaluation,
    StyleRelationshipProgram, StyleThemeDiagnosticCode, StyleValue, StyleValueKind,
    StyleValueOrigin, StyleValueProvenance, StyleVariantReasonCode, ThemeComputedStyle,
    TypedComputedStyle,
};

mod assignment;
mod merge;
mod model;
mod projection;
mod queries;
mod snapshots;
mod validation;

pub(crate) use assignment::{LoweredField, StyleAssignmentRecorder};
pub use assignment::{
    MAX_STYLE_ASSIGNMENT_CONTRIBUTORS, MAX_STYLE_ASSIGNMENT_ENTRIES, StyleAssignmentCause,
    StyleAssignmentEntry, StyleAssignmentInspection,
};
pub use merge::{
    MAX_STYLE_MERGE_NAME_BYTES, StyleMergeEntry, StyleMergeInspection, StyleMergeSource,
};
pub use model::{
    CURRENT_STYLE_INSPECTION_REVISION, MAX_STYLE_INSPECTION_CONTEXTS,
    MAX_STYLE_INSPECTION_DIAGNOSTICS, MAX_STYLE_INSPECTION_NODES, MAX_STYLE_INSPECTION_PROPERTIES,
    MAX_STYLE_INSPECTION_REGIONS, MAX_STYLE_INSPECTION_VARIANTS, ResolvedStyleInspection,
    StyleDegradationInspection, StyleInspectionDiagnostic, StyleInspectionError,
    StyleInspectionErrorKind, StyleInspectionSnapshot, StyleLengthInspection,
    StyleProgramSourceInspection, StyleProgramSourceKind, StylePropertyInspection,
    StyleValueInspection, StyleVariantInspection, StyleVariantInspectionSnapshot,
    StyleVariantInspectionSource, StyleWinnerInspection, VariantInspectionSnapshot,
};
pub use projection::StyleInspectionProjectionPlan;
pub(crate) use projection::{build_canonical_projection, plan_canonical_projection};
pub(crate) use queries::inspect_token_variants;
pub use queries::{
    inspect_environment_variants, inspect_graphics_frame, inspect_local_variants, inspect_paint,
    inspect_paint_ir, inspect_paint_ir_with_graphics, inspect_relationship_variants,
    inspect_resolved_style, inspect_responsive_variants, inspect_style, inspect_style_cascade,
    inspect_style_program, inspect_theme_style, inspect_typed_cascade, inspect_typed_style,
    inspect_variants,
};
pub use snapshots::{
    DamageInspection, GraphicsInspectionSnapshot, PaintContextInspection,
    PaintIRInspectionSnapshot, PaintInspectionSnapshot, PaintNodeInspection,
    PaintPromotionFallbackInspection, PaintPromotionInspection, PaintResourceInspection,
    PaintTextSourceCategory,
};
