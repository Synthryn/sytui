//! Shared bounded validation and size accounting helpers.

use crate::LayoutLength;

use sytui_protocol::RevisionError;

use super::catalog::{
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    StylePropertyId, StyleRegistryError, StyleRegistryErrorKind, StyleSemanticColor,
};
use super::values::{StyleValue, StyleValueType};

pub(super) fn incompatible_revision(error: RevisionError) -> StyleRegistryError {
    StyleRegistryError::new(
        StyleRegistryErrorKind::IncompatibleRevision,
        format!("style registry revision is incompatible: {error}"),
    )
}

pub(super) fn invalid_encoding(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::InvalidEncoding, message)
}

pub(super) fn invalid_schema(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::InvalidValue, message)
}

pub(super) fn schema_mismatch(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::SchemaMismatch, message)
}

pub(super) fn limit_error(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::LimitExceeded, message)
}

pub(super) fn validate_namespace(namespace: &str) -> Result<(), StyleRegistryError> {
    if namespace.is_empty() || namespace.len() > MAX_STYLE_NAMESPACE_BYTES {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidNamespace,
            "style namespace is empty or oversized",
        ));
    }
    if namespace.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidNamespace,
            "style namespace contains whitespace or a control character",
        ));
    }
    Ok(())
}

pub(super) fn validate_property_name(name: &str) -> Result<(), StyleRegistryError> {
    if name.is_empty() || name.len() > MAX_STYLE_PROPERTY_NAME_BYTES {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidPropertyName,
            "style property name is empty or oversized",
        ));
    }
    if name.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidPropertyName,
            "style property name contains whitespace or a control character",
        ));
    }
    Ok(())
}

pub(super) fn validate_initial_string(value: &str) -> Result<(), StyleRegistryError> {
    if value.is_empty() || value.len() > MAX_STYLE_INITIAL_VALUE_BYTES {
        return Err(limit_error("style initial string value is empty or oversized"));
    }
    if value.chars().any(char::is_control) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidValue,
            "style initial string value contains a control character",
        ));
    }
    Ok(())
}

pub(super) fn validate_token_name(value: &str) -> Result<(), StyleRegistryError> {
    if value.is_empty() || value.len() > MAX_STYLE_PROPERTY_NAME_BYTES {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidValue,
            "semantic color token is empty or oversized",
        ));
    }
    if value.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidValue,
            "semantic color token contains whitespace or a control character",
        ));
    }
    Ok(())
}

pub(super) fn validate_length(
    value: LayoutLength,
    max_fixed: u32,
    max_percent: u32,
    max_flex_weight: u32,
) -> Result<(), StyleRegistryError> {
    match value {
        LayoutLength::Fixed(value) if value <= max_fixed => Ok(()),
        LayoutLength::Percent(value) if value <= max_percent => Ok(()),
        LayoutLength::Flex { grow, shrink }
            if grow <= max_flex_weight && shrink <= max_flex_weight =>
        {
            Ok(())
        }
        LayoutLength::Auto => Ok(()),
        LayoutLength::Fixed(_) => Err(schema_mismatch("fixed length is outside schema bounds")),
        LayoutLength::Percent(_) => Err(schema_mismatch("percent length is outside schema bounds")),
        LayoutLength::Flex { .. } => Err(schema_mismatch("flex length is outside schema bounds")),
    }
}

pub(super) fn ranges_overlap(
    left_start: StylePropertyId,
    left_end: StylePropertyId,
    right_start: StylePropertyId,
    right_end: StylePropertyId,
) -> bool {
    left_start.get() <= right_end.get() && right_start.get() <= left_end.get()
}

pub(super) fn collect_bounded<T, I>(
    values: I,
    maximum: usize,
    message: &'static str,
) -> Result<Vec<T>, StyleRegistryError>
where
    I: IntoIterator<Item = T>,
{
    let mut iterator = values.into_iter();
    let (lower, upper) = iterator.size_hint();
    if lower > maximum || upper.is_some_and(|value| value > maximum) {
        return Err(limit_error(message));
    }
    let mut collected = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { return Ok(collected) };
        collected.push(value);
    }
    if iterator.next().is_some() {
        return Err(limit_error(message));
    }
    Ok(collected)
}

pub(super) fn add_size(total: &mut usize, amount: usize) -> Result<(), StyleRegistryError> {
    *total =
        total.checked_add(amount).ok_or_else(|| limit_error("style metadata size overflow"))?;
    Ok(())
}

