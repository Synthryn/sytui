//! Inspection of compiled programs, theme styles and authored-token variants.

use super::helpers::{canonical_variant_code, property_inspection};
use super::{
    CURRENT_STYLE_INSPECTION_REVISION, MAX_STYLE_INSPECTION_DIAGNOSTICS,
    MAX_STYLE_INSPECTION_PROPERTIES, MAX_STYLE_INSPECTION_VARIANTS, ResolvedStyleInspection,
    StyleCapabilityRequirement, StyleCatalog, StyleCatalogDependency, StyleComputedStyle,
    StyleContextGeneration, StyleInspectionDiagnostic, StyleInspectionError,
    StyleVariantInspection, StyleVariantInspectionSource, StyleWinnerInspection,
    VariantInspectionSnapshot,
};

/// Inspect a theme-resolved style, including source origin and fallback state.
#[must_use]
pub fn inspect_theme_style(
    catalog: &StyleCatalog,
    style: &StyleComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection(
            entry,
            value,
            StyleWinnerInspection::from_theme(style.provenance(*property)),
        ));
    }
    let mut diagnostics = Vec::new();
    for diagnostic in style.diagnostics().iter().take(MAX_STYLE_INSPECTION_DIAGNOSTICS) {
        diagnostics.push(StyleInspectionDiagnostic::new(diagnostic.code(), diagnostic.property()));
    }
    truncated |= style.diagnostics().len() > diagnostics.len();
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics,
        truncated,
    }
}

/// Inspect a compiled style program using its captured producer decisions.
///
/// The program must have been compiled with winner capture enabled. This
/// projection reuses its existing theme resolution, diagnostics, and bounded
/// value summary; it does not resolve style a second time.
///
/// # Errors
///
/// Returns an error when capture is disabled or the program belongs to a
/// different catalog.
pub fn inspect_style_program(
    catalog: &StyleCatalog,
    program: &crate::StyleProgram,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    let plan = super::projection::plan_program_projection(catalog, program)?;
    super::projection::build_program_projection(catalog, program, plan)
}

/// Inspect authored-token variant membership from caller-observed activity.
///
/// `active[i]` is whether token `i` survived the lowering's own relationship,
/// local-data and environment predicates. Prefix text is mapped to canonical
/// codes and never copied.
#[must_use]
pub fn inspect_token_variants(
    classes: &crate::ParsedUtilityList,
    active: &[bool],
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, token) in classes.iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let active = active.get(ordinal).copied().unwrap_or(false);
        let code = token
            .prefixes()
            .first()
            .map_or("local", |prefix| canonical_variant_code(&prefix.unescaped()));
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Local,
            ordinal,
            Some(ordinal as u64),
            code,
            active,
            if token.prefixes().is_empty() {
                StyleCatalogDependency::None
            } else {
                StyleCatalogDependency::State
            },
            if token.prefixes().is_empty() {
                StyleContextGeneration::Static
            } else {
                StyleContextGeneration::Frame
            },
            StyleCapabilityRequirement::None,
            (!active && !token.prefixes().is_empty()).then_some("predicate-inactive"),
            token.prefixes().len(),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Local,
        variants,
        truncated,
    }
}
