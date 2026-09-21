//! Private intermediate program model used during bundle compilation.

use super::canonicalization::encode_candidate_semantic;
use super::validation::{
    map_provenance_error, validate_compiled_length, validate_slot, validate_source_provenance,
};
use super::{
    ByteSpan, CompiledStyleValue, MAX_STYLE_PROGRAM_DECLARATIONS, MAX_STYLE_VALUE_SLOTS,
    StyleBundleDeclaration, StyleBundleError, StyleBundleErrorKind, StyleBundleParameter,
    StyleBundleParameterId, StyleBundleProgram, StyleBundleProgramId, StyleBundleSourceProvenance,
    StyleBundleTokenProvenance, StyleBundleValue, StyleCatalog, StyleLength, StyleProgram,
    StylePropertyId, StyleSourceContribution, StyleSourceProvenance, StyleSourceSite,
    StyleThemeIdentity, StyleValue, StyleValueSlotExpression, StyleValueType,
};

pub(super) struct ProgramInput {
    pub(super) program: StyleProgram,
    pub(super) provenance: Vec<StyleBundleSourceProvenance>,
    pub(super) source_map: Vec<StyleSourceProvenance>,
}

#[derive(Clone)]
pub(super) struct CandidateProgram {
    pub(super) semantic_key: Vec<u8>,
    pub(super) declarations: Vec<CandidateDeclaration>,
    pub(super) parameters: Vec<CandidateParameter>,
    pub(super) provenance: Vec<StyleBundleSourceProvenance>,
    pub(super) source_map: Vec<StyleSourceProvenance>,
    pub(super) id: Option<StyleBundleProgramId>,
}

#[derive(Clone)]
pub(super) struct CandidateDeclaration {
    pub(super) property: StylePropertyId,
    pub(super) value: CandidateValue,
    pub(super) provenance: StyleBundleTokenProvenance,
    pub(super) contribution: StyleSourceContribution,
}

#[derive(Clone)]
pub(super) enum CandidateValue {
    Static(StyleValue),
    Length(StyleLength),
    Slot(usize),
}

#[derive(Clone)]
pub(super) struct CandidateParameter {
    pub(super) slot: usize,
    pub(super) property: StylePropertyId,
    pub(super) name: String,
    pub(super) value_type: StyleValueType,
    pub(super) default: StyleValue,
    pub(super) source: ByteSpan,
    pub(super) expression: StyleValueSlotExpression,
}

impl CandidateProgram {
    pub(super) fn assign_id(&mut self, id: StyleBundleProgramId) {
        self.id = Some(id);
    }

    pub(super) fn into_public(self) -> Result<StyleBundleProgram, StyleBundleError> {
        let id = self.id.ok_or_else(|| {
            StyleBundleError::invalid_program("bundle program ID was not assigned")
        })?;
        let parameters = self
            .parameters
            .into_iter()
            .map(|parameter| {
                let slot = u32::try_from(parameter.slot)
                    .map_err(|_| StyleBundleError::overflow("parameter slot overflowed"))?;
                let id = StyleBundleParameterId::new(id, slot).ok_or_else(|| {
                    StyleBundleError::invalid_program("bundle parameter ID is invalid")
                })?;
                Ok(StyleBundleParameter {
                    id,
                    property: parameter.property,
                    name: parameter.name,
                    value_type: parameter.value_type,
                    default: parameter.default,
                    source: parameter.source,
                    expression: parameter.expression,
                })
            })
            .collect::<Result<Vec<_>, StyleBundleError>>()?;
        let declarations = self
            .declarations
            .into_iter()
            .map(|declaration| {
                let value = match declaration.value {
                    CandidateValue::Static(value) => StyleBundleValue::Static(value),
                    CandidateValue::Length(value) => StyleBundleValue::Length(value),
                    CandidateValue::Slot(slot) => {
                        let slot = u32::try_from(slot)
                            .map_err(|_| StyleBundleError::overflow("slot index overflowed"))?;
                        StyleBundleValue::Parameter(
                            StyleBundleParameterId::new(id, slot).ok_or_else(|| {
                                StyleBundleError::invalid_program(
                                    "bundle declaration parameter ID is invalid",
                                )
                            })?,
                        )
                    }
                };
                Ok(StyleBundleDeclaration {
                    property: declaration.property,
                    value,
                    provenance: declaration.provenance,
                })
            })
            .collect::<Result<Vec<_>, StyleBundleError>>()?;
        Ok(StyleBundleProgram {
            id,
            declarations,
            parameters,
            provenance: self.provenance,
            semantic_key: self.semantic_key,
        })
    }
}

