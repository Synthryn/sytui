use std::collections::BTreeMap;

use super::StyleIR;
use crate::RichStyleScope;
use crate::style_value_residency::btree_entry_bytes;
use crate::{
    ComputedStyle, EngineError, EngineResult, RichStyleBudget, StyleCascadeLayer, StyleCatalog,
    StyleColorDepth, StylePropertyId, StyleValue,
};
use sytui_protocol::PropertyValue;

// Diagnostics contain one bounded property name, fixed messages and at most
// three u64 fields. Cover formatting growth and the error-to-string overlap.
const DIAGNOSTIC_SCRATCH: usize = 4 * (crate::MAX_STYLE_PROPERTY_NAME_BYTES + 128 + 3 * 20);
const MIN_TEXT_BOUND: usize = "bold dim inverse italic underline".len();

/// Project the non-default cascade winners to retained host styles, returning
/// them with the bytes they keep charged against `budget`.
///
/// # Errors
///
/// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
pub fn project_authoring_cascade(
    catalog: &StyleCatalog,
    cascade: &ComputedStyle,
    depth: StyleColorDepth,
    grow_utility: bool,
    budget: &mut RichStyleScope<'_, '_>,
) -> EngineResult<(BTreeMap<String, PropertyValue>, usize)> {
    if cascade.values().values().all(|value| value.provenance().is_default()) {
        return Ok((BTreeMap::new(), 0));
    }
    let checkpoint = budget.checkpoint();
    let result = project_inner(catalog, cascade, depth, grow_utility, budget);
    let retained = result.as_ref().map_or(0, |(_, bytes)| *bytes);
    budget.settle_since(checkpoint, retained)?;
    result
}

fn project_inner(
    catalog: &StyleCatalog,
    cascade: &ComputedStyle,
    depth: StyleColorDepth,
    grow_utility: bool,
    budget: &mut RichStyleScope<'_, '_>,
) -> EngineResult<(BTreeMap<String, PropertyValue>, usize)> {
    let mut gradient_bytes = 0_usize;
    let mut text_bound = MIN_TEXT_BOUND;
    for winner in cascade.values().values() {
        match winner.value() {
            StyleValue::Text(value)
            | StyleValue::Enum(value)
            | StyleValue::SemanticColor(crate::StyleSemanticColor::Token(value)) => {
                text_bound = text_bound.max(value.len());
            }
            StyleValue::Gradient(Some(value)) => {
                gradient_bytes = gradient_bytes
                    .checked_add(
                        value
                            .stops()
                            .len()
                            .checked_mul(core::mem::size_of::<sytui_protocol::StyleGradientStop>())
                            .ok_or_else(overflow)?,
                    )
                    .ok_or_else(overflow)?;
            }
            _ => {}
        }
    }
    budget.reserve(gradient_bytes.checked_add(DIAGNOSTIC_SCRATCH).ok_or_else(overflow)?)?;
    let mut style = StyleIR::lower_cascade_values(catalog, cascade)
        .map_err(|error| projection_error(&error))?;
    let grow = catalog
        .get_by_name(crate::STYLE_CORE_NAMESPACE, "flex-grow")
        .filter(|entry| {
            grow_utility && matches!(cascade.value(entry.id()), Some(StyleValue::Integer(1)))
        })
        .filter(|entry| {
            cascade
                .values()
                .get(&entry.id())
                .is_some_and(|value| value.provenance().layer() == StyleCascadeLayer::Class)
        })
        .map(crate::StyleCatalogEntry::id);
    let derived = if grow.is_some() {
        style
            .apply_authoring_growth()
            .map(|name| {
                catalog
                    .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                    .map(crate::StyleCatalogEntry::id)
                    .ok_or_else(|| EngineError::internal("authoring growth property is absent"))
            })
            .transpose()?
    } else {
        None
    };
    let properties = selected(cascade, grow, derived);
    let attempts = properties.clone().count().checked_add(7).ok_or_else(overflow)?;
    let per_entry =
        crate::MAX_STYLE_PROPERTY_NAME_BYTES.checked_add(text_bound).ok_or_else(overflow)?;
    let output_bound = attempts
        .checked_mul(per_entry)
        .and_then(|bytes| bytes.checked_add(map_storage_bytes(attempts)?))
        .and_then(|bytes| bytes.checked_add(gradient_bytes))
        .ok_or_else(overflow)?;
    // Five emphasis references can grow the vector from four to eight slots;
    // sixteen slots also cover the subsequent stable-sort scratch.
    let scratch = 16 * core::mem::size_of::<&str>();
    let scratch = scratch
        .checked_add(text_bound.checked_mul(2).ok_or_else(overflow)?)
        .ok_or_else(overflow)?;
    budget.reserve(output_bound.checked_add(scratch).ok_or_else(overflow)?)?;
    let styles = style
        .retained_styles(catalog, |property| cascade.value(property), properties, depth)
        .map_err(|error| projection_error(&error))?;
    let held = retained_bytes(&styles, text_bound)?;
    if held > output_bound {
        return Err(EngineError::internal("retained projection exceeded its admitted bound"));
    }
    Ok((styles, held))
}

fn selected(
    cascade: &ComputedStyle,
    removed: Option<StylePropertyId>,
    added: Option<StylePropertyId>,
) -> impl Clone + Iterator<Item = StylePropertyId> + '_ {
    cascade
        .values()
        .iter()
        .filter(move |(property, value)| {
            (Some(**property) != removed && !value.provenance().is_default())
                || Some(**property) == added
        })
        .map(|(property, _)| *property)
}

fn retained_bytes(
    styles: &BTreeMap<String, PropertyValue>,
    text_bound: usize,
) -> EngineResult<usize> {
    let storage = map_storage_bytes(styles.len()).ok_or_else(overflow)?;
    styles.iter().try_fold(storage, |bytes, (key, value)| {
        let payload = match value {
            // retained_text copies a borrowed str. Keep its admitted maximum
            // rather than infer an owned capacity from BoundedText's length.
            PropertyValue::Text(_) => text_bound,
            PropertyValue::Gradient(Some(value)) => value.owned_capacity_bytes(),
            PropertyValue::Bool(_)
            | PropertyValue::Integer(_)
            | PropertyValue::Gradient(None)
            | PropertyValue::Shadow(_) => 0,
            PropertyValue::Bytes(_) => {
                return Err(EngineError::internal("byte payload has no retained style admission"));
            }
        };
        bytes
            .checked_add(key.capacity())
            .and_then(|bytes| bytes.checked_add(payload))
            .ok_or_else(overflow)
    })
}

fn map_storage_bytes(entries: usize) -> Option<usize> {
    // Rust BTreeMap has at least five entries per non-root node and
    // one in a nonempty root: at most ceil(entries / 5) allocated nodes.
    // Projection starts empty and only inserts, so an empty result has no
    // allocated root. Keep the full sparse-node bound, but charge it per
    // node rather than per entry because this owner covers the whole map.
    btree_entry_bytes::<String, PropertyValue>()?.checked_mul(entries.div_ceil(5))
}

fn projection_error(error: &super::StyleError) -> EngineError {
    EngineError::invalid_input(error.to_string())
}
fn overflow() -> EngineError {
    EngineError::invalid_input("retained style admission storage overflowed")
}
