//! Shared bundle bounds, schema, and provenance validation.

use super::canonicalization::encode_public_semantic;
use super::{
    ByteSpan, MAX_CLASS_NAME_LENGTH, MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE,
    MAX_STYLE_BUNDLE_PROGRAMS, MAX_STYLE_BUNDLE_PROVENANCE, MAX_STYLE_BUNDLE_SOURCE_BYTES,
    MAX_STYLE_BUNDLE_THEME_TOKENS, MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES,
    MAX_STYLE_PROGRAM_DECLARATIONS, MAX_STYLE_VALUE_FUNCTION_ARGUMENTS, MAX_STYLE_VALUE_SLOTS,
    StyleBundleError, StyleBundleErrorKind, StyleBundleProgram, StyleBundleSourceProvenance,
    StyleBundleTheme, StyleBundleValue, StyleCatalog, StyleLength, StylePropertyId, StyleRegistry,
    StyleSourceProvenanceMap, StyleTheme, StyleToken, StyleValue, StyleValueSlotExpression,
    StyleValueType,
};

pub(super) fn validate_slot(
    catalog: &StyleCatalog,
    property: StylePropertyId,
    schema: &StyleValueType,
    source: ByteSpan,
    expression: &StyleValueSlotExpression,
) -> Result<(), StyleBundleError> {
    let entry = catalog.get(property).ok_or_else(|| {
        StyleBundleError::invalid_program("style parameter property is absent from the catalog")
    })?;
    if entry.value_type() != schema {
        return Err(StyleBundleError::invalid_program(
            "style parameter schema differs from the catalog property schema",
        ));
    }
    validate_span(source, MAX_CLASS_NAME_LENGTH).map_err(StyleBundleError::invalid_program)?;
    validate_expression(expression)?;
    Ok(())
}