pub(super) fn candidate_from_program(
    catalog: &StyleCatalog,
    theme_identity: StyleThemeIdentity,
    theme_generation: u64,
    input: ProgramInput,
) -> Result<CandidateProgram, StyleBundleError> {
    let program = input.program;
    if program.theme_identity() != theme_identity || program.theme_generation() != theme_generation
    {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::ThemeMismatch,
            "style program theme identity or generation does not match the bundle theme",
        ));
    }
    if program.len() > MAX_STYLE_PROGRAM_DECLARATIONS {
        return Err(StyleBundleError::limit("style program declaration limit exceeded"));
    }
    let slots = program.slots();
    if slots.len() > MAX_STYLE_VALUE_SLOTS {
        return Err(StyleBundleError::limit("style program slot limit exceeded"));
    }
    let store = program.parameters();
    if store.declarations().len() != slots.len() {
        return Err(StyleBundleError::invalid_program(
            "style program parameter declarations do not match its slots",
        ));
    }
    let parameters = candidate_parameters(catalog, slots, store)?;
    let declarations = candidate_declarations(catalog, &program, slots)?;
    let mut provenance = input.provenance;
    for source in &provenance {
        validate_source_provenance(source)?;
    }
    provenance.sort_unstable();
    provenance.dedup();
    let mut source_map = input.source_map;
    source_map.sort_unstable();
    source_map.dedup();
    if source_map.is_empty() && !provenance.is_empty() {
        for source in &provenance {
            let site = StyleSourceSite::file(source.file(), source.span())
                .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
            for declaration in &declarations {
                source_map.push(StyleSourceProvenance::from_site(
                    StyleBundleProgramId::new(1).ok_or_else(|| {
                        StyleBundleError::overflow("temporary provenance ID is invalid")
                    })?,
                    site.clone(),
                    declaration.property,
                    declaration.contribution,
                ));
            }
        }
    }
    let mut candidate = CandidateProgram {
        semantic_key: Vec::new(),
        declarations,
        parameters,
        provenance,
        source_map,
        id: None,
    };
    candidate.semantic_key = encode_candidate_semantic(&candidate)?;
    Ok(candidate)
}

fn candidate_parameters(
    catalog: &StyleCatalog,
    slots: &[crate::StyleValueSlot],
    store: &crate::style_parameters::StyleParameterStore,
) -> Result<Vec<CandidateParameter>, StyleBundleError> {
    let mut parameters = Vec::with_capacity(slots.len());
    for (slot, declaration) in slots.iter().zip(store.declarations()) {
        validate_slot(
            catalog,
            slot.property(),
            slot.value_type(),
            slot.source(),
            slot.expression(),
        )?;
        crate::style_parameters::validate_parameter_name(declaration.name())
            .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
        if declaration.name() != slot.expression().name() {
            return Err(StyleBundleError::invalid_program(
                "style parameter name differs from its structured expression",
            ));
        }
        if declaration.value_type() != slot.value_type() {
            return Err(StyleBundleError::invalid_program(
                "style program parameter schema differs from its slot schema",
            ));
        }
        slot.value_type()
            .validate_value(declaration.default_value())
            .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
        parameters.push(CandidateParameter {
            slot: parameters.len(),
            property: slot.property(),
            name: declaration.name().to_owned(),
            value_type: declaration.value_type().clone(),
            default: declaration.default_value().clone(),
            source: slot.source(),
            expression: slot.expression().clone(),
        });
    }
    Ok(parameters)
}

fn candidate_declarations(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    slots: &[crate::StyleValueSlot],
) -> Result<Vec<CandidateDeclaration>, StyleBundleError> {
    let mut declarations = Vec::with_capacity(program.len());
    for (index, declaration) in program.declarations().iter().enumerate() {
        let property = declaration.property();
        let entry = catalog.get(property).ok_or_else(|| {
            StyleBundleError::invalid_program(format!(
                "style program property {} is absent from the catalog",
                property.get()
            ))
        })?;
        if !entry.is_supported() || !entry.is_authorable() {
            return Err(StyleBundleError::invalid_program(
                "style program declaration targets a non-authorable catalog property",
            ));
        }
        let value = match declaration.value() {
            CompiledStyleValue::Static(value) => {
                entry
                    .validate_value(value)
                    .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
                CandidateValue::Static(value.clone())
            }
            CompiledStyleValue::Length(value) => {
                validate_compiled_length(entry, value)?;
                CandidateValue::Length(value.clone())
            }
            CompiledStyleValue::Slot(slot) => {
                let index = slots
                    .iter()
                    .position(|candidate| candidate.id() == slot.id())
                    .ok_or_else(|| {
                        StyleBundleError::invalid_program(
                            "style declaration references an unknown slot",
                        )
                    })?;
                if slot.property() != property {
                    return Err(StyleBundleError::invalid_program(
                        "style declaration property differs from its slot property",
                    ));
                }
                CandidateValue::Slot(index)
            }
        };
        let provenance = StyleBundleTokenProvenance::from_utility(declaration.provenance())?;
        let contribution = if program
            .declarations()
            .iter()
            .rposition(|candidate| candidate.property() == property)
            == Some(index)
        {
            StyleSourceContribution::Winner
        } else {
            StyleSourceContribution::Overridden
        };
        declarations.push(CandidateDeclaration { property, value, provenance, contribution });
    }
    Ok(declarations)
}
