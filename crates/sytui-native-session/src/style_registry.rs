//! Node-API records and the native owner for declarative `StyleIR` extensions.
//!
//! The binding deliberately accepts records rather than exposing Rust enums to
//! JavaScript.  Values are parsed into the engine's registry types immediately;
//! JavaScript never becomes a second style semantic implementation.

use std::sync::Mutex;

use napi::bindgen_prelude::{Array, Buffer, Object, Uint8Array, Unknown, ValueType};
use napi::{JsString, JsValue};
use napi_derive::napi;
use sytui_engine::{
    CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_REGISTRY_REVISION, LayoutLength,
    MAX_CLASS_NAME_LENGTH, MAX_STYLE_ENUM_VALUES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_RANGES, MAX_STYLE_EXTENSION_UTILITIES, MAX_STYLE_EXTENSION_VALUE_BYTES,
    MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS, MAX_STYLE_INITIAL_BYTES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_NAMESPACE_BYTES, MAX_STYLE_PROPERTY_NAME_BYTES,
    MAX_STYLE_REGISTRY_BYTES, MAX_STYLE_REGISTRY_ENTRIES, PaintColor, STYLE_EXTENSION_CONTRACT_ID,
    StyleCapabilityRequirement, StyleCatalog, StyleCatalogAccess, StyleCatalogDependency,
    StyleCatalogEntry, StyleContextGeneration, StyleContextUnknownPolicy, StyleExtensionError,
    StyleExtensionProperty, StyleExtensionRange, StyleExtensionRegistry, StyleFallbackCategory,
    StyleInheritance, StyleInvalidation, StylePropertyFamily, StylePropertyId, StyleRegistry,
    StyleRegistryEntry, StyleSemanticColor, StyleSupport, StyleUtilityDefinition, StyleValue,
    StyleValueType, StyleVariantDefinition, StyleVariantSource,
};
use sytui_protocol::Revision;

use crate::{BindingError, BindingResult};

const MAX_STYLE_REGISTRY_INPUT_BYTES: usize = MAX_STYLE_REGISTRY_BYTES;
const MAX_STYLE_EXTENSION_INPUT_BYTES: usize = sytui_engine::MAX_STYLE_EXTENSION_BYTES;
const STYLE_REGISTRY_CONTRACT_ID: &str = "sytui.style-registry";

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
struct PropertyRecord {
    metadata: StyleRegistryEntry,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    support: StyleSupport,
}

#[derive(Clone)]
struct RegistryState {
    namespace: String,
    revision: Revision,
    extension_revision: Revision,
    ranges: Vec<StyleExtensionRange>,
    properties: Vec<PropertyRecord>,
    utilities: Vec<StyleUtilityDefinition>,
    variants: Vec<StyleVariantDefinition>,
}

/// Host-owned, Rust-validated declarative style registry.
pub struct NativeStyleRegistry {
    state: Mutex<Option<RegistryState>>,
}

impl NativeStyleRegistry {
    /// Create an empty registry. The first registration supplies its namespace.
    pub fn new() -> Self {
        Self { state: Mutex::new(None) }
    }

    /// Admit one or more typed property, utility, range, or variant records.
    ///
    /// A successful call replaces no existing declarations; the input is
    /// appended to this handle's immutable native snapshot. Failed calls leave
    /// the previous snapshot untouched.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the declaration is malformed, exceeds a
    /// bound, conflicts with existing metadata, or is rejected by the Rust
    /// style registry.
    pub fn register(&self, registration: Object<'_>) -> napi::Result<NativeStyleRegistrySnapshot> {
        let parsed = parse_registration(&registration)?;
        let mut guard = self.state.lock().map_err(|_| {
            napi::Error::from(BindingError::internal("style registry lock is poisoned"))
        })?;
        let candidate = append_registration(guard.as_ref(), parsed)?;
        let snapshot = build_snapshot(&candidate)?;
        *guard = Some(candidate);
        Ok(snapshot)
    }
}

impl Default for NativeStyleRegistry {
    fn default() -> Self {
        Self::new()
    }
}

struct ParsedRegistration {
    namespace: Option<String>,
    revision: Option<Revision>,
    extension_revision: Option<Revision>,
    ranges: Vec<StyleExtensionRange>,
    properties: Vec<PropertyRecord>,
    utilities: Vec<StyleUtilityDefinition>,
    variants: Vec<StyleVariantDefinition>,
}

#[derive(Default)]
struct InputBudget {
    registry: usize,
    extension: usize,
}

impl InputBudget {
    fn add(&mut self, amount: usize, target: BudgetTarget, label: &str) -> BindingResult<()> {
        match target {
            BudgetTarget::Registry => {
                Self::add_one(&mut self.registry, amount, MAX_STYLE_REGISTRY_INPUT_BYTES, label)
            }
            BudgetTarget::Extension => {
                Self::add_one(&mut self.extension, amount, MAX_STYLE_EXTENSION_INPUT_BYTES, label)
            }
            BudgetTarget::Both => {
                Self::add_one(&mut self.registry, amount, MAX_STYLE_REGISTRY_INPUT_BYTES, label)?;
                Self::add_one(&mut self.extension, amount, MAX_STYLE_EXTENSION_INPUT_BYTES, label)
            }
        }
    }

