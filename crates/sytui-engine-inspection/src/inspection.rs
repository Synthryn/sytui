pub(in crate::inspection) use std::{collections::BTreeMap, fmt};

pub(in crate::inspection) use sytui_protocol::Revision;

pub(in crate::inspection) use crate::{
    CompiledStyleValue, LayoutLength, StyleCapabilityRequirement, StyleCascadeLayer, StyleCatalog,
    StyleCatalogDependency, StyleCatalogEntry, StyleComputedStyle, StyleContextGeneration,
    StylePaintCellOutcome, StylePaintRichOutcome, StylePropertyId, StyleThemeDiagnosticCode,
    StyleValue, StyleValueOrigin, StyleValueProvenance,
};

mod helpers;
mod merge;
mod model;
mod projection;
mod queries;

use crate::{StyleLengthInspection, StyleValueInspection};
pub use merge::{
    MAX_STYLE_MERGE_NAME_BYTES, StyleMergeEntry, StyleMergeInspection, StyleMergeSource,
};
pub use model::{
    CURRENT_STYLE_INSPECTION_REVISION, MAX_STYLE_INSPECTION_DIAGNOSTICS,
    MAX_STYLE_INSPECTION_PROPERTIES, MAX_STYLE_INSPECTION_VARIANTS, ResolvedStyleInspection,
    StyleDegradationInspection, StyleInspectionDiagnostic, StyleInspectionError,
    StyleInspectionErrorKind, StyleProgramSourceInspection, StyleProgramSourceKind,
    StylePropertyInspection, StyleVariantInspection, StyleVariantInspectionSource,
    StyleWinnerInspection, VariantInspectionSnapshot,
};
pub use projection::{
    StyleInspectionProjectionPlan, build_canonical_projection, plan_canonical_projection,
};
pub use queries::{inspect_style_program, inspect_theme_style, inspect_token_variants};
