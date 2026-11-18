use std::collections::BTreeMap;

use sytui_protocol::Revision;

use crate::{
    StyleCapabilityRequirement, StyleCatalogDependency, StyleContextGeneration,
    StyleContextUnknownPolicy, StylePropertyId, StyleValue,
};

use super::validation::{validate_context_value, validate_name, validate_selector, validate_text};

/// Magic bytes at the beginning of a canonical style-extension payload.
pub const STYLE_EXTENSION_MAGIC: [u8; 4] = *b"SYEX";
/// Stable contract identity for declarative style extensions.
pub const STYLE_EXTENSION_CONTRACT_ID: &str = "sytui.style-extensions";
/// Compatibility spelling for callers using the plural contract name.
pub const STYLE_EXTENSIONS_CONTRACT_ID: &str = STYLE_EXTENSION_CONTRACT_ID;
/// Revision currently consumed by the engine.
pub const CURRENT_STYLE_EXTENSION_REVISION: Revision = Revision::new(0, 3);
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
#[non_exhaustive]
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
    pub(super) kind: StyleExtensionErrorKind,
    pub(super) message: String,
}

impl StyleExtensionError {
    pub(super) fn new(kind: StyleExtensionErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleExtensionErrorKind::LimitExceeded, message)
    }

    pub(super) fn invalid(kind: StyleExtensionErrorKind, message: impl Into<String>) -> Self {
        Self::new(kind, message)
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleExtensionErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for StyleExtensionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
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
    pub(super) name: String,
    pub(super) property: Option<StyleExtensionProperty>,
    pub(super) value: Option<String>,
    pub(super) expansion: Option<String>,
    pub(super) values: Vec<String>,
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
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Alias for [`Self::name`].
    #[must_use]
    pub fn utility(&self) -> &str {
        self.name()
    }

    /// Return the property reference, if this is a direct property utility.
    #[must_use]
    pub fn property(&self) -> Option<&StyleExtensionProperty> {
        self.property.as_ref()
    }

    /// Return the fixed source value, when present.
    #[must_use]
    pub fn value(&self) -> Option<&str> {
        self.value.as_deref()
    }

    /// Return the alias expansion, when present.
    #[must_use]
    pub fn expansion(&self) -> Option<&str> {
        self.expansion.as_deref()
    }

    /// Return the accepted dynamic vocabulary in canonical order after
    /// registration.
    #[must_use]
    pub fn values(&self) -> &[String] {
        &self.values
    }

    /// # Errors
    ///
    /// Returns [`StyleExtensionError`] when the input or the current state is rejected.
    pub fn validate(&self) -> Result<(), StyleExtensionError> {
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
    pub(super) name: String,
    pub(super) source: StyleVariantSource,
}

/// Compatibility spelling for callers that use "extension" terminology.
pub type StyleVariantExtension = StyleVariantDefinition;
/// Compatibility spelling for extension variant definitions.
pub type StyleExtensionVariant = StyleVariantDefinition;

/// Resolved custom variant metadata with the same admission fields as the
/// canonical [`crate::StyleVariantContract`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleExtensionVariantContract {
    pub(super) prefix: String,
    pub(super) property: Option<String>,
    pub(super) dependency: StyleCatalogDependency,
    pub(super) required_capability: StyleCapabilityRequirement,
    pub(super) unknown_policy: StyleContextUnknownPolicy,
    pub(super) generation: StyleContextGeneration,
    pub(super) source: StyleVariantSource,
}

impl StyleExtensionVariantContract {
    /// Return the custom prefix.
    #[must_use]
    pub fn prefix(&self) -> &str {
        &self.prefix
    }

    /// Return the context property, when this predicate has one.
    #[must_use]
    pub fn property(&self) -> Option<&str> {
        self.property.as_deref()
    }

    /// Return the runtime dependency.
    #[must_use]
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the inherited capability requirement.
    #[must_use]
    pub const fn required_capability(&self) -> StyleCapabilityRequirement {
        self.required_capability
    }

