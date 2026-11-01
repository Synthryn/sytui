//! Canonical bundle payload construction and admission.

use sytui_protocol::{Revision, RevisionError};

use super::candidate::{CandidateProgram, CandidateValue};
use super::codec::{
    diagnostic_kind_from_tag, diagnostic_kind_tag, read_expression, read_optional_span,
    read_optional_string, read_provenance, read_span, read_style_length, read_style_value,
    read_token_provenance, read_token_value, read_value_type, write_expression,
    write_optional_span, write_optional_string, write_provenance, write_span, write_style_length,
    write_style_value, write_token_provenance, write_token_value, write_value_type,
};
use super::io::{Reader, Writer, stable_digest};
use super::model::{registry_error, revision_error};
use super::validation::{
    bounded_count, validate_palette_revision, validate_program_records,
    validate_programs_against_registry, validate_provenance_map, validate_theme_metadata,
};
use super::{
    CURRENT_STYLE_BUNDLE_REVISION, MAX_CLASS_NAME_LENGTH, MAX_STYLE_BUNDLE_BYTES,
    MAX_STYLE_BUNDLE_DIAGNOSTICS, MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE, MAX_STYLE_BUNDLE_PROGRAMS,
    MAX_STYLE_BUNDLE_SOURCE_BYTES, MAX_STYLE_BUNDLE_THEME_TOKENS, MAX_STYLE_PARAMETER_NAME_BYTES,
    MAX_STYLE_PROGRAM_DECLARATIONS, MAX_STYLE_THEME_NAMESPACE_BYTES,
    MAX_STYLE_THEME_TOKEN_NAME_BYTES, MAX_STYLE_VALUE_SLOTS, STYLE_BUNDLE_CHECKSUM_BYTES,
    STYLE_BUNDLE_MAGIC, StyleBundle, StyleBundleDeclaration, StyleBundleDiagnostic,
    StyleBundleError, StyleBundleErrorKind, StyleBundleInputIdentity, StyleBundleParameter,
    StyleBundleParameterId, StyleBundleProgram, StyleBundleProgramId, StyleBundleSourceProvenance,
    StyleBundleTheme, StyleBundleThemeToken, StyleBundleValue, StyleCatalogIdentity,
    StyleExtensionIdentity, StylePropertyId, StyleRegistry, StyleThemeIdentity,
    StyleTokenReference,
};

