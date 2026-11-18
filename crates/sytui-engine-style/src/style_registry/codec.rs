//! Canonical binary registry encoding and decoding primitives.

use crate::{LayoutLength, PaintColor};

use super::catalog::{
    MAX_STYLE_ENUM_VALUES, MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    StyleCatalogAccess, StyleCatalogDependency, StyleContextGeneration, StyleContextUnknownPolicy,
    StyleRegistryError, StyleSemanticColor,
};
use super::entry::{StyleFallbackCategory, StyleInheritance};
use super::io::{Reader, Writer};
use super::validation::{invalid_encoding, limit_error, schema_mismatch};
use super::values::{StyleValue, StyleValueKind, StyleValueType};

pub(super) fn write_value_type(writer: &mut Writer, value_type: &StyleValueType) {
    writer.u8(match value_type.kind() {
        StyleValueKind::Boolean => 0,
        StyleValueKind::Integer => 1,
        StyleValueKind::FixedPoint => 2,
        StyleValueKind::Fraction => 3,
        StyleValueKind::Length => 4,
        StyleValueKind::Color => 5,
        StyleValueKind::Text => 6,
        StyleValueKind::Bytes => 7,
        StyleValueKind::Enum => 8,
        StyleValueKind::SemanticColor => 9,
        StyleValueKind::Gradient => 10,
        StyleValueKind::Shadow => 11,
    });
    match value_type {
        StyleValueType::Boolean
        | StyleValueType::Color
        | StyleValueType::SemanticColor
        | StyleValueType::Gradient
        | StyleValueType::Shadow => {}
        StyleValueType::Integer { min, max } => {
            writer.i64(*min);
            writer.i64(*max);
        }
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => {
            writer.u8(*scale);
            writer.i64(*min_raw);
            writer.i64(*max_raw);
        }
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
            writer.u64(*max_denominator);
            writer.i64(*min_numerator);
            writer.i64(*max_numerator);
        }
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
            writer.u32(*max_fixed);
            writer.u32(*max_percent);
            writer.u32(*max_flex_weight);
        }
        StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
            writer.u32(*max_bytes);
        }
        StyleValueType::Enum { values } => {
            writer.u16(u16::try_from(values.len()).unwrap_or(u16::MAX));
            for value in values {
                writer.string(value);
            }
        }
    }
}

pub(super) fn read_value_type(
    reader: &mut Reader<'_>,
) -> Result<StyleValueType, StyleRegistryError> {
    match reader.u8()? {
        0 => Ok(StyleValueType::Boolean),
        1 => StyleValueType::integer(reader.i64()?, reader.i64()?),
        2 => StyleValueType::fixed_point(reader.u8()?, reader.i64()?, reader.i64()?),
        3 => StyleValueType::fraction(reader.u64()?, reader.i64()?, reader.i64()?),
        4 => Ok(StyleValueType::Length {
            max_fixed: reader.u32()?,
            max_percent: reader.u32()?,
            max_flex_weight: reader.u32()?,
        }),
        5 => Ok(StyleValueType::Color),
        9 => Ok(StyleValueType::SemanticColor),
        10 => Ok(StyleValueType::Gradient),
        11 => Ok(StyleValueType::Shadow),
        6 => StyleValueType::text(usize::try_from(reader.u32()?).unwrap_or(usize::MAX)),
        7 => StyleValueType::bytes(usize::try_from(reader.u32()?).unwrap_or(usize::MAX)),
        8 => {
            let count = usize::from(reader.u16()?);
            if count > MAX_STYLE_ENUM_VALUES {
                return Err(limit_error("enum vocabulary exceeds its limit"));
            }
            let mut values = Vec::with_capacity(count);
            for _ in 0..count {
                values.push(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?);
            }
            StyleValueType::enumeration(values)
        }
        _ => Err(invalid_encoding("unknown style value type tag")),
    }
}

