//! Typed reads of the semantic properties a node carries.

use alloc::{borrow::ToOwned, collections::BTreeMap, string::String};

use super::SemanticRole;
use crate::mutation::PropertyValue;

/// Return the first text-valued property among names in precedence order.
///
/// Non-text values do not block a later alias. Callers that parse the returned
/// text must keep the result as-is: a malformed primary text value takes
/// precedence over a valid alias.
#[must_use]
pub fn semantic_property_text(
    properties: &BTreeMap<String, PropertyValue>,
    names: &[&str],
) -> Option<String> {
    names.iter().find_map(|name| match properties.get(*name) {
        Some(PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    })
}

/// Return whether a property is explicitly set to `true`.
#[must_use]
pub fn semantic_property_bool(properties: &BTreeMap<String, PropertyValue>, name: &str) -> bool {
    matches!(properties.get(name), Some(PropertyValue::Bool(true)))
}

/// Return a typed boolean property, preserving an explicit `false`.
#[must_use]
pub fn semantic_property_optional_bool(
    properties: &BTreeMap<String, PropertyValue>,
    name: &str,
) -> Option<bool> {
    match properties.get(name) {
        Some(PropertyValue::Bool(value)) => Some(*value),
        _ => None,
    }
}

/// Parse the first text-valued semantic role from primary and alias names.
///
/// Text precedence is resolved before parsing. Therefore a malformed primary
/// text value returns `None` instead of falling through to a valid alias;
/// non-text primary values still allow the alias to be considered.
#[must_use]
pub fn semantic_role(properties: &BTreeMap<String, PropertyValue>) -> Option<SemanticRole> {
    semantic_property_text(properties, &["semanticRole", "role"])
        .as_deref()
        .and_then(SemanticRole::parse)
}
