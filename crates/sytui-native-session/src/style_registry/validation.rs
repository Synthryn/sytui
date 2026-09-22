use napi::JsValue;
use napi::bindgen_prelude::{Array, Buffer, Object, Uint8Array, Unknown, ValueType};
use sytui_engine::{
    CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_REGISTRY_REVISION, LayoutLength,
    MAX_STYLE_ENUM_VALUES, MAX_STYLE_INITIAL_BYTES, MAX_STYLE_INITIAL_VALUE_BYTES,
    MAX_STYLE_PROPERTY_NAME_BYTES, PaintColor, StyleCapabilityRequirement, StyleCatalog,
    StyleCatalogAccess, StyleCatalogDependency, StyleCatalogEntry, StyleContextGeneration,
    StyleContextUnknownPolicy, StyleExtensionError, StyleExtensionRegistry, StyleFallbackCategory,
    StyleInheritance, StyleInvalidation, StylePropertyFamily, StyleRegistry, StyleSemanticColor,
    StyleSupport, StyleValue, StyleValueType,
};
use sytui_protocol::Revision;

use super::model::RegistryState;
use crate::{BindingError, BindingResult};

pub(super) fn admit_state(
    state: &RegistryState,
) -> napi::Result<(StyleRegistry, StyleCatalog, StyleExtensionRegistry)> {
    if state.revision != CURRENT_STYLE_REGISTRY_REVISION {
        return Err(BindingError::invalid_input(format!(
            "style registry revision {} is not the current {}",
            state.revision, CURRENT_STYLE_REGISTRY_REVISION
        ))
        .into());
    }
    if state.extension_revision != CURRENT_STYLE_EXTENSION_REVISION {
        return Err(BindingError::invalid_input(format!(
            "style extension revision {} is not the current {}",
            state.extension_revision, CURRENT_STYLE_EXTENSION_REVISION
        ))
        .into());
    }
    if state.properties.iter().any(|property| property.metadata.namespace() != state.namespace)
        || state.ranges.iter().any(|range| range.namespace() != state.namespace)
    {
        return Err(BindingError::invalid_input(
            "style registry extension records must use the registry namespace",
        )
        .into());
    }
    let registry = StyleRegistry::new(
        state.revision,
        state.properties.iter().map(|property| property.metadata.clone()),
        state.ranges.iter().cloned(),
    )
    .map_err(|error| registry_error(&error))?;
    let canonical = canonical_catalog().map_err(|error| registry_error(&error))?;
    let custom_entries = state.properties.iter().map(|property| {
        StyleCatalogEntry::new(
            property.metadata.clone(),
            property.family,
            property.invalidation,
            property.support.clone(),
        )
    });
    let catalog = canonical
        .with_extensions(custom_entries, state.ranges.iter().cloned())
        .map_err(|error| registry_error(&error))?;
    let mut extensions = StyleExtensionRegistry::new(&state.namespace, state.extension_revision)
        .map_err(|error| extension_error(&error))?;
    for utility in state.utilities.iter().cloned() {
        extensions.register_utility(utility).map_err(|error| extension_error(&error))?;
    }
    for variant in state.variants.iter().cloned() {
        extensions.register_variant(variant).map_err(|error| extension_error(&error))?;
    }
    extensions.validate_against(&catalog).map_err(|error| extension_error(&error))?;
    Ok((registry, catalog, extensions))
}

fn canonical_catalog() -> Result<StyleCatalog, sytui_engine::StyleRegistryError> {
    StyleCatalog::canonical().cloned()
}

pub(super) fn registry_error(error: &sytui_engine::StyleRegistryError) -> napi::Error {
    napi::Error::from(BindingError::invalid_input(format!(
        "style registry admission failed: {error}"
    )))
}

pub(super) fn extension_error(error: &StyleExtensionError) -> napi::Error {
    napi::Error::from(BindingError::invalid_input(format!(
        "style extension admission failed: {}",
        error.message()
    )))
}

