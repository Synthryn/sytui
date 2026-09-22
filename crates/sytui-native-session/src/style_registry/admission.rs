use napi::bindgen_prelude::{Array, Buffer, Object, Uint8Array, Unknown, ValueType};
use napi::{JsString, JsValue};
use sytui_engine::{
    CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_REGISTRY_REVISION, MAX_CLASS_NAME_LENGTH,
    MAX_STYLE_ENUM_VALUES, MAX_STYLE_EXTENSION_NAME_BYTES, MAX_STYLE_EXTENSION_RANGES,
    MAX_STYLE_EXTENSION_UTILITIES, MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES,
    MAX_STYLE_EXTENSION_VARIANTS, MAX_STYLE_INITIAL_BYTES, MAX_STYLE_INITIAL_VALUE_BYTES,
    MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES, MAX_STYLE_REGISTRY_BYTES,
    MAX_STYLE_REGISTRY_ENTRIES, StyleExtensionProperty, StyleExtensionRange, StylePropertyId,
    StyleRegistryEntry, StyleUtilityDefinition, StyleVariantDefinition, StyleVariantSource,
};

use super::model::{ParsedRegistration, PropertyRecord};
use super::validation::{
    array_object, bounded_count, ensure_record, number_value, optional_array, optional_number,
    optional_object, optional_raw, optional_revision, optional_string, optional_strings,
    parse_access, parse_capability, parse_dependency, parse_fallback, parse_family,
    parse_generation, parse_inheritance, parse_invalidation, parse_style_value, parse_support,
    parse_unknown_policy, parse_value_type, present_key, raw_error, registry_binding_error,
    required_object, string_value,
};
use crate::{BindingError, BindingResult};

pub(super) const MAX_STYLE_REGISTRY_INPUT_BYTES: usize = MAX_STYLE_REGISTRY_BYTES;

pub(super) const MAX_STYLE_EXTENSION_INPUT_BYTES: usize = sytui_engine::MAX_STYLE_EXTENSION_BYTES;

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

fn preflight_registration(object: &Object<'_>) -> BindingResult<()> {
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
        "semantic-color" => {
            let Some(value) = optional_raw(object, &["value"])? else { return Ok(()) };
            if value.get_type().map_err(|_| raw_error("style semantic color value"))?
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
        }
        "bytes" => {
            preflight_bytes_field(object, &["value"], budget, target)?;
        }
        _ => {}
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
        match property.get_type().map_err(|_| raw_error("style utility property"))? {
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
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::String {
        return Err(raw_error(label));
    }
    let string = object
        .get::<JsString>(key)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|_| raw_error(label))?;
    if bytes > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeds its byte limit")));
    }
    budget.add(bytes + 4, target, label)?;
    Ok(Some(
        object.get::<String>(key).map_err(|_| raw_error(label))?.ok_or_else(|| raw_error(label))?,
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
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::String {
        return Err(raw_error(label));
    }
    let string = array
        .get::<JsString>(index)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|_| raw_error(label))?;
    if bytes > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeds its byte limit")));
    }
    budget.add(bytes + 4, target, label)
}

