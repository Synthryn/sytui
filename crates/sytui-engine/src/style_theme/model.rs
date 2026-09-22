mod inheritance;
mod token_resolution;
mod validation;

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{StylePropertyId, StyleValue};
use validation::{theme_content_hash, validate_identifier, validate_theme_value};

pub use inheritance::resolve_style;
pub use token_resolution::{StyleThemeResolver, resolve_style_token};

/// Namespace used by the flat token spelling accepted by frontend adapters.
pub const STYLE_THEME_DEFAULT_NAMESPACE: &str = "theme";
/// Maximum number of tokens in one theme.
pub const MAX_STYLE_THEME_TOKENS: usize = 512;
/// Maximum number of distinct token namespaces in one theme.
pub const MAX_STYLE_THEME_NAMESPACES: usize = 64;
/// Maximum UTF-8 bytes in one token namespace.
pub const MAX_STYLE_THEME_NAMESPACE_BYTES: usize = 64;
/// Maximum UTF-8 bytes in one token name.
pub const MAX_STYLE_THEME_TOKEN_NAME_BYTES: usize = 128;
/// Maximum UTF-8 bytes in one token text value.
pub const MAX_STYLE_THEME_VALUE_BYTES: usize = 4_096;
/// Maximum bytes in one token byte value.
pub const MAX_STYLE_THEME_BYTES_VALUE: usize = 4_096;
/// Maximum variable hops followed during one resolution.
pub const MAX_STYLE_THEME_REFERENCE_DEPTH: usize = 32;
/// Maximum retained theme changes used for precise invalidation.
pub const MAX_STYLE_THEME_CHANGE_HISTORY: usize = 64;

/// Stable identity for one theme lineage and its current token content.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleThemeIdentity {
    lineage: u64,
    content_revision: u64,
}

impl StyleThemeIdentity {
    pub(crate) const fn from_parts(lineage: u64, content_revision: u64) -> Self {
        Self { lineage, content_revision }
    }

    /// Return the stable lineage identifier.
    pub const fn lineage(self) -> u64 {
        self.lineage
    }

    /// Return the stable hash of the current token content.
    pub const fn content_revision(self) -> u64 {
        self.content_revision
    }
}

/// A validated token namespace.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleTokenNamespace(String);

impl StyleTokenNamespace {
    /// Construct a namespace with the bounded identifier grammar.
    ///
    /// # Errors
    ///
    /// Returns an error when `value` is empty, oversized, or contains
    /// whitespace, controls, or the key separator.
    pub fn new(value: impl Into<String>) -> Result<Self, StyleThemeError> {
        let value = value.into();
        validate_identifier(
            &value,
            MAX_STYLE_THEME_NAMESPACE_BYTES,
            StyleThemeErrorKind::InvalidNamespace,
            "style theme namespace",
        )?;
        Ok(Self(value))
    }

    /// Return the validated namespace spelling.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for StyleTokenNamespace {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// A validated token reference key.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleTokenReference {
    namespace: StyleTokenNamespace,
    name: String,
}

impl StyleTokenReference {
    /// Construct a namespaced token reference.
    ///
    /// # Errors
    ///
    /// Returns an error when either identifier is outside the bounded grammar.
    pub fn new(
        namespace: impl Into<String>,
        name: impl Into<String>,
    ) -> Result<Self, StyleThemeError> {
        let namespace = StyleTokenNamespace::new(namespace)?;
        let name = name.into();
        validate_identifier(
            &name,
            MAX_STYLE_THEME_TOKEN_NAME_BYTES,
            StyleThemeErrorKind::InvalidTokenName,
            "style theme token name",
        )?;
        Ok(Self { namespace, name })
    }

    /// Construct a token in the adapter-neutral flat theme namespace.
    ///
    /// # Errors
    ///
    /// Returns an error when `name` is outside the bounded token-name grammar.
    pub fn named(name: impl Into<String>) -> Result<Self, StyleThemeError> {
        Self::new(STYLE_THEME_DEFAULT_NAMESPACE, name)
    }

    /// Return the token namespace.
    pub fn namespace(&self) -> &str {
        self.namespace.as_str()
    }

