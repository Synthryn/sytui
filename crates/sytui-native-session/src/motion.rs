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
    MotionPropertyRef, MotionRepeat, MotionStatus, MotionTimelinePhase, MotionTiming,
    MotionValueDeclaration, PaintColor, StyleSemanticColor, StyleValue, canonical_style_catalog,
};
use sytui_terminal::{
    MotionCommitResult, MotionFrame, MotionOwnerError, MotionStart, MotionStartRequest,
    MotionTransitionValue,
};

use crate::{BindingError, BindingResult};

/// A clock-free, canonical motion authoring handle.
pub struct NativeMotionAuthoring;

impl NativeMotionAuthoring {
    /// Construct a stateless motion authoring handle.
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

/// Convert a typed Node-API request into the engine-owned transition request.
pub(crate) fn motion_start_request(
    request: &NativeMotionStartRequest,
) -> BindingResult<MotionStartRequest> {
    let identity = parse_motion_identity(&request.identity)?;
    let policy = parse_motion_policy(request.policy.as_deref())?;
    if request.tracks.len() > sytui_engine::MAX_MOTION_PROPERTIES {
        return Err(motion_limit("native motion transition track limit exceeded"));
    }
    let timing = parse_native_timing(&request.timing)?;
    let property_refs = request
        .tracks
        .iter()
        .map(|track| motion_property_ref(&track.property))
        .collect::<BindingResult<Vec<_>>>()?;
    let declaration = sytui_engine::TransitionDeclaration::with_timing(property_refs, timing)
        .map_err(motion_binding_error)?;
    let catalog = canonical_style_catalog().map_err(|error| {
        BindingError::internal(format!("motion catalog admission failed: {error}"))
    })?;
    let transition = sytui_engine::MotionCompiler::new(catalog)
        .with_policy(policy)
        .compile_transition(&declaration)
        .map_err(motion_binding_error)?;
    let mut values = Vec::with_capacity(transition.properties().len());
    for property in transition.properties() {
        let Some(track) = request.tracks.iter().find(|track| {
            track.property.id == property.id().get()
                || (track.property.id == 0 && track.property.name == property.name())
        }) else {
            return Err(motion_invalid(
                "native motion track property disappeared during admission",
            ));
        };
        let from = style_value_from_native(&track.from)?;
        let to = style_value_from_native(&track.to)?;
        values.push(MotionTransitionValue::new(property.clone(), from, to));
    }
    MotionStartRequest::new(identity, values, transition.timing(), policy)
        .map_err(motion_owner_error)
}

/// Project a native owner start into its stable Node-API record.
pub(crate) fn project_motion_start(start: &MotionStart) -> NativeMotionStart {
    let handle = start.handle();
    NativeMotionStart {
        identity: handle.id().to_string(),
        generation: handle.generation().to_string(),
        frame: project_motion_frame(start.frame()),
        active: false,
        next_wake_micros: None,
    }
}

/// Project a sampled frame into its stable Node-API record.
pub(crate) fn project_motion_frame(frame: &MotionFrame) -> NativeMotionFrame {
    let timing = frame.timing();
    NativeMotionFrame {
        identity: frame.handle().id().to_string(),
        generation: frame.handle().generation().to_string(),
        sequence: frame.sequence().to_string(),
        time_micros: frame.time_micros().to_string(),
        phase: motion_phase_name(timing.phase()).to_owned(),
        progress: u32::from(timing.progress()),
        eased_progress: u32::from(timing.eased_progress()),
        final_frame: frame.is_final(),
        values: frame
            .values()
            .iter()
            .map(|value| NativeMotionValue {
                property: project_property(value.property()),
                ..project_style_value(value.value())
            })
            .collect(),
    }
}

/// Project a frame commit result into its stable Node-API record.
pub(crate) fn project_motion_commit(
    result: MotionCommitResult,
    transaction: u64,
) -> NativeMotionCommitAcknowledgement {
    NativeMotionCommitAcknowledgement {
        accepted: result.accepted(),
        active: result.active(),
        cancelled: result.cancelled(),
        transaction: transaction.to_string(),
        next_wake_micros: result.next_wake_micros().map(|value| value.to_string()),
    }
}

pub(crate) fn motion_owner_error(error: MotionOwnerError) -> BindingError {
    match error {
        MotionOwnerError::Sampling(error) => BindingError::invalid_input(error.to_string()),
        MotionOwnerError::Deadline(error) => BindingError::invalid_state(error.to_string()),
        MotionOwnerError::Closed
        | MotionOwnerError::Duplicate
        | MotionOwnerError::Capacity
        | MotionOwnerError::InvalidRequest
        | MotionOwnerError::StaleHandle
        | MotionOwnerError::StaleFrame
        | MotionOwnerError::GenerationOverflow
        | MotionOwnerError::SessionEpochOverflow => BindingError::invalid_state(error.to_string()),
    }
}

pub(crate) fn parse_motion_identity(value: &str) -> BindingResult<u64> {
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || !value.chars().all(|character| character.is_ascii_digit())
    {
        return Err(motion_invalid("native motion identity must be a decimal integer"));
    }
    let value = value
        .parse::<u64>()
        .map_err(|_| motion_invalid("native motion identity is out of range"))?;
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
    value.parse::<u64>().map_err(|_| motion_invalid(format!("{label} is out of range")))
}

pub(crate) fn parse_motion_transaction(value: &str) -> BindingResult<u64> {
    let transaction = parse_motion_generation(value, "native motion transaction")?;
    if transaction == 0 {
        return Err(motion_invalid("native motion transaction must be non-zero"));
    }
    Ok(transaction)
}

fn parse_motion_policy(value: Option<&str>) -> BindingResult<MotionPolicy> {
    match value.unwrap_or("full") {
        "full" => Ok(MotionPolicy::Full),
        "reduced" => Ok(MotionPolicy::Reduced),
        "disabled" => Ok(MotionPolicy::Disabled),
        _ => Err(motion_invalid("native motion policy must be full, reduced, or disabled")),
    }
}

fn motion_property_ref(value: &NativeMotionProperty) -> BindingResult<MotionPropertyRef> {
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

fn parse_native_timing(value: &NativeMotionTiming) -> BindingResult<MotionTiming> {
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

fn style_value_from_native(value: &NativeMotionValue) -> BindingResult<StyleValue> {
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
        .map_err(|_| motion_invalid(format!("{label} is out of range")))
}

fn parse_unsigned_decimal(value: Option<&str>, label: &str) -> BindingResult<u64> {
    value
        .ok_or_else(|| motion_invalid(format!("{label} is missing")))?
        .parse::<u64>()
        .map_err(|_| motion_invalid(format!("{label} is out of range")))
}

fn channel_u8(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| motion_invalid(format!("native motion {label} exceeds 255")))
}

fn motion_phase_name(value: MotionTimelinePhase) -> &'static str {
    match value {
        MotionTimelinePhase::BeforeDelay => "before-delay",
        MotionTimelinePhase::Active => "active",
        MotionTimelinePhase::After => "after",
        MotionTimelinePhase::Cancelled => "cancelled",
    }
}

/// Compiled motion timeline returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTimeline {
    pub policy: String,
    pub transitions: Vec<NativeMotionTransition>,
    pub keyframes: Vec<NativeMotionKeyframes>,
    pub animations: Vec<NativeMotionAnimation>,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled transition projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTransition {
    pub properties: Vec<NativeMotionProperty>,
    pub timing: NativeMotionTiming,
    pub status: String,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Compiled named keyframe projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionKeyframes {
    pub name: String,
    pub frames: Vec<NativeMotionKeyframe>,
    pub properties: Vec<NativeMotionProperty>,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// One compiled keyframe projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionKeyframe {
    pub offset: u32,
    pub declarations: Vec<NativeMotionValue>,
}

/// Compiled animation projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionAnimation {
    pub name: String,
    pub timing: NativeMotionTiming,
    pub status: String,
    pub keyframes: NativeMotionKeyframes,
    pub diagnostics: Vec<NativeMotionDiagnostic>,
}

/// Resolved property metadata retained by the motion compiler.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionProperty {
    pub id: u32,
    pub name: String,
    pub mode: String,
    pub value_kind: String,
    pub invalidation: String,
}