fn preflight_bytes_field(
    object: &Object<'_>,
    keys: &[&str],
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(()) };
    if value.is_buffer().map_err(|_| raw_error("style byte value"))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let buffer = object
            .get::<Buffer>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if buffer.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return budget.add(buffer.len() + 4, target, "style byte value");
    }
    if value.is_typedarray().map_err(|_| raw_error("style byte value"))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let bytes = object
            .get::<Uint8Array>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if bytes.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return budget.add(bytes.len() + 4, target, "style byte value");
    }
    if !value.is_array().map_err(|_| raw_error("style byte value"))? {
        return Err(raw_error("style byte value"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
    let array = object
        .get::<Array>(key)
        .map_err(|_| raw_error("style byte value"))?
        .ok_or_else(|| raw_error("style byte value"))?;
    bounded_count(array.len(), MAX_STYLE_INITIAL_BYTES, "style byte value")?;
    budget.add(
        usize::try_from(array.len()).map_err(|_| raw_error("style byte value"))? + 4,
        target,
        "style byte value",
    )
}

pub(super) fn parse_registration(object: &Object<'_>) -> BindingResult<ParsedRegistration> {
    preflight_registration(object)?;
    let namespace = optional_string(object, &["namespace"], MAX_STYLE_NAMESPACE_BYTES)?;
    let revision = optional_revision(object, &["revision", "registryRevision"])?;
    let extension_revision =
        optional_revision(object, &["extensionRevision", "extension_revision"])?;
    if revision.is_some_and(|value| value != CURRENT_STYLE_REGISTRY_REVISION) {
        return Err(BindingError::invalid_input(format!(
            "style registry revision is not the current {CURRENT_STYLE_REGISTRY_REVISION}"
        )));
    }
    if extension_revision.is_some_and(|value| value != CURRENT_STYLE_EXTENSION_REVISION) {
        return Err(BindingError::invalid_input(format!(
            "style extension revision is not the current {CURRENT_STYLE_EXTENSION_REVISION}"
        )));
    }
    let ranges = parse_ranges(object)?;
    let mut properties = parse_properties(object)?;
    let mut utilities = parse_utilities(object)?;
    let mut variants = parse_variants(object)?;
    if let Some(property) = optional_object(object, &["property"])? {
        properties.push(parse_property(&property)?);
    }
    if let Some(utility) = optional_object(object, &["utility"])? {
        utilities.push(parse_utility(&utility)?);
    }
    if let Some(variant) = optional_object(object, &["variant"])? {
        variants.push(parse_variant(&variant)?);
    }
    if namespace.is_none()
        && properties.iter().any(|property| property.metadata.namespace().is_empty())
    {
        return Err(BindingError::invalid_input("style registry namespace is required"));
    }
    Ok(ParsedRegistration {
        namespace,
        revision,
        extension_revision,
        ranges,
        properties,
        utilities,
        variants,
    })
}

fn parse_ranges(object: &Object<'_>) -> BindingResult<Vec<StyleExtensionRange>> {
    let Some(array) = optional_array(object, &["extensionRanges", "extension_ranges", "ranges"])?
    else {
        return Ok(Vec::new());
    };
    bounded_count(array.len(), MAX_STYLE_EXTENSION_RANGES, "style extension range")?;
    let mut ranges = Vec::with_capacity(array.len() as usize);
    for index in 0..array.len() {
        let value = array_object(&array, index, "style extension range")?;
        let namespace = string_value(
            &value,
            &["namespace"],
            MAX_STYLE_NAMESPACE_BYTES,
            "style extension range namespace",
        )?;
        let start = number_value(&value, &["start"], "style extension range start")?;
        let end = number_value(&value, &["end"], "style extension range end")?;
        ranges.push(
            StyleExtensionRange::new(namespace, start, end)
                .map_err(|error| registry_binding_error(&error))?,
        );
    }
    Ok(ranges)
}

fn parse_properties(object: &Object<'_>) -> BindingResult<Vec<PropertyRecord>> {
    let Some(array) = optional_array(object, &["properties", "entries"])? else {
        return Ok(Vec::new());
    };
    bounded_count(array.len(), MAX_STYLE_REGISTRY_ENTRIES, "style registry property")?;
    let mut properties = Vec::with_capacity(array.len() as usize);
    for index in 0..array.len() {
        properties.push(parse_property(&array_object(&array, index, "style registry property")?)?);
    }
    Ok(properties)
}

fn parse_property(object: &Object<'_>) -> BindingResult<PropertyRecord> {
    ensure_record(object, "style registry property")?;
    let id = number_value(object, &["id"], "style property id")?;
    if id == 0 {
        return Err(BindingError::invalid_input("style property id is outside its range"));
    }
    let namespace = string_value(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        "style property namespace",
    )?;
    let name =
        string_value(object, &["name"], MAX_STYLE_PROPERTY_NAME_BYTES, "style property name")?;
    let value_type = parse_value_type(&required_object(
        object,
        &["valueType", "value_type"],
        "style property value type",
    )?)?;
    let initial_value = parse_style_value(&required_object(
        object,
        &["initialValue", "initial_value", "defaultValue"],
        "style property initial value",
    )?)?;
    let inheritance = parse_inheritance(
        optional_string(object, &["inheritance"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("not-inherited"),
    )?;
    let fallback = parse_fallback(
        optional_string(object, &["fallback"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("cell"),
    )?;
    let access = parse_access(
        optional_string(object, &["access"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("authorable"),
    )?;
    let dependency = parse_dependency(
        optional_string(object, &["dependency"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("none"),
    )?;
    let unknown_policy = parse_unknown_policy(
        optional_string(
            object,
            &["unknownPolicy", "unknown_policy"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
        )?
        .as_deref()
        .unwrap_or("not-applicable"),
    )?;
    let generation = parse_generation(
        optional_string(object, &["generation"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("static"),
    )?;
    let family = parse_family(
        optional_string(object, &["family"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("paint"),
    )?;
    let invalidation = parse_invalidation(
        optional_string(object, &["invalidation"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("paint"),
    )?;
    let support = parse_support(object)?;
    let id = StylePropertyId::new(id).map_err(|error| registry_binding_error(&error))?;
    let metadata = StyleRegistryEntry::new(
        id,
        namespace,
        name,
        value_type,
        initial_value,
        inheritance,
        fallback,
    )
    .map_err(|error| registry_binding_error(&error))?
    .with_context(access, dependency, unknown_policy, generation)
    .map_err(|error| registry_binding_error(&error))?;
    Ok(PropertyRecord { metadata, family, invalidation, support })
}

fn parse_utilities(object: &Object<'_>) -> BindingResult<Vec<StyleUtilityDefinition>> {
    let Some(array) = optional_array(object, &["utilities"])? else { return Ok(Vec::new()) };
    bounded_count(array.len(), MAX_STYLE_EXTENSION_UTILITIES, "style extension utility")?;
    (0..array.len())
        .map(|index| parse_utility(&array_object(&array, index, "style extension utility")?))
        .collect()
}

fn parse_utility(object: &Object<'_>) -> BindingResult<StyleUtilityDefinition> {
    ensure_record(object, "style extension utility")?;
    let name = string_value(
        object,
        &["name", "utility"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        "style extension utility name",
    )?;
    let property = optional_property(object)?;
    let value = optional_string(object, &["value"], MAX_STYLE_EXTENSION_VALUE_BYTES)?;
    let expansion = optional_string(object, &["expansion"], MAX_CLASS_NAME_LENGTH)?;
    let values = optional_strings(
        object,
        &["values"],
        MAX_STYLE_EXTENSION_VALUES,
        MAX_STYLE_EXTENSION_VALUE_BYTES,
    )?;
    let mut definition = if let Some(expansion) = expansion {
        StyleUtilityDefinition::alias(name, expansion)
    } else if let Some(property) = property {
        StyleUtilityDefinition::new(name, property)
    } else {
        return Err(BindingError::invalid_input(
            "custom utility must declare a property or alias expansion",
        ));
    };
    if let Some(value) = value {
        definition = definition.with_value(value);
    }
    if !values.is_empty() {
        definition = definition.with_values(values);
    }
    Ok(definition)
}

fn parse_variants(object: &Object<'_>) -> BindingResult<Vec<StyleVariantDefinition>> {
    let Some(array) = optional_array(object, &["variants"])? else { return Ok(Vec::new()) };
    bounded_count(array.len(), MAX_STYLE_EXTENSION_VARIANTS, "style extension variant")?;
    (0..array.len())
        .map(|index| parse_variant(&array_object(&array, index, "style extension variant")?))
        .collect()
}

fn parse_variant(object: &Object<'_>) -> BindingResult<StyleVariantDefinition> {
    ensure_record(object, "style extension variant")?;
    let name = string_value(
        object,
        &["name", "prefix"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        "style extension variant name",
    )?;
    let source = required_object(object, &["source"], "style extension variant source")?;
    let kind = string_value(
        &source,
        &["kind", "type"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        "style extension variant source kind",
    )?;
    let source = match kind.as_str() {
        "catalog" | "alias" => StyleVariantSource::Catalog(string_value(
            &source,
            &["catalog", "prefix", "name"],
            MAX_STYLE_EXTENSION_NAME_BYTES,
            "style extension variant catalog source",
        )?),
        "context" => StyleVariantSource::Context {
            property: StylePropertyId::new(number_value(
                &source,
                &["property", "id"],
                "style extension variant context property",
            )?)
            .map_err(|error| registry_binding_error(&error))?,
            value: parse_style_value(&required_object(
                &source,
                &["value"],
                "style extension variant context value",
            )?)?,
        },
        "capability" => StyleVariantSource::Capability(parse_capability(&string_value(
            &source,
            &["capability"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            "style extension variant capability",
        )?)?),
        "selector" => StyleVariantSource::Selector(string_value(
            &source,
            &["selector"],
            MAX_STYLE_EXTENSION_VALUE_BYTES,
            "style extension variant selector",
        )?),
        _ => {
            return Err(BindingError::invalid_input(format!(
                "style extension variant source kind {kind} is unsupported"
            )));
        }
    };
    Ok(StyleVariantDefinition::new(name, source))
}

fn optional_property(object: &Object<'_>) -> BindingResult<Option<StyleExtensionProperty>> {
    let Some(value) = optional_raw(object, &["property"])? else { return Ok(None) };
    match value.get_type().map_err(|_| raw_error("style utility property"))? {
        ValueType::String => Ok(Some(StyleExtensionProperty::Name(
            object
                .get::<String>("property")
                .map_err(|_| raw_error("style utility property"))?
                .ok_or_else(|| raw_error("style utility property"))?,
        ))),
        ValueType::Number => Ok(Some(StyleExtensionProperty::Id(
            StylePropertyId::new(number_value(object, &["property"], "style utility property")?)
                .map_err(|error| registry_binding_error(&error))?,
        ))),
        ValueType::Object => {
            let reference = object
                .get::<Object>("property")
                .map_err(|_| raw_error("style utility property"))?
                .ok_or_else(|| raw_error("style utility property"))?;
            if let Some(id) = optional_number(&reference, &["id"])? {
                return Ok(Some(StyleExtensionProperty::Id(
                    StylePropertyId::new(id).map_err(|error| registry_binding_error(&error))?,
                )));
            }
            if let Some(name) =
                optional_string(&reference, &["name"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            {
                return Ok(Some(StyleExtensionProperty::Name(name)));
            }
            Err(raw_error("style utility property"))
        }
        _ => Err(raw_error("style utility property")),
    }
}
