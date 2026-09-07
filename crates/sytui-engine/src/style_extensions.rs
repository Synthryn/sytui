//! Bounded, declarative extensions for the style utility grammar.
//!
//! Extensions only describe data.  Utilities either point at an admitted
//! registry property or expand to other utility tokens, and variants point at
//! an existing catalog predicate (or a bounded context/selector record).
//! There is deliberately no callback, executable expression, or terminal
//! output hook in this module.

use std::collections::BTreeMap;

use sytui_protocol::Revision;

use crate::{
    STYLE_CORE_NAMESPACE, STYLE_UTILITY_INVENTORY, STYLE_VARIANT_INVENTORY,
    StyleCapabilityRequirement, StyleCatalog, StyleCatalogAccess, StyleCatalogDependency,
    StyleContextGeneration, StyleContextUnknownPolicy, StylePropertyId, StyleValue,
};

/// Magic bytes at the beginning of a canonical style-extension payload.
pub const STYLE_EXTENSION_MAGIC: [u8; 4] = *b"SYEX";
/// Stable contract identity for declarative style extensions.
pub const STYLE_EXTENSION_CONTRACT_ID: &str = "sytui.style-extensions";
/// Compatibility spelling for callers using the plural contract name.
pub const STYLE_EXTENSIONS_CONTRACT_ID: &str = STYLE_EXTENSION_CONTRACT_ID;
/// Revision currently consumed by the engine.
pub const CURRENT_STYLE_EXTENSION_REVISION: Revision = Revision::new(0, 1);
/// Compatibility spelling for callers using the plural revision name.
pub const CURRENT_STYLE_EXTENSIONS_REVISION: Revision = CURRENT_STYLE_EXTENSION_REVISION;

/// Maximum UTF-8 bytes in the extension namespace.
pub const MAX_STYLE_EXTENSION_NAMESPACE_BYTES: usize = 64;
/// Maximum UTF-8 bytes in one utility or variant name/pattern.
pub const MAX_STYLE_EXTENSION_NAME_BYTES: usize = 128;
/// Maximum UTF-8 bytes in one declarative value or selector.
pub const MAX_STYLE_EXTENSION_VALUE_BYTES: usize = 4_096;
/// Maximum UTF-8 bytes in one utility expansion.
pub const MAX_STYLE_EXTENSION_EXPANSION_BYTES: usize = crate::MAX_CLASS_NAME_LENGTH;
/// Maximum accepted values in one custom utility vocabulary.
pub const MAX_STYLE_EXTENSION_VALUES: usize = crate::MAX_STYLE_ENUM_VALUES;
/// Maximum registered custom utilities.
pub const MAX_STYLE_EXTENSION_UTILITIES: usize = 128;
/// Maximum registered custom variants.
pub const MAX_STYLE_EXTENSION_VARIANTS: usize = 64;
/// Maximum recursive alias/variant resolution depth.
pub const MAX_STYLE_EXTENSION_RECURSION: usize = 32;
/// Maximum selector nesting depth.
pub const MAX_STYLE_EXTENSION_SELECTOR_DEPTH: usize = 8;
/// Maximum aggregate canonical extension bytes.
pub const MAX_STYLE_EXTENSION_BYTES: usize = 512 * 1_024;

/// Stable classification for declarative extension admission failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleExtensionErrorKind {
    /// The namespace or identity is malformed.
    InvalidIdentity,
    /// The extension revision cannot be consumed.
    IncompatibleRevision,
    /// A utility name is registered more than once.
    DuplicateUtility,
    /// A variant name is registered more than once.
    DuplicateVariant,
    /// A declaration conflicts with the canonical vocabulary or another
    /// declaration.
    ConflictingDefinition,
    /// A referenced registry property is unknown.
    UnknownProperty,
    /// A referenced registry property is explicitly unsupported.
    UnsupportedProperty,
    /// A referenced registry property is runtime context-only.
    ContextOnlyProperty,
    /// A utility declaration is malformed.
    InvalidUtility,
    /// A variant declaration is malformed.
    InvalidVariant,
    /// A selector is outside the bounded selector grammar.
    InvalidSelector,
    /// A declarative value is outside its schema.
    InvalidValue,
    /// A custom alias or predicate graph is cyclic.
    Cycle,
    /// A collection or encoded payload exceeds a hard bound.
    LimitExceeded,
    /// A canonical payload cannot be decoded.
    InvalidEncoding,
    /// A registry cannot be used with the supplied catalog.
    CatalogMismatch,
}

/// Error returned when an extension declaration cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleExtensionError {
    kind: StyleExtensionErrorKind,
    message: String,
}

impl StyleExtensionError {
    fn new(kind: StyleExtensionErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleExtensionErrorKind::LimitExceeded, message)
    }

    fn invalid(kind: StyleExtensionErrorKind, message: impl Into<String>) -> Self {
        Self::new(kind, message)
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleExtensionErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for StyleExtensionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleExtensionError {}

/// A registry property referenced by an extension utility.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleExtensionProperty {
    /// Resolve by the stable registry identifier.
    Id(StylePropertyId),
    /// Resolve by canonical property name.  Core names use the core
    /// namespace; extension names use the registry namespace.
    Name(String),
}

