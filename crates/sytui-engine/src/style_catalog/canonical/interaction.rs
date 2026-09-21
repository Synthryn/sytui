use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_bool, push_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Interaction state is data, not a backend selector.  State changes
    // close over every retained result that a matching style can change.
    push_bool(
        builder,
        "disabled",
        StylePropertyFamily::Interaction,
        StyleInvalidation::AllContext,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "focusable",
        StylePropertyFamily::Interaction,
        StyleInvalidation::SemanticsHitTest,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "pointer-events",
        StylePropertyFamily::Interaction,
        StyleInvalidation::SemanticsHitTest,
        &["auto", "none"],
        "auto",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    for name in [
        "hover",
        "focus",
        "focus-visible",
        "focus-within",
        "active",
        "selected",
        "checked",
        "expanded",
    ] {
        push_bool(
            builder,
            name,
            StylePropertyFamily::Interaction,
            StyleInvalidation::LayoutTextPaint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
}