pub(super) fn string_size(value: &str) -> Result<usize, StyleRegistryError> {
    4_usize.checked_add(value.len()).ok_or_else(|| limit_error("style string size overflow"))
}

pub(super) fn value_type_size(value_type: &StyleValueType) -> Result<usize, StyleRegistryError> {
    let size = match value_type {
        StyleValueType::Boolean
        | StyleValueType::Color
        | StyleValueType::SemanticColor
        | StyleValueType::Gradient
        | StyleValueType::Shadow => 1,
        StyleValueType::Integer { .. } => 1 + 16,
        StyleValueType::FixedPoint { .. } => 1 + 1 + 16,
        StyleValueType::Fraction { .. } => 1 + 8 + 16,
        StyleValueType::Length { .. } => 1 + 12,
        StyleValueType::Text { .. } | StyleValueType::Bytes { .. } => 1 + 4,
        StyleValueType::Enum { values } => {
            let mut total = 3_usize;
            for value in values {
                add_size(&mut total, string_size(value)?)?;
            }
            total
        }
    };
    Ok(size)
}

pub(super) fn value_size(
    value: &StyleValue,
    value_type: &StyleValueType,
) -> Result<usize, StyleRegistryError> {
    Ok(match (value, value_type) {
        (StyleValue::Gradient(value), StyleValueType::Gradient) => {
            super::rich_codec::gradient_size(value.as_ref())
        }
        (StyleValue::Shadow(value), StyleValueType::Shadow) => {
            super::rich_codec::shadow_size(value.as_ref())
        }
        (
            StyleValue::Boolean(_) | StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            _,
        ) => 1,
        (StyleValue::Integer(_), _) => 8,
        (StyleValue::FixedPoint { .. }, _) => 9,
        (StyleValue::Fraction { .. }, _) => 16,
        (StyleValue::Length(value), _) => match value {
            LayoutLength::Fixed(_) | LayoutLength::Percent(_) => 5,
            LayoutLength::Auto => 1,
            LayoutLength::Flex { .. } => 9,
        },
        (StyleValue::Color(_), StyleValueType::Color) => 4,
        (StyleValue::Color(_), StyleValueType::SemanticColor) => 5,
        (StyleValue::SemanticColor(StyleSemanticColor::Token(token)), _) => 1 + string_size(token)?,
        (
            StyleValue::SemanticColor(
                StyleSemanticColor::Ansi16(_) | StyleSemanticColor::Ansi256(_),
            ),
            _,
        ) => 2,
        (StyleValue::Text(value) | StyleValue::Enum(value), _) => string_size(value)?,
        (StyleValue::Bytes(value), _) => 4_usize
            .checked_add(value.len())
            .ok_or_else(|| limit_error("style byte size overflow"))?,
        _ => return Err(schema_mismatch("value does not match schema")),
    })
}

pub(super) fn schema_frontend_size(
    value_type: &StyleValueType,
) -> Result<usize, StyleRegistryError> {
    let mut size = 32_usize;
    if let StyleValueType::Enum { values } = value_type {
        for value in values {
            add_size(&mut size, value.len().saturating_mul(2) + 16)?;
        }
    }
    Ok(size)
}

pub(super) fn value_frontend_size(value: &StyleValue) -> Result<usize, StyleRegistryError> {
    let mut size = 48_usize;
    match value {
        StyleValue::Gradient(Some(value)) => {
            add_size(&mut size, 32)?;
            for stop in value.stops() {
                add_size(&mut size, 36 + rich_color_frontend_size(stop.color()))?;
            }
        }
        StyleValue::Shadow(Some(value)) => {
            add_size(&mut size, 128 + rich_color_frontend_size(value.color()))?;
        }
        StyleValue::Text(value) | StyleValue::Enum(value) => {
            add_size(&mut size, value.len().saturating_mul(2) + 8)?;
        }
        StyleValue::Bytes(value) => add_size(&mut size, value.len().saturating_mul(5))?,
        StyleValue::SemanticColor(StyleSemanticColor::Token(token)) => {
            add_size(&mut size, token.len().saturating_mul(2) + 16)?;
        }
        _ => {}
    }
    Ok(size)
}

fn rich_color_frontend_size(color: &super::rich_values::StylePaintColor) -> usize {
    96 + match color {
        super::rich_values::StylePaintColor::Semantic(StyleSemanticColor::Token(token)) => {
            2 * token.len()
        }
        _ => 0,
    }
}