    /// Return whether this predicate requires an exact interactive tier.
    #[must_use]
    pub const fn requires_exact_tier(&self) -> bool {
        matches!(self.required_capability, StyleCapabilityRequirement::InteractiveGraphics)
    }

    /// Return the fail-closed unknown policy.
    #[must_use]
    pub const fn unknown_policy(&self) -> StyleContextUnknownPolicy {
        self.unknown_policy
    }

    /// Return the invalidating runtime generation.
    #[must_use]
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    /// All registered custom predicates are supported declarations.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        true
    }

    /// Return the declarative source retained by this contract.
    #[must_use]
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
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Alias for [`Self::name`].
    #[must_use]
    pub fn prefix(&self) -> &str {
        self.name()
    }

    /// Return the declarative predicate source.
    #[must_use]
    pub fn source(&self) -> &StyleVariantSource {
        &self.source
    }

    /// # Errors
    ///
    /// Returns [`StyleExtensionError`] when the input or the current state is rejected.
    pub fn validate(&self) -> Result<(), StyleExtensionError> {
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
    #[must_use]
    pub const fn new(revision: Revision, digest: u64) -> Option<Self> {
        if digest == 0 { None } else { Some(Self { revision, digest }) }
    }

    /// Return the empty identity used by the canonical catalog.
    #[must_use]
    pub const fn empty() -> Self {
        Self { revision: Revision::new(0, 0), digest: 0 }
    }

    /// Return whether this identity carries extension declarations.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.digest == 0
    }

    /// Return the extension contract revision.
    #[must_use]
    pub const fn revision(self) -> Revision {
        self.revision
    }

    /// Return the canonical extension digest.
    #[must_use]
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
    pub(super) namespace: String,
    pub(super) revision: Revision,
    pub(super) utilities: BTreeMap<String, StyleUtilityDefinition>,
    pub(super) variants: BTreeMap<String, StyleVariantDefinition>,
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

pub(super) fn string_size(value: &str) -> usize {
    4_usize.saturating_add(value.len())
}

pub(super) fn optional_string_size(value: Option<&str>) -> usize {
    1_usize.saturating_add(value.map_or(0, string_size))
}

pub(super) fn property_size(property: Option<&StyleExtensionProperty>) -> usize {
    match property {
        Some(StyleExtensionProperty::Id(_)) => 1 + 4,
        Some(StyleExtensionProperty::Name(name)) => 1 + string_size(name),
        None => 1,
    }
}

pub(super) fn source_size(source: &StyleVariantSource) -> usize {
    match source {
        StyleVariantSource::Catalog(prefix) => 1 + string_size(prefix),
        StyleVariantSource::Context { value, .. } => 1 + 4 + style_value_size(value),
        StyleVariantSource::Capability(_) => 1 + 1,
        StyleVariantSource::Selector(selector) => 1 + string_size(selector),
    }
}

pub(super) fn style_value_size(value: &StyleValue) -> usize {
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
        StyleValue::SemanticColor(
            crate::StyleSemanticColor::Ansi16(_) | crate::StyleSemanticColor::Ansi256(_),
        ) => 1 + 1 + 1,
        StyleValue::Text(value) | StyleValue::Enum(value) => 1 + string_size(value),
        StyleValue::Bytes(value) => 1 + 4 + value.len(),
        StyleValue::Gradient(value) => {
            1 + crate::style_registry::rich_codec::gradient_size(value.as_ref())
        }
        StyleValue::Shadow(value) => {
            1 + crate::style_registry::rich_codec::shadow_size(value.as_ref())
        }
    }
}

pub(super) fn layout_length_size(value: crate::LayoutLength) -> usize {
    match value {
        crate::LayoutLength::Fixed(_) | crate::LayoutLength::Percent(_) => 1 + 4,
        crate::LayoutLength::Auto => 1,
        crate::LayoutLength::Flex { .. } => 1 + 4 + 4,
    }
}
