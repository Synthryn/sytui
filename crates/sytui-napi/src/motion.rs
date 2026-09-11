//! Rust-owned Node-API admission for bounded motion declarations.
//!
//! The binding accepts records, immediately turns them into the engine's
//! `MotionDeclarations`, and returns only the compiled clock-free projection.
//! It never owns a clock, scheduler, or playback state.

use std::str::FromStr;

use napi::JsValue;
use napi::bindgen_prelude::{Array, Object, Unknown, ValueType};
use napi_derive::napi;
use sytui_engine::{
    AnimationDeclaration, CompiledAnimation, CompiledKeyframes, CompiledMotionKeyframe,
    CompiledMotionProperty, CompiledMotionTimeline, CompiledMotionValue, CompiledTransition,
    KeyframeSet, LayoutLength, MotionCompileError, MotionDeclarations, MotionDiagnostic,
    MotionDirection, MotionEasing, MotionFill, MotionKeyframe, MotionPlayState, MotionPolicy,
    MotionPropertyRef, MotionRepeat, MotionStatus, MotionTiming, MotionValueDeclaration,
    PaintColor, StyleSemanticColor, StyleValue, canonical_style_catalog,
};

use crate::{BindingError, BindingResult};

/// A clock-free, canonical motion authoring handle.
#[napi]
pub struct NativeMotionAuthoring;

#[napi]
impl NativeMotionAuthoring {
    /// Construct a stateless motion authoring handle.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self
    }

    /// Admit and compile bounded motion declarations through the canonical
    /// Rust style catalog.
    ///
    /// The input record contains optional `policy`, `transitions`, `keyframes`,
    /// and `animations` fields. A successful result contains no scheduler or
    /// clock state; it is safe to retain and pass to a later native owner.
    #[napi]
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
                Ok(project_timeline(&timeline))
            },
        )
    }
}

impl Default for NativeMotionAuthoring {
    fn default() -> Self {
        Self::new()
    }
}

/// Compiled motion timeline returned by native admission.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionTimeline {
    pub policy: String,
    pub transitions: Vec<NativeMotionTransition>,
    pub keyframes: Vec<NativeMotionKeyframes>,
    pub animations: Vec<NativeMotionAnimation>,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled transition projection.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionTransition {
    pub properties: Vec<NativeMotionProperty>,
    pub timing: NativeMotionTiming,
    pub status: String,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled named keyframe projection.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionKeyframes {
    pub name: String,
    pub frames: Vec<NativeMotionKeyframe>,
    pub properties: Vec<NativeMotionProperty>,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// One compiled keyframe projection.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionKeyframe {
    pub offset: u32,
    pub declarations: Vec<NativeMotionValue>,
}

/// Compiled animation projection.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionAnimation {
    pub name: String,
    pub timing: NativeMotionTiming,
    pub status: String,
    pub keyframes: NativeMotionKeyframes,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Resolved property metadata retained by the motion compiler.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionProperty {
    pub id: u32,
    pub name: String,
    pub mode: String,
    pub value_kind: String,
    pub invalidation: String,
}

/// One compiled motion value with its resolved property contract.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionValue {
    pub property: NativeMotionProperty,
    pub kind: String,
    pub boolean: Option<bool>,
    pub integer: Option<String>,
    pub raw: Option<String>,
    pub scale: Option<u32>,
    pub numerator: Option<String>,
    pub denominator: Option<String>,
    pub length: Option<NativeMotionLength>,
    pub color: Option<NativeMotionColor>,
    pub semantic_color: Option<NativeMotionSemanticColor>,
    pub text: Option<String>,
    pub bytes: Option<Vec<u32>>,
    pub enumeration: Option<String>,
}

/// A typed length value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionLength {
    pub kind: String,
    pub value: Option<u32>,
    pub grow: Option<u32>,
    pub shrink: Option<u32>,
}

/// An RGBA value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionColor {
    pub red: u32,
    pub green: u32,
    pub blue: u32,
    pub alpha: u32,
}

/// A semantic color value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionSemanticColor {
    pub kind: String,
    pub name: Option<String>,
}

/// Policy or compiler diagnostic retained in deterministic declaration order.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionDiagnostic {
    pub code: String,
    pub property: Option<String>,
    pub detail: String,
}

