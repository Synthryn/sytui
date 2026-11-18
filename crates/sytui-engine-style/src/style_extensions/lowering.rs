use crate::{
    StyleCapabilityRequirement, StyleCatalog, StyleCatalogDependency, StyleContextGeneration,
    StyleContextUnknownPolicy, StylePropertyId, StyleValue,
};

use super::ResolvedStyleUtility;
use super::model::{
    MAX_STYLE_EXTENSION_NAME_BYTES, MAX_STYLE_EXTENSION_RECURSION, MAX_STYLE_EXTENSION_VALUE_BYTES,
    STYLE_EXTENSION_MAGIC, StyleExtensionError, StyleExtensionErrorKind, StyleExtensionProperty,
    StyleExtensionRegistry, StyleExtensionVariantContract, StyleUtilityDefinition,
    StyleVariantSource, optional_string_size, property_size, source_size, string_size,
};
use super::validation::{UtilityMatch, canonical_variant_contract, utility_match};

impl StyleExtensionRegistry {
    /// Resolve one utility body for the typed compiler.
    pub(crate) fn resolve_utility(
        &self,
        catalog: &StyleCatalog,
        body: &str,
    ) -> Result<Option<ResolvedStyleUtility>, StyleExtensionError> {
        self.validate_against(catalog)?;
        let mut matched: Option<(&StyleUtilityDefinition, UtilityMatch)> = None;
        for definition in self.utilities.values() {
            let Some(value) = utility_match(&definition.name, body) else { continue };
            if matched.is_some() {
                return Err(StyleExtensionError::invalid(
                    StyleExtensionErrorKind::ConflictingDefinition,
                    format!("custom utility body {body:?} matches more than one definition"),
                ));
            }
            matched = Some((definition, value));
        }
        let Some((definition, captured)) = matched else { return Ok(None) };
        let property = definition
            .property
            .as_ref()
            .map(|property| self.resolve_property(catalog, property))
            .transpose()?
            .map(crate::StyleCatalogEntry::id);
        let captured = match captured {
            UtilityMatch::Exact => None,
            UtilityMatch::Pattern(value) => Some(value),
        };
        let value =
            definition.value.clone().or(captured).or_else(|| definition.values.first().cloned());
        if let Some(value) = &value {
            if !definition.values.is_empty() && definition.values.binary_search(value).is_err() {
                return Err(StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidValue,
                    format!("custom utility value {value:?} is outside its declared vocabulary"),
                ));
            }
        }
        Ok(Some(ResolvedStyleUtility { property, value, expansion: definition.expansion.clone() }))
    }

    /// Validate one custom variant and inherit its canonical predicate contract.
    pub(crate) fn validate_variant(
        &self,
        catalog: &StyleCatalog,
        name: &str,
    ) -> Result<bool, StyleExtensionError> {
        self.validate_against(catalog)?;
        if !self.variants.contains_key(name) {
            return Ok(false);
        }
        self.resolve_variant(catalog, name, &mut Vec::new())?;
        Ok(true)
    }

    pub(super) fn build_variant_contract(
        &self,
        catalog: &StyleCatalog,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<StyleExtensionVariantContract, StyleExtensionError> {
        if stack.len() >= MAX_STYLE_EXTENSION_RECURSION || stack.iter().any(|item| item == name) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::Cycle,
                format!("custom variant predicate graph contains a cycle at {name:?}"),
            ));
        }
        let definition = self.variants.get(name).ok_or_else(|| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::InvalidVariant,
                format!("custom variant {name:?} is not registered"),
            )
        })?;
        stack.push(name.to_owned());
        let result = match &definition.source {
            StyleVariantSource::Catalog(prefix) => {
                if self.variants.contains_key(prefix) {
                    let mut contract = self.build_variant_contract(catalog, prefix, stack)?;
                    name.clone_into(&mut contract.prefix);
                    contract.source = definition.source.clone();
                    Ok(contract)
                } else {
                    let contract = canonical_variant_contract(prefix)?;
                    Ok(StyleExtensionVariantContract {
                        prefix: name.to_owned(),
                        property: (!contract.property().is_empty())
                            .then(|| contract.property().to_owned()),
                        dependency: contract.dependency(),
                        required_capability: contract.required_capability(),
                        unknown_policy: contract.unknown_policy(),
                        generation: contract.generation(),
                        source: definition.source.clone(),
                    })
                }
            }
            StyleVariantSource::Context { property, value } => {
                let entry = catalog.get(*property).ok_or_else(|| {
                    StyleExtensionError::new(
                        StyleExtensionErrorKind::UnknownProperty,
                        "custom variant context property is absent from the catalog",
                    )
                })?;
                entry.validate_value(value).map_err(|error| {
                    StyleExtensionError::new(
                        StyleExtensionErrorKind::InvalidValue,
                        error.to_string(),
                    )
                })?;
                Ok(StyleExtensionVariantContract {
                    prefix: name.to_owned(),
                    property: Some(entry.name().to_owned()),
                    dependency: entry.dependency(),
                    required_capability: entry.capability(),
                    unknown_policy: entry.unknown_policy(),
                    generation: entry.generation(),
                    source: definition.source.clone(),
                })
            }
            StyleVariantSource::Capability(capability) => Ok(StyleExtensionVariantContract {
                prefix: name.to_owned(),
                property: None,
                dependency: StyleCatalogDependency::Capability,
                required_capability: *capability,
                unknown_policy: StyleContextUnknownPolicy::Inactive,
                generation: StyleContextGeneration::CapabilityProfile,
                source: definition.source.clone(),
            }),
            StyleVariantSource::Selector(_) => Ok(StyleExtensionVariantContract {
                prefix: name.to_owned(),
                property: None,
                dependency: StyleCatalogDependency::State,
                required_capability: StyleCapabilityRequirement::None,
                unknown_policy: StyleContextUnknownPolicy::Inactive,
                generation: StyleContextGeneration::Frame,
                source: definition.source.clone(),
            }),
        };
        stack.pop();
        result
    }

    pub(super) fn canonical_bytes_unchecked(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&STYLE_EXTENSION_MAGIC);
        bytes.extend_from_slice(&self.revision.major().to_le_bytes());
        bytes.extend_from_slice(&self.revision.minor().to_le_bytes());
        write_string(&mut bytes, &self.namespace);
        bytes.extend_from_slice(
            &u32::try_from(self.utilities.len()).unwrap_or(u32::MAX).to_le_bytes(),
        );
        for definition in self.utilities.values() {
            write_string(&mut bytes, &definition.name);
            write_property(&mut bytes, definition.property.as_ref());
            write_optional_string(&mut bytes, definition.value.as_deref());
            write_optional_string(&mut bytes, definition.expansion.as_deref());
            bytes.extend_from_slice(
                &u32::try_from(definition.values.len()).unwrap_or(u32::MAX).to_le_bytes(),
            );
            for value in &definition.values {
                write_string(&mut bytes, value);
            }
        }
        bytes.extend_from_slice(
            &u32::try_from(self.variants.len()).unwrap_or(u32::MAX).to_le_bytes(),
        );
        for definition in self.variants.values() {
            write_string(&mut bytes, &definition.name);
            match &definition.source {
                StyleVariantSource::Catalog(prefix) => {
                    bytes.push(0);
                    write_string(&mut bytes, prefix);
                }
                StyleVariantSource::Context { property, value } => {
                    bytes.push(1);
                    bytes.extend_from_slice(&property.get().to_le_bytes());
                    write_style_value(&mut bytes, value);
                }
                StyleVariantSource::Capability(capability) => {
                    bytes.push(2);
                    bytes.push(capability_tag(*capability));
                }
                StyleVariantSource::Selector(selector) => {
                    bytes.push(3);
                    write_string(&mut bytes, selector);
                }
            }
        }
        bytes
    }

    pub(super) fn encoded_size(&self) -> Result<usize, StyleExtensionError> {
        let mut size = 4_usize
            .checked_add(2 + 2)
            .and_then(|size| size.checked_add(string_size(&self.namespace)))
            .and_then(|size| size.checked_add(4))
            .ok_or_else(|| StyleExtensionError::limit("style extension size overflowed"))?;
        for definition in self.utilities.values() {
            size = size
                .checked_add(string_size(&definition.name))
                .and_then(|size| size.checked_add(property_size(definition.property.as_ref())))
                .and_then(|size| {
                    size.checked_add(optional_string_size(definition.value.as_deref()))
                })
                .and_then(|size| {
                    size.checked_add(optional_string_size(definition.expansion.as_deref()))
                })
                .and_then(|size| size.checked_add(4))
                .ok_or_else(|| StyleExtensionError::limit("style extension size overflowed"))?;
            for value in &definition.values {
                size = size
                    .checked_add(string_size(value))
                    .ok_or_else(|| StyleExtensionError::limit("style extension size overflowed"))?;
            }
        }
        size = size
            .checked_add(4)
            .ok_or_else(|| StyleExtensionError::limit("style extension size overflowed"))?;
        for definition in self.variants.values() {
            size = size
                .checked_add(string_size(&definition.name))
                .and_then(|size| size.checked_add(source_size(&definition.source)))
                .ok_or_else(|| StyleExtensionError::limit("style extension size overflowed"))?;
        }
        Ok(size)
    }
}

