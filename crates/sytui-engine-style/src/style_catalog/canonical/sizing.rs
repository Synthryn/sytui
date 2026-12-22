use super::super::{
    CatalogBuilder, LayoutLength, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_enum, push_fraction, push_length, unsupported_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    for name in [
        "width",
        "height",
        "min-width",
        "max-width",
        "min-height",
        "max-height",
        "inline-size",
        "block-size",
        "min-inline-size",
        "max-inline-size",
        "min-block-size",
        "max-block-size",
    ] {
        push_length(
            builder,
            name,
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    push_fraction(builder, "aspect-ratio", StylePropertyFamily::Sizing, StyleValue::fraction(1, 1));
    push_enum(
        builder,
        "box-sizing",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        &["border-box", "content-box"],
        "border-box",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    unsupported_enum(
        builder,
        "display",
        StylePropertyFamily::Sizing,
        &["block", "flex", "grid"],
        "block",
        "display has no retained terminal-cell layout field",
    );
}
