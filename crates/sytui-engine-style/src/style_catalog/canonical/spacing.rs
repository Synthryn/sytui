use super::super::{
    CatalogBuilder, LayoutLength, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_length,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Box spacing.
    for name in [
        "margin",
        "margin-top",
        "margin-right",
        "margin-bottom",
        "margin-left",
        "margin-inline",
        "margin-block",
        "padding",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "padding-inline",
        "padding-block",
        "gap",
        "row-gap",
        "column-gap",
    ] {
        push_length(
            builder,
            name,
            StylePropertyFamily::Spacing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Fixed(0)),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
}