    /// Return the token name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return a stable, unambiguous display spelling.
    pub fn qualified_name(&self) -> String {
        format!("{}:{}", self.namespace, self.name)
    }
}

impl fmt::Display for StyleTokenReference {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}:{}", self.namespace, self.name)
    }
}

/// A token value that can be changed independently from consumers.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleTokenValue {
    /// A concrete canonical style value.
    Literal(StyleValue),
    /// A late-bound reference to another token.
    Reference(StyleTokenReference),
}

impl StyleTokenValue {
    /// Construct a literal token value.
    ///
    /// # Errors
    ///
    /// Returns an error when `value` exceeds the bounded theme-value rules.
    pub fn literal(value: StyleValue) -> Result<Self, StyleThemeError> {
        validate_theme_value(&value)?;
        Ok(Self::Literal(value))
    }

    /// Construct a late-bound token reference.
    pub fn reference(reference: StyleTokenReference) -> Self {
        Self::Reference(reference)
    }

    /// Construct a reference from a flat token name.
    ///
    /// # Errors
    ///
    /// Returns an error when `name` is outside the bounded token-name grammar.
    pub fn named_reference(name: impl Into<String>) -> Result<Self, StyleThemeError> {
        Ok(Self::Reference(StyleTokenReference::named(name)?))
    }

    /// Return the literal value, when this token is concrete.
    pub fn literal_value(&self) -> Option<&StyleValue> {
        match self {
            Self::Literal(value) => Some(value),
            Self::Reference(_) => None,
        }
    }

    /// Return the referenced token, when this value is late-bound.
    pub fn reference_value(&self) -> Option<&StyleTokenReference> {
        match self {
            Self::Literal(_) => None,
            Self::Reference(reference) => Some(reference),
        }
    }
}

impl From<StyleValue> for StyleTokenValue {
    fn from(value: StyleValue) -> Self {
        Self::Literal(value)
    }
}

impl From<StyleTokenReference> for StyleTokenValue {
    fn from(reference: StyleTokenReference) -> Self {
        Self::Reference(reference)
    }
}

/// A named token definition used when constructing a theme.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleToken {
    reference: StyleTokenReference,
    value: StyleTokenValue,
}

impl StyleToken {
    /// Construct and validate a namespaced token definition.
    ///
    /// # Errors
    ///
    /// Returns an error when the namespace/name or literal value is invalid.
    pub fn new(
        namespace: impl Into<String>,
        name: impl Into<String>,
        value: impl Into<StyleTokenValue>,
    ) -> Result<Self, StyleThemeError> {
        let reference = StyleTokenReference::new(namespace, name)?;
        let value = value.into();
        if let StyleTokenValue::Literal(value) = &value {
            validate_theme_value(value)?;
        }
        Ok(Self { reference, value })
    }

    /// Construct a token in the flat theme namespace.
    ///
    /// # Errors
    ///
    /// Returns an error when the name or literal value is invalid.
    pub fn named(
        name: impl Into<String>,
        value: impl Into<StyleTokenValue>,
    ) -> Result<Self, StyleThemeError> {
        Self::new(STYLE_THEME_DEFAULT_NAMESPACE, name, value)
    }

    /// Return this token's reference key.
    pub const fn reference(&self) -> &StyleTokenReference {
        &self.reference
    }

    /// Return this token's late-bound or concrete value.
    pub const fn value(&self) -> &StyleTokenValue {
        &self.value
    }
}

/// A theme mutation's monotonic generation and changed keys.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleThemeChange {
    generation: u64,
    changed_tokens: BTreeSet<StyleTokenReference>,
}

impl StyleThemeChange {
    /// Return the generation after this change.
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return changed token keys in deterministic order.
    pub fn changed_tokens(&self) -> &BTreeSet<StyleTokenReference> {
        &self.changed_tokens
    }

    /// Return whether this change affects one dependency set.
    pub fn affects(&self, dependencies: &StyleDependencySet) -> bool {
        dependencies.intersects(&self.changed_tokens)
    }
}

/// A mutable, bounded theme token store.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleTheme {
    tokens: BTreeMap<StyleTokenReference, StyleTokenValue>,
    generation: u64,
    lineage: u64,
    content_revision: u64,
    changes: Vec<StyleThemeChange>,
}

