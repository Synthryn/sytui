#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CURRENT_STYLE_EXTENSION_REVISION, StyleBundle, StyleBundleBuilder, StyleCatalogEntry,
    StyleExtensionErrorKind, StyleExtensionRange, StyleExtensionRegistry, StyleFallbackCategory,
    StyleInheritance, StyleInvalidation, StyleProgramError, StylePropertyFamily, StylePropertyId,
    StyleRegistryEntry, StyleTheme, StyleUtilityDefinition, StyleValue, StyleValueCompileErrorKind,
    StyleValueType, StyleVariantDefinition, canonical_style_catalog, compile_style_program_source,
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
    // `p-2` contributes the padding shorthand and its four longhands, all fixed(2).
    assert_eq!(compilation.len(), 7);
    assert_eq!(compilation.extension_identity(), extensions.identity());
    for declaration in &compilation.declarations()[..5] {
        assert_eq!(
            declaration.value().static_value(),
            Some(&StyleValue::Length(sytui_engine::LayoutLength::fixed(2)))
        );
    }
    assert_eq!(
        compilation.declarations()[6].value().static_value(),
        Some(&StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(1)))
    );
}

#[test]
fn custom_utilities_and_nested_aliases_validate_variant_prefixes() {
    let mut extensions = extensions();
    extensions
        .register_utility(StyleUtilityDefinition::alias("nested-brand", "brand-red"))
        .expect("nested utility alias");
    extensions
        .register_utility(StyleUtilityDefinition::alias("color-card", "p-2 brand-red"))
        .expect("ordered utility alias");

    for (source, kind) in [
        ("p-1 unknown:brand-red", StyleValueCompileErrorKind::InvalidVariant),
        ("p-1 placeholder:brand-red", StyleValueCompileErrorKind::UnsupportedProperty),
        ("p-1 unknown:nested-brand", StyleValueCompileErrorKind::InvalidVariant),
        ("p-1 placeholder:nested-brand", StyleValueCompileErrorKind::UnsupportedProperty),
    ] {
        let parsed = sytui_engine::tokenize_utility_list(source).expect("source token");
        let prefix_span = parsed.tokens()[1].prefixes()[0].span();
        let error = compile_style_source_with_extensions(catalog(), &extensions, source)
            .expect_err("invalid custom utility prefix");
        assert_eq!(error.kind(), kind, "{source}");
        assert_eq!(error.span(), prefix_span, "{source}");
    }

    let source = "touch:color-card";
    let parsed = sytui_engine::tokenize_utility_list(source).expect("source token");
    let prefix_span = parsed.tokens()[0].prefixes()[0].span();
    let compilation = compile_style_source_with_extensions(catalog(), &extensions, source)
        .expect("valid custom prefix on alias");
    assert_eq!(compilation.len(), 6);
    for declaration in &compilation.declarations()[..5] {
        assert_eq!(
            declaration.value().static_value(),
            Some(&StyleValue::Length(sytui_engine::LayoutLength::fixed(2)))
        );
    }
    assert_eq!(
        compilation.declarations()[5].value().static_value(),
        Some(&StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(1)))
    );
    assert!(
        compilation
            .declarations()
            .iter()
            .all(|declaration| declaration.provenance().prefixes() == [prefix_span])
    );
}

#[test]
fn nested_alias_variant_errors_point_to_the_original_alias_token() {
    let mut extensions = extensions();
    extensions
        .register_utility(StyleUtilityDefinition::alias("bad-prefixed-brand", "unknown:brand-red"))
        .expect("invalid-prefix alias");
    extensions
        .register_utility(StyleUtilityDefinition::alias("nested-bad-brand", "bad-prefixed-brand"))
        .expect("nested alias");

    let source = "p-1 nested-bad-brand";
    let parsed = sytui_engine::tokenize_utility_list(source).expect("source token");
    let alias_span = parsed.tokens()[1].span();
    let error = compile_style_source_with_extensions(catalog(), &extensions, source)
        .expect_err("nested alias contains invalid prefix");
    assert_eq!(error.kind(), StyleValueCompileErrorKind::InvalidVariant);
    assert_eq!(error.span(), alias_span);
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
    assert!(compile_style_source_with_extensions(catalog(), &extensions, "future:bg-red").is_ok());
}

#[test]
fn container_variant_aliases_reject_unsupported_roots() {
    for source in ["@", "@max", "@min", "@container-size"] {
        let mut extensions =
            StyleExtensionRegistry::with_namespace("plugin.styles").expect("registry");
        extensions
            .register_variant(StyleVariantDefinition::alias("future", source))
            .expect("alias definition");
        let error =
            extensions.validate_against(catalog()).expect_err("unsupported container alias");
        assert_eq!(error.kind(), StyleExtensionErrorKind::UnsupportedProperty, "{source}");
        let error = compile_style_source_with_extensions(catalog(), &extensions, "future:bg-red")
            .expect_err("unsupported container alias compilation");
        assert_eq!(error.kind(), StyleValueCompileErrorKind::UnsupportedProperty, "{source}");
    }
}

