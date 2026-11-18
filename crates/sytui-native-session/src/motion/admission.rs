//! Admission of motion authoring: parsing declarations into the compiled timeline.

use std::str::FromStr;

use napi::JsValue;
use napi::bindgen_prelude::{Array, Object, Unknown, ValueType};
use sytui_engine::{
    AnimationDeclaration, KeyframeSet, MotionDeclarations, MotionEasing, MotionKeyframe,
    MotionPolicy, MotionPropertyRef, MotionRepeat, MotionTiming, MotionValueDeclaration,
    StyleValue, canonical_style_catalog,
};

use crate::{BindingError, BindingResult};

use super::NativeMotionTimeline;
use super::lowering::project_timeline;
use super::validation::{
    array_object, bounded_count, ensure_record, motion_binding_error, motion_error, motion_invalid,
    motion_limit, number_i16, number_u16, number_u32_from_object, number_u32_from_unknown,
    optional_array, optional_number, optional_object, optional_raw, optional_string,
    parse_direction, parse_fill, parse_play_state, required_array, required_bool, required_object,
    required_raw_property, string_value, value_string,
};

/// A clock-free, canonical motion authoring handle.
#[derive(Debug)]
pub struct NativeMotionAuthoring;

impl NativeMotionAuthoring {
    /// Construct a stateless motion authoring handle.
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    /// Admit and compile bounded motion declarations through the canonical
    /// Rust style catalog.
    ///
    /// The input record contains optional `policy`, `transitions`, `keyframes`,
    /// and `animations` fields. A successful result contains no scheduler or
    /// clock state; it is safe to retain and pass to a later native owner.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the declaration record is malformed, over
    /// budget, or rejected by the canonical motion compiler.
    pub fn compile(&self, declarations: Object<'_>) -> napi::Result<NativeMotionTimeline> {
        compile_declarations(&declarations).map_err(napi::Error::from).and_then(
            |(input, policy)| {
                let catalog = canonical_style_catalog().map_err(|error| {
                    napi::Error::from(BindingError::internal(format!(
                        "motion catalog admission failed: {error}"
                    )))
                })?;
                let timeline = sytui_engine::MotionCompiler::new(catalog)
                    .with_policy(policy)
                    .compile(&input)
                    .map_err(motion_error)?;
                project_timeline(&timeline).map_err(napi::Error::from)
            },
        )
    }
}

impl Default for NativeMotionAuthoring {
    fn default() -> Self {
        Self::new()
    }
}

fn compile_declarations(object: &Object<'_>) -> BindingResult<(MotionDeclarations, MotionPolicy)> {
    ensure_record(object, "motion declarations")?;
    let policy = parse_policy(object)?;
    let mut declarations = MotionDeclarations::new();

    if let Some(array) = optional_array(object, &["transitions"])? {
        bounded_count(array.len(), sytui_engine::MAX_MOTION_TIMELINES, "motion transitions")?;
        for index in 0..array.len() {
            declarations
                .push_transition(parse_transition(&array_object(
                    &array,
                    index,
                    "motion transition",
                )?)?)
                .map_err(motion_binding_error)?;
        }
    }
    if let Some(array) = optional_array(object, &["keyframes"])? {
        bounded_count(array.len(), sytui_engine::MAX_MOTION_TIMELINES, "motion keyframes")?;
        for index in 0..array.len() {
            declarations
                .push_keyframes(parse_keyframes(&array_object(&array, index, "motion keyframes")?)?)
                .map_err(motion_binding_error)?;
        }
    }
    if let Some(array) = optional_array(object, &["animations"])? {
        bounded_count(array.len(), sytui_engine::MAX_MOTION_TIMELINES, "motion animations")?;
        for index in 0..array.len() {
            declarations
                .push_animation(parse_animation(&array_object(&array, index, "motion animation")?)?)
                .map_err(motion_binding_error)?;
        }
    }
    Ok((declarations, policy))
}

fn parse_policy(object: &Object<'_>) -> BindingResult<MotionPolicy> {
    let Some(value) = optional_string(object, &["policy"], 16)? else {
        return Ok(MotionPolicy::Full);
    };
    match value.as_str() {
        "full" => Ok(MotionPolicy::Full),
        "reduced" => Ok(MotionPolicy::Reduced),
        "disabled" => Ok(MotionPolicy::Disabled),
        _ => Err(motion_invalid("motion policy must be full, reduced, or disabled")),
    }
}