impl From<StylePropertyId> for StyleExtensionProperty {
    fn from(value: StylePropertyId) -> Self {
        Self::Id(value)
    }
}

impl From<&str> for StyleExtensionProperty {
    fn from(value: &str) -> Self {
        Self::Name(value.to_owned())
    }
}

impl From<String> for StyleExtensionProperty {
    fn from(value: String) -> Self {
        Self::Name(value)
    }
}

/// A declarative utility definition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleUtilityDefinition {
    name: String,
    property: Option<StyleExtensionProperty>,
    value: Option<String>,
    expansion: Option<String>,
    values: Vec<String>,
}

/// Compatibility spelling for callers that use "extension" terminology.
pub type StyleUtilityExtension = StyleUtilityDefinition;
/// Compatibility spelling for extension utility definitions.
pub type StyleExtensionUtility = StyleUtilityDefinition;
/// Compatibility spelling for the utility contract surface.
pub type StyleExtensionUtilityContract = StyleUtilityDefinition;

impl StyleUtilityDefinition {
    /// Construct a utility mapping to a registry property.
    pub fn new<P>(name: impl Into<String>, property: P) -> Self
    where
        P: Into<StyleExtensionProperty>,
    {
        Self {
            name: name.into(),
            property: Some(property.into()),
            value: None,
            expansion: None,
            values: Vec::new(),
        }
    }

    /// Construct a utility that expands to an existing utility list.
    pub fn alias(name: impl Into<String>, expansion: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            property: None,
            value: None,
            expansion: Some(expansion.into()),
            values: Vec::new(),
        }
    }

    /// Construct a property utility with a fixed typed source value.
    pub fn with_fixed_value<P>(
        name: impl Into<String>,
        property: P,
        value: impl Into<String>,
    ) -> Self
    where
        P: Into<StyleExtensionProperty>,
    {
        Self::new(name, property).with_value(value)
    }

    /// Construct a dynamic name/pattern mapping to a registry property.
    pub fn pattern<P>(name: impl Into<String>, property: P) -> Self
    where
        P: Into<StyleExtensionProperty>,
    {
        Self::new(name, property)
    }

    /// Attach a fixed value to a property utility.
    #[must_use]
    pub fn with_value(mut self, value: impl Into<String>) -> Self {
        self.value = Some(value.into());
        self
    }

    /// Attach a bounded alias expansion.  A property and an expansion cannot
    /// be combined; registration reports that conflict explicitly.
    #[must_use]
    pub fn with_expansion(mut self, expansion: impl Into<String>) -> Self {
        self.expansion = Some(expansion.into());
        self
    }

    /// Restrict a dynamic utility to a sorted vocabulary.
    #[must_use]
    pub fn with_values<I, S>(mut self, values: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.values = values.into_iter().map(Into::into).collect();
        self
    }

    /// Return the utility name or pattern.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Alias for [`Self::name`].
    pub fn utility(&self) -> &str {
        self.name()
    }

    /// Return the property reference, if this is a direct property utility.
    pub fn property(&self) -> Option<&StyleExtensionProperty> {
        self.property.as_ref()
    }

    /// Return the fixed source value, when present.
    pub fn value(&self) -> Option<&str> {
        self.value.as_deref()
    }

    /// Return the alias expansion, when present.
    pub fn expansion(&self) -> Option<&str> {
        self.expansion.as_deref()
    }

    /// Return the accepted dynamic vocabulary in canonical order after
    /// registration.
    pub fn values(&self) -> &[String] {
        &self.values
    }

    fn validate(&self) -> Result<(), StyleExtensionError> {
        validate_name(&self.name, StyleExtensionErrorKind::InvalidUtility)?;
        if self.property.is_none() && self.expansion.is_none() {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidUtility,
                "custom utility must declare a property or alias expansion",
            ));
        }
        if self.property.is_none() && self.value.is_some() {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::ConflictingDefinition,
                "custom utility aliases cannot carry a fixed property value",
            ));
        }
        if self.expansion.is_some() && self.property.is_some() {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::ConflictingDefinition,
                "custom utility cannot carry both a property and an alias expansion",
            ));
        }
        if self.name.find('<').is_none() && self.property.is_some() && self.value.is_none() {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidUtility,
                "an exact custom utility requires a fixed value; use a <value> pattern for dynamic values",
            ));
        }
        if let Some(value) = &self.value {
            validate_text(value, "custom utility value", MAX_STYLE_EXTENSION_VALUE_BYTES)?;
        }
        if let Some(expansion) = &self.expansion {
            if expansion.len() > MAX_STYLE_EXTENSION_EXPANSION_BYTES {
                return Err(StyleExtensionError::limit(
                    "custom utility expansion exceeds its byte limit",
                ));
            }
            crate::tokenize_utility_list(expansion).map_err(|error| {
                StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidUtility,
                    format!("custom utility expansion is not valid utility source: {error}"),
                )
            })?;
        }
        if self.values.len() > MAX_STYLE_EXTENSION_VALUES {
            return Err(StyleExtensionError::limit(
                "custom utility vocabulary exceeds its entry limit",
            ));
        }
        for value in &self.values {
            validate_text(
                value,
                "custom utility vocabulary value",
                MAX_STYLE_EXTENSION_VALUE_BYTES,
            )?;
        }
        if self.values.windows(2).any(|pair| pair[0] >= pair[1]) {
            return Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidUtility,
                "custom utility vocabulary must be sorted and unique",
            ));
        }
        Ok(())
    }
}

