use super::super::{
    CatalogBuilder, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_integer, push_text, unsupported_enum,
    unsupported_integer, unsupported_text,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    add_document_rows(builder);
    add_browser_rows(builder);
}

fn add_document_rows(builder: &mut CatalogBuilder) {
    // Browser/document semantics are represented, but never silently
    // approximated. They remain useful to diagnostics and compiler tools.
    unsupported_enum(
        builder,
        "float",
        StylePropertyFamily::Flow,
        &["inline-end", "inline-start", "left", "none", "right"],
        "none",
        "HTML document float layout is not a terminal flow model",
    );
    unsupported_enum(
        builder,
        "clear",
        StylePropertyFamily::Flow,
        &["both", "inline-end", "inline-start", "left", "none", "right"],
        "none",
        "HTML document clear rules are not a terminal flow model",
    );
    unsupported_text(
        builder,
        "shape-outside",
        StylePropertyFamily::Flow,
        "none",
        "CSS shape-outside depends on browser float geometry",
    );
    unsupported_text(
        builder,
        "columns",
        StylePropertyFamily::Flow,
        "auto",
        "CSS multi-column document layout is unsupported",
    );
    unsupported_integer(
        builder,
        "column-count",
        StylePropertyFamily::Flow,
        1,
        "CSS multi-column document layout is unsupported",
    );
    unsupported_enum(
        builder,
        "column-fill",
        StylePropertyFamily::Flow,
        &["auto", "balance"],
        "balance",
        "CSS multi-column document layout is unsupported",
    );
    for name in [
        "break-before",
        "break-after",
        "break-inside",
        "page-break-before",
        "page-break-after",
        "page-break-inside",
    ] {
        unsupported_enum(
            builder,
            name,
            StylePropertyFamily::Flow,
            &["auto", "avoid", "always"],
            "auto",
            "CSS pagination and fragmentation are unsupported",
        );
    }
    // Catalog IDs 122 and 125 stay in place: authored typography is accepted
    // here between the still-unsupported browser font rows.
    push_text(
        builder,
        "font-family",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutTextPaint,
        128,
        "sans",
        StyleInheritance::Inherited,
        StyleFallbackCategory::EnhancedCell,
    );
}

fn add_browser_rows(builder: &mut CatalogBuilder) {
    for name in ["font-feature-settings", "font-variant"] {
        unsupported_text(
            builder,
            name,
            StylePropertyFamily::Typography,
            "terminal",
            "arbitrary browser font selection is not portable terminal text",
        );
    }
    push_integer(
        builder,
        "font-size",
        StylePropertyFamily::Typography,
        StyleInvalidation::LayoutTextPaint,
        1,
        9,
        StyleValue::Integer(1),
        StyleInheritance::Inherited,
        StyleFallbackCategory::EnhancedCell,
    );
    unsupported_enum(
        builder,
        "hyphens",
        StylePropertyFamily::Typography,
        &["auto", "manual", "none"],
        "none",
        "browser hyphenation requires a document language and shaping engine",
    );
    for name in ["content", "quotes", "counter-reset", "counter-increment"] {
        unsupported_text(
            builder,
            name,
            StylePropertyFamily::Typography,
            "none",
            "browser generated content and counters are unsupported",
        );
    }
    unsupported_enum(
        builder,
        "scroll-behavior",
        StylePropertyFamily::Overflow,
        &["auto", "smooth"],
        "auto",
        "browser document scroll animation is not a StyleIR primitive",
    );
    unsupported_text(
        builder,
        "scroll-snap-type",
        StylePropertyFamily::Overflow,
        "none",
        "browser scroll snapping is unsupported",
    );
    unsupported_enum(
        builder,
        "overscroll-behavior",
        StylePropertyFamily::Overflow,
        &["auto", "contain", "none"],
        "auto",
        "browser overscroll chaining is unsupported",
    );
    unsupported_enum(
        builder,
        "appearance",
        StylePropertyFamily::TerminalCell,
        &["auto", "none"],
        "auto",
        "browser form-control appearance is unsupported",
    );
    unsupported_enum(
        builder,
        "user-select",
        StylePropertyFamily::TerminalCell,
        &["auto", "none", "text"],
        "auto",
        "browser selection policy is replaced by terminal selectable metadata",
    );
    unsupported_enum(
        builder,
        "cursor",
        StylePropertyFamily::Cursor,
        &["default", "move", "not-allowed", "pointer", "text"],
        "default",
        "browser pointer cursors have no portable terminal equivalent",
    );
}