pub(super) fn write_value(
    writer: &mut Writer,
    value: &StyleValue,
    value_type: &StyleValueType,
) -> Result<(), StyleRegistryError> {
    match (value, value_type) {
        (StyleValue::Gradient(value), StyleValueType::Gradient) => {
            super::rich_codec::write_gradient(|bytes| writer.bytes(bytes), value.as_ref());
        }
        (StyleValue::Shadow(value), StyleValueType::Shadow) => {
            super::rich_codec::write_shadow(|bytes| writer.bytes(bytes), value.as_ref());
        }
        (StyleValue::Boolean(value), StyleValueType::Boolean) => writer.u8(u8::from(*value)),
        (StyleValue::Integer(value), StyleValueType::Integer { .. }) => writer.i64(*value),
        (StyleValue::FixedPoint { raw, scale }, StyleValueType::FixedPoint { .. }) => {
            writer.i64(*raw);
            writer.u8(*scale);
        }
        (StyleValue::Fraction { numerator, denominator }, StyleValueType::Fraction { .. }) => {
            writer.i64(*numerator);
            writer.u64(*denominator);
        }
        (StyleValue::Length(value), StyleValueType::Length { .. }) => write_length(writer, *value),
        (StyleValue::Color(value), StyleValueType::Color) => {
            writer.u8(value.red);
            writer.u8(value.green);
            writer.u8(value.blue);
            writer.u8(value.alpha);
        }
        (StyleValue::Color(value), StyleValueType::SemanticColor) => {
            writer.u8(2);
            writer.u8(value.red);
            writer.u8(value.green);
            writer.u8(value.blue);
            writer.u8(value.alpha);
        }
        (
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            StyleValueType::SemanticColor,
        ) => {
            writer.u8(0);
        }
        (
            StyleValue::SemanticColor(StyleSemanticColor::Token(token)),
            StyleValueType::SemanticColor,
        ) => {
            writer.u8(1);
            writer.string(token);
        }
        (
            StyleValue::SemanticColor(StyleSemanticColor::Ansi16(index)),
            StyleValueType::SemanticColor,
        ) => {
            writer.u8(3);
            writer.u8(*index);
        }
        (
            StyleValue::SemanticColor(StyleSemanticColor::Ansi256(index)),
            StyleValueType::SemanticColor,
        ) => {
            writer.u8(4);
            writer.u8(*index);
        }
        (StyleValue::Text(value), StyleValueType::Text { .. })
        | (StyleValue::Enum(value), StyleValueType::Enum { .. }) => writer.string(value),
        (StyleValue::Bytes(value), StyleValueType::Bytes { .. }) => {
            writer.u32(u32::try_from(value.len()).unwrap_or(u32::MAX));
            writer.bytes(value);
        }
        _ => return Err(schema_mismatch("value does not match schema")),
    }
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn read_value(
    reader: &mut Reader<'_>,
    value_type: &StyleValueType,
) -> Result<StyleValue, StyleRegistryError> {
    Ok(match value_type {
        StyleValueType::Gradient => {
            let (value, used) = super::rich_codec::read_gradient(
                reader.remaining(),
                super::catalog::MAX_STYLE_REGISTRY_BYTES,
            )?;
            reader.take(used)?;
            StyleValue::Gradient(value)
        }
        StyleValueType::Shadow => {
            let (value, used) = super::rich_codec::read_shadow(
                reader.remaining(),
                super::catalog::MAX_STYLE_REGISTRY_BYTES,
            )?;
            reader.take(used)?;
            StyleValue::Shadow(value)
        }
        StyleValueType::Boolean => match reader.u8()? {
            0 => StyleValue::Boolean(false),
            1 => StyleValue::Boolean(true),
            _ => return Err(invalid_encoding("boolean initial value is not canonical")),
        },
        StyleValueType::Integer { .. } => StyleValue::Integer(reader.i64()?),
        StyleValueType::FixedPoint { .. } => StyleValue::fixed_point(reader.i64()?, reader.u8()?),
        StyleValueType::Fraction { .. } => StyleValue::fraction(reader.i64()?, reader.u64()?),
        StyleValueType::Length { .. } => StyleValue::Length(read_length(reader)?),
        StyleValueType::Color => StyleValue::Color(PaintColor::rgba(
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
        )),
        StyleValueType::SemanticColor => match reader.u8()? {
            0 => StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            1 => StyleValue::SemanticColor(StyleSemanticColor::token(
                reader.string(MAX_STYLE_PROPERTY_NAME_BYTES)?,
            )?),
            2 => StyleValue::Color(PaintColor::rgba(
                reader.u8()?,
                reader.u8()?,
                reader.u8()?,
                reader.u8()?,
            )),
            3 => StyleValue::SemanticColor(StyleSemanticColor::Ansi16(reader.u8()?)),
            4 => StyleValue::SemanticColor(StyleSemanticColor::Ansi256(reader.u8()?)),
            _ => return Err(invalid_encoding("unknown semantic color tag")),
        },
        StyleValueType::Text { max_bytes } => {
            StyleValue::Text(reader.string(usize::try_from(*max_bytes).unwrap_or(usize::MAX))?)
        }
        StyleValueType::Bytes { max_bytes } => {
            let length = usize::try_from(reader.u32()?)
                .map_err(|_| invalid_encoding("byte length cannot be represented"))?;
            if length > usize::try_from(*max_bytes).unwrap_or(usize::MAX) {
                return Err(schema_mismatch("initial bytes exceed schema bounds"));
            }
            StyleValue::Bytes(reader.take(length)?.to_vec())
        }
        StyleValueType::Enum { .. } => {
            StyleValue::Enum(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?)
        }
    })
}

pub(super) fn write_length(writer: &mut Writer, value: LayoutLength) {
    match value {
        LayoutLength::Fixed(value) => {
            writer.u8(0);
            writer.u32(value);
        }
        LayoutLength::Percent(value) => {
            writer.u8(1);
            writer.u32(value);
        }
        LayoutLength::Auto => writer.u8(2),
        LayoutLength::Flex { grow, shrink } => {
            writer.u8(3);
            writer.u32(grow);
            writer.u32(shrink);
        }
    }
}

pub(super) fn read_length(reader: &mut Reader<'_>) -> Result<LayoutLength, StyleRegistryError> {
    match reader.u8()? {
        0 => Ok(LayoutLength::Fixed(reader.u32()?)),
        1 => Ok(LayoutLength::Percent(reader.u32()?)),
        2 => Ok(LayoutLength::Auto),
        3 => Ok(LayoutLength::Flex { grow: reader.u32()?, shrink: reader.u32()? }),
        _ => Err(invalid_encoding("unknown style length tag")),
    }
}

pub(super) fn inheritance_tag(value: StyleInheritance) -> u8 {
    match value {
        StyleInheritance::Inherited => 0,
        StyleInheritance::NotInherited => 1,
    }
}

pub(super) fn inheritance_from_tag(tag: u8) -> Result<StyleInheritance, StyleRegistryError> {
    match tag {
        0 => Ok(StyleInheritance::Inherited),
        1 => Ok(StyleInheritance::NotInherited),
        _ => Err(invalid_encoding("unknown style inheritance tag")),
    }
}

pub(super) fn fallback_tag(value: StyleFallbackCategory) -> u8 {
    match value {
        StyleFallbackCategory::CompositedMedia => 0,
        StyleFallbackCategory::Media => 1,
        StyleFallbackCategory::EnhancedCell => 2,
        StyleFallbackCategory::Cell => 3,
        StyleFallbackCategory::Unsupported => 4,
    }
}

pub(super) fn fallback_from_tag(tag: u8) -> Result<StyleFallbackCategory, StyleRegistryError> {
    match tag {
        0 => Ok(StyleFallbackCategory::CompositedMedia),
        1 => Ok(StyleFallbackCategory::Media),
        2 => Ok(StyleFallbackCategory::EnhancedCell),
        3 => Ok(StyleFallbackCategory::Cell),
        4 => Ok(StyleFallbackCategory::Unsupported),
        _ => Err(invalid_encoding("unknown style fallback tag")),
    }
}

pub(super) fn access_tag(value: StyleCatalogAccess) -> u8 {
    match value {
        StyleCatalogAccess::Authorable => 0,
        StyleCatalogAccess::ContextOnly => 1,
    }
}

pub(super) fn access_from_tag(tag: u8) -> Result<StyleCatalogAccess, StyleRegistryError> {
    match tag {
        0 => Ok(StyleCatalogAccess::Authorable),
        1 => Ok(StyleCatalogAccess::ContextOnly),
        _ => Err(invalid_encoding("unknown style access tag")),
    }
}

pub(super) fn dependency_tag(value: StyleCatalogDependency) -> u8 {
    match value {
        StyleCatalogDependency::None => 0,
        StyleCatalogDependency::State => 1,
        StyleCatalogDependency::Viewport => 2,
        StyleCatalogDependency::Container => 3,
        StyleCatalogDependency::Capability => 4,
        StyleCatalogDependency::Route => 5,
        StyleCatalogDependency::ReducedMotion => 6,
    }
}

pub(super) fn dependency_from_tag(tag: u8) -> Result<StyleCatalogDependency, StyleRegistryError> {
    match tag {
        0 => Ok(StyleCatalogDependency::None),
        1 => Ok(StyleCatalogDependency::State),
        2 => Ok(StyleCatalogDependency::Viewport),
        3 => Ok(StyleCatalogDependency::Container),
        4 => Ok(StyleCatalogDependency::Capability),
        5 => Ok(StyleCatalogDependency::Route),
        6 => Ok(StyleCatalogDependency::ReducedMotion),
        _ => Err(invalid_encoding("unknown style dependency tag")),
    }
}

pub(super) fn unknown_policy_tag(value: StyleContextUnknownPolicy) -> u8 {
    match value {
        StyleContextUnknownPolicy::Inactive => 0,
        StyleContextUnknownPolicy::NotApplicable => 1,
    }
}

pub(super) fn unknown_policy_from_tag(
    tag: u8,
) -> Result<StyleContextUnknownPolicy, StyleRegistryError> {
    match tag {
        0 => Ok(StyleContextUnknownPolicy::Inactive),
        1 => Ok(StyleContextUnknownPolicy::NotApplicable),
        _ => Err(invalid_encoding("unknown style unknown-policy tag")),
    }
}

pub(super) fn generation_tag(value: StyleContextGeneration) -> u8 {
    match value {
        StyleContextGeneration::Static => 0,
        StyleContextGeneration::Frame => 1,
        StyleContextGeneration::Viewport => 2,
        StyleContextGeneration::Container => 3,
        StyleContextGeneration::CapabilityProfile => 4,
        StyleContextGeneration::RouteSession => 5,
    }
}

pub(super) fn generation_from_tag(tag: u8) -> Result<StyleContextGeneration, StyleRegistryError> {
    match tag {
        0 => Ok(StyleContextGeneration::Static),
        1 => Ok(StyleContextGeneration::Frame),
        2 => Ok(StyleContextGeneration::Viewport),
        3 => Ok(StyleContextGeneration::Container),
        4 => Ok(StyleContextGeneration::CapabilityProfile),
        5 => Ok(StyleContextGeneration::RouteSession),
        _ => Err(invalid_encoding("unknown style generation tag")),
    }
}
