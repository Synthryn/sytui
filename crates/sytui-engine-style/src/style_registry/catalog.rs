//! Stable registry constants and identity/value-independent metadata.

use std::fmt;

use sytui_protocol::Revision;

use super::validation::{validate_namespace, validate_token_name};

/// Magic bytes at the start of a canonical `StyleIR` registry payload.
pub const STYLE_REGISTRY_MAGIC: [u8; 4] = *b"SYRG";
/// Registry revision currently emitted by the engine.
pub const CURRENT_STYLE_REGISTRY_REVISION: Revision = Revision::new(0, 5);
/// SHA-256 digest of the checked-in registry manifest's canonical contents.
pub const STYLE_REGISTRY_MANIFEST_DIGEST: &str =
    "bf3782d36951e744a64bc768cf45e765ce27f2d3b749bd6157f2c9aaa9ed7744";
/// Namespace reserved for core properties.
pub const STYLE_CORE_NAMESPACE: &str = "sytui.core";

/// First valid property identifier.
pub const STYLE_PROPERTY_ID_MIN: u32 = 1;
/// Last identifier reserved for core properties.
pub const STYLE_PROPERTY_ID_CORE_MAX: u32 = 0x7fff_ffff;
/// First identifier available to an explicitly owned extension range.
pub const STYLE_PROPERTY_ID_EXTENSION_MIN: u32 = 0x8000_0000;
/// Maximum representable property identifier.
pub const STYLE_PROPERTY_ID_MAX: u32 = u32::MAX;

/// Maximum entries in one registry.
pub const MAX_STYLE_REGISTRY_ENTRIES: usize = 512;
/// Maximum owned extension ranges in one registry.
pub const MAX_STYLE_EXTENSION_RANGES: usize = 64;
/// Maximum encoded registry bytes.
pub const MAX_STYLE_REGISTRY_BYTES: usize = 256 * 1024;
/// Maximum generated frontend declaration bytes.
pub const MAX_STYLE_FRONTEND_METADATA_BYTES: usize = 512 * 1024;
/// Maximum UTF-8 bytes in a namespace.
pub const MAX_STYLE_NAMESPACE_BYTES: usize = 64;
/// Maximum UTF-8 bytes in a property name.
pub const MAX_STYLE_PROPERTY_NAME_BYTES: usize = 128;
/// Maximum UTF-8 bytes in one text or enum value.
pub const MAX_STYLE_INITIAL_VALUE_BYTES: usize = 4_096;
/// Maximum bytes in one opaque initial value.
pub const MAX_STYLE_INITIAL_BYTES: usize = 4_096;
/// Maximum enum members in one property vocabulary.
pub const MAX_STYLE_ENUM_VALUES: usize = 128;
/// Maximum aggregate UTF-8 bytes in one enum vocabulary.
pub const MAX_STYLE_ENUM_BYTES: usize = 4_096;

/// Whether a property may be authored by a frontend or is supplied by the
/// Rust-owned runtime context.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCatalogAccess {
    /// A frontend may set this property through the typed style boundary.
    #[default]
    Authorable,
    /// The property is a read-only runtime predicate or observation.
    ContextOnly,
}

impl StyleCatalogAccess {
    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Authorable => "authorable",
            Self::ContextOnly => "context-only",
        }
    }
}

/// Runtime dependency consulted by a context-only style predicate.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCatalogDependency {
    /// No external runtime context is consulted.
    #[default]
    None,
    /// Local focus, hover, active, or data state.
    State,
    /// Measured terminal viewport dimensions.
    Viewport,
    /// Measured named or nearest container dimensions.
    Container,
    /// Feature-level terminal capability evidence.
    Capability,
    /// Route and intermediary-stack evidence.
    Route,
    /// User motion preference evidence.
    ReducedMotion,
}

impl StyleCatalogDependency {
    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::State => "state",
            Self::Viewport => "viewport",
            Self::Container => "container",
            Self::Capability => "capability",
            Self::Route => "route",
            Self::ReducedMotion => "reduced-motion",
        }
    }
}

/// Fail-closed behavior when a runtime predicate has no trustworthy value.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleContextUnknownPolicy {
    /// The predicate is inactive until current evidence is available.
    #[default]
    Inactive,
    /// No runtime predicate applies to an authorable property.
    NotApplicable,
}

impl StyleContextUnknownPolicy {
    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Inactive => "inactive",
            Self::NotApplicable => "not-applicable",
        }
    }
}

/// Generation scope that invalidates a runtime predicate.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleContextGeneration {
    /// The value is independent of runtime context.
    #[default]
    Static,
    /// The value belongs to the committed interaction frame.
    Frame,
    /// The value belongs to the current viewport measurement.
    Viewport,
    /// The value belongs to the current container measurement.
    Container,
    /// The value belongs to the negotiated capability profile.
    CapabilityProfile,
    /// The value belongs to the current route/session generation.
    RouteSession,
}

impl StyleContextGeneration {
    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Static => "static",
            Self::Frame => "frame",
            Self::Viewport => "viewport",
            Self::Container => "container",
            Self::CapabilityProfile => "capability-profile",
            Self::RouteSession => "route-session",
        }
    }
}

/// A semantic terminal color reference preserved in canonical `StyleValue`
/// defaults rather than prematurely lowered to RGBA.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleSemanticColor {
    /// Use the terminal's configured default color.
    TerminalDefault,
    /// Resolve a bounded theme token through the Rust style resolver.
    Token(String),
    /// Preserve a named terminal palette slot (0 through 15).
    Ansi16(u8),
    /// Preserve an indexed terminal palette slot.
    Ansi256(u8),
}