/// A source for a custom variant predicate.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleVariantSource {
    /// Inherit the complete capability/fallback contract of a catalog or
    /// another custom variant.
    Catalog(String),
    /// Compare a context-only registry property with a typed value.  Runtime
    /// evaluation is intentionally left to the owning predicate subsystem.
    Context { property: StylePropertyId, value: StyleValue },
    /// Require a known capability without executing extension code.
    Capability(StyleCapabilityRequirement),
    /// A bounded selector expression retained as declaration data only.
    Selector(String),
}

impl From<&str> for StyleVariantSource {
    fn from(value: &str) -> Self {
        Self::Catalog(value.to_owned())
    }
}

impl From<String> for StyleVariantSource {
    fn from(value: String) -> Self {
        Self::Catalog(value)
    }
}

/// Declarative custom variant definition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleVariantDefinition {
    name: String,
    source: StyleVariantSource,
}

/// Compatibility spelling for callers that use "extension" terminology.
pub type StyleVariantExtension = StyleVariantDefinition;
/// Compatibility spelling for extension variant definitions.
pub type StyleExtensionVariant = StyleVariantDefinition;

/// Resolved custom variant metadata with the same admission fields as the
/// canonical [`crate::StyleVariantContract`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleExtensionVariantContract {
    prefix: String,
    property: Option<String>,
    dependency: StyleCatalogDependency,
    required_capability: StyleCapabilityRequirement,
    unknown_policy: StyleContextUnknownPolicy,
    generation: StyleContextGeneration,
    source: StyleVariantSource,
}

impl StyleExtensionVariantContract {
    /// Return the custom prefix.
    pub fn prefix(&self) -> &str {
        &self.prefix
    }

    /// Return the context property, when this predicate has one.
    pub fn property(&self) -> Option<&str> {
        self.property.as_deref()
    }

    /// Return the runtime dependency.
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the inherited capability requirement.
    pub const fn required_capability(&self) -> StyleCapabilityRequirement {
        self.required_capability
    }

    /// Return whether this predicate requires an exact interactive tier.
    pub const fn requires_exact_tier(&self) -> bool {
        matches!(self.required_capability, StyleCapabilityRequirement::InteractiveGraphics)
    }

    /// Return the fail-closed unknown policy.
    pub const fn unknown_policy(&self) -> StyleContextUnknownPolicy {
        self.unknown_policy
    }

    /// Return the invalidating runtime generation.
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    /// All registered custom predicates are supported declarations.
    pub const fn is_supported(&self) -> bool {
        true
    }

    /// Return the declarative source retained by this contract.
    pub fn source(&self) -> &StyleVariantSource {
        &self.source
    }
}

/// One registration accepted by [`StyleExtensionRegistry::register`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleExtensionDefinition {
    /// A utility registration.
    Utility(StyleUtilityDefinition),
    /// A variant registration.
    Variant(StyleVariantDefinition),
}

impl From<StyleUtilityDefinition> for StyleExtensionDefinition {
    fn from(value: StyleUtilityDefinition) -> Self {
        Self::Utility(value)
    }
}

impl From<StyleVariantDefinition> for StyleExtensionDefinition {
    fn from(value: StyleVariantDefinition) -> Self {
        Self::Variant(value)
    }
}

impl StyleVariantDefinition {
    /// Construct a variant from an accepted predicate source.
    pub fn new<S>(name: impl Into<String>, source: S) -> Self
    where
        S: Into<StyleVariantSource>,
    {
        Self { name: name.into(), source: source.into() }
    }

    /// Construct a variant aliasing a catalog/custom variant prefix.
    pub fn alias(name: impl Into<String>, prefix: impl Into<String>) -> Self {
        Self::new(name, StyleVariantSource::Catalog(prefix.into()))
    }

    /// Construct a context-property predicate.
    pub fn context(name: impl Into<String>, property: StylePropertyId, value: StyleValue) -> Self {
        Self::new(name, StyleVariantSource::Context { property, value })
    }

    /// Construct a capability-gated predicate.
    pub fn capability(name: impl Into<String>, capability: StyleCapabilityRequirement) -> Self {
        Self::new(name, StyleVariantSource::Capability(capability))
    }