/// One compiled motion value with its resolved property contract.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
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
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionLength {
    pub kind: String,
    pub value: Option<u32>,
    pub grow: Option<u32>,
    pub shrink: Option<u32>,
}

/// An RGBA value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionColor {
    pub red: u32,
    pub green: u32,
    pub blue: u32,
    pub alpha: u32,
}

/// A semantic color value in a compiled motion declaration.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionSemanticColor {
    pub kind: String,
    pub name: Option<String>,
}

/// Policy or compiler diagnostic retained in deterministic declaration order.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionDiagnostic {
    pub code: String,
    pub property: Option<String>,
    pub detail: String,
}

/// Policy-adjusted timing metadata.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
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
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionCubicBezier {
    pub x1: i32,
    pub y1: i32,
    pub x2: i32,
    pub y2: i32,
}

/// Bounded steps easing metadata.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionSteps {
    pub count: u32,
    pub start: bool,
}

/// One pair of typed values submitted to the native transition owner.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionTransitionTrack {
    pub property: NativeMotionProperty,
    pub from: NativeMotionValue,
    pub to: NativeMotionValue,
}

/// Request to admit one transition into a native session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionStartRequest {
    pub identity: String,
    pub tracks: Vec<NativeMotionTransitionTrack>,
    pub timing: NativeMotionTiming,
    pub policy: Option<String>,
}

/// One sampled native transition frame ready for a host mutation commit.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionFrame {
    pub identity: String,
    pub generation: String,
    pub sequence: String,
    pub time_micros: String,
    pub phase: String,
    pub progress: u32,
    pub eased_progress: u32,
    pub final_frame: bool,
    pub values: Vec<NativeMotionValue>,
}

/// Result returned after an initial or sampled frame's owning commit settles.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionCommitAcknowledgement {
    pub accepted: bool,
    pub active: bool,
    pub cancelled: bool,
    pub transaction: String,
    pub next_wake_micros: Option<String>,
}

/// Result returned when one transition is admitted.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMotionStart {
    pub identity: String,
    pub generation: String,
    pub frame: NativeMotionFrame,
    pub active: bool,
    pub next_wake_micros: Option<String>,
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