pub(super) fn decode_bundle_payload(
    payload: &[u8],
    supplied: u64,
) -> Result<StyleBundle, StyleBundleError> {
    let mut reader = Reader::new(payload);
    let _ = reader.take(STYLE_BUNDLE_MAGIC.len())?;
    let revision = Revision::new(reader.u16()?, reader.u16()?);
    if revision != CURRENT_STYLE_BUNDLE_REVISION {
        return Err(revision_error(RevisionError::Incompatible {
            supported: CURRENT_STYLE_BUNDLE_REVISION,
            requested: revision,
        }));
    }
    let catalog_revision = Revision::new(reader.u16()?, reader.u16()?);
    let registry_revision = Revision::new(reader.u16()?, reader.u16()?);
    let catalog_content_digest = reader.u64()?;
    if catalog_content_digest == 0 {
        return Err(StyleBundleError::invalid_encoding(
            "style bundle catalog content digest is zero",
        ));
    }
    let catalog = StyleCatalogIdentity::from_parts_with_digest(
        catalog_revision,
        registry_revision,
        catalog_content_digest,
    );
    let extension_revision = Revision::new(reader.u16()?, reader.u16()?);
    let extension_digest = reader.u64()?;
    let extensions = if extension_digest == 0 {
        if extension_revision != Revision::new(0, 0) {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::InvalidEncoding,
                "empty style extension identity has a non-empty revision",
            ));
        }
        StyleExtensionIdentity::empty()
    } else {
        crate::CURRENT_STYLE_EXTENSION_REVISION.require_compatible(extension_revision).map_err(
            |error| {
                StyleBundleError::new(
                    StyleBundleErrorKind::IncompatibleRevision,
                    format!("style extension revision is incompatible: {error}"),
                )
            },
        )?;
        StyleExtensionIdentity::new(extension_revision, extension_digest).ok_or_else(|| {
            StyleBundleError::invalid_encoding("style extension identity is invalid")
        })?
    };
    let registry_len = usize::try_from(reader.u32()?)
        .map_err(|_| StyleBundleError::invalid_encoding("registry length is unrepresentable"))?;
    if registry_len > crate::MAX_STYLE_REGISTRY_BYTES {
        return Err(StyleBundleError::limit("embedded style registry exceeds its byte limit"));
    }
    let identity = StyleThemeIdentity::from_parts(reader.u64()?, reader.u64()?);
    let theme_generation = reader.u64()?;
    let theme_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_THEME_TOKENS)?;
    let program_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_PROGRAMS)?;
    let diagnostic_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_DIAGNOSTICS)?;
    let provenance_count = bounded_count(reader.u32()?, crate::MAX_STYLE_PROVENANCE_ENTRIES)?;
    let input_digest = reader.u64()?;
    let registry = reader.take(registry_len)?.to_vec();
    let decoded_registry =
        StyleRegistry::from_bytes(&registry).map_err(|error| registry_error(&error))?;
    if decoded_registry.revision() != catalog.registry_revision() {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::RegistryMismatch,
            "embedded style registry revision differs from the bundle catalog identity",
        ));
    }
    let theme = read_theme(&mut reader, identity, theme_generation, theme_count)?;
    let programs = read_programs(&mut reader, catalog, program_count)?;
    validate_programs_against_registry(&decoded_registry, &programs)?;
    let diagnostics = read_diagnostics(&mut reader, diagnostic_count)?;
    let provenance = read_provenance(&mut reader, provenance_count)?;
    if !reader.is_empty() {
        return Err(StyleBundleError::invalid_encoding("style bundle payload has trailing bytes"));
    }
    let input_identity = StyleBundleInputIdentity::new(input_digest)
        .ok_or_else(|| StyleBundleError::invalid_encoding("style bundle input digest is zero"))?;
    let bundle = StyleBundle {
        revision,
        catalog,
        extensions,
        registry,
        theme,
        programs,
        provenance,
        diagnostics,
        input_identity,
        checksum: supplied,
    };
    validate_theme_metadata(&bundle.theme)?;
    validate_program_records(&bundle.programs)?;
    validate_provenance_map(&bundle.programs, &bundle.provenance)?;
    let expected_input = compute_input_identity(&bundle)?;
    if expected_input != bundle.input_identity {
        return Err(StyleBundleError::invalid_encoding(
            "style bundle input identity does not match its canonical records",
        ));
    }
    Ok(bundle)
}

pub(super) fn encode_candidate_semantic(
    candidate: &CandidateProgram,
) -> Result<Vec<u8>, StyleBundleError> {
    let mut writer = Writer::new();
    write_semantic_candidate(&mut writer, candidate)?;
    Ok(writer.finish())
}

pub(super) fn encode_candidate_provenance(
    candidate: &CandidateProgram,
) -> Result<Vec<u8>, StyleBundleError> {
    let mut writer = Writer::new();
    writer.u32(
        u32::try_from(candidate.parameters.len())
            .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
    );
    for parameter in &candidate.parameters {
        write_span(&mut writer, parameter.source)?;
    }
    writer.u32(
        u32::try_from(candidate.declarations.len())
            .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
    );
    for declaration in &candidate.declarations {
        write_token_provenance(&mut writer, &declaration.provenance)?;
    }
    Ok(writer.finish())
}

pub(super) fn encode_public_semantic(
    program: &StyleBundleProgram,
) -> Result<Vec<u8>, StyleBundleError> {
    let mut writer = Writer::new();
    writer.u32(
        u32::try_from(program.parameters.len())
            .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
    );
    for parameter in &program.parameters {
        writer.u32(parameter.id.slot());
        writer.u32(parameter.property.get());
        writer.string(&parameter.name)?;
        write_value_type(&mut writer, &parameter.value_type)?;
        write_style_value(&mut writer, &parameter.default)?;
        write_expression(&mut writer, &parameter.expression)?;
    }
    writer.u32(
        u32::try_from(program.declarations.len())
            .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
    );
    for declaration in &program.declarations {
        writer.u32(declaration.property.get());
        write_semantic_bundle_value(&mut writer, &declaration.value)?;
    }
    Ok(writer.finish())
}

