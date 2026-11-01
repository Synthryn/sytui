use super::*;
use crate::{LayoutLength, PaintColor};
use sytui_protocol::Revision;

#[test]
fn metadata_is_sorted_and_duplicates_reject() {
    let registry = StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            core_entry(2, "visible", StyleValueType::Boolean, StyleValue::Boolean(true)),
            core_entry(
                1,
                "background",
                StyleValueType::Color,
                StyleValue::Color(PaintColor::rgb(1, 2, 3)),
            ),
        ],
        [],
    )
    .expect("registry");
    assert_eq!(registry.entries()[0].id().get(), 1);
    let duplicate_id = StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            core_entry(1, "one", StyleValueType::Boolean, StyleValue::Boolean(false)),
            core_entry(1, "two", StyleValueType::Boolean, StyleValue::Boolean(false)),
        ],
        [],
    )
    .expect_err("duplicate id");
    assert_eq!(duplicate_id.kind(), StyleRegistryErrorKind::DuplicatePropertyId);
    let duplicate_name = StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            core_entry(1, "same", StyleValueType::Boolean, StyleValue::Boolean(false)),
            core_entry(2, "same", StyleValueType::Boolean, StyleValue::Boolean(true)),
        ],
        [],
    )
    .expect_err("duplicate name");
    assert_eq!(duplicate_name.kind(), StyleRegistryErrorKind::DuplicatePropertyName);
}

#[test]
fn schemas_validate_enum_numeric_and_canonical_lengths() {
    let enum_schema = StyleValueType::enumeration(["off", "on"]).expect("enum");
    let entry = core_entry(1, "mode", enum_schema, StyleValue::enum_member("on"));
    assert_eq!(entry.value_type().enum_values().expect("values"), ["off", "on"]);
    let wrong = StyleRegistryEntry::new(
        StylePropertyId::new(2).expect("id"),
        STYLE_CORE_NAMESPACE,
        "mode",
        StyleValueType::enumeration(["off", "on"]).expect("enum"),
        StyleValue::enum_member("other"),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    )
    .expect_err("unknown enum");
    assert_eq!(wrong.kind(), StyleRegistryErrorKind::SchemaMismatch);
    assert!(
        StyleRegistryEntry::new(
            StylePropertyId::new(3).expect("id"),
            STYLE_CORE_NAMESPACE,
            "width",
            StyleValueType::length(),
            StyleValue::Length(LayoutLength::Fixed(crate::style_ir::MAX_STYLE_DIMENSION + 1)),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell
        )
        .is_err()
    );
    assert!(
        StyleRegistryEntry::new(
            StylePropertyId::new(4).expect("id"),
            STYLE_CORE_NAMESPACE,
            "percent",
            StyleValueType::length(),
            StyleValue::Length(LayoutLength::Percent(
                crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS + 1
            )),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell
        )
        .is_err()
    );
    assert!(
        StyleRegistryEntry::new(
            StylePropertyId::new(5).expect("id"),
            STYLE_CORE_NAMESPACE,
            "flex",
            StyleValueType::length(),
            StyleValue::Length(LayoutLength::Flex {
                grow: crate::style_ir::MAX_STYLE_FLEX_WEIGHT + 1,
                shrink: 0,
            }),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .is_err()
    );
}

#[test]
fn numeric_values_are_lossless_and_distinct_in_generated_metadata() {
    let registry = StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            core_entry(
                1,
                "integer",
                StyleValueType::integer(i64::MIN, i64::MAX).expect("integer"),
                StyleValue::Integer(i64::MAX),
            ),
            core_entry(
                2,
                "fixed",
                StyleValueType::fixed_point(3, -10_000, 10_000).expect("fixed"),
                StyleValue::fixed_point(-1_234, 3),
            ),
            core_entry(
                3,
                "fraction",
                StyleValueType::fraction(u64::MAX, i64::MIN, i64::MAX).expect("fraction"),
                StyleValue::fraction(i64::MIN, u64::MAX),
            ),
        ],
        [],
    )
    .expect("registry");
    let metadata = registry.frontend_metadata().expect("metadata");
    assert!(metadata.contains("value: \"9223372036854775807\""));
    assert!(metadata.contains("kind: \"fixed-point\""));
    assert!(metadata.contains("kind: \"fraction\""));
    let bytes = registry.canonical_bytes().expect("bytes");
    assert_eq!(StyleRegistry::from_bytes(&bytes).expect("round trip"), registry);
}