pub(super) fn parse_value_type(object: &Object<'_>) -> BindingResult<StyleValueType> {
    ensure_record(object, "style value type")?;
    let kind =
        string_value(object, &["kind"], MAX_STYLE_PROPERTY_NAME_BYTES, "style value type kind")?;
    match kind.as_str() {
        "boolean" => Ok(StyleValueType::Boolean),
        "integer" => StyleValueType::integer(
            signed_decimal(
                &string_value(object, &["min"], 64, "style integer minimum")?,
                "style integer minimum",
            )?,
            signed_decimal(
                &string_value(object, &["max"], 64, "style integer maximum")?,
                "style integer maximum",
            )?,
        )
        .map_err(|error| registry_binding_error(&error)),
        "fixed-point" => StyleValueType::fixed_point(
            u8::try_from(number_value(object, &["scale"], "style fixed-point scale")?)
                .map_err(|_| raw_error("style fixed-point scale"))?,
            signed_decimal(
                &string_value(object, &["minRaw", "min_raw"], 64, "style fixed-point minimum")?,
                "style fixed-point minimum",
            )?,
            signed_decimal(
                &string_value(object, &["maxRaw", "max_raw"], 64, "style fixed-point maximum")?,
                "style fixed-point maximum",
            )?,
        )
        .map_err(|error| registry_binding_error(&error)),
        "fraction" => StyleValueType::fraction(
            unsigned_decimal(
                &string_value(
                    object,
                    &["maxDenominator", "max_denominator"],
                    64,
                    "style fraction denominator",
                )?,
                "style fraction denominator",
            )?,
            signed_decimal(
                &string_value(
                    object,
                    &["minNumerator", "min_numerator"],
                    64,
                    "style fraction minimum",
                )?,
                "style fraction minimum",
            )?,
            signed_decimal(
                &string_value(
                    object,
                    &["maxNumerator", "max_numerator"],
                    64,
                    "style fraction maximum",
                )?,
                "style fraction maximum",
            )?,
        )
        .map_err(|error| registry_binding_error(&error)),
        "length" => Ok(StyleValueType::Length {
            max_fixed: number_value(object, &["maxFixed", "max_fixed"], "style length maxFixed")?,
            max_percent: number_value(
                object,
                &["maxPercent", "max_percent"],
                "style length maxPercent",
            )?,
            max_flex_weight: number_value(
                object,
                &["maxFlexWeight", "max_flex_weight"],
                "style length maxFlexWeight",
            )?,
        }),
        "color" => Ok(StyleValueType::Color),
        "semantic-color" => Ok(StyleValueType::SemanticColor),
        "text" => StyleValueType::text(number_value(
            object,
            &["maxBytes", "max_bytes"],
            "style text maxBytes",
        )? as usize)
        .map_err(|error| registry_binding_error(&error)),
        "bytes" => StyleValueType::bytes(number_value(
            object,
            &["maxBytes", "max_bytes"],
            "style bytes maxBytes",
        )? as usize)
        .map_err(|error| registry_binding_error(&error)),
        "enum" => StyleValueType::enumeration(required_strings(
            object,
            &["values"],
            MAX_STYLE_ENUM_VALUES,
            MAX_STYLE_INITIAL_VALUE_BYTES,
        )?)
        .map_err(|error| registry_binding_error(&error)),
        _ => Err(BindingError::invalid_input(format!("style value type {kind} is unsupported"))),
    }
}

