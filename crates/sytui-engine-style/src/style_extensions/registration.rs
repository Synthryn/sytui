use std::collections::BTreeMap;

use sytui_protocol::Revision;

use crate::{StyleCatalog, StylePropertyId};

use super::lowering::{Reader, capability_from_tag, stable_digest};
use super::model::{
    CURRENT_STYLE_EXTENSION_REVISION, MAX_STYLE_EXTENSION_BYTES,
    MAX_STYLE_EXTENSION_EXPANSION_BYTES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_NAMESPACE_BYTES, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VALUES, MAX_STYLE_EXTENSION_VARIANTS,
    STYLE_EXTENSION_MAGIC, StyleExtensionDefinition, StyleExtensionError, StyleExtensionErrorKind,
    StyleExtensionIdentity, StyleExtensionRegistry, StyleExtensionVariantContract,
    StyleUtilityDefinition, StyleVariantDefinition, StyleVariantSource,
};
use super::validation::{
    is_canonical_utility, is_canonical_variant, utility_languages_overlap, validate_namespace,
};

impl StyleExtensionRegistry {
    /// Construct an empty registry with the default extension namespace.
    #[must_use]
    pub fn empty() -> Self {
        Self::default()
    }

    /// Construct a registry for one extension-owned namespace.
    ///
    /// # Errors
    ///
    /// Returns an error when the namespace or revision is not admissible.
    pub fn new(
        namespace: impl Into<String>,
        revision: Revision,
    ) -> Result<Self, StyleExtensionError> {
        let namespace = namespace.into();
        validate_namespace(&namespace)?;
        CURRENT_STYLE_EXTENSION_REVISION.require_compatible(revision).map_err(|error| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                format!("style extension revision is incompatible: {error}"),
            )
        })?;
        Ok(Self { namespace, revision, utilities: BTreeMap::new(), variants: BTreeMap::new() })
    }

    /// Construct a registry using the current extension revision.
    ///
    /// # Errors
    ///
    /// Returns an error when the namespace is malformed or oversized.
    pub fn with_namespace(namespace: impl Into<String>) -> Result<Self, StyleExtensionError> {
        Self::new(namespace, CURRENT_STYLE_EXTENSION_REVISION)
    }

    /// Construct a registry with revision-first argument ordering.
    ///
    /// # Errors
    ///
    /// Returns an error when the namespace or revision is not admissible.
    pub fn with_revision(
        revision: Revision,
        namespace: impl Into<String>,
    ) -> Result<Self, StyleExtensionError> {
        Self::new(namespace, revision)
    }

    /// Return the owning namespace.
    #[must_use]
    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Return the consumed contract revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Register one custom utility definition.
    ///
    /// # Errors
    ///
    /// Returns an error when the definition conflicts, is malformed, or
    /// exceeds a registry bound.
    pub fn register_utility(
        &mut self,
        mut definition: StyleUtilityDefinition,
    ) -> Result<(), StyleExtensionError> {
        definition.values.sort_unstable();
        definition.validate()?;
        if is_canonical_utility(&definition.name) {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::ConflictingDefinition,
                format!(
                    "custom utility {:?} conflicts with the canonical utility inventory",
                    definition.name
                ),
            ));
        }
        if self.utilities.contains_key(&definition.name) {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::DuplicateUtility,
                format!("custom utility {:?} is already registered", definition.name),
            ));
        }
        if self
            .utilities
            .keys()
            .any(|existing| utility_languages_overlap(existing, &definition.name))
        {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::ConflictingDefinition,
                format!(
                    "custom utility {:?} overlaps an existing utility match language",
                    definition.name
                ),
            ));
        }
        if self.utilities.len() >= MAX_STYLE_EXTENSION_UTILITIES {
            return Err(StyleExtensionError::limit(
                "custom utility registry exceeds its entry limit",
            ));
        }
        let name = definition.name.clone();
        self.utilities.insert(name.clone(), definition);
        if let Err(error) = self.validate_alias_cycles() {
            self.utilities.remove(&name);
            return Err(error);
        }
        match self.encoded_size() {
            Ok(size) if size <= MAX_STYLE_EXTENSION_BYTES => {}
            Ok(_) => {
                self.utilities.remove(&name);
                return Err(StyleExtensionError::limit(
                    "style extension payload exceeds its byte limit",
                ));
            }
            Err(error) => {
                self.utilities.remove(&name);
                return Err(error);
            }
        }
        Ok(())
    }

    /// Register either a utility or variant declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when the declaration is not admissible.
    pub fn register<D>(&mut self, definition: D) -> Result<(), StyleExtensionError>
    where
        D: Into<StyleExtensionDefinition>,
    {
        match definition.into() {
            StyleExtensionDefinition::Utility(definition) => self.register_utility(definition),
            StyleExtensionDefinition::Variant(definition) => self.register_variant(definition),
        }
    }

    /// Alias for [`Self::register_utility`].
    ///
    /// # Errors
    ///
    /// Returns an error when the utility is not admissible.
    pub fn register_utility_contract(
        &mut self,
        definition: StyleUtilityDefinition,
    ) -> Result<(), StyleExtensionError> {
        self.register_utility(definition)
    }

    /// Register one custom variant definition.
    ///
    /// # Errors
    ///
    /// Returns an error when the definition conflicts, is malformed, or
    /// exceeds a registry bound.
    pub fn register_variant(
        &mut self,
        definition: StyleVariantDefinition,
    ) -> Result<(), StyleExtensionError> {
        definition.validate()?;
        self.validate_variant_revision(&definition)?;
        if is_canonical_variant(&definition.name) {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::ConflictingDefinition,
                format!(
                    "custom variant {:?} conflicts with the canonical variant inventory",
                    definition.name
                ),
            ));
        }
        if self.variants.contains_key(&definition.name) {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::DuplicateVariant,
                format!("custom variant {:?} is already registered", definition.name),
            ));
        }
        if self.variants.len() >= MAX_STYLE_EXTENSION_VARIANTS {
            return Err(StyleExtensionError::limit(
                "custom variant registry exceeds its entry limit",
            ));
        }
        let name = definition.name.clone();
        self.variants.insert(name.clone(), definition);
        if let Err(error) = self.validate_variant_cycles() {
            self.variants.remove(&name);
            return Err(error);
        }
        match self.encoded_size() {
            Ok(size) if size <= MAX_STYLE_EXTENSION_BYTES => {}
            Ok(_) => {
                self.variants.remove(&name);
                return Err(StyleExtensionError::limit(
                    "style extension payload exceeds its byte limit",
                ));
            }
            Err(error) => {
                self.variants.remove(&name);
                return Err(error);
            }
        }
        Ok(())
    }

    /// Alias for [`Self::register_variant`].
    ///
    /// # Errors
    ///
    /// Returns an error when the variant is not admissible.
    pub fn register_variant_contract(
        &mut self,
        definition: StyleVariantDefinition,
    ) -> Result<(), StyleExtensionError> {
        self.register_variant(definition)
    }

    /// Return a registered custom utility.
    #[must_use]
    pub fn utility(&self, name: &str) -> Option<&StyleUtilityDefinition> {
        self.utilities.get(name)
    }

    /// Return a registered custom variant.
    #[must_use]
    pub fn variant(&self, name: &str) -> Option<&StyleVariantDefinition> {
        self.variants.get(name)
    }

    /// Return utilities in deterministic name order.
    pub fn utilities(&self) -> impl Iterator<Item = &StyleUtilityDefinition> {
        self.utilities.values()
    }

    /// Return custom utility contracts in deterministic order.
    pub fn utility_contracts(&self) -> impl Iterator<Item = &StyleUtilityDefinition> {
        self.utilities()
    }

    /// Return variants in deterministic name order.
    pub fn variants(&self) -> impl Iterator<Item = &StyleVariantDefinition> {
        self.variants.values()
    }

    /// Return custom variant contracts in deterministic order.
    pub fn variant_contracts(&self) -> impl Iterator<Item = &StyleVariantDefinition> {
        self.variants()
    }

    /// Resolve one custom variant's canonical predicate metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the variant or its catalog contract is invalid.
    pub fn variant_contract(
        &self,
        catalog: &StyleCatalog,
        name: &str,
    ) -> Result<Option<StyleExtensionVariantContract>, StyleExtensionError> {
        self.validate_against(catalog)?;
        if !self.variants.contains_key(name) {
            return Ok(None);
        }
        Ok(Some(self.build_variant_contract(catalog, name, &mut Vec::new())?))
    }

    /// Return the number of custom utilities.
    #[must_use]
    pub fn utility_count(&self) -> usize {
        self.utilities.len()
    }

    /// Return the number of custom variants.
    #[must_use]
    pub fn variant_count(&self) -> usize {
        self.variants.len()
    }
}