#[test]
fn context_metadata_and_semantic_colors_are_canonical_registry_fields() {
    let context = core_entry(1, "hover", StyleValueType::Boolean, StyleValue::Boolean(false))
        .with_context(
            StyleCatalogAccess::ContextOnly,
            StyleCatalogDependency::State,
            StyleContextUnknownPolicy::Inactive,
            StyleContextGeneration::Frame,
        )
        .expect("context metadata");
    assert!(context.is_context_only());
    assert_eq!(context.dependency(), StyleCatalogDependency::State);
    assert_eq!(context.unknown_policy(), StyleContextUnknownPolicy::Inactive);
    assert_eq!(context.generation(), StyleContextGeneration::Frame);

    let color = core_entry(
        2,
        "color",
        StyleValueType::SemanticColor,
        StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
    );
    let token = core_entry(
        3,
        "background-color",
        StyleValueType::SemanticColor,
        StyleValue::SemanticColor(StyleSemanticColor::token("canvas").expect("token")),
    );
    let explicit = core_entry(
        4,
        "explicit-color",
        StyleValueType::SemanticColor,
        StyleValue::Color(PaintColor::rgba(1, 2, 3, 4)),
    );
    let registry =
        StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [context, color, token, explicit], [])
            .expect("registry");
    let bytes = registry.canonical_bytes().expect("canonical bytes");
    assert_eq!(StyleRegistry::from_bytes(&bytes).expect("round trip"), registry);
    let metadata = registry.frontend_metadata().expect("frontend metadata");
    assert!(metadata.contains("kind: \"semantic-color\""));
    assert!(metadata.contains("terminal-default"));
    assert!(metadata.contains("name: \"canvas\""));

    let invalid = core_entry(4, "invalid", StyleValueType::Boolean, StyleValue::Boolean(false))
        .with_context(
            StyleCatalogAccess::Authorable,
            StyleCatalogDependency::State,
            StyleContextUnknownPolicy::Inactive,
            StyleContextGeneration::Frame,
        )
        .expect_err("authorable runtime metadata");
    assert_eq!(invalid.kind(), StyleRegistryErrorKind::ConflictingProperty);
}

#[test]
fn extension_ranges_require_the_same_stable_owner() {
    assert!(
        StyleExtensionRange::new(
            STYLE_CORE_NAMESPACE,
            STYLE_PROPERTY_ID_EXTENSION_MIN,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 1,
        )
        .is_err()
    );
    assert!(
        StyleRegistryEntry::new(
            StylePropertyId::new(STYLE_PROPERTY_ID_EXTENSION_MIN).expect("id"),
            STYLE_CORE_NAMESPACE,
            "impersonated",
            StyleValueType::Boolean,
            StyleValue::Boolean(false),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .is_err()
    );
    let range = StyleExtensionRange::new(
        "plugin.alpha",
        STYLE_PROPERTY_ID_EXTENSION_MIN,
        STYLE_PROPERTY_ID_EXTENSION_MIN + 2,
    )
    .expect("range");
    let entry = StyleRegistryEntry::new(
        StylePropertyId::new(STYLE_PROPERTY_ID_EXTENSION_MIN + 1).expect("id"),
        "plugin.alpha",
        "value",
        StyleValueType::Boolean,
        StyleValue::Boolean(false),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    )
    .expect("entry");
    assert_eq!(
        StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [entry.clone()], [])
            .expect_err("unreserved")
            .kind(),
        StyleRegistryErrorKind::UnknownProperty
    );
    let registry = StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [entry], [range.clone()])
        .expect("owned");
    assert_eq!(registry.extension_ranges()[0].namespace(), "plugin.alpha");
    let bytes = registry.canonical_bytes().expect("extension bytes");
    assert_eq!(StyleRegistry::from_bytes(&bytes).expect("extension round trip"), registry);
    let wrong_owner = StyleRegistryEntry::new(
        StylePropertyId::new(STYLE_PROPERTY_ID_EXTENSION_MIN + 1).expect("id"),
        "plugin.beta",
        "other",
        StyleValueType::Boolean,
        StyleValue::Boolean(false),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    )
    .expect("entry");
    assert_eq!(
        StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [wrong_owner], [range])
            .expect_err("owner conflict")
            .kind(),
        StyleRegistryErrorKind::ExtensionOwnershipConflict
    );
    let overlap = StyleExtensionRange::new(
        "plugin.beta",
        STYLE_PROPERTY_ID_EXTENSION_MIN + 2,
        STYLE_PROPERTY_ID_EXTENSION_MIN + 4,
    )
    .expect("range");
    let first = StyleExtensionRange::new(
        "plugin.alpha",
        STYLE_PROPERTY_ID_EXTENSION_MIN,
        STYLE_PROPERTY_ID_EXTENSION_MIN + 2,
    )
    .expect("range");
    assert_eq!(
        StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [], [first, overlap])
            .expect_err("overlap")
            .kind(),
        StyleRegistryErrorKind::ExtensionRangeOverlap
    );
}

