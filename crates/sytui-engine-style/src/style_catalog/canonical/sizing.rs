use super::super::{
    CatalogBuilder, LayoutLength, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_enum, push_length, unsupported_enum,
    unsupported_fraction,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    add_leading_rows(builder);
    add_trailing_rows(builder);
}

fn add_leading_rows(builder: &mut CatalogBuilder) {
    // Sizing.
    push_length(
        builder,
        "width",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "height",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "min-width",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "max-width",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "min-height",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "max-height",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "inline-size",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}

fn add_trailing_rows(builder: &mut CatalogBuilder) {
    push_length(
        builder,
        "block-size",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "min-inline-size",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "max-inline-size",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "min-block-size",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "max-block-size",
        StylePropertyFamily::Sizing,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    unsupported_fraction(
        builder,
        "aspect-ratio",
        StylePropertyFamily::Sizing,
        StyleValue::fraction(1, 1),
        "aspect-ratio is optional/auto until a canonical unset value is available",
    );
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
