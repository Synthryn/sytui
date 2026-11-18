//! Typed field readers for registry objects: numbers, decimals, booleans and raw values.

use napi::JsValue;
use napi::bindgen_prelude::{Array, Object, Unknown, ValueType};
use sytui_engine::StyleExtensionError;

use crate::{BindingError, BindingResult};

pub(in crate::style_registry) fn number_value(
    object: &Object<'_>,
    keys: &[&str],
    label: &str,
) -> BindingResult<u32> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|cause| raw_error(label).with_source(&cause))? != ValueType::Number
    {
        return Err(raw_error(label));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error(label))?;
    let value = object
        .get::<f64>(key)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))?;
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(raw_error(label));
    }
    value.to_string().parse::<u32>().map_err(|cause| raw_error(label).with_source(&cause))
}

pub(in crate::style_registry) fn optional_number(
    object: &Object<'_>,
    keys: &[&str],
) -> BindingResult<Option<u32>> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(None) };
    if value.get_type().map_err(|cause| raw_error("style number").with_source(&cause))?
        != ValueType::Number
    {
        return Err(raw_error("style number"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style number"))?;
    let value = object
        .get::<f64>(key)
        .map_err(|cause| raw_error("style number").with_source(&cause))?
        .ok_or_else(|| raw_error("style number"))?;
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(raw_error("style number"));
    }
    value
        .to_string()
        .parse::<u32>()
        .map(Some)
        .map_err(|cause| raw_error("style number").with_source(&cause))
}

pub(in crate::style_registry) fn required_bool(
    object: &Object<'_>,
    keys: &[&str],
) -> BindingResult<bool> {
    let value = required_raw_property(object, keys, "style boolean value")?;
    if value.get_type().map_err(|cause| raw_error("style boolean value").with_source(&cause))?
        != ValueType::Boolean
    {
        return Err(raw_error("style boolean value"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style boolean value"))?;
    object
        .get::<bool>(key)
        .map_err(|cause| raw_error("style boolean value").with_source(&cause))?
        .ok_or_else(|| raw_error("style boolean value"))
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn channel(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| {
        BindingError::invalid_input(format!("style color {label} channel is out of range"))
    })
}

pub(in crate::style_registry) fn signed_decimal(value: &str, label: &str) -> BindingResult<i64> {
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
    let parsed = value.parse::<i64>().map_err(|cause| {
        ({ BindingError::invalid_input(format!("{label} is outside the signed 64-bit range")) })
            .with_source(&cause)
    })?;
    if parsed.to_string() != value {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    Ok(parsed)
}

pub(in crate::style_registry) fn unsigned_decimal(value: &str, label: &str) -> BindingResult<u64> {
    if value.is_empty()
        || value.len() > 64
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    let parsed = value.parse::<u64>().map_err(|cause| {
        ({ BindingError::invalid_input(format!("{label} is outside the unsigned 64-bit range")) })
            .with_source(&cause)
    })?;
    if parsed.to_string() != value {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    Ok(parsed)
}

pub(in crate::style_registry) fn ensure_record(
    object: &Object<'_>,
    label: &str,
) -> BindingResult<()> {
    if object.is_array().map_err(|cause| raw_error(label).with_source(&cause))? {
        Err(BindingError::invalid_input(format!("{label} must be a plain object")))
    } else {
        Ok(())
    }
}

pub(in crate::style_registry) fn present_key<'a>(
    object: &Object<'_>,
    keys: &'a [&'a str],
) -> BindingResult<Option<&'a str>> {
    for key in keys {
        let Some(value) =
            object.get::<Unknown>(key).map_err(|cause| raw_error(key).with_source(&cause))?
        else {
            continue;
        };
        return match value.get_type().map_err(|cause| raw_error(key).with_source(&cause))? {
            ValueType::Null | ValueType::Undefined => Ok(None),
            _ => Ok(Some(key)),
        };
    }
    Ok(None)
}

pub(in crate::style_registry) fn optional_raw<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Unknown<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    object.get::<Unknown>(key).map_err(|cause| raw_error(key).with_source(&cause))
}

pub(in crate::style_registry) fn required_raw_property<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Unknown<'env>> {
    optional_raw(object, keys)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}

pub(in crate::style_registry) fn optional_string(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| raw_error(key).with_source(&cause))?
        .ok_or_else(|| raw_error(key))?;
    if value.get_type().map_err(|cause| raw_error(keys[0]).with_source(&cause))?
        != ValueType::String
    {
        return Err(raw_error(keys[0]));
    }
    let text = object
        .get::<String>(key)
        .map_err(|cause| raw_error(key).with_source(&cause))?
        .ok_or_else(|| raw_error(key))?;
    if text.len() > maximum {
        return Err(BindingError::invalid_input(format!("{key} exceeds its byte limit")));
    }
    Ok(Some(text))
}

