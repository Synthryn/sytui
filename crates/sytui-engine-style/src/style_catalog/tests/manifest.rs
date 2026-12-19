#[test]
fn generated_catalog_metadata_is_deterministic_and_manifest_mentions_every_entry() {
    let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
    let metadata = catalog.frontend_metadata().expect("frontend metadata");
    assert_eq!(metadata, catalog.frontend_metadata().expect("repeat metadata"));
    assert_metadata_names(&metadata);
    let document = JsonParser::new(MANIFEST).parse();
    let root = manifest_object(&document, "catalog manifest");
    assert_manifest_header(root);
    assert_manifest_vocabularies(root);
    assert_manifest_entries(root, &catalog);
    assert_manifest_inventories(root);
    assert_manifest_vector(root, &document, &catalog, &metadata);
}

#[test]
fn utility_inventory_rows_close_their_properties_array() {
    let metadata = StyleCatalog::try_canonical()
        .expect("canonical catalog")
        .frontend_metadata()
        .expect("frontend metadata");
    let rows: Vec<&str> = metadata.lines().filter(|line| line.starts_with("  { utility: ")).collect();
    assert_ne!(rows.len(), 0, "no utility rows emitted");
    for row in rows {
        assert_eq!(row.matches('[').count(), row.matches(']').count(), "{row}");
        assert!(row.contains("], values: ["), "{row}");
    }
    assert!(metadata.contains("[number][\"properties\"][number]"));
}

fn assert_metadata_names(metadata: &str) {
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
}

fn assert_manifest_header(root: &BTreeMap<String, JsonValue>) {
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
    assert_eq!(manifest_string(root, "revision"), "0.22");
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
}

fn assert_manifest_vocabularies(root: &BTreeMap<String, JsonValue>) {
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
        manifest_string_array(manifest_field(root, "invalidationClasses"), "invalidation classes"),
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
}

fn assert_manifest_entries(root: &BTreeMap<String, JsonValue>, catalog: &StyleCatalog) {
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

}

fn assert_manifest_inventories(root: &BTreeMap<String, JsonValue>) {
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
    for (index, (actual, expected)) in variants.iter().zip(expected_variants.iter()).enumerate() {
        assert_eq!(actual, expected, "manifest variant inventory row {index} differs");
    }
    assert_eq!(variants.len(), expected_variants.len(), "manifest variant inventory count differs");

}

fn assert_manifest_vector(
    root: &BTreeMap<String, JsonValue>,
    document: &JsonValue,
    catalog: &StyleCatalog,
    metadata: &str,
) {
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
    assert_eq!(manifest_string(vector, "catalogRevision"), "0.22");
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
        sha256_hex(canonical_json(&manifest_digest_payload(document)).as_bytes()),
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

/// Rewrite the revision, entry and inventory sections of the manifest from the catalog.
fn insert_catalog_sections(document: &mut JsonValue, catalog: &StyleCatalog) {
    let root = document.as_object_mut_for_test();
    root.insert(
        "revision".to_owned(),
        manifest_string_value(CURRENT_STYLE_CATALOG_REVISION.to_string()),
    );
    root.insert(
        "registryRevision".to_owned(),
        manifest_string_value(CURRENT_STYLE_REGISTRY_REVISION.to_string()),
    );
    root.insert("entryCount".to_owned(), manifest_number(catalog.len() as u64));
    root.insert(
        "entries".to_owned(),
        manifest_array(catalog.entries().iter().map(catalog_entry_json)),
    );
    root.insert(
        "idNameLock".to_owned(),
        manifest_array(STYLE_CATALOG_ID_NAME_LOCK.iter().map(|(id, name)| {
            manifest_object_value([
                ("id", manifest_number(u64::from(*id))),
                ("name", manifest_string_value(*name)),
            ])
        })),
    );
    root.insert(
        "utilityInventory".to_owned(),
        manifest_array(STYLE_UTILITY_INVENTORY.iter().map(|contract| {
            manifest_object_value([
                ("utility", manifest_string_value(contract.utility())),
                (
                    "properties",
                    manifest_array(
                        contract.properties().iter().map(|value| manifest_string_value(*value)),
                    ),
                ),
                (
                    "values",
                    manifest_array(
                        contract.values().iter().map(|value| manifest_string_value(*value)),
                    ),
                ),
            ])
        })),
    );
    root.insert(
        "variantInventory".to_owned(),
        manifest_array(STYLE_VARIANT_INVENTORY.iter().copied().map(variant_json)),
    );
    root.insert(
        "acceptedPropertyInventory".to_owned(),
        manifest_array(catalog.entries().iter().filter(|entry| entry.is_supported()).map(
            |entry| {
                let JsonValue::Object(mut fields) = catalog_entry_json(entry) else {
                    panic!("entry object")
                };
                fields.retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "id" | "name"
                            | "family"
                            | "valueKind"
                            | "valuePolicy"
                            | "capability"
                            | "degradation"
                            | "access"
                            | "dependency"
                    )
                });
                JsonValue::Object(fields)
            },
        )),
    );
}

