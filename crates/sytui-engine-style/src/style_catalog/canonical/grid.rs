use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_enum, push_text, unsupported_text,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Grid tracks retain source syntax after a small bounded grammar check;
    // line and area placement remain explicit unsupported boundaries.
    for (name, initial) in [
        ("grid-template-columns", "none"),
        ("grid-template-rows", "none"),
        ("grid-auto-columns", "auto"),
        ("grid-auto-rows", "auto"),
    ] {
        push_text(
            builder,
            name,
            StylePropertyFamily::Grid,
            StyleInvalidation::Layout,
            4_096,
            initial,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    for name in [
        "grid-column",
        "grid-column-start",
        "grid-column-end",
        "grid-row",
        "grid-row-start",
        "grid-row-end",
        "grid-template-areas",
    ] {
        unsupported_text(
            builder,
            name,
            StylePropertyFamily::Grid,
            "auto",
            "grid line and area placement requires a bounded runtime grammar",
        );
    }
    push_enum(
        builder,
        "grid-auto-flow",
        StylePropertyFamily::Grid,
        StyleInvalidation::Layout,
        &["column", "column-dense", "row", "row-dense"],
        "row",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}