impl StyleTheme {
    /// Construct an empty theme at generation zero.
    pub fn new() -> Self {
        Self::default()
    }

    /// Construct a theme from validated token definitions.
    ///
    /// # Errors
    ///
    /// Returns an error on duplicate keys, invalid values, or a hard bound.
    pub fn from_tokens<I>(tokens: I) -> Result<Self, StyleThemeError>
    where
        I: IntoIterator<Item = StyleToken>,
    {
        let mut theme = Self::new();
        for token in tokens {
            if theme.tokens.contains_key(token.reference()) {
                return Err(StyleThemeError::new(
                    StyleThemeErrorKind::DuplicateToken,
                    format!("style theme token {} is duplicated", token.reference()),
                ));
            }
            theme.insert_token(token)?;
        }
        Ok(theme)
    }

    /// Add one token to a cloned theme.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is invalid, a theme bound is exceeded,
    /// or the generation cannot advance.
    pub fn with_token(mut self, token: StyleToken) -> Result<Self, StyleThemeError> {
        self.insert_token(token)?;
        Ok(self)
    }

    /// Insert or replace one token and advance the theme generation only when
    /// its meaning changes.
    ///
    /// Returns `true` when a new generation was committed.
    ///
    /// # Errors
    ///
    /// Returns an error when the token value or theme bounds are invalid, or
    /// the generation cannot advance.
    pub fn insert_token(&mut self, token: StyleToken) -> Result<bool, StyleThemeError> {
        self.validate_capacity(&token.reference)?;
        if let StyleTokenValue::Literal(value) = &token.value {
            validate_theme_value(value)?;
        }
        let changed = self.tokens.get(token.reference()) != Some(token.value());
        if !changed {
            return Ok(false);
        }
        let reference = token.reference.clone();
        let first_token = self.tokens.is_empty() && self.generation == 0 && self.changes.is_empty();
        self.record_change(reference)?;
        self.tokens.insert(token.reference, token.value);
        self.content_revision = theme_content_hash(&self.tokens);
        if first_token {
            self.lineage = self.content_revision;
        }
        Ok(true)
    }

    /// Insert or replace a token without first constructing a definition.
    ///
    /// # Errors
    ///
    /// Returns an error when the value or theme bounds are invalid, or the
    /// generation cannot advance.
    pub fn set_token(
        &mut self,
        reference: StyleTokenReference,
        value: impl Into<StyleTokenValue>,
    ) -> Result<bool, StyleThemeError> {
        self.insert_token(StyleToken { reference, value: value.into() })
    }

    /// Insert or replace a token in the flat theme namespace.
    ///
    /// # Errors
    ///
    /// Returns an error when the name/value or theme bounds are invalid, or
    /// the generation cannot advance.
    pub fn set_named_token(
        &mut self,
        name: impl Into<String>,
        value: impl Into<StyleTokenValue>,
    ) -> Result<bool, StyleThemeError> {
        self.set_token(StyleTokenReference::named(name)?, value)
    }

    /// Remove one token and advance the theme generation when it existed.
    pub fn remove_token(&mut self, reference: &StyleTokenReference) -> Option<StyleTokenValue> {
        let removed = self.tokens.remove(reference);
        if removed.is_some() {
            // A live theme can only exhaust u64 generations after an
            // impossible number of committed mutations. Keeping removal
            // infallible makes cleanup ergonomic; insertion remains the
            // checked boundary for ordinary callers.
            self.generation = self.generation.saturating_add(1);
            self.content_revision = theme_content_hash(&self.tokens);
            self.record_change_unchecked(reference.clone());
        }
        removed
    }

    /// Return the current theme generation.
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return the stable lineage/content identity of this theme.
    pub const fn identity(&self) -> StyleThemeIdentity {
        StyleThemeIdentity { lineage: self.lineage, content_revision: self.content_revision }
    }

    /// Return the stable lineage identifier of this theme.
    pub const fn lineage(&self) -> u64 {
        self.lineage
    }

    /// Return the stable hash of this theme's current token content.
    pub const fn content_revision(&self) -> u64 {
        self.content_revision
    }

