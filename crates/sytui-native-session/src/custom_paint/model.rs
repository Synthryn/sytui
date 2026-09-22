use super::{
    CustomPaintRegistry, HostHandle, JsNumber, JsString, Mutex, ProtocolCustomPaintNodeValue,
    TransactionId, napi,
};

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
pub(super) struct RawString<'env> {
    pub(super) value: JsString<'env>,
    pub(super) bytes: usize,
}

#[derive(Clone, Copy)]
pub(super) struct RawNumber<'env> {
    pub(super) value: JsNumber<'env>,
    pub(super) number: f64,
}

#[derive(Clone, Copy)]
pub(super) struct RawColor<'env> {
    pub(super) red: RawNumber<'env>,
    pub(super) green: RawNumber<'env>,
    pub(super) blue: RawNumber<'env>,
    pub(super) alpha: Option<RawNumber<'env>>,
}

#[derive(Clone, Copy)]
pub(super) struct RawPoint<'env> {
    pub(super) x: RawNumber<'env>,
    pub(super) y: RawNumber<'env>,
}

#[derive(Clone, Copy)]
pub(super) struct RawRect<'env> {
    pub(super) x: RawNumber<'env>,
    pub(super) y: RawNumber<'env>,
    pub(super) width: RawNumber<'env>,
    pub(super) height: RawNumber<'env>,
}

pub(super) struct RawPathCommand<'env> {
    pub(super) kind: RawString<'env>,
    pub(super) point: Option<RawPoint<'env>>,
    pub(super) control: Option<RawPoint<'env>>,
    pub(super) control_a: Option<RawPoint<'env>>,
    pub(super) control_b: Option<RawPoint<'env>>,
    pub(super) to: Option<RawPoint<'env>>,
}

pub(super) struct RawPayload<'env> {
    pub(super) kind: RawString<'env>,
    pub(super) color: Option<RawColor<'env>>,
    pub(super) text: Option<RawString<'env>>,
    pub(super) commands: Option<Vec<RawPathCommand<'env>>>,
    pub(super) fill: Option<RawColor<'env>>,
}

pub(super) struct RawCellFallback<'env> {
    pub(super) kind: RawString<'env>,
    pub(super) color: Option<RawColor<'env>>,
    pub(super) text: Option<RawString<'env>>,
    pub(super) foreground: Option<RawColor<'env>>,
    pub(super) background: Option<RawColor<'env>>,
}

pub(super) struct RawFallback<'env> {
    pub(super) kind: RawString<'env>,
    pub(super) cell: Option<RawCellFallback<'env>>,
    pub(super) capability: Option<RawString<'env>>,
}

pub(super) struct RawSemantics<'env> {
    pub(super) role: RawString<'env>,
    pub(super) label: RawString<'env>,
    pub(super) value: Option<RawString<'env>>,
    pub(super) description: Option<RawString<'env>>,
}

pub(super) struct RawNode<'env> {
    pub(super) id: RawString<'env>,
    pub(super) revision: RawString<'env>,
    pub(super) payload: RawPayload<'env>,
    pub(super) bounds: RawRect<'env>,
    pub(super) clip: Option<RawRect<'env>>,
    pub(super) damage: RawRect<'env>,
    pub(super) semantics: RawSemantics<'env>,
    pub(super) fallback: Option<RawFallback<'env>>,
}

pub(super) struct RawRegistration<'env> {
    pub(super) id: RawString<'env>,
    pub(super) revision: RawString<'env>,
    pub(super) payload: RawString<'env>,
    pub(super) fallback: Option<RawFallback<'env>>,
}

pub struct RawMutation<'env> {
    pub(super) session: u64,
    pub(super) node: u64,
    pub(super) generation: u64,
    pub(super) transaction: u64,
    pub(super) value: Option<RawNode<'env>>,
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
    pub(super) registry: Mutex<CustomPaintRegistry>,
}