pub(crate) fn parse_style_value(object: &Object<'_>) -> BindingResult<StyleValue> {
    ensure_record(object, "style initial value")?;
    let kind =
        string_value(object, &["kind"], MAX_STYLE_PROPERTY_NAME_BYTES, "style initial value kind")?;
    match kind.as_str() {
        "boolean" => Ok(StyleValue::Boolean(required_bool(object, &["value"])?)),
        "integer" => Ok(StyleValue::Integer(signed_decimal(
            &string_value(object, &["value"], 64, "style integer value")?,
            "style integer value",
        )?)),
        "fixed-point" => Ok(StyleValue::fixed_point(
            signed_decimal(
                &string_value(object, &["raw"], 64, "style fixed-point raw value")?,
                "style fixed-point raw value",
            )?,
            u8::try_from(number_value(object, &["scale"], "style fixed-point scale")?)
                .map_err(|_| raw_error("style fixed-point scale"))?,
        )),
        "fraction" => Ok(StyleValue::fraction(
            signed_decimal(
                &string_value(object, &["numerator"], 64, "style fraction numerator")?,
                "style fraction numerator",
            )?,
            unsigned_decimal(
                &string_value(object, &["denominator"], 64, "style fraction denominator")?,
                "style fraction denominator",
            )?,
        )),
        "length" => Ok(StyleValue::Length(parse_length(&required_object(
            object,
            &["value"],
            "style length value",
        )?)?)),
        "color" => Ok(StyleValue::Color(parse_color(&required_object(
            object,
            &["value"],
            "style color value",
        )?)?)),
        "semantic-color" => parse_semantic_color(object, &["value"]),
        "text" => Ok(StyleValue::text(string_value(
            object,
            &["value"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            "style text value",
        )?)),
        "bytes" => Ok(StyleValue::bytes(parse_bytes(object, &["value"])?)),
        "enum" => Ok(StyleValue::enum_member(string_value(
            object,
            &["value"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            "style enum value",
        )?)),
        _ => Err(BindingError::invalid_input(format!(
            "style initial value kind {kind} is unsupported"
        ))),
    }
}

fn parse_length(object: &Object<'_>) -> BindingResult<LayoutLength> {
    let kind = string_value(object, &["kind"], MAX_STYLE_PROPERTY_NAME_BYTES, "style length kind")?;
    match kind.as_str() {
        "fixed" => Ok(LayoutLength::Fixed(number_value(object, &["value"], "style fixed length")?)),
        "percent" => {
            Ok(LayoutLength::Percent(number_value(object, &["value"], "style percent length")?))
        }
        "auto" => Ok(LayoutLength::Auto),
        "flex" => Ok(LayoutLength::Flex {
            grow: number_value(object, &["grow"], "style flex grow")?,
            shrink: number_value(object, &["shrink"], "style flex shrink")?,
        }),
        _ => Err(BindingError::invalid_input(format!("style length kind {kind} is unsupported"))),
    }
}

fn parse_color(object: &Object<'_>) -> BindingResult<PaintColor> {
    Ok(PaintColor::rgba(
        channel(number_value(object, &["red"], "style color red")?, "red")?,
        channel(number_value(object, &["green"], "style color green")?, "green")?,
        channel(number_value(object, &["blue"], "style color blue")?, "blue")?,
        channel(optional_number(object, &["alpha"])?.unwrap_or(255), "alpha")?,
    ))
}

fn parse_semantic_color(object: &Object<'_>, keys: &[&str]) -> BindingResult<StyleValue> {
    let value = required_raw_property(object, keys, "style semantic color value")?;
    match value.get_type().map_err(|_| raw_error("style semantic color value"))? {
        ValueType::String => {
            let text = object
                .get::<String>(keys[0])
                .map_err(|_| raw_error("style semantic color value"))?
                .ok_or_else(|| raw_error("style semantic color value"))?;
            match text.as_str() {
                "terminal-default" => {
                    Ok(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault))
                }
                _ => Err(BindingError::invalid_input("style semantic color value is unsupported")),
            }
        }
        ValueType::Object => {
            let value_object = object
                .get::<Object>(keys[0])
                .map_err(|_| raw_error("style semantic color value"))?
                .ok_or_else(|| raw_error("style semantic color value"))?;
            let kind = string_value(
                &value_object,
                &["kind"],
                MAX_STYLE_PROPERTY_NAME_BYTES,
                "style semantic color kind",
            )?;
            match kind.as_str() {
                "token" => Ok(StyleValue::SemanticColor(
                    StyleSemanticColor::token(string_value(
                        &value_object,
                        &["name"],
                        MAX_STYLE_PROPERTY_NAME_BYTES,
                        "style semantic color token",
                    )?)
                    .map_err(|error| registry_binding_error(&error))?,
                )),
                "rgba" => Ok(StyleValue::Color(parse_color(&value_object)?)),
                _ => Err(BindingError::invalid_input(format!(
                    "style semantic color kind {kind} is unsupported"
                ))),
            }
        }
        _ => Err(raw_error("style semantic color value")),
    }
}

fn parse_bytes(object: &Object<'_>, keys: &[&str]) -> BindingResult<Vec<u8>> {
    let value = required_raw_property(object, keys, "style byte value")?;
    if value.is_buffer().map_err(|_| raw_error("style byte value"))? {
        let key = keys[0];
        let buffer = object
            .get::<Buffer>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if buffer.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return Ok(buffer.to_vec());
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
        return Ok(bytes.to_vec());
    }
    if !value.is_array().map_err(|_| raw_error("style byte value"))? {
        return Err(raw_error("style byte value"));
    }
    let key = keys[0];
    let array = object
        .get::<Array>(key)
        .map_err(|_| raw_error("style byte value"))?
        .ok_or_else(|| raw_error("style byte value"))?;
    bounded_count(array.len(), MAX_STYLE_INITIAL_BYTES, "style byte value")?;
    let mut bytes = Vec::with_capacity(array.len() as usize);
    for index in 0..array.len() {
        let item = array
            .get::<Unknown>(index)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if item.get_type().map_err(|_| raw_error("style byte value"))? != ValueType::Number {
            return Err(raw_error("style byte value"));
        }
        let value = array
            .get::<f64>(index)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if !value.is_finite() || value.fract() != 0.0 || !(0.0..=255.0).contains(&value) {
            return Err(raw_error("style byte value"));
        }
        let byte = value.to_string().parse::<u8>().map_err(|_| raw_error("style byte value"))?;
        bytes.push(byte);
    }
    Ok(bytes)
}

pub(super) fn parse_support(object: &Object<'_>) -> BindingResult<StyleSupport> {
    let Some(value) = optional_raw(object, &["support"])? else {
        return Ok(StyleSupport::Accepted);
    };
    if value.get_type().map_err(|_| raw_error("style property support"))? == ValueType::String {
        let support = string_value(
            object,
            &["support"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            "style property support",
        )?;
        return match support.as_str() {
            "accepted" => Ok(StyleSupport::Accepted),
            "unsupported" => {
                Ok(StyleSupport::Unsupported(String::from("unsupported by the extension contract")))
            }
            _ => Err(BindingError::invalid_input(format!(
                "style property support {support} is unsupported"
            ))),
        };
    }
    let support = object
        .get::<Object>("support")
        .map_err(|_| raw_error("style property support"))?
        .ok_or_else(|| raw_error("style property support"))?;
    let kind = string_value(
        &support,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        "style property support kind",
    )?;
    match kind.as_str() {
        "accepted" => Ok(StyleSupport::Accepted),
        "unsupported" => Ok(StyleSupport::Unsupported(string_value(
            &support,
            &["reason"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            "style property support reason",
        )?)),
        _ => Err(BindingError::invalid_input(format!(
            "style property support {kind} is unsupported"
        ))),
    }
}

pub(super) fn parse_revision(value: &str, label: &str) -> BindingResult<Revision> {
    value.parse().map_err(|_| BindingError::invalid_input(format!("{label} must be major.minor")))
}

pub(super) fn optional_revision(
    object: &Object<'_>,
    keys: &[&str],
) -> BindingResult<Option<Revision>> {
    optional_string(object, keys, 64)?
        .map(|value| parse_revision(&value, "style registry revision"))
        .transpose()
}

pub(super) fn parse_inheritance(value: &str) -> BindingResult<StyleInheritance> {
    match value {
        "inherited" => Ok(StyleInheritance::Inherited),
        "not-inherited" => Ok(StyleInheritance::NotInherited),
        _ => Err(BindingError::invalid_input(format!("style inheritance {value} is unsupported"))),
    }
}

pub(super) fn parse_fallback(value: &str) -> BindingResult<StyleFallbackCategory> {
    match value {
        "composited-media" => Ok(StyleFallbackCategory::CompositedMedia),
        "media" => Ok(StyleFallbackCategory::Media),
        "enhanced-cell" => Ok(StyleFallbackCategory::EnhancedCell),
        "cell" => Ok(StyleFallbackCategory::Cell),
        "unsupported" => Ok(StyleFallbackCategory::Unsupported),
        _ => Err(BindingError::invalid_input(format!("style fallback {value} is unsupported"))),
    }
}

pub(super) fn parse_access(value: &str) -> BindingResult<StyleCatalogAccess> {
    match value {
        "authorable" => Ok(StyleCatalogAccess::Authorable),
        "context-only" => Ok(StyleCatalogAccess::ContextOnly),
        _ => Err(BindingError::invalid_input(format!("style access {value} is unsupported"))),
    }
}

pub(super) fn parse_dependency(value: &str) -> BindingResult<StyleCatalogDependency> {
    match value {
        "none" => Ok(StyleCatalogDependency::None),
        "state" => Ok(StyleCatalogDependency::State),
        "viewport" => Ok(StyleCatalogDependency::Viewport),
        "container" => Ok(StyleCatalogDependency::Container),
        "capability" => Ok(StyleCatalogDependency::Capability),
        "route" => Ok(StyleCatalogDependency::Route),
        "reduced-motion" => Ok(StyleCatalogDependency::ReducedMotion),
        _ => Err(BindingError::invalid_input(format!("style dependency {value} is unsupported"))),
    }
}

pub(super) fn parse_unknown_policy(value: &str) -> BindingResult<StyleContextUnknownPolicy> {
    match value {
        "inactive" => Ok(StyleContextUnknownPolicy::Inactive),
        "not-applicable" => Ok(StyleContextUnknownPolicy::NotApplicable),
        _ => {
            Err(BindingError::invalid_input(format!("style unknown policy {value} is unsupported")))
        }
    }
}

pub(super) fn parse_generation(value: &str) -> BindingResult<StyleContextGeneration> {
    match value {
        "static" => Ok(StyleContextGeneration::Static),
        "frame" => Ok(StyleContextGeneration::Frame),
        "viewport" => Ok(StyleContextGeneration::Viewport),
        "container" => Ok(StyleContextGeneration::Container),
        "capability-profile" => Ok(StyleContextGeneration::CapabilityProfile),
        "route-session" => Ok(StyleContextGeneration::RouteSession),
        _ => Err(BindingError::invalid_input(format!("style generation {value} is unsupported"))),
    }
}

pub(super) fn parse_family(value: &str) -> BindingResult<StylePropertyFamily> {
    match value {
        "sizing" => Ok(StylePropertyFamily::Sizing),
        "flow" => Ok(StylePropertyFamily::Flow),
        "grid" => Ok(StylePropertyFamily::Grid),
        "spacing" => Ok(StylePropertyFamily::Spacing),
        "overflow" => Ok(StylePropertyFamily::Overflow),
        "typography" => Ok(StylePropertyFamily::Typography),
        "terminal-cell" => Ok(StylePropertyFamily::TerminalCell),
        "border" => Ok(StylePropertyFamily::Border),
        "cursor" => Ok(StylePropertyFamily::Cursor),
        "paint" => Ok(StylePropertyFamily::Paint),
        "interaction" => Ok(StylePropertyFamily::Interaction),
        "responsive" => Ok(StylePropertyFamily::Responsive),
        "capability" => Ok(StylePropertyFamily::Capability),
        "route" => Ok(StylePropertyFamily::Route),
        "motion" => Ok(StylePropertyFamily::Motion),
        _ => Err(BindingError::invalid_input(format!(
            "style property family {value} is unsupported"
        ))),
    }
}

pub(super) fn parse_invalidation(value: &str) -> BindingResult<StyleInvalidation> {
    match value {
        "none" => Ok(StyleInvalidation::None),
        "layout" => Ok(StyleInvalidation::Layout),
        "text" => Ok(StyleInvalidation::Text),
        "paint" => Ok(StyleInvalidation::Paint),
        "layout-text" => Ok(StyleInvalidation::LayoutText),
        "layout-paint" => Ok(StyleInvalidation::LayoutPaint),
        "text-paint" => Ok(StyleInvalidation::TextPaint),
        "semantics-hit-test" => Ok(StyleInvalidation::SemanticsHitTest),
        "paint-semantics-hit-test" => Ok(StyleInvalidation::PaintSemanticsHitTest),
        "layout-text-paint" => Ok(StyleInvalidation::LayoutTextPaint),
        "layout-text-paint-semantics-hit-test" => Ok(StyleInvalidation::AllContext),
        _ => Err(BindingError::invalid_input(format!("style invalidation {value} is unsupported"))),
    }
}

pub(super) fn parse_capability(value: &str) -> BindingResult<StyleCapabilityRequirement> {
    match value {
        "none" => Ok(StyleCapabilityRequirement::None),
        "truecolor" => Ok(StyleCapabilityRequirement::TrueColor),
        "mouse" => Ok(StyleCapabilityRequirement::Mouse),
        "pixel-geometry" => Ok(StyleCapabilityRequirement::PixelGeometry),
        "synchronized-output" => Ok(StyleCapabilityRequirement::SynchronizedOutput),
        "media" => Ok(StyleCapabilityRequirement::Media),
        "composited-media" => Ok(StyleCapabilityRequirement::CompositedMedia),
        "interactive-graphics" => Ok(StyleCapabilityRequirement::InteractiveGraphics),
        "remote-session" => Ok(StyleCapabilityRequirement::RemoteSession),
        _ => Err(BindingError::invalid_input(format!("style capability {value} is unsupported"))),
    }
}

pub(super) fn number_value(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<u32> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::Number {
        return Err(raw_error(label));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error(label))?;
    let value =
        object.get::<f64>(key).map_err(|_| raw_error(label))?.ok_or_else(|| raw_error(label))?;
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(raw_error(label));
    }
    value.to_string().parse::<u32>().map_err(|_| raw_error(label))
}

pub(super) fn optional_number(object: &Object<'_>, keys: &[&str]) -> BindingResult<Option<u32>> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(None) };
    if value.get_type().map_err(|_| raw_error("style number"))? != ValueType::Number {
        return Err(raw_error("style number"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style number"))?;
    let value = object
        .get::<f64>(key)
        .map_err(|_| raw_error("style number"))?
        .ok_or_else(|| raw_error("style number"))?;
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(raw_error("style number"));
    }
    value.to_string().parse::<u32>().map(Some).map_err(|_| raw_error("style number"))
}

pub(super) fn required_bool(object: &Object<'_>, keys: &[&str]) -> BindingResult<bool> {
    let value = required_raw_property(object, keys, "style boolean value")?;
    if value.get_type().map_err(|_| raw_error("style boolean value"))? != ValueType::Boolean {
        return Err(raw_error("style boolean value"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style boolean value"))?;
    object
        .get::<bool>(key)
        .map_err(|_| raw_error("style boolean value"))?
        .ok_or_else(|| raw_error("style boolean value"))
}

fn channel(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| {
        BindingError::invalid_input(format!("style color {label} channel is out of range"))
    })
}

pub(super) fn signed_decimal(value: &str, label: &str) -> BindingResult<i64> {
    if value.is_empty() || value.len() > 64 || (value.starts_with('+')) {
        return Err(BindingError::invalid_input(format!("{label} must be a decimal string")));
    }
    let negative = value.starts_with('-');
    let digits = if negative { &value[1..] } else { value };
    if digits.is_empty()
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
        || (digits.len() > 1 && digits.starts_with('0'))
    {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    let parsed = value.parse::<i64>().map_err(|_| {
        BindingError::invalid_input(format!("{label} is outside the signed 64-bit range"))
    })?;
    if parsed.to_string() != value {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    Ok(parsed)
}

pub(super) fn unsigned_decimal(value: &str, label: &str) -> BindingResult<u64> {
    if value.is_empty()
        || value.len() > 64
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    let parsed = value.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(format!("{label} is outside the unsigned 64-bit range"))
    })?;
    if parsed.to_string() != value {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    Ok(parsed)
}

pub(super) fn ensure_record(object: &Object<'_>, label: &str) -> BindingResult<()> {
    if object.is_array().map_err(|_| raw_error(label))? {
        Err(BindingError::invalid_input(format!("{label} must be a plain object")))
    } else {
        Ok(())
    }
}

pub(super) fn present_key<'a>(
    object: &Object<'_>,
    keys: &'a [&'a str],
) -> BindingResult<Option<&'a str>> {
    for key in keys {
        let Some(value) = object.get::<Unknown>(key).map_err(|_| raw_error(key))? else {
            continue;
        };
        return match value.get_type().map_err(|_| raw_error(key))? {
            ValueType::Null | ValueType::Undefined => Ok(None),
            _ => Ok(Some(key)),
        };
    }
    Ok(None)
}

pub(super) fn optional_raw<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Unknown<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    object.get::<Unknown>(key).map_err(|_| raw_error(key))
}

pub(super) fn required_raw_property<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Unknown<'env>> {
    optional_raw(object, keys)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}

pub(super) fn optional_string(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value =
        object.get::<Unknown>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if value.get_type().map_err(|_| raw_error(keys[0]))? != ValueType::String {
        return Err(raw_error(keys[0]));
    }
    let text =
        object.get::<String>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if text.len() > maximum {
        return Err(BindingError::invalid_input(format!("{key} exceeds its byte limit")));
    }
    Ok(Some(text))
}

pub(super) fn string_value(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    label: &str,
) -> BindingResult<String> {
    optional_string(object, keys, maximum)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}

pub(super) fn optional_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Object<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value =
        object.get::<Unknown>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if value.get_type().map_err(|_| raw_error(keys[0]))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error(keys[0]))?
    {
        return Err(raw_error(keys[0]));
    }
    Ok(Some(object.get::<Object>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?))
}