fn write_semantic_candidate(
    writer: &mut Writer,
    candidate: &CandidateProgram,
) -> Result<(), StyleBundleError> {
    writer.u32(
        u32::try_from(candidate.parameters.len())
            .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
    );
    for parameter in &candidate.parameters {
        writer.u32(
            u32::try_from(parameter.slot)
                .map_err(|_| StyleBundleError::overflow("parameter slot overflowed"))?,
        );
        writer.u32(parameter.property.get());
        writer.string(&parameter.name)?;
        write_value_type(writer, &parameter.value_type)?;
        write_style_value(writer, &parameter.default)?;
        write_expression(writer, &parameter.expression)?;
    }
    writer.u32(
        u32::try_from(candidate.declarations.len())
            .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
    );
    for declaration in &candidate.declarations {
        writer.u32(declaration.property.get());
        match &declaration.value {
            CandidateValue::Static(value) => {
                writer.u8(0);
                write_style_value(writer, value)?;
            }
            CandidateValue::Length(value) => {
                writer.u8(1);
                write_style_length(writer, value)?;
            }
            CandidateValue::Slot(slot) => {
                writer.u8(2);
                writer.u32(
                    u32::try_from(*slot)
                        .map_err(|_| StyleBundleError::overflow("slot index overflowed"))?,
                );
            }
        }
    }
    Ok(())
}

fn write_semantic_bundle_value(
    writer: &mut Writer,
    value: &StyleBundleValue,
) -> Result<(), StyleBundleError> {
    match value {
        StyleBundleValue::Static(value) => {
            writer.u8(0);
            write_style_value(writer, value)?;
        }
        StyleBundleValue::Length(value) => {
            writer.u8(1);
            write_style_length(writer, value)?;
        }
        StyleBundleValue::Parameter(parameter) => {
            writer.u8(2);
            writer.u32(parameter.slot());
        }
    }
    Ok(())
}