fn capability_tag(capability: StyleCapabilityRequirement) -> u8 {
    match capability {
        StyleCapabilityRequirement::None => 0,
        StyleCapabilityRequirement::TrueColor => 1,
        StyleCapabilityRequirement::Mouse => 2,
        StyleCapabilityRequirement::PixelGeometry => 3,
        StyleCapabilityRequirement::SynchronizedOutput => 4,
        StyleCapabilityRequirement::Media => 5,
        StyleCapabilityRequirement::CompositedMedia => 6,
        StyleCapabilityRequirement::InteractiveGraphics => 7,
        StyleCapabilityRequirement::RemoteSession => 8,
    }
}

fn write_string(bytes: &mut Vec<u8>, value: &str) {
    bytes.extend_from_slice(&u32::try_from(value.len()).unwrap_or(u32::MAX).to_le_bytes());
    bytes.extend_from_slice(value.as_bytes());
}

fn write_optional_string(bytes: &mut Vec<u8>, value: Option<&str>) {
    match value {
        Some(value) => {
            bytes.push(1);
            write_string(bytes, value);
        }
        None => bytes.push(0),
    }
}

fn write_property(bytes: &mut Vec<u8>, property: Option<&StyleExtensionProperty>) {
    match property {
        Some(StyleExtensionProperty::Id(id)) => {
            bytes.push(0);
            bytes.extend_from_slice(&id.get().to_le_bytes());
        }
        Some(StyleExtensionProperty::Name(name)) => {
            bytes.push(1);
            write_string(bytes, name);
        }
        None => bytes.push(2),
    }
}

