use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_enum, push_integer, push_text,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Viewport and container observations remain bounded integer inputs;
    // S09 owns parsing breakpoint syntax and query dependency indexes.
    for name in ["viewport-width", "viewport-height"] {
        push_integer(
            builder,
            name,
            StylePropertyFamily::Responsive,
            StyleInvalidation::LayoutTextPaint,
            0,
            i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    for name in [
        "viewport-min-width",
        "viewport-max-width",
        "viewport-min-height",
        "viewport-max-height",
        "container-width",
        "container-height",
        "container-min-width",
        "container-max-width",
        "container-min-height",
        "container-max-height",
    ] {
        push_integer(
            builder,
            name,
            StylePropertyFamily::Responsive,
            StyleInvalidation::LayoutTextPaint,
            0,
            i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    push_text(
        builder,
        "container-name",
        StylePropertyFamily::Responsive,
        StyleInvalidation::LayoutTextPaint,
        64,
        "nearest",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "container-type",
        StylePropertyFamily::Responsive,
        StyleInvalidation::LayoutTextPaint,
        &["inline-size", "normal", "size"],
        "normal",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}
