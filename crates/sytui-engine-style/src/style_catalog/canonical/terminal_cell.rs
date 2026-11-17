use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_bool, push_enum, push_integer,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Native cell policy.
    for (name, initial) in [
        ("cell-width", 1),
        ("cell-height", 1),
        ("cell-min-width", 0),
        ("cell-max-width", crate::style_ir::MAX_STYLE_DIMENSION),
        ("cell-min-height", 0),
        ("cell-max-height", crate::style_ir::MAX_STYLE_DIMENSION),
    ] {
        push_integer(
            builder,
            name,
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::LayoutText,
            0,
            i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            StyleValue::Integer(i64::from(initial)),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    push_enum(
        builder,
        "glyph-profile",
        StylePropertyFamily::TerminalCell,
        StyleInvalidation::LayoutTextPaint,
        &["ascii", "unicode"],
        "unicode",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "selectable",
        StylePropertyFamily::TerminalCell,
        StyleInvalidation::SemanticsHitTest,
        true,
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "unicode-width",
        StylePropertyFamily::TerminalCell,
        StyleInvalidation::LayoutText,
        &["ambiguous-wide", "narrow"],
        "narrow",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
}
