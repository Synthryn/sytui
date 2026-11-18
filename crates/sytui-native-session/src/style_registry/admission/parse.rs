//! Parsing of a registry registration: ranges, properties, utilities and variants.

use napi::bindgen_prelude::{Object, ValueType};
use sytui_engine::{
    CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_REGISTRY_REVISION, MAX_CLASS_NAME_LENGTH,
    MAX_STYLE_EXTENSION_NAME_BYTES, MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS,
    MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES, MAX_STYLE_REGISTRY_ENTRIES,
    StyleExtensionProperty, StyleExtensionRange, StylePropertyId, StyleRegistryEntry,
    StyleUtilityDefinition, StyleVariantDefinition, StyleVariantSource,
};

use super::super::model::{ParsedRegistration, PropertyRecord};
use super::super::validation::{
    array_object, bounded_count, ensure_record, number_value, optional_array, optional_number,
    optional_object, optional_raw, optional_revision, optional_string, optional_strings,
    parse_access, parse_capability, parse_dependency, parse_fallback, parse_family,
    parse_generation, parse_inheritance, parse_invalidation, parse_style_value, parse_support,
    parse_unknown_policy, parse_value_type, raw_error, registry_binding_error, required_object,
    string_value,
};
use super::preflight::preflight_registration;
use crate::{BindingError, BindingResult};

pub(in crate::style_registry) fn parse_registration(
    object: &Object<'_>,
) -> BindingResult<ParsedRegistration> {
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
    match value
        .get_type()
        .map_err(|cause| raw_error("style utility property").with_source(&cause))?
    {
        ValueType::String => Ok(Some(StyleExtensionProperty::Name(
            object
                .get::<String>("property")
                .map_err(|cause| raw_error("style utility property").with_source(&cause))?
                .ok_or_else(|| raw_error("style utility property"))?,
        ))),
        ValueType::Number => Ok(Some(StyleExtensionProperty::Id(
            StylePropertyId::new(number_value(object, &["property"], "style utility property")?)
                .map_err(|error| registry_binding_error(&error))?,
        ))),
        ValueType::Object => {
            let reference = object
                .get::<Object>("property")
                .map_err(|cause| raw_error("style utility property").with_source(&cause))?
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
