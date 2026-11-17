mod budget;
mod inheritance;
#[cfg(test)]
mod rich_budget_tests;
mod rich_colors;
mod rich_residency;
mod theme_store;
mod token_resolution;
mod validation;

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{StylePropertyId, StyleValue};
use validation::{validate_identifier, validate_theme_value};

pub use inheritance::resolve_style;
pub use theme_store::{StyleTheme, StyleThemeChange, StyleThemeIdentity};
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
    #[must_use]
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
    #[must_use]
    pub fn namespace(&self) -> &str {
        self.namespace.as_str()
    }

    /// Return the token name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return a stable, unambiguous display spelling.
    #[must_use]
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
    #[must_use]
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
    #[must_use]
    pub fn literal_value(&self) -> Option<&StyleValue> {
        match self {
            Self::Literal(value) => Some(value),
            Self::Reference(_) => None,
        }
    }

    /// Return the referenced token, when this value is late-bound.
    #[must_use]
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
    #[must_use]
    pub const fn reference(&self) -> &StyleTokenReference {
        &self.reference
    }

    /// Return this token's late-bound or concrete value.
    #[must_use]
    pub const fn value(&self) -> &StyleTokenValue {
        &self.value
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
    #[must_use]
    pub fn literal(value: StyleValue) -> Self {
        Self::Literal(value)
    }

    /// Construct a late-bound token source.
    #[must_use]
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
    #[must_use]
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
    #[must_use]
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleValueSource> {
        self.values.get(&property)
    }

    /// Return local declarations in stable property order.
    #[must_use]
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
    #[must_use]
    pub const fn origin(&self) -> StyleValueOrigin {
        self.origin
    }

    /// Return the ultimate non-inherited source of this value.
    #[must_use]
    pub const fn source(&self) -> StyleValueOrigin {
        self.source
    }

    /// Alias for [`Self::source`] used by dependency and cascade consumers.
    #[must_use]
    pub const fn ultimate_origin(&self) -> StyleValueOrigin {
        self.source()
    }

    /// Return the token path used to resolve this value.
    #[must_use]
    pub fn token_chain(&self) -> &[StyleTokenReference] {
        &self.token_chain
    }

    /// Return whether this value was selected as an invalid-declaration
    /// fallback.
    #[must_use]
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
    #[must_use]
    pub fn value(&self) -> Option<&StyleValue> {
        self.value.as_ref()
    }

    /// Return token dependencies, including unresolved references.
    #[must_use]
    pub const fn dependencies(&self) -> &StyleDependencySet {
        &self.dependencies
    }

    /// Return deterministic diagnostics.
    #[must_use]
    pub fn diagnostics(&self) -> &[StyleThemeDiagnostic] {
        &self.diagnostics
    }

    /// Return the reference path used for a successful value.
    #[must_use]
    pub fn token_chain(&self) -> &[StyleTokenReference] {
        &self.token_chain
    }

    /// Return whether resolution selected a diagnostic fallback.
    #[must_use]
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
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Return whether no theme token was consulted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// Return token dependencies in deterministic order.
    #[must_use]
    pub fn tokens(&self) -> &BTreeSet<StyleTokenReference> {
        &self.tokens
    }

    /// Return whether a reference is present.
    #[must_use]
    pub fn contains(&self, reference: &StyleTokenReference) -> bool {
        self.tokens.contains(reference)
    }

    /// Return whether this set intersects another token set.
    #[must_use]
    pub fn intersects(&self, other: &BTreeSet<StyleTokenReference>) -> bool {
        self.tokens.iter().any(|reference| other.contains(reference))
    }

    /// Return whether a theme mutation invalidates this dependency set.
    #[must_use]
    pub fn is_invalidated_by(&self, theme: &StyleTheme, generation: u64) -> bool {
        theme.invalidates(self, generation)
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
    #[must_use]
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleValue> {
        self.values.get(&property)
    }

    /// Alias for [`Self::get`].
    #[must_use]
    pub fn value(&self, property: StylePropertyId) -> Option<&StyleValue> {
        self.get(property)
    }

    /// Return all computed values in stable property order.
    #[must_use]
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleValue> {
        &self.values
    }

    /// Return provenance for one computed property.
    #[must_use]
    pub fn provenance(&self, property: StylePropertyId) -> Option<&StyleValueProvenance> {
        self.provenance.get(&property)
    }

    /// Return the exact theme dependencies used by this style.
    #[must_use]
    pub const fn dependencies(&self) -> &StyleDependencySet {
        &self.dependencies
    }

    /// Return the theme dependencies used to compute one property.
    #[must_use]
    pub fn property_dependencies(&self, property: StylePropertyId) -> Option<&StyleDependencySet> {
        self.property_dependencies.get(&property)
    }

    /// Alias for [`Self::property_dependencies`].
    #[must_use]
    pub fn dependencies_for(&self, property: StylePropertyId) -> Option<&StyleDependencySet> {
        self.property_dependencies(property)
    }

    /// Return deterministic diagnostics produced while computing this style.
    #[must_use]
    pub fn diagnostics(&self) -> &[StyleThemeDiagnostic] {
        &self.diagnostics
    }

    /// Return the theme generation used for this style.
    #[must_use]
    pub const fn theme_generation(&self) -> u64 {
        self.theme_generation
    }

    /// Return the theme identity used for this style.
    #[must_use]
    pub const fn theme_identity(&self) -> StyleThemeIdentity {
        self.theme_identity
    }

    /// Return whether this style must be recomputed for the current theme.
    #[must_use]
    pub fn is_stale(&self, theme: &StyleTheme) -> bool {
        theme.invalidates_with_identity(
            &self.dependencies,
            self.theme_generation,
            self.theme_identity,
        )
    }

    /// Return whether one computed property must be recomputed.
    #[must_use]
    pub fn is_property_stale(&self, theme: &StyleTheme, property: StylePropertyId) -> bool {
        self.property_dependencies(property).is_some_and(|dependencies| {
            theme.invalidates_with_identity(
                dependencies,
                self.theme_generation,
                self.theme_identity,
            )
        })
    }

    pub fn apply_parameter_value(&mut self, property: StylePropertyId, value: StyleValue) {
        self.values.insert(property, value);
        self.provenance.insert(property, StyleValueProvenance::new(StyleValueOrigin::Parameter));
        self.property_dependencies.insert(property, StyleDependencySet::new());
        self.diagnostics.retain(|diagnostic| diagnostic.property != Some(property));
        self.dependencies.tokens.retain(|token| {
            self.property_dependencies
                .values()
                .any(|dependencies| dependencies.tokens.contains(token))
        });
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
    #[must_use]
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
    #[must_use]
    pub const fn code(&self) -> StyleThemeDiagnosticCode {
        self.code
    }

    /// Return the property being computed, when applicable.
    #[must_use]
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the root token, when applicable.
    #[must_use]
    pub fn token(&self) -> Option<&StyleTokenReference> {
        self.token.as_ref()
    }

    /// Return the stable reference path that led to this diagnostic.
    #[must_use]
    pub fn provenance(&self) -> &[StyleTokenReference] {
        &self.provenance
    }

    /// Return the complete stable diagnostic text.
    #[must_use]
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
    #[must_use]
    pub const fn kind(&self) -> StyleThemeErrorKind {
        self.kind
    }

    /// Return the actionable error message.
    #[must_use]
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
