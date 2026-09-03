//! Node-API records and the native owner for typed custom `PaintIR` nodes.

use std::sync::Mutex;

use napi::JsString;
use napi::bindgen_prelude::{Array, FromNapiValue, JsValue, Object, Unknown, ValueType};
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
    MAX_CUSTOM_PAINT_ID_BYTES as PROTOCOL_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_TEXT_BYTES as PROTOCOL_CUSTOM_PAINT_TEXT_BYTES, NodeGeneration, NodeId,
    Revision, SessionId, TransactionId,
};

use crate::{BindingError, BindingResult};

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintColor {
    pub red: u32,
    pub green: u32,
    pub blue: u32,
    pub alpha: Option<u32>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy)]
#[napi(object)]
pub struct NativeCustomPaintRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeCustomPaintPayload {
    /// One of `solid`, `text`, or `path`.
    pub kind: String,
    pub color: Option<NativeCustomPaintColor>,
    pub text: Option<String>,
    pub commands: Option<Vec<NativeCustomPaintPathCommand>>,
    pub fill: Option<NativeCustomPaintColor>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintCellFallback {
    /// One of `solid` or `text`.
    pub kind: String,
    pub color: Option<NativeCustomPaintColor>,
    pub text: Option<String>,
    pub foreground: Option<NativeCustomPaintColor>,
    pub background: Option<NativeCustomPaintColor>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintFallback {
    /// One of `cell` or `unsupported`.
    pub kind: String,
    pub cell: Option<NativeCustomPaintCellFallback>,
    pub capability: Option<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintSemantics {
    /// One of `graphic`, `text`, `status`, or `image`.
    pub role: String,
    pub label: String,
    pub value: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintRegistrationInput {
    pub id: String,
    pub revision: String,
    pub payload: String,
    pub fallback: Option<NativeCustomPaintFallback>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintRegistration {
    pub contract_id: String,
    pub id: String,
    pub revision: String,
    pub payload: String,
    pub fallback: Option<NativeCustomPaintFallback>,
}

#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeCustomPaintNodeValue {
    pub id: String,
    pub revision: String,
    pub payload: NativeCustomPaintPayload,
    pub bounds: NativeCustomPaintRect,
    pub clip: Option<NativeCustomPaintRect>,
    pub damage: NativeCustomPaintRect,
    pub semantics: NativeCustomPaintSemantics,
    pub fallback: Option<NativeCustomPaintFallback>,
}

/// Owned mutation data after the raw N-API request has passed preflight.
#[derive(Debug)]
pub(crate) struct NativeCustomPaintMutation {
    pub(crate) handle: HostHandle,
    pub(crate) transaction: TransactionId,
    pub(crate) value: Option<ProtocolCustomPaintNodeValue>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomPaintUsage {
    pub payload_bytes: u32,
    pub path_commands: u32,
    pub text_bytes: u32,
    pub semantic_bytes: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi]
pub struct NativeCustomPaintRegistry {
    registry: Mutex<CustomPaintRegistry>,
}

#[napi]
impl NativeCustomPaintRegistry {
    /// Create an empty registry whose authority is minted by the engine.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self { registry: Mutex::new(CustomPaintRegistry::new()) }
    }

    /// Admit one typed registration through the canonical engine validator.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the registration is malformed or rejected
    /// by the engine's version, identity, fallback, or registry limits.
    #[napi]
    pub fn register(
        &self,
        registration: Object<'_>,
    ) -> napi::Result<NativeCustomPaintRegistration> {
        preflight_registration(&registration)?;
        self.register_record(materialize_registration(&registration)?)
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
    #[napi]
    pub fn instantiate(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        preflight_node(&request)?;
        self.instantiate_record(materialize_node(&request)?, false)
    }

    /// Instantiate a node using the engine's separate bounds, clip, and damage
    /// operation while retaining the same registry authority.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the node declaration is malformed or does
    /// not match an admitted registration.
    #[napi]
    pub fn node(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        preflight_node(&request)?;
        self.instantiate_record(materialize_node(&request)?, true)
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

/// Check a raw retained custom-paint mutation before typed N-API conversion.
pub(crate) fn preflight_mutation(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "custom paint mutation")?;
    for key in ["session", "node", "generation", "transaction"] {
        preflight_string_property(object, key, MAX_CUSTOM_PAINT_ID_BYTES)?;
    }
    if let Some(value) = raw_optional_object_property(object, "value")? {
        preflight_node_value(&value)?;
    }
    Ok(())
}

/// Materialize one preflighted raw mutation into the protocol value model.
pub(crate) fn materialize_mutation(
    object: &Object<'_>,
) -> BindingResult<NativeCustomPaintMutation> {
    let session_value: String = required_value(object, "session")?;
    let node_value: String = required_value(object, "node")?;
    let generation_value: String = required_value(object, "generation")?;
    let transaction_value: String = required_value(object, "transaction")?;
    let session = parse_identifier(&session_value, "session")?;
    if session != 1 {
        return Err(BindingError::invalid_input(
            "custom paint handle belongs to a different native session",
        ));
    }
    let node = parse_identifier(&node_value, "node")?;
    let generation = parse_identifier(&generation_value, "generation")?;
    let transaction = parse_identifier(&transaction_value, "transaction")?;
    let value = raw_optional_object_property(object, "value")?
        .map(|value| materialize_node_value(&value))
        .transpose()?
        .map(NativeCustomPaintNodeValue::into_protocol)
        .transpose()?;
    let session = SessionId::new(session)
        .map_err(|error| BindingError::invalid_input(format!("custom paint session: {error}")))?;
    let node = NodeId::new(node)
        .map_err(|error| BindingError::invalid_input(format!("custom paint node: {error}")))?;
    let generation = NodeGeneration::new(generation).map_err(|error| {
        BindingError::invalid_input(format!("custom paint generation: {error}"))
    })?;
    let transaction = TransactionId::new(transaction).map_err(|error| {
        BindingError::invalid_input(format!("custom paint transaction: {error}"))
    })?;
    Ok(NativeCustomPaintMutation {
        handle: HostHandle::new(session, node, generation),
        transaction,
        value,
    })
}

fn preflight_registration(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "custom paint registration")?;
    preflight_string_property(object, "id", MAX_CUSTOM_PAINT_ID_BYTES)?;
    preflight_string_property(object, "revision", MAX_CUSTOM_PAINT_ID_BYTES)?;
    preflight_string_property(object, "payload", MAX_CUSTOM_PAINT_ID_BYTES)?;
    if let Some(fallback) = raw_optional_object_property(object, "fallback")? {
        preflight_fallback(&fallback)?;
    }
    Ok(())
}

fn preflight_node(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "custom paint node")?;
    preflight_string_property(object, "id", MAX_CUSTOM_PAINT_ID_BYTES)?;
    preflight_string_property(object, "revision", MAX_CUSTOM_PAINT_ID_BYTES)?;
    let payload = raw_object_property(object, "payload")?;
    preflight_payload(&payload)?;
    let bounds = raw_object_property(object, "bounds")?;
    preflight_rect(&bounds)?;
    if let Some(clip) = raw_optional_object_property(object, "clip")? {
        preflight_rect(&clip)?;
    }
    let damage = raw_object_property(object, "damage")?;
    preflight_rect(&damage)?;
    let semantics = raw_object_property(object, "semantics")?;
    preflight_semantics(&semantics)?;
    Ok(())
}

fn preflight_node_value(object: &Object<'_>) -> BindingResult<()> {
    preflight_node(object)?;
    let fallback = raw_object_property(object, "fallback")?;
    preflight_fallback(&fallback)
}

fn preflight_payload(object: &Object<'_>) -> BindingResult<()> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match kind.as_str() {
        "solid" => preflight_color(&raw_object_property(object, "color")?),
        "text" => {
            preflight_string_property(object, "text", MAX_CUSTOM_PAINT_TEXT_BYTES)?;
            Ok(())
        }
        "path" => {
            preflight_color(&raw_object_property(object, "fill")?)?;
            let commands = raw_array_property(object, "commands")?;
            if commands.len() as usize > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                return Err(limit_error(
                    "custom paint path commands",
                    commands.len() as usize,
                    MAX_CUSTOM_PAINT_PATH_COMMANDS,
                ));
            }
            for index in 0..commands.len() {
                preflight_path_command(&raw_array_object(&commands, index)?)?;
            }
            Ok(())
        }
        _ => Err(BindingError::invalid_input(format!(
            "custom paint payload kind {kind} is unsupported"
        ))),
    }
}

fn preflight_path_command(object: &Object<'_>) -> BindingResult<()> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match kind.as_str() {
        "move-to" | "line-to" => preflight_point(&raw_object_property(object, "point")?),
        "quad-to" => {
            preflight_point(&raw_object_property(object, "control")?)?;
            preflight_point(&raw_object_property(object, "to")?)
        }
        "cubic-to" => {
            let control_a = if raw_optional_object_property(object, "controlA")?.is_some() {
                raw_object_property(object, "controlA")?
            } else {
                raw_object_property(object, "control_a")?
            };
            preflight_point(&control_a)?;
            preflight_point(&raw_object_property(object, "controlB")?)?;
            preflight_point(&raw_object_property(object, "to")?)
        }
        "close" => Ok(()),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint path command kind {kind} is unsupported"
        ))),
    }
}