pub(super) fn encode_payload(
    bundle: &StyleBundle,
    input_digest: u64,
) -> Result<Vec<u8>, StyleBundleError> {
    validate_palette_revision(bundle)?;
    validate_theme_metadata(&bundle.theme)?;
    validate_program_records(&bundle.programs)?;
    validate_provenance_map(&bundle.programs, &bundle.provenance)?;
    let mut writer = Writer::new();
    writer.bytes(&STYLE_BUNDLE_MAGIC);
    writer.u16(bundle.revision.major());
    writer.u16(bundle.revision.minor());
    writer.u16(bundle.catalog.catalog_revision().major());
    writer.u16(bundle.catalog.catalog_revision().minor());
    writer.u16(bundle.catalog.registry_revision().major());
    writer.u16(bundle.catalog.registry_revision().minor());
    writer.u64(bundle.catalog.content_digest());
    writer.u16(bundle.extensions.revision().major());
    writer.u16(bundle.extensions.revision().minor());
    writer.u64(bundle.extensions.digest());
    writer.u32(
        u32::try_from(bundle.registry.len())
            .map_err(|_| StyleBundleError::overflow("registry length overflowed"))?,
    );
    writer.u64(bundle.theme.identity.lineage());
    writer.u64(bundle.theme.identity.content_revision());
    writer.u64(bundle.theme.generation);
    writer.u32(
        u32::try_from(bundle.theme.tokens.len())
            .map_err(|_| StyleBundleError::overflow("theme token count overflowed"))?,
    );
    writer.u32(
        u32::try_from(bundle.programs.len())
            .map_err(|_| StyleBundleError::overflow("program count overflowed"))?,
    );
    writer.u32(
        u32::try_from(bundle.diagnostics.len())
            .map_err(|_| StyleBundleError::overflow("diagnostic count overflowed"))?,
    );
    writer.u32(
        u32::try_from(bundle.provenance.len())
            .map_err(|_| StyleBundleError::overflow("provenance count overflowed"))?,
    );
    writer.u64(input_digest);
    writer.bytes(&bundle.registry);
    for token in &bundle.theme.tokens {
        writer.string(token.reference.namespace())?;
        writer.string(token.reference.name())?;
        write_token_value(&mut writer, &token.value)?;
    }
    for program in &bundle.programs {
        writer.u32(program.id.get());
        writer.u32(
            u32::try_from(program.provenance.len())
                .map_err(|_| StyleBundleError::overflow("provenance count overflowed"))?,
        );
        writer.u32(
            u32::try_from(program.parameters.len())
                .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
        );
        writer.u32(
            u32::try_from(program.declarations.len())
                .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
        );
        for source in &program.provenance {
            writer.string(&source.file)?;
            write_span(&mut writer, source.span)?;
            writer.u64(source.source_digest);
        }
        for parameter in &program.parameters {
            writer.u32(parameter.id.slot());
            writer.u32(parameter.property.get());
            writer.string(&parameter.name)?;
            write_value_type(&mut writer, &parameter.value_type)?;
            write_style_value(&mut writer, &parameter.default)?;
            write_span(&mut writer, parameter.source)?;
            write_expression(&mut writer, &parameter.expression)?;
        }
        for declaration in &program.declarations {
            writer.u32(declaration.property.get());
            write_semantic_bundle_value(&mut writer, &declaration.value)?;
            write_token_provenance(&mut writer, &declaration.provenance)?;
        }
    }
    for diagnostic in &bundle.diagnostics {
        writer.u8(diagnostic_kind_tag(diagnostic.kind));
        write_optional_string(&mut writer, diagnostic.file.as_deref())?;
        write_optional_span(&mut writer, diagnostic.span)?;
    }
    for entry in bundle.provenance.entries() {
        write_provenance(&mut writer, entry)?;
    }
    let bytes = writer.finish();
    if bytes.len() > MAX_STYLE_BUNDLE_BYTES.saturating_sub(STYLE_BUNDLE_CHECKSUM_BYTES) {
        return Err(StyleBundleError::limit("style bundle payload exceeds its byte limit"));
    }
    Ok(bytes)
}

pub(super) fn compute_input_identity(
    bundle: &StyleBundle,
) -> Result<StyleBundleInputIdentity, StyleBundleError> {
    let bytes = encode_payload(bundle, 0)?;
    StyleBundleInputIdentity::new(stable_digest(&bytes))
        .ok_or_else(|| StyleBundleError::overflow("style bundle input digest is zero"))
}

pub(super) fn read_theme(
    reader: &mut Reader<'_>,
    identity: StyleThemeIdentity,
    generation: u64,
    count: usize,
) -> Result<StyleBundleTheme, StyleBundleError> {
    let mut tokens = Vec::with_capacity(count);
    for _ in 0..count {
        let namespace = reader.string(MAX_STYLE_THEME_NAMESPACE_BYTES)?;
        let name = reader.string(MAX_STYLE_THEME_TOKEN_NAME_BYTES)?;
        let reference = StyleTokenReference::new(namespace, name).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::InvalidTheme, error.to_string())
        })?;
        let value = read_token_value(reader)?;
        tokens.push(StyleBundleThemeToken { reference, value });
    }
    let theme = StyleBundleTheme { identity, generation, tokens };
    validate_theme_metadata(&theme)?;
    Ok(theme)
}

