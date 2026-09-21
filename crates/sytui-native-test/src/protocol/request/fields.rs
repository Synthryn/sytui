use super::super::{MAX_DRAIN, MAX_FRAME_CELLS, MAX_FRAME_DIMENSION, Map, RequestError, Value};

pub(crate) fn take_alias(
    object: &mut Map<String, Value>,
    names: &[&str],
    label: &str,
) -> Result<Option<Value>, RequestError> {
    let present = names.iter().filter(|name| object.contains_key(**name)).count();
    if present > 1 {
        return Err(RequestError::invalid(format!(
            "request {label} aliases are mutually exclusive"
        )));
    }
    Ok(names.iter().find_map(|name| object.remove(*name)))
}
pub(crate) fn required_string(
    object: &Map<String, Value>,
    name: &str,
) -> Result<String, RequestError> {
    string_field(object, name)
        .map(str::to_owned)
        .ok_or_else(|| RequestError::invalid(format!("{name} must be a string")))
}
pub(crate) fn required_string_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<String, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| RequestError::invalid(format!("{primary} must be a string")))
}
pub(crate) fn take_string(
    object: &mut Map<String, Value>,
    names: &[&str],
    label: &str,
    maximum: usize,
    allow_empty: bool,
) -> Result<String, RequestError> {
    let value = take_alias(object, names, label)?
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(|| RequestError::invalid(format!("{label} must be a string")))?;
    if (!allow_empty && value.is_empty())
        || value.len() > maximum
        || value.chars().any(char::is_control)
    {
        return Err(RequestError::invalid(format!("{label} is outside its bound")));
    }
    Ok(value)
}
pub(crate) fn string_field<'a>(object: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    object.get(name).and_then(Value::as_str)
}
pub(crate) fn optional_string(
    object: &Map<String, Value>,
    name: &str,
) -> Result<Option<String>, RequestError> {
    object
        .get(name)
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| RequestError::invalid(format!("{name} must be a string")))
                .and_then(|value| {
                    if value.len() > 65_536 || value.chars().any(char::is_control) {
                        Err(RequestError::invalid(format!("{name} is outside its bound")))
                    } else {
                        Ok(value)
                    }
                })
        })
        .transpose()
}
pub(crate) fn optional_string_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<Option<String>, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| RequestError::invalid(format!("{primary} must be a string")))
        })
        .transpose()
}
pub(crate) fn optional_bool_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<Option<bool>, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .map(|value| {
            value
                .as_bool()
                .ok_or_else(|| RequestError::invalid(format!("{primary} must be a boolean")))
        })
        .transpose()
}
pub(crate) fn u32_field(object: &Map<String, Value>, name: &str) -> Result<u32, RequestError> {
    object
        .get(name)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(|| RequestError::invalid(format!("{name} must be a uint32")))
}
pub(crate) fn u32_field_or(
    object: &Map<String, Value>,
    name: &str,
    fallback: u32,
) -> Result<u32, RequestError> {
    object.get(name).map_or(Ok(fallback), |value| {
        value
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .ok_or_else(|| RequestError::invalid(format!("{name} must be a uint32")))
    })
}
pub(crate) fn drain_limit(value: Option<&Value>) -> Result<u32, RequestError> {
    let value = value.map_or(Ok(MAX_DRAIN), |value| {
        value
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .ok_or_else(|| RequestError::invalid("drain maximum must be a uint32"))
    })?;
    if value > MAX_DRAIN {
        return Err(RequestError::invalid("drain maximum exceeds its bound"));
    }
    Ok(value)
}
pub(crate) fn check_dimensions(columns: u32, rows: u32) -> Result<(), RequestError> {
    if columns == 0 || rows == 0 || columns > MAX_FRAME_DIMENSION || rows > MAX_FRAME_DIMENSION {
        return Err(RequestError::invalid("frame dimensions exceed their bound"));
    }
    let cells = usize::try_from(columns)
        .ok()
        .and_then(|columns| usize::try_from(rows).ok().and_then(|rows| columns.checked_mul(rows)))
        .ok_or_else(|| RequestError::invalid("frame dimensions overflow"))?;
    if cells > MAX_FRAME_CELLS {
        return Err(RequestError::invalid("frame cell count exceeds its bound"));
    }
    Ok(())
}
