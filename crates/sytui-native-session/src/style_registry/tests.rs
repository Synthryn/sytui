use super::lifecycle::append_registration;
use super::model::ParsedRegistration;
use sytui_engine::{STYLE_PROPERTY_ID_EXTENSION_MIN, StyleExtensionRange};

fn registration(namespace: Option<&str>, ranges: Vec<StyleExtensionRange>) -> ParsedRegistration {
    ParsedRegistration {
        namespace: namespace.map(String::from),
        revision: None,
        extension_revision: None,
        ranges,
        properties: Vec::new(),
        utilities: Vec::new(),
        variants: Vec::new(),
    }
}

fn range(offset: u32) -> StyleExtensionRange {
    let start = STYLE_PROPERTY_ID_EXTENSION_MIN + offset;
    StyleExtensionRange::new("charts", start, start + 3).expect("valid extension range")
}

#[test]
fn appending_registrations_preserves_range_order_and_namespace() {
    let first_range = range(0);
    let second_range = range(10);
    let first = append_registration(None, registration(Some("charts"), vec![first_range.clone()]))
        .expect("first registration");
    let combined =
        append_registration(Some(&first), registration(None, vec![second_range.clone()]))
            .expect("second registration");

    assert_eq!(combined.namespace, "charts");
    assert_eq!(combined.ranges, vec![first_range, second_range]);
}

#[test]
fn appending_registration_rejects_a_namespace_change() {
    let first = append_registration(None, registration(Some("charts"), Vec::new()))
        .expect("first registration");

    assert!(append_registration(Some(&first), registration(Some("other"), Vec::new())).is_err());
}
