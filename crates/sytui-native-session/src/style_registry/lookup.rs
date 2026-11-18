//! Snapshot construction: native views of the registry's properties, utilities and variants.

use napi::bindgen_prelude::{Buffer, Either, Null};
use sytui_engine::{
    LayoutLength, PaintColor, STYLE_EXTENSION_CONTRACT_ID, StyleCatalog, StyleExtensionProperty,
    StyleExtensionRange, StyleExtensionRegistry, StyleInheritance, StyleRegistryEntry,
    StyleSemanticColor, StyleUtilityDefinition, StyleValue, StyleValueType, StyleVariantDefinition,
    StyleVariantSource,
};

use super::admission::{MAX_STYLE_EXTENSION_INPUT_BYTES, MAX_STYLE_REGISTRY_INPUT_BYTES};
use super::model::{
    NativeStyleColor, NativeStyleExtensionRange, NativeStyleGradient, NativeStyleGradientStop,
    NativeStyleInitialValue, NativeStyleLengthValue, NativeStylePoint, NativeStyleProperty,
    NativeStylePropertyReference, NativeStyleRegistryProvenance, NativeStyleRegistrySnapshot,
    NativeStyleSemanticColor, NativeStyleShadow, NativeStyleUtility, NativeStyleValueType,
    NativeStyleVariant, NativeStyleVariantSource, PropertyRecord, RegistryState,
};
use super::validation::{admit_state, extension_binding_error, extension_error, registry_error};
use crate::{BindingError, BindingResult};

const STYLE_REGISTRY_CONTRACT_ID: &str = "sytui.style-registry";

pub(super) fn build_snapshot(state: &RegistryState) -> napi::Result<NativeStyleRegistrySnapshot> {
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
        StyleValueType::Boolean
        | StyleValueType::Color
        | StyleValueType::SemanticColor
        | StyleValueType::Gradient
        | StyleValueType::Shadow => {}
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
        gradient: None,
        shadow: None,
        text: None,
        bytes: None,
        enumeration: None,
    };
    match value {
        StyleValue::Gradient(value) => NativeStyleInitialValue {
            gradient: Some(match value {
                Some(value) => Either::B(NativeStyleGradient {
                    stops: value
                        .stops()
                        .iter()
                        .map(|stop| NativeStyleGradientStop {
                            position: u32::from(stop.position()),
                            color: native_paint_color(stop.color()),
                        })
                        .collect(),
                }),
                None => Either::A(Null),
            }),
            ..empty
        },
        StyleValue::Shadow(value) => NativeStyleInitialValue {
            shadow: Some(match value {
                Some(value) => Either::B(NativeStyleShadow {
                    offset: NativeStylePoint { x: value.offset().x, y: value.offset().y },
                    blur_radius: value.blur_radius(),
                    spread: value.spread(),
                    color: native_paint_color(value.color()),
                }),
                None => Either::A(Null),
            }),
            ..empty
        },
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
            index: None,
            red: None,
            green: None,
            blue: None,
            alpha: None,
        },
        StyleSemanticColor::Token(name) => NativeStyleSemanticColor {
            kind: String::from("token"),
            name: Some(name.clone()),
            index: None,
            red: None,
            green: None,
            blue: None,
            alpha: None,
        },
        StyleSemanticColor::Ansi16(index) | StyleSemanticColor::Ansi256(index) => {
            NativeStyleSemanticColor {
                kind: if matches!(value, StyleSemanticColor::Ansi16(_)) {
                    "ansi16"
                } else {
                    "ansi256"
                }
                .to_owned(),
                name: None,
                index: Some(u32::from(*index)),
                red: None,
                green: None,
                blue: None,
                alpha: None,
            }
        }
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
        StyleValue::Gradient(_) => StyleValueType::Gradient,
        StyleValue::Shadow(_) => StyleValueType::Shadow,
        StyleValue::Text(_) => StyleValueType::Text { max_bytes: 4_096 },
        StyleValue::Bytes(_) => StyleValueType::Bytes { max_bytes: 4_096 },
        StyleValue::Enum(_) => StyleValueType::Enum { values: vec![String::new()] },
    }
}

fn digest(bytes: &[u8]) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    hash
}

fn native_paint_color(value: &sytui_engine::StylePaintColor) -> NativeStyleSemanticColor {
    match value {
        sytui_engine::StylePaintColor::Semantic(value) => native_semantic_color(value),
        sytui_engine::StylePaintColor::Rgba(value) => NativeStyleSemanticColor {
            kind: "rgba".to_owned(),
            name: None,
            index: None,
            red: Some(u32::from(value.red)),
            green: Some(u32::from(value.green)),
            blue: Some(u32::from(value.blue)),
            alpha: Some(u32::from(value.alpha)),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn palette_defaults_project_as_typed_native_records() {
        for (value, kind, index) in [
            (StyleSemanticColor::Ansi16(12), "ansi16", 12),
            (StyleSemanticColor::Ansi256(255), "ansi256", 255),
        ] {
            let projected = native_semantic_color(&value);
            assert_eq!(projected.kind, kind);
            assert_eq!(projected.index, Some(index));
            assert!(projected.name.is_none());
            assert!(projected.red.is_none());
        }
    }
}
