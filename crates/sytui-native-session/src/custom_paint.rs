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

mod admission;
mod lifecycle;
mod lowering;
mod model;
mod validation;

#[cfg(test)]
mod tests;

pub use admission::preflight_mutation;
pub use lowering::materialize_mutation;
pub use model::{
    NativeCustomPaintCellFallback, NativeCustomPaintColor, NativeCustomPaintFallback,
    NativeCustomPaintMutation, NativeCustomPaintNode, NativeCustomPaintNodeRequest,
    NativeCustomPaintNodeValue, NativeCustomPaintPathCommand, NativeCustomPaintPayload,
    NativeCustomPaintPoint, NativeCustomPaintRect, NativeCustomPaintRegistration,
    NativeCustomPaintRegistrationInput, NativeCustomPaintRegistry, NativeCustomPaintSemantics,
    NativeCustomPaintUsage, RawMutation,
};
use model::{
    RawCellFallback, RawColor, RawFallback, RawNode, RawNumber, RawPathCommand, RawPayload,
    RawPoint, RawRect, RawRegistration, RawSemantics, RawString,
};
