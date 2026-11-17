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