#[test]
fn version_compatibility_is_minor_forward_only() {
    let supported = StyleRegistry::new(Revision::new(0, 2), [], []).expect("registry");
    assert!(supported.supports_revision(Revision::new(0, 1)));
    assert!(!supported.supports_revision(Revision::new(0, 3)));
    assert!(!supported.supports_revision(Revision::new(1, 0)));
}

#[test]
fn aggregate_budget_rejects_before_encoding_and_decode_allocation() {
    let schema = StyleValueType::text(MAX_STYLE_INITIAL_VALUE_BYTES).expect("schema");
    let value = "x".repeat(MAX_STYLE_INITIAL_VALUE_BYTES);
    let entries = (0..70_u32).map(|id| {
        core_entry(id + 1, &format!("text-{id}"), schema.clone(), StyleValue::text(value.clone()))
    });
    assert_eq!(
        StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, entries, [])
            .expect_err("budget")
            .kind(),
        StyleRegistryErrorKind::LimitExceeded
    );
    let registry = StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [core_entry(1, "enabled", StyleValueType::Boolean, StyleValue::Boolean(false))],
        [],
    )
    .expect("registry");
    let mut bytes = registry.canonical_bytes().expect("bytes");
    bytes[10..14].copy_from_slice(&u32::MAX.to_le_bytes());
    assert_eq!(
        StyleRegistry::from_bytes(&bytes).expect_err("header").kind(),
        StyleRegistryErrorKind::LimitExceeded
    );
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "The closed-schema manifest test keeps every contract field in one audit."
)]
fn frontend_metadata_is_deterministic_and_manifest_bound() {
    let registry = golden_registry();
    let metadata = registry.frontend_metadata().expect("metadata");
    assert_eq!(metadata, registry.frontend_metadata().expect("repeat"));
    assert!(metadata.contains("export type StyleValueType"));
    assert!(metadata.contains("initialValue: { kind: \"boolean\", value: false }"));
    assert!(metadata.contains("kind: \"fixed-point\""));
    assert!(metadata.contains("kind: \"fraction\""));
    let parsed = manifest();
    exact_keys(
        &parsed,
        &[
            "binary",
            "contractId",
            "digestScope",
            "frontend",
            "hashAlgorithm",
            "manifestDigest",
            "numericSemantics",
            "revision",
            "vectors",
        ],
        "StyleIR registry manifest",
    );
    let root = object(&parsed, "StyleIR registry manifest");
    assert_eq!(string_field(root, "contractId"), "sytui.style-registry");
    assert_eq!(string_field(root, "revision"), "0.5");
    assert_eq!(string_field(root, "hashAlgorithm"), "sha256");
    assert_eq!(string_field(root, "digestScope"), "canonical-json-with-manifestDigest-omitted");
    assert_eq!(string_field(root, "manifestDigest"), STYLE_REGISTRY_MANIFEST_DIGEST);
    assert_eq!(
        sha256_hex(canonical_json(&without_manifest_digest(&parsed)).as_bytes()),
        STYLE_REGISTRY_MANIFEST_DIGEST
    );

    let binary = root.get("binary").expect("binary manifest");
    exact_keys(
        binary,
        &[
            "endianness",
            "entryOrder",
            "fallbackTags",
            "accessTags",
            "dependencyTags",
            "generationTags",
            "headerOrder",
            "initialValueOrder",
            "inheritanceTags",
            "lengthTags",
            "magic",
            "ordering",
            "rangeOrder",
            "semanticColorTags",
            "richPresenceTags",
            "richLimits",
            "unknownPolicyTags",
            "valueTypeOrder",
            "valueTypeTags",
        ],
        "binary manifest",
    );
    let binary_object = object(binary, "binary manifest");
    assert_eq!(string_field(binary_object, "magic"), "SYRG");
    assert_eq!(string_field(binary_object, "endianness"), "little");
    assert_eq!(
        string_array(binary_object.get("headerOrder").expect("header order"), "header order"),
        vec!["magic:u8[4]", "major:u16", "minor:u16", "rangeCount:u16", "entryCount:u32"]
    );
    assert_eq!(
        string_array(binary_object.get("rangeOrder").expect("range order"), "range order"),
        vec!["start:u32", "end:u32", "namespace:utf8"]
    );
    assert_eq!(
        string_array(binary_object.get("entryOrder").expect("entry order"), "entry order"),
        vec![
            "id:u32",
            "namespace:utf8",
            "name:utf8",
            "valueType",
            "initialValue",
            "inheritance:u8",
            "fallback:u8",
            "access:u8",
            "dependency:u8",
            "unknownPolicy:u8",
            "generation:u8"
        ]
    );
    let tags = binary_object.get("valueTypeTags").expect("value type tags");
    exact_keys(
        tags,
        &[
            "boolean",
            "bytes",
            "color",
            "enum",
            "fixed-point",
            "fraction",
            "integer",
            "length",
            "semantic-color",
            "gradient",
            "shadow",
            "text",
        ],
        "value type tags",
    );
    let tag_object = object(tags, "value type tags");
    for (name, expected) in [
        ("boolean", 0),
        ("integer", 1),
        ("fixed-point", 2),
        ("fraction", 3),
        ("length", 4),
        ("color", 5),
        ("text", 6),
        ("bytes", 7),
        ("enum", 8),
        ("semantic-color", 9),
        ("gradient", 10),
        ("shadow", 11),
    ] {
        assert_eq!(number_field(tag_object, name), expected);
    }
    let length_tags = binary_object.get("lengthTags").expect("length tags");
    exact_keys(length_tags, &["auto", "fixed", "flex", "percent"], "length tags");
    let length_tag_object = object(length_tags, "length tags");
    for (name, expected) in [("fixed", 0), ("percent", 1), ("auto", 2), ("flex", 3)] {
        assert_eq!(number_field(length_tag_object, name), expected);
    }
    let semantic_color_tags = binary_object.get("semanticColorTags").expect("semantic color tags");
    exact_keys(
        semantic_color_tags,
        &["terminal-default", "token", "rgba", "ansi16", "ansi256"],
        "semantic color tags",
    );
    let semantic_color_tag_object = object(semantic_color_tags, "semantic color tags");
    assert_eq!(number_field(semantic_color_tag_object, "terminal-default"), 0);
    assert_eq!(number_field(semantic_color_tag_object, "token"), 1);
    assert_eq!(number_field(semantic_color_tag_object, "rgba"), 2);
    assert_eq!(number_field(semantic_color_tag_object, "ansi16"), 3);
    assert_eq!(number_field(semantic_color_tag_object, "ansi256"), 4);
    let presence = binary_object.get("richPresenceTags").expect("rich presence tags");
    exact_keys(presence, &["none", "some"], "rich presence tags");
    assert_eq!(number_field(object(presence, "rich presence"), "none"), 0);
    assert_eq!(number_field(object(presence, "rich presence"), "some"), 1);
    let limits = binary_object.get("richLimits").expect("rich limits");
    exact_keys(limits, &["maxStops", "maxPosition", "maxDimension"], "rich limits");
    for (name, bound) in [("maxStops", 256), ("maxPosition", 10_000), ("maxDimension", 32_768)] {
        assert_eq!(number_field(object(limits, "rich limits"), name), bound);
    }
    let access_tags = binary_object.get("accessTags").expect("access tags");
    exact_keys(access_tags, &["authorable", "context-only"], "access tags");
    let access_tag_object = object(access_tags, "access tags");
    assert_eq!(number_field(access_tag_object, "authorable"), 0);
    assert_eq!(number_field(access_tag_object, "context-only"), 1);
    let dependency_tags = binary_object.get("dependencyTags").expect("dependency tags");
    exact_keys(
        dependency_tags,
        &["none", "state", "viewport", "container", "capability", "route", "reduced-motion"],
        "dependency tags",
    );
    let dependency_tag_object = object(dependency_tags, "dependency tags");
    for (name, expected) in [
        ("none", 0),
        ("state", 1),
        ("viewport", 2),
        ("container", 3),
        ("capability", 4),
        ("route", 5),
        ("reduced-motion", 6),
    ] {
        assert_eq!(number_field(dependency_tag_object, name), expected);
    }
    let unknown_policy_tags = binary_object.get("unknownPolicyTags").expect("unknown policy tags");
    exact_keys(unknown_policy_tags, &["inactive", "not-applicable"], "unknown policy tags");
    let unknown_policy_tag_object = object(unknown_policy_tags, "unknown policy tags");
    assert_eq!(number_field(unknown_policy_tag_object, "inactive"), 0);
    assert_eq!(number_field(unknown_policy_tag_object, "not-applicable"), 1);
    let generation_tags = binary_object.get("generationTags").expect("generation tags");
    exact_keys(
        generation_tags,
        &["static", "frame", "viewport", "container", "capability-profile", "route-session"],
        "generation tags",
    );
    let generation_tag_object = object(generation_tags, "generation tags");
    for (name, expected) in [
        ("static", 0),
        ("frame", 1),
        ("viewport", 2),
        ("container", 3),
        ("capability-profile", 4),
        ("route-session", 5),
    ] {
        assert_eq!(number_field(generation_tag_object, name), expected);
    }
    let inheritance_tags = binary_object.get("inheritanceTags").expect("inheritance tags");
    exact_keys(inheritance_tags, &["inherited", "not-inherited"], "inheritance tags");
    let inheritance_tag_object = object(inheritance_tags, "inheritance tags");
    assert_eq!(number_field(inheritance_tag_object, "inherited"), 0);
    assert_eq!(number_field(inheritance_tag_object, "not-inherited"), 1);
    let fallback_tags = binary_object.get("fallbackTags").expect("fallback tags");
    exact_keys(
        fallback_tags,
        &["cell", "composited-media", "enhanced-cell", "media", "unsupported"],
        "fallback tags",
    );
    let fallback_tag_object = object(fallback_tags, "fallback tags");
    for (name, expected) in [
        ("composited-media", 0),
        ("media", 1),
        ("enhanced-cell", 2),
        ("cell", 3),
        ("unsupported", 4),
    ] {
        assert_eq!(number_field(fallback_tag_object, name), expected);
    }
    let value_type_order = binary_object.get("valueTypeOrder").expect("value type order");
    exact_keys(
        value_type_order,
        &[
            "boolean",
            "bytes",
            "color",
            "enum",
            "fixed-point",
            "fraction",
            "integer",
            "length",
            "semantic-color",
            "gradient",
            "shadow",
            "text",
        ],
        "value type order",
    );
    let value_type_order_object = object(value_type_order, "value type order");
    for (name, fields) in [
        ("boolean", vec![]),
        ("integer", vec!["min:i64", "max:i64"]),
        ("fixed-point", vec!["scale:u8", "minRaw:i64", "maxRaw:i64"]),
        ("fraction", vec!["maxDenominator:u64", "minNumerator:i64", "maxNumerator:i64"]),
        ("length", vec!["maxFixed:u32", "maxPercent:u32", "maxFlexWeight:u32"]),
        ("color", vec![]),
        ("semantic-color", vec![]),
        ("gradient", vec![]),
        ("shadow", vec![]),
        ("text", vec!["maxBytes:u32"]),
        ("bytes", vec!["maxBytes:u32"]),
        ("enum", vec!["count:u16", "values:utf8[]"]),
    ] {
        assert_eq!(string_array(&value_type_order_object[name], "value type fields"), fields);
    }
    let initial_value_order = binary_object.get("initialValueOrder").expect("initial value order");
    exact_keys(
        initial_value_order,
        &[
            "boolean",
            "bytes",
            "color",
            "enum",
            "fixed-point",
            "fraction",
            "integer",
            "length",
            "semantic-color",
            "gradient",
            "shadow",
            "text",
        ],
        "initial value order",
    );
    let initial_value_order_object = object(initial_value_order, "initial value order");
    for (name, fields) in [
        ("boolean", vec!["value:u8"]),
        ("integer", vec!["value:i64"]),
        ("fixed-point", vec!["raw:i64", "scale:u8"]),
        ("fraction", vec!["numerator:i64", "denominator:u64"]),
        ("length", vec!["lengthTag:u8", "tag-payload"]),
        ("color", vec!["red:u8", "green:u8", "blue:u8", "alpha:u8"]),
        (
            "semantic-color",
            vec![
                "semanticColorTag:u8",
                "token:utf8 when tag=token",
                "rgba:u8[4] when tag=rgba",
                "index:u8 when tag=ansi16 or ansi256",
            ],
        ),
        (
            "gradient",
            vec![
                "presence:u8",
                "stopCount:u16 when present",
                "stops:(position:u16,semanticColorTag:u8,tag-payload)[] when present",
            ],
        ),
        (
            "shadow",
            vec![
                "presence:u8",
                "offsetX:i32 when present",
                "offsetY:i32 when present",
                "blurRadius:u32 when present",
                "spread:u32 when present",
                "semanticColorTag:u8 when present",
                "tag-payload when present",
            ],
        ),
        ("text", vec!["length:u32", "bytes:utf8"]),
        ("bytes", vec!["length:u32", "bytes:u8[]"]),
        ("enum", vec!["length:u32", "bytes:utf8"]),
    ] {
        assert_eq!(string_array(&initial_value_order_object[name], "initial value fields"), fields);
    }
    let ordering = binary_object.get("ordering").expect("ordering");
    exact_keys(ordering, &["entries", "ranges"], "ordering");
    let ordering_object = object(ordering, "ordering");
    assert_eq!(string_field(ordering_object, "entries"), "ascending id");
    assert_eq!(string_field(ordering_object, "ranges"), "ascending start then end");
    let frontend = root.get("frontend").expect("frontend manifest");
    exact_keys(
        frontend,
        &["declarationSource", "integerEncoding", "numericEncoding"],
        "frontend manifest",
    );
    let frontend_object = object(frontend, "frontend manifest");
    assert_eq!(string_field(frontend_object, "declarationSource"), "rust-registry");
    assert_eq!(string_field(frontend_object, "integerEncoding"), "canonical-decimal-string");
    assert_eq!(string_field(frontend_object, "numericEncoding"), "discriminated-raw-values");
    let semantics = root.get("numericSemantics").expect("numeric semantics");
    exact_keys(semantics, &["fixed-point", "fraction"], "numeric semantics");
    let semantics_object = object(semantics, "numeric semantics");
    assert_eq!(
        string_field(semantics_object, "fixed-point"),
        "value = raw / 10^scale; raw remains signed i64"
    );
    assert_eq!(
        string_field(semantics_object, "fraction"),
        "value = numerator / denominator; denominator must be positive u64"
    );

    let vectors = root["vectors"].as_array().expect("manifest vectors");
    assert_eq!(vectors.len(), 1);
    let vector = &vectors[0];
    exact_keys(
        vector,
        &[
            "canonicalBytesHex",
            "canonicalBytesSha256",
            "frontendMetadataSha256",
            "frontendMetadataUtf8Hex",
            "id",
            "revision",
        ],
        "StyleIR registry vector",
    );
    let vector_object = object(vector, "StyleIR registry vector");
    assert_eq!(string_field(vector_object, "id"), "all-value-kinds");
    assert_eq!(string_field(vector_object, "revision"), "0.5");
    let binary_bytes = decode_hex(string_field(vector_object, "canonicalBytesHex"));
    let frontend_bytes = decode_hex(string_field(vector_object, "frontendMetadataUtf8Hex"));
    assert_eq!(hex(&binary_bytes), string_field(vector_object, "canonicalBytesHex"));
    assert_eq!(hex(&frontend_bytes), string_field(vector_object, "frontendMetadataUtf8Hex"));
    assert_eq!(sha256_hex(&binary_bytes), string_field(vector_object, "canonicalBytesSha256"));
    assert_eq!(sha256_hex(&frontend_bytes), string_field(vector_object, "frontendMetadataSha256"));
    assert_eq!(binary_bytes, registry.canonical_bytes().expect("golden bytes"));
    assert_eq!(frontend_bytes, metadata.as_bytes());
    assert_eq!(StyleRegistry::from_bytes(&binary_bytes).expect("golden decode"), registry);
}

