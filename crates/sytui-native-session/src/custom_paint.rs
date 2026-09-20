//! Node-API records and the native owner for typed custom `PaintIR` nodes.

use std::sync::Mutex;

use napi::bindgen_prelude::{Array, JsObjectValue, JsValue, Object, Unknown, ValueType};
use napi::{JsNumber, JsString};
use napi_derive::napi;
use sytui_engine::{
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintError, CustomPaintFallback,
    CustomPaintGeometry, CustomPaintNode, CustomPaintPathCommand, CustomPaintPayload,
    CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry, CustomPaintSemanticRole,
    CustomPaintSemantics, MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES, PaintColor, PaintPoint,
    PaintRect,
};
use sytui_protocol::{
    BoundedText, ClipRect, CustomPaintCellFallback as ProtocolCustomPaintCellFallback,
    CustomPaintColor as ProtocolCustomPaintColor,
    CustomPaintFallback as ProtocolCustomPaintFallback,
    CustomPaintNodeValue as ProtocolCustomPaintNodeValue,
    CustomPaintPathCommand as ProtocolCustomPaintPathCommand,
    CustomPaintPayload as ProtocolCustomPaintPayload,
    CustomPaintSemanticRole as ProtocolCustomPaintSemanticRole,
    CustomPaintSemantics as ProtocolCustomPaintSemantics, HostHandle,
    MAX_CUSTOM_PAINT_DIMENSION as PROTOCOL_CUSTOM_PAINT_DIMENSION,
    MAX_CUSTOM_PAINT_ID_BYTES as PROTOCOL_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_TEXT_BYTES as PROTOCOL_CUSTOM_PAINT_TEXT_BYTES, NodeGeneration, NodeId,
    Revision, SessionId, TransactionId,
};

use crate::{BindingError, BindingResult};

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintColor {
    pub red: u32,
    pub green: u32,
    pub blue: u32,
    pub alpha: Option<u32>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintPathCommand {
    /// One of `move-to`, `line-to`, `quad-to`, `cubic-to`, or `close`.
    pub kind: String,
    pub point: Option<NativeCustomPaintPoint>,
    pub control: Option<NativeCustomPaintPoint>,
    pub control_a: Option<NativeCustomPaintPoint>,
    pub control_b: Option<NativeCustomPaintPoint>,
    pub to: Option<NativeCustomPaintPoint>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintPayload {
    /// One of `solid`, `text`, or `path`.
    pub kind: String,
    pub color: Option<NativeCustomPaintColor>,
    pub text: Option<String>,
    pub commands: Option<Vec<NativeCustomPaintPathCommand>>,
    pub fill: Option<NativeCustomPaintColor>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintCellFallback {
    /// One of `solid` or `text`.
    pub kind: String,
    pub color: Option<NativeCustomPaintColor>,
    pub text: Option<String>,
    pub foreground: Option<NativeCustomPaintColor>,
    pub background: Option<NativeCustomPaintColor>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintFallback {
    /// One of `cell` or `unsupported`.
    pub kind: String,
    pub cell: Option<NativeCustomPaintCellFallback>,
    pub capability: Option<String>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintSemantics {
    /// One of `graphic`, `text`, `status`, or `image`.
    pub role: String,
    pub label: String,
    pub value: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintRegistrationInput {
    pub id: String,
    pub revision: String,
    pub payload: String,
    pub fallback: Option<NativeCustomPaintFallback>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintRegistration {
    pub contract_id: String,
    pub id: String,
    pub revision: String,
    pub payload: String,
    pub fallback: Option<NativeCustomPaintFallback>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintNodeRequest {
    pub id: String,
    pub revision: String,
    pub payload: NativeCustomPaintPayload,
    pub bounds: NativeCustomPaintRect,
    pub clip: Option<NativeCustomPaintRect>,
    pub damage: NativeCustomPaintRect,
    pub semantics: NativeCustomPaintSemantics,
}

/// Complete raw value carried by a retained custom-paint mutation.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintNodeValue {
    pub id: String,
    pub revision: String,
    pub payload: NativeCustomPaintPayload,
    pub bounds: NativeCustomPaintRect,
    pub clip: Option<NativeCustomPaintRect>,
    pub damage: NativeCustomPaintRect,
    pub semantics: NativeCustomPaintSemantics,
    pub fallback: NativeCustomPaintFallback,
}

/// Owned mutation data after the raw N-API request has passed preflight.
#[derive(Debug)]
pub struct NativeCustomPaintMutation {
    pub(crate) handle: HostHandle,
    pub(crate) transaction: TransactionId,
    pub(crate) value: Option<ProtocolCustomPaintNodeValue>,
}

#[derive(Clone, Copy)]
struct RawString<'env> {
    value: JsString<'env>,
    bytes: usize,
}

#[derive(Clone, Copy)]
struct RawNumber<'env> {
    value: JsNumber<'env>,
    number: f64,
}

#[derive(Clone, Copy)]
struct RawColor<'env> {
    red: RawNumber<'env>,
    green: RawNumber<'env>,
    blue: RawNumber<'env>,
    alpha: Option<RawNumber<'env>>,
}

#[derive(Clone, Copy)]
struct RawPoint<'env> {
    x: RawNumber<'env>,
    y: RawNumber<'env>,
}

#[derive(Clone, Copy)]
struct RawRect<'env> {
    x: RawNumber<'env>,
    y: RawNumber<'env>,
    width: RawNumber<'env>,
    height: RawNumber<'env>,
}

struct RawPathCommand<'env> {
    kind: RawString<'env>,
    point: Option<RawPoint<'env>>,
    control: Option<RawPoint<'env>>,
    control_a: Option<RawPoint<'env>>,
    control_b: Option<RawPoint<'env>>,
    to: Option<RawPoint<'env>>,
}

struct RawPayload<'env> {
    kind: RawString<'env>,
    color: Option<RawColor<'env>>,
    text: Option<RawString<'env>>,
    commands: Option<Vec<RawPathCommand<'env>>>,
    fill: Option<RawColor<'env>>,
}

