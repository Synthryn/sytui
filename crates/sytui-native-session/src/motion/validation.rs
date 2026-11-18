use napi::JsValue;
use napi::bindgen_prelude::{Array, Object, Unknown, ValueType};
use sytui_engine::SaturatingFrom;
use sytui_engine::{
    MotionCompileError, MotionDirection, MotionEasing, MotionFill, MotionPlayState, MotionPolicy,
    MotionPropertyRef, MotionRepeat, MotionTiming, PaintColor, StyleSemanticColor, StyleValue,
};

use crate::{BindingError, BindingResult};

use super::{NativeMotionProperty, NativeMotionTiming, NativeMotionValue};

pub(crate) fn parse_motion_identity(value: &str) -> BindingResult<u64> {
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || !value.chars().all(|character| character.is_ascii_digit())
    {
        return Err(motion_invalid("native motion identity must be a decimal integer"));
    }
    let value = value.parse::<u64>().map_err(|cause| {
        motion_invalid("native motion identity is out of range").with_source(&cause)
    })?;
    if value == 0 {
        return Err(motion_invalid("native motion identity must be non-zero"));
    }
    Ok(value)
}

pub(crate) fn parse_motion_generation(value: &str, label: &str) -> BindingResult<u64> {
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || !value.chars().all(|character| character.is_ascii_digit())
    {
        return Err(motion_invalid(format!("{label} must be a decimal integer")));
    }
    value
        .parse::<u64>()
        .map_err(|cause| motion_invalid(format!("{label} is out of range")).with_source(&cause))
}

pub(crate) fn parse_motion_transaction(value: &str) -> BindingResult<u64> {
    let transaction = parse_motion_generation(value, "native motion transaction")?;
    if transaction == 0 {
        return Err(motion_invalid("native motion transaction must be non-zero"));
    }
    Ok(transaction)
}

pub(super) fn parse_motion_policy(value: Option<&str>) -> BindingResult<MotionPolicy> {
    match value.unwrap_or("full") {
        "full" => Ok(MotionPolicy::Full),
        "reduced" => Ok(MotionPolicy::Reduced),
        "disabled" => Ok(MotionPolicy::Disabled),
        _ => Err(motion_invalid("native motion policy must be full, reduced, or disabled")),
    }
}