    fn add_one(total: &mut usize, amount: usize, maximum: usize, label: &str) -> BindingResult<()> {
        if amount > maximum.saturating_sub(*total) {
            return Err(BindingError::invalid_input(format!("{label} exceeds its byte budget")));
        }
        *total += amount;
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum BudgetTarget {
    Registry,
    Extension,
    Both,
}

fn preflight_registration(object: &Object<'_>) -> BindingResult<()> {
    ensure_record(object, "style registry registration")?;
    let mut budget = InputBudget::default();
    preflight_text_field(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        BudgetTarget::Both,
        &mut budget,
        "style registry namespace",
    )?;
    preflight_text_field(
        object,
        &["revision", "registryRevision"],
        64,
        BudgetTarget::Both,
        &mut budget,
        "style registry revision",
    )?;
    preflight_text_field(
        object,
        &["extensionRevision", "extension_revision"],
        64,
        BudgetTarget::Extension,
        &mut budget,
        "style extension revision",
    )?;
    if let Some(array) = optional_array(object, &["extensionRanges", "extension_ranges", "ranges"])?
    {
        bounded_count(array.len(), MAX_STYLE_EXTENSION_RANGES, "style extension range")?;
        for index in 0..array.len() {
            preflight_range(&array_object(&array, index, "style extension range")?, &mut budget)?;
        }
    }
    if let Some(array) = optional_array(object, &["properties", "entries"])? {
        bounded_count(array.len(), MAX_STYLE_REGISTRY_ENTRIES, "style registry property")?;
        for index in 0..array.len() {
            preflight_property(
                &array_object(&array, index, "style registry property")?,
                &mut budget,
            )?;
        }
    }
    if let Some(array) = optional_array(object, &["utilities"])? {
        bounded_count(array.len(), MAX_STYLE_EXTENSION_UTILITIES, "style extension utility")?;
        for index in 0..array.len() {
            preflight_utility(
                &array_object(&array, index, "style extension utility")?,
                &mut budget,
            )?;
        }
    }
    if let Some(array) = optional_array(object, &["variants"])? {
        bounded_count(array.len(), MAX_STYLE_EXTENSION_VARIANTS, "style extension variant")?;
        for index in 0..array.len() {
            preflight_variant(
                &array_object(&array, index, "style extension variant")?,
                &mut budget,
            )?;
        }
    }
    if let Some(property) = optional_object(object, &["property"])? {
        preflight_property(&property, &mut budget)?;
    }
    if let Some(utility) = optional_object(object, &["utility"])? {
        preflight_utility(&utility, &mut budget)?;
    }
    if let Some(variant) = optional_object(object, &["variant"])? {
        preflight_variant(&variant, &mut budget)?;
    }
    Ok(())
}

fn preflight_range(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(16, BudgetTarget::Registry, "style registry range")?;
    preflight_text_field(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        BudgetTarget::Registry,
        budget,
        "style registry range namespace",
    )?;
    Ok(())
}

fn preflight_property(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(64, BudgetTarget::Registry, "style registry property")?;
    preflight_text_field(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        BudgetTarget::Registry,
        budget,
        "style property namespace",
    )?;
    preflight_text_field(
        object,
        &["name"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        BudgetTarget::Registry,
        budget,
        "style property name",
    )?;
    let value_type =
        required_object(object, &["valueType", "value_type"], "style property value type")?;
    preflight_value_type(&value_type, budget)?;
    let initial_value = required_object(
        object,
        &["initialValue", "initial_value", "defaultValue"],
        "style property initial value",
    )?;
    preflight_style_value(&initial_value, budget, BudgetTarget::Registry)?;
    for keys in [
        &["inheritance"][..],
        &["fallback"][..],
        &["access"][..],
        &["dependency"][..],
        &["unknownPolicy", "unknown_policy"][..],
        &["generation"][..],
        &["family"][..],
        &["invalidation"][..],
    ] {
        preflight_text_field(
            object,
            keys,
            MAX_STYLE_PROPERTY_NAME_BYTES,
            BudgetTarget::Registry,
            budget,
            "style property metadata",
        )?;
    }
    if let Some(support) = optional_object(object, &["support"])? {
        budget.add(16, BudgetTarget::Registry, "style property support")?;
        preflight_text_field(
            &support,
            &["kind"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            BudgetTarget::Registry,
            budget,
            "style property support",
        )?;
        preflight_text_field(
            &support,
            &["reason"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            BudgetTarget::Registry,
            budget,
            "style property support reason",
        )?;
    }
    Ok(())
}

fn preflight_value_type(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(16, BudgetTarget::Registry, "style value type")?;
    let kind = preflight_text_field(
        object,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        BudgetTarget::Registry,
        budget,
        "style value type kind",
    )?;
    let Some(kind) = kind else { return Ok(()) };
    match kind.as_str() {
        "integer" => {
            preflight_text_field(
                object,
                &["min"],
                64,
                BudgetTarget::Registry,
                budget,
                "style integer minimum",
            )?;
            preflight_text_field(
                object,
                &["max"],
                64,
                BudgetTarget::Registry,
                budget,
                "style integer maximum",
            )?;
        }
        "fixed-point" => {
            preflight_text_field(
                object,
                &["minRaw", "min_raw"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fixed-point minimum",
            )?;
            preflight_text_field(
                object,
                &["maxRaw", "max_raw"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fixed-point maximum",
            )?;
        }
        "fraction" => {
            preflight_text_field(
                object,
                &["maxDenominator", "max_denominator"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fraction denominator",
            )?;
            preflight_text_field(
                object,
                &["minNumerator", "min_numerator"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fraction minimum",
            )?;
            preflight_text_field(
                object,
                &["maxNumerator", "max_numerator"],
                64,
                BudgetTarget::Registry,
                budget,
                "style fraction maximum",
            )?;
        }
        "text" | "bytes" => {
            budget.add(8, BudgetTarget::Registry, "style value type")?;
        }
        "enum" => {
            let Some(values) = optional_array(object, &["values"])? else { return Ok(()) };
            bounded_count(values.len(), MAX_STYLE_ENUM_VALUES, "style enum value")?;
            for index in 0..values.len() {
                preflight_array_text(
                    &values,
                    index,
                    MAX_STYLE_INITIAL_VALUE_BYTES,
                    budget,
                    BudgetTarget::Registry,
                    "style enum value",
                )?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn preflight_style_value(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    budget.add(16, target, "style value")?;
    let Some(kind) = preflight_text_field(
        object,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        target,
        budget,
        "style value kind",
    )?
    else {
        return Ok(());
    };
    match kind.as_str() {
        "integer" | "fixed-point" | "text" | "enum" => {
            preflight_text_field(
                object,
                &["value", "raw"],
                MAX_STYLE_INITIAL_VALUE_BYTES,
                target,
                budget,
                "style value text",
            )?;
        }
        "fraction" => {
            preflight_text_field(
                object,
                &["numerator"],
                64,
                target,
                budget,
                "style fraction numerator",
            )?;
            preflight_text_field(
                object,
                &["denominator"],
                64,
                target,
                budget,
                "style fraction denominator",
            )?;
        }
        "length" => {
            if let Some(value) = optional_object(object, &["value"])? {
                budget.add(16, target, "style length value")?;
                preflight_text_field(
                    &value,
                    &["kind"],
                    MAX_STYLE_PROPERTY_NAME_BYTES,
                    target,
                    budget,
                    "style length kind",
                )?;
            }
        }
        "color" => {
            budget.add(16, target, "style color value")?;
        }
        "semantic-color" => {
            let Some(value) = optional_raw(object, &["value"])? else { return Ok(()) };
            if value.get_type().map_err(|_| raw_error("style semantic color value"))?
                == ValueType::String
            {
                preflight_text_field(
                    object,
                    &["value"],
                    MAX_STYLE_INITIAL_VALUE_BYTES,
                    target,
                    budget,
                    "style semantic color value",
                )?;
            } else if let Some(value) = optional_object(object, &["value"])? {
                preflight_style_value_object(&value, budget, target)?;
            }
        }
        "bytes" => {
            preflight_bytes_field(object, &["value"], budget, target)?;
        }
        _ => {}
    }
    Ok(())
}

fn preflight_style_value_object(
    object: &Object<'_>,
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    budget.add(16, target, "style nested value")?;
    let kind = preflight_text_field(
        object,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        target,
        budget,
        "style nested value kind",
    )?;
    if kind.as_deref() == Some("token") {
        preflight_text_field(
            object,
            &["name"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            target,
            budget,
            "style nested value name",
        )?;
    }
    Ok(())
}

fn preflight_utility(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(48, BudgetTarget::Extension, "style extension utility")?;
    preflight_text_field(
        object,
        &["name", "utility"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension utility name",
    )?;
    preflight_text_field(
        object,
        &["value"],
        MAX_STYLE_EXTENSION_VALUE_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension utility value",
    )?;
    preflight_text_field(
        object,
        &["expansion"],
        MAX_CLASS_NAME_LENGTH,
        BudgetTarget::Extension,
        budget,
        "style extension utility expansion",
    )?;
    if let Some(property) = optional_raw(object, &["property"])? {
        match property.get_type().map_err(|_| raw_error("style utility property"))? {
            ValueType::String => {
                preflight_text_field(
                    object,
                    &["property"],
                    MAX_STYLE_PROPERTY_NAME_BYTES,
                    BudgetTarget::Extension,
                    budget,
                    "style utility property",
                )?;
            }
            ValueType::Object => {
                if let Some(reference) = optional_object(object, &["property"])? {
                    preflight_text_field(
                        &reference,
                        &["name"],
                        MAX_STYLE_PROPERTY_NAME_BYTES,
                        BudgetTarget::Extension,
                        budget,
                        "style utility property",
                    )?;
                }
            }
            _ => {}
        }
    }
    if let Some(values) = optional_array(object, &["values"])? {
        bounded_count(values.len(), MAX_STYLE_EXTENSION_VALUES, "style extension utility value")?;
        for index in 0..values.len() {
            preflight_array_text(
                &values,
                index,
                MAX_STYLE_EXTENSION_VALUE_BYTES,
                budget,
                BudgetTarget::Extension,
                "style extension utility value",
            )?;
        }
    }
    Ok(())
}

fn preflight_variant(object: &Object<'_>, budget: &mut InputBudget) -> BindingResult<()> {
    budget.add(48, BudgetTarget::Extension, "style extension variant")?;
    preflight_text_field(
        object,
        &["name", "prefix"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension variant name",
    )?;
    let Some(source) = optional_object(object, &["source"])? else { return Ok(()) };
    budget.add(16, BudgetTarget::Extension, "style extension variant source")?;
    let Some(kind) = preflight_text_field(
        &source,
        &["kind", "type"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        BudgetTarget::Extension,
        budget,
        "style extension variant source kind",
    )?
    else {
        return Ok(());
    };
    match kind.as_str() {
        "catalog" | "alias" => {
            preflight_text_field(
                &source,
                &["catalog", "prefix", "name"],
                MAX_STYLE_EXTENSION_NAME_BYTES,
                BudgetTarget::Extension,
                budget,
                "style extension variant catalog source",
            )?;
        }
        "context" => {
            if let Some(value) = optional_object(&source, &["value"])? {
                preflight_style_value(&value, budget, BudgetTarget::Extension)?;
            }
        }
        "capability" => {
            preflight_text_field(
                &source,
                &["capability"],
                MAX_STYLE_PROPERTY_NAME_BYTES,
                BudgetTarget::Extension,
                budget,
                "style extension variant capability",
            )?;
        }
        "selector" => {
            preflight_text_field(
                &source,
                &["selector"],
                MAX_STYLE_EXTENSION_VALUE_BYTES,
                BudgetTarget::Extension,
                budget,
                "style extension variant selector",
            )?;
        }
        _ => {}
    }
    Ok(())
}

fn preflight_text_field(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    target: BudgetTarget,
    budget: &mut InputBudget,
    label: &str,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value = object
        .get::<Unknown>(key)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::String {
        return Err(raw_error(label));
    }
    let string = object
        .get::<JsString>(key)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|_| raw_error(label))?;
    if bytes > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeds its byte limit")));
    }
    budget.add(bytes + 4, target, label)?;
    Ok(Some(
        object.get::<String>(key).map_err(|_| raw_error(label))?.ok_or_else(|| raw_error(label))?,
    ))
}

fn preflight_array_text(
    array: &Array<'_>,
    index: u32,
    maximum: usize,
    budget: &mut InputBudget,
    target: BudgetTarget,
    label: &str,
) -> BindingResult<()> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::String {
        return Err(raw_error(label));
    }
    let string = array
        .get::<JsString>(index)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    let bytes = string.utf8_len().map_err(|_| raw_error(label))?;
    if bytes > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeds its byte limit")));
    }
    budget.add(bytes + 4, target, label)
}

fn preflight_bytes_field(
    object: &Object<'_>,
    keys: &[&str],
    budget: &mut InputBudget,
    target: BudgetTarget,
) -> BindingResult<()> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(()) };
    if value.is_buffer().map_err(|_| raw_error("style byte value"))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let buffer = object
            .get::<Buffer>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if buffer.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return budget.add(buffer.len() + 4, target, "style byte value");
    }
    if value.is_typedarray().map_err(|_| raw_error("style byte value"))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let bytes = object
            .get::<Uint8Array>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if bytes.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return budget.add(bytes.len() + 4, target, "style byte value");
    }
    if !value.is_array().map_err(|_| raw_error("style byte value"))? {
        return Err(raw_error("style byte value"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
    let array = object
        .get::<Array>(key)
        .map_err(|_| raw_error("style byte value"))?
        .ok_or_else(|| raw_error("style byte value"))?;
    bounded_count(array.len(), MAX_STYLE_INITIAL_BYTES, "style byte value")?;
    budget.add(
        usize::try_from(array.len()).map_err(|_| raw_error("style byte value"))? + 4,
        target,
        "style byte value",
    )
}

fn append_registration(
    state: Option<&RegistryState>,
    registration: ParsedRegistration,
) -> BindingResult<RegistryState> {
    let namespace = match (state.map(|value| value.namespace.as_str()), registration.namespace) {
        (Some(current), Some(next)) if current != next => {
            return Err(BindingError::invalid_input(
                "style registry namespace cannot change after admission",
            ));
        }
        (Some(current), _) => current.to_owned(),
        (None, Some(next)) => next,
        (None, None) => {
            return Err(BindingError::invalid_input("style registry namespace is required"));
        }
    };
    let revision = match (state.map(|value| value.revision), registration.revision) {
        (Some(current), Some(next)) if current != next => {
            return Err(BindingError::invalid_input(
                "style registry revision cannot change after admission",
            ));
        }
        (Some(current), _) => current,
        (None, Some(next)) => next,
        (None, None) => CURRENT_STYLE_REGISTRY_REVISION,
    };
    let extension_revision =
        match (state.map(|value| value.extension_revision), registration.extension_revision) {
            (Some(current), Some(next)) if current != next => {
                return Err(BindingError::invalid_input(
                    "style extension revision cannot change after admission",
                ));
            }
            (Some(current), _) => current,
            (None, Some(next)) => next,
            (None, None) => CURRENT_STYLE_EXTENSION_REVISION,
        };
    let mut next = state.cloned().unwrap_or_else(|| RegistryState {
        namespace,
        revision,
        extension_revision,
        ranges: Vec::new(),
        properties: Vec::new(),
        utilities: Vec::new(),
        variants: Vec::new(),
    });
    next.ranges.extend(registration.ranges);
    next.properties.extend(registration.properties);
    next.utilities.extend(registration.utilities);
    next.variants.extend(registration.variants);
    Ok(next)
}

fn build_snapshot(state: &RegistryState) -> napi::Result<NativeStyleRegistrySnapshot> {
    let (registry, catalog, extensions) = admit_state(state)?;
    let registry_bytes = registry.canonical_bytes().map_err(|error| registry_error(&error))?;
    let extension_bytes = extensions.canonical_bytes().map_err(|error| extension_error(&error))?;
    if registry_bytes.len() > MAX_STYLE_REGISTRY_INPUT_BYTES {
        return Err(
            BindingError::invalid_input("style registry payload exceeds its byte limit").into()
        );
    }
    if extension_bytes.len() > MAX_STYLE_EXTENSION_INPUT_BYTES {
        return Err(
            BindingError::invalid_input("style extension payload exceeds its byte limit").into()
        );
    }
    let properties = registry
        .entries()
        .iter()
        .map(|entry| {
            let record = state
                .properties
                .iter()
                .find(|property| property.metadata.id() == entry.id())
                .ok_or_else(|| {
                    BindingError::internal("style registry property metadata disappeared")
                })?;
            native_property(&catalog, entry, record)
        })
        .collect::<BindingResult<Vec<_>>>()?;
    let utilities = extensions.utilities().map(native_utility).collect::<Vec<_>>();
    let variants = extensions
        .variants()
        .map(|variant| native_variant(&extensions, &catalog, variant))
        .collect::<BindingResult<Vec<_>>>()?;
    let ranges = registry.extension_ranges().iter().map(native_range).collect::<Vec<_>>();
    let registry_identity = format!("{:016x}", digest(&registry_bytes));
    let extension_identity = format!("{:016x}", extensions.identity().digest());
    let registry_revision = registry.revision().to_string();
    let extension_revision = extensions.revision().to_string();
    let catalog_revision = catalog.revision().to_string();
    let provenance = NativeStyleRegistryProvenance {
        registry_contract_id: String::from(STYLE_REGISTRY_CONTRACT_ID),
        extension_contract_id: String::from(STYLE_EXTENSION_CONTRACT_ID),
        namespace: state.namespace.clone(),
        registry_revision: registry_revision.clone(),
        extension_revision: extension_revision.clone(),
        catalog_revision: catalog_revision.clone(),
    };
    Ok(NativeStyleRegistrySnapshot {
        registry_contract_id: String::from(STYLE_REGISTRY_CONTRACT_ID),
        extension_contract_id: String::from(STYLE_EXTENSION_CONTRACT_ID),
        namespace: state.namespace.clone(),
        registry_revision,
        extension_revision,
        catalog_revision,
        registry_identity,
        extension_identity,
        registry_bytes: Buffer::from(registry_bytes),
        extension_bytes: Buffer::from(extension_bytes),
        extension_ranges: ranges,
        properties,
        utilities,
        variants,
        provenance,
    })
}

fn admit_state(
    state: &RegistryState,
) -> napi::Result<(StyleRegistry, StyleCatalog, StyleExtensionRegistry)> {
    if state.revision != CURRENT_STYLE_REGISTRY_REVISION {
        return Err(BindingError::invalid_input(format!(
            "style registry revision {} is not the current {}",
            state.revision, CURRENT_STYLE_REGISTRY_REVISION
        ))
        .into());
    }
    if state.extension_revision != CURRENT_STYLE_EXTENSION_REVISION {
        return Err(BindingError::invalid_input(format!(
            "style extension revision {} is not the current {}",
            state.extension_revision, CURRENT_STYLE_EXTENSION_REVISION
        ))
        .into());
    }
    if state.properties.iter().any(|property| property.metadata.namespace() != state.namespace)
        || state.ranges.iter().any(|range| range.namespace() != state.namespace)
    {
        return Err(BindingError::invalid_input(
            "style registry extension records must use the registry namespace",
        )
        .into());
    }
    let registry = StyleRegistry::new(
        state.revision,
        state.properties.iter().map(|property| property.metadata.clone()),
        state.ranges.iter().cloned(),
    )
    .map_err(|error| registry_error(&error))?;
    let canonical = canonical_catalog().map_err(|error| registry_error(&error))?;
    let custom_entries = state.properties.iter().map(|property| {
        StyleCatalogEntry::new(
            property.metadata.clone(),
            property.family,
            property.invalidation,
            property.support.clone(),
        )
    });
    let catalog = canonical
        .with_extensions(custom_entries, state.ranges.iter().cloned())
        .map_err(|error| registry_error(&error))?;
    let mut extensions = StyleExtensionRegistry::new(&state.namespace, state.extension_revision)
        .map_err(|error| extension_error(&error))?;
    for utility in state.utilities.iter().cloned() {
        extensions.register_utility(utility).map_err(|error| extension_error(&error))?;
    }
    for variant in state.variants.iter().cloned() {
        extensions.register_variant(variant).map_err(|error| extension_error(&error))?;
    }
    extensions.validate_against(&catalog).map_err(|error| extension_error(&error))?;
    Ok((registry, catalog, extensions))
}

fn canonical_catalog() -> Result<StyleCatalog, sytui_engine::StyleRegistryError> {
    StyleCatalog::canonical().cloned()
}

fn registry_error(error: &sytui_engine::StyleRegistryError) -> napi::Error {
    napi::Error::from(BindingError::invalid_input(format!(
        "style registry admission failed: {error}"
    )))
}

fn extension_error(error: &StyleExtensionError) -> napi::Error {
    napi::Error::from(BindingError::invalid_input(format!(
        "style extension admission failed: {}",
        error.message()
    )))
}

fn parse_registration(object: &Object<'_>) -> BindingResult<ParsedRegistration> {
    preflight_registration(object)?;
    let namespace = optional_string(object, &["namespace"], MAX_STYLE_NAMESPACE_BYTES)?;
    let revision = optional_revision(object, &["revision", "registryRevision"])?;
    let extension_revision =
        optional_revision(object, &["extensionRevision", "extension_revision"])?;
    if revision.is_some_and(|value| value != CURRENT_STYLE_REGISTRY_REVISION) {
        return Err(BindingError::invalid_input(format!(
            "style registry revision is not the current {CURRENT_STYLE_REGISTRY_REVISION}"
        )));
    }
    if extension_revision.is_some_and(|value| value != CURRENT_STYLE_EXTENSION_REVISION) {
        return Err(BindingError::invalid_input(format!(
            "style extension revision is not the current {CURRENT_STYLE_EXTENSION_REVISION}"
        )));
    }
    let ranges = parse_ranges(object)?;
    let mut properties = parse_properties(object)?;
    let mut utilities = parse_utilities(object)?;
    let mut variants = parse_variants(object)?;
    if let Some(property) = optional_object(object, &["property"])? {
        properties.push(parse_property(&property)?);
    }
    if let Some(utility) = optional_object(object, &["utility"])? {
        utilities.push(parse_utility(&utility)?);
    }
    if let Some(variant) = optional_object(object, &["variant"])? {
        variants.push(parse_variant(&variant)?);
    }
    if namespace.is_none()
        && properties.iter().any(|property| property.metadata.namespace().is_empty())
    {
        return Err(BindingError::invalid_input("style registry namespace is required"));
    }
    Ok(ParsedRegistration {
        namespace,
        revision,
        extension_revision,
        ranges,
        properties,
        utilities,
        variants,
    })
}

fn parse_ranges(object: &Object<'_>) -> BindingResult<Vec<StyleExtensionRange>> {
    let Some(array) = optional_array(object, &["extensionRanges", "extension_ranges", "ranges"])?
    else {
        return Ok(Vec::new());
    };
    bounded_count(array.len(), MAX_STYLE_EXTENSION_RANGES, "style extension range")?;
    let mut ranges = Vec::with_capacity(array.len() as usize);
    for index in 0..array.len() {
        let value = array_object(&array, index, "style extension range")?;
        let namespace = string_value(
            &value,
            &["namespace"],
            MAX_STYLE_NAMESPACE_BYTES,
            "style extension range namespace",
        )?;
        let start = number_value(&value, &["start"], "style extension range start")?;
        let end = number_value(&value, &["end"], "style extension range end")?;
        ranges.push(
            StyleExtensionRange::new(namespace, start, end)
                .map_err(|error| registry_binding_error(&error))?,
        );
    }
    Ok(ranges)
}

fn parse_properties(object: &Object<'_>) -> BindingResult<Vec<PropertyRecord>> {
    let Some(array) = optional_array(object, &["properties", "entries"])? else {
        return Ok(Vec::new());
    };
    bounded_count(array.len(), MAX_STYLE_REGISTRY_ENTRIES, "style registry property")?;
    let mut properties = Vec::with_capacity(array.len() as usize);
    for index in 0..array.len() {
        properties.push(parse_property(&array_object(&array, index, "style registry property")?)?);
    }
    Ok(properties)
}

fn parse_property(object: &Object<'_>) -> BindingResult<PropertyRecord> {
    ensure_record(object, "style registry property")?;
    let id = number_value(object, &["id"], "style property id")?;
    if id == 0 {
        return Err(BindingError::invalid_input("style property id is outside its range"));
    }
    let namespace = string_value(
        object,
        &["namespace"],
        MAX_STYLE_NAMESPACE_BYTES,
        "style property namespace",
    )?;
    let name =
        string_value(object, &["name"], MAX_STYLE_PROPERTY_NAME_BYTES, "style property name")?;
    let value_type = parse_value_type(&required_object(
        object,
        &["valueType", "value_type"],
        "style property value type",
    )?)?;
    let initial_value = parse_style_value(&required_object(
        object,
        &["initialValue", "initial_value", "defaultValue"],
        "style property initial value",
    )?)?;
    let inheritance = parse_inheritance(
        optional_string(object, &["inheritance"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("not-inherited"),
    )?;
    let fallback = parse_fallback(
        optional_string(object, &["fallback"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("cell"),
    )?;
    let access = parse_access(
        optional_string(object, &["access"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("authorable"),
    )?;
    let dependency = parse_dependency(
        optional_string(object, &["dependency"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("none"),
    )?;
    let unknown_policy = parse_unknown_policy(
        optional_string(
            object,
            &["unknownPolicy", "unknown_policy"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
        )?
        .as_deref()
        .unwrap_or("not-applicable"),
    )?;
    let generation = parse_generation(
        optional_string(object, &["generation"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("static"),
    )?;
    let family = parse_family(
        optional_string(object, &["family"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("paint"),
    )?;
    let invalidation = parse_invalidation(
        optional_string(object, &["invalidation"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            .as_deref()
            .unwrap_or("paint"),
    )?;
    let support = parse_support(object)?;
    let id = StylePropertyId::new(id).map_err(|error| registry_binding_error(&error))?;
    let metadata = StyleRegistryEntry::new(
        id,
        namespace,
        name,
        value_type,
        initial_value,
        inheritance,
        fallback,
    )
    .map_err(|error| registry_binding_error(&error))?
    .with_context(access, dependency, unknown_policy, generation)
    .map_err(|error| registry_binding_error(&error))?;
    Ok(PropertyRecord { metadata, family, invalidation, support })
}

fn parse_utilities(object: &Object<'_>) -> BindingResult<Vec<StyleUtilityDefinition>> {
    let Some(array) = optional_array(object, &["utilities"])? else { return Ok(Vec::new()) };
    bounded_count(array.len(), MAX_STYLE_EXTENSION_UTILITIES, "style extension utility")?;
    (0..array.len())
        .map(|index| parse_utility(&array_object(&array, index, "style extension utility")?))
        .collect()
}

fn parse_utility(object: &Object<'_>) -> BindingResult<StyleUtilityDefinition> {
    ensure_record(object, "style extension utility")?;
    let name = string_value(
        object,
        &["name", "utility"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        "style extension utility name",
    )?;
    let property = optional_property(object)?;
    let value = optional_string(object, &["value"], MAX_STYLE_EXTENSION_VALUE_BYTES)?;
    let expansion = optional_string(object, &["expansion"], MAX_CLASS_NAME_LENGTH)?;
    let values = optional_strings(
        object,
        &["values"],
        MAX_STYLE_EXTENSION_VALUES,
        MAX_STYLE_EXTENSION_VALUE_BYTES,
    )?;
    let mut definition = if let Some(expansion) = expansion {
        StyleUtilityDefinition::alias(name, expansion)
    } else if let Some(property) = property {
        StyleUtilityDefinition::new(name, property)
    } else {
        return Err(BindingError::invalid_input(
            "custom utility must declare a property or alias expansion",
        ));
    };
    if let Some(value) = value {
        definition = definition.with_value(value);
    }
    if !values.is_empty() {
        definition = definition.with_values(values);
    }
    Ok(definition)
}

fn parse_variants(object: &Object<'_>) -> BindingResult<Vec<StyleVariantDefinition>> {
    let Some(array) = optional_array(object, &["variants"])? else { return Ok(Vec::new()) };
    bounded_count(array.len(), MAX_STYLE_EXTENSION_VARIANTS, "style extension variant")?;
    (0..array.len())
        .map(|index| parse_variant(&array_object(&array, index, "style extension variant")?))
        .collect()
}

fn parse_variant(object: &Object<'_>) -> BindingResult<StyleVariantDefinition> {
    ensure_record(object, "style extension variant")?;
    let name = string_value(
        object,
        &["name", "prefix"],
        MAX_STYLE_EXTENSION_NAME_BYTES,
        "style extension variant name",
    )?;
    let source = required_object(object, &["source"], "style extension variant source")?;
    let kind = string_value(
        &source,
        &["kind", "type"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        "style extension variant source kind",
    )?;
    let source = match kind.as_str() {
        "catalog" | "alias" => StyleVariantSource::Catalog(string_value(
            &source,
            &["catalog", "prefix", "name"],
            MAX_STYLE_EXTENSION_NAME_BYTES,
            "style extension variant catalog source",
        )?),
        "context" => StyleVariantSource::Context {
            property: StylePropertyId::new(number_value(
                &source,
                &["property", "id"],
                "style extension variant context property",
            )?)
            .map_err(|error| registry_binding_error(&error))?,
            value: parse_style_value(&required_object(
                &source,
                &["value"],
                "style extension variant context value",
            )?)?,
        },
        "capability" => StyleVariantSource::Capability(parse_capability(&string_value(
            &source,
            &["capability"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            "style extension variant capability",
        )?)?),
        "selector" => StyleVariantSource::Selector(string_value(
            &source,
            &["selector"],
            MAX_STYLE_EXTENSION_VALUE_BYTES,
            "style extension variant selector",
        )?),
        _ => {
            return Err(BindingError::invalid_input(format!(
                "style extension variant source kind {kind} is unsupported"
            )));
        }
    };
    Ok(StyleVariantDefinition::new(name, source))
}

fn optional_property(object: &Object<'_>) -> BindingResult<Option<StyleExtensionProperty>> {
    let Some(value) = optional_raw(object, &["property"])? else { return Ok(None) };
    match value.get_type().map_err(|_| raw_error("style utility property"))? {
        ValueType::String => Ok(Some(StyleExtensionProperty::Name(
            object
                .get::<String>("property")
                .map_err(|_| raw_error("style utility property"))?
                .ok_or_else(|| raw_error("style utility property"))?,
        ))),
        ValueType::Number => Ok(Some(StyleExtensionProperty::Id(
            StylePropertyId::new(number_value(object, &["property"], "style utility property")?)
                .map_err(|error| registry_binding_error(&error))?,
        ))),
        ValueType::Object => {
            let reference = object
                .get::<Object>("property")
                .map_err(|_| raw_error("style utility property"))?
                .ok_or_else(|| raw_error("style utility property"))?;
            if let Some(id) = optional_number(&reference, &["id"])? {
                return Ok(Some(StyleExtensionProperty::Id(
                    StylePropertyId::new(id).map_err(|error| registry_binding_error(&error))?,
                )));
            }
            if let Some(name) =
                optional_string(&reference, &["name"], MAX_STYLE_PROPERTY_NAME_BYTES)?
            {
                return Ok(Some(StyleExtensionProperty::Name(name)));
            }
            Err(raw_error("style utility property"))
        }
        _ => Err(raw_error("style utility property")),
    }
}

fn parse_value_type(object: &Object<'_>) -> BindingResult<StyleValueType> {
    ensure_record(object, "style value type")?;
    let kind =
        string_value(object, &["kind"], MAX_STYLE_PROPERTY_NAME_BYTES, "style value type kind")?;
    match kind.as_str() {
        "boolean" => Ok(StyleValueType::Boolean),
        "integer" => StyleValueType::integer(
            signed_decimal(
                &string_value(object, &["min"], 64, "style integer minimum")?,
                "style integer minimum",
            )?,
            signed_decimal(
                &string_value(object, &["max"], 64, "style integer maximum")?,
                "style integer maximum",
            )?,
        )
        .map_err(|error| registry_binding_error(&error)),
        "fixed-point" => StyleValueType::fixed_point(
            u8::try_from(number_value(object, &["scale"], "style fixed-point scale")?)
                .map_err(|_| raw_error("style fixed-point scale"))?,
            signed_decimal(
                &string_value(object, &["minRaw", "min_raw"], 64, "style fixed-point minimum")?,
                "style fixed-point minimum",
            )?,
            signed_decimal(
                &string_value(object, &["maxRaw", "max_raw"], 64, "style fixed-point maximum")?,
                "style fixed-point maximum",
            )?,
        )
        .map_err(|error| registry_binding_error(&error)),
        "fraction" => StyleValueType::fraction(
            unsigned_decimal(
                &string_value(
                    object,
                    &["maxDenominator", "max_denominator"],
                    64,
                    "style fraction denominator",
                )?,
                "style fraction denominator",
            )?,
            signed_decimal(
                &string_value(
                    object,
                    &["minNumerator", "min_numerator"],
                    64,
                    "style fraction minimum",
                )?,
                "style fraction minimum",
            )?,
            signed_decimal(
                &string_value(
                    object,
                    &["maxNumerator", "max_numerator"],
                    64,
                    "style fraction maximum",
                )?,
                "style fraction maximum",
            )?,
        )
        .map_err(|error| registry_binding_error(&error)),
        "length" => Ok(StyleValueType::Length {
            max_fixed: number_value(object, &["maxFixed", "max_fixed"], "style length maxFixed")?,
            max_percent: number_value(
                object,
                &["maxPercent", "max_percent"],
                "style length maxPercent",
            )?,
            max_flex_weight: number_value(
                object,
                &["maxFlexWeight", "max_flex_weight"],
                "style length maxFlexWeight",
            )?,
        }),
        "color" => Ok(StyleValueType::Color),
        "semantic-color" => Ok(StyleValueType::SemanticColor),
        "text" => StyleValueType::text(number_value(
            object,
            &["maxBytes", "max_bytes"],
            "style text maxBytes",
        )? as usize)
        .map_err(|error| registry_binding_error(&error)),
        "bytes" => StyleValueType::bytes(number_value(
            object,
            &["maxBytes", "max_bytes"],
            "style bytes maxBytes",
        )? as usize)
        .map_err(|error| registry_binding_error(&error)),
        "enum" => StyleValueType::enumeration(required_strings(
            object,
            &["values"],
            MAX_STYLE_ENUM_VALUES,
            MAX_STYLE_INITIAL_VALUE_BYTES,
        )?)
        .map_err(|error| registry_binding_error(&error)),
        _ => Err(BindingError::invalid_input(format!("style value type {kind} is unsupported"))),
    }
}

pub(crate) fn parse_style_value(object: &Object<'_>) -> BindingResult<StyleValue> {
    ensure_record(object, "style initial value")?;
    let kind =
        string_value(object, &["kind"], MAX_STYLE_PROPERTY_NAME_BYTES, "style initial value kind")?;
    match kind.as_str() {
        "boolean" => Ok(StyleValue::Boolean(required_bool(object, &["value"])?)),
        "integer" => Ok(StyleValue::Integer(signed_decimal(
            &string_value(object, &["value"], 64, "style integer value")?,
            "style integer value",
        )?)),
        "fixed-point" => Ok(StyleValue::fixed_point(
            signed_decimal(
                &string_value(object, &["raw"], 64, "style fixed-point raw value")?,
                "style fixed-point raw value",
            )?,
            u8::try_from(number_value(object, &["scale"], "style fixed-point scale")?)
                .map_err(|_| raw_error("style fixed-point scale"))?,
        )),
        "fraction" => Ok(StyleValue::fraction(
            signed_decimal(
                &string_value(object, &["numerator"], 64, "style fraction numerator")?,
                "style fraction numerator",
            )?,
            unsigned_decimal(
                &string_value(object, &["denominator"], 64, "style fraction denominator")?,
                "style fraction denominator",
            )?,
        )),
        "length" => Ok(StyleValue::Length(parse_length(&required_object(
            object,
            &["value"],
            "style length value",
        )?)?)),
        "color" => Ok(StyleValue::Color(parse_color(&required_object(
            object,
            &["value"],
            "style color value",
        )?)?)),
        "semantic-color" => parse_semantic_color(object, &["value"]),
        "text" => Ok(StyleValue::text(string_value(
            object,
            &["value"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            "style text value",
        )?)),
        "bytes" => Ok(StyleValue::bytes(parse_bytes(object, &["value"])?)),
        "enum" => Ok(StyleValue::enum_member(string_value(
            object,
            &["value"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            "style enum value",
        )?)),
        _ => Err(BindingError::invalid_input(format!(
            "style initial value kind {kind} is unsupported"
        ))),
    }
}

fn parse_length(object: &Object<'_>) -> BindingResult<LayoutLength> {
    let kind = string_value(object, &["kind"], MAX_STYLE_PROPERTY_NAME_BYTES, "style length kind")?;
    match kind.as_str() {
        "fixed" => Ok(LayoutLength::Fixed(number_value(object, &["value"], "style fixed length")?)),
        "percent" => {
            Ok(LayoutLength::Percent(number_value(object, &["value"], "style percent length")?))
        }
        "auto" => Ok(LayoutLength::Auto),
        "flex" => Ok(LayoutLength::Flex {
            grow: number_value(object, &["grow"], "style flex grow")?,
            shrink: number_value(object, &["shrink"], "style flex shrink")?,
        }),
        _ => Err(BindingError::invalid_input(format!("style length kind {kind} is unsupported"))),
    }
}

fn parse_color(object: &Object<'_>) -> BindingResult<PaintColor> {
    Ok(PaintColor::rgba(
        channel(number_value(object, &["red"], "style color red")?, "red")?,
        channel(number_value(object, &["green"], "style color green")?, "green")?,
        channel(number_value(object, &["blue"], "style color blue")?, "blue")?,
        channel(optional_number(object, &["alpha"])?.unwrap_or(255), "alpha")?,
    ))
}

fn parse_semantic_color(object: &Object<'_>, keys: &[&str]) -> BindingResult<StyleValue> {
    let value = required_raw_property(object, keys, "style semantic color value")?;
    match value.get_type().map_err(|_| raw_error("style semantic color value"))? {
        ValueType::String => {
            let text = object
                .get::<String>(keys[0])
                .map_err(|_| raw_error("style semantic color value"))?
                .ok_or_else(|| raw_error("style semantic color value"))?;
            match text.as_str() {
                "terminal-default" => {
                    Ok(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault))
                }
                _ => Err(BindingError::invalid_input("style semantic color value is unsupported")),
            }
        }
        ValueType::Object => {
            let value_object = object
                .get::<Object>(keys[0])
                .map_err(|_| raw_error("style semantic color value"))?
                .ok_or_else(|| raw_error("style semantic color value"))?;
            let kind = string_value(
                &value_object,
                &["kind"],
                MAX_STYLE_PROPERTY_NAME_BYTES,
                "style semantic color kind",
            )?;
            match kind.as_str() {
                "token" => Ok(StyleValue::SemanticColor(
                    StyleSemanticColor::token(string_value(
                        &value_object,
                        &["name"],
                        MAX_STYLE_PROPERTY_NAME_BYTES,
                        "style semantic color token",
                    )?)
                    .map_err(|error| registry_binding_error(&error))?,
                )),
                "rgba" => Ok(StyleValue::Color(parse_color(&value_object)?)),
                _ => Err(BindingError::invalid_input(format!(
                    "style semantic color kind {kind} is unsupported"
                ))),
            }
        }
        _ => Err(raw_error("style semantic color value")),
    }
}

fn parse_bytes(object: &Object<'_>, keys: &[&str]) -> BindingResult<Vec<u8>> {
    let value = required_raw_property(object, keys, "style byte value")?;
    if value.is_buffer().map_err(|_| raw_error("style byte value"))? {
        let key = keys[0];
        let buffer = object
            .get::<Buffer>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if buffer.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return Ok(buffer.to_vec());
    }
    if value.is_typedarray().map_err(|_| raw_error("style byte value"))? {
        let key = present_key(object, keys)?.ok_or_else(|| raw_error("style byte value"))?;
        let bytes = object
            .get::<Uint8Array>(key)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if bytes.len() > MAX_STYLE_INITIAL_BYTES {
            return Err(BindingError::invalid_input("style byte value exceeds its byte limit"));
        }
        return Ok(bytes.to_vec());
    }
    if !value.is_array().map_err(|_| raw_error("style byte value"))? {
        return Err(raw_error("style byte value"));
    }
    let key = keys[0];
    let array = object
        .get::<Array>(key)
        .map_err(|_| raw_error("style byte value"))?
        .ok_or_else(|| raw_error("style byte value"))?;
    bounded_count(array.len(), MAX_STYLE_INITIAL_BYTES, "style byte value")?;
    let mut bytes = Vec::with_capacity(array.len() as usize);
    for index in 0..array.len() {
        let item = array
            .get::<Unknown>(index)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if item.get_type().map_err(|_| raw_error("style byte value"))? != ValueType::Number {
            return Err(raw_error("style byte value"));
        }
        let value = array
            .get::<f64>(index)
            .map_err(|_| raw_error("style byte value"))?
            .ok_or_else(|| raw_error("style byte value"))?;
        if !value.is_finite() || value.fract() != 0.0 || !(0.0..=255.0).contains(&value) {
            return Err(raw_error("style byte value"));
        }
        let byte = value.to_string().parse::<u8>().map_err(|_| raw_error("style byte value"))?;
        bytes.push(byte);
    }
    Ok(bytes)
}

fn parse_support(object: &Object<'_>) -> BindingResult<StyleSupport> {
    let Some(value) = optional_raw(object, &["support"])? else {
        return Ok(StyleSupport::Accepted);
    };
    if value.get_type().map_err(|_| raw_error("style property support"))? == ValueType::String {
        let support = string_value(
            object,
            &["support"],
            MAX_STYLE_PROPERTY_NAME_BYTES,
            "style property support",
        )?;
        return match support.as_str() {
            "accepted" => Ok(StyleSupport::Accepted),
            "unsupported" => {
                Ok(StyleSupport::Unsupported(String::from("unsupported by the extension contract")))
            }
            _ => Err(BindingError::invalid_input(format!(
                "style property support {support} is unsupported"
            ))),
        };
    }
    let support = object
        .get::<Object>("support")
        .map_err(|_| raw_error("style property support"))?
        .ok_or_else(|| raw_error("style property support"))?;
    let kind = string_value(
        &support,
        &["kind"],
        MAX_STYLE_PROPERTY_NAME_BYTES,
        "style property support kind",
    )?;
    match kind.as_str() {
        "accepted" => Ok(StyleSupport::Accepted),
        "unsupported" => Ok(StyleSupport::Unsupported(string_value(
            &support,
            &["reason"],
            MAX_STYLE_INITIAL_VALUE_BYTES,
            "style property support reason",
        )?)),
        _ => Err(BindingError::invalid_input(format!(
            "style property support {kind} is unsupported"
        ))),
    }
}

fn native_range(range: &StyleExtensionRange) -> NativeStyleExtensionRange {
    NativeStyleExtensionRange {
        namespace: range.namespace().to_owned(),
        start: range.start().get(),
        end: range.end().get(),
    }
}

fn native_property(
    catalog: &StyleCatalog,
    entry: &StyleRegistryEntry,
    record: &PropertyRecord,
) -> BindingResult<NativeStyleProperty> {
    let catalog_entry = catalog
        .get(entry.id())
        .ok_or_else(|| BindingError::internal("style catalog property metadata disappeared"))?;
    Ok(NativeStyleProperty {
        id: entry.id().get(),
        namespace: entry.namespace().to_owned(),
        name: entry.name().to_owned(),
        value_type: native_value_type(entry.value_type()),
        initial_value: native_initial_value(entry.initial_value(), entry.value_type()),
        inheritance: match entry.inheritance() {
            StyleInheritance::Inherited => String::from("inherited"),
            StyleInheritance::NotInherited => String::from("not-inherited"),
        },
        fallback: entry.fallback().as_str().to_owned(),
        access: entry.access().as_str().to_owned(),
        dependency: entry.dependency().as_str().to_owned(),
        unknown_policy: entry.unknown_policy().as_str().to_owned(),
        generation: entry.generation().as_str().to_owned(),
        family: record.family.as_str().to_owned(),
        invalidation: record.invalidation.as_str().to_owned(),
        support: catalog_entry.support().as_str().to_owned(),
        support_reason: catalog_entry.support_reason().map(str::to_owned),
    })
}

fn native_value_type(value_type: &StyleValueType) -> NativeStyleValueType {
    let mut output = NativeStyleValueType {
        kind: value_type.kind().as_str().to_owned(),
        min: None,
        max: None,
        scale: None,
        min_raw: None,
        max_raw: None,
        max_denominator: None,
        min_numerator: None,
        max_numerator: None,
        max_fixed: None,
        max_percent: None,
        max_flex_weight: None,
        max_bytes: None,
        values: None,
    };
    match value_type {
        StyleValueType::Integer { min, max } => {
            output.min = Some(min.to_string());
            output.max = Some(max.to_string());
        }
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => {
            output.scale = Some(u32::from(*scale));
            output.min_raw = Some(min_raw.to_string());
            output.max_raw = Some(max_raw.to_string());
        }
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
            output.max_denominator = Some(max_denominator.to_string());
            output.min_numerator = Some(min_numerator.to_string());
            output.max_numerator = Some(max_numerator.to_string());
        }
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
            output.max_fixed = Some(*max_fixed);
            output.max_percent = Some(*max_percent);
            output.max_flex_weight = Some(*max_flex_weight);
        }
        StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
            output.max_bytes = Some(*max_bytes);
        }
        StyleValueType::Enum { values } => output.values = Some(values.clone()),
        StyleValueType::Boolean | StyleValueType::Color | StyleValueType::SemanticColor => {}
    }
    output
}

fn native_initial_value(
    value: &StyleValue,
    value_type: &StyleValueType,
) -> NativeStyleInitialValue {
    let empty = NativeStyleInitialValue {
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
        StyleValue::Boolean(value) => NativeStyleInitialValue { boolean: Some(*value), ..empty },
        StyleValue::Integer(value) => {
            NativeStyleInitialValue { integer: Some(value.to_string()), ..empty }
        }
        StyleValue::FixedPoint { raw, scale } => NativeStyleInitialValue {
            raw: Some(raw.to_string()),
            scale: Some(u32::from(*scale)),
            ..empty
        },
        StyleValue::Fraction { numerator, denominator } => NativeStyleInitialValue {
            numerator: Some(numerator.to_string()),
            denominator: Some(denominator.to_string()),
            ..empty
        },
        StyleValue::Length(value) => {
            NativeStyleInitialValue { length: Some(native_length(*value)), ..empty }
        }
        StyleValue::Color(value) => NativeStyleInitialValue {
            kind: if matches!(value_type, StyleValueType::SemanticColor) {
                String::from("semantic-color")
            } else {
                String::from("color")
            },
            color: Some(native_color(*value)),
            ..empty
        },
        StyleValue::SemanticColor(value) => {
            NativeStyleInitialValue { semantic_color: Some(native_semantic_color(value)), ..empty }
        }
        StyleValue::Text(value) => NativeStyleInitialValue { text: Some(value.clone()), ..empty },
        StyleValue::Bytes(value) => NativeStyleInitialValue {
            bytes: Some(value.iter().map(|value| u32::from(*value)).collect()),
            ..empty
        },
        StyleValue::Enum(value) => {
            NativeStyleInitialValue { enumeration: Some(value.clone()), ..empty }
        }
    }
}

fn native_length(value: LayoutLength) -> NativeStyleLengthValue {
    match value {
        LayoutLength::Fixed(value) => NativeStyleLengthValue {
            kind: String::from("fixed"),
            value: Some(value),
            grow: None,
            shrink: None,
        },
        LayoutLength::Percent(value) => NativeStyleLengthValue {
            kind: String::from("percent"),
            value: Some(value),
            grow: None,
            shrink: None,
        },
        LayoutLength::Auto => NativeStyleLengthValue {
            kind: String::from("auto"),
            value: None,
            grow: None,
            shrink: None,
        },
        LayoutLength::Flex { grow, shrink } => NativeStyleLengthValue {
            kind: String::from("flex"),
            value: None,
            grow: Some(grow),
            shrink: Some(shrink),
        },
    }
}

fn native_color(value: PaintColor) -> NativeStyleColor {
    NativeStyleColor {
        red: u32::from(value.red),
        green: u32::from(value.green),
        blue: u32::from(value.blue),
        alpha: u32::from(value.alpha),
    }
}

fn native_semantic_color(value: &StyleSemanticColor) -> NativeStyleSemanticColor {
    match value {
        StyleSemanticColor::TerminalDefault => NativeStyleSemanticColor {
            kind: String::from("terminal-default"),
            name: None,
            red: None,
            green: None,
            blue: None,
            alpha: None,
        },
        StyleSemanticColor::Token(name) => NativeStyleSemanticColor {
            kind: String::from("token"),
            name: Some(name.clone()),
            red: None,
            green: None,
            blue: None,
            alpha: None,
        },
    }
}

fn native_utility(value: &StyleUtilityDefinition) -> NativeStyleUtility {
    let property = value.property().map(|property| match property {
        StyleExtensionProperty::Id(id) => {
            NativeStylePropertyReference { id: Some(id.get()), name: None }
        }
        StyleExtensionProperty::Name(name) => {
            NativeStylePropertyReference { id: None, name: Some(name.clone()) }
        }
    });
    NativeStyleUtility {
        name: value.name().to_owned(),
        property,
        value: value.value().map(str::to_owned),
        expansion: value.expansion().map(str::to_owned),
        values: value.values().to_vec(),
    }
}

fn native_variant(
    extensions: &StyleExtensionRegistry,
    catalog: &StyleCatalog,
    value: &StyleVariantDefinition,
) -> BindingResult<NativeStyleVariant> {
    let contract = extensions
        .variant_contract(catalog, value.name())
        .map_err(|error| extension_binding_error(&error))?
        .ok_or_else(|| BindingError::internal("style variant contract disappeared"))?;
    Ok(NativeStyleVariant {
        name: value.name().to_owned(),
        source: native_variant_source(value.source()),
        property: contract.property().map(str::to_owned),
        dependency: contract.dependency().as_str().to_owned(),
        required_capability: contract.required_capability().as_str().to_owned(),
        unknown_policy: contract.unknown_policy().as_str().to_owned(),
        generation: contract.generation().as_str().to_owned(),
        supported: contract.is_supported(),
    })
}

fn native_variant_source(source: &StyleVariantSource) -> NativeStyleVariantSource {
    let empty = NativeStyleVariantSource {
        kind: String::new(),
        catalog: None,
        property: None,
        value: None,
        capability: None,
        selector: None,
    };
    match source {
        StyleVariantSource::Catalog(prefix) => NativeStyleVariantSource {
            kind: String::from("catalog"),
            catalog: Some(prefix.clone()),
            ..empty
        },
        StyleVariantSource::Context { property, value } => NativeStyleVariantSource {
            kind: String::from("context"),
            property: Some(property.get()),
            value: Some(native_initial_value(value, &value_type_for_value(value))),
            ..empty
        },
        StyleVariantSource::Capability(capability) => NativeStyleVariantSource {
            kind: String::from("capability"),
            capability: Some(capability.as_str().to_owned()),
            ..empty
        },
        StyleVariantSource::Selector(selector) => NativeStyleVariantSource {
            kind: String::from("selector"),
            selector: Some(selector.clone()),
            ..empty
        },
    }
}

fn value_type_for_value(value: &StyleValue) -> StyleValueType {
    match value {
        StyleValue::Boolean(_) => StyleValueType::Boolean,
        StyleValue::Integer(_) => StyleValueType::Integer { min: i64::MIN, max: i64::MAX },
        StyleValue::FixedPoint { scale, .. } => {
            StyleValueType::FixedPoint { scale: *scale, min_raw: i64::MIN, max_raw: i64::MAX }
        }
        StyleValue::Fraction { .. } => StyleValueType::Fraction {
            max_denominator: u64::MAX,
            min_numerator: i64::MIN,
            max_numerator: i64::MAX,
        },
        StyleValue::Length(_) => StyleValueType::length(),
        StyleValue::Color(_) => StyleValueType::Color,
        StyleValue::SemanticColor(_) => StyleValueType::SemanticColor,
        StyleValue::Text(_) => StyleValueType::Text { max_bytes: 4_096 },
        StyleValue::Bytes(_) => StyleValueType::Bytes { max_bytes: 4_096 },
        StyleValue::Enum(_) => StyleValueType::Enum { values: vec![String::new()] },
    }
}

fn parse_revision(value: &str, label: &str) -> BindingResult<Revision> {
    value.parse().map_err(|_| BindingError::invalid_input(format!("{label} must be major.minor")))
}

fn optional_revision(object: &Object<'_>, keys: &[&str]) -> BindingResult<Option<Revision>> {
    optional_string(object, keys, 64)?
        .map(|value| parse_revision(&value, "style registry revision"))
        .transpose()
}

fn parse_inheritance(value: &str) -> BindingResult<StyleInheritance> {
    match value {
        "inherited" => Ok(StyleInheritance::Inherited),
        "not-inherited" => Ok(StyleInheritance::NotInherited),
        _ => Err(BindingError::invalid_input(format!("style inheritance {value} is unsupported"))),
    }
}
fn parse_fallback(value: &str) -> BindingResult<StyleFallbackCategory> {
    match value {
        "composited-media" => Ok(StyleFallbackCategory::CompositedMedia),
        "media" => Ok(StyleFallbackCategory::Media),
        "enhanced-cell" => Ok(StyleFallbackCategory::EnhancedCell),
        "cell" => Ok(StyleFallbackCategory::Cell),
        "unsupported" => Ok(StyleFallbackCategory::Unsupported),
        _ => Err(BindingError::invalid_input(format!("style fallback {value} is unsupported"))),
    }
}
fn parse_access(value: &str) -> BindingResult<StyleCatalogAccess> {
    match value {
        "authorable" => Ok(StyleCatalogAccess::Authorable),
        "context-only" => Ok(StyleCatalogAccess::ContextOnly),
        _ => Err(BindingError::invalid_input(format!("style access {value} is unsupported"))),
    }
}
fn parse_dependency(value: &str) -> BindingResult<StyleCatalogDependency> {
    match value {
        "none" => Ok(StyleCatalogDependency::None),
        "state" => Ok(StyleCatalogDependency::State),
        "viewport" => Ok(StyleCatalogDependency::Viewport),
        "container" => Ok(StyleCatalogDependency::Container),
        "capability" => Ok(StyleCatalogDependency::Capability),
        "route" => Ok(StyleCatalogDependency::Route),
        "reduced-motion" => Ok(StyleCatalogDependency::ReducedMotion),
        _ => Err(BindingError::invalid_input(format!("style dependency {value} is unsupported"))),
    }
}
fn parse_unknown_policy(value: &str) -> BindingResult<StyleContextUnknownPolicy> {
    match value {
        "inactive" => Ok(StyleContextUnknownPolicy::Inactive),
        "not-applicable" => Ok(StyleContextUnknownPolicy::NotApplicable),
        _ => {
            Err(BindingError::invalid_input(format!("style unknown policy {value} is unsupported")))
        }
    }
}
fn parse_generation(value: &str) -> BindingResult<StyleContextGeneration> {
    match value {
        "static" => Ok(StyleContextGeneration::Static),
        "frame" => Ok(StyleContextGeneration::Frame),
        "viewport" => Ok(StyleContextGeneration::Viewport),
        "container" => Ok(StyleContextGeneration::Container),
        "capability-profile" => Ok(StyleContextGeneration::CapabilityProfile),
        "route-session" => Ok(StyleContextGeneration::RouteSession),
        _ => Err(BindingError::invalid_input(format!("style generation {value} is unsupported"))),
    }
}
fn parse_family(value: &str) -> BindingResult<StylePropertyFamily> {
    match value {
        "sizing" => Ok(StylePropertyFamily::Sizing),
        "flow" => Ok(StylePropertyFamily::Flow),
        "grid" => Ok(StylePropertyFamily::Grid),
        "spacing" => Ok(StylePropertyFamily::Spacing),
        "overflow" => Ok(StylePropertyFamily::Overflow),
        "typography" => Ok(StylePropertyFamily::Typography),
        "terminal-cell" => Ok(StylePropertyFamily::TerminalCell),
        "border" => Ok(StylePropertyFamily::Border),
        "cursor" => Ok(StylePropertyFamily::Cursor),
        "paint" => Ok(StylePropertyFamily::Paint),
        "interaction" => Ok(StylePropertyFamily::Interaction),
        "responsive" => Ok(StylePropertyFamily::Responsive),
        "capability" => Ok(StylePropertyFamily::Capability),
        "route" => Ok(StylePropertyFamily::Route),
        "motion" => Ok(StylePropertyFamily::Motion),
        _ => Err(BindingError::invalid_input(format!(
            "style property family {value} is unsupported"
        ))),
    }
}
fn parse_invalidation(value: &str) -> BindingResult<StyleInvalidation> {
    match value {
        "none" => Ok(StyleInvalidation::None),
        "layout" => Ok(StyleInvalidation::Layout),
        "text" => Ok(StyleInvalidation::Text),
        "paint" => Ok(StyleInvalidation::Paint),
        "layout-text" => Ok(StyleInvalidation::LayoutText),
        "layout-paint" => Ok(StyleInvalidation::LayoutPaint),
        "text-paint" => Ok(StyleInvalidation::TextPaint),
        "semantics-hit-test" => Ok(StyleInvalidation::SemanticsHitTest),
        "paint-semantics-hit-test" => Ok(StyleInvalidation::PaintSemanticsHitTest),
        "layout-text-paint" => Ok(StyleInvalidation::LayoutTextPaint),
        "layout-text-paint-semantics-hit-test" => Ok(StyleInvalidation::AllContext),
        _ => Err(BindingError::invalid_input(format!("style invalidation {value} is unsupported"))),
    }
}
fn parse_capability(value: &str) -> BindingResult<StyleCapabilityRequirement> {
    match value {
        "none" => Ok(StyleCapabilityRequirement::None),
        "truecolor" => Ok(StyleCapabilityRequirement::TrueColor),
        "mouse" => Ok(StyleCapabilityRequirement::Mouse),
        "pixel-geometry" => Ok(StyleCapabilityRequirement::PixelGeometry),
        "synchronized-output" => Ok(StyleCapabilityRequirement::SynchronizedOutput),
        "media" => Ok(StyleCapabilityRequirement::Media),
        "composited-media" => Ok(StyleCapabilityRequirement::CompositedMedia),
        "interactive-graphics" => Ok(StyleCapabilityRequirement::InteractiveGraphics),
        "remote-session" => Ok(StyleCapabilityRequirement::RemoteSession),
        _ => Err(BindingError::invalid_input(format!("style capability {value} is unsupported"))),
    }
}

fn number_value(object: &Object<'_>, keys: &[&str], label: &str) -> BindingResult<u32> {
    let value = required_raw_property(object, keys, label)?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::Number {
        return Err(raw_error(label));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error(label))?;
    let value =
        object.get::<f64>(key).map_err(|_| raw_error(label))?.ok_or_else(|| raw_error(label))?;
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(raw_error(label));
    }
    value.to_string().parse::<u32>().map_err(|_| raw_error(label))
}
fn optional_number(object: &Object<'_>, keys: &[&str]) -> BindingResult<Option<u32>> {
    let Some(value) = optional_raw(object, keys)? else { return Ok(None) };
    if value.get_type().map_err(|_| raw_error("style number"))? != ValueType::Number {
        return Err(raw_error("style number"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style number"))?;
    let value = object
        .get::<f64>(key)
        .map_err(|_| raw_error("style number"))?
        .ok_or_else(|| raw_error("style number"))?;
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(raw_error("style number"));
    }
    value.to_string().parse::<u32>().map(Some).map_err(|_| raw_error("style number"))
}
fn required_bool(object: &Object<'_>, keys: &[&str]) -> BindingResult<bool> {
    let value = required_raw_property(object, keys, "style boolean value")?;
    if value.get_type().map_err(|_| raw_error("style boolean value"))? != ValueType::Boolean {
        return Err(raw_error("style boolean value"));
    }
    let key = present_key(object, keys)?.ok_or_else(|| raw_error("style boolean value"))?;
    object
        .get::<bool>(key)
        .map_err(|_| raw_error("style boolean value"))?
        .ok_or_else(|| raw_error("style boolean value"))
}
fn channel(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| {
        BindingError::invalid_input(format!("style color {label} channel is out of range"))
    })
}

fn signed_decimal(value: &str, label: &str) -> BindingResult<i64> {
    if value.is_empty() || value.len() > 64 || (value.starts_with('+')) {
        return Err(BindingError::invalid_input(format!("{label} must be a decimal string")));
    }
    let negative = value.starts_with('-');
    let digits = if negative { &value[1..] } else { value };
    if digits.is_empty()
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
        || (digits.len() > 1 && digits.starts_with('0'))
    {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    let parsed = value.parse::<i64>().map_err(|_| {
        BindingError::invalid_input(format!("{label} is outside the signed 64-bit range"))
    })?;
    if parsed.to_string() != value {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    Ok(parsed)
}
fn unsigned_decimal(value: &str, label: &str) -> BindingResult<u64> {
    if value.is_empty()
        || value.len() > 64
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    let parsed = value.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(format!("{label} is outside the unsigned 64-bit range"))
    })?;
    if parsed.to_string() != value {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical decimal string"
        )));
    }
    Ok(parsed)
}

fn ensure_record(object: &Object<'_>, label: &str) -> BindingResult<()> {
    if object.is_array().map_err(|_| raw_error(label))? {
        Err(BindingError::invalid_input(format!("{label} must be a plain object")))
    } else {
        Ok(())
    }
}
fn present_key<'a>(object: &Object<'_>, keys: &'a [&'a str]) -> BindingResult<Option<&'a str>> {
    for key in keys {
        let Some(value) = object.get::<Unknown>(key).map_err(|_| raw_error(key))? else {
            continue;
        };
        return match value.get_type().map_err(|_| raw_error(key))? {
            ValueType::Null | ValueType::Undefined => Ok(None),
            _ => Ok(Some(key)),
        };
    }
    Ok(None)
}
fn optional_raw<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Unknown<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    object.get::<Unknown>(key).map_err(|_| raw_error(key))
}
fn required_raw_property<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Unknown<'env>> {
    optional_raw(object, keys)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}
fn optional_string(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
) -> BindingResult<Option<String>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value =
        object.get::<Unknown>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if value.get_type().map_err(|_| raw_error(keys[0]))? != ValueType::String {
        return Err(raw_error(keys[0]));
    }
    let text =
        object.get::<String>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if text.len() > maximum {
        return Err(BindingError::invalid_input(format!("{key} exceeds its byte limit")));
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
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}
fn optional_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Object<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value =
        object.get::<Unknown>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if value.get_type().map_err(|_| raw_error(keys[0]))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error(keys[0]))?
    {
        return Err(raw_error(keys[0]));
    }
    Ok(Some(object.get::<Object>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?))
}
fn required_object<'env>(
    object: &Object<'env>,
    keys: &[&str],
    label: &str,
) -> BindingResult<Object<'env>> {
    optional_object(object, keys)?
        .ok_or_else(|| BindingError::invalid_input(format!("{label} is required")))
}
fn optional_array<'env>(
    object: &Object<'env>,
    keys: &[&str],
) -> BindingResult<Option<Array<'env>>> {
    let Some(key) = present_key(object, keys)? else { return Ok(None) };
    let value =
        object.get::<Unknown>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?;
    if !value.is_array().map_err(|_| raw_error(keys[0]))? {
        return Err(raw_error(keys[0]));
    }
    Ok(Some(object.get::<Array>(key).map_err(|_| raw_error(key))?.ok_or_else(|| raw_error(key))?))
}
fn array_object<'env>(array: &Array<'env>, index: u32, label: &str) -> BindingResult<Object<'env>> {
    let value = array
        .get::<Unknown>(index)
        .map_err(|_| raw_error(label))?
        .ok_or_else(|| raw_error(label))?;
    if value.get_type().map_err(|_| raw_error(label))? != ValueType::Object
        || value.is_array().map_err(|_| raw_error(label))?
    {
        return Err(raw_error(label));
    }
    array.get::<Object>(index).map_err(|_| raw_error(label))?.ok_or_else(|| raw_error(label))
}
fn optional_strings(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    text_maximum: usize,
) -> BindingResult<Vec<String>> {
    let Some(array) = optional_array(object, keys)? else { return Ok(Vec::new()) };
    bounded_count(array.len(), maximum, keys[0])?;
    (0..array.len())
        .map(|index| {
            let value = array
                .get::<Unknown>(index)
                .map_err(|_| raw_error(keys[0]))?
                .ok_or_else(|| raw_error(keys[0]))?;
            if value.get_type().map_err(|_| raw_error(keys[0]))? != ValueType::String {
                return Err(raw_error(keys[0]));
            }
            let key = keys[0];
            let text = array
                .get::<String>(index)
                .map_err(|_| raw_error(key))?
                .ok_or_else(|| raw_error(key))?;
            if text.len() > text_maximum {
                return Err(BindingError::invalid_input(format!("{key} exceeds its byte limit")));
            }
            Ok(text)
        })
        .collect()
}
fn required_strings(
    object: &Object<'_>,
    keys: &[&str],
    maximum: usize,
    text_maximum: usize,
) -> BindingResult<Vec<String>> {
    let values = optional_strings(object, keys, maximum, text_maximum)?;
    if values.is_empty() {
        Err(BindingError::invalid_input(format!("{} is required", keys[0])))
    } else {
        Ok(values)
    }
}
fn bounded_count(value: u32, maximum: usize, label: &str) -> BindingResult<()> {
    if usize::try_from(value).unwrap_or(usize::MAX) > maximum {
        Err(BindingError::invalid_input(format!("{label} count exceeds its limit")))
    } else {
        Ok(())
    }
}
fn raw_error(label: &str) -> BindingError {
    BindingError::invalid_input(format!("{label} is malformed"))
}
fn registry_binding_error(error: &sytui_engine::StyleRegistryError) -> BindingError {
    BindingError::invalid_input(format!("style registry admission failed: {error}"))
}
fn extension_binding_error(error: &StyleExtensionError) -> BindingError {
    BindingError::invalid_input(format!("style extension admission failed: {}", error.message()))
}

fn digest(bytes: &[u8]) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    hash
}