struct RawCellFallback<'env> {
    kind: RawString<'env>,
    color: Option<RawColor<'env>>,
    text: Option<RawString<'env>>,
    foreground: Option<RawColor<'env>>,
    background: Option<RawColor<'env>>,
}

struct RawFallback<'env> {
    kind: RawString<'env>,
    cell: Option<RawCellFallback<'env>>,
    capability: Option<RawString<'env>>,
}

struct RawSemantics<'env> {
    role: RawString<'env>,
    label: RawString<'env>,
    value: Option<RawString<'env>>,
    description: Option<RawString<'env>>,
}

struct RawNode<'env> {
    id: RawString<'env>,
    revision: RawString<'env>,
    payload: RawPayload<'env>,
    bounds: RawRect<'env>,
    clip: Option<RawRect<'env>>,
    damage: RawRect<'env>,
    semantics: RawSemantics<'env>,
    fallback: Option<RawFallback<'env>>,
}

struct RawRegistration<'env> {
    id: RawString<'env>,
    revision: RawString<'env>,
    payload: RawString<'env>,
    fallback: Option<RawFallback<'env>>,
}

pub struct RawMutation<'env> {
    session: u64,
    node: u64,
    generation: u64,
    transaction: u64,
    value: Option<RawNode<'env>>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintUsage {
    pub payload_bytes: u32,
    pub path_commands: u32,
    pub text_bytes: u32,
    pub semantic_bytes: u32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomPaintNode {
    pub contract_id: String,
    pub id: String,
    pub revision: String,
    pub payload_kind: String,
    pub payload: NativeCustomPaintPayload,
    pub bounds: NativeCustomPaintRect,
    pub clip: Option<NativeCustomPaintRect>,
    pub damage: NativeCustomPaintRect,
    pub visible_bounds: Option<NativeCustomPaintRect>,
    pub semantics: NativeCustomPaintSemantics,
    pub fallback: Option<NativeCustomPaintFallback>,
    pub required_capability: Option<String>,
    pub registered: bool,
    pub usage: NativeCustomPaintUsage,
}

/// Host-owned, registry-scoped custom paint authority.
pub struct NativeCustomPaintRegistry {
    registry: Mutex<CustomPaintRegistry>,
}

impl NativeCustomPaintRegistry {
    /// Create an empty registry whose authority is minted by the engine.
    pub fn new() -> Self {
        Self { registry: Mutex::new(CustomPaintRegistry::new()) }
    }

    /// Admit one typed registration through the canonical engine validator.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the registration is malformed or rejected
    /// by the engine's version, identity, fallback, or registry limits.
    pub fn register(
        &self,
        registration: Object<'_>,
    ) -> napi::Result<NativeCustomPaintRegistration> {
        let raw = preflight_registration(&registration)?;
        self.register_record(materialize_registration(raw)?)
    }

    fn register_record(
        &self,
        registration: NativeCustomPaintRegistrationInput,
    ) -> napi::Result<NativeCustomPaintRegistration> {
        let registration = registration.into_engine()?;
        let mut registry = self.registry.lock().map_err(|_| {
            napi::Error::from(BindingError::internal("custom paint registry lock is poisoned"))
        })?;
        registry.register(registration.clone()).map_err(custom_paint_error)?;
        Ok(native_registration(&registration))
    }

    /// Instantiate a node through the registry-owned engine authority.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the node declaration is malformed or does
    /// not match an admitted registration.
    pub fn instantiate(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        let raw = preflight_node(&request)?;
        self.instantiate_record(materialize_node(raw)?, false)
    }

    /// Instantiate a node using the engine's separate bounds, clip, and damage
    /// operation while retaining the same registry authority.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the node declaration is malformed or does
    /// not match an admitted registration.
    pub fn node(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        let raw = preflight_node(&request)?;
        self.instantiate_record(materialize_node(raw)?, true)
    }

    fn instantiate_record(
        &self,
        request: NativeCustomPaintNodeRequest,
        use_node_operation: bool,
    ) -> napi::Result<NativeCustomPaintNode> {
        let id = request.id.clone();
        let revision = parse_revision(&request.revision)?;
        let payload = request.payload.into_engine()?;
        let bounds = request.bounds.into_engine();
        let clip = request.clip.map(NativeCustomPaintRect::into_engine);
        let damage = request.damage.into_engine();
        let semantics = request.semantics.into_engine()?;
        let registry = self.registry.lock().map_err(|_| {
            napi::Error::from(BindingError::internal("custom paint registry lock is poisoned"))
        })?;
        let node = if use_node_operation {
            registry
                .node(&id, revision, payload, bounds, clip, damage, semantics)
                .map_err(custom_paint_error)?
        } else {
            registry
                .instantiate(
                    &id,
                    revision,
                    payload,
                    CustomPaintGeometry::new(bounds, clip, damage),
                    semantics,
                )
                .map_err(custom_paint_error)?
        };
        native_node(&node).map_err(napi::Error::from)
    }
}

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