    /// Return tokens in stable key order.
    pub fn tokens(&self) -> &BTreeMap<StyleTokenReference, StyleTokenValue> {
        &self.tokens
    }

    /// Look up one namespaced token.
    pub fn token(&self, reference: &StyleTokenReference) -> Option<&StyleTokenValue> {
        self.tokens.get(reference)
    }

    /// Look up a token in the flat theme namespace.
    pub fn named_token(&self, name: &str) -> Option<&StyleTokenValue> {
        let reference = StyleTokenReference::named(name).ok()?;
        self.token(&reference)
    }

    /// Overlay this theme with another token layer.
    ///
    /// Overlaying tokens is separate from property inheritance: a layer
    /// replaces equal keys, while a computed property inherits according to
    /// its registry entry.
    ///
    /// # Errors
    ///
    /// Returns an error when the overlay would contain an invalid value or
    /// exceed a theme bound.
    pub fn overlay(&self, layer: &StyleTheme) -> Result<Self, StyleThemeError> {
        let mut merged = self.clone();
        for (reference, value) in &layer.tokens {
            merged.set_token(reference.clone(), value.clone())?;
        }
        Ok(merged)
    }

    /// Return the changes after `generation`, or `None` when retained history
    /// is no longer sufficient to identify every changed key.
    pub fn changes_since(&self, generation: u64) -> Option<BTreeSet<StyleTokenReference>> {
        if generation == self.generation {
            return Some(BTreeSet::new());
        }
        if generation > self.generation {
            return None;
        }
        let mut changed = BTreeSet::new();
        let expected_first = generation.saturating_add(1);
        let first = self.changes.first()?.generation;
        if first > expected_first {
            return None;
        }
        for change in self.changes.iter().filter(|change| change.generation > generation) {
            changed.extend(change.changed_tokens.iter().cloned());
        }
        Some(changed)
    }

    /// Return whether a computed result with these dependencies is stale.
    pub fn invalidates(&self, dependencies: &StyleDependencySet, generation: u64) -> bool {
        if generation == self.generation || dependencies.is_empty() {
            return false;
        }
        match self.changes_since(generation) {
            Some(changed) => dependencies.intersects(&changed),
            None => true,
        }
    }

    /// Return whether a computed result is stale, using its lineage and
    /// content identity before consulting precise same-lineage change history.
    pub fn invalidates_with_identity(
        &self,
        dependencies: &StyleDependencySet,
        generation: u64,
        identity: StyleThemeIdentity,
    ) -> bool {
        if dependencies.is_empty() {
            return false;
        }
        if identity.lineage() != self.lineage {
            return true;
        }
        if identity.content_revision() == self.content_revision {
            return false;
        }
        if generation == self.generation {
            return true;
        }
        match self.changes_since_generation(generation) {
            Some(changed) => dependencies.intersects(&changed),
            None => true,
        }
    }

    fn validate_capacity(&self, reference: &StyleTokenReference) -> Result<(), StyleThemeError> {
        if self.tokens.len() >= MAX_STYLE_THEME_TOKENS && !self.tokens.contains_key(reference) {
            return Err(StyleThemeError::new(
                StyleThemeErrorKind::LimitExceeded,
                "style theme token limit exceeded",
            ));
        }
        if !self.tokens.keys().any(|key| key.namespace() == reference.namespace()) {
            let mut namespaces = BTreeSet::new();
            for key in self.tokens.keys() {
                namespaces.insert(key.namespace());
            }
            if namespaces.len() >= MAX_STYLE_THEME_NAMESPACES {
                return Err(StyleThemeError::new(
                    StyleThemeErrorKind::LimitExceeded,
                    "style theme namespace limit exceeded",
                ));
            }
        }
        Ok(())
    }

    fn record_change(&mut self, reference: StyleTokenReference) -> Result<(), StyleThemeError> {
        self.generation = self.generation.checked_add(1).ok_or_else(|| {
            StyleThemeError::new(
                StyleThemeErrorKind::GenerationExhausted,
                "style theme generation is exhausted",
            )
        })?;
        self.record_change_unchecked(reference);
        Ok(())
    }

    fn changes_since_generation(&self, generation: u64) -> Option<BTreeSet<StyleTokenReference>> {
        self.changes_since(generation)
    }

