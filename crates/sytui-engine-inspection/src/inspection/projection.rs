//! Allocation-checked projection of one captured style program.
//!
//! The plan and the builder share one borrowed walk over the program's
//! computed values, so the heap the plan charges is exactly what the builder
//! allocates: one `try_reserve_exact` per vector, every property name reserved
//! before it is copied, and no growth. Callers that meter heap admission
//! charge `StyleInspectionProjectionPlan::heap_bytes` *before* calling the
//! builder and drop the result before refunding it.

use super::snapshots::helpers::{inspect_compiled_value, property_inspection_named};
use super::{
    CURRENT_STYLE_INSPECTION_REVISION, MAX_STYLE_INSPECTION_DIAGNOSTICS,
    MAX_STYLE_INSPECTION_PROPERTIES, ResolvedStyleInspection, StyleCatalog,
    StyleInspectionDiagnostic, StyleInspectionError, StyleProgramSourceInspection,
    StyleProgramSourceKind, StylePropertyInspection, StyleValueInspection, StyleWinnerInspection,
};
use crate::storage;
use crate::{StyleCatalogEntry, StyleProgram, StyleValue};

/// Exact heap a program projection will own, computed without allocating.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleInspectionProjectionPlan {
    properties: usize,
    diagnostics: usize,
    name_bytes: usize,
    heap_bytes: usize,
    truncated: bool,
}

impl StyleInspectionProjectionPlan {
    /// Return the checked heap bytes the built projection will own.
    #[must_use]
    pub const fn heap_bytes(self) -> usize {
        self.heap_bytes
    }

    /// A plan that under-promises, for refusal tests.
    #[must_use]
    pub const fn reduced_for_test(self, properties: usize, heap_bytes: usize) -> Self {
        Self { properties, heap_bytes, ..self }
    }

    /// Return the number of properties the projection will contain.
    #[must_use]
    pub const fn properties(self) -> usize {
        self.properties
    }

    /// Return whether the existing bounds truncate the projection.
    #[must_use]
    pub const fn truncated(self) -> bool {
        self.truncated
    }
}

/// The one borrowed walk shared by planning and building.
fn walk<'a>(
    catalog: &'a StyleCatalog,
    program: &'a StyleProgram,
) -> (impl Iterator<Item = (&'a StyleCatalogEntry, &'a StyleValue)> + 'a, bool) {
    let values = program.computed().values();
    let mut truncated = values.len() > MAX_STYLE_INSPECTION_PROPERTIES;
    truncated |= values.keys().any(|property| catalog.get(*property).is_none());
    let items = values
        .iter()
        .filter_map(|(property, value)| Some((catalog.get(*property)?, value)))
        .take(MAX_STYLE_INSPECTION_PROPERTIES);
    (items, truncated)
}

fn require_capture<'a>(
    catalog: &StyleCatalog,
    program: &'a StyleProgram,
) -> Result<&'a crate::StyleProgramWinnerCapture, StyleInspectionError> {
    if program.catalog_identity() != crate::StyleCatalogIdentity::from_catalog(catalog) {
        return Err(StyleInspectionError::invalid(
            "style program catalog does not match inspection catalog",
        ));
    }
    program.winner_capture().ok_or_else(|| {
        StyleInspectionError::invalid("style program was not compiled with winner capture")
    })
}

fn overflow() -> StyleInspectionError {
    StyleInspectionError::limit("style inspection projection size overflowed")
}

/// Plan the projection of a captured program without allocating.
///
/// # Errors
///
/// Returns an error when the program belongs to another catalog, was not
/// compiled with winner capture, or its footprint is not representable.
pub(crate) fn plan_program_projection(
    catalog: &StyleCatalog,
    program: &StyleProgram,
) -> Result<StyleInspectionProjectionPlan, StyleInspectionError> {
    require_capture(catalog, program)?;
    let (items, mut truncated) = walk(catalog, program);
    let (mut properties, mut name_bytes) = (0_usize, 0_usize);
    for (entry, _) in items {
        properties += 1;
        name_bytes = storage::add(name_bytes, entry.name().len()).ok_or_else(overflow)?;
    }
    let diagnostics = program.computed().diagnostics().len().min(MAX_STYLE_INSPECTION_DIAGNOSTICS);
    truncated |= program.computed().diagnostics().len() > diagnostics;
    let heap_bytes = storage::vec_bytes::<StylePropertyInspection>(properties)
        .and_then(|bytes| {
            storage::add(bytes, storage::vec_bytes::<StyleInspectionDiagnostic>(diagnostics)?)
        })
        .and_then(|bytes| storage::add(bytes, name_bytes))
        .ok_or_else(overflow)?;
    Ok(StyleInspectionProjectionPlan { properties, diagnostics, name_bytes, heap_bytes, truncated })
}