    /// Construct a bounded declaration-only selector predicate.
    pub fn selector(name: impl Into<String>, selector: impl Into<String>) -> Self {
        Self::new(name, StyleVariantSource::Selector(selector.into()))
    }

    /// Return the custom prefix.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Alias for [`Self::name`].
    pub fn prefix(&self) -> &str {
        self.name()
    }

    /// Return the declarative predicate source.
    pub fn source(&self) -> &StyleVariantSource {
        &self.source
    }

    fn validate(&self) -> Result<(), StyleExtensionError> {
        validate_name(&self.name, StyleExtensionErrorKind::InvalidVariant)?;
        match &self.source {
            StyleVariantSource::Catalog(prefix) => {
                validate_name(prefix, StyleExtensionErrorKind::InvalidVariant)?;
            }
            StyleVariantSource::Context { value, .. } => validate_context_value(value)?,
            StyleVariantSource::Capability(_) => {}
            StyleVariantSource::Selector(selector) => validate_selector(selector)?,
        }
        Ok(())
    }
}

/// Stable identity of one validated extension set.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleExtensionIdentity {
    revision: Revision,
    digest: u64,
}

impl Default for StyleExtensionIdentity {
    fn default() -> Self {
        Self::empty()
    }
}

impl StyleExtensionIdentity {
    /// Construct a non-empty identity from a revision and digest.
    pub const fn new(revision: Revision, digest: u64) -> Option<Self> {
        if digest == 0 { None } else { Some(Self { revision, digest }) }
    }

    /// Return the empty identity used by the canonical catalog.
    pub const fn empty() -> Self {
        Self { revision: Revision::new(0, 0), digest: 0 }
    }

    /// Return whether this identity carries extension declarations.
    pub const fn is_empty(self) -> bool {
        self.digest == 0
    }

    /// Return the extension contract revision.
    pub const fn revision(self) -> Revision {
        self.revision
    }

    /// Return the canonical extension digest.
    pub const fn digest(self) -> u64 {
        self.digest
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ResolvedStyleUtility {
    pub(crate) property: Option<StylePropertyId>,
    pub(crate) value: Option<String>,
    pub(crate) expansion: Option<String>,
}

/// Bounded registry of Rust-owned declarative style extensions.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleExtensionRegistry {
    namespace: String,
    revision: Revision,
    utilities: BTreeMap<String, StyleUtilityDefinition>,
    variants: BTreeMap<String, StyleVariantDefinition>,
}

impl Default for StyleExtensionRegistry {
    fn default() -> Self {
        Self {
            namespace: String::from("sytui.extensions"),
            revision: CURRENT_STYLE_EXTENSION_REVISION,
            utilities: BTreeMap::new(),
            variants: BTreeMap::new(),
        }
    }
}

impl StyleExtensionRegistry {
    /// Construct an empty registry with the default extension namespace.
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
    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Return the consumed contract revision.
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
    pub fn utility(&self, name: &str) -> Option<&StyleUtilityDefinition> {
        self.utilities.get(name)
    }

    /// Return a registered custom variant.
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
    pub fn utility_count(&self) -> usize {
        self.utilities.len()
    }

    /// Return the number of custom variants.
    pub fn variant_count(&self) -> usize {
        self.variants.len()
    }

