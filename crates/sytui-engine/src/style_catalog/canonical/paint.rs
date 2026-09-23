use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleSemanticColor, StyleValue, push_fixed_point, push_semantic_color,
    unsupported_text,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Cross-backend visual paint intents.  Backend escape sequences are
    // deliberately not values here; rich paint lowering owns its typed
    // StyleIR/PaintIR representation in later phases.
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
    unsupported_text(
        builder,
        "background-gradient",
        StylePropertyFamily::Paint,
        "none",
        "linear-gradient syntax has no bounded typed PaintIR representation in the current StyleIR",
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
    unsupported_text(
        builder,
        "box-shadow",
        StylePropertyFamily::Paint,
        "none",
        "shadow values require a typed StyleIR shadow parser not present in the current runtime",
    );
    unsupported_text(
        builder,
        "transform",
        StylePropertyFamily::Paint,
        "none",
        "transform values are PaintIR-only until a typed StyleIR transform field exists",
    );
}
