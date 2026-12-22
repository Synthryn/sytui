use alloc::{collections::BTreeMap, string::String};

use super::*;
use crate::mutation::PropertyValue;

fn text(value: &str) -> crate::BoundedText {
    crate::BoundedText::try_from_str(value, crate::MAX_TEXT_BYTES).expect("text")
}

fn property_map(entries: &[(&str, PropertyValue)]) -> BTreeMap<String, PropertyValue> {
    entries.iter().map(|(name, value)| (String::from(*name), value.clone())).collect()
}

#[test]
fn role_vocabulary_round_trips() {
    for role in SemanticRole::ALL {
        assert_eq!(SemanticRole::parse(role.as_str()), Some(role));
        assert_eq!(role.policy().role(), role);
    }
}

#[test]
fn semantic_properties_preserve_alias_and_boolean_precedence() {
    let properties = property_map(&[
        ("semanticRole", PropertyValue::Text(text("not-a-role"))),
        ("role", PropertyValue::Text(text("button"))),
        ("semanticChecked", PropertyValue::Bool(false)),
        ("semanticSensitive", PropertyValue::Bool(true)),
    ]);

    assert_eq!(
        semantic_property_text(&properties, &["semanticRole", "role"]),
        Some(String::from("not-a-role"))
    );
    assert!(!semantic_property_bool(&properties, "semanticChecked"));
    assert_eq!(semantic_property_optional_bool(&properties, "semanticChecked"), Some(false));
    assert!(semantic_property_bool(&properties, "semanticSensitive"));
    assert_eq!(semantic_property_optional_bool(&properties, "missing"), None);

    let absent = BTreeMap::new();
    assert_eq!(semantic_property_text(&absent, &["semanticRole", "role"]), None);
    assert!(!semantic_property_bool(&absent, "semanticSensitive"));
}

#[test]
fn a_non_text_primary_falls_through_to_the_alias_but_malformed_text_does_not() {
    let names = ["semanticRole", "role"];
    let properties = property_map(&[
        ("semanticRole", PropertyValue::Bool(true)),
        ("role", PropertyValue::Text(text("button"))),
    ]);
    assert_eq!(semantic_property_text(&properties, &names), Some(String::from("button")));

    let properties = property_map(&[
        ("semanticRole", PropertyValue::Text(text("malformed"))),
        ("role", PropertyValue::Text(text("button"))),
    ]);
    assert_eq!(semantic_property_text(&properties, &names), Some(String::from("malformed")));
}