pub(super) fn required_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Object<'env>> {
    optional_object(object, keys)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}

pub(super) fn optional_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Array<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value =
        object.get::<Unknown>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if !value.is_array().map_err(|_| raw_error(keys[0]))? {
        return Err(raw_error(keys[0]));
    }
    Ok(Some(object.get::<Array>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?))
}

pub(super) fn array_object<'env>(
    array: &Array<'env>,
    index: u32,
    label: &str,
) -> BindingResult<Object<'env>> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error(label))?
    {
        return Err(raw_error(label));
    }
    array.get::<Object>(index).map_err(|_| raw_error(label))?.ok_or_else(|| raw_error(label))
}

pub(super) fn optional_strings(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    text_maximum: usize,
) -> BindingResult<Vec<String>> {
    let Some(array) = optional_array(object, keys)? else { return Ok(Vec::new()) };
    bounded_count(array.len(), maximum, keys[0])?;
    (0..array.len())
        .map(|index| {
            let value = array
                .get::<Unknown>(index)
                .map_err(|_| raw_error(keys[0]))?
                .ok_or_else(|| raw_error(keys[0]))?;
            if value.get_type().map_err(|_| raw_error(keys[0]))? != ValueType::String {
                return Err(raw_error(keys[0]));
            }
            let key = keys[0];
            let text = array
                .get::<String>(index)
                .map_err(|_| raw_error(key))?
                .ok_or_else(|| raw_error(key))?;
            if text.len() > text_maximum {
                return Err(BindingError::invalid_input(format!("{key} exceeds its byte limit")));
            }
            Ok(text)
        })
        .collect()
}

pub(super) fn required_strings(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    text_maximum: usize,
) -> BindingResult<Vec<String>> {
    let values = optional_strings(object, keys, maximum, text_maximum)?;
    if values.is_empty() {
        Err(BindingError::invalid_input(format!("{} is required", keys[0])))
    } else {
        Ok(values)
    }
}

pub(super) fn bounded_count(value: u32, maximum: usize, label: &str) -> BindingResult<()> {
    if usize::try_from(value).unwrap_or(usize::MAX) > maximum {
        Err(BindingError::invalid_input(format!("{label} count exceeds its limit")))
    } else {
        Ok(())
    }
}

pub(super) fn raw_error(label: &str) -> BindingError {
    BindingError::invalid_input(format!("{label} is malformed"))
}

pub(super) fn registry_binding_error(error: &sytui_engine::StyleRegistryError) -> BindingError {
    BindingError::invalid_input(format!("style registry admission failed: {error}"))
}

pub(super) fn extension_binding_error(error: &StyleExtensionError) -> BindingError {
    BindingError::invalid_input(format!("style extension admission failed: {}", error.message()))
}
