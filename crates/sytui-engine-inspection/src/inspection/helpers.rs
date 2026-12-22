//! Shared projections that turn style values, variant prefixes into inspection codes.

use super::{
    CompiledStyleValue, LayoutLength, StyleCatalogEntry, StyleDegradationInspection,
    StyleLengthInspection, StylePropertyInspection, StyleValue, StyleValueInspection,
    StyleWinnerInspection,
};

pub(super) fn property_inspection(
    entry: &StyleCatalogEntry,
    value: &StyleValue,
    winner: StyleWinnerInspection,
) -> StylePropertyInspection {
    property_inspection_named(entry, value, winner, entry.name().to_owned())
}

pub(super) fn property_inspection_named(
    entry: &StyleCatalogEntry,
    value: &StyleValue,
    winner: StyleWinnerInspection,
    name: String,
) -> StylePropertyInspection {
    StylePropertyInspection {
        property: entry.id(),
        name,
        family: entry.family(),
        value: inspect_static_value(value),
        winner,
        degradation: StyleDegradationInspection::from_entry(entry),
    }
}

pub(super) fn inspect_static_value(value: &StyleValue) -> StyleValueInspection {
    match value {
        StyleValue::Boolean(value) => StyleValueInspection::Boolean(*value),
        StyleValue::Integer(value) => StyleValueInspection::Integer(*value),
        StyleValue::FixedPoint { raw, scale } => {
            StyleValueInspection::FixedPoint { raw: *raw, scale: *scale }
        }
        StyleValue::Fraction { numerator, denominator } => {
            StyleValueInspection::Fraction { numerator: *numerator, denominator: *denominator }
        }
        StyleValue::Length(value) => StyleValueInspection::Length(inspect_layout_length(*value)),
        StyleValue::Color(value) => StyleValueInspection::Color { alpha: value.alpha },
        StyleValue::SemanticColor(value) => StyleValueInspection::SemanticColor {
            token: matches!(value, crate::StyleSemanticColor::Token(_)),
        },
        StyleValue::Gradient(value) => StyleValueInspection::Gradient {
            stops: value.as_ref().map_or(0, |value| value.stops().len()),
        },
        StyleValue::Shadow(value) => StyleValueInspection::Shadow { present: value.is_some() },
        StyleValue::Text(value) => StyleValueInspection::Text { bytes: value.len() },
        StyleValue::Bytes(value) => StyleValueInspection::Bytes { bytes: value.len() },
        StyleValue::Enum(_) => StyleValueInspection::Enum,
    }
}

pub(super) fn inspect_compiled_value(value: &CompiledStyleValue) -> StyleValueInspection {
    match value {
        CompiledStyleValue::Static(value) => inspect_static_value(value),
        CompiledStyleValue::Length(value) => StyleValueInspection::Length(match value {
            crate::StyleLength::Layout(length) => inspect_layout_length(*length),
            crate::StyleLength::PixelLogical(value) => StyleLengthInspection::PixelLogical(*value),
            crate::StyleLength::Viewport { axis, basis_points } => {
                StyleLengthInspection::Viewport { axis: *axis, basis_points: *basis_points }
            }
            crate::StyleLength::Container { axis, basis_points } => {
                StyleLengthInspection::Container { axis: *axis, basis_points: *basis_points }
            }
            crate::StyleLength::MinMax { .. } => StyleLengthInspection::MinMax,
        }),
        CompiledStyleValue::Slot(slot) => StyleValueInspection::Slot {
            property: slot.property(),
            index: slot.index(),
            kind: slot.kind(),
        },
    }
}

pub(super) fn inspect_layout_length(value: LayoutLength) -> StyleLengthInspection {
    match value {
        LayoutLength::Fixed(value) => StyleLengthInspection::Fixed(value),
        LayoutLength::Percent(value) => StyleLengthInspection::Percent(value),
        LayoutLength::Auto => StyleLengthInspection::Auto,
        LayoutLength::Flex { grow, shrink } => StyleLengthInspection::Flex { grow, shrink },
    }
}

pub(super) fn canonical_variant_code(prefix: &str) -> &'static str {
    crate::STYLE_VARIANT_INVENTORY
        .iter()
        .find(|contract| contract.prefix() == prefix)
        .map_or("unknown", |value| value.prefix())
}