    fn record_change_unchecked(&mut self, reference: StyleTokenReference) {
        let mut changed_tokens = BTreeSet::new();
        changed_tokens.insert(reference);
        self.changes.push(StyleThemeChange { generation: self.generation, changed_tokens });
        if self.changes.len() > MAX_STYLE_THEME_CHANGE_HISTORY {
            self.changes.remove(0);
        }
    }
}

/// A property value supplied by a local style declaration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleValueSource {
    /// A concrete value.
    Literal(StyleValue),
    /// A late-bound theme token.
    Token(StyleTokenReference),
}

impl StyleValueSource {
    /// Construct a concrete style value.
    pub fn literal(value: StyleValue) -> Self {
        Self::Literal(value)
    }

    /// Construct a late-bound token source.
    pub fn token(reference: StyleTokenReference) -> Self {
        Self::Token(reference)
    }

    /// Construct a flat-namespace token source.
    ///
    /// # Errors
    ///
    /// Returns an error when `name` is outside the bounded token-name grammar.
    pub fn named_token(name: impl Into<String>) -> Result<Self, StyleThemeError> {
        Ok(Self::Token(StyleTokenReference::named(name)?))
    }
}

impl From<StyleValue> for StyleValueSource {
    fn from(value: StyleValue) -> Self {
        Self::Literal(value)
    }
}

impl From<StyleTokenReference> for StyleValueSource {
    fn from(reference: StyleTokenReference) -> Self {
        Self::Token(reference)
    }
}

/// Local declarations for one node before inheritance is applied.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleDeclarations {
    values: BTreeMap<StylePropertyId, StyleValueSource>,
}

impl StyleDeclarations {
    /// Construct an empty declaration set.
    pub fn new() -> Self {
        Self::default()
    }

    /// Set a local property source, returning the previous source.
    pub fn set(
        &mut self,
        property: StylePropertyId,
        value: impl Into<StyleValueSource>,
    ) -> Option<StyleValueSource> {
        self.values.insert(property, value.into())
    }

    /// Remove one local property source.
    pub fn remove(&mut self, property: StylePropertyId) -> Option<StyleValueSource> {
        self.values.remove(&property)
    }

    /// Look up one local property source.
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleValueSource> {
        self.values.get(&property)
    }

    /// Return local declarations in stable property order.
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleValueSource> {
        &self.values
    }
}

/// The source that produced one computed property value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleValueOrigin {
    /// The value came from a local concrete declaration.
    Local,
    /// The value came from a program-owned runtime parameter.
    Parameter,
    /// The value was resolved through a theme token.
    ThemeToken,
    /// The value was inherited from the parent computed style.
    Inherited,
    /// The value came from the property's canonical initial value.
    Initial,
}

/// Stable provenance retained with one computed property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueProvenance {
    origin: StyleValueOrigin,
    source: StyleValueOrigin,
    token_chain: Vec<StyleTokenReference>,
    fallback: bool,
}

impl StyleValueProvenance {
    fn new(origin: StyleValueOrigin) -> Self {
        Self { origin, source: origin, token_chain: Vec::new(), fallback: false }
    }

    /// Return the value origin.
    pub const fn origin(&self) -> StyleValueOrigin {
        self.origin
    }

    /// Return the ultimate non-inherited source of this value.
    pub const fn source(&self) -> StyleValueOrigin {
        self.source
    }

    /// Alias for [`Self::source`] used by dependency and cascade consumers.
    pub const fn ultimate_origin(&self) -> StyleValueOrigin {
        self.source()
    }

    /// Return the token path used to resolve this value.
    pub fn token_chain(&self) -> &[StyleTokenReference] {
        &self.token_chain
    }

    /// Return whether this value was selected as an invalid-declaration
    /// fallback.
    pub const fn is_fallback(&self) -> bool {
        self.fallback
    }
}

/// The result of resolving one token or local value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueResolution {
    value: Option<StyleValue>,
    dependencies: StyleDependencySet,
    diagnostics: Vec<StyleThemeDiagnostic>,
    token_chain: Vec<StyleTokenReference>,
}

