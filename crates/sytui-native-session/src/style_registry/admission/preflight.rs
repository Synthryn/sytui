//! Input budget and preflight checks that bound a registry registration before it is parsed.

use napi::bindgen_prelude::{Array, Buffer, Object, Uint8Array, Unknown, ValueType};
use napi::{JsString, JsValue};
use sytui_engine::{
    MAX_CLASS_NAME_LENGTH, MAX_STYLE_ENUM_VALUES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_EXTENSION_UTILITIES, MAX_STYLE_EXTENSION_VALUE_BYTES,
    MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS, MAX_STYLE_INITIAL_BYTES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    MAX_STYLE_REGISTRY_ENTRIES,
};

use super::super::validation::{
    array_object, bounded_count, ensure_record, optional_array, optional_object, optional_raw,
    present_key, raw_error, required_object, rich_fields, rich_payload,
};
use super::{MAX_STYLE_EXTENSION_INPUT_BYTES, MAX_STYLE_REGISTRY_INPUT_BYTES};
use crate::{BindingError, BindingResult};

#[derive(Default)]
struct InputBudget {
    registry: usize,
    extension: usize,
}

impl InputBudget {
    fn add(&mut self, amount: usize, target: BudgetTarget, label: &str) -> BindingResult<()> {
        match target {
            BudgetTarget::Registry => {
                Self::add_one(&mut self.registry, amount, MAX_STYLE_REGISTRY_INPUT_BYTES, label)
            }
            BudgetTarget::Extension => {
                Self::add_one(&mut self.extension, amount, MAX_STYLE_EXTENSION_INPUT_BYTES, label)
            }
            BudgetTarget::Both => {
                Self::add_one(&mut self.registry, amount, MAX_STYLE_REGISTRY_INPUT_BYTES, label)?;
                Self::add_one(&mut self.extension, amount, MAX_STYLE_EXTENSION_INPUT_BYTES, label)
            }
        }
    }