#[test]
fn terminal_palette_extension_defaults_round_trip_without_text_overloads() {
    let start = STYLE_PROPERTY_ID_EXTENSION_MIN;
    let entries = [StyleSemanticColor::Ansi16(12), StyleSemanticColor::Ansi256(255)]
        .into_iter()
        .zip(start..)
        .map(|(color, id)| {
            StyleRegistryEntry::new(
                StylePropertyId::new(id).expect("id"),
                "plugin.colors",
                format!("color-{id}"),
                StyleValueType::SemanticColor,
                StyleValue::SemanticColor(color),
                StyleInheritance::Inherited,
                StyleFallbackCategory::Cell,
            )
            .expect("entry")
        })
        .collect::<Vec<_>>();
    let ranges = [StyleExtensionRange::new("plugin.colors", start, start + 1).expect("range")];
    let registry =
        StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, entries.clone(), ranges.clone())
            .expect("registry");
    let bytes = registry.canonical_bytes().expect("bytes");
    for entry in registry.entries() {
        assert_eq!(
            validation::value_size(entry.initial_value(), entry.value_type()).expect("size"),
            2
        );
    }
    assert_eq!(StyleRegistry::from_bytes(&bytes).expect("decode"), registry);
    assert!(
        registry.frontend_metadata().expect("metadata").contains("kind: \"ansi16\", index: 12")
    );
    assert!(StyleRegistry::new(sytui_protocol::Revision::new(0, 3), entries, ranges).is_err());
    let mut mislabeled = bytes;
    mislabeled[6..8].copy_from_slice(&3_u16.to_le_bytes());
    assert!(StyleRegistry::from_bytes(&mislabeled).is_err());
    for text in ["red", "ansi256:12", "ANSI256:12", "ansi256:00012"] {
        assert!(StyleValueType::SemanticColor.validate_value(&StyleValue::text(text)).is_err());
    }
    assert!(
        StyleValueType::SemanticColor
            .validate_value(&StyleValue::SemanticColor(StyleSemanticColor::Ansi16(16)))
            .is_err()
    );
}

