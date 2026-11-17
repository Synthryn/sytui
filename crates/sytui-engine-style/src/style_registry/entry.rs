//! Canonical metadata for one registry property.

use super::catalog::{
    STYLE_CORE_NAMESPACE, StyleCatalogAccess, StyleCatalogDependency, StyleContextGeneration,
    StyleContextUnknownPolicy, StylePropertyId, StyleRegistryError, StyleRegistryErrorKind,
};
use super::validation::{validate_namespace, validate_property_name};
use super::values::{StyleValue, StyleValueType};

/// Complete canonical metadata for one `StyleIR` property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRegistryEntry {
    id: StylePropertyId,
    namespace: String,
    name: String,
    value_type: StyleValueType,
    initial_value: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
    access: StyleCatalogAccess,
    dependency: StyleCatalogDependency,
    unknown_policy: StyleContextUnknownPolicy,
    generation: StyleContextGeneration,
}

impl StyleRegistryEntry {
    /// Construct and validate one property metadata record.
    ///
    /// # Errors
    ///
    /// Returns an error when identity, schema, or initial value metadata is invalid.
    pub fn new(
        id: StylePropertyId,
        namespace: impl Into<String>,
        name: impl Into<String>,
        value_type: StyleValueType,
        initial_value: StyleValue,
        inheritance: StyleInheritance,
        fallback: StyleFallbackCategory,
    ) -> Result<Self, StyleRegistryError> {
        let namespace = namespace.into();
        let name = name.into();
        validate_namespace(&namespace)?;
        if id.is_extension() && namespace == STYLE_CORE_NAMESPACE {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::ConflictingProperty,
                "core namespace cannot own an extension property",
            ));
        }
        validate_property_name(&name)?;
        value_type.validate()?;
        initial_value.validate_against(&value_type)?;
        Ok(Self {
            id,
            namespace,
            name,
            value_type,
            initial_value,
            inheritance,
            fallback,
            access: StyleCatalogAccess::Authorable,
            dependency: StyleCatalogDependency::None,
            unknown_policy: StyleContextUnknownPolicy::NotApplicable,
            generation: StyleContextGeneration::Static,
        })
    }

    /// Attach and validate the runtime-context contract owned by this entry.
    ///
    /// This metadata is part of the canonical registry record, not a catalog
    /// sidecar. Context-only entries must name a dependency, fail closed while
    /// unknown, and carry a non-static generation scope.
    ///
    /// # Errors
    ///
    /// Returns an error when authorable metadata carries runtime context or
    /// when context-only metadata is incomplete.
    pub fn with_context(
        mut self,
        access: StyleCatalogAccess,
        dependency: StyleCatalogDependency,
        unknown_policy: StyleContextUnknownPolicy,
        generation: StyleContextGeneration,
    ) -> Result<Self, StyleRegistryError> {
        self.access = access;
        self.dependency = dependency;
        self.unknown_policy = unknown_policy;
        self.generation = generation;
        self.validate_context()?;
        Ok(self)
    }

    /// Attach context metadata without eagerly validating it.
    ///
    /// The catalog constructor uses this only to assemble a candidate record;
    /// [`StyleRegistry::new`] remains the canonical admission gate.
    pub(crate) fn with_context_unchecked(
        mut self,
        access: StyleCatalogAccess,
        dependency: StyleCatalogDependency,
        unknown_policy: StyleContextUnknownPolicy,
        generation: StyleContextGeneration,
    ) -> Self {
        self.access = access;
        self.dependency = dependency;
        self.unknown_policy = unknown_policy;
        self.generation = generation;
        self
    }

    /// Return the stable property identity.
    #[must_use]
    pub const fn id(&self) -> StylePropertyId {
        self.id
    }

    /// Return the owning namespace.
    #[must_use]
    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Return the canonical property name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the complete typed value schema.
    #[must_use]
    pub fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the typed initial value.
    #[must_use]
    pub fn initial_value(&self) -> &StyleValue {
        &self.initial_value
    }

    /// Validate a candidate value against this property's canonical schema.
    ///
    /// # Errors
    ///
    /// Returns a schema mismatch when the value kind or bounds do not match
    /// this entry.
    pub fn validate_value(&self, value: &StyleValue) -> Result<(), StyleRegistryError> {
        value.validate_against(&self.value_type)
    }

    /// Return the inheritance rule.
    #[must_use]
    pub const fn inheritance(&self) -> StyleInheritance {
        self.inheritance
    }

    /// Return the lower-tier fallback category.
    #[must_use]
    pub const fn fallback(&self) -> StyleFallbackCategory {
        self.fallback
    }

    /// Return whether a frontend may author this property.
    #[must_use]
    pub const fn access(&self) -> StyleCatalogAccess {
        self.access
    }

    /// Return whether a frontend may set this property.
    #[must_use]
    pub const fn is_authorable(&self) -> bool {
        matches!(self.access, StyleCatalogAccess::Authorable)
    }

    /// Return whether this property is supplied by runtime context.
    #[must_use]
    pub const fn is_context_only(&self) -> bool {
        matches!(self.access, StyleCatalogAccess::ContextOnly)
    }

    /// Return the runtime dependency for a context-only property.
    #[must_use]
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the fail-closed policy for unknown runtime evidence.
    #[must_use]
    pub const fn unknown_policy(&self) -> StyleContextUnknownPolicy {
        self.unknown_policy
    }

    /// Return the generation scope for runtime evidence.
    #[must_use]
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    pub(super) fn validate_context(&self) -> Result<(), StyleRegistryError> {
        match self.access {
            StyleCatalogAccess::Authorable
                if self.dependency != StyleCatalogDependency::None
                    || self.unknown_policy != StyleContextUnknownPolicy::NotApplicable
                    || self.generation != StyleContextGeneration::Static =>
            {
                Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ConflictingProperty,
                    "authorable style property cannot carry runtime context metadata",
                ))
            }
            StyleCatalogAccess::ContextOnly
                if self.dependency == StyleCatalogDependency::None
                    || self.unknown_policy != StyleContextUnknownPolicy::Inactive
                    || self.generation == StyleContextGeneration::Static =>
            {
                Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ConflictingProperty,
                    "context-only style property must carry a dependency, inactive unknown policy, and current generation",
                ))
            }
            _ => Ok(()),
        }
    }
}

/// Whether a property inherits its parent value by default.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleInheritance {
    /// The computed value is inherited from the parent when unspecified.
    Inherited,
    /// The property starts at its initial value when unspecified.
    #[default]
    NotInherited,
}

impl StyleInheritance {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Inherited => "inherited",
            Self::NotInherited => "not-inherited",
        }
    }
}

/// Lower-tier behavior category for one accepted property.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleFallbackCategory {
    /// The property requires the composited media tier.
    CompositedMedia,
    /// The property is retained by the media tier.
    Media,
    /// The property has an enhanced cell approximation.
    EnhancedCell,
    /// The property is directly representable in cells.
    #[default]
    Cell,
    /// The property is intentionally unsupported at lower tiers.
    Unsupported,
}

impl StyleFallbackCategory {
    /// Return the stable lower-tier degradation spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CompositedMedia => "composited-media",
            Self::Media => "media",
            Self::EnhancedCell => "enhanced-cell",
            Self::Cell => "cell",
            Self::Unsupported => "unsupported",
        }
    }
}
