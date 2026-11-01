use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleSemanticColor, StyleSupport, StyleValue, StyleValueType, push_entry,
    push_fixed_point, push_semantic_color, unsupported_text,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    push_semantic_color(
        builder,
        "color",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        StyleSemanticColor::TerminalDefault,
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
    push_semantic_color(
        builder,
        "background-color",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        StyleSemanticColor::Token(String::from("canvas")),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_entry(
        builder,
        "background-gradient",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        StyleValueType::Gradient,
        StyleValue::Gradient(None),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::CompositedMedia,
        StyleSupport::Accepted,
    );
    push_fixed_point(
        builder,
        "opacity",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        3,
        0,
        1_000,
        StyleValue::fixed_point(1_000, 3),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::CompositedMedia,
    );
    push_entry(
        builder,
        "box-shadow",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        StyleValueType::Shadow,
        StyleValue::Shadow(None),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::CompositedMedia,
        StyleSupport::Accepted,
    );
    unsupported_text(
        builder,
        "transform",
        StylePropertyFamily::Paint,
        "none",
        "transform values are PaintIR-only until a typed StyleIR transform field exists",
    );
}
