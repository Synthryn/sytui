use super::super::{
    CatalogBuilder, PaintColor, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_bool, push_color, push_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Native cursor/caret controls are deliberately not the browser
    // `cursor` property: these values describe terminal cursor output.
    for name in ["caret-shape", "cursor-shape"] {
        push_enum(
            builder,
            name,
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            &["bar", "block", "underline"],
            "block",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    for name in ["caret-visible", "caret-blink", "cursor-visible", "cursor-blink"] {
        push_bool(
            builder,
            name,
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            true,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
    push_color(
        builder,
        "caret-color",
        StylePropertyFamily::Cursor,
        StyleInvalidation::Paint,
        PaintColor::rgba(255, 255, 255, 255),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_color(
        builder,
        "cursor-color",
        StylePropertyFamily::Cursor,
        StyleInvalidation::Paint,
        PaintColor::rgba(255, 255, 255, 255),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}