pub(super) fn motion_property_ref(
    value: &NativeMotionProperty,
) -> BindingResult<MotionPropertyRef> {
    if value.id > 0 {
        return Ok(MotionPropertyRef::Id(
            sytui_engine::StylePropertyId::new(value.id)
                .map_err(|error| motion_invalid(error.to_string()))?,
        ));
    }
    if value.name.is_empty() {
        return Err(motion_invalid("native motion property requires an id or name"));
    }
    Ok(MotionPropertyRef::Name(value.name.clone()))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_native_timing(value: &NativeMotionTiming) -> BindingResult<MotionTiming> {
    let easing = match value.easing.as_str() {
        "linear" => MotionEasing::Linear,
        "ease" => MotionEasing::Ease,
        "ease-in" => MotionEasing::EaseIn,
        "ease-out" => MotionEasing::EaseOut,
        "ease-in-out" => MotionEasing::EaseInOut,
        "step-start" => MotionEasing::StepStart,
        "step-end" => MotionEasing::StepEnd,
        "cubic-bezier" => {
            let curve = value
                .cubic_bezier
                .as_ref()
                .ok_or_else(|| motion_invalid("native cubic-bezier timing is missing points"))?;
            MotionEasing::cubic_bezier(
                i16::try_from(curve.x1).map_err(|_| motion_invalid("native cubic-bezier x1"))?,
                i16::try_from(curve.y1).map_err(|_| motion_invalid("native cubic-bezier y1"))?,
                i16::try_from(curve.x2).map_err(|_| motion_invalid("native cubic-bezier x2"))?,
                i16::try_from(curve.y2).map_err(|_| motion_invalid("native cubic-bezier y2"))?,
            )
            .map_err(motion_binding_error)?
        }
        "steps" => {
            let steps = value
                .steps
                .as_ref()
                .ok_or_else(|| motion_invalid("native steps timing is missing metadata"))?;
            MotionEasing::steps(
                u16::try_from(steps.count).map_err(|_| motion_invalid("native steps count"))?,
                steps.start,
            )
            .map_err(motion_binding_error)?
        }
        _ => return Err(motion_invalid("native motion easing is unsupported")),
    };
    let repeat = if value.infinite {
        MotionRepeat::Infinite
    } else {
        MotionRepeat::try_count(value.repeat.unwrap_or(1)).map_err(motion_binding_error)?
    };
    let fill = parse_fill(&value.fill)?;
    let direction = parse_direction(&value.direction)?;
    let play_state = parse_play_state(&value.play_state)?;
    Ok(MotionTiming::new(value.duration_ms)
        .with_delay(value.delay_ms)
        .with_easing(easing)
        .with_repeat(repeat)
        .with_fill(fill)
        .with_direction(direction)
        .with_play_state(play_state))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn style_value_from_native(value: &NativeMotionValue) -> BindingResult<StyleValue> {
    match value.kind.as_str() {
        "boolean" => value
            .boolean
            .map(StyleValue::Boolean)
            .ok_or_else(|| motion_invalid("native boolean motion value is missing")),
        "integer" => Ok(StyleValue::Integer(parse_signed_decimal(
            value.integer.as_deref(),
            "native integer motion value",
        )?)),
        "fixed-point" => Ok(StyleValue::fixed_point(
            parse_signed_decimal(value.raw.as_deref(), "native fixed-point motion value")?,
            u8::try_from(value.scale.unwrap_or(u32::MAX))
                .map_err(|_| motion_invalid("native fixed-point scale"))?,
        )),
        "fraction" => Ok(StyleValue::fraction(
            parse_signed_decimal(value.numerator.as_deref(), "native fraction numerator")?,
            parse_unsigned_decimal(value.denominator.as_deref(), "native fraction denominator")?,
        )),
        "length" => {
            let length = value
                .length
                .as_ref()
                .ok_or_else(|| motion_invalid("native length motion value is missing"))?;
            Ok(StyleValue::Length(match length.kind.as_str() {
                "fixed" => sytui_engine::LayoutLength::Fixed(
                    length.value.ok_or_else(|| motion_invalid("native fixed length value"))?,
                ),
                "percent" => sytui_engine::LayoutLength::Percent(
                    length.value.ok_or_else(|| motion_invalid("native percent length value"))?,
                ),
                "auto" => sytui_engine::LayoutLength::Auto,
                "flex" => sytui_engine::LayoutLength::Flex {
                    grow: length.grow.ok_or_else(|| motion_invalid("native flex grow"))?,
                    shrink: length.shrink.ok_or_else(|| motion_invalid("native flex shrink"))?,
                },
                _ => return Err(motion_invalid("native length kind is unsupported")),
            }))
        }
        "color" => {
            let color = value
                .color
                .as_ref()
                .ok_or_else(|| motion_invalid("native color motion value is missing"))?;
            Ok(StyleValue::Color(PaintColor::rgba(
                channel_u8(color.red, "red")?,
                channel_u8(color.green, "green")?,
                channel_u8(color.blue, "blue")?,
                channel_u8(color.alpha, "alpha")?,
            )))
        }
        "semantic-color" => {
            let color = value
                .semantic_color
                .as_ref()
                .ok_or_else(|| motion_invalid("native semantic color is missing"))?;
            let semantic = match color.kind.as_str() {
                "terminal-default" => StyleSemanticColor::TerminalDefault,
                "token" => StyleSemanticColor::token(
                    color
                        .name
                        .as_deref()
                        .ok_or_else(|| motion_invalid("native semantic color token is missing"))?,
                )
                .map_err(|error| motion_invalid(error.to_string()))?,
                "ansi16" | "ansi256" => {
                    let index = channel_u8(
                        color
                            .index
                            .ok_or_else(|| motion_invalid("native palette index is missing"))?,
                        "palette index",
                    )?;
                    if color.kind == "ansi16" && index > 15 {
                        return Err(motion_invalid("ansi16 color index is outside 0..=15"));
                    }
                    if color.kind == "ansi16" {
                        StyleSemanticColor::Ansi16(index)
                    } else {
                        StyleSemanticColor::Ansi256(index)
                    }
                }
                _ => return Err(motion_invalid("native semantic color kind is unsupported")),
            };
            Ok(StyleValue::SemanticColor(semantic))
        }
        "text" => Ok(StyleValue::text(
            value.text.clone().ok_or_else(|| motion_invalid("native text value is missing"))?,
        )),
        "bytes" => {
            let bytes = value
                .bytes
                .as_ref()
                .ok_or_else(|| motion_invalid("native byte value is missing"))?
                .iter()
                .map(|value| channel_u8(*value, "byte"))
                .collect::<BindingResult<Vec<_>>>()?;
            Ok(StyleValue::bytes(bytes))
        }
        "enum" => Ok(StyleValue::enum_member(
            value
                .enumeration
                .clone()
                .ok_or_else(|| motion_invalid("native enum value is missing"))?,
        )),
        _ => Err(motion_invalid("native motion value kind is unsupported")),
    }
}

fn parse_signed_decimal(value: Option<&str>, label: &str) -> BindingResult<i64> {
    value
        .ok_or_else(|| motion_invalid(format!("{label} is missing")))?
        .parse::<i64>()
        .map_err(|cause| motion_invalid(format!("{label} is out of range")).with_source(&cause))
}

fn parse_unsigned_decimal(value: Option<&str>, label: &str) -> BindingResult<u64> {
    value
        .ok_or_else(|| motion_invalid(format!("{label} is missing")))?
        .parse::<u64>()
        .map_err(|cause| motion_invalid(format!("{label} is out of range")).with_source(&cause))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn channel_u8(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| motion_invalid(format!("native motion {label} exceeds 255")))
}

pub(super) fn parse_fill(value: &str) -> BindingResult<MotionFill> {
    match value {
        "none" => Ok(MotionFill::None),
        "backwards" => Ok(MotionFill::Backwards),
        "forwards" => Ok(MotionFill::Forwards),
        "both" => Ok(MotionFill::Both),
        _ => Err(motion_invalid("motion fill is unsupported")),
    }
}

pub(super) fn parse_direction(value: &str) -> BindingResult<MotionDirection> {
    match value {
        "normal" => Ok(MotionDirection::Normal),
        "reverse" => Ok(MotionDirection::Reverse),
        "alternate" => Ok(MotionDirection::Alternate),
        "alternate-reverse" => Ok(MotionDirection::AlternateReverse),
        _ => Err(motion_invalid("motion direction is unsupported")),
    }
}

pub(super) fn parse_play_state(value: &str) -> BindingResult<MotionPlayState> {
    match value {
        "running" => Ok(MotionPlayState::Running),
        "paused" => Ok(MotionPlayState::Paused),
        _ => Err(motion_invalid("motion play state is unsupported")),
    }
}

pub(super) fn number_u32_from_object(
    object: &Object<'_>,
    keys: &[&str],
    label: &str,
) -> BindingResult<u32> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|cause| motion_invalid(label).with_source(&cause))?
        != ValueType::Number
    {
        return Err(motion_invalid(label));
    }
    let value =
        value.coerce_to_number().map_err(|cause| motion_invalid(label).with_source(&cause))?;
    let value = value.get_double().map_err(|cause| motion_invalid(label).with_source(&cause))?;
    if !value.is_finite() || value.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&value) {
        return Err(motion_invalid(label));
    }
    Ok(u32::saturating_from(value))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn number_u16(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<u16> {
    u16::try_from(number_u32_from_object(object, keys, label)?).map_err(|_| motion_invalid(label))
}

pub(super) fn number_i16(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<i16> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|cause| motion_invalid(label).with_source(&cause))?
        != ValueType::Number
    {
        return Err(motion_invalid(label));
    }
    let value =
        value.coerce_to_number().map_err(|cause| motion_invalid(label).with_source(&cause))?;
    let value = value.get_double().map_err(|cause| motion_invalid(label).with_source(&cause))?;
    if !value.is_finite()
        || value.fract() != 0.0
        || value < f64::from(i16::MIN)
        || value > f64::from(i16::MAX)
    {
        return Err(motion_invalid(label));
    }
    Ok(i16::saturating_from(value))
}

