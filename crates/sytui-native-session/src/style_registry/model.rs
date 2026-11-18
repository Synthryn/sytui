//! Node-API records that describe an admitted style registry.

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
    /// Namespace that owns the range.
    pub namespace: String,
    /// First property identifier in the range.
    pub start: u32,
    /// One past the last property identifier in the range.
    pub end: u32,
}

/// A canonical typed style value schema returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleValueType {
    /// Schema kind; selects the populated bound fields.
    pub kind: String,
    /// Smallest integer, as decimal text.
    pub min: Option<String>,
    /// Largest integer, as decimal text.
    pub max: Option<String>,
    /// Fixed-point decimal scale.
    pub scale: Option<u32>,
    /// Smallest fixed-point raw value, as decimal text.
    pub min_raw: Option<String>,
    /// Largest fixed-point raw value, as decimal text.
    pub max_raw: Option<String>,
    /// Largest fraction denominator, as decimal text.
    pub max_denominator: Option<String>,
    /// Smallest fraction numerator, as decimal text.
    pub min_numerator: Option<String>,
    /// Largest fraction numerator, as decimal text.
    pub max_numerator: Option<String>,
    /// Largest fixed cell length.
    pub max_fixed: Option<u32>,
    /// Largest percentage length.
    pub max_percent: Option<u32>,
    /// Largest flex weight.
    pub max_flex_weight: Option<u32>,
    /// Largest text or byte length, in bytes.
    pub max_bytes: Option<u32>,
    /// Allowed enum member spellings.
    pub values: Option<Vec<String>>,
}

/// A length value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleLengthValue {
    /// Kind of length; selects the populated field.
    pub kind: String,
    /// Scalar value of a fixed, percent or pixel length.
    pub value: Option<u32>,
    /// Flex grow factor.
    pub grow: Option<u32>,
    /// Flex shrink factor.
    pub shrink: Option<u32>,
}

/// An RGBA value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleColor {
    /// Red channel.
    pub red: u32,
    /// Green channel.
    pub green: u32,
    /// Blue channel.
    pub blue: u32,
    /// Alpha channel.
    pub alpha: u32,
}

/// A semantic color value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleSemanticColor {
    /// Kind of semantic color; selects the populated fields.
    pub kind: String,
    /// Theme token name, for token colors.
    pub name: Option<String>,
    /// Palette index, for indexed colors.
    pub index: Option<u32>,
    /// Red channel, for RGBA colors.
    pub red: Option<u32>,
    /// Green channel, for RGBA colors.
    pub green: Option<u32>,
    /// Blue channel, for RGBA colors.
    pub blue: Option<u32>,
    /// Alpha channel, for RGBA colors.
    pub alpha: Option<u32>,
}

/// A canonical initial value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInitialValue {
    /// Value kind; selects the populated field.
    pub kind: String,
    /// Value when the kind is a boolean.
    pub boolean: Option<bool>,
    /// Signed integer value, as decimal text.
    pub integer: Option<String>,
    /// Fixed-point raw value, as decimal text.
    pub raw: Option<String>,
    /// Fixed-point decimal scale.
    pub scale: Option<u32>,
    /// Fraction numerator, as decimal text.
    pub numerator: Option<String>,
    /// Fraction denominator, as decimal text.
    pub denominator: Option<String>,
    /// Typed length when the kind is a length.
    pub length: Option<NativeStyleLengthValue>,
    /// RGBA color value.
    pub color: Option<NativeStyleColor>,
    /// Theme-aware color when the kind is a semantic color.
    pub semantic_color: Option<NativeStyleSemanticColor>,
    /// Gradient value, or null for an explicit absence.
    pub gradient: Option<Either<Null, NativeStyleGradient>>,
    /// Shadow value, or null for an explicit absence.
    pub shadow: Option<Either<Null, NativeStyleShadow>>,
    /// Content when the kind is text.
    pub text: Option<String>,
    /// Opaque byte value.
    pub bytes: Option<Vec<u32>>,
    /// Enum member spelling.
    pub enumeration: Option<String>,
}

/// Complete native metadata for one admitted style property.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleProperty {
    /// Property identifier.
    pub id: u32,
    /// Namespace that owns the property.
    pub namespace: String,
    /// Property name.
    pub name: String,
    /// Schema of the property value.
    pub value_type: NativeStyleValueType,
    /// Value the property takes when unset.
    pub initial_value: NativeStyleInitialValue,
    /// Inheritance policy.
    pub inheritance: String,
    /// Fallback policy.
    pub fallback: String,
    /// Access policy.
    pub access: String,
    /// What the property's value depends on.
    pub dependency: String,
    /// Policy for unknown values.
    pub unknown_policy: String,
    /// Generation of the property, as decimal text.
    pub generation: String,
    /// Property family.
    pub family: String,
    /// What a change to the property invalidates.
    pub invalidation: String,
    /// Support level in the terminal host.
    pub support: String,
    /// Why the property is only partially supported, when it is.
    pub support_reason: Option<String>,
}

