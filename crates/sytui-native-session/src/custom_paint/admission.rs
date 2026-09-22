use super::validation::{
    cast_string, fits_i32, fits_u32, limit_error, parse_identifier_value, raw_error,
};
use super::{
    Array, BindingError, BindingResult, JsNumber, JsObjectValue, JsString, JsValue,
    MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
    MAX_CUSTOM_PAINT_TEXT_BYTES, Object, PROTOCOL_CUSTOM_PAINT_DIMENSION, RawCellFallback,
    RawColor, RawFallback, RawMutation, RawNode, RawNumber, RawPathCommand, RawPayload, RawPoint,
    RawRect, RawRegistration, RawSemantics, RawString, Unknown, ValueType,
};

/// Check and retain a raw retained custom-paint mutation before typed N-API conversion.
pub fn preflight_mutation<'env>(object: &Object<'env>) -> BindingResult<RawMutation<'env>> {
    ensure_record(object, "custom paint mutation")?;
    let session = bounded_string_property(object, "session", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let session_value = parse_identifier_value(session, "session")?;
    if session_value == 0 {
        return Err(BindingError::invalid_input("custom paint session is zero"));
    }
    let node = parse_identifier_value(
        bounded_string_property(object, "node", MAX_CUSTOM_PAINT_ID_BYTES)?,
        "node",
    )?;
    let generation = parse_identifier_value(
        bounded_string_property(object, "generation", MAX_CUSTOM_PAINT_ID_BYTES)?,
        "generation",
    )?;
    let transaction = parse_identifier_value(
        bounded_string_property(object, "transaction", MAX_CUSTOM_PAINT_ID_BYTES)?,
        "transaction",
    )?;
    let value = match raw_nullable_object_property(object, "value")? {
        Some(value) => Some(preflight_node_value(&value)?),
        None => None,
    };
    Ok(RawMutation { session: session_value, node, generation, transaction, value })
}

pub(super) fn preflight_registration<'env>(
    object: &Object<'env>,
) -> BindingResult<RawRegistration<'env>> {
    ensure_record(object, "custom paint registration")?;
    let id = bounded_string_property(object, "id", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let revision = bounded_string_property(object, "revision", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let payload = bounded_string_property(object, "payload", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let fallback = raw_optional_object_property(object, "fallback")?
        .map(|value| preflight_fallback(&value))
        .transpose()?;
    Ok(RawRegistration { id, revision, payload, fallback })
}

pub(super) fn preflight_node<'env>(object: &Object<'env>) -> BindingResult<RawNode<'env>> {
    preflight_node_container(object)
}

fn preflight_node_container<'env>(object: &Object<'env>) -> BindingResult<RawNode<'env>> {
    ensure_record(object, "custom paint node")?;
    let id = bounded_string_property(object, "id", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let revision = bounded_string_property(object, "revision", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let payload = preflight_payload(&raw_object_property(object, "payload")?)?;
    let bounds = preflight_rect(&raw_object_property(object, "bounds")?)?;
    let clip = raw_optional_object_property(object, "clip")?
        .map(|value| preflight_rect(&value))
        .transpose()?;
    let damage = preflight_rect(&raw_object_property(object, "damage")?)?;
    let semantics = preflight_semantics(&raw_object_property(object, "semantics")?)?;
    Ok(RawNode { id, revision, payload, bounds, clip, damage, semantics, fallback: None })
}

fn preflight_node_value<'env>(object: &Object<'env>) -> BindingResult<RawNode<'env>> {
    let mut node = preflight_node_container(object)?;
    node.fallback = Some(preflight_fallback(&raw_object_property(object, "fallback")?)?);
    Ok(node)
}

