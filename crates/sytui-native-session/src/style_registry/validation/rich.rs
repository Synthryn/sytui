use super::{
    array_object, bounded_count, ensure_record, number_value, optional_array, parse_semantic_color,
    raw_error, registry_binding_error, required_object, string_value,
};
use crate::{BindingError, BindingResult};
use napi::JsString;
use napi::bindgen_prelude::{JsObjectValue, Object, Unknown, ValueType};
use sytui_engine::{
    PaintPoint, StyleGradient, StyleGradientStop, StylePaintColor, StyleShadow, StyleValue,
};

pub(in crate::style_registry) fn rich_fields(
    object: &Object<'_>,
    allowed: &[&str],
) -> BindingResult<()> {
    ensure_record(object, "rich style record")?;
    let names = object
        .get_property_names()
        .map_err(|cause| raw_error("rich style fields").with_source(&cause))?;
    let count = names
        .get_array_length()
        .map_err(|cause| raw_error("rich style fields").with_source(&cause))?;
    if usize::try_from(count).unwrap_or(usize::MAX) > allowed.len() {
        return Err(BindingError::invalid_input("rich style record contains unknown fields"));
    }
    let maximum = allowed.iter().map(|name| name.len()).max().unwrap_or(0);
    for index in 0..count {
        let name: JsString = names
            .get_element(index)
            .map_err(|cause| raw_error("rich style field").with_source(&cause))?;
        if name.utf8_len().map_err(|cause| raw_error("rich style field").with_source(&cause))?
            > maximum
        {
            return Err(BindingError::invalid_input("rich style record contains an unknown field"));
        }
        let name =
            name.into_utf8().map_err(|cause| raw_error("rich style field").with_source(&cause))?;
        let name =
            name.as_str().map_err(|cause| raw_error("rich style field").with_source(&cause))?;
        if !allowed.contains(&name)
            || !object
                .has_own_property(name)
                .map_err(|cause| raw_error("rich style field").with_source(&cause))?
        {
            return Err(BindingError::invalid_input(
                "rich style record contains an unknown or inherited field",
            ));
        }
    }
    Ok(())
}

pub(in crate::style_registry) fn rich_payload<'a>(
    object: &Object<'a>,
) -> BindingResult<Option<Object<'a>>> {
    rich_fields(object, &["kind", "value"])?;
    if !object
        .has_own_property("value")
        .map_err(|cause| raw_error("rich style value").with_source(&cause))?
    {
        return Err(BindingError::invalid_input("rich style value is required"));
    }
    let value = object
        .get::<Unknown>("value")
        .map_err(|cause| raw_error("rich style value").with_source(&cause))?
        .ok_or_else(|| raw_error("rich style value"))?;
    if value.get_type().map_err(|cause| raw_error("rich style value").with_source(&cause))?
        == ValueType::Null
    {
        return Ok(None);
    }
    required_object(object, &["value"], "rich style value").map(Some)
}

pub(super) fn parse_gradient(object: &Object<'_>) -> BindingResult<StyleValue> {
    let Some(value) = rich_payload(object)? else {
        return Ok(StyleValue::Gradient(None));
    };
    rich_fields(&value, &["stops"])?;
    let stops = optional_array(&value, &["stops"])?
        .ok_or_else(|| BindingError::invalid_input("gradient stops are required"))?;
    let count = stops.len();
    bounded_count(count, sytui_protocol::MAX_STYLE_PAINT_STOPS, "gradient stops")?;
    if count == 0 {
        return Err(BindingError::invalid_input("gradient requires at least one stop"));
    }
    let mut previous = 0;
    for index in 0..count {
        let stop = array_object(&stops, index, "gradient stop")?;
        rich_fields(&stop, &["position", "color"])?;
        let position = position(&stop)?;
        if index != 0 && position < previous {
            return Err(BindingError::invalid_input("gradient stops must be ordered"));
        }
        previous = position;
    }
    let mut output = Vec::with_capacity(count as usize);
    for index in 0..count {
        let stop = array_object(&stops, index, "gradient stop")?;
        output.push(
            StyleGradientStop::try_new(position(&stop)?, paint_color(&stop)?)
                .map_err(|error| registry_binding_error(&error))?,
        );
    }
    StyleGradient::try_new(output)
        .map(|value| StyleValue::Gradient(Some(value)))
        .map_err(|error| registry_binding_error(&error))
}

pub(super) fn parse_shadow(object: &Object<'_>) -> BindingResult<StyleValue> {
    let Some(value) = rich_payload(object)? else {
        return Ok(StyleValue::Shadow(None));
    };
    rich_fields(&value, &["offset", "blurRadius", "spread", "color"])?;
    let offset = required_object(&value, &["offset"], "shadow offset")?;
    rich_fields(&offset, &["x", "y"])?;
    let x = coordinate(&offset, "x")?;
    let y = coordinate(&offset, "y")?;
    let blur = number_value(&value, &["blurRadius"], "shadow blur radius")?;
    let spread = number_value(&value, &["spread"], "shadow spread")?;
    StyleShadow::try_new(PaintPoint::new(x, y), blur, spread, paint_color(&value)?)
        .map(|value| StyleValue::Shadow(Some(value)))
        .map_err(|error| registry_binding_error(&error))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn position(object: &Object<'_>) -> BindingResult<u16> {
    let position = number_value(object, &["position"], "gradient position")?;
    if position > u32::from(sytui_protocol::MAX_STYLE_PAINT_POSITION) {
        return Err(raw_error("gradient position"));
    }
    u16::try_from(position).map_err(|_| raw_error("gradient position"))
}

fn coordinate(object: &Object<'_>, key: &str) -> BindingResult<i32> {
    let raw = object
        .get::<Unknown>(key)
        .map_err(|cause| raw_error("shadow offset").with_source(&cause))?
        .ok_or_else(|| raw_error("shadow offset"))?;
    if raw.get_type().map_err(|cause| raw_error("shadow offset").with_source(&cause))?
        != ValueType::Number
    {
        return Err(raw_error("shadow offset"));
    }
    let value = object
        .get::<f64>(key)
        .map_err(|cause| raw_error("shadow offset").with_source(&cause))?
        .ok_or_else(|| raw_error("shadow offset"))?;
    if !value.is_finite()
        || value.fract() != 0.0
        || value.abs() > f64::from(sytui_protocol::MAX_STYLE_PAINT_DIMENSION)
    {
        return Err(raw_error("shadow offset"));
    }
    value.to_string().parse().map_err(|cause| raw_error("shadow offset").with_source(&cause))
}

fn paint_color(object: &Object<'_>) -> BindingResult<StylePaintColor> {
    let raw = super::required_raw_property(object, &["color"], "rich paint color")?;
    if raw.get_type().map_err(|cause| raw_error("rich paint color").with_source(&cause))?
        == ValueType::Object
    {
        let color = required_object(object, &["color"], "rich paint color")?;
        let kind = string_value(&color, &["kind"], 16, "rich color kind")?;
        let fields: &[&str] = match kind.as_str() {
            "token" => &["kind", "name"],
            "rgba" => &["kind", "red", "green", "blue", "alpha"],
            "ansi16" | "ansi256" => &["kind", "index"],
            _ => return Err(raw_error("rich color kind")),
        };
        rich_fields(&color, fields)?;
    }
    match parse_semantic_color(object, &["color"])? {
        StyleValue::Color(value) => Ok(value.into()),
        StyleValue::SemanticColor(value) => Ok(value.into()),
        _ => Err(raw_error("rich paint color")),
    }
}