#[test]
fn container_variant_aliases_accept_non_empty_conditions() {
    for source in ["@sm", "@max-sm", "@min-sm"] {
        let mut extensions =
            StyleExtensionRegistry::with_namespace("plugin.styles").expect("registry");
        extensions
            .register_variant(StyleVariantDefinition::alias("future", source))
            .expect("alias definition");
        extensions.validate_against(catalog()).expect("supported container alias");
        compile_style_source_with_extensions(catalog(), &extensions, "future:bg-red")
            .expect("supported container alias compilation");
    }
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

    let mut plain_builder = StyleBundleBuilder::new(catalog(), &theme);
    let plain_error = plain_builder.add_program(program.clone()).expect_err("plain builder");
    assert_eq!(plain_error.kind(), sytui_engine::StyleBundleErrorKind::CatalogMismatch);

    let bundle =
        StyleBundle::from_programs_with_extensions(catalog(), &extensions, &theme, [program])
            .expect("bundle");
    assert_eq!(bundle.revision(), sytui_engine::CURRENT_STYLE_BUNDLE_REVISION);
    let bytes = bundle.canonical_bytes().expect("bytes");
    let decoded = StyleBundle::from_bytes(&bytes).expect("round trip");
    assert_eq!(decoded, bundle);
    assert_eq!(decoded.extension_identity(), extensions.identity());
    decoded.validate_against_extensions(catalog(), &extensions).expect("extension validation");
    assert!(decoded.validate_against(catalog()).is_err());

    let plain_program =
        compile_style_program_source_with_extensions(catalog(), &extensions, &theme, "card")
            .expect("second program");
    assert!(StyleBundle::from_programs(catalog(), &theme, [plain_program]).is_err());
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

    let mut overlap = StyleExtensionRegistry::with_namespace("plugin.styles").expect("registry");
    overlap
        .register_utility(StyleUtilityDefinition::new("tone-<color>", "background-color"))
        .expect("pattern");
    let conflict = overlap
        .register_utility(StyleUtilityDefinition::alias("tone-red", "p-1"))
        .expect_err("overlapping match language");
    assert_eq!(conflict.kind(), StyleExtensionErrorKind::ConflictingDefinition);

    let mut variant_cycle =
        StyleExtensionRegistry::with_namespace("plugin.styles").expect("registry");
    variant_cycle
        .register_variant(StyleVariantDefinition::alias("one", "two"))
        .expect("forward variant");
    assert!(variant_cycle.register_variant(StyleVariantDefinition::alias("two", "one")).is_err());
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

#[test]
fn context_value_tags_round_trip_and_validate_against_catalog() {
    let metadata = context_metadata();
    let first = metadata.first().expect("context metadata").0;
    let catalog = context_catalog(&metadata, first);
    let mut extensions = StyleExtensionRegistry::with_namespace("plugin.values").expect("registry");
    for (index, (id, _, _, _, value)) in metadata.iter().enumerate() {
        extensions
            .register_variant(StyleVariantDefinition::context(
                format!("value-{index}"),
                StylePropertyId::new(*id).expect("property id"),
                value.clone(),
            ))
            .expect("variant");
    }
    let bytes = extensions.canonical_bytes().expect("extension bytes");
    let decoded = StyleExtensionRegistry::from_bytes(&bytes).expect("decoded extensions");
    assert_eq!(decoded, extensions);
    decoded.validate_against(&catalog).expect("catalog validation");
}

#[test]
fn palette_context_values_round_trip_with_typed_identity() {
    for color in [
        sytui_engine::StyleSemanticColor::Ansi16(12),
        sytui_engine::StyleSemanticColor::Ansi256(255),
    ] {
        let mut metadata = context_metadata();
        metadata[6].4 = StyleValue::SemanticColor(color);
        let first = metadata[0].0;
        let catalog = context_catalog(&metadata, first);
        let mut extensions =
            StyleExtensionRegistry::with_namespace("plugin.values").expect("registry");
        extensions
            .register_variant(StyleVariantDefinition::context(
                "palette",
                StylePropertyId::new(metadata[6].0).expect("id"),
                metadata[6].4.clone(),
            ))
            .expect("variant");
        let bytes = extensions.canonical_bytes().expect("bytes");
        let decoded = StyleExtensionRegistry::from_bytes(&bytes).expect("decode");
        assert_eq!(decoded, extensions);
        decoded.validate_against(&catalog).expect("catalog validation");
    }
}

type ContextMetadata = (u32, &'static str, StyleValueType, StyleValue, StyleValue);

fn context_row(
    id: u32,
    name: &'static str,
    schema: StyleValueType,
    initial: StyleValue,
    value: StyleValue,
) -> ContextMetadata {
    (id, name, schema, initial, value)
}

fn context_metadata() -> Vec<ContextMetadata> {
    let first = sytui_engine::STYLE_PROPERTY_ID_EXTENSION_MIN + 10;
    vec![
        context_row(
            first,
            "boolean",
            StyleValueType::Boolean,
            StyleValue::Boolean(false),
            StyleValue::Boolean(true),
        ),
        context_row(
            first + 1,
            "integer",
            StyleValueType::integer(-4, 4).expect("integer schema"),
            StyleValue::Integer(0),
            StyleValue::Integer(2),
        ),
        context_row(
            first + 2,
            "fixed",
            StyleValueType::fixed_point(2, -100, 100).expect("fixed schema"),
            StyleValue::fixed_point(0, 2),
            StyleValue::fixed_point(25, 2),
        ),
        context_row(
            first + 3,
            "fraction",
            StyleValueType::fraction(8, -8, 8).expect("fraction schema"),
            StyleValue::fraction(1, 1),
            StyleValue::fraction(3, 4),
        ),
        context_row(
            first + 4,
            "length",
            StyleValueType::length(),
            StyleValue::Length(sytui_engine::LayoutLength::Auto),
            StyleValue::Length(sytui_engine::LayoutLength::Fixed(2)),
        ),
        context_row(
            first + 5,
            "color",
            StyleValueType::Color,
            StyleValue::Color(sytui_engine::PaintColor::rgb(0, 0, 0)),
            StyleValue::Color(sytui_engine::PaintColor::rgb(1, 2, 3)),
        ),
        context_row(
            first + 6,
            "semantic",
            StyleValueType::SemanticColor,
            StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::TerminalDefault),
            StyleValue::SemanticColor(
                sytui_engine::StyleSemanticColor::token("accent").expect("token"),
            ),
        ),
        context_row(
            first + 7,
            "text",
            StyleValueType::text(16).expect("text schema"),
            StyleValue::text("initial"),
            StyleValue::text("value"),
        ),
        context_row(
            first + 8,
            "bytes",
            StyleValueType::bytes(16).expect("bytes schema"),
            StyleValue::bytes(Vec::new()),
            StyleValue::bytes(vec![1, 2, 3]),
        ),
        context_row(
            first + 9,
            "enum",
            StyleValueType::enumeration(["closed", "open"]).expect("enum schema"),
            StyleValue::enum_member("closed"),
            StyleValue::enum_member("open"),
        ),
    ]
}

fn context_catalog(metadata: &[ContextMetadata], first: u32) -> sytui_engine::StyleCatalog {
    let entries = metadata.iter().map(|(id, name, schema, initial, _)| {
        let entry = StyleRegistryEntry::new(
            StylePropertyId::new(*id).expect("property id"),
            "plugin.values",
            *name,
            schema.clone(),
            initial.clone(),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect("metadata")
        .with_context(
            sytui_engine::StyleCatalogAccess::ContextOnly,
            sytui_engine::StyleCatalogDependency::State,
            sytui_engine::StyleContextUnknownPolicy::Inactive,
            sytui_engine::StyleContextGeneration::Frame,
        )
        .expect("context");
        StyleCatalogEntry::new(
            entry,
            StylePropertyFamily::Interaction,
            StyleInvalidation::AllContext,
            sytui_engine::StyleSupport::Accepted,
        )
    });
    catalog()
        .with_extensions(
            entries,
            [StyleExtensionRange::new("plugin.values", first, first + 9).expect("range")],
        )
        .expect("catalog")
}

#[test]
fn palette_revision_rejects_historical_extension_admission() {
    let mut legacy =
        StyleExtensionRegistry::new("plugin.palette", sytui_protocol::Revision::new(0, 1))
            .expect("legacy registry");
    let result = legacy.register_variant(StyleVariantDefinition::context(
        "palette",
        StylePropertyId::new(137).expect("color id"),
        StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(12)),
    ));
    assert!(result.is_err(), "extension0.1 accepted a new palette value");
    assert_eq!(
        result.expect_err("revision refusal").kind(),
        StyleExtensionErrorKind::IncompatibleRevision
    );
    assert_eq!(legacy.variant_count(), 0);
    legacy.register_utility(StyleUtilityDefinition::alias("panel", "p-2")).expect("legacy utility");
    let bytes = legacy.canonical_bytes().expect("legacy encoding");
    assert_eq!(&bytes[4..8], &[0, 0, 1, 0]);
    assert_eq!(StyleExtensionRegistry::from_bytes(&bytes).expect("legacy decode"), legacy);
}

#[test]
fn palette_revision_rejects_historical_extension_payloads() {
    for color in [
        sytui_engine::StyleSemanticColor::Ansi16(12),
        sytui_engine::StyleSemanticColor::Ansi256(255),
    ] {
        let mut current =
            StyleExtensionRegistry::with_namespace("plugin.palette").expect("current registry");
        current
            .register_variant(StyleVariantDefinition::context(
                "palette",
                StylePropertyId::new(137).expect("color id"),
                StyleValue::SemanticColor(color),
            ))
            .expect("current palette");
        let mut bytes = current.canonical_bytes().expect("current encoding");
        assert_eq!(StyleExtensionRegistry::from_bytes(&bytes).expect("current decode"), current);
        bytes[6..8].copy_from_slice(&1_u16.to_le_bytes());
        let result = StyleExtensionRegistry::from_bytes(&bytes);
        assert!(result.is_err(), "extension0.1 decoded a new palette subtag");
        assert_eq!(
            result.expect_err("revision refusal").kind(),
            StyleExtensionErrorKind::IncompatibleRevision
        );
    }
}