/// Policy-adjusted timing metadata.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionTiming {
    pub duration_ms: u32,
    pub delay_ms: u32,
    pub easing: String,
    pub cubic_bezier: Option<NativeMotionCubicBezier>,
    pub steps: Option<NativeMotionSteps>,
    pub repeat: Option<u32>,
    pub infinite: bool,
    pub fill: String,
    pub direction: String,
    pub play_state: String,
}

/// Cubic-bezier control points in the engine's signed basis-point domain.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionCubicBezier {
    pub x1: i32,
    pub y1: i32,
    pub x2: i32,
    pub y2: i32,
}

/// Bounded steps easing metadata.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeMotionSteps {
    pub count: u32,
    pub start: bool,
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
    match value.get_type().map_err(|_| motion_invalid("motion easing"))? {
        ValueType::String => {
            let easing = value
                .coerce_to_string()
                .map_err(|_| motion_invalid("motion easing"))?
                .into_utf8()
                .map_err(|_| motion_invalid("motion easing"))?
                .as_str()
                .map_err(|_| motion_invalid("motion easing"))?
                .to_owned();
            MotionEasing::from_str(&easing).map_err(motion_binding_error)
        }
        ValueType::Object => {
            let object = value.coerce_to_object().map_err(|_| motion_invalid("motion easing"))?;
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
    match value.get_type().map_err(|_| motion_invalid("motion repeat"))? {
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

fn parse_fill(value: &str) -> BindingResult<MotionFill> {
    match value {
        "none" => Ok(MotionFill::None),
        "backwards" => Ok(MotionFill::Backwards),
        "forwards" => Ok(MotionFill::Forwards),
        "both" => Ok(MotionFill::Both),
        _ => Err(motion_invalid("motion fill is unsupported")),
    }
}

fn parse_direction(value: &str) -> BindingResult<MotionDirection> {
    match value {
        "normal" => Ok(MotionDirection::Normal),
        "reverse" => Ok(MotionDirection::Reverse),
        "alternate" => Ok(MotionDirection::Alternate),
        "alternate-reverse" => Ok(MotionDirection::AlternateReverse),
        _ => Err(motion_invalid("motion direction is unsupported")),
    }
}

fn parse_play_state(value: &str) -> BindingResult<MotionPlayState> {
    match value {
        "running" => Ok(MotionPlayState::Running),
        "paused" => Ok(MotionPlayState::Paused),
        _ => Err(motion_invalid("motion play state is unsupported")),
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
        .map_err(|_| motion_invalid(label))?
        .ok_or_else(|| motion_invalid(label))?;
    parse_property_value(&value)
}

fn parse_property_value(value: &Unknown<'_>) -> BindingResult<MotionPropertyRef> {
    match value.get_type().map_err(|_| motion_invalid("motion property"))? {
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
            let object = value.coerce_to_object().map_err(|_| motion_invalid("motion property"))?;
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

fn project_timeline(timeline: &CompiledMotionTimeline) -> NativeMotionTimeline {
    NativeMotionTimeline {
        policy: timeline.policy().as_str().to_owned(),
        transitions: timeline.transitions().iter().map(project_transition).collect(),
        keyframes: timeline.keyframes().iter().map(project_keyframes).collect(),
        animations: timeline.animations().iter().map(project_animation).collect(),
        diagnostics: timeline.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_transition(value: &CompiledTransition) -> NativeMotionTransition {
    NativeMotionTransition {
        properties: value.properties().iter().map(project_property).collect(),
        timing: project_timing(value.timing()),
        status: status_name(value.status()).to_owned(),
        diagnostics: value.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_keyframes(value: &CompiledKeyframes) -> NativeMotionKeyframes {
    NativeMotionKeyframes {
        name: value.name().to_owned(),
        frames: value.frames().iter().map(project_keyframe).collect(),
        properties: value.properties().iter().map(project_property).collect(),
        diagnostics: value.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_keyframe(value: &CompiledMotionKeyframe) -> NativeMotionKeyframe {
    NativeMotionKeyframe {
        offset: u32::from(value.offset()),
        declarations: value.declarations().iter().map(project_value).collect(),
    }
}

fn project_animation(value: &CompiledAnimation) -> NativeMotionAnimation {
    NativeMotionAnimation {
        name: value.name().to_owned(),
        timing: project_timing(value.timing()),
        status: status_name(value.status()).to_owned(),
        keyframes: project_keyframes(value.keyframes()),
        diagnostics: value.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_property(value: &CompiledMotionProperty) -> NativeMotionProperty {
    NativeMotionProperty {
        id: value.id().get(),
        name: value.name().to_owned(),
        mode: if value.is_interpolated() { "interpolated" } else { "discrete" }.to_owned(),
        value_kind: value.value_kind().as_str().to_owned(),
        invalidation: value.invalidation().as_str().to_owned(),
    }
}

fn project_value(value: &CompiledMotionValue) -> NativeMotionValue {
    let typed = project_style_value(value.value());
    NativeMotionValue { property: project_property(value.property()), ..typed }
}

fn project_style_value(value: &StyleValue) -> NativeMotionValue {
    let mut output = NativeMotionValue {
        property: NativeMotionProperty {
            id: 0,
            name: String::new(),
            mode: String::new(),
            value_kind: String::new(),
            invalidation: String::new(),
        },
        kind: value.kind().as_str().to_owned(),
        boolean: None,
        integer: None,
        raw: None,
        scale: None,
        numerator: None,
        denominator: None,
        length: None,
        color: None,
        semantic_color: None,
        text: None,
        bytes: None,
        enumeration: None,
    };
    match value {
        StyleValue::Boolean(value) => output.boolean = Some(*value),
        StyleValue::Integer(value) => output.integer = Some(value.to_string()),
        StyleValue::FixedPoint { raw, scale } => {
            output.raw = Some(raw.to_string());
            output.scale = Some(u32::from(*scale));
        }
        StyleValue::Fraction { numerator, denominator } => {
            output.numerator = Some(numerator.to_string());
            output.denominator = Some(denominator.to_string());
        }
        StyleValue::Length(value) => output.length = Some(project_length(*value)),
        StyleValue::Color(value) => output.color = Some(project_color(*value)),
        StyleValue::SemanticColor(value) => {
            output.semantic_color = Some(project_semantic_color(value));
        }
        StyleValue::Text(value) => output.text = Some(value.clone()),
        StyleValue::Bytes(value) => {
            output.bytes = Some(value.iter().map(|value| u32::from(*value)).collect());
        }
        StyleValue::Enum(value) => output.enumeration = Some(value.clone()),
    }
    output
}

fn project_length(value: LayoutLength) -> NativeMotionLength {
    match value {
        LayoutLength::Fixed(value) => NativeMotionLength {
            kind: "fixed".to_owned(),
            value: Some(value),
            grow: None,
            shrink: None,
        },
        LayoutLength::Percent(value) => NativeMotionLength {
            kind: "percent".to_owned(),
            value: Some(value),
            grow: None,
            shrink: None,
        },
        LayoutLength::Auto => {
            NativeMotionLength { kind: "auto".to_owned(), value: None, grow: None, shrink: None }
        }
        LayoutLength::Flex { grow, shrink } => NativeMotionLength {
            kind: "flex".to_owned(),
            value: None,
            grow: Some(grow),
            shrink: Some(shrink),
        },
    }
}

fn project_color(value: PaintColor) -> NativeMotionColor {
    NativeMotionColor {
        red: u32::from(value.red),
        green: u32::from(value.green),
        blue: u32::from(value.blue),
        alpha: u32::from(value.alpha),
    }
}

fn project_semantic_color(value: &StyleSemanticColor) -> NativeMotionSemanticColor {
    match value {
        StyleSemanticColor::TerminalDefault => {
            NativeMotionSemanticColor { kind: "terminal-default".to_owned(), name: None }
        }
        StyleSemanticColor::Token(name) => {
            NativeMotionSemanticColor { kind: "token".to_owned(), name: Some(name.clone()) }
        }
    }
}

fn project_diagnostic(value: &MotionDiagnostic) -> NativeMotionDiagnostic {
    NativeMotionDiagnostic {
        code: value.code().to_owned(),
        property: value.property_name().map(str::to_owned),
        detail: value.detail().to_owned(),
    }
}

fn project_timing(value: MotionTiming) -> NativeMotionTiming {
    let (easing, cubic_bezier, steps) = match value.easing() {
        MotionEasing::CubicBezier { x1, y1, x2, y2 } => (
            "cubic-bezier".to_owned(),
            Some(NativeMotionCubicBezier {
                x1: i32::from(x1),
                y1: i32::from(y1),
                x2: i32::from(x2),
                y2: i32::from(y2),
            }),
            None,
        ),
        MotionEasing::Steps { count, start } => {
            ("steps".to_owned(), None, Some(NativeMotionSteps { count: u32::from(count), start }))
        }
        easing => (easing.as_str().to_owned(), None, None),
    };
    let (repeat, infinite) = match value.repeat() {
        MotionRepeat::Count(value) => (Some(value), false),
        MotionRepeat::Infinite => (None, true),
    };
    NativeMotionTiming {
        duration_ms: value.duration_ms(),
        delay_ms: value.delay_ms(),
        easing,
        cubic_bezier,
        steps,
        repeat,
        infinite,
        fill: fill_name(value.fill()).to_owned(),
        direction: direction_name(value.direction()).to_owned(),
        play_state: play_state_name(value.play_state()).to_owned(),
    }
}

const fn status_name(value: MotionStatus) -> &'static str {
    match value {
        MotionStatus::Enabled => "enabled",
        MotionStatus::Simplified => "simplified",
        MotionStatus::Disabled => "disabled",
    }
}

const fn fill_name(value: MotionFill) -> &'static str {
    match value {
        MotionFill::None => "none",
        MotionFill::Backwards => "backwards",
        MotionFill::Forwards => "forwards",
        MotionFill::Both => "both",
    }
}

const fn direction_name(value: MotionDirection) -> &'static str {
    match value {
        MotionDirection::Normal => "normal",
        MotionDirection::Reverse => "reverse",
        MotionDirection::Alternate => "alternate",
        MotionDirection::AlternateReverse => "alternate-reverse",
    }
}

const fn play_state_name(value: MotionPlayState) -> &'static str {
    match value {
        MotionPlayState::Running => "running",
        MotionPlayState::Paused => "paused",
    }
}

fn number_u32_from_object(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<u32> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|_| motion_invalid(label))? != ValueType::Number {
        return Err(motion_invalid(label));
    }
    let value = value.coerce_to_number().map_err(|_| motion_invalid(label))?;
    let value = value.get_double().map_err(|_| motion_invalid(label))?;
    if !value.is_finite() || value.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&value) {
        return Err(motion_invalid(label));
    }
    Ok(value as u32)
}

fn number_u16(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<u16> {
    u16::try_from(number_u32_from_object(object, keys, label)?).map_err(|_| motion_invalid(label))
}

fn number_i16(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<i16> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|_| motion_invalid(label))? != ValueType::Number {
        return Err(motion_invalid(label));
    }
    let value = value.coerce_to_number().map_err(|_| motion_invalid(label))?;
    let value = value.get_double().map_err(|_| motion_invalid(label))?;
    if !value.is_finite()
        || value.fract() != 0.0
        || value < f64::from(i16::MIN)
        || value > f64::from(i16::MAX)
    {
        return Err(motion_invalid(label));
    }
    Ok(value as i16)
}

fn optional_number(object: &Object<'_>, keys: &[&str]) -> BindingResult<Option<u32>> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(None) };
    number_u32_from_unknown(&value, keys[0]).map(Some)
}

fn number_u32_from_unknown(value: &Unknown<'_>, label: &str) -> BindingResult<u32> {
    if value.get_type().map_err(|_| motion_invalid(label))? != ValueType::Number {
        return Err(motion_invalid(label));
    }
    let value = value.coerce_to_number().map_err(|_| motion_invalid(label))?;
    let value = value.get_double().map_err(|_| motion_invalid(label))?;
    if !value.is_finite() || value.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&value) {
        return Err(motion_invalid(label));
    }
    Ok(value as u32)
}

fn required_bool(object: &Object<'_>, keys: &[&str]) -> BindingResult<bool> {
    let value = required_raw_property(object, keys, "motion boolean")?;
    if value.get_type().map_err(|_| motion_invalid("motion boolean"))? != ValueType::Boolean {
        return Err(motion_invalid("motion boolean"));
    }
    value.coerce_to_bool().map_err(|_| motion_invalid("motion boolean"))
}

fn value_string(value: &Unknown<'_>, label: &str) -> BindingResult<String> {
    value
        .coerce_to_string()
        .map_err(|_| motion_invalid(label))?
        .into_utf8()
        .map_err(|_| motion_invalid(label))?
        .as_str()
        .map_err(|_| motion_invalid(label))
        .map(str::to_owned)
}

fn ensure_record(object: &Object<'_>, label: &str) -> BindingResult<()> {
    if object.is_array().map_err(|_| motion_invalid(label))? {
        Err(motion_invalid(label))
    } else {
        Ok(())
    }
}

fn optional_raw<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Unknown<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    object.get::<Unknown>(key).map_err(|_| motion_invalid(keys[0]))
}

fn required_raw_property<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Unknown<'env>> {
    optional_raw(object, keys)?.ok_or_else(|| motion_invalid(format!("{label} is required")))
}

fn present_key<'a>(object: &Object<'_>, keys: &'a [&'a str]) -> BindingResult<Option<&'a str>> {
    for key in keys {
        let Some(value) = object.get::<Unknown>(key).map_err(|_| motion_invalid(*key))? else {
            continue;
        };
        return match value.get_type().map_err(|_| motion_invalid(*key))? {
            ValueType::Null | ValueType::Undefined => Ok(None),
            _ => Ok(Some(key)),
        };
    }
    Ok(None)
}

fn optional_string(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|_| motion_invalid(key))?
        .ok_or_else(|| motion_invalid(key))?;
    if value.get_type().map_err(|_| motion_invalid(key))? != ValueType::String {
        return Err(motion_invalid(key));
    }
    let text = value_string(&value, key)?;
    if text.len() > maximum {
        return Err(motion_limit(format!("{key} exceeds its byte limit")));
    }
    Ok(Some(text))
}

fn string_value(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    label: &str,
) -> BindingResult<String> {
    optional_string(object, keys, maximum)?
        .ok_or_else(|| motion_invalid(format!("{label} is required")))
}

fn optional_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Object<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|_| motion_invalid(key))?
        .ok_or_else(|| motion_invalid(key))?;
    if value.get_type().map_err(|_| motion_invalid(key))? != ValueType::Object
        || value.is_array().map_err(|_| motion_invalid(key))?
    {
        return Err(motion_invalid(key));
    }
    Ok(Some(
        object
            .get::<Object>(key)
            .map_err(|_| motion_invalid(key))?
            .ok_or_else(|| motion_invalid(key))?,
    ))
}

