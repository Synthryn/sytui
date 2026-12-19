//! Helpers that push typed and unsupported entries into the catalog builder.

use super::{
    CatalogBuilder, PaintColor, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePropertyFamily, StyleSemanticColor, StyleSupport, StyleValue, StyleValueType, push_entry,
};

pub(super) fn push_bool(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: bool,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::Boolean,
        StyleValue::Boolean(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
pub(super) fn push_integer(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    min: i64,
    max: i64,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::integer(min, max) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
pub(super) fn push_fixed_point(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    scale: u8,
    min_raw: i64,
    max_raw: i64,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::fixed_point(scale, min_raw, max_raw) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

pub(super) fn push_length(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::length(),
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

pub(super) fn push_position_length(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::position_length(),
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

pub(super) fn push_color(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: PaintColor,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::Color,
        StyleValue::Color(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

pub(super) fn push_semantic_color(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleSemanticColor,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::SemanticColor,
        StyleValue::SemanticColor(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
pub(super) fn push_enum(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    values: &[&str],
    initial: &str,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::enumeration(values.iter().copied()) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        StyleValue::enum_member(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
pub(super) fn push_text(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    max_bytes: usize,
    initial: &str,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::text(max_bytes) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        StyleValue::text(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

pub(super) fn unsupported_entry(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    value_type: StyleValueType,
    initial: StyleValue,
    reason: &str,
) {
    push_entry(
        builder,
        name,
        family,
        StyleInvalidation::None,
        value_type,
        initial,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Unsupported,
        StyleSupport::Unsupported(reason.to_owned()),
    );
}

pub(super) fn unsupported_integer(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: i64,
    reason: &str,
) {
    let value_type =
        match StyleValueType::integer(0, i64::from(crate::style_ir::MAX_STYLE_DIMENSION)) {
            Ok(value_type) => value_type,
            Err(error) => {
                builder.record(error);
                return;
            }
        };
    unsupported_entry(builder, name, family, value_type, StyleValue::Integer(initial), reason);
}

pub(super) fn unsupported_enum(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    values: &[&str],
    initial: &str,
    reason: &str,
) {
    let value_type = match StyleValueType::enumeration(values.iter().copied()) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, StyleValue::enum_member(initial), reason);
}

pub(super) fn unsupported_text(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: &str,
    reason: &str,
) {
    let value_type = match StyleValueType::text(4_096) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, StyleValue::text(initial), reason);
}

pub(super) fn push_fraction(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: StyleValue,
) {
    let value_type = match StyleValueType::fraction(
        u64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
        1,
        1_000_000,
    ) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        StyleInvalidation::Layout,
        value_type,
        initial,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
        StyleSupport::Accepted,
    );
}

pub(super) fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                let escape = format!("\\u{:04x}", u32::from(character));
                output.push_str(&escape);
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}
