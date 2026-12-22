use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    for name in ["overflow", "overflow-x", "overflow-y"] {
        push_enum(
            builder,
            name,
            StylePropertyFamily::Overflow,
            StyleInvalidation::LayoutPaint,
            &["clip", "hidden", "scroll", "visible"],
            "visible",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
}
