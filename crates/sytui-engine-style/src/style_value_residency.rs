use crate::{BTREE_NODE_ALLOCATION_FLOOR, RichStyleMeasure};
use crate::{StylePaintColor, StylePropertyId, StyleSemanticColor, StyleValue};
use std::collections::BTreeMap;

/// Return whether the value is a gradient or shadow.
#[must_use]
pub const fn is_rich(value: &StyleValue) -> bool {
    matches!(value, StyleValue::Gradient(_) | StyleValue::Shadow(_))
}

pub(crate) fn string_bytes(value: &String, measure: RichStyleMeasure) -> usize {
    measure.count(value.len(), value.capacity())
}

pub(crate) fn color_bytes(value: &StylePaintColor, measure: RichStyleMeasure) -> usize {
    match value {
        StylePaintColor::Semantic(StyleSemanticColor::Token(token)) => string_bytes(token, measure),
        _ => 0,
    }
}

/// Return the bytes a rich value retains under the given measure, or `None` on overflow.
#[must_use]
pub fn value_bytes(value: &StyleValue, measure: RichStyleMeasure) -> Option<usize> {
    match value {
        StyleValue::Gradient(Some(value)) => {
            if matches!(measure, RichStyleMeasure::Resident) {
                return value.owned_capacity_bytes();
            }
            value.stops().iter().try_fold(
                value.stops().len().checked_mul(core::mem::size_of::<crate::StyleGradientStop>())?,
                |bytes, stop| bytes.checked_add(color_bytes(stop.color(), measure)),
            )
        }
        StyleValue::Shadow(Some(value)) => Some(color_bytes(value.color(), measure)),
        _ => Some(0),
    }
}

/// Return the bytes one rich map entry is charged for a key and value type.
#[must_use]
pub fn btree_entry_bytes<Key, Value>() -> Option<usize> {
    // A sparse node can allocate eleven payload slots. Charge twelve plus the
    // existing metadata floor per rich entry, including when nodes are shared.
    core::mem::size_of::<(Key, Value)>().checked_mul(12)?.checked_add(BTREE_NODE_ALLOCATION_FLOOR)
}

/// Return the bytes the rich values in a property map retain, or `None` on overflow.
#[must_use]
pub fn property_map_bytes(
    values: &BTreeMap<StylePropertyId, StyleValue>,
    measure: RichStyleMeasure,
) -> Option<usize> {
    let mut total = 0_usize;
    for value in values.values().filter(|value| is_rich(value)) {
        total = total
            .checked_add(btree_entry_bytes::<StylePropertyId, StyleValue>()?)?
            .checked_add(value_bytes(value, measure)?)?;
    }
    Some(total)
}

/// Return the heap bytes a value owns, or `None` on overflow.
#[must_use]
pub fn owned_value_bytes(value: &StyleValue, measure: RichStyleMeasure) -> Option<usize> {
    match value {
        StyleValue::Text(value)
        | StyleValue::Enum(value)
        | StyleValue::SemanticColor(StyleSemanticColor::Token(value)) => {
            Some(string_bytes(value, measure))
        }
        StyleValue::Bytes(value) => Some(measure.count(value.len(), value.capacity())),
        _ => value_bytes(value, measure),
    }
}