pub(in crate::style_registry) fn string_value(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    label: &str,
) -> BindingResult<String> {
    optional_string(object, keys, maximum)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}

pub(in crate::style_registry) fn optional_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Object<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| raw_error(key).with_source(&cause))?
        .ok_or_else(|| raw_error(key))?;
    if value.get_type().map_err(|cause| raw_error(keys[0]).with_source(&cause))?
        != ValueType::Object
        || value.is_array().map_err(|cause| raw_error(keys[0]).with_source(&cause))?
    {
        return Err(raw_error(keys[0]));
    }
    Ok(Some(
        object
            .get::<Object>(key)
            .map_err(|cause| raw_error(key).with_source(&cause))?
            .ok_or_else(|| raw_error(key))?,
    ))
}

pub(in crate::style_registry) fn required_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Object<'env>> {
    optional_object(object, keys)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}

pub(in crate::style_registry) fn optional_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Array<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| raw_error(key).with_source(&cause))?
        .ok_or_else(|| raw_error(key))?;
    if !value.is_array().map_err(|cause| raw_error(keys[0]).with_source(&cause))? {
        return Err(raw_error(keys[0]));
    }
    Ok(Some(
        object
            .get::<Array>(key)
            .map_err(|cause| raw_error(key).with_source(&cause))?
            .ok_or_else(|| raw_error(key))?,
    ))
}

pub(in crate::style_registry) fn array_object<'env>(
    array: &Array<'env>,
    index: u32,
    label: &str,
) -> BindingResult<Object<'env>> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|cause| raw_error(label).with_source(&cause))? != ValueType::Object
        || value.is_array().map_err(|cause| raw_error(label).with_source(&cause))?
    {
        return Err(raw_error(label));
    }
    array
        .get::<Object>(index)
        .map_err(|cause| raw_error(label).with_source(&cause))?
        .ok_or_else(|| raw_error(label))
}

pub(in crate::style_registry) fn optional_strings(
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
                .map_err(|cause| raw_error(keys[0]).with_source(&cause))?
                .ok_or_else(|| raw_error(keys[0]))?;
            if value.get_type().map_err(|cause| raw_error(keys[0]).with_source(&cause))?
                != ValueType::String
            {
                return Err(raw_error(keys[0]));
            }
            let key = keys[0];
            let text = array
                .get::<String>(index)
                .map_err(|cause| raw_error(key).with_source(&cause))?
                .ok_or_else(|| raw_error(key))?;
            if text.len() > text_maximum {
                return Err(BindingError::invalid_input(format!("{key} exceeds its byte limit")));
            }
            Ok(text)
        })
        .collect()
}

pub(in crate::style_registry) fn required_strings(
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

pub(in crate::style_registry) fn bounded_count(
    value: u32,
    maximum: usize,
    label: &str,
) -> BindingResult<()> {
    if usize::try_from(value).unwrap_or(usize::MAX) > maximum {
        Err(BindingError::invalid_input(format!("{label} count exceeds its limit")))
    } else {
        Ok(())
    }
}

pub(in crate::style_registry) fn raw_error(label: &str) -> BindingError {
    BindingError::invalid_input(format!("{label} is malformed"))
}

pub(in crate::style_registry) fn registry_binding_error(
    error: &sytui_engine::StyleRegistryError,
) -> BindingError {
    BindingError::invalid_input(format!("style registry admission failed: {error}"))
}

pub(in crate::style_registry) fn extension_binding_error(
    error: &StyleExtensionError,
) -> BindingError {
    BindingError::invalid_input(format!("style extension admission failed: {}", error.message()))
}
