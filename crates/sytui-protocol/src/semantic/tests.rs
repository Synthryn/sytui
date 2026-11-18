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
fn canonical_control_policies_are_distinct() {
    assert_eq!(SemanticRole::Checkbox.policy().primary_state(), Some(SemanticStateKey::Checked));
    assert_eq!(SemanticRole::Option.policy().primary_state(), Some(SemanticStateKey::Selected));
    assert_eq!(SemanticRole::Combobox.policy().expanded(), SemanticStateSupport::Required);
    assert_eq!(SemanticRole::Alert.policy().default_live(), SemanticLive::Assertive);
    assert_eq!(SemanticRole::Status.policy().default_live(), SemanticLive::Polite);
}

#[test]
fn widget_roles_carry_their_documented_state_policy() {
    for role in [
        SemanticRole::Slider,
        SemanticRole::Spinbutton,
        SemanticRole::Group,
        SemanticRole::Radiogroup,
        SemanticRole::Searchbox,
    ] {
        assert_eq!(role.policy().disabled(), SemanticStateSupport::Optional);
        assert_eq!(role.policy().checked(), SemanticStateSupport::Unsupported);
    }
    for role in [SemanticRole::Tooltip, SemanticRole::Meter] {
        assert_eq!(role.policy().disabled(), SemanticStateSupport::Unsupported);
    }
    assert_eq!(SemanticRole::Gridcell.policy().primary_state(), Some(SemanticStateKey::Selected));
    assert_eq!(SemanticRole::Gridcell.policy().selected(), SemanticStateSupport::Optional);
}

#[test]
fn accessibility_0_8_roles_and_fields_follow_aria() {
    for role in [SemanticRole::MenuItemCheckbox, SemanticRole::MenuItemRadio] {
        let policy = role.policy();
        assert_eq!(policy.primary_state(), Some(SemanticStateKey::Checked));
        assert_eq!(policy.checked(), SemanticStateSupport::Required);
        assert_eq!(policy.state(SemanticStateKey::PosInSet), SemanticStateSupport::Optional);
    }
    assert_eq!(SemanticRole::Link.policy().disabled(), SemanticStateSupport::Optional);
    assert_eq!(
        SemanticRole::AlertDialog.policy().state(SemanticStateKey::Modal),
        SemanticStateSupport::Optional
    );
    assert_eq!(
        SemanticRole::Navigation.policy().state(SemanticStateKey::Modal),
        SemanticStateSupport::Unsupported
    );
    assert_eq!(
        SemanticRole::Combobox.policy().state(SemanticStateKey::ActiveDescendant),
        SemanticStateSupport::Optional
    );
    assert_eq!(
        SemanticRole::ColumnHeader.policy().state(SemanticStateKey::Sort),
        SemanticStateSupport::Optional
    );
    assert_eq!(
        SemanticRole::Button.policy().state(SemanticStateKey::Sort),
        SemanticStateSupport::Unsupported
    );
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
    assert_eq!(semantic_role(&properties), None);
    assert!(!semantic_property_bool(&properties, "semanticChecked"));
    assert_eq!(semantic_property_optional_bool(&properties, "semanticChecked"), Some(false));
    assert!(semantic_property_bool(&properties, "semanticSensitive"));
    assert_eq!(semantic_property_optional_bool(&properties, "missing"), None);

    let absent = BTreeMap::new();
    assert_eq!(semantic_property_text(&absent, &["semanticRole", "role"]), None);
    assert_eq!(semantic_role(&absent), None);
    assert!(!semantic_property_bool(&absent, "semanticSensitive"));
}

#[test]
fn semantic_role_skips_non_text_primary_but_not_malformed_text() {
    let properties = property_map(&[
        ("semanticRole", PropertyValue::Bool(true)),
        ("role", PropertyValue::Text(text("button"))),
    ]);
    assert_eq!(semantic_role(&properties), Some(SemanticRole::Button));

    let properties = property_map(&[
        ("semanticRole", PropertyValue::Text(text("malformed"))),
        ("role", PropertyValue::Text(text("button"))),
    ]);
    assert_eq!(semantic_role(&properties), None);
}

#[test]
fn semantic_role_accepts_every_closed_role() {
    for role in SemanticRole::ALL {
        let properties =
            property_map(&[("semanticRole", PropertyValue::Text(text(role.as_str())))]);
        assert_eq!(semantic_role(&properties), Some(role));
    }
}