fn preflight_payload<'env>(object: &Object<'env>) -> BindingResult<RawPayload<'env>> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match cast_string(&kind, "custom paint payload kind")?.as_str() {
        "solid" => Ok(RawPayload {
            kind,
            color: Some(preflight_color(&raw_object_property(object, "color")?)?),
            text: None,
            commands: None,
            fill: None,
        }),
        "text" => Ok(RawPayload {
            kind,
            color: None,
            text: Some(bounded_string_property(object, "text", MAX_CUSTOM_PAINT_TEXT_BYTES)?),
            commands: None,
            fill: None,
        }),
        "path" => {
            let fill = preflight_color(&raw_object_property(object, "fill")?)?;
            let array = raw_array_property(object, "commands")?;
            let count = array.get_array_length().map_err(|_| raw_error("custom paint commands"))?;
            let maximum = u32::try_from(MAX_CUSTOM_PAINT_PATH_COMMANDS).unwrap_or(u32::MAX);
            if count > maximum {
                return Err(limit_error(
                    "custom paint path commands",
                    usize::try_from(count).unwrap_or(usize::MAX),
                    MAX_CUSTOM_PAINT_PATH_COMMANDS,
                ));
            }
            let mut commands = Vec::with_capacity(usize::try_from(count).unwrap_or(usize::MAX));
            for index in 0..count {
                commands.push(preflight_path_command(&raw_array_object(&array, index)?)?);
            }
            Ok(RawPayload {
                kind,
                color: None,
                text: None,
                commands: Some(commands),
                fill: Some(fill),
            })
        }
        value => Err(BindingError::invalid_input(format!(
            "custom paint payload kind {value} is unsupported"
        ))),
    }
}

fn preflight_path_command<'env>(object: &Object<'env>) -> BindingResult<RawPathCommand<'env>> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match cast_string(&kind, "custom paint path command kind")?.as_str() {
        "move-to" | "line-to" => Ok(RawPathCommand {
            kind,
            point: Some(preflight_point(&raw_object_property(object, "point")?)?),
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        }),
        "quad-to" => Ok(RawPathCommand {
            kind,
            point: None,
            control: Some(preflight_point(&raw_object_property(object, "control")?)?),
            control_a: None,
            control_b: None,
            to: Some(preflight_point(&raw_object_property(object, "to")?)?),
        }),
        "cubic-to" => {
            let control_a = raw_optional_object_property(object, "controlA")?
                .or(raw_optional_object_property(object, "control_a")?)
                .ok_or_else(|| raw_error("cubic-to first control point"))?;
            let control_b = raw_optional_object_property(object, "controlB")?
                .or(raw_optional_object_property(object, "control_b")?)
                .ok_or_else(|| raw_error("cubic-to second control point"))?;
            Ok(RawPathCommand {
                kind,
                point: None,
                control: None,
                control_a: Some(preflight_point(&control_a)?),
                control_b: Some(preflight_point(&control_b)?),
                to: Some(preflight_point(&raw_object_property(object, "to")?)?),
            })
        }
        "close" => Ok(RawPathCommand {
            kind,
            point: None,
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        }),
        value => Err(BindingError::invalid_input(format!(
            "custom paint path command kind {value} is unsupported"
        ))),
    }
}

fn preflight_fallback<'env>(object: &Object<'env>) -> BindingResult<RawFallback<'env>> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match cast_string(&kind, "custom paint fallback kind")?.as_str() {
        "cell" => Ok(RawFallback {
            kind,
            cell: Some(preflight_cell_fallback(&raw_object_property(object, "cell")?)?),
            capability: None,
        }),
        "unsupported" => Ok(RawFallback {
            kind,
            cell: None,
            capability: Some(bounded_string_property(
                object,
                "capability",
                MAX_CUSTOM_PAINT_ID_BYTES,
            )?),
        }),
        value => Err(BindingError::invalid_input(format!(
            "custom paint fallback kind {value} is unsupported"
        ))),
    }
}

fn preflight_cell_fallback<'env>(object: &Object<'env>) -> BindingResult<RawCellFallback<'env>> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match cast_string(&kind, "custom paint cell fallback kind")?.as_str() {
        "solid" => Ok(RawCellFallback {
            kind,
            color: Some(preflight_color(&raw_object_property(object, "color")?)?),
            text: None,
            foreground: None,
            background: None,
        }),
        "text" => Ok(RawCellFallback {
            kind,
            color: None,
            text: Some(bounded_string_property(object, "text", MAX_CUSTOM_PAINT_TEXT_BYTES)?),
            foreground: Some(preflight_color(&raw_object_property(object, "foreground")?)?),
            background: Some(preflight_color(&raw_object_property(object, "background")?)?),
        }),
        value => Err(BindingError::invalid_input(format!(
            "custom paint cell fallback kind {value} is unsupported"
        ))),
    }
}