#[test]
fn historical_registry_revisions_keep_their_original_encoding() {
    for minor in 0..=3 {
        let registry = StyleRegistry::new(
            sytui_protocol::Revision::new(0, minor),
            [core_entry(
                1,
                "color",
                StyleValueType::SemanticColor,
                StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            )],
            [],
        )
        .expect("historical registry");
        let bytes = registry.canonical_bytes().expect("historical bytes");
        assert_eq!(&bytes[4..8], &[0, 0, u8::try_from(minor).expect("minor"), 0]);
        assert_eq!(StyleRegistry::from_bytes(&bytes).expect("historical decode"), registry);
    }
    let current = golden_registry();
    let historical = StyleRegistry::new(
        sytui_protocol::Revision::new(0, 3),
        current
            .entries()
            .iter()
            .filter(|entry| {
                !matches!(entry.value_type(), StyleValueType::Gradient | StyleValueType::Shadow)
            })
            .cloned(),
        current.extension_ranges().iter().cloned(),
    )
    .expect("historical all-value-kinds registry");
    let bytes = historical.canonical_bytes().expect("historical golden bytes");
    assert_eq!(
        sha256_hex(&bytes),
        "68b4c50b5198d71d4902b17ccf2a8c5ae48bd39deedd251ccc83c54234bdc922"
    );
    assert_eq!(StyleRegistry::from_bytes(&bytes).expect("historical golden decode"), historical);
}