pub(super) fn optional_number(object: &Object<'_>, keys: &[&str]) -> BindingResult<Option<u32>> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(None) };
    number_u32_from_unknown(&value, keys[0]).map(Some)
}

pub(super) fn number_u32_from_unknown(value: &Unknown<'_>, label: &str) -> BindingResult<u32> {
    if value.get_type().map_err(|cause| motion_invalid(label).with_source(&cause))?
        != ValueType::Number
    {
        return Err(motion_invalid(label));
    }
    let value =
        value.coerce_to_number().map_err(|cause| motion_invalid(label).with_source(&cause))?;
    let value = value.get_double().map_err(|cause| motion_invalid(label).with_source(&cause))?;
    if !value.is_finite() || value.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&value) {
        return Err(motion_invalid(label));
    }
    Ok(u32::saturating_from(value))
}

pub(super) fn required_bool(object: &Object<'_>, keys: &[&str]) -> BindingResult<bool> {
    let value = required_raw_property(object, keys, "motion boolean")?;
    if value.get_type().map_err(|cause| motion_invalid("motion boolean").with_source(&cause))?
        != ValueType::Boolean
    {
        return Err(motion_invalid("motion boolean"));
    }
    value.coerce_to_bool().map_err(|cause| motion_invalid("motion boolean").with_source(&cause))
}

pub(super) fn value_string(value: &Unknown<'_>, label: &str) -> BindingResult<String> {
    value
        .coerce_to_string()
        .map_err(|cause| motion_invalid(label).with_source(&cause))?
        .into_utf8()
        .map_err(|cause| motion_invalid(label).with_source(&cause))?
        .as_str()
        .map_err(|cause| motion_invalid(label).with_source(&cause))
        .map(str::to_owned)
}