    /// Validate declarations and their alias graph without a catalog.
    ///
    /// # Errors
    ///
    /// Returns an error when a declaration, graph, or aggregate bound is
    /// invalid.
    pub fn validate(&self) -> Result<(), StyleExtensionError> {
        validate_namespace(&self.namespace)?;
        CURRENT_STYLE_EXTENSION_REVISION.require_compatible(self.revision).map_err(|error| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                format!("style extension revision is incompatible: {error}"),
            )
        })?;
        if self.utilities.len() > MAX_STYLE_EXTENSION_UTILITIES {
            return Err(StyleExtensionError::limit(
                "custom utility registry exceeds its entry limit",
            ));
        }
        if self.variants.len() > MAX_STYLE_EXTENSION_VARIANTS {
            return Err(StyleExtensionError::limit(
                "custom variant registry exceeds its entry limit",
            ));
        }
        for definition in self.utilities.values() {
            definition.validate()?;
        }
        for definition in self.variants.values() {
            definition.validate()?;
        }
        self.validate_alias_cycles()?;
        self.validate_variant_cycles()?;
        if self.encoded_size()? > MAX_STYLE_EXTENSION_BYTES {
            return Err(StyleExtensionError::limit(
                "style extension payload exceeds its byte limit",
            ));
        }
        Ok(())
    }

    /// Validate all property references and inherited predicate contracts
    /// against one catalog.
    ///
    /// # Errors
    ///
    /// Returns an error when a property or predicate is not admitted by the
    /// catalog.
    pub fn validate_against(&self, catalog: &StyleCatalog) -> Result<(), StyleExtensionError> {
        self.validate()?;
        for definition in self.utilities.values() {
            if let Some(property) = &definition.property {
                let entry = self.resolve_property(catalog, property)?;
                validate_authorable_entry(entry)?;
            }
        }
        for name in self.variants.keys() {
            self.resolve_variant(catalog, name, &mut Vec::new())?;
        }
        Ok(())
    }

    /// Alias emphasizing the catalog admission boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when a property or predicate is not admitted by the
    /// catalog.
    pub fn validate_catalog(&self, catalog: &StyleCatalog) -> Result<(), StyleExtensionError> {
        self.validate_against(catalog)
    }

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
                    value: reader.style_value()?,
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

    fn build_variant_contract(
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
                    let contract = STYLE_VARIANT_INVENTORY
                        .iter()
                        .copied()
                        .find(|contract| {
                            contract.is_supported()
                                && (contract.prefix() == prefix
                                    || variant_pattern_matches(contract.prefix(), prefix))
                        })
                        .ok_or_else(|| {
                            StyleExtensionError::new(
                                StyleExtensionErrorKind::InvalidVariant,
                                format!("custom variant source {prefix:?} is not admitted"),
                            )
                        })?;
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

    fn resolve_property<'a>(
        &self,
        catalog: &'a StyleCatalog,
        property: &StyleExtensionProperty,
    ) -> Result<&'a crate::StyleCatalogEntry, StyleExtensionError> {
        let entry = match property {
            StyleExtensionProperty::Id(id) => catalog.get(*id),
            StyleExtensionProperty::Name(name) => catalog
                .get_by_name(STYLE_CORE_NAMESPACE, name)
                .or_else(|| catalog.get_by_name(&self.namespace, name)),
        }
        .ok_or_else(|| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::UnknownProperty,
                "custom utility property is absent from the style catalog",
            )
        })?;
        if entry.id().is_extension() && entry.namespace() != self.namespace {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::CatalogMismatch,
                "custom utility property belongs to a different extension namespace",
            ));
        }
        Ok(entry)
    }

    fn resolve_variant(
        &self,
        catalog: &StyleCatalog,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<(), StyleExtensionError> {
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
                if let Some(custom) = self.variants.get(prefix) {
                    let _ = custom;
                    self.resolve_variant(catalog, prefix, stack)
                } else {
                    let contract = STYLE_VARIANT_INVENTORY
                        .iter()
                        .copied()
                        .find(|contract| {
                            contract.is_supported()
                                && (contract.prefix() == prefix
                                    || variant_pattern_matches(contract.prefix(), prefix))
                        })
                        .ok_or_else(|| {
                            StyleExtensionError::new(
                                StyleExtensionErrorKind::InvalidVariant,
                                format!("custom variant source {prefix:?} is not admitted"),
                            )
                        })?;
                    let _ = contract;
                    Ok(())
                }
            }
            StyleVariantSource::Context { property, value } => {
                let entry = catalog.get(*property).ok_or_else(|| {
                    StyleExtensionError::new(
                        StyleExtensionErrorKind::UnknownProperty,
                        "custom variant context property is absent from the catalog",
                    )
                })?;
                if property.is_extension() && entry.namespace() != self.namespace {
                    return Err(StyleExtensionError::new(
                        StyleExtensionErrorKind::CatalogMismatch,
                        "custom variant context property belongs to a different extension namespace",
                    ));
                }
                if !entry.is_context_only() {
                    return Err(StyleExtensionError::new(
                        StyleExtensionErrorKind::ContextOnlyProperty,
                        "custom variant predicates must target context-only properties",
                    ));
                }
                entry.validate_value(value).map_err(|error| {
                    StyleExtensionError::new(
                        StyleExtensionErrorKind::InvalidValue,
                        error.to_string(),
                    )
                })?;
                let _ = name;
                let _ = entry;
                Ok(())
            }
            StyleVariantSource::Capability(_) | StyleVariantSource::Selector(_) => Ok(()),
        };
        stack.pop();
        result
    }

    fn validate_alias_cycles(&self) -> Result<(), StyleExtensionError> {
        for name in self.utilities.keys() {
            let mut stack = Vec::new();
            self.visit_utility_alias(name, &mut stack)?;
        }
        Ok(())
    }

    fn visit_utility_alias(
        &self,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<(), StyleExtensionError> {
        if stack.len() >= MAX_STYLE_EXTENSION_RECURSION || stack.iter().any(|item| item == name) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::Cycle,
                format!("custom utility alias graph contains a cycle at {name:?}"),
            ));
        }
        let Some(definition) = self.utilities.get(name) else { return Ok(()) };
        let Some(expansion) = &definition.expansion else { return Ok(()) };
        stack.push(name.to_owned());
        let parsed = crate::tokenize_utility_list(expansion).map_err(|error| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidUtility,
                format!("custom utility expansion is not valid utility source: {error}"),
            )
        })?;
        for token in parsed.iter() {
            let body = token.unescaped_body();
            let Some((target, definition)) =
                self.utilities.iter().find(|(name, _)| utility_match(name, &body).is_some())
            else {
                continue;
            };
            if definition.expansion.is_some() {
                self.visit_utility_alias(target, stack)?;
            }
        }
        stack.pop();
        Ok(())
    }

    fn validate_variant_cycles(&self) -> Result<(), StyleExtensionError> {
        for name in self.variants.keys() {
            let mut stack = Vec::new();
            self.visit_variant_alias(name, &mut stack)?;
        }
        Ok(())
    }

    fn visit_variant_alias(
        &self,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<(), StyleExtensionError> {
        if stack.len() >= MAX_STYLE_EXTENSION_RECURSION || stack.iter().any(|item| item == name) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::Cycle,
                format!("custom variant predicate graph contains a cycle at {name:?}"),
            ));
        }
        let Some(StyleVariantDefinition { source: StyleVariantSource::Catalog(prefix), .. }) =
            self.variants.get(name)
        else {
            return Ok(());
        };
        if self.variants.contains_key(prefix) {
            stack.push(name.to_owned());
            self.visit_variant_alias(prefix, stack)?;
            stack.pop();
        }
        Ok(())
    }

    fn canonical_bytes_unchecked(&self) -> Vec<u8> {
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

    fn encoded_size(&self) -> Result<usize, StyleExtensionError> {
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

fn validate_namespace(namespace: &str) -> Result<(), StyleExtensionError> {
    validate_text(namespace, "style extension namespace", MAX_STYLE_EXTENSION_NAMESPACE_BYTES)
}

fn validate_text(value: &str, label: &str, maximum: usize) -> Result<(), StyleExtensionError> {
    if value.is_empty() || value.len() > maximum {
        return Err(StyleExtensionError::limit(format!("{label} is empty or oversized")));
    }
    if value.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleExtensionError::invalid(
            StyleExtensionErrorKind::InvalidIdentity,
            format!("{label} contains whitespace or a control character"),
        ));
    }
    Ok(())
}