fn preflight_fallback(object: &Object<'_>) -> BindingResult<()> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match kind.as_str() {
        "cell" => preflight_cell_fallback(&raw_object_property(object, "cell")?),
        "unsupported" => {
            preflight_string_property(object, "capability", MAX_CUSTOM_PAINT_ID_BYTES)?;
            Ok(())
        }
        _ => Err(BindingError::invalid_input(format!(
            "custom paint fallback kind {kind} is unsupported"
        ))),
    }
}

fn preflight_cell_fallback(object: &Object<'_>) -> BindingResult<()> {
    let kind = bounded_string_property(object, "kind", MAX_CUSTOM_PAINT_ID_BYTES)?;
    match kind.as_str() {
        "solid" => preflight_color(&raw_object_property(object, "color")?),
        "text" => {
            preflight_string_property(object, "text", MAX_CUSTOM_PAINT_TEXT_BYTES)?;
            preflight_color(&raw_object_property(object, "foreground")?)?;
            preflight_color(&raw_object_property(object, "background")?)
        }
        _ => Err(BindingError::invalid_input(format!(
            "custom paint cell fallback kind {kind} is unsupported"
        ))),
    }
}

fn preflight_semantics(object: &Object<'_>) -> BindingResult<()> {
    let mut bytes = preflight_string_property(object, "label", MAX_CUSTOM_PAINT_TEXT_BYTES)?;
    for key in ["value", "description"] {
        if let Some(value) = raw_optional_string_property(object, key)? {
            bytes = bytes.checked_add(value).ok_or_else(|| {
                BindingError::invalid_input("custom paint semantic byte count overflowed")
            })?;
            if bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES {
                return Err(limit_error(
                    "custom paint semantic metadata",
                    bytes,
                    MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
                ));
            }
        }
    }
    bounded_string_property(object, "role", MAX_CUSTOM_PAINT_ID_BYTES)?;
    Ok(())
}