fn validate_expression(expression: &StyleValueSlotExpression) -> Result<(), StyleBundleError> {
    match expression {
        StyleValueSlotExpression::Variable(reference) => {
            if reference.name().len() > MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES {
                return Err(StyleBundleError::invalid_program(
                    "style parameter variable name exceeds its limit",
                ));
            }
        }
        StyleValueSlotExpression::Function { name, arguments } => {
            if name.is_empty()
                || name.len() > crate::MAX_UTILITY_LENGTH
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            {
                return Err(StyleBundleError::invalid_program(
                    "style parameter function name exceeds its limit",
                ));
            }
            if arguments.is_empty() || arguments.len() > MAX_STYLE_VALUE_FUNCTION_ARGUMENTS {
                return Err(StyleBundleError::limit(
                    "style parameter function argument count exceeds its limit",
                ));
            }
            if arguments.iter().any(|argument| {
                argument.is_empty()
                    || argument.len() > crate::MAX_UTILITY_LENGTH
                    || argument.chars().any(char::is_control)
            }) {
                return Err(StyleBundleError::invalid_program(
                    "style parameter function argument is outside its bound",
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn validate_compiled_length(
    entry: &crate::StyleCatalogEntry,
    value: &StyleLength,
) -> Result<(), StyleBundleError> {
    value.validate().map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
    if let Some(layout) = value.layout_length() {
        entry
            .validate_value(&StyleValue::Length(layout))
            .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
    } else if !matches!(entry.value_policy(), crate::StyleCatalogValuePolicy::Registry) {
        return Err(StyleBundleError::invalid_program(
            "context-bearing length is not admitted by the property policy",
        ));
    }
    Ok(())
}

pub(super) fn validate_programs(
    catalog: &StyleCatalog,
    programs: &[StyleBundleProgram],
) -> Result<(), StyleBundleError> {
    if programs.len() > MAX_STYLE_BUNDLE_PROGRAMS {
        return Err(StyleBundleError::limit("style bundle program limit exceeded"));
    }
    for (index, program) in programs.iter().enumerate() {
        if usize::try_from(program.id().get()).ok() != Some(index + 1) {
            return Err(StyleBundleError::invalid_program(
                "style bundle program IDs are not contiguous",
            ));
        }
        if program.declarations.len() > MAX_STYLE_PROGRAM_DECLARATIONS
            || program.parameters.len() > MAX_STYLE_VALUE_SLOTS
        {
            return Err(StyleBundleError::limit(
                "style bundle program collection exceeds its limit",
            ));
        }
        for source in &program.provenance {
            validate_source_provenance(source)?;
        }
        if program.parameters.iter().enumerate().any(|(slot, parameter)| {
            parameter.id.program() != program.id
                || usize::try_from(parameter.id.slot()).ok() != Some(slot)
        }) {
            return Err(StyleBundleError::invalid_program(
                "style bundle parameter IDs are not contiguous",
            ));
        }
        for parameter in &program.parameters {
            crate::style_parameters::validate_parameter_name(&parameter.name)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            if parameter.name != parameter.expression.name() {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter name differs from its structured expression",
                ));
            }
            let Some(entry) = catalog.get(parameter.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter property is absent from the catalog",
                ));
            };
            if entry.value_type() != &parameter.value_type {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter schema differs from the catalog",
                ));
            }
            crate::style_parameters::validate_value_type(&parameter.value_type, &parameter.default)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            validate_slot(
                catalog,
                parameter.property,
                &parameter.value_type,
                parameter.source,
                &parameter.expression,
            )?;
        }
        for declaration in &program.declarations {
            let Some(entry) = catalog.get(declaration.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle declaration property is absent from the catalog",
                ));
            };
            match &declaration.value {
                StyleBundleValue::Static(value) => entry
                    .validate_value(value)
                    .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?,
                StyleBundleValue::Length(value) => validate_compiled_length(entry, value)?,
                StyleBundleValue::Parameter(parameter) => {
                    let index = usize::try_from(parameter.slot()).map_err(|_| {
                        StyleBundleError::invalid_program("style bundle parameter index is invalid")
                    })?;
                    let Some(schema) = program.parameters.get(index) else {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration references an unknown parameter",
                        ));
                    };
                    if parameter.program() != program.id || schema.property != declaration.property
                    {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration parameter identity is inconsistent",
                        ));
                    }
                }
            }
            declaration.provenance.validate()?;
        }
        if program.semantic_key != encode_public_semantic(program)? {
            return Err(StyleBundleError::invalid_program(
                "style bundle program semantic identity is not canonical",
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_programs_against_registry(
    registry: &StyleRegistry,
    programs: &[StyleBundleProgram],
) -> Result<(), StyleBundleError> {
    for program in programs {
        for parameter in &program.parameters {
            crate::style_parameters::validate_parameter_name(&parameter.name)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            if parameter.name != parameter.expression.name() {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter name differs from its structured expression",
                ));
            }
            let Some(entry) = registry.get(parameter.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter property is absent from the registry",
                ));
            };
            if entry.value_type() != &parameter.value_type {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter schema differs from the registry",
                ));
            }
            crate::style_parameters::validate_value_type(&parameter.value_type, &parameter.default)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            validate_span(parameter.source, MAX_CLASS_NAME_LENGTH)
                .map_err(StyleBundleError::invalid_program)?;
            validate_expression(&parameter.expression)?;
        }
        for declaration in &program.declarations {
            let Some(entry) = registry.get(declaration.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle declaration property is absent from the registry",
                ));
            };
            match &declaration.value {
                StyleBundleValue::Static(value) => entry
                    .validate_value(value)
                    .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?,
                StyleBundleValue::Length(value) => {
                    value
                        .validate()
                        .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
                    if let Some(layout) = value.layout_length() {
                        entry.validate_value(&StyleValue::Length(layout)).map_err(|error| {
                            StyleBundleError::invalid_program(error.to_string())
                        })?;
                    } else if !matches!(entry.value_type(), StyleValueType::Length { .. }) {
                        return Err(StyleBundleError::invalid_program(
                            "context-bearing length property schema is not a length",
                        ));
                    }
                }
                StyleBundleValue::Parameter(parameter) => {
                    let index = usize::try_from(parameter.slot()).map_err(|_| {
                        StyleBundleError::invalid_program("style bundle parameter index is invalid")
                    })?;
                    let Some(schema) = program.parameters.get(index) else {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration references an unknown parameter",
                        ));
                    };
                    if parameter.program() != program.id || schema.property != declaration.property
                    {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration parameter identity is inconsistent",
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

pub(super) fn validate_program_records(
    programs: &[StyleBundleProgram],
) -> Result<(), StyleBundleError> {
    if programs.windows(2).any(|pair| pair[0].semantic_key >= pair[1].semantic_key) {
        return Err(StyleBundleError::invalid_program(
            "style bundle programs are not in strict semantic order",
        ));
    }
    let mut provenance_count = 0_usize;
    for (index, program) in programs.iter().enumerate() {
        if usize::try_from(program.id.get()).ok() != Some(index + 1) {
            return Err(StyleBundleError::invalid_program(
                "style bundle program IDs are not contiguous",
            ));
        }
        if program.provenance.len() > MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE {
            return Err(StyleBundleError::limit("style bundle provenance limit exceeded"));
        }
        provenance_count =
            provenance_count.checked_add(program.provenance.len()).ok_or_else(|| {
                StyleBundleError::overflow("style bundle provenance count overflowed")
            })?;
        if provenance_count > MAX_STYLE_BUNDLE_PROVENANCE {
            return Err(StyleBundleError::limit("style bundle provenance limit exceeded"));
        }
        if program.provenance.windows(2).any(|pair| pair[0] >= pair[1]) {
            return Err(StyleBundleError::invalid_provenance(
                "style bundle provenance is not in strict file/span order",
            ));
        }
        if program.semantic_key != encode_public_semantic(program)? {
            return Err(StyleBundleError::invalid_program(
                "style bundle program semantic identity is not canonical",
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_provenance_map(
    programs: &[StyleBundleProgram],
    provenance: &StyleSourceProvenanceMap,
) -> Result<(), StyleBundleError> {
    provenance.validate().map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
    for entry in provenance.entries() {
        let Some(program) = programs.get(
            usize::try_from(entry.program_id().get())
                .ok()
                .and_then(|value| value.checked_sub(1))
                .unwrap_or(usize::MAX),
        ) else {
            return Err(StyleBundleError::invalid_provenance(
                "style provenance references an unknown bundle program",
            ));
        };
        if !program.declarations.iter().any(|declaration| declaration.property == entry.property())
        {
            return Err(StyleBundleError::invalid_provenance(
                "style provenance property or contribution is not in its program",
            ));
        }
        if let Some(token) = entry.token_span() {
            let winner = provenance
                .entries()
                .iter()
                .filter(|candidate| {
                    candidate.program_id() == entry.program_id()
                        && candidate.site() == entry.site()
                        && candidate.property() == entry.property()
                        && candidate.token_span().is_some()
                })
                .filter_map(|candidate| candidate.token_span().map(|span| (span, candidate)))
                .max_by_key(|(span, _)| *span)
                .is_some_and(|(span, candidate)| span == token && candidate.is_winner());
            if entry.is_winner() != winner {
                return Err(StyleBundleError::invalid_provenance(
                    "style provenance winner status is not canonical",
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn validate_theme_metadata(theme: &StyleBundleTheme) -> Result<(), StyleBundleError> {
    if theme.tokens.len() > MAX_STYLE_BUNDLE_THEME_TOKENS {
        return Err(StyleBundleError::limit("style bundle theme token limit exceeded"));
    }
    if theme.tokens.windows(2).any(|pair| pair[0].reference >= pair[1].reference) {
        return Err(StyleBundleError::invalid_encoding(
            "style bundle theme tokens are not in strict identity order",
        ));
    }
    let mut tokens = Vec::with_capacity(theme.tokens.len());
    for token in &theme.tokens {
        tokens.push(
            StyleToken::new(
                token.reference.namespace(),
                token.reference.name(),
                token.value.clone(),
            )
            .map_err(|error| {
                StyleBundleError::new(StyleBundleErrorKind::InvalidTheme, error.to_string())
            })?,
        );
    }
    let rebuilt = StyleTheme::from_tokens(tokens).map_err(|error| {
        StyleBundleError::new(StyleBundleErrorKind::InvalidTheme, error.to_string())
    })?;
    if rebuilt.content_revision() != theme.identity.content_revision() {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::InvalidTheme,
            "style bundle theme content identity does not match its token metadata",
        ));
    }
    Ok(())
}

pub(super) fn validate_source_provenance(
    source: &StyleBundleSourceProvenance,
) -> Result<(), StyleBundleError> {
    validate_source_file(&source.file)?;
    validate_span(source.span, MAX_STYLE_BUNDLE_SOURCE_BYTES)
        .map_err(StyleBundleError::invalid_provenance)
}

pub(super) fn validate_source_file(file: &str) -> Result<(), StyleBundleError> {
    if file.is_empty() || file.len() > crate::DEFAULT_MAX_PATH_BYTES {
        return Err(StyleBundleError::invalid_provenance(
            "style bundle source file identity is empty or oversized",
        ));
    }
    if file.chars().any(char::is_control) {
        return Err(StyleBundleError::invalid_provenance(
            "style bundle source file identity contains a control character",
        ));
    }
    Ok(())
}

pub(super) fn map_provenance_error(
    kind: crate::StyleProvenanceErrorKind,
    message: String,
) -> StyleBundleError {
    let kind = match kind {
        crate::StyleProvenanceErrorKind::LimitExceeded => StyleBundleErrorKind::LimitExceeded,
        crate::StyleProvenanceErrorKind::ArithmeticOverflow => {
            StyleBundleErrorKind::ArithmeticOverflow
        }
        crate::StyleProvenanceErrorKind::InvalidSource => StyleBundleErrorKind::InvalidProvenance,
    };
    StyleBundleError::new(kind, message)
}

pub(super) fn validate_span(span: ByteSpan, maximum: usize) -> Result<(), String> {
    if span.end() > maximum { Err(format!("span end exceeds maximum {maximum}")) } else { Ok(()) }
}

pub(super) fn validate_contained_span(
    span: ByteSpan,
    outer: ByteSpan,
    label: &str,
) -> Result<(), String> {
    if span.start() < outer.start() || span.end() > outer.end() {
        Err(format!("{label} span is outside its token span"))
    } else {
        Ok(())
    }
}

pub(super) fn collect_bounded<T, I>(
    values: I,
    maximum: usize,
    message: &'static str,
) -> Result<Vec<T>, StyleBundleError>
where
    I: IntoIterator<Item = T>,
{
    let mut iterator = values.into_iter();
    let (lower, upper) = iterator.size_hint();
    if lower > maximum || upper.is_some_and(|value| value > maximum) {
        return Err(StyleBundleError::limit(message));
    }
    let mut collected = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { return Ok(collected) };
        collected.push(value);
    }
    if iterator.next().is_some() {
        return Err(StyleBundleError::limit(message));
    }
    Ok(collected)
}

pub(super) fn bounded_count(value: u32, maximum: usize) -> Result<usize, StyleBundleError> {
    let value = usize::try_from(value)
        .map_err(|_| StyleBundleError::invalid_encoding("bundle count is unrepresentable"))?;
    if value > maximum {
        Err(StyleBundleError::limit("style bundle count exceeds its bound"))
    } else {
        Ok(value)
    }
}

pub(super) fn validate_palette_revision(
    bundle: &super::StyleBundle,
) -> Result<(), StyleBundleError> {
    if bundle.catalog.registry_revision().minor() < 5
        && (bundle.theme.tokens.iter().any(|token| {
            matches!(
                &token.value,
                crate::StyleTokenValue::Literal(StyleValue::Gradient(_) | StyleValue::Shadow(_))
            )
        }) || bundle.programs.iter().any(|program| {
            program.parameters.iter().any(|parameter| {
                matches!(&parameter.default, StyleValue::Gradient(_) | StyleValue::Shadow(_))
            }) || program.declarations.iter().any(|declaration| {
                matches!(
                    &declaration.value,
                    StyleBundleValue::Static(StyleValue::Gradient(_) | StyleValue::Shadow(_))
                )
            })
        }))
    {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::IncompatibleRevision,
            "rich values require registry revision 0.5",
        ));
    }
    if bundle.catalog.registry_revision().minor() >= 4 {
        return Ok(());
    }
    if bundle.theme.tokens.iter().any(|token| {
        matches!(
            &token.value, crate::StyleTokenValue::Literal(value) if has_palette_identity(value)
        )
    }) || bundle.programs.iter().any(|program| {
        program.parameters.iter().any(|parameter| has_palette_identity(&parameter.default))
            || program.declarations.iter().any(|declaration| matches!(
                &declaration.value, StyleBundleValue::Static(value) if has_palette_identity(value)
            ))
    }) {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::IncompatibleRevision,
            "terminal palette values require registry revision 0.4",
        ));
    }
    Ok(())
}

fn has_palette_identity(value: &StyleValue) -> bool {
    matches!(
        value,
        StyleValue::SemanticColor(
            crate::StyleSemanticColor::Ansi16(_) | crate::StyleSemanticColor::Ansi256(_)
        )
    )
}
