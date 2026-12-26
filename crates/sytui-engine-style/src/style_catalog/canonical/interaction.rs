use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, push_bool, push_enum,
};

/// The CSS pointer shapes.
const CURSORS: &[&str] = &[
    "alias",
    "all-scroll",
    "auto",
    "cell",
    "col-resize",
    "context-menu",
    "copy",
    "crosshair",
    "default",
    "e-resize",
    "ew-resize",
    "grab",
    "grabbing",
    "help",
    "move",
    "n-resize",
    "ne-resize",
    "nesw-resize",
    "no-drop",
    "none",
    "not-allowed",
    "ns-resize",
    "nw-resize",
    "nwse-resize",
    "pointer",
    "progress",
    "row-resize",
    "s-resize",
    "se-resize",
    "sw-resize",
    "text",
    "vertical-text",
    "w-resize",
    "wait",
    "zoom-in",
    "zoom-out",
];

/// The pointer shape, registered on its own so its row keeps its place in the ID lock.
pub(super) fn add_cursor(builder: &mut CatalogBuilder) {
    push_enum(
        builder,
        "cursor",
        StylePropertyFamily::Cursor,
        StyleInvalidation::SemanticsHitTest,
        CURSORS,
        "auto",
        StyleInheritance::Inherited,
        StyleFallbackCategory::Cell,
    );
}

pub(super) fn add(builder: &mut CatalogBuilder) {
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