    fn add_one(total: &mut usize, amount: usize, maximum: usize, label: &str) -> BindingResult<()> {
        if amount > maximum.saturating_sub(*total) {
            return Err(BindingError::invalid_input(format!("{label} exceeds its byte budget")));
        }
        *total += amount;
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum BudgetTarget {
    Registry,
    Extension,
    Both,
}

pub(super) fn preflight_registration(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "style registry registration")?;
    let mut budget = InputBudget::default();
    preflight_text_field(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        BudgetTarget::Both,
        &mut budget,
        "style registry namespace",
    )?;
    preflight_text_field(
        object,
        &["revision", "registryRevision"],
        64,
        BudgetTarget::Both,
        &mut budget,
        "style registry revision",
    )?;
    preflight_text_field(
        object,
        &["extensionRevision", "extension_revision"],
        64,
        BudgetTarget::Extension,
        &mut budget,
        "style extension revision",
    )?;
    if let Some(array) = optional_array(object, &["extensionRanges", "extension_ranges", "ranges"])?
    {
        bounded_count(array.len(), MAX_STYLE_EXTENSION_RANGES, "style extension range")?;
        for index in 0..array.len() {
            preflight_range(&array_object(&array, index, "style extension range")?, &mut budget)?;
        }
    }
    if let Some(array) = optional_array(object, &["properties", "entries"])? {
        bounded_count(array.len(), MAX_STYLE_REGISTRY_ENTRIES, "style registry property")?;
        for index in 0..array.len() {
            preflight_property(
                &array_object(&array, index, "style registry property")?,
                &mut budget,
            )?;
        }
    }
    if let Some(array) = optional_array(object, &["utilities"])? {
        bounded_count(array.len(), MAX_STYLE_EXTENSION_UTILITIES, "style extension utility")?;
        for index in 0..array.len() {
            preflight_utility(
                &array_object(&array, index, "style extension utility")?,
                &mut budget,
            )?;
        }
    }
    if let Some(array) = optional_array(object, &["variants"])? {
        bounded_count(array.len(), MAX_STYLE_EXTENSION_VARIANTS, "style extension variant")?;
        for index in 0..array.len() {
            preflight_variant(
                &array_object(&array, index, "style extension variant")?,
                &mut budget,
            )?;
        }
    }
    if let Some(property) = optional_object(object, &["property"])? {
        preflight_property(&property, &mut budget)?;
    }
    if let Some(utility) = optional_object(object, &["utility"])? {
        preflight_utility(&utility, &mut budget)?;
    }
    if let Some(variant) = optional_object(object, &["variant"])? {
        preflight_variant(&variant, &mut budget)?;
    }
    Ok(())
}

fn preflight_range(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(16, BudgetTarget::Registry, "style registry range")?;
    preflight_text_field(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        BudgetTarget::Registry,
        budget,
        "style registry range namespace",
    )?;
    Ok(())
}

fn preflight_property(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(64, BudgetTarget::Registry, "style registry property")?;
    preflight_text_field(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        BudgetTarget::Registry,
        budget,
        "style property namespace",
    )?;
    preflight_text_field(
        object,
        &["name"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        BudgetTarget::Registry,
        budget,
        "style property name",
    )?;
    let value_type =
        required_object(object, &["valueType", "value_type"], "style property value type")?;
    preflight_value_type(&value_type, budget)?;
    let initial_value = required_object(
        object,
        &["initialValue", "initial_value", "defaultValue"],
        "style property initial value",
    )?;
    preflight_style_value(&initial_value, budget, BudgetTarget::Registry)?;
    for keys in [
        &["inheritance"][..],
        &["fallback"][..],
        &["access"][..],
        &["dependency"][..],
        &["unknownPolicy", "unknown_policy"][..],
        &["generation"][..],
        &["family"][..],
        &["invalidation"][..],
    ] {
        preflight_text_field(
            object,
            keys,
            MAX_STYLE_PROPERTY_NAME_BYTES,
            BudgetTarget::Registry,
            budget,
            "style property metadata",
        )?;
    }
    if let Some(support) = optional_object(object, &["support"])? {
        budget.add(16, BudgetTarget::Registry, "style property support")?;
        preflight_text_field(
            &support,
            &["kind"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            BudgetTarget::Registry,
            budget,
            "style property support",
        )?;
        preflight_text_field(
            &support,
            &["reason"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            BudgetTarget::Registry,
            budget,
            "style property support reason",
        )?;
    }
    Ok(())
}

fn preflight_value_type(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(16, BudgetTarget::Registry, "style value type")?;
    let kind = preflight_text_field(
        object,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        BudgetTarget::Registry,
        budget,
        "style value type kind",
    )?;
    let Some(kind) = kind else { return Ok(()) };
    match kind.as_str() {
        "integer" => {
            preflight_text_field(
                object,
                &["min"],
                64,
                BudgetTarget::Registry,
                budget,
                "style integer minimum",
            )?;
            preflight_text_field(
                object,
                &["max"],
                64,
                BudgetTarget::Registry,
                budget,
                "style integer maximum",
            )?;
        }
        "fixed-point" => {
            preflight_text_field(
                object,
                &["minRaw", "min_raw"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fixed-point minimum",
            )?;
            preflight_text_field(
                object,
                &["maxRaw", "max_raw"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fixed-point maximum",
            )?;
        }
        "fraction" => {
            preflight_text_field(
                object,
                &["maxDenominator", "max_denominator"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fraction denominator",
            )?;
            preflight_text_field(
                object,
                &["minNumerator", "min_numerator"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fraction minimum",
            )?;
            preflight_text_field(
                object,
                &["maxNumerator", "max_numerator"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fraction maximum",
            )?;
        }
        "text" | "bytes" => {
            budget.add(8, BudgetTarget::Registry, "style value type")?;
        }
        "enum" => {
            let Some(values) = optional_array(object, &["values"])? else { return Ok(()) };
            bounded_count(values.len(), MAX_STYLE_ENUM_VALUES, "style enum value")?;
            for index in 0..values.len() {
                preflight_array_text(
                    &values,
                    index,
                    MAX_STYLE_INITIAL_VALUE_BYTES,
                    budget,
                    BudgetTarget::Registry,
                    "style enum value",
                )?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn preflight_semantic_color(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    let Some(value) = optional_raw(object, &["value"])? else { return Ok(()) };
    if value
        .get_type()
        .map_err(|cause| raw_error("style semantic color value").with_source(&cause))?
        == ValueType::String
    {
        preflight_text_field(
            object,
            &["value"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            target,
            budget,
            "style semantic color value",
        )?;
    } else if let Some(value) = optional_object(object, &["value"])? {
        preflight_style_value_object(&value, budget, target)?;
    }
    Ok(())
}

fn preflight_gradient(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    if let Some(value) = rich_payload(object)? {
        rich_fields(&value, &["stops"])?;
        let stops = optional_array(&value, &["stops"])?
            .ok_or_else(|| BindingError::invalid_input("gradient stops are required"))?;
        let count = stops.len();
        bounded_count(count, sytui_protocol::MAX_STYLE_PAINT_STOPS, "gradient stops")?;
        if count == 0 {
            return Err(BindingError::invalid_input("gradient requires stops"));
        }
        budget.add(
            count as usize * core::mem::size_of::<sytui_engine::StyleGradientStop>(),
            target,
            "gradient stops",
        )?;
        for index in 0..count {
            let stop = array_object(&stops, index, "gradient stop")?;
            rich_fields(&stop, &["position", "color"])?;
            preflight_rich_color(&stop, budget, target)?;
        }
    }
    Ok(())
}

fn preflight_style_value(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    budget.add(16, target, "style value")?;
    let Some(kind) = preflight_text_field(
        object,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        target,
        budget,
        "style value kind",
    )?
    else {
        return Ok(());
    };
    match kind.as_str() {
        "integer" | "fixed-point" | "text" | "enum" => {
            preflight_text_field(
                object,
                &["value", "raw"],
                MAX_STYLE_INITIAL_VALUE_BYTES,
                target,
                budget,
                "style value text",
            )?;
        }
        "fraction" => {
            preflight_text_field(
                object,
                &["numerator"],
                64,
                target,
                budget,
                "style fraction numerator",
            )?;
            preflight_text_field(
                object,
                &["denominator"],
                64,
                target,
                budget,
                "style fraction denominator",
            )?;
        }
        "length" => {
            if let Some(value) = optional_object(object, &["value"])? {
                budget.add(16, target, "style length value")?;
                preflight_text_field(
                    &value,
                    &["kind"],
                    MAX_STYLE_PROPERTY_NAME_BYTES,
                    target,
                    budget,
                    "style length kind",
                )?;
            }
        }
        "color" => {
            budget.add(16, target, "style color value")?;
        }
        "semantic-color" => preflight_semantic_color(object, budget, target)?,
        "gradient" => preflight_gradient(object, budget, target)?,
        "shadow" => {
            if let Some(value) = rich_payload(object)? {
                rich_fields(&value, &["offset", "blurRadius", "spread", "color"])?;
                rich_fields(&required_object(&value, &["offset"], "shadow offset")?, &["x", "y"])?;
                budget.add(
                    core::mem::size_of::<sytui_engine::StyleShadow>(),
                    target,
                    "shadow value",
                )?;
                preflight_rich_color(&value, budget, target)?;
            }
        }
        "bytes" => {
            preflight_bytes_field(object, &["value"], budget, target)?;
        }
        _ => {}
    }
    Ok(())
}

fn preflight_rich_color(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    let value = optional_raw(object, &["color"])?
        .ok_or_else(|| BindingError::invalid_input("rich paint color is required"))?;
    if value.get_type().map_err(|cause| raw_error("rich paint color").with_source(&cause))?
        == ValueType::String
    {
        preflight_text_field(object, &["color"], 16, target, budget, "rich paint color")?;
    } else {
        preflight_style_value_object(
            &required_object(object, &["color"], "rich paint color")?,
            budget,
            target,
        )?;
    }
    Ok(())
}

fn preflight_style_value_object(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    budget.add(16, target, "style nested value")?;
    let kind = preflight_text_field(
        object,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        target,
        budget,
        "style nested value kind",
    )?;
    if kind.as_deref() == Some("token") {
        preflight_text_field(
            object,
            &["name"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            target,
            budget,
            "style nested value name",
        )?;
    }
    Ok(())
}

fn preflight_utility(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(48, BudgetTarget::Extension, "style extension utility")?;
    preflight_text_field(
        object,
        &["name", "utility"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension utility name",
    )?;
    preflight_text_field(
        object,
        &["value"],
        MAX_STYLE_EXTENSION_VALUE_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension utility value",
    )?;
    preflight_text_field(
        object,
        &["expansion"],
        MAX_CLASS_NAME_LENGTH,
        BudgetTarget::Extension,
        budget,
        "style extension utility expansion",
    )?;
    if let Some(property) = optional_raw(object, &["property"])? {
        match property
            .get_type()
            .map_err(|cause| raw_error("style utility property").with_source(&cause))?
        {
            ValueType::String => {
                preflight_text_field(
                    object,
                    &["property"],
                    MAX_STYLE_PROPERTY_NAME_BYTES,
                    BudgetTarget::Extension,
                    budget,
                    "style utility property",
                )?;
            }
            ValueType::Object => {
                if let Some(reference) = optional_object(object, &["property"])? {
                    preflight_text_field(
                        &reference,
                        &["name"],
                        MAX_STYLE_PROPERTY_NAME_BYTES,
                        BudgetTarget::Extension,
                        budget,
                        "style utility property",
                    )?;
                }
            }
            _ => {}
        }
    }
    if let Some(values) = optional_array(object, &["values"])? {
        bounded_count(values.len(), MAX_STYLE_EXTENSION_VALUES, "style extension utility value")?;
        for index in 0..values.len() {
            preflight_array_text(
                &values,
                index,
                MAX_STYLE_EXTENSION_VALUE_BYTES,
                budget,
                BudgetTarget::Extension,
                "style extension utility value",
            )?;
        }
    }
    Ok(())
}

fn preflight_variant(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(48, BudgetTarget::Extension, "style extension variant")?;
    preflight_text_field(
        object,
        &["name", "prefix"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension variant name",
    )?;
    let Some(source) = optional_object(object, &["source"])? else { return Ok(()) };
    budget.add(16, BudgetTarget::Extension, "style extension variant source")?;
    let Some(kind) = preflight_text_field(
        &source,
        &["kind", "type"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension variant source kind",
    )?
    else {
        return Ok(());
    };
    match kind.as_str() {
        "catalog" | "alias" => {
            preflight_text_field(
                &source,
                &["catalog", "prefix", "name"],
                MAX_STYLE_EXTENSION_NAME_BYTES,
                BudgetTarget::Extension,
                budget,
                "style extension variant catalog source",
            )?;
        }
        "context" => {
            if let Some(value) = optional_object(&source, &["value"])? {
                preflight_style_value(&value, budget, BudgetTarget::Extension)?;
            }
        }
        "capability" => {
            preflight_text_field(
                &source,
                &["capability"],
                MAX_STYLE_PROPERTY_NAME_BYTES,
                BudgetTarget::Extension,
                budget,
                "style extension variant capability",
            )?;
        }
        "selector" => {
            preflight_text_field(
                &source,
                &["selector"],
                MAX_STYLE_EXTENSION_VALUE_BYTES,
                BudgetTarget::Extension,
                budget,
                "style extension variant selector",
            )?;
        }
        _ => {}
    }
    Ok(())
}

fn preflight_text_field(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    target: BudgetTarget,
    budget: &mut InputBudget,
    label: &str,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|cause| raw_error(label).with_source(&cause))? != ValueType::String
    {
        return Err(raw_error(label));
    }
    let string = object
        .get::<JsString>(key)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|cause| raw_error(label).with_source(&cause))?;
    if bytes > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeds its byte limit")));
    }
    budget.add(bytes + 4, target, label)?;
    Ok(Some(
        object
            .get::<String>(key)
            .map_err(|cause| raw_error(label).with_source(&cause))?
            .ok_or_else(|| raw_error(label))?,
    ))
}

fn preflight_array_text(
    array: &Array<'_>,
    index: u32,
    maximum: usize,
    budget: &mut InputBudget,
    target: BudgetTarget,
    label: &str,
) -> BindingResult<()> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|cause| raw_error(label).with_source(&cause))? != ValueType::String
    {
        return Err(raw_error(label));
    }
    let string = array
        .get::<JsString>(index)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|cause| raw_error(label).with_source(&cause))?;
    if bytes > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeds its byte limit")));
    }
    budget.add(bytes + 4, target, label)
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn preflight_bytes_field(
    object: &Object<'_>,
    keys: &[&str],
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(()) };
    if value.is_buffer().map_err(|cause| raw_error("style byte value").with_source(&cause))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let buffer = object
            .get::<Buffer>(key)
            .map_err(|cause| raw_error("style byte value").with_source(&cause))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if buffer.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return budget.add(buffer.len() + 4, target, "style byte value");
    }
    if value.is_typedarray().map_err(|cause| raw_error("style byte value").with_source(&cause))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let bytes = object
            .get::<Uint8Array>(key)
            .map_err(|cause| raw_error("style byte value").with_source(&cause))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if bytes.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return budget.add(bytes.len() + 4, target, "style byte value");
    }
    if !value.is_array().map_err(|cause| raw_error("style byte value").with_source(&cause))? {
        return Err(raw_error("style byte value"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
    let array = object
        .get::<Array>(key)
        .map_err(|cause| raw_error("style byte value").with_source(&cause))?
        .ok_or_else(|| raw_error("style byte value"))?;
    bounded_count(array.len(), MAX_STYLE_INITIAL_BYTES, "style byte value")?;
    budget.add(
        usize::try_from(array.len()).map_err(|_| raw_error("style byte value"))? + 4,
        target,
        "style byte value",
    )
}