/// Explicit artifact writer sharing the conformance test's serializers.
#[test]
#[ignore = "artifact generator; run explicitly after a catalog revision"]
fn regenerate_catalog_artifacts() {
    let catalog = StyleCatalog::try_canonical().expect("catalog");
    let mut document = JsonParser::new(MANIFEST).parse();
    insert_catalog_sections(&mut document, &catalog);
    let digest = sha256_hex(canonical_json(&manifest_digest_payload(&document)).as_bytes());
    let metadata = catalog
        .frontend_metadata()
        .expect("metadata")
        .replace(STYLE_CATALOG_MANIFEST_DIGEST, &digest);
    let binary = catalog.canonical_bytes().expect("binary");
    let hex = |bytes: &[u8]| {
        bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut output, byte| {
            write!(output, "{byte:02x}").expect("writing to a String cannot fail");
            output
        })
    };
    let root = document.as_object_mut_for_test();
    root.insert("manifestDigest".to_owned(), manifest_string_value(&digest));
    root.insert(
        "vectors".to_owned(),
        manifest_array([manifest_object_value([
            ("id", manifest_string_value("layout-text-cell-catalog")),
            ("catalogRevision", manifest_string_value(CURRENT_STYLE_CATALOG_REVISION.to_string())),
            (
                "registryRevision",
                manifest_string_value(CURRENT_STYLE_REGISTRY_REVISION.to_string()),
            ),
            ("entryCount", manifest_number(catalog.len() as u64)),
            ("canonicalBytesHex", manifest_string_value(hex(&binary))),
            ("canonicalBytesSha256", manifest_string_value(sha256_hex(&binary))),
            ("frontendMetadataUtf8Hex", manifest_string_value(hex(metadata.as_bytes()))),
            ("frontendMetadataSha256", manifest_string_value(sha256_hex(metadata.as_bytes()))),
        ])]),
    );
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::write(
        root.join("spec/sytui/styleir-layout-catalog.json"),
        format!("{}\n", canonical_json(&document)),
    )
    .expect("manifest write");
    let constants = root.join("crates/sytui-engine-style/src/style_catalog/constants.rs");
    let source = std::fs::read_to_string(&constants).expect("constants");
    std::fs::write(constants, source.replace(STYLE_CATALOG_MANIFEST_DIGEST, &digest))
        .expect("digest write");
}