fn preflight_color(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "custom paint color")?;
    for key in ["red", "green", "blue"] {
        preflight_number_property(object, key)?;
    }
    preflight_optional_number_property(object, "alpha")
}

fn preflight_point(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "custom paint point")?;
    preflight_number_property(object, "x")?;
    preflight_number_property(object, "y")
}

fn preflight_rect(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "custom paint rectangle")?;
    for key in ["x", "y", "width", "height"] {
        preflight_number_property(object, key)?;
    }
    Ok(())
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
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error(key))?
    {
        return Err(raw_error(key));
    }
    object.get::<Object>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))
}

fn raw_optional_object_property<'env>(
    object: &Object<'env>,
    key: &str,
) -> BindingResult<Option<Object<'env>>> {
    let Some(value) = raw_property(object, key)? else { return Ok(None) };
    if is_nullish(value)? {
        return Ok(None);
    }
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error(key))?
    {
        return Err(raw_error(key));
    }
    object.get::<Object>(key).map_err(|_| raw_error(key))?.map(Some).ok_or_else(|| raw_error(key))
}

fn raw_array_property<'env>(object: &Object<'env>, key: &str) -> BindingResult<Array<'env>> {
    let value = required_raw_property(object, key)?;
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Object
        || !value.is_array().map_err(|_| raw_error(key))?
    {
        return Err(raw_error(key));
    }
    object.get::<Array>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))
}

fn raw_array_object<'env>(array: &Array<'env>, index: u32) -> BindingResult<Object<'env>> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|_| raw_error("custom paint path command"))?
        .ok_or_else(|| raw_error("custom paint path command"))?;
    if value.get_type().map_err(|_| raw_error("custom paint path command"))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error("custom paint path command"))?
    {
        return Err(raw_error("custom paint path command"));
    }
    array
        .get::<Object>(index)
        .map_err(|_| raw_error("custom paint path command"))?
        .ok_or_else(|| raw_error("custom paint path command"))
}