fn required_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Object<'env>> {
    optional_object(object, keys)?.ok_or_else(|| motion_invalid(format!("{label} is required")))
}

fn optional_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Array<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|_| motion_invalid(key))?
        .ok_or_else(|| motion_invalid(key))?;
    if !value.is_array().map_err(|_| motion_invalid(key))? {
        return Err(motion_invalid(key));
    }
    Ok(Some(
        object
            .get::<Array>(key)
            .map_err(|_| motion_invalid(key))?
            .ok_or_else(|| motion_invalid(key))?,
    ))
}

fn required_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Array<'env>> {
    optional_array(object, keys)?.ok_or_else(|| motion_invalid(format!("{label} is required")))
}

fn array_object<'env>(array: &Array<'env>, index: u32, label: &str) -> BindingResult<Object<'env>> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|_| motion_invalid(label))?
        .ok_or_else(|| motion_invalid(label))?;
    if value.get_type().map_err(|_| motion_invalid(label))? != ValueType::Object
        || value.is_array().map_err(|_| motion_invalid(label))?
    {
        return Err(motion_invalid(label));
    }
    array
        .get::<Object>(index)
        .map_err(|_| motion_invalid(label))?
        .ok_or_else(|| motion_invalid(label))
}

fn bounded_count(value: u32, maximum: usize, label: &str) -> BindingResult<()> {
    if usize::try_from(value).unwrap_or(usize::MAX) > maximum {
        Err(motion_limit(format!("{label} count exceeds its limit")))
    } else {
        Ok(())
    }
}

fn motion_invalid(message: impl Into<String>) -> BindingError {
    BindingError::invalid_input(format!("SYTUI_MOTION_INVALID_VALUE: {}", message.into()))
}

fn motion_limit(message: impl Into<String>) -> BindingError {
    BindingError::invalid_input(format!("SYTUI_MOTION_LIMIT_EXCEEDED: {}", message.into()))
}

fn motion_binding_error(error: MotionCompileError) -> BindingError {
    BindingError::invalid_input(format!("{}: {}", error.code(), error.message()))
}

fn motion_error(error: MotionCompileError) -> napi::Error {
    napi::Error::from(motion_binding_error(error))
}