impl Default for StyleSemanticColor {
    fn default() -> Self {
        Self::TerminalDefault
    }
}

impl StyleSemanticColor {
    /// Construct a token reference after validating its bounded name.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is empty, oversized, or contains
    /// whitespace/control characters.
    pub fn token(value: impl Into<String>) -> Result<Self, StyleRegistryError> {
        let value = value.into();
        validate_token_name(&value)?;
        Ok(Self::Token(value))
    }

    /// Return the stable manifest spelling.
    #[must_use]
    pub fn manifest_value(&self) -> String {
        match self {
            Self::TerminalDefault => String::from("terminal-default"),
            Self::Token(token) => format!("token:{token}"),
            Self::Ansi16(index) => format!("ansi16:{index}"),
            Self::Ansi256(index) => format!("ansi256:{index}"),
        }
    }
}

/// Classification for a registry construction or decoding failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleRegistryErrorKind {
    /// A registry or requested revision cannot be consumed.
    IncompatibleRevision,
    /// A property identifier is zero or invalid.
    InvalidPropertyId,
    /// A namespace is empty, oversized, or contains forbidden characters.
    InvalidNamespace,
    /// A property name is empty, oversized, or contains forbidden characters.
    InvalidPropertyName,
    /// A value schema or initial value is invalid.
    InvalidValue,
    /// A value does not satisfy its declared schema.
    SchemaMismatch,
    /// Two entries use the same property identifier.
    DuplicatePropertyId,
    /// Two entries use the same property name in one namespace.
    DuplicatePropertyName,
    /// An entry refers to an extension range that was not reserved.
    UnknownProperty,
    /// Metadata records claim incompatible meanings.
    ConflictingProperty,
    /// An extension range is malformed.
    InvalidExtensionRange,
    /// Extension ranges overlap.
    ExtensionRangeOverlap,
    /// An extension entry has a different owner from its range.
    ExtensionOwnershipConflict,
    /// A serialized payload contains an unknown or non-canonical value.
    InvalidEncoding,
    /// A collection or aggregate payload exceeds a hard bound.
    LimitExceeded,
}

/// Error returned when `StyleIR` registry metadata cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRegistryError {
    kind: StyleRegistryErrorKind,
    message: String,
}

impl StyleRegistryError {
    pub(super) fn new(kind: StyleRegistryErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(crate) fn new_for_catalog(message: impl Into<String>) -> Self {
        Self::new(StyleRegistryErrorKind::ConflictingProperty, message)
    }

    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(&self) -> StyleRegistryErrorKind {
        self.kind
    }

    /// Return the actionable error message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleRegistryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleRegistryError {}

/// Stable identity assigned to one `StyleIR` property.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StylePropertyId(u32);

impl StylePropertyId {
    /// Construct a non-zero property identifier.
    ///
    /// # Errors
    ///
    /// Returns an error when `value` is zero.
    pub fn new(value: u32) -> Result<Self, StyleRegistryError> {
        if value < STYLE_PROPERTY_ID_MIN {
            Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidPropertyId,
                "style property identifier must be non-zero",
            ))
        } else {
            Ok(Self(value))
        }
    }

    /// Return the raw stable identifier.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0
    }

    /// Return whether this identifier belongs to the extension half.
    #[must_use]
    pub const fn is_extension(self) -> bool {
        self.0 >= STYLE_PROPERTY_ID_EXTENSION_MIN
    }

    /// Return whether this identifier belongs to the core half.
    #[must_use]
    pub const fn is_core(self) -> bool {
        !self.is_extension()
    }
}

impl fmt::Display for StylePropertyId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0.to_string())
    }
}

/// An owned, inclusive range for extension properties.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleExtensionRange {
    namespace: String,
    start: StylePropertyId,
    end: StylePropertyId,
}

impl StyleExtensionRange {
    /// Construct an extension range owned by `namespace`.
    ///
    /// # Errors
    ///
    /// Returns an error when the namespace, endpoints, or ordering is invalid.
    pub fn new(
        namespace: impl Into<String>,
        start: u32,
        end: u32,
    ) -> Result<Self, StyleRegistryError> {
        let namespace = namespace.into();
        validate_namespace(&namespace)?;
        if namespace == STYLE_CORE_NAMESPACE {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidExtensionRange,
                "core namespace cannot own an extension range",
            ));
        }
        if start < STYLE_PROPERTY_ID_EXTENSION_MIN
            || end < STYLE_PROPERTY_ID_EXTENSION_MIN
            || start > end
        {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidExtensionRange,
                "extension range must be ordered and use extension identifiers",
            ));
        }
        Ok(Self { namespace, start: StylePropertyId(start), end: StylePropertyId(end) })
    }

    /// Return the stable owning namespace.
    #[must_use]
    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Return the first identifier in the inclusive range.
    #[must_use]
    pub const fn start(&self) -> StylePropertyId {
        self.start
    }

    /// Return the final identifier in the inclusive range.
    #[must_use]
    pub const fn end(&self) -> StylePropertyId {
        self.end
    }

    /// Return whether `id` is covered by this range.
    #[must_use]
    pub const fn contains(&self, id: StylePropertyId) -> bool {
        id.get() >= self.start.get() && id.get() <= self.end.get()
    }

    /// Return whether this range fully contains `other` for the same owner.
    #[must_use]
    pub fn contains_range(&self, other: &Self) -> bool {
        self.namespace == other.namespace
            && self.start.get() <= other.start.get()
            && self.end.get() >= other.end.get()
    }
}