fn preflight_semantics<'env>(object: &Object<'env>) -> BindingResult<RawSemantics<'env>> {
    let role = bounded_string_property(object, "role", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let label = bounded_string_property(object, "label", MAX_CUSTOM_PAINT_TEXT_BYTES)?;
    let value = raw_optional_string_property(object, "value")?;
    let description = raw_optional_string_property(object, "description")?;
    let bytes = label
        .bytes
        .checked_add(value.map_or(0, |value| value.bytes))
        .and_then(|bytes| bytes.checked_add(description.map_or(0, |value| value.bytes)))
        .ok_or_else(|| {
            BindingError::invalid_input("custom paint semantic byte count overflowed")
        })?;
    if bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES {
        return Err(limit_error(
            "custom paint semantic metadata",
            bytes,
            MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
        ));
    }
    Ok(RawSemantics { role, label, value, description })
}

fn preflight_color<'env>(object: &Object<'env>) -> BindingResult<RawColor<'env>> {
    ensure_record(object, "custom paint color")?;
    let red = preflight_number_property(object, "red")?;
    let green = preflight_number_property(object, "green")?;
    let blue = preflight_number_property(object, "blue")?;
    let alpha = preflight_optional_number_property(object, "alpha")?;
    for value in [red, green, blue].into_iter().chain(alpha) {
        if value.number < 0.0 || value.number > f64::from(u8::MAX) {
            return Err(raw_error("custom paint color channel"));
        }
    }
    Ok(RawColor { red, green, blue, alpha })
}

fn preflight_point<'env>(object: &Object<'env>) -> BindingResult<RawPoint<'env>> {
    ensure_record(object, "custom paint point")?;
    let x = preflight_number_property(object, "x")?;
    let y = preflight_number_property(object, "y")?;
    if !fits_i32(x.number) || !fits_i32(y.number) {
        return Err(raw_error("custom paint point"));
    }
    Ok(RawPoint { x, y })
}

fn preflight_rect<'env>(object: &Object<'env>) -> BindingResult<RawRect<'env>> {
    ensure_record(object, "custom paint rectangle")?;
    let x = preflight_number_property(object, "x")?;
    let y = preflight_number_property(object, "y")?;
    let width = preflight_number_property(object, "width")?;
    let height = preflight_number_property(object, "height")?;
    if !fits_i32(x.number)
        || !fits_i32(y.number)
        || !fits_u32(width.number)
        || !fits_u32(height.number)
        || width.number <= 0.0
        || height.number <= 0.0
        || width.number > f64::from(PROTOCOL_CUSTOM_PAINT_DIMENSION)
        || height.number > f64::from(PROTOCOL_CUSTOM_PAINT_DIMENSION)
        || x.number.abs() > f64::from(PROTOCOL_CUSTOM_PAINT_DIMENSION)
        || y.number.abs() > f64::from(PROTOCOL_CUSTOM_PAINT_DIMENSION)
        || (x.number + width.number).abs() > f64::from(PROTOCOL_CUSTOM_PAINT_DIMENSION)
        || (y.number + height.number).abs() > f64::from(PROTOCOL_CUSTOM_PAINT_DIMENSION)
    {
        return Err(limit_error(
            "custom paint rectangle",
            0,
            usize::try_from(PROTOCOL_CUSTOM_PAINT_DIMENSION).unwrap_or(usize::MAX),
        ));
    }
    Ok(RawRect { x, y, width, height })
}

fn ensure_record(object: &Object<'_>, label: &str) -> BindingResult<()> {
    if object.is_array().map_err(|_| raw_error(label))? {
        return Err(BindingError::invalid_input(format!("{label} must be a plain object")));
    }
    Ok(())
}

fn raw_property<'env>(object: &Object<'env>, key: &str) -> BindingResult<Option<Unknown<'env>>> {
    object.get::<Unknown>(key).map_err(|_| raw_error(key))
}

fn required_raw_property<'env>(object: &Object<'env>, key: &str) -> BindingResult<Unknown<'env>> {
    let value = raw_property(object, key)?
        .ok_or_else(|| BindingError::invalid_input(format!("custom paint {key} is required")))?;
    if is_nullish(value)? {
        return Err(BindingError::invalid_input(format!("custom paint {key} is required")));
    }
    Ok(value)
}

fn raw_object_property<'env>(object: &Object<'env>, key: &str) -> BindingResult<Object<'env>> {
    let value = required_raw_property(object, key)?;
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Object {
        return Err(raw_error(key));
    }
    let object = value.coerce_to_object().map_err(|_| raw_error(key))?;
    if object.is_array().map_err(|_| raw_error(key))? {
        return Err(raw_error(key));
    }
    Ok(object)
}

