//! Canonical catalog entries for flow, flex and grid properties.

use super::super::{
    CatalogBuilder, LayoutLength, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleValue, push_enum, push_integer, push_length, push_position_length,
};

pub(super) fn add(builder: &mut CatalogBuilder) {
    add_flow_rows(builder);
    add_flex_rows(builder);
    add_position_rows(builder);
}

fn add_flow_rows(builder: &mut CatalogBuilder) {
    // Flow and positioning.
    push_enum(
        builder,
        "direction",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["column", "row"],
        "column",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "flex-direction",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["column", "column-reverse", "row", "row-reverse"],
        "column",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "flex-wrap",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["nowrap", "wrap", "wrap-reverse"],
        "nowrap",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "flex-grow",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        0,
        i64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
        StyleValue::Integer(0),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "flex-shrink",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        0,
        i64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
        StyleValue::Integer(1),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}

fn add_flex_rows(builder: &mut CatalogBuilder) {
    push_length(
        builder,
        "flex-basis",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "order",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        -1_000_000,
        1_000_000,
        StyleValue::Integer(0),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_integer(
        builder,
        "z-index",
        StylePropertyFamily::Flow,
        StyleInvalidation::LayoutPaint,
        -i64::from(crate::style_ir::MAX_STYLE_Z_INDEX),
        i64::from(crate::style_ir::MAX_STYLE_Z_INDEX),
        StyleValue::Integer(0),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "justify-content",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["center", "end", "space-around", "space-between", "space-evenly", "start", "stretch"],
        "start",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "align-items",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["baseline", "center", "end", "start", "stretch"],
        "stretch",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "align-content",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &[
            "baseline",
            "center",
            "end",
            "space-around",
            "space-between",
            "space-evenly",
            "start",
            "stretch",
        ],
        "stretch",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
}

fn add_position_rows(builder: &mut CatalogBuilder) {
    push_enum(
        builder,
        "align-self",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["auto", "baseline", "center", "end", "start", "stretch"],
        "auto",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "place-content",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["center", "end", "space-around", "space-between", "space-evenly", "start", "stretch"],
        "start",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "place-items",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["center", "end", "start", "stretch"],
        "stretch",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "place-self",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["auto", "center", "end", "start", "stretch"],
        "auto",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_enum(
        builder,
        "position",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        &["absolute", "relative", "static"],
        "static",
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_position_length(
        builder,
        "inset",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_position_length(
        builder,
        "inset-inline",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    push_position_length(
        builder,
        "inset-block",
        StylePropertyFamily::Flow,
        StyleInvalidation::Layout,
        StyleValue::Length(LayoutLength::Auto),
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    );
    for name in ["top", "right", "bottom", "left"] {
        push_position_length(
            builder,
            name,
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
    }
}
