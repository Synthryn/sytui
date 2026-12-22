use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_bool, push_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    push_enum(
        builder,
        "color-depth",
        StylePropertyFamily::Capability,
        StyleInvalidation::Paint,
        &["ansi16", "ansi256", "monochrome", "truecolor"],
        "truecolor",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "mouse",
        StylePropertyFamily::Capability,
        StyleInvalidation::SemanticsHitTest,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "graphics",
        StylePropertyFamily::Capability,
        StyleInvalidation::Paint,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "pixel-geometry",
        StylePropertyFamily::Capability,
        StyleInvalidation::LayoutPaint,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "synchronized-output",
        StylePropertyFamily::Capability,
        StyleInvalidation::Paint,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "render-tier",
        StylePropertyFamily::Capability,
        StyleInvalidation::Paint,
        &["cell", "enhanced-cell", "media", "composited-media", "interactive-graphics"],
        "cell",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}
