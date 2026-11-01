use super::super::{
    CatalogBuilder, LayoutLength, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleSemanticColor, StyleValue, push_enum, push_integer, push_length,
    push_semantic_color,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Borders are kept separate from general paint so their widths remain
    // available to the layout and cell lowerers.
    for name in [
        "border-width",
        "border-top-width",
        "border-right-width",
        "border-bottom-width",
        "border-left-width",
    ] {
        push_length(
            builder,
            name,
            StylePropertyFamily::Border,
            StyleInvalidation::LayoutPaint,
            StyleValue::Length(LayoutLength::Fixed(0)),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    push_enum(
        builder,
        "border-style",
        StylePropertyFamily::Border,
        StyleInvalidation::Paint,
        &["double", "none", "rounded", "solid"],
        "none",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_semantic_color(
        builder,
        "border-color",
        StylePropertyFamily::Border,
        StyleInvalidation::Paint,
        StyleSemanticColor::TerminalDefault,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "border-radius",
        StylePropertyFamily::Border,
        StyleInvalidation::Paint,
        0,
        i64::from(crate::style_ir::MAX_STYLE_RADIUS),
        StyleValue::Integer(0),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::EnhancedCell,
    );
}
