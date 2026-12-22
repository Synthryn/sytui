use super::super::{
    CatalogBuilder, PaintColor, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_bool, push_color, push_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Terminal cursor output, unlike the unsupported browser `cursor` property.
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
    for name in ["caret-color", "cursor-color"] {
        push_color(
            builder,
            name,
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            PaintColor::rgba(255, 255, 255, 255),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
}