fn raw_optional_object_property<'env>(
    object: &Object<'env>,
    key: &str,
) -> BindingResult<Option<Object<'env>>> {
    let Some(value) = raw_property(object, key)? else { return Ok(None) };
    if is_nullish(value)? {
        return Ok(None);
    }
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Object {
        return Err(raw_error(key));
    }
    let object = value.coerce_to_object().map_err(|_| raw_error(key))?;
    if object.is_array().map_err(|_| raw_error(key))? {
        return Err(raw_error(key));
    }
    Ok(Some(object))
}

fn raw_nullable_object_property<'env>(
    object: &Object<'env>,
    key: &str,
) -> BindingResult<Option<Object<'env>>> {
    let value = raw_property(object, key)?.ok_or_else(|| raw_error(key))?;
    let value_type = value.get_type().map_err(|_| raw_error(key))?;
    if value_type == ValueType::Null {
        return Ok(None);
    }
    if value_type != ValueType::Object {
        return Err(raw_error(key));
    }
    let object = value.coerce_to_object().map_err(|_| raw_error(key))?;
    if object.is_array().map_err(|_| raw_error(key))? {
        return Err(raw_error(key));
    }
    Ok(Some(object))
}

fn raw_array_property<'env>(object: &Object<'env>, key: &str) -> BindingResult<Array<'env>> {
    object.get::<Array>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))
}

fn raw_array_object<'env>(array: &Array<'env>, index: u32) -> BindingResult<Object<'env>> {
    let value =
        array.get_element::<Unknown>(index).map_err(|_| raw_error("custom paint path command"))?;
    if value.get_type().map_err(|_| raw_error("custom paint path command"))? != ValueType::Object {
        return Err(raw_error("custom paint path command"));
    }
    let object = value.coerce_to_object().map_err(|_| raw_error("custom paint path command"))?;
    if object.is_array().map_err(|_| raw_error("custom paint path command"))? {
        return Err(raw_error("custom paint path command"));
    }
    Ok(object)
}

fn preflight_number_property<'env>(
    object: &Object<'env>,
    key: &str,
) -> BindingResult<RawNumber<'env>> {
    let number =
        object.get::<JsNumber>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    let number_value = number.get_double().map_err(|_| raw_error(key))?;
    if !number_value.is_finite()
        || number_value.fract() != 0.0
        || number_value.abs() > 9_007_199_254_740_991.0
    {
        return Err(raw_error(key));
    }
    Ok(RawNumber { value: number, number: number_value })
}

fn preflight_optional_number_property<'env>(
    object: &Object<'env>,
    key: &str,
) -> BindingResult<Option<RawNumber<'env>>> {
    let Some(number) = object.get::<Option<JsNumber>>(key).map_err(|_| raw_error(key))?.flatten()
    else {
        return Ok(None);
    };
    let number_value = number.get_double().map_err(|_| raw_error(key))?;
    if !number_value.is_finite()
        || number_value.fract() != 0.0
        || number_value.abs() > 9_007_199_254_740_991.0
    {
        return Err(raw_error(key));
    }
    Ok(Some(RawNumber { value: number, number: number_value }))
}

fn preflight_string_property<'env>(
    object: &Object<'env>,
    key: &str,
    maximum: usize,
) -> BindingResult<RawString<'env>> {
    let value =
        object.get::<JsString>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    raw_string_length(key, value, maximum)
}

fn raw_optional_string_property<'env>(
    object: &Object<'env>,
    key: &str,
) -> BindingResult<Option<RawString<'env>>> {
    let Some(value) = object.get::<Option<JsString>>(key).map_err(|_| raw_error(key))?.flatten()
    else {
        return Ok(None);
    };
    Ok(Some(raw_string_length(key, value, MAX_CUSTOM_PAINT_TEXT_BYTES)?))
}

fn bounded_string_property<'env>(
    object: &Object<'env>,
    key: &str,
    maximum: usize,
) -> BindingResult<RawString<'env>> {
    preflight_string_property(object, key, maximum)
}

fn raw_string_length<'env>(
    label: &str,
    value: JsString<'env>,
    maximum: usize,
) -> BindingResult<RawString<'env>> {
    let bytes = value.utf8_len().map_err(|_| raw_error(label))?;
    if bytes > maximum {
        return Err(limit_error(label, bytes, maximum));
    }
    Ok(RawString { value, bytes })
}

fn is_nullish(value: Unknown<'_>) -> BindingResult<bool> {
    Ok(matches!(
        value.get_type().map_err(|_| raw_error("custom paint value"))?,
        ValueType::Null | ValueType::Undefined
    ))
}