pub(super) fn ensure_record(object: &Object<'_>, label: &str) -> BindingResult<()> {
    if object.is_array().map_err(|cause| motion_invalid(label).with_source(&cause))? {
        Err(motion_invalid(label))
    } else {
        Ok(())
    }
}

pub(super) fn optional_raw<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Unknown<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    object.get::<Unknown>(key).map_err(|cause| motion_invalid(keys[0]).with_source(&cause))
}

pub(super) fn required_raw_property<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Unknown<'env>> {
    optional_raw(object, keys)?.ok_or_else(|| motion_invalid(format!("{label} is required")))
}

fn present_key<'a>(object: &Object<'_>, keys: &'a [&'a str]) -> BindingResult<Option<&'a str>> {
    for key in keys {
        let Some(value) =
            object.get::<Unknown>(key).map_err(|cause| motion_invalid(*key).with_source(&cause))?
        else {
            continue;
        };
        return match value.get_type().map_err(|cause| motion_invalid(*key).with_source(&cause))? {
            ValueType::Null | ValueType::Undefined => Ok(None),
            _ => Ok(Some(key)),
        };
    }
    Ok(None)
}

pub(super) fn optional_string(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| motion_invalid(key).with_source(&cause))?
        .ok_or_else(|| motion_invalid(key))?;
    if value.get_type().map_err(|cause| motion_invalid(key).with_source(&cause))?
        != ValueType::String
    {
        return Err(motion_invalid(key));
    }
    let text = value_string(&value, key)?;
    if text.len() > maximum {
        return Err(motion_limit(format!("{key} exceeds its byte limit")));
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
        .ok_or_else(|| motion_invalid(format!("{label} is required")))
}

pub(super) fn optional_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Object<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| motion_invalid(key).with_source(&cause))?
        .ok_or_else(|| motion_invalid(key))?;
    if value.get_type().map_err(|cause| motion_invalid(key).with_source(&cause))?
        != ValueType::Object
        || value.is_array().map_err(|cause| motion_invalid(key).with_source(&cause))?
    {
        return Err(motion_invalid(key));
    }
    Ok(Some(
        object
            .get::<Object>(key)
            .map_err(|cause| motion_invalid(key).with_source(&cause))?
            .ok_or_else(|| motion_invalid(key))?,
    ))
}

pub(super) fn required_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Object<'env>> {
    optional_object(object, keys)?.ok_or_else(|| motion_invalid(format!("{label} is required")))
}

pub(super) fn optional_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Array<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|cause| motion_invalid(key).with_source(&cause))?
        .ok_or_else(|| motion_invalid(key))?;
    if !value.is_array().map_err(|cause| motion_invalid(key).with_source(&cause))? {
        return Err(motion_invalid(key));
    }
    Ok(Some(
        object
            .get::<Array>(key)
            .map_err(|cause| motion_invalid(key).with_source(&cause))?
            .ok_or_else(|| motion_invalid(key))?,
    ))
}

pub(super) fn required_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Array<'env>> {
    optional_array(object, keys)?.ok_or_else(|| motion_invalid(format!("{label} is required")))
}

pub(super) fn array_object<'env>(
    array: &Array<'env>,
    index: u32,
    label: &str,
) -> BindingResult<Object<'env>> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|cause| motion_invalid(label).with_source(&cause))?
        .ok_or_else(|| motion_invalid(label))?;
    if value.get_type().map_err(|cause| motion_invalid(label).with_source(&cause))?
        != ValueType::Object
        || value.is_array().map_err(|cause| motion_invalid(label).with_source(&cause))?
    {
        return Err(motion_invalid(label));
    }
    array
        .get::<Object>(index)
        .map_err(|cause| motion_invalid(label).with_source(&cause))?
        .ok_or_else(|| motion_invalid(label))
}

pub(super) fn bounded_count(value: u32, maximum: usize, label: &str) -> BindingResult<()> {
    if usize::try_from(value).unwrap_or(usize::MAX) > maximum {
        Err(motion_limit(format!("{label} count exceeds its limit")))
    } else {
        Ok(())
    }
}

pub(super) fn motion_invalid(message: impl Into<String>) -> BindingError {
    BindingError::invalid_input(format!("SYTUI_MOTION_INVALID_VALUE: {}", message.into()))
}

pub(super) fn motion_limit(message: impl Into<String>) -> BindingError {
    BindingError::invalid_input(format!("SYTUI_MOTION_LIMIT_EXCEEDED: {}", message.into()))
}

pub(super) fn motion_binding_error(error: MotionCompileError) -> BindingError {
    BindingError::invalid_input(format!("{}: {}", error.code(), error.message()))
}

pub(super) fn motion_error(error: MotionCompileError) -> napi::Error {
    napi::Error::from(motion_binding_error(error))
}
