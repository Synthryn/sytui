    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "The closed manifest test keeps every catalog compatibility field in one audit."
    )]
    fn generated_catalog_metadata_is_deterministic_and_manifest_mentions_every_entry() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let metadata = catalog.frontend_metadata().expect("frontend metadata");
        assert_eq!(metadata, catalog.frontend_metadata().expect("repeat metadata"));
        assert!(metadata.contains("STYLE_CATALOG_PROPERTIES"));
        assert!(metadata.contains("STYLE_CATALOG_REVISION"));
        assert!(metadata.contains("STYLE_CATALOG_MANIFEST_DIGEST"));
        assert!(metadata.contains("STYLE_REGISTRY_REVISION"));
        assert!(metadata.contains("StyleCatalogFamily = \"sizing\""));
        assert!(metadata.contains("StyleCatalogInvalidation = \"none\""));
        assert!(metadata.contains("StyleCatalogCapability = \"none\""));
        assert!(metadata.contains("StyleCatalogDegradation = \"cell\""));
        assert!(metadata.contains("StyleCatalogAccess = \"authorable\""));
        assert!(metadata.contains("StyleCatalogDependency = \"none\""));
        assert!(metadata.contains("StyleCatalogUnknownPolicy = \"inactive\""));
        assert!(metadata.contains("StyleCatalogGeneration = \"static\""));
        assert!(metadata.contains("STYLE_VARIANT_INVENTORY"));
        assert!(metadata.contains("StyleCatalogPropertyId"));
        assert!(metadata.contains("StyleCatalogPropertyName"));
        assert!(metadata.contains("StyleCatalogUtilityValue"));
        assert!(metadata.contains("unsupportedReason: string"));
        assert!(metadata.contains("degradationReason: string"));

        let document = JsonParser::new(MANIFEST).parse();
        let root = manifest_object(&document, "catalog manifest");
        exact_keys(
            root,
            &[
                "contractId",
                "revision",
                "registryRevision",
                "hashAlgorithm",
                "digestScope",
                "namespace",
                "entryOrder",
                "families",
                "invalidationClasses",
                "capabilityRequirements",
                "degradationCategories",
                "accessModes",
                "dependencies",
                "unknownPolicies",
                "generationScopes",
                "unsupportedPolicy",
                "idNameLock",
                "utilityInventory",
                "acceptedPropertyInventory",
                "entries",
                "entryCount",
                "variantInventory",
                "vectors",
                "manifestDigest",
            ],
            "catalog manifest",
        );
        assert_eq!(manifest_string(root, "contractId"), "sytui.style-catalog");
        assert_eq!(manifest_string(root, "revision"), "0.20");
        assert_eq!(manifest_string(root, "registryRevision"), "0.5");
        assert_eq!(manifest_string(root, "hashAlgorithm"), "sha256");
        assert_eq!(
            manifest_string(root, "digestScope"),
            "canonical-json-with-manifestDigest-and-vectors-omitted"
        );
        assert_eq!(manifest_string(root, "namespace"), STYLE_CORE_NAMESPACE);
        assert_eq!(manifest_string(root, "entryOrder"), "ascending id");
        assert_eq!(
            manifest_string(root, "unsupportedPolicy"),
            "browser/document properties are retained as explicit unsupported entries with no invalidation"
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "families"), "families"),
            vec![
                "sizing",
                "flow",
                "grid",
                "spacing",
                "overflow",
                "typography",
                "terminal-cell",
                "border",
                "cursor",
                "paint",
                "interaction",
                "responsive",
                "capability",
                "route",
                "motion",
            ]
        );
        assert_eq!(
            manifest_string_array(
                manifest_field(root, "invalidationClasses"),
                "invalidation classes"
            ),
            vec![
                "none",
                "layout",
                "text",
                "paint",
                "layout-text",
                "layout-paint",
                "text-paint",
                "semantics-hit-test",
                "paint-semantics-hit-test",
                "layout-text-paint",
                "layout-text-paint-semantics-hit-test",
            ]
        );
        assert_eq!(
            manifest_string_array(
                manifest_field(root, "capabilityRequirements"),
                "capability requirements"
            ),
            vec![
                "none",
                "truecolor",
                "mouse",
                "pixel-geometry",
                "synchronized-output",
                "media",
                "composited-media",
                "interactive-graphics",
                "remote-session",
            ]
        );
        assert_eq!(
            manifest_string_array(
                manifest_field(root, "degradationCategories"),
                "degradation categories"
            ),
            vec!["cell", "enhanced-cell", "media", "composited-media", "unsupported"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "accessModes"), "access modes"),
            vec!["authorable", "context-only"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "dependencies"), "dependencies"),
            vec!["none", "state", "viewport", "container", "capability", "route", "reduced-motion"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "unknownPolicies"), "unknown policies"),
            vec!["inactive", "not-applicable"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "generationScopes"), "generation scopes"),
            vec!["static", "frame", "viewport", "container", "capability-profile", "route-session"]
        );
        assert_eq!(
            manifest_number(manifest_field(root, "entryCount").as_u64()),
            manifest_number(catalog.len() as u64)
        );

        let accepted_inventory = manifest_field(root, "acceptedPropertyInventory").as_array();
        let expected_accepted_inventory = catalog
            .entries()
            .iter()
            .filter(|entry| entry.is_supported())
            .map(|entry| {
                manifest_object_value([
                    ("id", manifest_number(u64::from(entry.id().get()))),
                    ("name", manifest_string_value(entry.name())),
                    ("family", manifest_string_value(entry.family().as_str())),
                    ("valueKind", manifest_string_value(entry.value_type().kind().as_str())),
                    ("valuePolicy", manifest_string_value(entry.value_policy().as_str())),
                    ("capability", manifest_string_value(entry.capability().as_str())),
                    (
                        "degradation",
                        manifest_string_value(match entry.degradation() {
                            StyleFallbackCategory::CompositedMedia => "composited-media",
                            StyleFallbackCategory::Media => "media",
                            StyleFallbackCategory::EnhancedCell => "enhanced-cell",
                            StyleFallbackCategory::Cell => "cell",
                            StyleFallbackCategory::Unsupported => "unsupported",
                        }),
                    ),
                    ("access", manifest_string_value(entry.access().as_str())),
                    ("dependency", manifest_string_value(entry.dependency().as_str())),
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(accepted_inventory, expected_accepted_inventory);

        let entries = manifest_field(root, "entries").as_array();
        let expected_entries = catalog.entries().iter().map(catalog_entry_json).collect::<Vec<_>>();
        for (index, (actual, expected)) in entries.iter().zip(expected_entries.iter()).enumerate() {
            assert_eq!(actual, expected, "manifest catalog entry {index} differs");
        }
        assert_eq!(entries.len(), expected_entries.len(), "manifest catalog entry count differs");

        let lock = manifest_field(root, "idNameLock")
            .as_array()
            .iter()
            .map(|entry| {
                let entry = manifest_object(entry, "ID/name lock row");
                exact_keys(entry, &["id", "name"], "ID/name lock row");
                manifest_object_value([
                    ("id", manifest_field(entry, "id").clone()),
                    ("name", manifest_field(entry, "name").clone()),
                ])
            })
            .collect::<Vec<_>>();
        let expected_lock = STYLE_CATALOG_ID_NAME_LOCK
            .iter()
            .map(|(id, name)| {
                manifest_object_value([
                    ("id", manifest_number(u64::from(*id))),
                    ("name", manifest_string_value(*name)),
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(lock, expected_lock, "manifest ID/name lock differs");

        let utilities = manifest_field(root, "utilityInventory")
            .as_array()
            .iter()
            .map(|entry| {
                let entry = manifest_object(entry, "utility inventory row");
                exact_keys(entry, &["utility", "properties", "values"], "utility inventory row");
                manifest_object_value([
                    ("utility", manifest_field(entry, "utility").clone()),
                    ("properties", manifest_field(entry, "properties").clone()),
                    ("values", manifest_field(entry, "values").clone()),
                ])
            })
            .collect::<Vec<_>>();
        let expected_utilities = STYLE_UTILITY_INVENTORY
            .iter()
            .map(|contract| {
                manifest_object_value([
                    ("utility", manifest_string_value(contract.utility())),
                    (
                        "properties",
                        manifest_array(
                            contract
                                .properties()
                                .iter()
                                .map(|property| manifest_string_value(*property)),
                        ),
                    ),
                    (
                        "values",
                        manifest_array(
                            contract.values().iter().map(|value| manifest_string_value(*value)),
                        ),
                    ),
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(utilities, expected_utilities, "manifest utility inventory differs");

        let variants = manifest_field(root, "variantInventory").as_array();
        let expected_variants =
            STYLE_VARIANT_INVENTORY.iter().copied().map(variant_json).collect::<Vec<_>>();
        for (index, (actual, expected)) in variants.iter().zip(expected_variants.iter()).enumerate()
        {
            assert_eq!(actual, expected, "manifest variant inventory row {index} differs");
        }
        assert_eq!(
            variants.len(),
            expected_variants.len(),
            "manifest variant inventory count differs"
        );

        let vector = manifest_field(root, "vectors").as_array();
        assert_eq!(vector.len(), 1);
        let vector = manifest_object(&vector[0], "catalog golden vector");
        exact_keys(
            vector,
            &[
                "id",
                "catalogRevision",
                "registryRevision",
                "entryCount",
                "canonicalBytesHex",
                "canonicalBytesSha256",
                "frontendMetadataUtf8Hex",
                "frontendMetadataSha256",
            ],
            "catalog golden vector",
        );
        assert_eq!(manifest_string(vector, "id"), "layout-text-cell-catalog");
        assert_eq!(manifest_string(vector, "catalogRevision"), "0.20");
        assert_eq!(manifest_string(vector, "registryRevision"), "0.5");
        assert_eq!(manifest_field(vector, "entryCount").as_u64(), catalog.len() as u64);
        let binary = decode_hex(manifest_string(vector, "canonicalBytesHex"));
        let frontend = decode_hex(manifest_string(vector, "frontendMetadataUtf8Hex"));
        let expected_binary = catalog.canonical_bytes().expect("catalog binary");
        assert_eq!(binary, expected_binary);
        assert_eq!(frontend, metadata.as_bytes());
        assert_eq!(sha256_hex(&binary), manifest_string(vector, "canonicalBytesSha256"));
        assert_eq!(sha256_hex(&frontend), manifest_string(vector, "frontendMetadataSha256"));
        let manifest_digest = manifest_string(root, "manifestDigest");
        assert_eq!(manifest_digest, STYLE_CATALOG_MANIFEST_DIGEST);
        assert_eq!(
            sha256_hex(canonical_json(&manifest_digest_payload(&document)).as_bytes()),
            manifest_digest
        );
    }

    #[test]
    fn canonical_registry_facade_contains_the_same_rows() {
        let catalog = canonical_style_catalog().expect("canonical catalog");
        let registry = canonical_style_registry().expect("canonical registry");
        let owned = StyleRegistry::canonical().expect("owned canonical registry");
        assert_eq!(registry.entries(), catalog.registry().entries());
        assert_eq!(owned, registry.clone());
        assert_eq!(registry.entries().len(), STYLE_CATALOG_ENTRY_COUNT);
    }

    /// Explicit artifact writer sharing the conformance test's serializers.
    #[test]
    #[ignore = "artifact generator; run explicitly after a catalog revision"]
    fn regenerate_catalog_artifacts() {
        let catalog = StyleCatalog::try_canonical().expect("catalog");
        let mut document = JsonParser::new(MANIFEST).parse();
        let root = document.as_object_mut_for_test();
        root.insert("revision".to_owned(), manifest_string_value(CURRENT_STYLE_CATALOG_REVISION.to_string()));
        root.insert("registryRevision".to_owned(), manifest_string_value(CURRENT_STYLE_REGISTRY_REVISION.to_string()));
        root.insert("entryCount".to_owned(), manifest_number(catalog.len() as u64));
        root.insert("entries".to_owned(), manifest_array(catalog.entries().iter().map(catalog_entry_json)));
        root.insert("idNameLock".to_owned(), manifest_array(STYLE_CATALOG_ID_NAME_LOCK.iter().map(|(id, name)| {
            manifest_object_value([("id", manifest_number(u64::from(*id))), ("name", manifest_string_value(*name))])
        })));
        root.insert("utilityInventory".to_owned(), manifest_array(STYLE_UTILITY_INVENTORY.iter().map(|contract| {
            manifest_object_value([
                ("utility", manifest_string_value(contract.utility())),
                ("properties", manifest_array(contract.properties().iter().map(|value| manifest_string_value(*value)))),
                ("values", manifest_array(contract.values().iter().map(|value| manifest_string_value(*value)))),
            ])
        })));
        root.insert("acceptedPropertyInventory".to_owned(), manifest_array(catalog.entries().iter().filter(|entry| entry.is_supported()).map(|entry| {
            let JsonValue::Object(mut fields) = catalog_entry_json(entry) else { panic!("entry object") };
            fields.retain(|key, _| matches!(key.as_str(), "id" | "name" | "family" | "valueKind" | "valuePolicy" | "capability" | "degradation" | "access" | "dependency"));
            JsonValue::Object(fields)
        })));
        let digest = sha256_hex(canonical_json(&manifest_digest_payload(&document)).as_bytes());
        let metadata = catalog.frontend_metadata().expect("metadata").replace(STYLE_CATALOG_MANIFEST_DIGEST, &digest);
        let binary = catalog.canonical_bytes().expect("binary");
        let hex = |bytes: &[u8]| bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut output, byte| {
            let _ = write!(output, "{byte:02x}");
            output
        });
        let root = document.as_object_mut_for_test();
        root.insert("manifestDigest".to_owned(), manifest_string_value(&digest));
        root.insert("vectors".to_owned(), manifest_array([manifest_object_value([
            ("id", manifest_string_value("layout-text-cell-catalog")),
            ("catalogRevision", manifest_string_value(CURRENT_STYLE_CATALOG_REVISION.to_string())),
            ("registryRevision", manifest_string_value(CURRENT_STYLE_REGISTRY_REVISION.to_string())),
            ("entryCount", manifest_number(catalog.len() as u64)),
            ("canonicalBytesHex", manifest_string_value(hex(&binary))),
            ("canonicalBytesSha256", manifest_string_value(sha256_hex(&binary))),
            ("frontendMetadataUtf8Hex", manifest_string_value(hex(metadata.as_bytes()))),
            ("frontendMetadataSha256", manifest_string_value(sha256_hex(metadata.as_bytes()))),
        ])]));
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        std::fs::write(root.join("spec/sytui/styleir-layout-catalog.json"), format!("{}\n", canonical_json(&document))).expect("manifest write");
        let constants = root.join("crates/sytui-engine/src/style_catalog/constants.rs");
        let source = std::fs::read_to_string(&constants).expect("constants");
        std::fs::write(constants, source.replace(STYLE_CATALOG_MANIFEST_DIGEST, &digest)).expect("digest write");
    }


#[test]
fn extension_manifest_matches_versioned_palette_and_rich_grammar() {
    let document = JsonParser::new(include_str!("../../../../../spec/sytui/style-extensions.json")).parse();
    let root = manifest_object(&document, "style extension manifest");
    assert_eq!(manifest_string(root, "contractId"), crate::STYLE_EXTENSION_CONTRACT_ID);
    assert_eq!(manifest_string(root, "revision"), crate::CURRENT_STYLE_EXTENSION_REVISION.to_string());
    assert_eq!(manifest_string(root, "magic").as_bytes(), crate::STYLE_EXTENSION_MAGIC);
    assert_eq!(manifest_string(root, "manifestDigest"), sha256_hex(canonical_json(&without_manifest_digest(&document)).as_bytes()));
    let limits = manifest_object(manifest_field(root, "limits"), "extension limits");
    for (name, actual) in [
        ("namespaceBytes", crate::MAX_STYLE_EXTENSION_NAMESPACE_BYTES),
        ("nameBytes", crate::MAX_STYLE_EXTENSION_NAME_BYTES),
        ("valueBytes", crate::MAX_STYLE_EXTENSION_VALUE_BYTES),
        ("expansionBytes", crate::MAX_STYLE_EXTENSION_EXPANSION_BYTES),
        ("values", crate::MAX_STYLE_EXTENSION_VALUES),
        ("utilities", crate::MAX_STYLE_EXTENSION_UTILITIES),
        ("variants", crate::MAX_STYLE_EXTENSION_VARIANTS),
        ("recursion", crate::MAX_STYLE_EXTENSION_RECURSION),
        ("selectorDepth", crate::MAX_STYLE_EXTENSION_SELECTOR_DEPTH),
        ("packetBytes", crate::MAX_STYLE_EXTENSION_BYTES),
    ] {
        assert_eq!(manifest_field(limits, name).as_u64(), u64::try_from(actual).expect("limit"), "{name}");
    }
    let vectors = manifest_field(root, "vectors").as_array();
    assert_eq!(vectors.len(), 5);
    for vector in vectors {
        let vector = manifest_object(vector, "extension vector");
        if matches!(manifest_string(vector, "id"), "gradient-context" | "shadow-context") {
            let gradient = manifest_string(vector, "id") == "gradient-context";
            let value = if gradient {
                StyleValue::Gradient(Some(crate::StyleGradient::try_new(vec![
                    crate::StyleGradientStop::try_new(0, crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Ansi16(12))).expect("palette stop"),
                    crate::StyleGradientStop::try_new(0, crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Token("brand".to_owned()))).expect("token stop"),
                    crate::StyleGradientStop::try_new(10000, crate::StylePaintColor::Rgba(crate::PaintColor::rgba(1,2,3,128))).expect("alpha stop"),
                ]).expect("gradient")))
            } else {
                StyleValue::Shadow(Some(crate::StyleShadow::try_new(crate::PaintPoint::new(-32768,32768),32768,0,crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Ansi256(200))).expect("shadow")))
            };
            let property = StylePropertyId::new(if gradient {139} else {141}).expect("property");
            let variant = crate::StyleVariantDefinition::context("palette", property, value);
            let mut expected = crate::StyleExtensionRegistry::new("plugin.palette", Revision::new(0,3)).expect("registry");
            expected.register_variant(variant.clone()).expect("rich context");
            let bytes = decode_hex(manifest_string(vector, "hex"));
            assert_eq!(expected.canonical_bytes().expect("encoding"), bytes);
            assert_eq!(crate::StyleExtensionRegistry::from_bytes(&bytes).expect("decoding"), expected);
            let mut old = bytes; old[6] = 2;
            assert!(crate::StyleExtensionRegistry::from_bytes(&old).is_err());
            let mut old = crate::StyleExtensionRegistry::new("plugin.palette", Revision::new(0,2)).expect("old registry");
            assert!(old.register_variant(variant).is_err());
            continue;
        }
        let (revision, color) = match manifest_string(vector, "id") {
            "legacy-alias" => (Revision::new(0, 1), None),
            "ansi16-context" => (Revision::new(0, 2), Some(crate::StyleSemanticColor::Ansi16(12))),
            "ansi256-context" => (Revision::new(0, 2), Some(crate::StyleSemanticColor::Ansi256(255))),
            _ => panic!("unknown extension vector"),
        };
        let mut expected = crate::StyleExtensionRegistry::new("plugin.palette", revision).expect("registry");
        if let Some(color) = color {
            expected.register_variant(crate::StyleVariantDefinition::context("palette", StylePropertyId::new(137).expect("color property"), StyleValue::SemanticColor(color))).expect("palette context");
        } else {
            expected.register_utility(crate::StyleUtilityDefinition::alias("panel", "p-2")).expect("legacy alias");
        }
        let bytes = decode_hex(manifest_string(vector, "hex"));
        assert_eq!(expected.canonical_bytes().expect("encoding"), bytes);
        assert_eq!(crate::StyleExtensionRegistry::from_bytes(&bytes).expect("decoding"), expected);
    }
}

    #[test]
    fn historical_catalogue_twelve_binary_and_archived_frontend_stay_frozen() {
        let document = JsonParser::new(include_str!("../../../../../spec/sytui/styleir-layout-catalog-0.12.json")).parse();
        let root = manifest_object(&document, "historical catalogue");
        assert_eq!(manifest_string(root, "manifestDigest"), "c0c6cef16748468104276fe2cc385dd1a1df9a7d2a2c0ed80f7f1996a82a8176");
        assert_eq!(sha256_hex(canonical_json(&manifest_digest_payload(&document)).as_bytes()), manifest_string(root, "manifestDigest"));
        let vectors = manifest_field(root, "vectors").as_array();
        assert_eq!(vectors.len(), 1);
        for vector in vectors {
            let vector = manifest_object(vector, "historical vector");
            let bytes = decode_hex(manifest_string(vector, "canonicalBytesHex"));
            assert_eq!(sha256_hex(&bytes), manifest_string(vector, "canonicalBytesSha256"));
            let frontend = decode_hex(manifest_string(vector, "frontendMetadataUtf8Hex"));
            assert_eq!(sha256_hex(&frontend), manifest_string(vector, "frontendMetadataSha256"));
        }
        let current = StyleCatalog::try_canonical().expect("current");
        assert!(StyleCatalog::new_with_registry_revision(sytui_protocol::Revision::new(0, 12), current.registry_revision(), current.entries().iter().cloned()).is_err());
    }

fn rich_bundle_manifest_fixture() -> crate::StyleBundle {
    let catalog = canonical_style_catalog().expect("catalogue");
    let gradient = crate::StyleGradient::try_new(vec![
        crate::StyleGradientStop::try_new(0, crate::StyleSemanticColor::Ansi16(12).into()).expect("palette"),
        crate::StyleGradientStop::try_new(0, crate::PaintColor::rgba(1,2,3,128).into()).expect("alpha"),
        crate::StyleGradientStop::try_new(10000, crate::StyleSemanticColor::TerminalDefault.into()).expect("default"),
    ]).expect("gradient");
    let theme = crate::StyleTheme::from_tokens([
        crate::StyleToken::named("gradient", StyleValue::Gradient(Some(gradient))).expect("gradient token"),
        crate::StyleToken::named("shadow", StyleValue::Shadow(None)).expect("shadow token"),
    ]).expect("theme");
    let program = crate::compile_style_program_source(catalog, &theme, "[background-gradient:none] [box-shadow:none]").expect("none program");
    crate::StyleBundle::from_programs(catalog, &theme, [program]).expect("bundle")
}

#[test]
#[ignore = "artifact generator; run explicitly after a bundle revision"]
fn regenerate_bundle_artifacts() {
    let mut document = JsonParser::new(include_str!("../../../../../spec/sytui/style-bundle.json")).parse();
    let bytes = rich_bundle_manifest_fixture().canonical_bytes().expect("bundle bytes");
    let hex = bytes.iter().fold(String::with_capacity(bytes.len()*2), |mut output, byte| { let _ = write!(output, "{byte:02x}"); output });
    document.as_object_mut_for_test().insert("vectors".to_owned(), manifest_array([manifest_object_value([
        ("id", manifest_string_value("rich-theme-and-explicit-none")),
        ("hex", manifest_string_value(hex)),
        ("sha256", manifest_string_value(sha256_hex(&bytes))),
    ])]));
    let digest = sha256_hex(canonical_json(&without_manifest_digest(&document)).as_bytes());
    document.as_object_mut_for_test().insert("manifestDigest".to_owned(), manifest_string_value(digest));
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::write(root.join("spec/sytui/style-bundle.json"), format!("{}\n", canonical_json(&document))).expect("manifest write");
}

#[test]
fn bundle_manifest_rich_vector_matches_the_public_codec() {
    let document = JsonParser::new(include_str!("../../../../../spec/sytui/style-bundle.json")).parse();
    let root = manifest_object(&document, "bundle manifest");
    assert_eq!(manifest_string(root, "contractId"), "sytui.style-bundle");
    assert_eq!(manifest_string(root, "revision"), crate::CURRENT_STYLE_BUNDLE_REVISION.to_string());
    assert_eq!(manifest_string(root, "magic").as_bytes(), crate::STYLE_BUNDLE_MAGIC);
    assert_eq!(manifest_string(root, "manifestDigest"), sha256_hex(canonical_json(&without_manifest_digest(&document)).as_bytes()));
    let limits = manifest_object(manifest_field(root,"limits"),"limits");
    for (name, expected) in [("bytes",crate::MAX_STYLE_BUNDLE_BYTES),("programs",crate::MAX_STYLE_BUNDLE_PROGRAMS),("programProvenance",crate::MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE),("provenance",crate::MAX_STYLE_BUNDLE_PROVENANCE)] {
        assert_eq!(manifest_field(limits,name).as_u64(),u64::try_from(expected).expect("bound"));
    }
    let vectors = manifest_field(root,"vectors").as_array();
    assert_eq!(vectors.len(),1);
    let vector = manifest_object(&vectors[0],"bundle vector");
    let bytes = decode_hex(manifest_string(vector,"hex"));
    assert_eq!(sha256_hex(&bytes),manifest_string(vector,"sha256"));
    let decoded = crate::StyleBundle::from_bytes(&bytes).expect("golden bundle");
    assert_eq!(decoded.catalog_identity().catalog_revision(),Revision::new(0,13));
    assert_eq!(decoded.theme().tokens().len(),2);
    let gradient_token = &decoded.theme().tokens()[0];
    assert_eq!(gradient_token.reference().name(),"gradient");
    let crate::StyleTokenValue::Literal(StyleValue::Gradient(Some(gradient))) = gradient_token.value() else { panic!("gradient token"); };
    assert_eq!(gradient.stops().iter().map(|stop|stop.position()).collect::<Vec<_>>(),[0,0,10000]);
    assert_eq!(gradient.stops()[0].color(),&crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Ansi16(12)));
    assert_eq!(gradient.stops()[1].color(),&crate::StylePaintColor::Rgba(crate::PaintColor::rgba(1,2,3,128)));
    assert_eq!(gradient.stops()[2].color(),&crate::StylePaintColor::Semantic(crate::StyleSemanticColor::TerminalDefault));
    assert_eq!(decoded.theme().tokens()[1].reference().name(),"shadow");
    assert_eq!(decoded.theme().tokens()[1].value(),&crate::StyleTokenValue::Literal(StyleValue::Shadow(None)));
    assert_eq!(decoded.programs().len(),1);
    assert_eq!(decoded.programs()[0].declarations().len(),2);
    assert_eq!(decoded.programs()[0].declarations()[0].value(),&crate::StyleBundleValue::Static(StyleValue::Gradient(None)));
    assert_eq!(decoded.programs()[0].declarations()[1].value(),&crate::StyleBundleValue::Static(StyleValue::Shadow(None)));
    assert_eq!(decoded.canonical_bytes().expect("encoding"),bytes);
}

#[test]
fn historical_catalogue_nineteen_bytes_remain_immutable() {
    assert_eq!(
        sha256_hex(include_bytes!("../../../../../spec/sytui/styleir-layout-catalog-0.19.json")),
        "0d8be3a31c4eed34b9580780c41e9f836574157fc9864511ff5fa57e5390487d"
    );
}

#[test]
fn historical_catalogue_eighteen_bytes_remain_immutable() {
    assert_eq!(
        sha256_hex(include_bytes!("../../../../../spec/sytui/styleir-layout-catalog-0.18.json")),
        "2dd9ec41aa9fe4ece1e5ec9aefdb0ff713ce2f116585dbc4cc3d138e37a1accf"
    );
}

#[test]
fn historical_catalogue_seventeen_bytes_remain_immutable() {
    assert_eq!(
        sha256_hex(include_bytes!("../../../../../spec/sytui/styleir-layout-catalog-0.17.json")),
        "edf7836c79445f4c3cb9f5c58723f065e2a5a48439ab3561ab23ef2870e181d7"
    );
}

#[test]
fn historical_catalogue_sixteen_bytes_remain_immutable() {
    assert_eq!(
        sha256_hex(include_bytes!("../../../../../spec/sytui/styleir-layout-catalog-0.16.json")),
        "f98da63067620fd4db707560424ea90cc6787fa295dab7b96dbfbaef02adc912"
    );
}

#[test]
fn historical_catalogue_fifteen_bytes_remain_immutable() {
    assert_eq!(
        sha256_hex(include_bytes!("../../../../../spec/sytui/styleir-layout-catalog-0.15.json")),
        "954ffd8f8d2a201970f38b5dacef6925e7baf87d12021a5d9566404ade35f086"
    );
}

#[test]
fn historical_catalogue_fourteen_bytes_remain_immutable() {
    assert_eq!(
        sha256_hex(include_bytes!("../../../../../spec/sytui/styleir-layout-catalog-0.14.json")),
        "54e7a138af09606b7ecf0fa5c286fb79137db6cc724ca91fa03917b70210eb52"
    );
}
