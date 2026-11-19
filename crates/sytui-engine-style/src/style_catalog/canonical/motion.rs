use super::super::{
    CatalogBuilder, LayoutLength, PaintColor, StyleFallbackCategory, StyleInheritance,
    StyleInvalidation, StylePropertyFamily, StyleValue, push_bool, push_color, push_length,
    push_text, unsupported_enum, unsupported_integer, unsupported_text,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    add_declaration_rows(builder);
    add_playback_rows(builder);
}

fn add_declaration_rows(builder: &mut CatalogBuilder) {
    // Motion contracts are bounded declarations.  S09 owns interpolation
    // and clock policy; this catalog only admits their typed inputs.
    unsupported_text(
        builder,
        "transition-property",
        StylePropertyFamily::Motion,
        "none",
        "transition declarations require a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_integer(
        builder,
        "transition-duration",
        StylePropertyFamily::Motion,
        0,
        "transition declarations require a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_integer(
        builder,
        "transition-delay",
        StylePropertyFamily::Motion,
        0,
        "transition declarations require a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_enum(
        builder,
        "transition-timing-function",
        StylePropertyFamily::Motion,
        &["ease", "ease-in", "ease-in-out", "ease-out", "linear", "step-end", "step-start"],
        "ease",
        "transition declarations require a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_text(
        builder,
        "animation-name",
        StylePropertyFamily::Motion,
        "none",
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_integer(
        builder,
        "animation-duration",
        StylePropertyFamily::Motion,
        0,
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_integer(
        builder,
        "animation-delay",
        StylePropertyFamily::Motion,
        0,
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
}

fn add_playback_rows(builder: &mut CatalogBuilder) {
    unsupported_enum(
        builder,
        "animation-timing-function",
        StylePropertyFamily::Motion,
        &["ease", "ease-in", "ease-in-out", "ease-out", "linear", "step-end", "step-start"],
        "ease",
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_integer(
        builder,
        "animation-iteration-count",
        StylePropertyFamily::Motion,
        1,
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_enum(
        builder,
        "animation-direction",
        StylePropertyFamily::Motion,
        &["alternate", "alternate-reverse", "normal", "reverse"],
        "normal",
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_enum(
        builder,
        "animation-fill-mode",
        StylePropertyFamily::Motion,
        &["backwards", "both", "forwards", "none"],
        "none",
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    unsupported_enum(
        builder,
        "animation-play-state",
        StylePropertyFamily::Motion,
        &["paused", "running"],
        "running",
        "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
    );
    push_bool(
        builder,
        "reduced-motion",
        StylePropertyFamily::Motion,
        StyleInvalidation::Paint,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_text(
        builder,
        "data-state",
        StylePropertyFamily::Interaction,
        StyleInvalidation::LayoutTextPaint,
        128,
        "none",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_length(
        builder,
        "outline-width",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        StyleValue::Length(LayoutLength::Fixed(0)),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::EnhancedCell,
    );
    push_color(
        builder,
        "outline-color",
        StylePropertyFamily::Paint,
        StyleInvalidation::Paint,
        PaintColor::rgba(255, 255, 0, 255),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::EnhancedCell,
    );
}
