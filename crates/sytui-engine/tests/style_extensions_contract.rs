#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CURRENT_STYLE_EXTENSION_REVISION, StyleBundle, StyleCatalogEntry, StyleExtensionErrorKind,
    StyleExtensionRange, StyleExtensionRegistry, StyleFallbackCategory, StyleInheritance,
    StyleInvalidation, StyleProgramError, StylePropertyFamily, StylePropertyId, StyleRegistryEntry,
    StyleTheme, StyleUtilityDefinition, StyleValue, StyleValueCompileErrorKind, StyleValueType,
    StyleVariantDefinition, canonical_style_catalog, compile_style_program_source,
    compile_style_program_source_with_extensions, compile_style_source_with_extensions,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("catalog")
}

fn extensions() -> StyleExtensionRegistry {
    let mut extensions =
        StyleExtensionRegistry::new("plugin.styles", CURRENT_STYLE_EXTENSION_REVISION)
            .expect("extensions");
    extensions
        .register_utility(StyleUtilityDefinition::alias("card", "p-2 bg-red"))
        .expect("utility alias");
    extensions
        .register_utility(StyleUtilityDefinition::new("brand-<color>", "background-color"))
        .expect("utility pattern");
    extensions
        .register_variant(StyleVariantDefinition::alias("touch", "mouse"))
        .expect("variant alias");
    let contract = extensions
        .variant_contract(catalog(), "touch")
        .expect("contract resolution")
        .expect("custom contract");
    assert_eq!(contract.required_capability(), sytui_engine::StyleCapabilityRequirement::Mouse);
    extensions
}

#[test]
fn custom_utilities_and_variants_use_the_canonical_compiler() {
    let extensions = extensions();
    let compilation =
        compile_style_source_with_extensions(catalog(), &extensions, "card touch:brand-red")
            .expect("extension compilation");
    assert_eq!(compilation.len(), 3);
    assert_eq!(compilation.extension_identity(), extensions.identity());
    assert_eq!(
        compilation.declarations()[0].value().static_value(),
        Some(&StyleValue::Length(sytui_engine::LayoutLength::fixed(2)))
    );
    assert_eq!(
        compilation.declarations()[2].value().static_value(),
        Some(&StyleValue::Color(sytui_engine::PaintColor::rgb(128, 0, 0)))
    );
}

#[test]
fn inactive_or_unsupported_variants_still_validate_their_body() {
    let initial_extensions = extensions();
    let invalid_body =
        compile_style_source_with_extensions(catalog(), &initial_extensions, "touch:not-real")
            .expect_err("unknown body");
    assert_eq!(invalid_body.kind(), StyleValueCompileErrorKind::UnknownUtility);

    let unsupported = StyleVariantDefinition::alias("future", "group-hover");
    let mut extensions = initial_extensions;
    extensions.register_variant(unsupported).expect("definition");
    let error = compile_style_source_with_extensions(catalog(), &extensions, "future:bg-red")
        .expect_err("unsupported source");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariant);
}

#[test]
fn extension_identity_is_required_by_programs_and_bundles() {
    let extensions = extensions();
    let extension_bytes = extensions.canonical_bytes().expect("extension bytes");
    let decoded_extensions =
        StyleExtensionRegistry::from_bytes(&extension_bytes).expect("extension round trip");
    assert_eq!(decoded_extensions, extensions);
    let theme = StyleTheme::new();
    let program =
        compile_style_program_source_with_extensions(catalog(), &extensions, &theme, "card")
            .expect("program");
    assert_eq!(program.extension_identity(), extensions.identity());
    let plain = compile_style_program_source(catalog(), &theme, "p-2").expect("plain");
    let mismatch = sytui_engine::StyleProgram::compile_with_extensions(
        catalog(),
        &extensions,
        &theme,
        plain.compilation(),
    )
    .expect_err("extension mismatch");
    assert!(matches!(mismatch, StyleProgramError::ExtensionMismatch { .. }));

    let bundle =
        StyleBundle::from_programs_with_extensions(catalog(), &extensions, &theme, [program])
            .expect("bundle");
    let bytes = bundle.canonical_bytes().expect("bytes");
    let decoded = StyleBundle::from_bytes(&bytes).expect("round trip");
    assert_eq!(decoded, bundle);
    assert_eq!(decoded.extension_identity(), extensions.identity());
    decoded.validate_against_extensions(catalog(), &extensions).expect("extension validation");
}

#[test]
fn duplicate_and_cyclic_definitions_are_explicit() {
    let mut extensions = StyleExtensionRegistry::with_namespace("plugin.styles").expect("registry");
    extensions.register_utility(StyleUtilityDefinition::alias("one", "p-1")).expect("one");
    let duplicate = extensions
        .register_utility(StyleUtilityDefinition::alias("one", "p-2"))
        .expect_err("duplicate");
    assert_eq!(duplicate.kind(), StyleExtensionErrorKind::DuplicateUtility);
    extensions.register_utility(StyleUtilityDefinition::alias("two", "three")).expect("two");
    assert!(extensions.register_utility(StyleUtilityDefinition::alias("three", "two")).is_err());
}

#[test]
fn extension_properties_use_registry_ranges_and_typed_compilation() {
    let id = sytui_engine::STYLE_PROPERTY_ID_EXTENSION_MIN + 1;
    let metadata = StyleRegistryEntry::new(
        StylePropertyId::new(id).expect("property id"),
        "plugin.styles",
        "panel",
        StyleValueType::Boolean,
        StyleValue::Boolean(false),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    )
    .expect("metadata");
    let entry = StyleCatalogEntry::new(
        metadata,
        StylePropertyFamily::Interaction,
        StyleInvalidation::Paint,
        sytui_engine::StyleSupport::Accepted,
    );
    let catalog = catalog()
        .with_extensions(
            [entry],
            [StyleExtensionRange::new("plugin.styles", id, id).expect("range")],
        )
        .expect("catalog");
    let mut extensions = StyleExtensionRegistry::with_namespace("plugin.styles").expect("registry");
    extensions
        .register_utility(StyleUtilityDefinition::with_fixed_value(
            "panel",
            StylePropertyId::new(id).expect("property id"),
            "true",
        ))
        .expect("utility");
    let compilation = compile_style_source_with_extensions(&catalog, &extensions, "panel")
        .expect("custom property compilation");
    assert_eq!(compilation.declarations()[0].property().get(), id);
    let program = compile_style_program_source_with_extensions(
        &catalog,
        &extensions,
        &StyleTheme::new(),
        "panel",
    )
    .expect("custom property program");
    assert_eq!(
        program.value(StylePropertyId::new(id).expect("property id")),
        Some(&StyleValue::Boolean(true))
    );
}