fn parse_transition(object: &Object<'_>) -> BindingResult<sytui_engine::TransitionDeclaration> {
    ensure_record(object, "motion transition")?;
    let properties = required_array(object, &["properties"], "motion transition properties")?;
    bounded_count(
        properties.len(),
        sytui_engine::MAX_MOTION_PROPERTIES,
        "motion transition properties",
    )?;
    let properties = (0..properties.len())
        .map(|index| parse_property_array_item(&properties, index, "motion transition property"))
        .collect::<BindingResult<Vec<_>>>()?;
    sytui_engine::TransitionDeclaration::with_timing(properties, parse_declaration_timing(object)?)
        .map_err(motion_binding_error)
}

fn parse_keyframes(object: &Object<'_>) -> BindingResult<KeyframeSet> {
    ensure_record(object, "motion keyframe set")?;
    let name = string_value(
        object,
        &["name"],
        sytui_engine::MAX_MOTION_NAME_BYTES,
        "motion keyframe name",
    )?;
    let frames = required_array(object, &["frames"], "motion keyframe frames")?;
    bounded_count(frames.len(), sytui_engine::MAX_MOTION_KEYFRAMES, "motion keyframe frames")?;
    let frames = (0..frames.len())
        .map(|index| parse_keyframe(&array_object(&frames, index, "motion keyframe")?))
        .collect::<BindingResult<Vec<_>>>()?;
    KeyframeSet::new(name, frames).map_err(motion_binding_error)
}

fn parse_keyframe(object: &Object<'_>) -> BindingResult<MotionKeyframe> {
    ensure_record(object, "motion keyframe")?;
    let offset = number_u16(object, &["offset"], "motion keyframe offset")?;
    let declarations =
        required_array(object, &["declarations", "values"], "motion keyframe declarations")?;
    bounded_count(
        declarations.len(),
        sytui_engine::MAX_MOTION_PROPERTIES,
        "motion keyframe declarations",
    )?;
    let values = (0..declarations.len())
        .map(|index| {
            parse_value_declaration(&array_object(
                &declarations,
                index,
                "motion value declaration",
            )?)
        })
        .collect::<BindingResult<Vec<_>>>()?;
    MotionKeyframe::new(offset, values).map_err(motion_binding_error)
}

fn parse_value_declaration(object: &Object<'_>) -> BindingResult<MotionValueDeclaration> {
    ensure_record(object, "motion value declaration")?;
    let property = parse_property(object, &["property"])?;
    let value = parse_style_value(&required_object(object, &["value"], "motion value")?)?;
    Ok(MotionValueDeclaration::new(property, value))
}

fn parse_animation(object: &Object<'_>) -> BindingResult<AnimationDeclaration> {
    ensure_record(object, "motion animation")?;
    let name = string_value(
        object,
        &["name"],
        sytui_engine::MAX_MOTION_NAME_BYTES,
        "motion animation name",
    )?;
    AnimationDeclaration::with_timing(name, parse_declaration_timing(object)?)
        .map_err(motion_binding_error)
}

fn parse_declaration_timing(object: &Object<'_>) -> BindingResult<MotionTiming> {
    if let Some(timing) = optional_object(object, &["timing"])? {
        parse_timing(&timing)
    } else {
        parse_timing(object)
    }
}

fn parse_timing(object: &Object<'_>) -> BindingResult<MotionTiming> {
    ensure_record(object, "motion timing")?;
    let mut timing =
        MotionTiming::new(optional_number(object, &["durationMs", "duration_ms"])?.unwrap_or(0))
            .with_delay(optional_number(object, &["delayMs", "delay_ms"])?.unwrap_or(0));

    if let Some(value) = optional_raw(object, &["easing"])? {
        timing = timing.with_easing(parse_easing(&value)?);
    }
    if let Some(value) = optional_raw(object, &["repeat"])? {
        timing = timing.with_repeat(parse_repeat(&value)?);
    }
    if let Some(value) = optional_string(object, &["fill"], 16)? {
        timing = timing.with_fill(parse_fill(&value)?);
    }
    if let Some(value) = optional_string(object, &["direction"], 24)? {
        timing = timing.with_direction(parse_direction(&value)?);
    }
    if let Some(value) = optional_string(object, &["playState", "play_state"], 16)? {
        timing = timing.with_play_state(parse_play_state(&value)?);
    }
    Ok(timing)
}

