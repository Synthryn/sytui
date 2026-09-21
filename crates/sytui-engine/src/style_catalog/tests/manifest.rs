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
        assert_eq!(manifest_string(root, "revision"), "0.10");
        assert_eq!(manifest_string(root, "registryRevision"), "0.3");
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
        assert_eq!(manifest_string(vector, "catalogRevision"), "0.10");
        assert_eq!(manifest_string(vector, "registryRevision"), "0.3");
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