/// Build the projection under a plan that was admitted beforehand.
///
/// # Errors
///
/// Returns a limit error when an allocation fails or the plan no longer
/// describes the program, and an invalid-input error for a foreign or
/// uncaptured program. Nothing is retained on failure.
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn build_program_projection(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    plan: StyleInspectionProjectionPlan,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    let capture = require_capture(catalog, program)?;
    let (items, truncated) = walk(catalog, program);
    let mut properties = Vec::new();
    properties
        .try_reserve_exact(plan.properties)
        .map_err(|_| StyleInspectionError::limit("style inspection property allocation failed"))?;
    for (entry, value) in items {
        if properties.len() >= plan.properties {
            return Err(StyleInspectionError::limit("style inspection plan is stale"));
        }
        let mut name = String::new();
        name.try_reserve_exact(entry.name().len())
            .map_err(|_| StyleInspectionError::limit("style inspection name allocation failed"))?;
        name.push_str(entry.name());
        let id = entry.id();
        let mut property = property_inspection_named(
            entry,
            value,
            StyleWinnerInspection::from_theme(program.computed().provenance(id)),
            name,
        );
        annotate_winner(&mut property, catalog, program, capture);
        properties.push(property);
    }
    let mut diagnostics = Vec::new();
    diagnostics.try_reserve_exact(plan.diagnostics).map_err(|_| {
        StyleInspectionError::limit("style inspection diagnostic allocation failed")
    })?;
    diagnostics.extend(program.computed().diagnostics().iter().take(plan.diagnostics).map(
        |diagnostic| StyleInspectionDiagnostic::new(diagnostic.code(), diagnostic.property()),
    ));
    let mut truncated = truncated;
    truncated |= program.computed().diagnostics().len() > diagnostics.len();
    let inspection = ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics,
        truncated,
    };
    match inspection.checked_heap_bytes() {
        Some(actual) if actual <= plan.heap_bytes && properties_match(&inspection, plan) => {
            Ok(inspection)
        }
        _ => Err(StyleInspectionError::limit("style inspection exceeded its admitted heap")),
    }
}

fn properties_match(
    inspection: &ResolvedStyleInspection,
    plan: StyleInspectionProjectionPlan,
) -> bool {
    inspection.properties.len() == plan.properties
        && inspection.diagnostics.len() == plan.diagnostics
        && plan.name_bytes <= plan.heap_bytes
        && plan.truncated == inspection.truncated
}

fn annotate_winner(
    property: &mut StylePropertyInspection,
    catalog: &StyleCatalog,
    program: &StyleProgram,
    capture: &crate::StyleProgramWinnerCapture,
) {
    let id = property.property;
    let selected = capture.local.get(&id).copied();
    property.winner.selected_declaration_index = selected;
    property.winner.program_source = capture
        .parameter
        .get(&id)
        .copied()
        .map(|index| {
            StyleProgramSourceInspection::new(StyleProgramSourceKind::Parameter, index, None)
        })
        .or_else(|| {
            capture.contextual_length.get(&id).copied().map(|index| {
                if program.retained_contextual_length(catalog, id).is_none() {
                    return StyleProgramSourceInspection::new(
                        StyleProgramSourceKind::UnsupportedContextualLength,
                        index,
                        None,
                    );
                }
                match program
                    .declarations()
                    .get(index)
                    .filter(|declaration| declaration.property() == id)
                    .map(|declaration| inspect_compiled_value(declaration.value()))
                {
                    Some(StyleValueInspection::Length(length)) => {
                        StyleProgramSourceInspection::new(
                            StyleProgramSourceKind::ContextualLength,
                            index,
                            Some(length),
                        )
                    }
                    Some(_) | None => StyleProgramSourceInspection::new(
                        StyleProgramSourceKind::Unresolved,
                        index,
                        None,
                    ),
                }
            })
        })
        .or_else(|| {
            selected.map(|index| {
                StyleProgramSourceInspection::new(StyleProgramSourceKind::Local, index, None)
            })
        })
        .or_else(|| {
            capture.unresolved.get(&id).copied().map(|index| {
                StyleProgramSourceInspection::new(StyleProgramSourceKind::Unresolved, index, None)
            })
        });
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn canonical() -> Result<&'static StyleCatalog, StyleInspectionError> {
    crate::canonical_style_catalog()
        .map_err(|_| StyleInspectionError::invalid("canonical style catalog is unavailable"))
}

/// Plan a program projection against the canonical catalog.
///
/// # Errors
///
/// See [`plan_program_projection`].
pub fn plan_canonical_projection(
    program: &StyleProgram,
) -> Result<StyleInspectionProjectionPlan, StyleInspectionError> {
    plan_program_projection(canonical()?, program)
}

/// Build a program projection against the canonical catalog.
///
/// # Errors
///
/// See [`build_program_projection`].
pub fn build_canonical_projection(
    program: &StyleProgram,
    plan: StyleInspectionProjectionPlan,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    build_program_projection(canonical()?, program, plan)
}