fn validate_name(name: &str, kind: StyleExtensionErrorKind) -> Result<(), StyleExtensionError> {
    if name.is_empty() || name.len() > MAX_STYLE_EXTENSION_NAME_BYTES {
        return Err(StyleExtensionError::limit("style extension name exceeds its byte limit"));
    }
    let mut cursor = 0;
    let mut placeholders = 0;
    while cursor < name.len() {
        let byte = name.as_bytes()[cursor];
        if byte == b'<' {
            let Some(end) = name[cursor + 1..].find('>').map(|offset| cursor + 1 + offset) else {
                return Err(StyleExtensionError::invalid(
                    kind,
                    "style extension placeholder is unclosed",
                ));
            };
            if placeholders > 0 || end == cursor + 1 {
                return Err(StyleExtensionError::invalid(
                    kind,
                    "style extension name has an invalid placeholder",
                ));
            }
            let placeholder = &name[cursor + 1..end];
            if !matches!(
                placeholder,
                "length" | "cells" | "percent" | "color" | "number" | "integer" | "value"
            ) {
                return Err(StyleExtensionError::invalid(
                    kind,
                    "style extension placeholder is outside the accepted value kinds",
                ));
            }
            placeholders += 1;
            cursor = end + 1;
            continue;
        }
        if !byte.is_ascii_alphanumeric() && !matches!(byte, b'@' | b'.' | b'_' | b'/' | b'+' | b'-')
        {
            return Err(StyleExtensionError::invalid(
                kind,
                "style extension name contains a forbidden character",
            ));
        }
        cursor += 1;
    }
    if name.contains(':') {
        return Err(StyleExtensionError::invalid(
            kind,
            "style extension names cannot contain the variant separator ':'",
        ));
    }
    Ok(())
}

fn validate_selector(selector: &str) -> Result<(), StyleExtensionError> {
    if selector.is_empty() || selector.len() > MAX_STYLE_EXTENSION_VALUE_BYTES {
        return Err(StyleExtensionError::limit("style extension selector exceeds its byte limit"));
    }
    if !selector.starts_with('&')
        || selector
            .bytes()
            .any(|byte| byte.is_ascii_control() || matches!(byte, b'{' | b'}' | b';' | b'\\'))
    {
        return Err(StyleExtensionError::invalid(
            StyleExtensionErrorKind::InvalidSelector,
            "custom selectors must be bounded, relative, and declaration-only",
        ));
    }
    let mut depth = 0_usize;
    for byte in selector.bytes() {
        match byte {
            b'[' | b'(' => {
                depth = depth.saturating_add(1);
                if depth > MAX_STYLE_EXTENSION_SELECTOR_DEPTH {
                    return Err(StyleExtensionError::limit(
                        "custom selector nesting exceeds its limit",
                    ));
                }
            }
            b']' | b')' => {
                if depth == 0 {
                    return Err(StyleExtensionError::invalid(
                        StyleExtensionErrorKind::InvalidSelector,
                        "custom selector delimiters are unbalanced",
                    ));
                }
                depth -= 1;
            }
            _ => {}
        }
    }
    if depth != 0 {
        return Err(StyleExtensionError::invalid(
            StyleExtensionErrorKind::InvalidSelector,
            "custom selector delimiters are unbalanced",
        ));
    }
    Ok(())
}