fn parse_easing(value: &Unknown<'_>) -> BindingResult<MotionEasing> {
    match value.get_type().map_err(|cause| motion_invalid("motion easing").with_source(&cause))? {
        ValueType::String => {
            let easing = value
                .coerce_to_string()
                .map_err(|cause| motion_invalid("motion easing").with_source(&cause))?
                .into_utf8()
                .map_err(|cause| motion_invalid("motion easing").with_source(&cause))?
                .as_str()
                .map_err(|cause| motion_invalid("motion easing").with_source(&cause))?
                .to_owned();
            MotionEasing::from_str(&easing).map_err(motion_binding_error)
        }
        ValueType::Object => {
            let object = value
                .coerce_to_object()
                .map_err(|cause| motion_invalid("motion easing").with_source(&cause))?;
            let kind = string_value(&object, &["kind"], 24, "motion easing kind")?;
            match kind.as_str() {
                "cubic-bezier" => MotionEasing::cubic_bezier(
                    number_i16(&object, &["x1"], "motion cubic-bezier x1")?,
                    number_i16(&object, &["y1"], "motion cubic-bezier y1")?,
                    number_i16(&object, &["x2"], "motion cubic-bezier x2")?,
                    number_i16(&object, &["y2"], "motion cubic-bezier y2")?,
                )
                .map_err(motion_binding_error),
                "steps" => MotionEasing::steps(
                    number_u16(&object, &["count"], "motion steps count")?,
                    required_bool(&object, &["start"])?,
                )
                .map_err(motion_binding_error),
                _ => Err(motion_invalid("motion easing kind is unsupported")),
            }
        }
        _ => Err(motion_invalid("motion easing is malformed")),
    }
}

fn parse_repeat(value: &Unknown<'_>) -> BindingResult<MotionRepeat> {
    match value.get_type().map_err(|cause| motion_invalid("motion repeat").with_source(&cause))? {
        ValueType::String => {
            let value = value_string(value, "motion repeat")?;
            if value == "infinite" {
                Ok(MotionRepeat::Infinite)
            } else {
                Err(motion_invalid("motion repeat must be a count or infinite"))
            }
        }
        ValueType::Number => {
            MotionRepeat::try_count(number_u32_from_unknown(value, "motion repeat")?)
                .map_err(motion_binding_error)
        }
        _ => Err(motion_invalid("motion repeat is malformed")),
    }
}

fn parse_property(object: &Object<'_>, keys: &[&str]) -> BindingResult<MotionPropertyRef> {
    let value = required_raw_property(object, keys, "motion property")?;
    parse_property_value(&value)
}

fn parse_property_array_item(
    array: &Array<'_>,
    index: u32,
    label: &str,
) -> BindingResult<MotionPropertyRef> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|cause| motion_invalid(label).with_source(&cause))?
        .ok_or_else(|| motion_invalid(label))?;
    parse_property_value(&value)
}

fn parse_property_value(value: &Unknown<'_>) -> BindingResult<MotionPropertyRef> {
    match value.get_type().map_err(|cause| motion_invalid("motion property").with_source(&cause))? {
        ValueType::String => {
            let name = value_string(value, "motion property")?;
            if name.len() > sytui_engine::MAX_MOTION_NAME_BYTES {
                return Err(motion_limit("motion property name exceeds its byte limit"));
            }
            Ok(MotionPropertyRef::Name(name))
        }
        ValueType::Number => Ok(MotionPropertyRef::Id(
            sytui_engine::StylePropertyId::new(number_u32_from_unknown(value, "motion property")?)
                .map_err(|error| motion_invalid(error.to_string()))?,
        )),
        ValueType::Object => {
            let object = value
                .coerce_to_object()
                .map_err(|cause| motion_invalid("motion property").with_source(&cause))?;
            if let Some(name) =
                optional_string(&object, &["name"], sytui_engine::MAX_MOTION_NAME_BYTES)?
            {
                if optional_raw(&object, &["id"])?.is_some() {
                    return Err(motion_invalid("motion property must contain only name or id"));
                }
                return Ok(MotionPropertyRef::Name(name));
            }
            if optional_raw(&object, &["name"])?.is_some() {
                return Err(motion_invalid("motion property name is malformed"));
            }
            if optional_raw(&object, &["id"])?.is_some() {
                return Ok(MotionPropertyRef::Id(
                    sytui_engine::StylePropertyId::new(number_u32_from_object(
                        &object,
                        &["id"],
                        "motion property id",
                    )?)
                    .map_err(|error| motion_invalid(error.to_string()))?,
                ));
            }
            Err(motion_invalid("motion property requires a name or id"))
        }
        _ => Err(motion_invalid("motion property is malformed")),
    }
}

fn parse_style_value(object: &Object<'_>) -> BindingResult<StyleValue> {
    crate::style_registry::parse_style_value(object).map_err(|error| {
        BindingError::invalid_input(format!("SYTUI_MOTION_INVALID_VALUE: {}", error.message()))
    })
}
