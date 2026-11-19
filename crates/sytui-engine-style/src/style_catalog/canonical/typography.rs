use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_enum, push_fixed_point, push_integer,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    add_font_rows(builder);
    add_text_rows(builder);
}

fn add_font_rows(builder: &mut CatalogBuilder) {
    // Authored typography: weight is the CSS 100-900 scale and size is an
    // integral multiple of the terminal cell. Cells degrade weight >= 600 to
    // bold, italic to SGR italic, and render family and size at 1x.
    push_integer(
        builder,
        "font-weight",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutTextPaint,
        100,
        900,
        StyleValue::Integer(400),
        StyleInheritance::Inherited,
        StyleFallbackCategory::EnhancedCell,
    );
    push_enum(
        builder,
        "font-style",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutTextPaint,
        &["italic", "normal"],
        "normal",
        StyleInheritance::Inherited,
        StyleFallbackCategory::EnhancedCell,
    );
    push_fixed_point(
        builder,
        "line-height",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        2,
        1,
        100_000,
        StyleValue::fixed_point(100, 2),
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "letter-spacing",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        -i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
        i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
        StyleValue::Integer(0),
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "text-align",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["center", "end", "start"],
        "start",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
}

fn add_text_rows(builder: &mut CatalogBuilder) {
    push_enum(
        builder,
        "text-wrap",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["nowrap", "wrap"],
        "wrap",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "white-space",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["normal", "nowrap", "pre", "pre-wrap"],
        "normal",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "text-overflow",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutTextPaint,
        &["clip", "ellipsis"],
        "clip",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "text-transform",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["lowercase", "none", "uppercase"],
        "none",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "text-decoration",
        StylePropertyFamily::Typography,
        StyleInvalidation::Paint,
        &["none", "underline"],
        "none",
        StyleInheritance::Inherited,
        StyleFallbackCategory::EnhancedCell,
    );
    push_enum(
        builder,
        "vertical-align",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["baseline", "bottom", "middle", "top"],
        "baseline",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "tab-size",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        4,
        4,
        StyleValue::Integer(4),
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "word-break",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["break-all", "normal"],
        "normal",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "overflow-wrap",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutText,
        &["anywhere", "normal"],
        "normal",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
}