impl StyleValueResolution {
    /// Return the resolved value, when no cycle or unresolved reference was
    /// encountered.
    pub fn value(&self) -> Option<&StyleValue> {
        self.value.as_ref()
    }

    /// Return token dependencies, including unresolved references.
    pub const fn dependencies(&self) -> &StyleDependencySet {
        &self.dependencies
    }

    /// Return deterministic diagnostics.
    pub fn diagnostics(&self) -> &[StyleThemeDiagnostic] {
        &self.diagnostics
    }

    /// Return the reference path used for a successful value.
    pub fn token_chain(&self) -> &[StyleTokenReference] {
        &self.token_chain
    }

    /// Return whether resolution selected a diagnostic fallback.
    pub fn is_resolved(&self) -> bool {
        self.value.is_some() && self.diagnostics.is_empty()
    }
}

/// References consulted while computing a style.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleDependencySet {
    tokens: BTreeSet<StyleTokenReference>,
}

impl StyleDependencySet {
    /// Construct an empty dependency set.
    pub fn new() -> Self {
        Self::default()
    }

    /// Return whether no theme token was consulted.
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// Return token dependencies in deterministic order.
    pub fn tokens(&self) -> &BTreeSet<StyleTokenReference> {
        &self.tokens
    }

    /// Return whether a reference is present.
    pub fn contains(&self, reference: &StyleTokenReference) -> bool {
        self.tokens.contains(reference)
    }

    /// Return whether this set intersects another token set.
    pub fn intersects(&self, other: &BTreeSet<StyleTokenReference>) -> bool {
        self.tokens.iter().any(|reference| other.contains(reference))
    }

    /// Return whether a theme mutation invalidates this dependency set.
    pub fn is_invalidated_by(&self, theme: &StyleTheme, generation: u64) -> bool {
        theme.invalidates(self, generation)
    }

    fn extend(&mut self, other: &Self) {
        self.tokens.extend(other.tokens.iter().cloned());
    }
}

/// A resolved style with inherited values, provenance, diagnostics, and its
/// exact theme dependency set.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleComputedStyle {
    values: BTreeMap<StylePropertyId, StyleValue>,
    provenance: BTreeMap<StylePropertyId, StyleValueProvenance>,
    property_dependencies: BTreeMap<StylePropertyId, StyleDependencySet>,
    dependencies: StyleDependencySet,
    diagnostics: Vec<StyleThemeDiagnostic>,
    theme_generation: u64,
    theme_identity: StyleThemeIdentity,
}

impl StyleComputedStyle {
    /// Return a computed property value.
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleValue> {
        self.values.get(&property)
    }

    /// Alias for [`Self::get`].
    pub fn value(&self, property: StylePropertyId) -> Option<&StyleValue> {
        self.get(property)
    }

    /// Return all computed values in stable property order.
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleValue> {
        &self.values
    }

    /// Return provenance for one computed property.
    pub fn provenance(&self, property: StylePropertyId) -> Option<&StyleValueProvenance> {
        self.provenance.get(&property)
    }

    /// Return the exact theme dependencies used by this style.
    pub const fn dependencies(&self) -> &StyleDependencySet {
        &self.dependencies
    }

    /// Return the theme dependencies used to compute one property.
    pub fn property_dependencies(&self, property: StylePropertyId) -> Option<&StyleDependencySet> {
        self.property_dependencies.get(&property)
    }

    /// Alias for [`Self::property_dependencies`].
    pub fn dependencies_for(&self, property: StylePropertyId) -> Option<&StyleDependencySet> {
        self.property_dependencies(property)
    }

    /// Return deterministic diagnostics produced while computing this style.
    pub fn diagnostics(&self) -> &[StyleThemeDiagnostic] {
        &self.diagnostics
    }

    /// Return the theme generation used for this style.
    pub const fn theme_generation(&self) -> u64 {
        self.theme_generation
    }

    /// Return the theme identity used for this style.
    pub const fn theme_identity(&self) -> StyleThemeIdentity {
        self.theme_identity
    }

    /// Return whether this style must be recomputed for the current theme.
    pub fn is_stale(&self, theme: &StyleTheme) -> bool {
        theme.invalidates_with_identity(
            &self.dependencies,
            self.theme_generation,
            self.theme_identity,
        )
    }

