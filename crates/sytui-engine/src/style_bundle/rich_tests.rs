use super::{StyleBundle, StyleBundleErrorKind, canonicalization, io, validation};
use crate::{
    StylePropertyId, StyleSourceProvenanceMap, StyleTheme, StyleValue, StyleValueType,
    canonical_style_catalog, compile_style_program_source,
};

#[test]
fn checksummed_rich_parameter_bundles_refuse_unexecutable_carriers()
-> Result<(), Box<dyn std::error::Error>> {
    let catalog = canonical_style_catalog()?;
    let theme = StyleTheme::new();
    let program = compile_style_program_source(catalog, &theme, "bg-(--accent)")?;
    let original = StyleBundle::from_programs(catalog, &theme, [program])?;
    assert_eq!(StyleBundle::from_bytes(&original.canonical_bytes()?)?, original);
    for (id, schema, value) in [
        (139, StyleValueType::Gradient, StyleValue::Gradient(None)),
        (141, StyleValueType::Shadow, StyleValue::Shadow(None)),
    ] {
        let mut forged = original.clone();
        let property = StylePropertyId::new(id)?;
        let program = &mut forged.programs[0];
        program.parameters[0].property = property;
        program.parameters[0].value_type = schema;
        program.parameters[0].default = value;
        program.declarations[0].property = property;
        program.semantic_key = canonicalization::encode_public_semantic(program)?;
        forged.provenance = StyleSourceProvenanceMap::new();
        forged.input_identity = canonicalization::compute_input_identity(&forged)?;
        let mut bytes = canonicalization::encode_payload(&forged, forged.input_identity.get())?;
        let checksum = io::stable_digest(&bytes);
        bytes.extend_from_slice(&checksum.to_le_bytes());
        let decoded = StyleBundle::from_bytes(&bytes);
        assert!(
            matches!(decoded, Err(error) if error.kind() == StyleBundleErrorKind::InvalidProgram),
            "rich parameter decoded for property {id}"
        );
        let construction = validation::validate_programs(catalog, &forged.programs);
        assert!(
            matches!(construction, Err(error) if error.kind() == StyleBundleErrorKind::InvalidProgram),
            "rich parameter constructed for property {id}"
        );
    }
    Ok(())
}
