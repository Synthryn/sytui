use super::super::{
    CatalogBuilder, LayoutLength, PaintColor, StyleFallbackCategory, StyleInheritance,
    StyleInvalidation, StylePropertyFamily, StyleValue, push_bool, push_color, push_length,
    push_text, unsupported_enum, unsupported_integer, unsupported_text,
};

const TRANSITION_UNSUPPORTED: &str =
    "transition declarations require a typed runtime timeline not present in the current StyleIR";
const KEYFRAME_UNSUPPORTED: &str =
    "keyframe playback requires a typed runtime timeline not present in the current StyleIR";
const EASINGS: &[&str] =
    &["ease", "ease-in", "ease-in-out", "ease-out", "linear", "step-end", "step-start"];

pub(super) fn add(builder: &mut CatalogBuilder) {
    add_declaration_rows(builder);
    add_playback_rows(builder);
}

fn add_declaration_rows(builder: &mut CatalogBuilder) {
    unsupported_text(
        builder,
        "transition-property",
        StylePropertyFamily::Motion,
        "none",
        TRANSITION_UNSUPPORTED,
    );
    for name in ["transition-duration", "transition-delay"] {
        unsupported_integer(builder, name, StylePropertyFamily::Motion, 0, TRANSITION_UNSUPPORTED);
    }
    unsupported_enum(
        builder,
        "transition-timing-function",
        StylePropertyFamily::Motion,
        EASINGS,
        "ease",
        TRANSITION_UNSUPPORTED,
    );
    unsupported_text(
        builder,
        "animation-name",
        StylePropertyFamily::Motion,
        "none",
        KEYFRAME_UNSUPPORTED,
    );
    for name in ["animation-duration", "animation-delay"] {
        unsupported_integer(builder, name, StylePropertyFamily::Motion, 0, KEYFRAME_UNSUPPORTED);
    }
}

fn add_playback_rows(builder: &mut CatalogBuilder) {
    unsupported_enum(
        builder,
        "animation-timing-function",
        StylePropertyFamily::Motion,
        EASINGS,
        "ease",
        KEYFRAME_UNSUPPORTED,
    );
    unsupported_integer(
        builder,
        "animation-iteration-count",
        StylePropertyFamily::Motion,
        1,
        KEYFRAME_UNSUPPORTED,
    );
    unsupported_enum(
        builder,
        "animation-direction",
        StylePropertyFamily::Motion,
        &["alternate", "alternate-reverse", "normal", "reverse"],
        "normal",
        KEYFRAME_UNSUPPORTED,
    );
    unsupported_enum(
        builder,
        "animation-fill-mode",
        StylePropertyFamily::Motion,
        &["backwards", "both", "forwards", "none"],
        "none",
        KEYFRAME_UNSUPPORTED,
    );
    unsupported_enum(
        builder,
        "animation-play-state",
        StylePropertyFamily::Motion,
        &["paused", "running"],
        "running",
        KEYFRAME_UNSUPPORTED,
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
