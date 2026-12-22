//! Style inspection snapshots for the retained UI engine
#![deny(missing_docs)]

mod inspection;
#[cfg(test)]
mod style_program_tests;

use sytui_engine_layout::LayoutLength;
#[cfg(test)]
use sytui_engine_paint::*;
#[cfg(test)]
use sytui_engine_style::*;
use sytui_engine_style::{
    CompiledStyleValue, MAX_STYLE_REGISTRY_ENTRIES, MAX_VARIANT_PREFIXES, ParsedUtilityList,
    STYLE_VARIANT_INVENTORY, StyleCapabilityRequirement, StyleCascadeLayer, StyleCatalog,
    StyleCatalogDependency, StyleCatalogEntry, StyleCatalogIdentity, StyleComputedStyle,
    StyleContextGeneration, StyleFallbackCategory, StyleLength, StyleLengthInspection,
    StylePaintCellOutcome, StylePaintRichOutcome, StylePropertyFamily, StylePropertyId,
    StyleSemanticColor, StyleThemeDiagnosticCode, StyleValue, StyleValueInspection,
    StyleValueOrigin, StyleValueProvenance, canonical_style_catalog, storage,
};
#[cfg(test)]
use sytui_engine_style_runtime::*;
use sytui_engine_style_runtime::{StyleProgram, StyleProgramWinnerCapture};

pub use inspection::{
    CURRENT_STYLE_INSPECTION_REVISION, MAX_STYLE_INSPECTION_DIAGNOSTICS,
    MAX_STYLE_INSPECTION_PROPERTIES, MAX_STYLE_INSPECTION_VARIANTS, MAX_STYLE_MERGE_NAME_BYTES,
    ResolvedStyleInspection, StyleDegradationInspection, StyleInspectionDiagnostic,
    StyleInspectionError, StyleInspectionErrorKind, StyleInspectionProjectionPlan, StyleMergeEntry,
    StyleMergeInspection, StyleMergeSource, StyleProgramSourceInspection, StyleProgramSourceKind,
    StylePropertyInspection, StyleVariantInspection, StyleVariantInspectionSource,
    StyleWinnerInspection, VariantInspectionSnapshot, inspect_style_program, inspect_theme_style,
};

// For sibling crates only; `sytui-engine` does not re-export these.
pub use inspection::{
    build_canonical_projection, inspect_token_variants, plan_canonical_projection,
};