pub(super) fn read_programs(
    reader: &mut Reader<'_>,
    _catalog: StyleCatalogIdentity,
    count: usize,
) -> Result<Vec<StyleBundleProgram>, StyleBundleError> {
    let mut programs = Vec::with_capacity(count);
    for _ in 0..count {
        let id = StyleBundleProgramId::new(reader.u32()?)
            .ok_or_else(|| StyleBundleError::invalid_encoding("bundle program ID is invalid"))?;
        let provenance_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE)?;
        let parameter_count = bounded_count(reader.u32()?, MAX_STYLE_VALUE_SLOTS)?;
        let declaration_count = bounded_count(reader.u32()?, MAX_STYLE_PROGRAM_DECLARATIONS)?;
        let mut provenance = Vec::with_capacity(provenance_count);
        for _ in 0..provenance_count {
            let file = reader.string(crate::DEFAULT_MAX_PATH_BYTES)?;
            let span = read_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
            let source_digest = reader.u64()?;
            provenance.push(StyleBundleSourceProvenance { file, span, source_digest });
        }
        let mut parameters = Vec::with_capacity(parameter_count);
        for slot in 0..parameter_count {
            let encoded_slot = reader.u32()?;
            if usize::try_from(encoded_slot).ok() != Some(slot) {
                return Err(StyleBundleError::invalid_encoding(
                    "bundle parameter slots are not ordered",
                ));
            }
            let property =
                StylePropertyId::new(reader.u32()?).map_err(|error| registry_error(&error))?;
            let name = reader.string(MAX_STYLE_PARAMETER_NAME_BYTES)?;
            let value_type = read_value_type(reader)?;
            let default = read_style_value(reader)?;
            let source = read_span(reader, MAX_CLASS_NAME_LENGTH)?;
            let expression = read_expression(reader)?;
            let parameter_id = StyleBundleParameterId::new(id, encoded_slot).ok_or_else(|| {
                StyleBundleError::invalid_encoding("bundle parameter ID is invalid")
            })?;
            parameters.push(StyleBundleParameter {
                id: parameter_id,
                property,
                name,
                value_type,
                default,
                source,
                expression,
            });
        }
        let mut declarations = Vec::with_capacity(declaration_count);
        for _ in 0..declaration_count {
            let property =
                StylePropertyId::new(reader.u32()?).map_err(|error| registry_error(&error))?;
            let value = read_bundle_value(reader, id, parameter_count)?;
            let provenance = read_token_provenance(reader)?;
            declarations.push(StyleBundleDeclaration { property, value, provenance });
        }
        let mut program = StyleBundleProgram {
            id,
            declarations,
            parameters,
            provenance,
            semantic_key: Vec::new(),
        };
        program.semantic_key = encode_public_semantic(&program)?;
        programs.push(program);
    }
    validate_program_records(&programs)?;
    Ok(programs)
}

pub(super) fn read_bundle_value(
    reader: &mut Reader<'_>,
    program: StyleBundleProgramId,
    parameter_count: usize,
) -> Result<StyleBundleValue, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(StyleBundleValue::Static(read_style_value(reader)?)),
        1 => Ok(StyleBundleValue::Length(read_style_length(reader)?)),
        2 => {
            let slot = reader.u32()?;
            if usize::try_from(slot).ok().is_none_or(|value| value >= parameter_count) {
                return Err(StyleBundleError::invalid_encoding(
                    "bundle declaration parameter is out of bounds",
                ));
            }
            let parameter = StyleBundleParameterId::new(program, slot).ok_or_else(|| {
                StyleBundleError::invalid_encoding("bundle declaration parameter ID is invalid")
            })?;
            Ok(StyleBundleValue::Parameter(parameter))
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown bundle declaration value tag")),
    }
}

pub(super) fn read_diagnostics(
    reader: &mut Reader<'_>,
    count: usize,
) -> Result<Vec<StyleBundleDiagnostic>, StyleBundleError> {
    let mut diagnostics = Vec::with_capacity(count);
    for _ in 0..count {
        let kind = diagnostic_kind_from_tag(reader.u8()?)?;
        let file = read_optional_string(reader, crate::DEFAULT_MAX_PATH_BYTES)?;
        let span = read_optional_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
        diagnostics.push(StyleBundleDiagnostic { file, span, kind });
    }
    if diagnostics.windows(2).any(|pair| pair[0] >= pair[1]) {
        return Err(StyleBundleError::invalid_encoding(
            "bundle diagnostics are not in strict order",
        ));
    }
    Ok(diagnostics)
}