    /// Return whether one computed property must be recomputed.
    pub fn is_property_stale(&self, theme: &StyleTheme, property: StylePropertyId) -> bool {
        self.property_dependencies(property).is_some_and(|dependencies| {
            theme.invalidates_with_identity(
                dependencies,
                self.theme_generation,
                self.theme_identity,
            )
        })
    }

    pub(crate) fn apply_parameter_value(&mut self, property: StylePropertyId, value: StyleValue) {
        self.values.insert(property, value);
        self.provenance.insert(property, StyleValueProvenance::new(StyleValueOrigin::Parameter));
        self.property_dependencies.insert(property, StyleDependencySet::new());
        self.diagnostics.retain(|diagnostic| diagnostic.property != Some(property));
        self.dependencies = self.property_dependencies.values().fold(
            StyleDependencySet::new(),
            |mut dependencies, property_dependencies| {
                dependencies.extend(property_dependencies);
                dependencies
            },
        );
    }
}

/// Stable diagnostic classification for failed late-bound values.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleThemeDiagnosticCode {
    /// A token path revisited a token.
    Cycle,
    /// A token path reached a missing token.
    Unresolved,
    /// A token path exceeded the bounded hop count.
    DepthExceeded,
    /// A resolved value did not satisfy its registry schema.
    SchemaMismatch,
    /// A declaration named a property absent from the registry.
    UnknownProperty,
}

impl StyleThemeDiagnosticCode {
    /// Return the stable wire-facing diagnostic code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cycle => "SYTUI_THEME_CYCLE",
            Self::Unresolved => "SYTUI_THEME_UNRESOLVED",
            Self::DepthExceeded => "SYTUI_THEME_DEPTH_EXCEEDED",
            Self::SchemaMismatch => "SYTUI_THEME_SCHEMA_MISMATCH",
            Self::UnknownProperty => "SYTUI_THEME_UNKNOWN_PROPERTY",
        }
    }
}

/// A deterministic diagnostic with optional property and token provenance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleThemeDiagnostic {
    code: StyleThemeDiagnosticCode,
    property: Option<StylePropertyId>,
    token: Option<StyleTokenReference>,
    provenance: Vec<StyleTokenReference>,
    message: String,
}

impl StyleThemeDiagnostic {
    /// Return the stable diagnostic code.
    pub const fn code(&self) -> StyleThemeDiagnosticCode {
        self.code
    }

    /// Return the property being computed, when applicable.
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the root token, when applicable.
    pub fn token(&self) -> Option<&StyleTokenReference> {
        self.token.as_ref()
    }

    /// Return the stable reference path that led to this diagnostic.
    pub fn provenance(&self) -> &[StyleTokenReference] {
        &self.provenance
    }

    /// Return the complete stable diagnostic text.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleThemeDiagnostic {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

/// Classification for a malformed theme or declaration boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleThemeErrorKind {
    /// A namespace is malformed.
    InvalidNamespace,
    /// A token name is malformed.
    InvalidTokenName,
    /// A literal token value exceeds the bounded vocabulary.
    InvalidValue,
    /// A collection exceeds a hard bound.
    LimitExceeded,
    /// A token is declared more than once while constructing a theme.
    DuplicateToken,
    /// No further theme generations can be represented.
    GenerationExhausted,
}

/// Error returned while admitting a theme or declaration boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleThemeError {
    kind: StyleThemeErrorKind,
    message: String,
}

impl StyleThemeError {
    fn new(kind: StyleThemeErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Return the stable error classification.
    pub const fn kind(&self) -> StyleThemeErrorKind {
        self.kind
    }

    /// Return the actionable error message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleThemeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleThemeError {}

// Compatibility aliases keep the neutral token/variable vocabulary obvious
// to frontend adapters without introducing duplicate representations.
pub type ThemeToken = StyleToken;
pub type ThemeTokenReference = StyleTokenReference;
pub type ThemeTokenValue = StyleTokenValue;
pub type StyleVariable = StyleValueSource;
pub type StyleVariableReference = StyleTokenReference;
pub type StyleResolver<'a> = StyleThemeResolver<'a>;
pub type ComputedStyle = StyleComputedStyle;