fn validate_authorable_entry(entry: &crate::StyleCatalogEntry) -> Result<(), StyleExtensionError> {
    if !entry.is_supported() {
        return Err(StyleExtensionError::new(
            StyleExtensionErrorKind::UnsupportedProperty,
            "custom utility cannot target an unsupported catalog property",
        ));
    }
    if !entry.is_authorable() || entry.access() == StyleCatalogAccess::ContextOnly {
        return Err(StyleExtensionError::new(
            StyleExtensionErrorKind::ContextOnlyProperty,
            "custom utility cannot target a context-only catalog property",
        ));
    }
    Ok(())
}

fn validate_context_value(value: &StyleValue) -> Result<(), StyleExtensionError> {
    match value {
        StyleValue::Text(value) | StyleValue::Enum(value) => {
            if value.is_empty() || value.len() > MAX_STYLE_EXTENSION_VALUE_BYTES {
                return Err(StyleExtensionError::limit(
                    "custom predicate text value is empty or oversized",
                ));
            }
            if value.chars().any(char::is_control) {
                return Err(StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidValue,
                    "custom predicate text value contains a control character",
                ));
            }
            Ok(())
        }
        StyleValue::Bytes(value) if value.len() <= MAX_STYLE_EXTENSION_VALUE_BYTES => Ok(()),
        StyleValue::Bytes(_) => {
            Err(StyleExtensionError::limit("custom predicate byte value exceeds its byte limit"))
        }
        StyleValue::SemanticColor(_) | StyleValue::Length(_) => crate::StyleValueType::length()
            .validate_value(value)
            .or_else(|_| crate::StyleValueType::SemanticColor.validate_value(value))
            .map_err(|error| {
                StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidValue,
                    error.to_string(),
                )
            }),
        StyleValue::Boolean(_)
        | StyleValue::Integer(_)
        | StyleValue::FixedPoint { .. }
        | StyleValue::Fraction { .. }
        | StyleValue::Color(_) => Ok(()),
    }
}

enum UtilityMatch {
    Exact,
    Pattern(String),
}

fn utility_match(pattern: &str, body: &str) -> Option<UtilityMatch> {
    if pattern == body {
        return Some(UtilityMatch::Exact);
    }
    let open = pattern.find('<')?;
    let close = pattern[open..].find('>').map(|offset| open + offset)?;
    let prefix = &pattern[..open];
    let suffix = &pattern[close + 1..];
    let value = body.strip_prefix(prefix)?.strip_suffix(suffix)?;
    if value.is_empty() {
        return None;
    }
    let value = if (value.starts_with('[') && value.ends_with(']'))
        || (value.starts_with('(') && value.ends_with(')'))
    {
        if value.len() < 3 {
            return None;
        }
        &value[1..value.len() - 1]
    } else {
        value
    };
    Some(UtilityMatch::Pattern(value.to_owned()))
}

fn utility_languages_overlap(left: &str, right: &str) -> bool {
    match (utility_pattern_parts(left), utility_pattern_parts(right)) {
        (None, None) => left == right,
        (None, Some(_)) => utility_match(right, left).is_some(),
        (Some(_), None) => utility_match(left, right).is_some(),
        (Some((left_prefix, left_suffix)), Some((right_prefix, right_suffix))) => {
            (left_prefix.starts_with(right_prefix) || right_prefix.starts_with(left_prefix))
                && (left_suffix.ends_with(right_suffix) || right_suffix.ends_with(left_suffix))
        }
    }
}

fn utility_pattern_parts(value: &str) -> Option<(&str, &str)> {
    let open = value.find('<')?;
    let close = value[open..].find('>').map(|offset| open + offset)?;
    Some((&value[..open], &value[close + 1..]))
}

fn variant_pattern_matches(pattern: &str, value: &str) -> bool {
    if pattern == "@<viewport-condition>" && value.starts_with('@') {
        return false;
    }
    let Some(open) = pattern.find('<') else { return pattern == value };
    let Some(close) = pattern[open..].find('>').map(|offset| open + offset) else { return false };
    value.starts_with(&pattern[..open]) && value.ends_with(&pattern[close + 1..])
}

fn is_canonical_utility(name: &str) -> bool {
    STYLE_UTILITY_INVENTORY.iter().any(|contract| {
        contract.utility() == name
            || (contract.utility().contains('<')
                && utility_match(contract.utility(), name).is_some())
    })
}

