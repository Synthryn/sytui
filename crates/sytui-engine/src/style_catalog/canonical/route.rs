use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_bool, push_enum,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    // Route values describe observed transport/intermediary state.  They
    // are not terminal identity hints and never carry protocol strings.
    push_enum(
        builder,
        "route",
        StylePropertyFamily::Route,
        StyleInvalidation::LayoutTextPaint,
        &["conpty", "local", "mosh", "nested", "ssh", "tmux", "zellij"],
        "local",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "remote",
        StylePropertyFamily::Route,
        StyleInvalidation::LayoutTextPaint,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "multiplexer",
        StylePropertyFamily::Route,
        StyleInvalidation::LayoutTextPaint,
        &["none", "tmux", "zellij"],
        "none",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "bandwidth",
        StylePropertyFamily::Route,
        StyleInvalidation::Paint,
        &["constrained", "normal"],
        "normal",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_bool(
        builder,
        "passthrough",
        StylePropertyFamily::Route,
        StyleInvalidation::Paint,
        false,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}