fn preflight_number_property(object: &Object<'_>, key: &str) -> BindingResult<()> {
    let value = required_raw_property(object, key)?;
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Number {
        return Err(raw_error(key));
    }
    Ok(())
}

fn preflight_optional_number_property(object: &Object<'_>, key: &str) -> BindingResult<()> {
    let Some(value) = raw_property(object, key)? else { return Ok(()) };
    if is_nullish(value)? {
        return Ok(());
    }
    if value.get_type().map_err(|_| raw_error(key))? != ValueType::Number {
        return Err(raw_error(key));
    }
    Ok(())
}

fn preflight_string_property(
    object: &Object<'_>,
    key: &str,
    maximum: usize,
) -> BindingResult<usize> {
    let value = required_raw_property(object, key)?;
    raw_string_length(object, key, value, maximum)
}

fn raw_optional_string_property(object: &Object<'_>, key: &str) -> BindingResult<Option<usize>> {
    let Some(value) = raw_property(object, key)? else { return Ok(None) };
    if is_nullish(value)? {
        return Ok(None);
    }
    Ok(Some(raw_string_length(object, key, value, MAX_CUSTOM_PAINT_TEXT_BYTES)?))
}

fn bounded_string_property(
    object: &Object<'_>,
    key: &str,
    maximum: usize,
) -> BindingResult<String> {
    preflight_string_property(object, key, maximum)?;
    object.get::<String>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))
}

fn raw_string_length(
    object: &Object<'_>,
    label: &str,
    value: Unknown<'_>,
    maximum: usize,
) -> BindingResult<usize> {
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::String {
        return Err(raw_error(label));
    }
    let string = object
        .get::<JsString>(label)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|_| raw_error(label))?;
    if bytes > maximum {
        return Err(limit_error(label, bytes, maximum));
    }
    Ok(bytes)
}

fn is_nullish(value: Unknown<'_>) -> BindingResult<bool> {
    Ok(matches!(
        value.get_type().map_err(|_| raw_error("custom paint value"))?,
        ValueType::Null | ValueType::Undefined
    ))
}

fn raw_error(label: &str) -> BindingError {
    BindingError::invalid_input(format!("custom paint {label} is malformed"))
}

fn limit_error(label: &str, value: usize, maximum: usize) -> BindingError {
    BindingError::invalid_input(format!("{label} {value} exceeds maximum {maximum}"))
}

fn materialize_registration(
    object: &Object<'_>,
) -> BindingResult<NativeCustomPaintRegistrationInput> {
    Ok(NativeCustomPaintRegistrationInput {
        id: required_value(object, "id")?,
        revision: required_value(object, "revision")?,
        payload: required_value(object, "payload")?,
        fallback: optional_value(object, "fallback")?,
    })
}

fn materialize_node(object: &Object<'_>) -> BindingResult<NativeCustomPaintNodeRequest> {
    Ok(NativeCustomPaintNodeRequest {
        id: required_value(object, "id")?,
        revision: required_value(object, "revision")?,
        payload: required_value(object, "payload")?,
        bounds: required_value(object, "bounds")?,
        clip: optional_value(object, "clip")?,
        damage: required_value(object, "damage")?,
        semantics: required_value(object, "semantics")?,
    })
}

fn materialize_node_value(object: &Object<'_>) -> BindingResult<NativeCustomPaintNodeValue> {
    Ok(NativeCustomPaintNodeValue {
        id: required_value(object, "id")?,
        revision: required_value(object, "revision")?,
        payload: required_value(object, "payload")?,
        bounds: required_value(object, "bounds")?,
        clip: optional_value(object, "clip")?,
        damage: required_value(object, "damage")?,
        semantics: required_value(object, "semantics")?,
        fallback: optional_value(object, "fallback")?,
    })
}

fn required_value<T: FromNapiValue>(object: &Object<'_>, key: &str) -> BindingResult<T> {
    object.get::<T>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))
}

fn optional_value<T: FromNapiValue>(object: &Object<'_>, key: &str) -> BindingResult<Option<T>> {
    Ok(object.get::<Option<T>>(key).map_err(|_| raw_error(key))?.flatten())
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
        let fallback = self.fallback.map(NativeCustomPaintFallback::into_protocol).transpose()?;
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