/// A property reference used by one admitted utility.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStylePropertyReference {
    /// Property identifier, when referenced by identifier.
    pub id: Option<u32>,
    /// Property name, when referenced by name.
    pub name: Option<String>,
}

/// Complete metadata for one admitted custom utility.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleUtility {
    /// Utility name.
    pub name: String,
    /// Property the utility sets, when it sets one.
    pub property: Option<NativeStylePropertyReference>,
    /// Value the utility sets, when it sets one.
    pub value: Option<String>,
    /// Expansion the utility stands for, when it has one.
    pub expansion: Option<String>,
    /// Allowed value spellings.
    pub values: Vec<String>,
}

/// Declarative variant source returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariantSource {
    /// Source kind; selects the populated fields.
    pub kind: String,
    /// Catalog the variant draws from, when it does.
    pub catalog: Option<String>,
    /// Property identifier compared, when it compares one.
    pub property: Option<u32>,
    /// Value compared against, when it compares one.
    pub value: Option<NativeStyleInitialValue>,
    /// Capability required, when it requires one.
    pub capability: Option<String>,
    /// Selector expression, when it uses one.
    pub selector: Option<String>,
}

/// Complete metadata for one admitted custom variant.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariant {
    /// Variant name.
    pub name: String,
    /// Where the variant's condition comes from.
    pub source: NativeStyleVariantSource,
    /// Property the variant depends on, when it depends on one.
    pub property: Option<String>,
    /// What the variant's condition depends on.
    pub dependency: String,
    /// Capability the variant requires.
    pub required_capability: String,
    /// Policy for unknown values.
    pub unknown_policy: String,
    /// Generation of the variant, as decimal text.
    pub generation: String,
    /// Whether the terminal host supports the variant.
    pub supported: bool,
}

/// Provenance tying one snapshot to the native style contracts.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleRegistryProvenance {
    /// Identifier of the registry contract.
    pub registry_contract_id: String,
    /// Identifier of the extension contract.
    pub extension_contract_id: String,
    /// Namespace the snapshot covers.
    pub namespace: String,
    /// Registry revision, as decimal text.
    pub registry_revision: String,
    /// Extension revision, as decimal text.
    pub extension_revision: String,
    /// Catalog revision, as decimal text.
    pub catalog_revision: String,
}

/// Immutable inspection/admission result for a declarative style registry.
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeStyleRegistrySnapshot {
    /// Identifier of the registry contract.
    pub registry_contract_id: String,
    /// Identifier of the extension contract.
    pub extension_contract_id: String,
    /// Namespace the snapshot covers.
    pub namespace: String,
    /// Registry revision, as decimal text.
    pub registry_revision: String,
    /// Extension revision, as decimal text.
    pub extension_revision: String,
    /// Catalog revision, as decimal text.
    pub catalog_revision: String,
    /// Identity of the registry contents.
    pub registry_identity: String,
    /// Identity of the extension contents.
    pub extension_identity: String,
    /// Encoded registry packet.
    pub registry_bytes: Buffer,
    /// Encoded extension packet.
    pub extension_bytes: Buffer,
    /// Extension property ranges.
    pub extension_ranges: Vec<NativeStyleExtensionRange>,
    /// Admitted properties.
    pub properties: Vec<NativeStyleProperty>,
    /// Admitted utilities.
    pub utilities: Vec<NativeStyleUtility>,
    /// Admitted variants.
    pub variants: Vec<NativeStyleVariant>,
    /// Provenance of the snapshot.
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

/// One color stop of a gradient value.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleGradientStop {
    /// Stop position in basis points along the gradient line.
    pub position: u32,
    /// Stop color.
    pub color: NativeStyleSemanticColor,
}

/// A gradient value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleGradient {
    /// Stops in position order.
    pub stops: Vec<NativeStyleGradientStop>,
}

/// A cell offset in a shadow value.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStylePoint {
    /// Horizontal offset.
    pub x: i32,
    /// Vertical offset.
    pub y: i32,
}

/// A shadow value returned by native admission.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleShadow {
    /// Offset of the shadow from the box.
    pub offset: NativeStylePoint,
    /// How far the shadow edge is softened.
    pub blur_radius: u32,
    /// Spread radius.
    pub spread: u32,
    /// Shadow color.
    pub color: NativeStyleSemanticColor,
}