/// Check one palette-context vector whose variant carries a gradient or shadow value.
fn check_rich_context_vector(vector: &BTreeMap<String, JsonValue>) {
    let gradient = manifest_string(vector, "id") == "gradient-context";
    let value = if gradient {
        StyleValue::Gradient(Some(
            crate::StyleGradient::try_new(vec![
                crate::StyleGradientStop::try_new(
                    0,
                    crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Ansi16(12)),
                )
                .expect("palette stop"),
                crate::StyleGradientStop::try_new(
                    0,
                    crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Token(
                        "brand".to_owned(),
                    )),
                )
                .expect("token stop"),
                crate::StyleGradientStop::try_new(
                    10000,
                    crate::StylePaintColor::Rgba(crate::PaintColor::rgba(1, 2, 3, 128)),
                )
                .expect("alpha stop"),
            ])
            .expect("gradient"),
        ))
    } else {
        StyleValue::Shadow(Some(
            crate::StyleShadow::try_new(
                crate::PaintPoint::new(-32768, 32768),
                32768,
                0,
                crate::StylePaintColor::Semantic(crate::StyleSemanticColor::Ansi256(200)),
            )
            .expect("shadow"),
        ))
    };
    let property =
        StylePropertyId::new(if gradient { 139 } else { 141 }).expect("property");
    let variant = crate::StyleVariantDefinition::context("palette", property, value);
    let mut expected =
        crate::StyleExtensionRegistry::new("plugin.palette", Revision::new(0, 3))
            .expect("registry");
    expected.register_variant(variant).expect("rich context");
    let bytes = decode_hex(manifest_string(vector, "hex"));
    assert_eq!(expected.canonical_bytes().expect("encoding"), bytes);
    assert_eq!(
        crate::StyleExtensionRegistry::from_bytes(&bytes).expect("decoding"),
        expected
    );
    let mut old = bytes;
    old[6] = 2;
    crate::StyleExtensionRegistry::from_bytes(&old).unwrap_err();
    crate::StyleExtensionRegistry::new("plugin.palette", Revision::new(0, 2))
        .expect_err("old registry");
}

#[test]
fn extension_manifest_matches_versioned_palette_and_rich_grammar() {
    let document =
        JsonParser::new(include_str!("../../../../../spec/sytui/style-extensions.json")).parse();
    let root = manifest_object(&document, "style extension manifest");
    assert_eq!(manifest_string(root, "contractId"), crate::STYLE_EXTENSION_CONTRACT_ID);
    assert_eq!(
        manifest_string(root, "revision"),
        crate::CURRENT_STYLE_EXTENSION_REVISION.to_string()
    );
    assert_eq!(manifest_string(root, "magic").as_bytes(), crate::STYLE_EXTENSION_MAGIC);
    assert_eq!(
        manifest_string(root, "manifestDigest"),
        sha256_hex(canonical_json(&without_manifest_digest(&document)).as_bytes())
    );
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
        assert_eq!(
            manifest_field(limits, name).as_u64(),
            u64::try_from(actual).expect("limit"),
            "{name}"
        );
    }
    let vectors = manifest_field(root, "vectors").as_array();
    assert_eq!(vectors.len(), 5);
    for vector in vectors {
        let vector = manifest_object(vector, "extension vector");
        if matches!(manifest_string(vector, "id"), "gradient-context" | "shadow-context") {
            check_rich_context_vector(vector);
            continue;
        }
        assert!(
            matches!(
                manifest_string(vector, "id"),
                "legacy-alias" | "ansi16-context" | "ansi256-context"
            ),
            "unknown extension vector"
        );
        let bytes = decode_hex(manifest_string(vector, "hex"));
        let error =
            crate::StyleExtensionRegistry::from_bytes(&bytes).expect_err("historical revision");
        assert_eq!(error.kind(), crate::StyleExtensionErrorKind::IncompatibleRevision);
    }
}

#[test]
fn historical_catalogue_revision_is_rejected() {
    let current = StyleCatalog::try_canonical().expect("current");
    StyleCatalog::new_with_registry_revision(
            sytui_protocol::Revision::new(0, 12),
            current.registry_revision(),
            current.entries().iter().cloned(),
        ).unwrap_err();
}