/// Materialize one preflighted raw mutation into the protocol value model.
pub fn materialize_mutation(raw: RawMutation<'_>) -> BindingResult<NativeCustomPaintMutation> {
    let value = raw
        .value
        .map(materialize_node_value)
        .transpose()?
        .map(NativeCustomPaintNodeValue::into_protocol)
        .transpose()?;
    let session = SessionId::new(raw.session)
        .map_err(|error| BindingError::invalid_input(format!("custom paint session: {error}")))?;
    let node = NodeId::new(raw.node)
        .map_err(|error| BindingError::invalid_input(format!("custom paint node: {error}")))?;
    let generation = NodeGeneration::new(raw.generation).map_err(|error| {
        BindingError::invalid_input(format!("custom paint generation: {error}"))
    })?;
    let transaction = TransactionId::new(raw.transaction).map_err(|error| {
        BindingError::invalid_input(format!("custom paint transaction: {error}"))
    })?;
    Ok(NativeCustomPaintMutation {
        handle: HostHandle::new(session, node, generation),
        transaction,
        value,
    })
}

fn preflight_registration<'env>(object: &Object<'env>) -> BindingResult<RawRegistration<'env>> {
    ensure_record(object, "custom paint registration")?;
    let id = bounded_string_property(object, "id", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let revision = bounded_string_property(object, "revision", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let payload = bounded_string_property(object, "payload", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let fallback = raw_optional_object_property(object, "fallback")?
        .map(|value| preflight_fallback(&value))
        .transpose()?;
    Ok(RawRegistration { id, revision, payload, fallback })
}

fn preflight_node<'env>(object: &Object<'env>) -> BindingResult<RawNode<'env>> {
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

fn cast_string(value: &RawString<'_>, label: &str) -> BindingResult<String> {
    String::try_from(value.value.into_utf8().map_err(|_| raw_error(label))?)
        .map_err(|_| raw_error(label))
}

fn parse_identifier_value(value: RawString<'_>, label: &str) -> BindingResult<u64> {
    parse_identifier(&cast_string(&value, label)?, label)
}

fn raw_u32(value: RawNumber<'_>, label: &str) -> BindingResult<u32> {
    value.value.get_uint32().map_err(|_| raw_error(label))
}

fn raw_i32(value: RawNumber<'_>, label: &str) -> BindingResult<i32> {
    value.value.get_int32().map_err(|_| raw_error(label))
}

fn fits_i32(value: f64) -> bool {
    value >= f64::from(i32::MIN) && value <= f64::from(i32::MAX)
}

fn fits_u32(value: f64) -> bool {
    (0.0..=f64::from(u32::MAX)).contains(&value)
}

fn raw_error(label: &str) -> BindingError {
    BindingError::invalid_input(format!("custom paint {label} is malformed"))
}

fn limit_error(label: &str, value: usize, maximum: usize) -> BindingError {
    BindingError::invalid_input(format!("{label} {value} exceeds maximum {maximum}"))
}

fn materialize_registration(
    raw: RawRegistration<'_>,
) -> BindingResult<NativeCustomPaintRegistrationInput> {
    Ok(NativeCustomPaintRegistrationInput {
        id: cast_string(&raw.id, "custom paint id")?,
        revision: cast_string(&raw.revision, "custom paint revision")?,
        payload: cast_string(&raw.payload, "custom paint payload kind")?,
        fallback: raw.fallback.map(RawFallback::into_native).transpose()?,
    })
}

fn materialize_node(raw: RawNode<'_>) -> BindingResult<NativeCustomPaintNodeRequest> {
    Ok(NativeCustomPaintNodeRequest {
        id: cast_string(&raw.id, "custom paint id")?,
        revision: cast_string(&raw.revision, "custom paint revision")?,
        payload: raw.payload.into_native()?,
        bounds: raw.bounds.into_native()?,
        clip: raw.clip.map(RawRect::into_native).transpose()?,
        damage: raw.damage.into_native()?,
        semantics: raw.semantics.into_native()?,
    })
}

fn materialize_node_value(raw: RawNode<'_>) -> BindingResult<NativeCustomPaintNodeValue> {
    Ok(NativeCustomPaintNodeValue {
        id: cast_string(&raw.id, "custom paint id")?,
        revision: cast_string(&raw.revision, "custom paint revision")?,
        payload: raw.payload.into_native()?,
        bounds: raw.bounds.into_native()?,
        clip: raw.clip.map(RawRect::into_native).transpose()?,
        damage: raw.damage.into_native()?,
        semantics: raw.semantics.into_native()?,
        fallback: raw.fallback.ok_or_else(|| raw_error("custom paint fallback"))?.into_native()?,
    })
}

impl RawPayload<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintPayload> {
        let kind = cast_string(&self.kind, "custom paint payload kind")?;
        Ok(match kind.as_str() {
            "solid" => NativeCustomPaintPayload {
                kind,
                color: Some(self.color.ok_or_else(|| raw_error("solid color"))?.into_native()?),
                text: None,
                commands: None,
                fill: None,
            },
            "text" => NativeCustomPaintPayload {
                kind,
                color: None,
                text: Some(
                    self.text
                        .ok_or_else(|| raw_error("text payload"))?
                        .into_native("custom paint text payload")?,
                ),
                commands: None,
                fill: None,
            },
            "path" => NativeCustomPaintPayload {
                kind,
                color: None,
                text: None,
                commands: Some(
                    self.commands
                        .ok_or_else(|| raw_error("path commands"))?
                        .into_iter()
                        .map(RawPathCommand::into_native)
                        .collect::<BindingResult<Vec<_>>>()?,
                ),
                fill: Some(self.fill.ok_or_else(|| raw_error("path fill color"))?.into_native()?),
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint payload kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawPathCommand<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintPathCommand> {
        let kind = cast_string(&self.kind, "custom paint path command kind")?;
        Ok(match kind.as_str() {
            "move-to" | "line-to" => NativeCustomPaintPathCommand {
                kind,
                point: Some(self.point.ok_or_else(|| raw_error("path point"))?.into_native()?),
                control: None,
                control_a: None,
                control_b: None,
                to: None,
            },
            "quad-to" => NativeCustomPaintPathCommand {
                kind,
                point: None,
                control: Some(
                    self.control
                        .ok_or_else(|| raw_error("quad-to control point"))?
                        .into_native()?,
                ),
                control_a: None,
                control_b: None,
                to: Some(self.to.ok_or_else(|| raw_error("quad-to endpoint"))?.into_native()?),
            },
            "cubic-to" => NativeCustomPaintPathCommand {
                kind,
                point: None,
                control: None,
                control_a: Some(
                    self.control_a
                        .or(self.control)
                        .ok_or_else(|| raw_error("cubic-to first control point"))?
                        .into_native()?,
                ),
                control_b: Some(
                    self.control_b
                        .ok_or_else(|| raw_error("cubic-to second control point"))?
                        .into_native()?,
                ),
                to: Some(self.to.ok_or_else(|| raw_error("cubic-to endpoint"))?.into_native()?),
            },
            "close" => NativeCustomPaintPathCommand {
                kind,
                point: None,
                control: None,
                control_a: None,
                control_b: None,
                to: None,
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint path command kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawFallback<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintFallback> {
        let kind = cast_string(&self.kind, "custom paint fallback kind")?;
        Ok(match kind.as_str() {
            "cell" => NativeCustomPaintFallback {
                kind,
                cell: Some(self.cell.ok_or_else(|| raw_error("cell fallback"))?.into_native()?),
                capability: None,
            },
            "unsupported" => NativeCustomPaintFallback {
                kind,
                cell: None,
                capability: Some(
                    self.capability
                        .ok_or_else(|| raw_error("fallback capability"))?
                        .into_native("custom paint capability")?,
                ),
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint fallback kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawCellFallback<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintCellFallback> {
        let kind = cast_string(&self.kind, "custom paint cell fallback kind")?;
        Ok(match kind.as_str() {
            "solid" => NativeCustomPaintCellFallback {
                kind,
                color: Some(
                    self.color
                        .ok_or_else(|| raw_error("solid cell fallback color"))?
                        .into_native()?,
                ),
                text: None,
                foreground: None,
                background: None,
            },
            "text" => NativeCustomPaintCellFallback {
                kind,
                color: None,
                text: Some(
                    self.text
                        .ok_or_else(|| raw_error("text cell fallback"))?
                        .into_native("custom paint fallback text")?,
                ),
                foreground: Some(
                    self.foreground
                        .ok_or_else(|| raw_error("text fallback foreground"))?
                        .into_native()?,
                ),
                background: Some(
                    self.background
                        .ok_or_else(|| raw_error("text fallback background"))?
                        .into_native()?,
                ),
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint cell fallback kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawSemantics<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintSemantics> {
        Ok(NativeCustomPaintSemantics {
            role: self.role.into_native("custom paint semantic role")?,
            label: self.label.into_native("custom paint semantic label")?,
            value: self
                .value
                .map(|value| value.into_native("custom paint semantic value"))
                .transpose()?,
            description: self
                .description
                .map(|value| value.into_native("custom paint semantic description"))
                .transpose()?,
        })
    }
}

impl RawColor<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintColor> {
        Ok(NativeCustomPaintColor {
            red: raw_u32(self.red, "custom paint red channel")?,
            green: raw_u32(self.green, "custom paint green channel")?,
            blue: raw_u32(self.blue, "custom paint blue channel")?,
            alpha: self
                .alpha
                .map(|value| raw_u32(value, "custom paint alpha channel"))
                .transpose()?,
        })
    }
}

impl RawPoint<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintPoint> {
        Ok(NativeCustomPaintPoint {
            x: raw_i32(self.x, "custom paint point x")?,
            y: raw_i32(self.y, "custom paint point y")?,
        })
    }
}

impl RawRect<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintRect> {
        Ok(NativeCustomPaintRect {
            x: raw_i32(self.x, "custom paint rectangle x")?,
            y: raw_i32(self.y, "custom paint rectangle y")?,
            width: raw_u32(self.width, "custom paint rectangle width")?,
            height: raw_u32(self.height, "custom paint rectangle height")?,
        })
    }
}

impl RawString<'_> {
    fn into_native(self, label: &str) -> BindingResult<String> {
        cast_string(&self, label)
    }
}

impl NativeCustomPaintRegistrationInput {
    fn into_engine(self) -> BindingResult<CustomPaintRegistration> {
        let revision = parse_revision(&self.revision)?;
        let payload = parse_payload_kind(&self.payload)?;
        let fallback = self.fallback.map(NativeCustomPaintFallback::into_engine).transpose()?;
        CustomPaintRegistration::try_new(self.id, revision, payload, fallback)
            .map_err(custom_paint_binding_error)
    }
}

impl NativeCustomPaintNodeValue {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintNodeValue> {
        let id =
            bounded_protocol_text(&self.id, PROTOCOL_CUSTOM_PAINT_ID_BYTES, "custom paint id")?;
        let revision = parse_revision(&self.revision)?;
        let payload = self.payload.into_protocol()?;
        let bounds = protocol_rect(self.bounds);
        let clip = self.clip.map(protocol_rect);
        let damage = protocol_rect(self.damage);
        let semantics = self.semantics.into_protocol()?;
        let fallback = Some(self.fallback.into_protocol()?);
        ProtocolCustomPaintNodeValue::new(
            id, revision, payload, bounds, clip, damage, semantics, fallback,
        )
        .map_err(protocol_custom_paint_error)
    }
}

impl NativeCustomPaintPayload {
    fn into_engine(self) -> BindingResult<CustomPaintPayload> {
        match self.kind.as_str() {
            "solid" => Ok(CustomPaintPayload::Solid {
                color: required(self.color, "solid color")?.into_engine()?,
            }),
            "text" => Ok(CustomPaintPayload::Text { text: required(self.text, "text payload")? }),
            "path" => {
                let commands = required(self.commands, "path commands")?
                    .into_iter()
                    .map(NativeCustomPaintPathCommand::into_engine)
                    .collect::<BindingResult<Vec<_>>>()?;
                Ok(CustomPaintPayload::Path {
                    commands,
                    fill: required(self.fill, "path fill color")?.into_engine()?,
                })
            }
            _ => Err(BindingError::invalid_input(format!(
                "custom paint payload kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintPayload {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintPayload> {
        match self.kind.as_str() {
            "solid" => Ok(ProtocolCustomPaintPayload::Solid {
                color: required(self.color, "solid color")?.into_protocol()?,
            }),
            "text" => Ok(ProtocolCustomPaintPayload::Text {
                text: bounded_protocol_text(
                    &required(self.text, "text payload")?,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint text payload",
                )?,
            }),
            "path" => {
                let commands = required(self.commands, "path commands")?
                    .into_iter()
                    .map(NativeCustomPaintPathCommand::into_protocol)
                    .collect::<BindingResult<Vec<_>>>()?;
                Ok(ProtocolCustomPaintPayload::Path {
                    commands,
                    fill: required(self.fill, "path fill color")?.into_protocol()?,
                })
            }
            _ => Err(BindingError::invalid_input(format!(
                "custom paint payload kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintPathCommand {
    fn into_engine(self) -> BindingResult<CustomPaintPathCommand> {
        match self.kind.as_str() {
            "move-to" | "moveTo" | "move" => Ok(CustomPaintPathCommand::MoveTo(
                required(self.point, "move-to point")?.into_engine(),
            )),
            "line-to" | "lineTo" | "line" => Ok(CustomPaintPathCommand::LineTo(
                required(self.point, "line-to point")?.into_engine(),
            )),
            "quad-to" | "quadTo" | "quad" => Ok(CustomPaintPathCommand::QuadTo {
                control: required(self.control, "quad-to control point")?.into_engine(),
                to: required(self.to, "quad-to endpoint")?.into_engine(),
            }),
            "cubic-to" | "cubicTo" | "cubic" => Ok(CustomPaintPathCommand::CubicTo {
                control_a: required(
                    self.control_a.or(self.control),
                    "cubic-to first control point",
                )?
                .into_engine(),
                control_b: required(self.control_b, "cubic-to second control point")?.into_engine(),
                to: required(self.to, "cubic-to endpoint")?.into_engine(),
            }),
            "close" => Ok(CustomPaintPathCommand::Close),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint path command kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintPathCommand {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintPathCommand> {
        match self.kind.as_str() {
            "move-to" | "moveTo" | "move" => Ok(ProtocolCustomPaintPathCommand::MoveTo(
                required(self.point, "move-to point")?.into_protocol(),
            )),
            "line-to" | "lineTo" | "line" => Ok(ProtocolCustomPaintPathCommand::LineTo(
                required(self.point, "line-to point")?.into_protocol(),
            )),
            "quad-to" | "quadTo" | "quad" => Ok(ProtocolCustomPaintPathCommand::QuadTo {
                control: required(self.control, "quad-to control point")?.into_protocol(),
                to: required(self.to, "quad-to endpoint")?.into_protocol(),
            }),
            "cubic-to" | "cubicTo" | "cubic" => Ok(ProtocolCustomPaintPathCommand::CubicTo {
                control_a: required(
                    self.control_a.or(self.control),
                    "cubic-to first control point",
                )?
                .into_protocol(),
                control_b: required(self.control_b, "cubic-to second control point")?
                    .into_protocol(),
                to: required(self.to, "cubic-to endpoint")?.into_protocol(),
            }),
            "close" => Ok(ProtocolCustomPaintPathCommand::Close),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint path command kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintFallback {
    fn into_engine(self) -> BindingResult<CustomPaintFallback> {
        match self.kind.as_str() {
            "cell" => {
                Ok(CustomPaintFallback::cell(required(self.cell, "cell fallback")?.into_engine()?))
            }
            "unsupported" => Ok(CustomPaintFallback::unsupported(parse_capability(&required(
                self.capability,
                "fallback capability",
            )?)?)),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintFallback {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintFallback> {
        match self.kind.as_str() {
            "cell" => Ok(ProtocolCustomPaintFallback::Cell(
                required(self.cell, "cell fallback")?.into_protocol()?,
            )),
            "unsupported" => Ok(ProtocolCustomPaintFallback::Unsupported {
                capability: parse_protocol_capability(&required(
                    self.capability,
                    "fallback capability",
                )?)?,
            }),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintCellFallback {
    fn into_engine(self) -> BindingResult<CustomPaintCellFallback> {
        match self.kind.as_str() {
            "solid" => Ok(CustomPaintCellFallback::solid(
                required(self.color, "solid cell fallback color")?.into_engine()?,
            )),
            "text" => Ok(CustomPaintCellFallback::text(
                required(self.text, "text cell fallback")?,
                required(self.foreground, "text fallback foreground")?.into_engine()?,
                required(self.background, "text fallback background")?.into_engine()?,
            )
            .map_err(custom_paint_binding_error)?),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint cell fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintCellFallback {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintCellFallback> {
        match self.kind.as_str() {
            "solid" => Ok(ProtocolCustomPaintCellFallback::Solid {
                color: required(self.color, "solid cell fallback color")?.into_protocol()?,
            }),
            "text" => Ok(ProtocolCustomPaintCellFallback::Text {
                text: bounded_protocol_text(
                    &required(self.text, "text cell fallback")?,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint fallback text",
                )?,
                foreground: required(self.foreground, "text fallback foreground")?
                    .into_protocol()?,
                background: required(self.background, "text fallback background")?
                    .into_protocol()?,
            }),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint cell fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintSemantics {
    fn into_engine(self) -> BindingResult<CustomPaintSemantics> {
        let role = match self.role.as_str() {
            "graphic" => CustomPaintSemanticRole::Graphic,
            "text" => CustomPaintSemanticRole::Text,
            "status" => CustomPaintSemanticRole::Status,
            "image" => CustomPaintSemanticRole::Image,
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint semantic role {} is unsupported",
                    self.role
                )));
            }
        };
        let semantics = CustomPaintSemantics::with_role(role, self.label)
            .map_err(custom_paint_binding_error)?;
        let semantics = match self.value {
            Some(value) => semantics.with_value(value).map_err(custom_paint_binding_error)?,
            None => semantics,
        };
        match self.description {
            Some(description) => {
                semantics.with_description(description).map_err(custom_paint_binding_error)
            }
            None => Ok(semantics),
        }
    }
}

impl NativeCustomPaintSemantics {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintSemantics> {
        let role = match self.role.as_str() {
            "graphic" => ProtocolCustomPaintSemanticRole::Graphic,
            "text" => ProtocolCustomPaintSemanticRole::Text,
            "status" => ProtocolCustomPaintSemanticRole::Status,
            "image" => ProtocolCustomPaintSemanticRole::Image,
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint semantic role {} is unsupported",
                    self.role
                )));
            }
        };
        let label = bounded_protocol_text(
            &self.label,
            PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
            "custom paint semantic label",
        )?;
        let semantics = ProtocolCustomPaintSemantics::with_role(role, label)
            .map_err(protocol_custom_paint_error)?;
        let semantics = match self.value {
            Some(value) => semantics
                .with_value(bounded_protocol_text(
                    &value,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint semantic value",
                )?)
                .map_err(protocol_custom_paint_error)?,
            None => semantics,
        };
        match self.description {
            Some(description) => semantics
                .with_description(bounded_protocol_text(
                    &description,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint semantic description",
                )?)
                .map_err(protocol_custom_paint_error),
            None => Ok(semantics),
        }
    }
}

impl NativeCustomPaintColor {
    fn into_engine(self) -> BindingResult<PaintColor> {
        Ok(PaintColor::rgba(
            channel(self.red, "red")?,
            channel(self.green, "green")?,
            channel(self.blue, "blue")?,
            channel(self.alpha.unwrap_or(u32::from(u8::MAX)), "alpha")?,
        ))
    }
}

impl NativeCustomPaintColor {
    fn into_protocol(self) -> BindingResult<ProtocolCustomPaintColor> {
        Ok(ProtocolCustomPaintColor::rgba(
            channel(self.red, "red")?,
            channel(self.green, "green")?,
            channel(self.blue, "blue")?,
            channel(self.alpha.unwrap_or(u32::from(u8::MAX)), "alpha")?,
        ))
    }
}

impl NativeCustomPaintPoint {
    const fn into_engine(self) -> PaintPoint {
        PaintPoint::new(self.x, self.y)
    }
}

impl NativeCustomPaintPoint {
    const fn into_protocol(self) -> sytui_protocol::CustomPaintPoint {
        sytui_protocol::CustomPaintPoint::new(self.x, self.y)
    }
}

impl NativeCustomPaintRect {
    const fn into_engine(self) -> PaintRect {
        PaintRect::new(self.x, self.y, self.width, self.height)
    }
}

const fn protocol_rect(rect: NativeCustomPaintRect) -> ClipRect {
    ClipRect::new(rect.x, rect.y, rect.width, rect.height)
}

fn bounded_protocol_text(value: &str, maximum: u32, label: &str) -> BindingResult<BoundedText> {
    BoundedText::try_from_str(value, maximum)
        .map_err(|error| BindingError::invalid_input(format!("{label}: {error}")))
}

fn parse_identifier(value: &str, label: &str) -> BindingResult<u64> {
    value.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(format!(
            "custom paint {label} must be an unsigned 64-bit integer"
        ))
    })
}

fn parse_protocol_capability(value: &str) -> BindingResult<sytui_protocol::CustomPaintCapability> {
    match value {
        "kitty" => Ok(sytui_protocol::CustomPaintCapability::KittyGraphics),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint capability {value} is unsupported"
        ))),
    }
}

fn protocol_custom_paint_error(error: sytui_protocol::ProtocolError) -> BindingError {
    BindingError::invalid_input(format!("custom paint admission failed: {error}"))
}

fn parse_revision(value: &str) -> BindingResult<Revision> {
    value
        .parse()
        .map_err(|_| BindingError::invalid_input("custom paint revision must be major.minor"))
}

fn parse_payload_kind(value: &str) -> BindingResult<CustomPaintPayloadKind> {
    match value {
        "solid" => Ok(CustomPaintPayloadKind::Solid),
        "text" => Ok(CustomPaintPayloadKind::Text),
        "path" => Ok(CustomPaintPayloadKind::Path),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint payload kind {value} is unsupported"
        ))),
    }
}

fn parse_capability(value: &str) -> BindingResult<CustomPaintCapability> {
    match value {
        "kitty" => Ok(CustomPaintCapability::KittyGraphics),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint capability {value} is unsupported"
        ))),
    }
}

fn channel(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| {
        BindingError::invalid_input(format!("custom paint {label} channel is out of range"))
    })
}

fn required<Value>(value: Option<Value>, label: &str) -> BindingResult<Value> {
    value.ok_or_else(|| BindingError::invalid_input(format!("custom paint {label} is required")))
}

fn custom_paint_error(error: CustomPaintError) -> napi::Error {
    napi::Error::from(custom_paint_binding_error(error))
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Result conversion consumes the engine error at the binding boundary."
)]
fn custom_paint_binding_error(error: CustomPaintError) -> BindingError {
    BindingError::invalid_input(format!("custom paint admission failed: {}", error.message()))
}

fn native_registration(registration: &CustomPaintRegistration) -> NativeCustomPaintRegistration {
    NativeCustomPaintRegistration {
        contract_id: registration.contract_id().to_owned(),
        id: registration.id().as_str().to_owned(),
        revision: registration.revision().to_string(),
        payload: registration.payload_kind().as_str().to_owned(),
        fallback: registration.fallback().map(native_fallback),
    }
}

fn native_node(node: &CustomPaintNode) -> BindingResult<NativeCustomPaintNode> {
    let usage = node.usage().map_err(custom_paint_binding_error)?;
    Ok(NativeCustomPaintNode {
        contract_id: node.registration().contract_id().to_owned(),
        id: node.id().as_str().to_owned(),
        revision: node.revision().to_string(),
        payload_kind: node.payload_kind().as_str().to_owned(),
        payload: native_payload(node.payload()),
        bounds: native_rect(node.bounds()),
        clip: node.clip().map(native_rect),
        damage: native_rect(node.damage()),
        visible_bounds: node.visible_bounds().map(native_rect),
        semantics: native_semantics(node.semantics()),
        fallback: node.fallback().map(native_fallback),
        required_capability: node
            .required_capability()
            .map(|capability| capability.as_str().to_owned()),
        registered: node.is_registered(),
        usage: native_usage(usage)?,
    })
}

fn native_payload(payload: &CustomPaintPayload) -> NativeCustomPaintPayload {
    match payload {
        CustomPaintPayload::Solid { color } => NativeCustomPaintPayload {
            kind: String::from("solid"),
            color: Some(native_color(*color)),
            text: None,
            commands: None,
            fill: None,
        },
        CustomPaintPayload::Text { text } => NativeCustomPaintPayload {
            kind: String::from("text"),
            color: None,
            text: Some(text.clone()),
            commands: None,
            fill: None,
        },
        CustomPaintPayload::Path { commands, fill } => NativeCustomPaintPayload {
            kind: String::from("path"),
            color: None,
            text: None,
            commands: Some(commands.iter().map(native_path_command).collect()),
            fill: Some(native_color(*fill)),
        },
    }
}

fn native_path_command(command: &CustomPaintPathCommand) -> NativeCustomPaintPathCommand {
    match command {
        CustomPaintPathCommand::MoveTo(point) => NativeCustomPaintPathCommand {
            kind: String::from("move-to"),
            point: Some(native_point(*point)),
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        },
        CustomPaintPathCommand::LineTo(point) => NativeCustomPaintPathCommand {
            kind: String::from("line-to"),
            point: Some(native_point(*point)),
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        },
        CustomPaintPathCommand::QuadTo { control, to } => NativeCustomPaintPathCommand {
            kind: String::from("quad-to"),
            point: None,
            control: Some(native_point(*control)),
            control_a: None,
            control_b: None,
            to: Some(native_point(*to)),
        },
        CustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
            NativeCustomPaintPathCommand {
                kind: String::from("cubic-to"),
                point: None,
                control: None,
                control_a: Some(native_point(*control_a)),
                control_b: Some(native_point(*control_b)),
                to: Some(native_point(*to)),
            }
        }
        CustomPaintPathCommand::Close => NativeCustomPaintPathCommand {
            kind: String::from("close"),
            point: None,
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        },
    }
}

fn native_fallback(fallback: &CustomPaintFallback) -> NativeCustomPaintFallback {
    match fallback {
        CustomPaintFallback::Cell(cell) => NativeCustomPaintFallback {
            kind: String::from("cell"),
            cell: Some(native_cell_fallback(cell)),
            capability: None,
        },
        CustomPaintFallback::Unsupported { capability } => NativeCustomPaintFallback {
            kind: String::from("unsupported"),
            cell: None,
            capability: Some(capability.as_str().to_owned()),
        },
    }
}

fn native_cell_fallback(fallback: &CustomPaintCellFallback) -> NativeCustomPaintCellFallback {
    match fallback {
        CustomPaintCellFallback::Solid { color } => NativeCustomPaintCellFallback {
            kind: String::from("solid"),
            color: Some(native_color(*color)),
            text: None,
            foreground: None,
            background: None,
        },
        CustomPaintCellFallback::Text { text, foreground, background } => {
            NativeCustomPaintCellFallback {
                kind: String::from("text"),
                color: None,
                text: Some(text.clone()),
                foreground: Some(native_color(*foreground)),
                background: Some(native_color(*background)),
            }
        }
    }
}

fn native_semantics(semantics: &CustomPaintSemantics) -> NativeCustomPaintSemantics {
    NativeCustomPaintSemantics {
        role: semantics.role().as_str().to_owned(),
        label: semantics.label().to_owned(),
        value: semantics.value().map(ToOwned::to_owned),
        description: semantics.description().map(ToOwned::to_owned),
    }
}

fn native_color(color: PaintColor) -> NativeCustomPaintColor {
    NativeCustomPaintColor {
        red: u32::from(color.red),
        green: u32::from(color.green),
        blue: u32::from(color.blue),
        alpha: Some(u32::from(color.alpha)),
    }
}

const fn native_point(point: PaintPoint) -> NativeCustomPaintPoint {
    NativeCustomPaintPoint { x: point.x, y: point.y }
}

const fn native_rect(rect: PaintRect) -> NativeCustomPaintRect {
    NativeCustomPaintRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

fn native_usage(usage: sytui_engine::CustomPaintUsage) -> BindingResult<NativeCustomPaintUsage> {
    Ok(NativeCustomPaintUsage {
        payload_bytes: u32::try_from(usage.payload_bytes()).map_err(|_| {
            BindingError::internal("custom paint payload usage exceeds Node-API range")
        })?,
        path_commands: u32::try_from(usage.path_commands()).map_err(|_| {
            BindingError::internal("custom paint path usage exceeds Node-API range")
        })?,
        text_bytes: u32::try_from(usage.text_bytes()).map_err(|_| {
            BindingError::internal("custom paint text usage exceeds Node-API range")
        })?,
        semantic_bytes: u32::try_from(usage.semantic_bytes()).map_err(|_| {
            BindingError::internal("custom paint semantic usage exceeds Node-API range")
        })?,
    })
}

impl Default for NativeCustomPaintRegistry {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn color() -> NativeCustomPaintColor {
        NativeCustomPaintColor { red: 1, green: 2, blue: 3, alpha: None }
    }

    fn path_payload() -> NativeCustomPaintPayload {
        NativeCustomPaintPayload {
            kind: String::from("path"),
            color: None,
            text: None,
            commands: Some(vec![
                NativeCustomPaintPathCommand {
                    kind: String::from("move-to"),
                    point: Some(NativeCustomPaintPoint { x: 0, y: 1 }),
                    control: None,
                    control_a: None,
                    control_b: None,
                    to: None,
                },
                NativeCustomPaintPathCommand {
                    kind: String::from("line-to"),
                    point: Some(NativeCustomPaintPoint { x: 4, y: 0 }),
                    control: None,
                    control_a: None,
                    control_b: None,
                    to: None,
                },
            ]),
            fill: Some(color()),
        }
    }

    fn request(payload: NativeCustomPaintPayload) -> NativeCustomPaintNodeRequest {
        NativeCustomPaintNodeRequest {
            id: String::from("charts.sparkline"),
            revision: String::from("0.1"),
            payload,
            bounds: NativeCustomPaintRect { x: 0, y: 0, width: 8, height: 4 },
            clip: Some(NativeCustomPaintRect { x: 2, y: 1, width: 4, height: 2 }),
            damage: NativeCustomPaintRect { x: 0, y: 0, width: 8, height: 4 },
            semantics: NativeCustomPaintSemantics {
                role: String::from("graphic"),
                label: String::from("sparkline"),
                value: Some(String::from("42")),
                description: None,
            },
        }
    }

    fn registration() -> NativeCustomPaintRegistrationInput {
        NativeCustomPaintRegistrationInput {
            id: String::from("charts.sparkline"),
            revision: String::from("0.1"),
            payload: String::from("path"),
            fallback: Some(NativeCustomPaintFallback {
                kind: String::from("cell"),
                cell: Some(NativeCustomPaintCellFallback {
                    kind: String::from("solid"),
                    color: Some(color()),
                    text: None,
                    foreground: None,
                    background: None,
                }),
                capability: None,
            }),
        }
    }

    #[test]
    fn registration_and_node_are_engine_admitted() {
        let registry = NativeCustomPaintRegistry::new();
        let registered = registry.register_record(registration()).expect("registration");
        assert_eq!(registered.contract_id, "sytui.custom-paint");
        let node = registry.instantiate_record(request(path_payload()), false).expect("node");
        assert_eq!(node.id, "charts.sparkline");
        assert_eq!(node.revision, "0.1");
        assert_eq!(node.visible_bounds.map(|rect| (rect.x, rect.y)), Some((2, 1)));
        assert!(node.registered);
        assert_eq!(node.fallback.as_ref().map(|fallback| fallback.kind.as_str()), Some("cell"));
    }

    #[test]
    fn malformed_revision_identity_payload_bounds_and_capability_fail_closed() {
        let registry = NativeCustomPaintRegistry::new();
        assert!(
            registry
                .register_record(NativeCustomPaintRegistrationInput {
                    revision: String::from("0.2"),
                    ..registration()
                })
                .is_err()
        );
        assert!(
            registry
                .register_record(NativeCustomPaintRegistrationInput {
                    id: String::from("bad identity!"),
                    ..registration()
                })
                .is_err()
        );
        assert!(
            registry
                .register_record(NativeCustomPaintRegistrationInput {
                    fallback: Some(NativeCustomPaintFallback {
                        kind: String::from("unsupported"),
                        cell: None,
                        capability: Some(String::from("sixel")),
                    }),
                    ..registration()
                })
                .is_err()
        );
        registry.register_record(registration()).expect("registration");
        assert!(
            registry
                .instantiate_record(
                    request(NativeCustomPaintPayload {
                        kind: String::from("text"),
                        color: None,
                        text: Some(String::from("wrong schema")),
                        commands: None,
                        fill: None,
                    }),
                    false
                )
                .is_err()
        );
        assert!(
            registry
                .instantiate_record(
                    NativeCustomPaintNodeRequest {
                        bounds: NativeCustomPaintRect {
                            width: 0,
                            height: 0,
                            ..request(path_payload()).bounds
                        },
                        ..request(path_payload())
                    },
                    false
                )
                .is_err()
        );
    }
}