impl StyleExtensionRegistry {
    /// Return a deterministic versioned identity for these declarations.
    pub fn identity(&self) -> StyleExtensionIdentity {
        StyleExtensionIdentity::new(self.revision, stable_digest(&self.canonical_bytes_unchecked()))
            .unwrap_or_else(StyleExtensionIdentity::empty)
    }

    /// Encode the declarations in a deterministic bounded binary form.
    ///
    /// # Errors
    ///
    /// Returns an error when validation or the aggregate byte bound fails.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, StyleExtensionError> {
        self.validate()?;
        if self.encoded_size()? > MAX_STYLE_EXTENSION_BYTES {
            return Err(StyleExtensionError::limit(
                "style extension payload exceeds its byte limit",
            ));
        }
        Ok(self.canonical_bytes_unchecked())
    }

    /// Decode and validate a canonical extension payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the payload is malformed, non-canonical, or
    /// outside the supported revision and size bounds.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StyleExtensionError> {
        if bytes.len() > MAX_STYLE_EXTENSION_BYTES {
            return Err(StyleExtensionError::limit(
                "style extension payload exceeds its byte limit",
            ));
        }
        let mut reader = Reader::new(bytes);
        if reader.take(4)? != STYLE_EXTENSION_MAGIC {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension magic is invalid",
            ));
        }
        let revision = Revision::new(reader.u16()?, reader.u16()?);
        CURRENT_STYLE_EXTENSION_REVISION.require_compatible(revision).map_err(|error| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                format!("style extension revision is incompatible: {error}"),
            )
        })?;
        let namespace = reader.string(MAX_STYLE_EXTENSION_NAMESPACE_BYTES)?;
        let utility_count = reader.count(MAX_STYLE_EXTENSION_UTILITIES)?;
        let mut registry = Self::new(namespace, revision)?;
        for _ in 0..utility_count {
            let name = reader.string(MAX_STYLE_EXTENSION_NAME_BYTES)?;
            let property = reader.property()?;
            let value = reader.optional_string(MAX_STYLE_EXTENSION_VALUE_BYTES)?;
            let expansion = reader.optional_string(MAX_STYLE_EXTENSION_EXPANSION_BYTES)?;
            let count = reader.count(MAX_STYLE_EXTENSION_VALUES)?;
            let mut values = Vec::with_capacity(count);
            for _ in 0..count {
                values.push(reader.string(MAX_STYLE_EXTENSION_VALUE_BYTES)?);
            }
            registry.register_utility(StyleUtilityDefinition {
                name,
                property,
                value,
                expansion,
                values,
            })?;
        }
        let variant_count = reader.count(MAX_STYLE_EXTENSION_VARIANTS)?;
        for _ in 0..variant_count {
            let name = reader.string(MAX_STYLE_EXTENSION_NAME_BYTES)?;
            let source = match reader.u8()? {
                0 => StyleVariantSource::Catalog(reader.string(MAX_STYLE_EXTENSION_NAME_BYTES)?),
                1 => StyleVariantSource::Context {
                    property: StylePropertyId::new(reader.u32()?).map_err(|error| {
                        StyleExtensionError::invalid(
                            StyleExtensionErrorKind::InvalidEncoding,
                            error.to_string(),
                        )
                    })?,
                    value: reader.style_value(revision)?,
                },
                2 => StyleVariantSource::Capability(capability_from_tag(reader.u8()?).ok_or_else(
                    || {
                        StyleExtensionError::invalid(
                            StyleExtensionErrorKind::InvalidEncoding,
                            "unknown style extension capability tag",
                        )
                    },
                )?),
                3 => StyleVariantSource::Selector(reader.string(MAX_STYLE_EXTENSION_VALUE_BYTES)?),
                _ => {
                    return Err(StyleExtensionError::invalid(
                        StyleExtensionErrorKind::InvalidEncoding,
                        "unknown style extension variant source tag",
                    ));
                }
            };
            registry.register_variant(StyleVariantDefinition { name, source })?;
        }
        if !reader.is_empty() {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension payload has trailing bytes",
            ));
        }
        let canonical = registry.canonical_bytes()?;
        if canonical != bytes {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension payload is not canonical",
            ));
        }
        Ok(registry)
    }
}