#[test]
#[ignore = "artifact generator; run explicitly after a registry revision"]
fn regenerate_registry_artifacts() {
    let registry = golden_registry();
    let bytes = registry.canonical_bytes().expect("bytes");
    let metadata = registry.frontend_metadata().expect("metadata");
    let mut document = JsonParser::new(MANIFEST).parse().expect("manifest");
    let string = |value: String| JsonValue::String(value);
    let root = document.as_object_mut().expect("root");
    root.insert("revision".to_owned(), string(CURRENT_STYLE_REGISTRY_REVISION.to_string()));
    root.insert(
        "vectors".to_owned(),
        JsonValue::Array(vec![JsonValue::Object(
            [
                ("id".to_owned(), string("all-value-kinds".to_owned())),
                ("revision".to_owned(), string(CURRENT_STYLE_REGISTRY_REVISION.to_string())),
                ("canonicalBytesHex".to_owned(), string(hex(&bytes))),
                ("canonicalBytesSha256".to_owned(), string(sha256_hex(&bytes))),
                ("frontendMetadataUtf8Hex".to_owned(), string(hex(metadata.as_bytes()))),
                ("frontendMetadataSha256".to_owned(), string(sha256_hex(metadata.as_bytes()))),
            ]
            .into_iter()
            .collect(),
        )]),
    );
    let digest = sha256_hex(canonical_json(&without_manifest_digest(&document)).as_bytes());
    document
        .as_object_mut()
        .expect("root")
        .insert("manifestDigest".to_owned(), string(digest.clone()));
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::write(
        root.join("spec/sytui/styleir-registry.json"),
        format!("{}\n", canonical_json(&document)),
    )
    .expect("manifest write");
    let constants = root.join("crates/sytui-engine/src/style_registry/catalog.rs");
    let source = std::fs::read_to_string(&constants).expect("constants");
    std::fs::write(constants, source.replace(STYLE_REGISTRY_MANIFEST_DIGEST, &digest))
        .expect("digest write");
}

#[test]
fn revision_four_registry_and_frontend_artifacts_remain_byte_identical() {
    let historical =
        JsonParser::new(include_str!("../../../../../spec/sytui/styleir-registry-0.4.json"))
            .parse()
            .expect("historical manifest");
    let root = object(&historical, "historical registry");
    assert_eq!(
        string_field(root, "manifestDigest"),
        "de6d4cf8c2c0ca3ba1aaac1862becf7e7f709180e2f0452fb764d5c9b0ec2d4e"
    );
    assert_eq!(
        sha256_hex(canonical_json(&without_manifest_digest(&historical)).as_bytes()),
        string_field(root, "manifestDigest")
    );
    let vectors = root["vectors"].as_array().expect("vectors");
    assert_eq!(vectors.len(), 1);
    for value in vectors {
        let vector = object(value, "vector");
        let bytes = decode_hex(string_field(vector, "canonicalBytesHex"));
        let registry = StyleRegistry::from_bytes(&bytes).expect("old decode");
        assert_eq!(registry.canonical_bytes().expect("old encode"), bytes);
        assert_eq!(
            registry.frontend_metadata().expect("old frontend").as_bytes(),
            decode_hex(string_field(vector, "frontendMetadataUtf8Hex"))
        );
    }
}
