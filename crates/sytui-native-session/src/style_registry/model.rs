use napi::bindgen_prelude::{Buffer, Either, Null};
use napi_derive::napi;
use sytui_engine::{
    StyleExtensionRange, StyleInvalidation, StylePropertyFamily, StyleRegistryEntry, StyleSupport,
    StyleUtilityDefinition, StyleVariantDefinition,
};
use sytui_protocol::Revision;

/// A bounded extension-property range returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleExtensionRange {
    pub namespace: String,
    pub start: u32,
    pub end: u32,
}

/// A canonical typed style value schema returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleValueType {
    pub kind: String,
    pub min: Option<String>,
    pub max: Option<String>,
    pub scale: Option<u32>,
    pub min_raw: Option<String>,
    pub max_raw: Option<String>,
    pub max_denominator: Option<String>,
    pub min_numerator: Option<String>,
    pub max_numerator: Option<String>,
    pub max_fixed: Option<u32>,
    pub max_percent: Option<u32>,
    pub max_flex_weight: Option<u32>,
    pub max_bytes: Option<u32>,
    pub values: Option<Vec<String>>,
}

/// A length value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleLengthValue {
    pub kind: String,
    pub value: Option<u32>,
    pub grow: Option<u32>,
    pub shrink: Option<u32>,
}

/// An RGBA value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleColor {
    pub red: u32,
    pub green: u32,
    pub blue: u32,
    pub alpha: u32,
}

/// A semantic color value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleSemanticColor {
    pub kind: String,
    pub name: Option<String>,
    pub index: Option<u32>,
    pub red: Option<u32>,
    pub green: Option<u32>,
    pub blue: Option<u32>,
    pub alpha: Option<u32>,
}

/// A canonical initial value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInitialValue {
    pub kind: String,
    pub boolean: Option<bool>,
    pub integer: Option<String>,
    pub raw: Option<String>,
    pub scale: Option<u32>,
    pub numerator: Option<String>,
    pub denominator: Option<String>,
    pub length: Option<NativeStyleLengthValue>,
    pub color: Option<NativeStyleColor>,
    pub semantic_color: Option<NativeStyleSemanticColor>,
    pub gradient: Option<Either<Null, NativeStyleGradient>>,
    pub shadow: Option<Either<Null, NativeStyleShadow>>,
    pub text: Option<String>,
    pub bytes: Option<Vec<u32>>,
    pub enumeration: Option<String>,
}

/// Complete native metadata for one admitted style property.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleProperty {
    pub id: u32,
    pub namespace: String,
    pub name: String,
    pub value_type: NativeStyleValueType,
    pub initial_value: NativeStyleInitialValue,
    pub inheritance: String,
    pub fallback: String,
    pub access: String,
    pub dependency: String,
    pub unknown_policy: String,
    pub generation: String,
    pub family: String,
    pub invalidation: String,
    pub support: String,
    pub support_reason: Option<String>,
}

/// A property reference used by one admitted utility.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStylePropertyReference {
    pub id: Option<u32>,
    pub name: Option<String>,
}

/// Complete metadata for one admitted custom utility.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleUtility {
    pub name: String,
    pub property: Option<NativeStylePropertyReference>,
    pub value: Option<String>,
    pub expansion: Option<String>,
    pub values: Vec<String>,
}

/// Declarative variant source returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariantSource {
    pub kind: String,
    pub catalog: Option<String>,
    pub property: Option<u32>,
    pub value: Option<NativeStyleInitialValue>,
    pub capability: Option<String>,
    pub selector: Option<String>,
}

/// Complete metadata for one admitted custom variant.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariant {
    pub name: String,
    pub source: NativeStyleVariantSource,
    pub property: Option<String>,
    pub dependency: String,
    pub required_capability: String,
    pub unknown_policy: String,
    pub generation: String,
    pub supported: bool,
}

/// Provenance tying one snapshot to the native style contracts.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleRegistryProvenance {
    pub registry_contract_id: String,
    pub extension_contract_id: String,
    pub namespace: String,
    pub registry_revision: String,
    pub extension_revision: String,
    pub catalog_revision: String,
}

/// Immutable inspection/admission result for a declarative style registry.
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeStyleRegistrySnapshot {
    pub registry_contract_id: String,
    pub extension_contract_id: String,
    pub namespace: String,
    pub registry_revision: String,
    pub extension_revision: String,
    pub catalog_revision: String,
    pub registry_identity: String,
    pub extension_identity: String,
    pub registry_bytes: Buffer,
    pub extension_bytes: Buffer,
    pub extension_ranges: Vec<NativeStyleExtensionRange>,
    pub properties: Vec<NativeStyleProperty>,
    pub utilities: Vec<NativeStyleUtility>,
    pub variants: Vec<NativeStyleVariant>,
    pub provenance: NativeStyleRegistryProvenance,
}

#[derive(Clone)]
pub(super) struct PropertyRecord {
    pub(super) metadata: StyleRegistryEntry,
    pub(super) family: StylePropertyFamily,
    pub(super) invalidation: StyleInvalidation,
    pub(super) support: StyleSupport,
}

#[derive(Clone)]
pub(super) struct RegistryState {
    pub(super) namespace: String,
    pub(super) revision: Revision,
    pub(super) extension_revision: Revision,
    pub(super) ranges: Vec<StyleExtensionRange>,
    pub(super) properties: Vec<PropertyRecord>,
    pub(super) utilities: Vec<StyleUtilityDefinition>,
    pub(super) variants: Vec<StyleVariantDefinition>,
}

pub(super) struct ParsedRegistration {
    pub(super) namespace: Option<String>,
    pub(super) revision: Option<Revision>,
    pub(super) extension_revision: Option<Revision>,
    pub(super) ranges: Vec<StyleExtensionRange>,
    pub(super) properties: Vec<PropertyRecord>,
    pub(super) utilities: Vec<StyleUtilityDefinition>,
    pub(super) variants: Vec<StyleVariantDefinition>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleGradientStop {
    pub position: u32,
    pub color: NativeStyleSemanticColor,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleGradient {
    pub stops: Vec<NativeStyleGradientStop>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStylePoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleShadow {
    pub offset: NativeStylePoint,
    pub blur_radius: u32,
    pub spread: u32,
    pub color: NativeStyleSemanticColor,
}