fn write_style_value(bytes: &mut Vec<u8>, value: &StyleValue) {
    match value {
        StyleValue::Gradient(value) => {
            bytes.push(10);
            crate::style_registry::rich_codec::write_gradient(
                |part| bytes.extend_from_slice(part),
                value.as_ref(),
            );
        }
        StyleValue::Shadow(value) => {
            bytes.push(11);
            crate::style_registry::rich_codec::write_shadow(
                |part| bytes.extend_from_slice(part),
                value.as_ref(),
            );
        }
        StyleValue::Boolean(value) => {
            bytes.push(0);
            bytes.push(u8::from(*value));
        }
        StyleValue::Integer(value) => {
            bytes.push(1);
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        StyleValue::FixedPoint { raw, scale } => {
            bytes.push(2);
            bytes.extend_from_slice(&raw.to_le_bytes());
            bytes.push(*scale);
        }
        StyleValue::Fraction { numerator, denominator } => {
            bytes.push(3);
            bytes.extend_from_slice(&numerator.to_le_bytes());
            bytes.extend_from_slice(&denominator.to_le_bytes());
        }
        StyleValue::Length(value) => {
            bytes.push(4);
            write_layout_length(bytes, *value);
        }
        StyleValue::Color(value) => {
            bytes.push(5);
            bytes.extend_from_slice(&[value.red, value.green, value.blue, value.alpha]);
        }
        StyleValue::SemanticColor(value) => {
            bytes.push(6);
            match value {
                crate::StyleSemanticColor::TerminalDefault => bytes.push(0),
                crate::StyleSemanticColor::Token(token) => {
                    bytes.push(1);
                    write_string(bytes, token);
                }
                crate::StyleSemanticColor::Ansi16(index) => bytes.extend_from_slice(&[2, *index]),
                crate::StyleSemanticColor::Ansi256(index) => bytes.extend_from_slice(&[3, *index]),
            }
        }
        StyleValue::Text(value) => {
            bytes.push(7);
            write_string(bytes, value);
        }
        StyleValue::Enum(value) => {
            bytes.push(9);
            write_string(bytes, value);
        }
        StyleValue::Bytes(value) => {
            bytes.push(8);
            bytes.extend_from_slice(&u32::try_from(value.len()).unwrap_or(u32::MAX).to_le_bytes());
            bytes.extend_from_slice(value);
        }
    }
}

fn write_layout_length(bytes: &mut Vec<u8>, value: crate::LayoutLength) {
    match value {
        crate::LayoutLength::Fixed(value) => {
            bytes.push(0);
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        crate::LayoutLength::Percent(value) => {
            bytes.push(1);
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        crate::LayoutLength::Auto => bytes.push(2),
        crate::LayoutLength::Flex { grow, shrink } => {
            bytes.push(3);
            bytes.extend_from_slice(&grow.to_le_bytes());
            bytes.extend_from_slice(&shrink.to_le_bytes());
        }
    }
}

pub(super) fn capability_from_tag(tag: u8) -> Option<StyleCapabilityRequirement> {
    Some(match tag {
        0 => StyleCapabilityRequirement::None,
        1 => StyleCapabilityRequirement::TrueColor,
        2 => StyleCapabilityRequirement::Mouse,
        3 => StyleCapabilityRequirement::PixelGeometry,
        4 => StyleCapabilityRequirement::SynchronizedOutput,
        5 => StyleCapabilityRequirement::Media,
        6 => StyleCapabilityRequirement::CompositedMedia,
        7 => StyleCapabilityRequirement::InteractiveGraphics,
        8 => StyleCapabilityRequirement::RemoteSession,
        _ => return None,
    })
}

pub(super) struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> Reader<'a> {
    pub(super) const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, cursor: 0 }
    }

    pub(super) fn take(&mut self, count: usize) -> Result<&'a [u8], StyleExtensionError> {
        let end = self.cursor.checked_add(count).ok_or_else(|| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension reader cursor overflowed",
            )
        })?;
        let value = self.bytes.get(self.cursor..end).ok_or_else(|| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension payload is truncated",
            )
        })?;
        self.cursor = end;
        Ok(value)
    }

    pub(super) fn u8(&mut self) -> Result<u8, StyleExtensionError> {
        Ok(self.take(1)?[0])
    }

    pub(super) fn u16(&mut self) -> Result<u16, StyleExtensionError> {
        let bytes = self.take(2)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    pub(super) fn u32(&mut self) -> Result<u32, StyleExtensionError> {
        let bytes = self.take(4)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    pub(super) fn i64(&mut self) -> Result<i64, StyleExtensionError> {
        let bytes = self.take(8)?;
        Ok(i64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]))
    }

    pub(super) fn u64(&mut self) -> Result<u64, StyleExtensionError> {
        let bytes = self.take(8)?;
        Ok(u64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]))
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn string(&mut self, maximum: usize) -> Result<String, StyleExtensionError> {
        let length = usize::try_from(self.u32()?).map_err(|_| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension string length is unrepresentable",
            )
        })?;
        if length > maximum {
            return Err(StyleExtensionError::limit(
                "style extension string exceeds its byte limit",
            ));
        }
        std::str::from_utf8(self.take(length)?).map(str::to_owned).map_err(|_| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension string is not UTF-8",
            )
        })
    }

    pub(super) fn optional_string(
        &mut self,
        maximum: usize,
    ) -> Result<Option<String>, StyleExtensionError> {
        match self.u8()? {
            0 => Ok(None),
            1 => self.string(maximum).map(Some),
            _ => Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension optional string tag is invalid",
            )),
        }
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn count(&mut self, maximum: usize) -> Result<usize, StyleExtensionError> {
        let raw = self.u32()?;
        let value = usize::try_from(raw).map_err(|_| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension count is unrepresentable",
            )
        })?;
        if value > maximum {
            Err(StyleExtensionError::limit("style extension count exceeds its bound"))
        } else {
            Ok(value)
        }
    }

    pub(super) fn property(
        &mut self,
    ) -> Result<Option<StyleExtensionProperty>, StyleExtensionError> {
        match self.u8()? {
            0 => Ok(Some(StyleExtensionProperty::Id(StylePropertyId::new(self.u32()?).map_err(
                |error| {
                    StyleExtensionError::invalid(
                        StyleExtensionErrorKind::InvalidEncoding,
                        error.to_string(),
                    )
                },
            )?))),
            1 => {
                Ok(Some(StyleExtensionProperty::Name(self.string(MAX_STYLE_EXTENSION_NAME_BYTES)?)))
            }
            2 => Ok(None),
            _ => Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "unknown style extension property tag",
            )),
        }
    }

    pub(super) fn style_value(
        &mut self,
        revision: sytui_protocol::Revision,
    ) -> Result<StyleValue, StyleExtensionError> {
        let tag = self.u8()?;
        if revision.minor() < 3 && matches!(tag, 10 | 11) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                "rich context values require extension revision 0.3",
            ));
        }
        match tag {
            0 => match self.u8()? {
                0 => Ok(StyleValue::Boolean(false)),
                1 => Ok(StyleValue::Boolean(true)),
                _ => Err(StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidEncoding,
                    "style extension boolean tag is invalid",
                )),
            },
            1 => Ok(StyleValue::Integer(self.i64()?)),
            2 => Ok(StyleValue::fixed_point(self.i64()?, self.u8()?)),
            3 => Ok(StyleValue::fraction(self.i64()?, self.u64()?)),
            4 => Ok(StyleValue::Length(self.layout_length()?)),
            5 => Ok(StyleValue::Color(crate::PaintColor::rgba(
                self.u8()?,
                self.u8()?,
                self.u8()?,
                self.u8()?,
            ))),
            6 => match self.u8()? {
                0 => Ok(StyleValue::SemanticColor(crate::StyleSemanticColor::TerminalDefault)),
                1 => Ok(StyleValue::SemanticColor(
                    crate::StyleSemanticColor::token(self.string(MAX_STYLE_EXTENSION_VALUE_BYTES)?)
                        .map_err(|error| {
                            StyleExtensionError::invalid(
                                StyleExtensionErrorKind::InvalidEncoding,
                                error.to_string(),
                            )
                        })?,
                )),
                2 => Ok(StyleValue::SemanticColor(crate::StyleSemanticColor::Ansi16(self.u8()?))),
                3 => Ok(StyleValue::SemanticColor(crate::StyleSemanticColor::Ansi256(self.u8()?))),
                _ => Err(StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidEncoding,
                    "style extension semantic color tag is invalid",
                )),
            },
            7 => Ok(StyleValue::Text(self.string(MAX_STYLE_EXTENSION_VALUE_BYTES)?)),
            8 => {
                let length = self.count(MAX_STYLE_EXTENSION_VALUE_BYTES)?;
                Ok(StyleValue::Bytes(self.take(length)?.to_vec()))
            }
            9 => Ok(StyleValue::Enum(self.string(MAX_STYLE_EXTENSION_VALUE_BYTES)?)),
            10 => {
                let (value, used) = crate::style_registry::rich_codec::read_gradient(
                    &self.bytes[self.cursor..],
                    MAX_STYLE_EXTENSION_VALUE_BYTES,
                )
                .map_err(rich_encoding_error)?;
                self.take(used)?;
                Ok(StyleValue::Gradient(value))
            }
            11 => {
                let (value, used) = crate::style_registry::rich_codec::read_shadow(
                    &self.bytes[self.cursor..],
                    MAX_STYLE_EXTENSION_VALUE_BYTES,
                )
                .map_err(rich_encoding_error)?;
                self.take(used)?;
                Ok(StyleValue::Shadow(value))
            }
            _ => Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "unknown style extension style-value tag",
            )),
        }
    }

    fn layout_length(&mut self) -> Result<crate::LayoutLength, StyleExtensionError> {
        match self.u8()? {
            0 => Ok(crate::LayoutLength::Fixed(self.u32()?)),
            1 => Ok(crate::LayoutLength::Percent(self.u32()?)),
            2 => Ok(crate::LayoutLength::Auto),
            3 => Ok(crate::LayoutLength::Flex { grow: self.u32()?, shrink: self.u32()? }),
            _ => Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "unknown style extension layout-length tag",
            )),
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.cursor == self.bytes.len()
    }
}

pub(super) fn stable_digest(bytes: &[u8]) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in bytes {
        hash = (hash ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
    }
    hash
}

fn rich_encoding_error(error: crate::StyleRegistryError) -> StyleExtensionError {
    if error.kind() == crate::StyleRegistryErrorKind::LimitExceeded {
        StyleExtensionError::limit(error.to_string())
    } else {
        StyleExtensionError::invalid(StyleExtensionErrorKind::InvalidEncoding, error.to_string())
    }
}