fn is_canonical_variant(name: &str) -> bool {
    STYLE_VARIANT_INVENTORY.iter().any(|contract| {
        contract.prefix() == name
            || (contract.prefix().contains('<') && variant_pattern_matches(contract.prefix(), name))
    })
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

fn string_size(value: &str) -> usize {
    4_usize.saturating_add(value.len())
}

fn optional_string_size(value: Option<&str>) -> usize {
    1_usize.saturating_add(value.map_or(0, string_size))
}

fn property_size(property: Option<&StyleExtensionProperty>) -> usize {
    match property {
        Some(StyleExtensionProperty::Id(_)) => 1 + 4,
        Some(StyleExtensionProperty::Name(name)) => 1 + string_size(name),
        None => 1,
    }
}

fn source_size(source: &StyleVariantSource) -> usize {
    match source {
        StyleVariantSource::Catalog(prefix) => 1 + string_size(prefix),
        StyleVariantSource::Context { property: _, value } => 1 + 4 + style_value_size(value),
        StyleVariantSource::Capability(_) => 1 + 1,
        StyleVariantSource::Selector(selector) => 1 + string_size(selector),
    }
}

fn style_value_size(value: &StyleValue) -> usize {
    match value {
        StyleValue::Boolean(_)
        | StyleValue::SemanticColor(crate::StyleSemanticColor::TerminalDefault) => 1 + 1,
        StyleValue::Integer(_) => 1 + 8,
        StyleValue::FixedPoint { .. } => 1 + 8 + 1,
        StyleValue::Fraction { .. } => 1 + 8 + 8,
        StyleValue::Length(value) => 1 + layout_length_size(*value),
        StyleValue::Color(_) => 1 + 4,
        StyleValue::SemanticColor(crate::StyleSemanticColor::Token(token)) => {
            1 + 1 + string_size(token)
        }
        StyleValue::Text(value) | StyleValue::Enum(value) => 1 + string_size(value),
        StyleValue::Bytes(value) => 1 + 4 + value.len(),
    }
}

fn layout_length_size(value: crate::LayoutLength) -> usize {
    match value {
        crate::LayoutLength::Fixed(_) | crate::LayoutLength::Percent(_) => 1 + 4,
        crate::LayoutLength::Auto => 1,
        crate::LayoutLength::Flex { .. } => 1 + 4 + 4,
    }
}

fn capability_from_tag(tag: u8) -> Option<StyleCapabilityRequirement> {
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

struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> Reader<'a> {
    const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, cursor: 0 }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], StyleExtensionError> {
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

    fn u8(&mut self) -> Result<u8, StyleExtensionError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, StyleExtensionError> {
        let bytes = self.take(2)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    fn u32(&mut self) -> Result<u32, StyleExtensionError> {
        let bytes = self.take(4)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    fn i64(&mut self) -> Result<i64, StyleExtensionError> {
        let bytes = self.take(8)?;
        Ok(i64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]))
    }

    fn u64(&mut self) -> Result<u64, StyleExtensionError> {
        let bytes = self.take(8)?;
        Ok(u64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]))
    }

    fn string(&mut self, maximum: usize) -> Result<String, StyleExtensionError> {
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

    fn optional_string(&mut self, maximum: usize) -> Result<Option<String>, StyleExtensionError> {
        match self.u8()? {
            0 => Ok(None),
            1 => self.string(maximum).map(Some),
            _ => Err(StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidEncoding,
                "style extension optional string tag is invalid",
            )),
        }
    }

    fn count(&mut self, maximum: usize) -> Result<usize, StyleExtensionError> {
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

    fn property(&mut self) -> Result<Option<StyleExtensionProperty>, StyleExtensionError> {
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

    fn style_value(&mut self) -> Result<StyleValue, StyleExtensionError> {
        match self.u8()? {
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

    fn is_empty(&self) -> bool {
        self.cursor == self.bytes.len()
    }
}

fn stable_digest(bytes: &[u8]) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in bytes {
        hash = (hash ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_is_order_stable_and_alias_cycles_are_rejected() {
        let mut registry = StyleExtensionRegistry::with_namespace("plugin.test").expect("registry");
        registry
            .register_utility(StyleUtilityDefinition::alias("card", "p-1 bg-red"))
            .expect("alias");
        let first = registry.identity();
        let mut reordered =
            StyleExtensionRegistry::with_namespace("plugin.test").expect("registry");
        reordered
            .register_utility(StyleUtilityDefinition::alias("card", "p-1 bg-red"))
            .expect("alias");
        assert_eq!(first, reordered.identity());

        reordered
            .register_utility(StyleUtilityDefinition::alias("other", "card"))
            .expect("second alias");
        assert!(
            reordered
                .register_utility(StyleUtilityDefinition::alias("cycle", "other cycle"))
                .is_err()
        );
    }

    #[test]
    fn selector_and_namespace_bounds_fail_closed() {
        assert!(StyleExtensionRegistry::with_namespace("bad namespace").is_err());
        let selector = StyleVariantDefinition::selector("dark", "body { color: red }");
        assert!(selector.validate().is_err());
    }
}
