//! Canonical, versioned metadata for `StyleIR` properties.
//!
//! Rust owns property identity and admission metadata. Frontends consume the
//! generated declaration text; they do not define property values or
//! fallback behavior.

use std::{fmt, fmt::Write as _, str};

use sytui_protocol::{Revision, RevisionError};

use crate::{LayoutLength, PaintColor};

/// Magic bytes at the start of a canonical `StyleIR` registry payload.
pub const STYLE_REGISTRY_MAGIC: [u8; 4] = *b"SYRG";
/// Registry revision currently emitted by the engine.
pub const CURRENT_STYLE_REGISTRY_REVISION: Revision = Revision::new(0, 3);
/// SHA-256 digest of the checked-in registry manifest's canonical contents.
pub const STYLE_REGISTRY_MANIFEST_DIGEST: &str =
    "1e2758bed7554f24926668055f5c03ff3188f81d4efae559fbad3cf379932197";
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
    pub fn manifest_value(&self) -> String {
        match self {
            Self::TerminalDefault => String::from("terminal-default"),
            Self::Token(token) => format!("token:{token}"),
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
    fn new(kind: StyleRegistryErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(crate) fn new_for_catalog(message: impl Into<String>) -> Self {
        Self::new(StyleRegistryErrorKind::ConflictingProperty, message)
    }

    /// Return the stable error classification.
    pub const fn kind(&self) -> StyleRegistryErrorKind {
        self.kind
    }

    /// Return the actionable error message.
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
    pub const fn get(self) -> u32 {
        self.0
    }

    /// Return whether this identifier belongs to the extension half.
    pub const fn is_extension(self) -> bool {
        self.0 >= STYLE_PROPERTY_ID_EXTENSION_MIN
    }

    /// Return whether this identifier belongs to the core half.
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
    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Return the first identifier in the inclusive range.
    pub const fn start(&self) -> StylePropertyId {
        self.start
    }

    /// Return the final identifier in the inclusive range.
    pub const fn end(&self) -> StylePropertyId {
        self.end
    }

    /// Return whether `id` is covered by this range.
    pub const fn contains(&self, id: StylePropertyId) -> bool {
        id.get() >= self.start.get() && id.get() <= self.end.get()
    }

    /// Return whether this range fully contains `other` for the same owner.
    pub fn contains_range(&self, other: &Self) -> bool {
        self.namespace == other.namespace
            && self.start.get() <= other.start.get()
            && self.end.get() >= other.end.get()
    }
}

/// Kind of a typed `StyleIR` property value.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleValueKind {
    /// Boolean value.
    Boolean,
    /// Signed integer value.
    Integer,
    /// Decimal fixed-point value represented by a raw integer and scale.
    FixedPoint,
    /// Rational value represented by a numerator and positive denominator.
    Fraction,
    /// Existing bounded cell length.
    Length,
    /// Existing RGBA paint color.
    Color,
    /// Semantic terminal default or theme token color.
    SemanticColor,
    /// Arbitrary user-facing text.
    Text,
    /// Opaque bounded bytes.
    Bytes,
    /// Member of a property-owned vocabulary.
    Enum,
}

impl StyleValueKind {
    /// Return the stable metadata spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Boolean => "boolean",
            Self::Integer => "integer",
            Self::FixedPoint => "fixed-point",
            Self::Fraction => "fraction",
            Self::Length => "length",
            Self::Color => "color",
            Self::SemanticColor => "semantic-color",
            Self::Text => "text",
            Self::Bytes => "bytes",
            Self::Enum => "enum",
        }
    }
}

/// Complete typed schema owned by one registry property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleValueType {
    /// A boolean schema.
    Boolean,
    /// A signed integer with inclusive bounds.
    Integer { min: i64, max: i64 },
    /// A fixed-point raw integer with decimal `scale` and raw bounds.
    FixedPoint { scale: u8, min_raw: i64, max_raw: i64 },
    /// A fraction with positive denominator and numerator bounds.
    Fraction { max_denominator: u64, min_numerator: i64, max_numerator: i64 },
    /// A length constrained by canonical `StyleIR` layout limits.
    Length { max_fixed: u32, max_percent: u32, max_flex_weight: u32 },
    /// An RGBA color schema.
    Color,
    /// A terminal default, bounded theme-token, or explicit RGBA color schema.
    SemanticColor,
    /// Text with a UTF-8 byte bound.
    Text { max_bytes: u32 },
    /// Opaque bytes with a byte bound.
    Bytes { max_bytes: u32 },
    /// A sorted, unique enum vocabulary.
    Enum { values: Vec<String> },
}

impl StyleValueType {
    /// Construct an integer schema.
    ///
    /// # Errors
    ///
    /// Returns an error when `min` is greater than `max`.
    pub fn integer(min: i64, max: i64) -> Result<Self, StyleRegistryError> {
        if min > max {
            return Err(invalid_schema("integer schema minimum exceeds maximum"));
        }
        Ok(Self::Integer { min, max })
    }

    /// Construct a fixed-point schema with raw bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when raw bounds are reversed.
    pub fn fixed_point(scale: u8, min_raw: i64, max_raw: i64) -> Result<Self, StyleRegistryError> {
        if min_raw > max_raw {
            return Err(invalid_schema("fixed-point schema minimum exceeds maximum"));
        }
        Ok(Self::FixedPoint { scale, min_raw, max_raw })
    }

    /// Construct a fraction schema with bounded denominator and numerator.
    ///
    /// # Errors
    ///
    /// Returns an error when denominator or numerator bounds are invalid.
    pub fn fraction(
        max_denominator: u64,
        min_numerator: i64,
        max_numerator: i64,
    ) -> Result<Self, StyleRegistryError> {
        if max_denominator == 0 || min_numerator > max_numerator {
            return Err(invalid_schema("fraction schema bounds are invalid"));
        }
        Ok(Self::Fraction { max_denominator, min_numerator, max_numerator })
    }

    /// Construct the canonical bounded `StyleIR` length schema.
    pub const fn length() -> Self {
        Self::Length {
            max_fixed: crate::style_ir::MAX_STYLE_DIMENSION,
            max_percent: crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS,
            max_flex_weight: crate::style_ir::MAX_STYLE_FLEX_WEIGHT,
        }
    }

    /// Construct a bounded positioning length schema without flex values.
    pub const fn position_length() -> Self {
        Self::Length {
            max_fixed: crate::style_ir::MAX_STYLE_DIMENSION,
            max_percent: crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS,
            max_flex_weight: 0,
        }
    }

    /// Construct text with a bound no larger than the registry limit.
    ///
    /// # Errors
    ///
    /// Returns an error when `max_bytes` is zero or exceeds the registry limit.
    pub fn text(max_bytes: usize) -> Result<Self, StyleRegistryError> {
        let max_bytes =
            u32::try_from(max_bytes).map_err(|_| limit_error("text schema bound is too large"))?;
        if max_bytes == 0
            || usize::try_from(max_bytes).unwrap_or(usize::MAX) > MAX_STYLE_INITIAL_VALUE_BYTES
        {
            return Err(limit_error("text schema bound is outside the registry limit"));
        }
        Ok(Self::Text { max_bytes })
    }

    /// Construct opaque bytes with a bound no larger than the registry limit.
    ///
    /// # Errors
    ///
    /// Returns an error when `max_bytes` is zero or exceeds the registry limit.
    pub fn bytes(max_bytes: usize) -> Result<Self, StyleRegistryError> {
        let max_bytes =
            u32::try_from(max_bytes).map_err(|_| limit_error("bytes schema bound is too large"))?;
        if max_bytes == 0
            || usize::try_from(max_bytes).unwrap_or(usize::MAX) > MAX_STYLE_INITIAL_BYTES
        {
            return Err(limit_error("bytes schema bound is outside the registry limit"));
        }
        Ok(Self::Bytes { max_bytes })
    }

    /// Construct a sorted enum vocabulary.
    ///
    /// # Errors
    ///
    /// Returns an error for an empty, duplicate, oversized, or invalid member.
    pub fn enumeration<I, S>(values: I) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut values: Vec<String> =
            collect_bounded(values, MAX_STYLE_ENUM_VALUES, "enum vocabulary exceeds its limit")?
                .into_iter()
                .map(Into::into)
                .collect();
        if values.is_empty() {
            return Err(invalid_schema("enum vocabulary must contain at least one member"));
        }
        for value in &values {
            validate_initial_string(value)?;
        }
        values.sort_unstable();
        if values.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err(invalid_schema("enum vocabulary members must be unique"));
        }
        let bytes = values.iter().try_fold(0_usize, |total, value| {
            total
                .checked_add(value.len())
                .ok_or_else(|| limit_error("enum vocabulary size overflow"))
        })?;
        if bytes > MAX_STYLE_ENUM_BYTES {
            return Err(limit_error("enum vocabulary exceeds its byte limit"));
        }
        Ok(Self::Enum { values })
    }

    /// Return the kind represented by this schema.
    pub const fn kind(&self) -> StyleValueKind {
        match self {
            Self::Boolean => StyleValueKind::Boolean,
            Self::Integer { .. } => StyleValueKind::Integer,
            Self::FixedPoint { .. } => StyleValueKind::FixedPoint,
            Self::Fraction { .. } => StyleValueKind::Fraction,
            Self::Length { .. } => StyleValueKind::Length,
            Self::Color => StyleValueKind::Color,
            Self::SemanticColor => StyleValueKind::SemanticColor,
            Self::Text { .. } => StyleValueKind::Text,
            Self::Bytes { .. } => StyleValueKind::Bytes,
            Self::Enum { .. } => StyleValueKind::Enum,
        }
    }

    /// Return the enum vocabulary, when this is an enum schema.
    pub fn enum_values(&self) -> Option<&[String]> {
        match self {
            Self::Enum { values } => Some(values),
            _ => None,
        }
    }

    /// Validate a canonical value against this schema.
    ///
    /// # Errors
    ///
    /// Returns a schema mismatch when the value kind or bounds do not match.
    pub fn validate_value(&self, value: &StyleValue) -> Result<(), StyleRegistryError> {
        value.validate_against(self)
    }

    pub(crate) fn validate_schema(&self) -> Result<(), StyleRegistryError> {
        self.validate()
    }

    fn validate(&self) -> Result<(), StyleRegistryError> {
        match self {
            Self::Boolean | Self::Color | Self::SemanticColor => Ok(()),
            Self::Integer { min, max } if min <= max => Ok(()),
            Self::Integer { .. } => Err(invalid_schema("integer schema bounds are invalid")),
            Self::FixedPoint { min_raw, max_raw, .. } if min_raw <= max_raw => Ok(()),
            Self::FixedPoint { .. } => Err(invalid_schema("fixed-point schema bounds are invalid")),
            Self::Fraction { max_denominator, min_numerator, max_numerator }
                if *max_denominator > 0 && min_numerator <= max_numerator =>
            {
                Ok(())
            }
            Self::Fraction { .. } => Err(invalid_schema("fraction schema bounds are invalid")),
            Self::Length { max_fixed, max_percent, max_flex_weight }
                if *max_fixed <= crate::style_ir::MAX_STYLE_DIMENSION
                    && *max_percent <= crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS
                    && *max_flex_weight <= crate::style_ir::MAX_STYLE_FLEX_WEIGHT =>
            {
                Ok(())
            }
            Self::Length { .. } => {
                Err(invalid_schema("length schema exceeds canonical StyleIR bounds"))
            }
            Self::Text { max_bytes }
                if *max_bytes > 0
                    && usize::try_from(*max_bytes).unwrap_or(usize::MAX)
                        <= MAX_STYLE_INITIAL_VALUE_BYTES =>
            {
                Ok(())
            }
            Self::Text { .. } => Err(invalid_schema("text schema exceeds registry bounds")),
            Self::Bytes { max_bytes }
                if *max_bytes > 0
                    && usize::try_from(*max_bytes).unwrap_or(usize::MAX)
                        <= MAX_STYLE_INITIAL_BYTES =>
            {
                Ok(())
            }
            Self::Bytes { .. } => Err(invalid_schema("bytes schema exceeds registry bounds")),
            Self::Enum { values } => {
                if values.is_empty() || values.len() > MAX_STYLE_ENUM_VALUES {
                    return Err(invalid_schema("enum schema has an invalid vocabulary size"));
                }
                if values.windows(2).any(|pair| pair[0] >= pair[1]) {
                    return Err(invalid_schema("enum vocabulary must be sorted and unique"));
                }
                let bytes = values.iter().try_fold(0_usize, |total, value| {
                    validate_initial_string(value)?;
                    total
                        .checked_add(value.len())
                        .ok_or_else(|| limit_error("enum vocabulary size overflow"))
                })?;
                if bytes > MAX_STYLE_ENUM_BYTES {
                    return Err(invalid_schema("enum vocabulary exceeds its byte limit"));
                }
                Ok(())
            }
        }
    }
}

/// Typed value used as a property initial value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleValue {
    /// Boolean value.
    Boolean(bool),
    /// Signed integer value.
    Integer(i64),
    /// Fixed-point raw value and decimal scale.
    FixedPoint { raw: i64, scale: u8 },
    /// Fraction numerator and positive denominator.
    Fraction { numerator: i64, denominator: u64 },
    /// Existing bounded cell length.
    Length(LayoutLength),
    /// Existing RGBA paint color.
    Color(PaintColor),
    /// Semantic terminal default or theme token color.
    SemanticColor(StyleSemanticColor),
    /// UTF-8 text value.
    Text(String),
    /// Opaque bounded bytes.
    Bytes(Vec<u8>),
    /// Enum vocabulary member.
    Enum(String),
}

impl StyleValue {
    /// Construct a fixed-point value.
    pub const fn fixed_point(raw: i64, scale: u8) -> Self {
        Self::FixedPoint { raw, scale }
    }

    /// Construct a fraction value.
    pub const fn fraction(numerator: i64, denominator: u64) -> Self {
        Self::Fraction { numerator, denominator }
    }

    /// Construct a text value.
    pub fn text(value: impl Into<String>) -> Self {
        Self::Text(value.into())
    }

    /// Construct opaque bytes.
    pub fn bytes(value: impl Into<Vec<u8>>) -> Self {
        Self::Bytes(value.into())
    }

    /// Construct an enum member.
    pub fn enum_member(value: impl Into<String>) -> Self {
        Self::Enum(value.into())
    }

    /// Return the value kind without erasing numeric representation.
    pub const fn kind(&self) -> StyleValueKind {
        match self {
            Self::Boolean(_) => StyleValueKind::Boolean,
            Self::Integer(_) => StyleValueKind::Integer,
            Self::FixedPoint { .. } => StyleValueKind::FixedPoint,
            Self::Fraction { .. } => StyleValueKind::Fraction,
            Self::Length(_) => StyleValueKind::Length,
            Self::Color(_) => StyleValueKind::Color,
            Self::SemanticColor(_) => StyleValueKind::SemanticColor,
            Self::Text(_) => StyleValueKind::Text,
            Self::Bytes(_) => StyleValueKind::Bytes,
            Self::Enum(_) => StyleValueKind::Enum,
        }
    }

    fn validate_against(&self, schema: &StyleValueType) -> Result<(), StyleRegistryError> {
        if self.kind() != schema.kind()
            && !(matches!(schema, StyleValueType::SemanticColor) && matches!(self, Self::Color(_)))
        {
            return Err(schema_mismatch("value kind does not match schema"));
        }
        match (self, schema) {
            (Self::Boolean(_), StyleValueType::Boolean)
            | (Self::Color(_), StyleValueType::Color | StyleValueType::SemanticColor) => Ok(()),
            (Self::SemanticColor(value), StyleValueType::SemanticColor) => {
                if let StyleSemanticColor::Token(token) = value {
                    validate_token_name(token)?;
                }
                Ok(())
            }
            (Self::Integer(value), StyleValueType::Integer { min, max })
                if *value >= *min && *value <= *max =>
            {
                Ok(())
            }
            (Self::Integer(_), StyleValueType::Integer { .. }) => {
                Err(schema_mismatch("integer is outside schema bounds"))
            }
            (
                Self::FixedPoint { raw, scale },
                StyleValueType::FixedPoint { scale: expected, min_raw, max_raw },
            ) if scale == expected && *raw >= *min_raw && *raw <= *max_raw => Ok(()),
            (Self::FixedPoint { .. }, StyleValueType::FixedPoint { .. }) => {
                Err(schema_mismatch("fixed-point value is outside schema bounds"))
            }
            (
                Self::Fraction { numerator, denominator },
                StyleValueType::Fraction { max_denominator, min_numerator, max_numerator },
            ) if *denominator > 0
                && *denominator <= *max_denominator
                && *numerator >= *min_numerator
                && *numerator <= *max_numerator =>
            {
                Ok(())
            }
            (Self::Fraction { .. }, StyleValueType::Fraction { .. }) => {
                Err(schema_mismatch("fraction value is outside schema bounds"))
            }
            (
                Self::Length(value),
                StyleValueType::Length { max_fixed, max_percent, max_flex_weight },
            ) => validate_length(*value, *max_fixed, *max_percent, *max_flex_weight),
            (Self::Text(value), StyleValueType::Text { max_bytes })
                if value.len() <= usize::try_from(*max_bytes).unwrap_or(usize::MAX)
                    && !value.chars().any(char::is_control) =>
            {
                Ok(())
            }
            (Self::Text(_), StyleValueType::Text { .. }) => {
                Err(schema_mismatch("text value is outside schema bounds"))
            }
            (Self::Bytes(value), StyleValueType::Bytes { max_bytes })
                if value.len() <= usize::try_from(*max_bytes).unwrap_or(usize::MAX) =>
            {
                Ok(())
            }
            (Self::Bytes(_), StyleValueType::Bytes { .. }) => {
                Err(schema_mismatch("byte value is outside schema bounds"))
            }
            (Self::Enum(value), StyleValueType::Enum { values })
                if values.binary_search(value).is_ok() =>
            {
                Ok(())
            }
            (Self::Enum(_), StyleValueType::Enum { .. }) => {
                Err(schema_mismatch("enum member is not in its vocabulary"))
            }
            _ => Err(schema_mismatch("value does not match schema")),
        }
    }
}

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
    pub const fn id(&self) -> StylePropertyId {
        self.id
    }

    /// Return the owning namespace.
    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Return the canonical property name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the complete typed value schema.
    pub fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the typed initial value.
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
    pub const fn inheritance(&self) -> StyleInheritance {
        self.inheritance
    }

    /// Return the lower-tier fallback category.
    pub const fn fallback(&self) -> StyleFallbackCategory {
        self.fallback
    }

    /// Return whether a frontend may author this property.
    pub const fn access(&self) -> StyleCatalogAccess {
        self.access
    }

    /// Return whether a frontend may set this property.
    pub const fn is_authorable(&self) -> bool {
        matches!(self.access, StyleCatalogAccess::Authorable)
    }

    /// Return whether this property is supplied by runtime context.
    pub const fn is_context_only(&self) -> bool {
        matches!(self.access, StyleCatalogAccess::ContextOnly)
    }

    /// Return the runtime dependency for a context-only property.
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the fail-closed policy for unknown runtime evidence.
    pub const fn unknown_policy(&self) -> StyleContextUnknownPolicy {
        self.unknown_policy
    }

    /// Return the generation scope for runtime evidence.
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    fn validate_context(&self) -> Result<(), StyleRegistryError> {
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
    const fn as_str(self) -> &'static str {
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

/// Canonical collection of `StyleIR` property metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRegistry {
    revision: Revision,
    entries: Vec<StyleRegistryEntry>,
    extension_ranges: Vec<StyleExtensionRange>,
}

impl StyleRegistry {
    /// Construct a sorted, validated registry.
    ///
    /// # Errors
    ///
    /// Returns an error when entries/ranges conflict, violate ownership, or
    /// exceed encoded/generated metadata budgets.
    pub fn new<I, R>(
        revision: Revision,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleRegistryEntry>,
        R: IntoIterator<Item = StyleExtensionRange>,
    {
        let entries = collect_bounded(
            entries,
            MAX_STYLE_REGISTRY_ENTRIES,
            "style registry entry limit exceeded",
        )?;
        let extension_ranges = collect_bounded(
            extension_ranges,
            MAX_STYLE_EXTENSION_RANGES,
            "style extension range limit exceeded",
        )?;
        let mut registry = Self { revision, entries, extension_ranges };
        registry.entries.sort_unstable_by_key(StyleRegistryEntry::id);
        registry.extension_ranges.sort_unstable_by_key(|range| (range.start(), range.end()));
        registry.validate()?;
        registry.validate_budgets()?;
        Ok(registry)
    }

    /// Return the registry revision.
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return entries in ascending identifier order.
    pub fn entries(&self) -> &[StyleRegistryEntry] {
        &self.entries
    }

    /// Return owned extension ranges in ascending endpoint order.
    pub fn extension_ranges(&self) -> &[StyleExtensionRange] {
        &self.extension_ranges
    }

    /// Return the number of registered properties.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no property is registered.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return an owned copy of the checked-in core style catalog registry.
    ///
    /// # Errors
    ///
    /// Returns the first invariant failure if the canonical catalog is
    /// malformed.
    pub fn canonical() -> Result<Self, StyleRegistryError> {
        crate::canonical_style_registry().cloned()
    }

    /// Look up a property by stable identifier.
    pub fn get(&self, id: StylePropertyId) -> Option<&StyleRegistryEntry> {
        self.entries
            .binary_search_by_key(&id, StyleRegistryEntry::id)
            .ok()
            .map(|index| &self.entries[index])
    }

    /// Look up a property by namespace and name.
    pub fn get_by_name(&self, namespace: &str, name: &str) -> Option<&StyleRegistryEntry> {
        self.entries.iter().find(|entry| entry.namespace() == namespace && entry.name() == name)
    }

    /// Require a property to exist in this registry.
    ///
    /// # Errors
    ///
    /// Returns [`StyleRegistryErrorKind::UnknownProperty`] when `id` is not registered.
    pub fn require(&self, id: StylePropertyId) -> Result<&StyleRegistryEntry, StyleRegistryError> {
        self.get(id).ok_or_else(|| {
            StyleRegistryError::new(
                StyleRegistryErrorKind::UnknownProperty,
                format!("style property identifier {id} is not registered"),
            )
        })
    }

    /// Return whether this registry can consume a requested older revision.
    pub fn supports_revision(&self, required: Revision) -> bool {
        self.revision.is_compatible_with(required)
    }

    /// Require this registry to support a requested revision.
    ///
    /// # Errors
    ///
    /// Returns an incompatibility error when major versions differ or the
    /// requested minor revision is newer than this registry.
    pub fn require_revision(&self, required: Revision) -> Result<(), StyleRegistryError> {
        self.revision.require_compatible(required).map_err(incompatible_revision)
    }

    /// Return whether this registry contains all metadata in `required`.
    pub fn compatible_with(&self, required: &Self) -> bool {
        self.require_compatible_with(required).is_ok()
    }

    /// Require this registry to contain all metadata in `required`.
    ///
    /// # Errors
    ///
    /// Returns an unknown, conflict, or revision error for the first
    /// incompatible part.
    pub fn require_compatible_with(&self, required: &Self) -> Result<(), StyleRegistryError> {
        self.require_revision(required.revision)?;
        for range in &required.extension_ranges {
            if !self.extension_ranges.iter().any(|supported| supported.contains_range(range)) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::UnknownProperty,
                    "required style extension range is not reserved",
                ));
            }
        }
        for entry in &required.entries {
            match self.get(entry.id()) {
                None => {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::UnknownProperty,
                        format!(
                            "required style property identifier {} is not registered",
                            entry.id()
                        ),
                    ));
                }
                Some(actual) if actual != entry => {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::ConflictingProperty,
                        format!(
                            "style property identifier {} has conflicting metadata",
                            entry.id()
                        ),
                    ));
                }
                Some(_) => {}
            }
        }
        Ok(())
    }

    /// Validate all registry invariants without changing the registry.
    ///
    /// # Errors
    ///
    /// Returns an error when an entry/range is malformed, duplicated, or
    /// owned by the wrong namespace.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        if self.entries.len() > MAX_STYLE_REGISTRY_ENTRIES {
            return Err(limit_error("style registry entry limit exceeded"));
        }
        if self.extension_ranges.len() > MAX_STYLE_EXTENSION_RANGES {
            return Err(limit_error("style extension range limit exceeded"));
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut names = std::collections::BTreeSet::new();
        for entry in &self.entries {
            if !ids.insert(entry.id()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::DuplicatePropertyId,
                    format!("style property identifier {} is duplicated", entry.id()),
                ));
            }
            if !names.insert((entry.namespace().to_owned(), entry.name().to_owned())) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::DuplicatePropertyName,
                    format!(
                        "style property {:?}:{:?} is duplicated",
                        entry.namespace(),
                        entry.name()
                    ),
                ));
            }
            if entry.id().is_core() && entry.namespace() != STYLE_CORE_NAMESPACE {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ConflictingProperty,
                    "core style properties must use the core namespace",
                ));
            }
            entry.value_type.validate()?;
            entry.initial_value.validate_against(&entry.value_type)?;
            entry.validate_context()?;
        }
        for pair in self.extension_ranges.windows(2) {
            if ranges_overlap(pair[0].start(), pair[0].end(), pair[1].start(), pair[1].end()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionRangeOverlap,
                    "style extension ranges overlap",
                ));
            }
        }
        if self.extension_ranges.iter().any(|range| range.namespace() == STYLE_CORE_NAMESPACE) {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidExtensionRange,
                "core namespace cannot own an extension range",
            ));
        }
        for entry in &self.entries {
            if !entry.id().is_extension() {
                continue;
            }
            let Some(range) = self.extension_ranges.iter().find(|range| range.contains(entry.id()))
            else {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::UnknownProperty,
                    format!("extension style property {} has no reserved range", entry.id()),
                ));
            };
            if range.namespace() != entry.namespace() {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionOwnershipConflict,
                    format!(
                        "style property {} is owned by a different extension namespace",
                        entry.id()
                    ),
                ));
            }
        }
        Ok(())
    }

    /// Encode the registry using the canonical binary format.
    ///
    /// # Errors
    ///
    /// Returns an error when the registry exceeds the aggregate byte budget.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, StyleRegistryError> {
        self.validate()?;
        let size = self.encoded_size()?;
        let mut writer = Writer::with_capacity(size);
        writer.bytes(&STYLE_REGISTRY_MAGIC);
        writer.u16(self.revision.major());
        writer.u16(self.revision.minor());
        writer.u16(u16::try_from(self.extension_ranges.len()).unwrap_or(u16::MAX));
        writer.u32(u32::try_from(self.entries.len()).unwrap_or(u32::MAX));
        for range in &self.extension_ranges {
            writer.u32(range.start().get());
            writer.u32(range.end().get());
            writer.string(range.namespace());
        }
        for entry in &self.entries {
            writer.u32(entry.id().get());
            writer.string(entry.namespace());
            writer.string(entry.name());
            write_value_type(&mut writer, entry.value_type());
            write_value(&mut writer, entry.initial_value(), entry.value_type())?;
            writer.u8(inheritance_tag(entry.inheritance));
            writer.u8(fallback_tag(entry.fallback));
            if self.revision.minor() >= 2 {
                writer.u8(access_tag(entry.access));
                writer.u8(dependency_tag(entry.dependency));
                writer.u8(unknown_policy_tag(entry.unknown_policy));
                writer.u8(generation_tag(entry.generation));
            }
        }
        Ok(writer.finish())
    }

    /// Decode a canonical registry payload.
    ///
    /// Older minor revisions are accepted. Future minor revisions and all
    /// unknown major revisions fail closed. Header counts and aggregate
    /// budgets are checked before collection allocation.
    ///
    /// # Errors
    ///
    /// Returns an error when the payload is unsupported, malformed, truncated,
    /// non-canonical, or exceeds a bound.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StyleRegistryError> {
        if bytes.len() > MAX_STYLE_REGISTRY_BYTES {
            return Err(limit_error("style registry payload exceeds its byte budget"));
        }
        let mut reader = Reader::new(bytes);
        if reader.take(4)? != STYLE_REGISTRY_MAGIC {
            return Err(invalid_encoding("style registry magic is invalid"));
        }
        let revision = Revision::new(reader.u16()?, reader.u16()?);
        CURRENT_STYLE_REGISTRY_REVISION
            .require_compatible(revision)
            .map_err(incompatible_revision)?;
        let range_count = usize::from(reader.u16()?);
        let entry_count = usize::try_from(reader.u32()?)
            .map_err(|_| invalid_encoding("entry count cannot be represented"))?;
        if range_count > MAX_STYLE_EXTENSION_RANGES || entry_count > MAX_STYLE_REGISTRY_ENTRIES {
            return Err(limit_error("style registry header count exceeds its budget"));
        }
        let context_bytes = if revision.minor() >= 2 { 16 } else { 12 };
        let minimum = 14_usize
            .checked_add(
                range_count
                    .checked_mul(12)
                    .ok_or_else(|| limit_error("style registry size overflow"))?,
            )
            .and_then(|value| {
                value.checked_add(entry_count.checked_mul(context_bytes).unwrap_or(usize::MAX))
            })
            .ok_or_else(|| limit_error("style registry size overflow"))?;
        if minimum > bytes.len() || minimum > MAX_STYLE_REGISTRY_BYTES {
            return Err(limit_error("style registry payload cannot satisfy its aggregate budget"));
        }
        let mut ranges = Vec::with_capacity(range_count);
        for _ in 0..range_count {
            let start = reader.u32()?;
            let end = reader.u32()?;
            let namespace = reader.string(MAX_STYLE_NAMESPACE_BYTES)?;
            ranges.push(StyleExtensionRange::new(namespace, start, end)?);
        }
        let mut entries = Vec::with_capacity(entry_count);
        for _ in 0..entry_count {
            let id = StylePropertyId::new(reader.u32()?)?;
            let namespace = reader.string(MAX_STYLE_NAMESPACE_BYTES)?;
            let name = reader.string(MAX_STYLE_PROPERTY_NAME_BYTES)?;
            let value_type = read_value_type(&mut reader)?;
            let initial_value = read_value(&mut reader, &value_type)?;
            let inheritance = inheritance_from_tag(reader.u8()?)?;
            let fallback = fallback_from_tag(reader.u8()?)?;
            let (access, dependency, unknown_policy, generation) = if revision.minor() >= 2 {
                (
                    access_from_tag(reader.u8()?)?,
                    dependency_from_tag(reader.u8()?)?,
                    unknown_policy_from_tag(reader.u8()?)?,
                    generation_from_tag(reader.u8()?)?,
                )
            } else {
                (
                    StyleCatalogAccess::Authorable,
                    StyleCatalogDependency::None,
                    StyleContextUnknownPolicy::NotApplicable,
                    StyleContextGeneration::Static,
                )
            };
            entries.push(
                StyleRegistryEntry::new(
                    id,
                    namespace,
                    name,
                    value_type,
                    initial_value,
                    inheritance,
                    fallback,
                )?
                .with_context(access, dependency, unknown_policy, generation)?,
            );
        }
        if !reader.is_empty() {
            return Err(invalid_encoding("style registry payload has trailing bytes"));
        }
        let registry = Self::new(revision, entries, ranges)?;
        if registry.canonical_bytes()? != bytes {
            return Err(invalid_encoding("style registry payload is not canonical"));
        }
        Ok(registry)
    }

    /// Generate deterministic TypeScript declarations from Rust metadata.
    ///
    /// Numeric integers are emitted as decimal strings in discriminated
    /// records so JavaScript cannot round them through `number`.
    ///
    /// # Errors
    ///
    /// Returns an error when generated metadata exceeds its aggregate budget.
    pub fn frontend_metadata(&self) -> Result<String, StyleRegistryError> {
        self.validate()?;
        let size = self.frontend_size()?;
        let mut output = String::with_capacity(size);
        output.push_str("// Generated from the Rust StyleIR registry. Do not edit.\n");
        let _ = writeln!(
            output,
            "export const STYLE_REGISTRY_REVISION = {:?} as const;",
            self.revision.to_string()
        );
        output.push_str("export type StyleLengthValue =\n  | { readonly kind: \"fixed\"; readonly value: number }\n  | { readonly kind: \"percent\"; readonly value: number }\n  | { readonly kind: \"auto\" }\n  | { readonly kind: \"flex\"; readonly grow: number; readonly shrink: number };\n");
        output.push_str("export type StyleValueType =\n  | { readonly kind: \"boolean\" }\n  | { readonly kind: \"integer\"; readonly min: string; readonly max: string }\n  | { readonly kind: \"fixed-point\"; readonly scale: number; readonly minRaw: string; readonly maxRaw: string }\n  | { readonly kind: \"fraction\"; readonly maxDenominator: string; readonly minNumerator: string; readonly maxNumerator: string }\n  | { readonly kind: \"length\"; readonly maxFixed: number; readonly maxPercent: number; readonly maxFlexWeight: number }\n  | { readonly kind: \"color\" }\n  | { readonly kind: \"semantic-color\" }\n  | { readonly kind: \"text\"; readonly maxBytes: number }\n  | { readonly kind: \"bytes\"; readonly maxBytes: number }\n  | { readonly kind: \"enum\"; readonly values: readonly string[] };\n");
        output.push_str("export type StyleSemanticColor = \"terminal-default\" | { readonly kind: \"token\"; readonly name: string } | { readonly kind: \"rgba\"; readonly red: number; readonly green: number; readonly blue: number; readonly alpha: number };\n");
        output.push_str("export type StyleInitialValue =\n  | { readonly kind: \"boolean\"; readonly value: boolean }\n  | { readonly kind: \"integer\"; readonly value: string }\n  | { readonly kind: \"fixed-point\"; readonly raw: string; readonly scale: number }\n  | { readonly kind: \"fraction\"; readonly numerator: string; readonly denominator: string }\n  | { readonly kind: \"length\"; readonly value: StyleLengthValue }\n  | { readonly kind: \"color\"; readonly value: { readonly red: number; readonly green: number; readonly blue: number; readonly alpha: number } }\n  | { readonly kind: \"semantic-color\"; readonly value: StyleSemanticColor }\n  | { readonly kind: \"text\"; readonly value: string }\n  | { readonly kind: \"bytes\"; readonly value: readonly number[] }\n  | { readonly kind: \"enum\"; readonly value: string };\n");
        output.push_str("export type StyleRegistryAccess = \"authorable\" | \"context-only\";\n");
        output.push_str("export type StyleRegistryDependency = \"none\" | \"state\" | \"viewport\" | \"container\" | \"capability\" | \"route\" | \"reduced-motion\";\n");
        output.push_str(
            "export type StyleRegistryUnknownPolicy = \"inactive\" | \"not-applicable\";\n",
        );
        output.push_str("export type StyleRegistryGeneration = \"static\" | \"frame\" | \"viewport\" | \"container\" | \"capability-profile\" | \"route-session\";\n");
        output.push_str("export interface StylePropertyMetadata { readonly id: number; readonly namespace: string; readonly name: string; readonly valueType: StyleValueType; readonly initialValue: StyleInitialValue; readonly inheritance: \"inherited\" | \"not-inherited\"; readonly fallback: \"composited-media\" | \"media\" | \"enhanced-cell\" | \"cell\" | \"unsupported\"; readonly access: StyleRegistryAccess; readonly dependency: StyleRegistryDependency; readonly unknownPolicy: StyleRegistryUnknownPolicy; readonly generation: StyleRegistryGeneration }\n");
        output.push_str("export const STYLE_PROPERTIES = [\n");
        for entry in &self.entries {
            let _ = writeln!(
                output,
                "  {{ id: {}, namespace: {}, name: {}, valueType: {}, initialValue: {}, inheritance: {:?}, fallback: {:?}, access: {:?}, dependency: {:?}, unknownPolicy: {:?}, generation: {:?} }},",
                entry.id().get(),
                json_string(entry.namespace()),
                json_string(entry.name()),
                schema_literal(entry.value_type()),
                value_literal(entry.initial_value(), entry.value_type()),
                entry.inheritance.as_str(),
                entry.fallback.as_str(),
                entry.access.as_str(),
                entry.dependency.as_str(),
                entry.unknown_policy.as_str(),
                entry.generation.as_str()
            );
        }
        output.push_str("] as const;\n");
        output.push_str("export type StylePropertyId = typeof STYLE_PROPERTIES[number][\"id\"];\n");
        output.push_str(
            "export type StylePropertyName = typeof STYLE_PROPERTIES[number][\"name\"];\n",
        );
        output.push_str(
            "export type StylePropertyValueKind = typeof STYLE_PROPERTIES[number][\"valueType\"][\"kind\"];\n",
        );
        output.push_str(
            "export type StylePropertyFallback = typeof STYLE_PROPERTIES[number][\"fallback\"];\n",
        );
        if output.len() > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(limit_error("generated style metadata exceeds its byte budget"));
        }
        Ok(output)
    }

    fn validate_budgets(&self) -> Result<(), StyleRegistryError> {
        self.encoded_size()?;
        self.frontend_size()?;
        Ok(())
    }

    fn encoded_size(&self) -> Result<usize, StyleRegistryError> {
        let mut size = 14_usize;
        for range in &self.extension_ranges {
            add_size(&mut size, 8 + string_size(range.namespace())?)?;
        }
        for entry in &self.entries {
            add_size(&mut size, 8 + string_size(entry.namespace())? + string_size(entry.name())?)?;
            add_size(&mut size, value_type_size(entry.value_type())?)?;
            add_size(&mut size, value_size(entry.initial_value(), entry.value_type())?)?;
            add_size(&mut size, if self.revision.minor() >= 2 { 6 } else { 2 })?;
        }
        if size > MAX_STYLE_REGISTRY_BYTES {
            return Err(limit_error("style registry payload exceeds its byte budget"));
        }
        Ok(size)
    }

    fn frontend_size(&self) -> Result<usize, StyleRegistryError> {
        let mut size = 2_048_usize;
        for entry in &self.entries {
            add_size(&mut size, 512 + entry.namespace.len() + entry.name.len())?;
            add_size(&mut size, schema_frontend_size(entry.value_type())?)?;
            add_size(&mut size, value_frontend_size(entry.initial_value())?)?;
        }
        if size > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(limit_error("generated style metadata exceeds its byte budget"));
        }
        Ok(size)
    }
}

impl Default for StyleRegistry {
    fn default() -> Self {
        Self {
            revision: CURRENT_STYLE_REGISTRY_REVISION,
            entries: Vec::new(),
            extension_ranges: Vec::new(),
        }
    }
}

fn incompatible_revision(error: RevisionError) -> StyleRegistryError {
    StyleRegistryError::new(
        StyleRegistryErrorKind::IncompatibleRevision,
        format!("style registry revision is incompatible: {error}"),
    )
}

fn invalid_encoding(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::InvalidEncoding, message)
}

fn invalid_schema(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::InvalidValue, message)
}

fn schema_mismatch(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::SchemaMismatch, message)
}

fn limit_error(message: impl Into<String>) -> StyleRegistryError {
    StyleRegistryError::new(StyleRegistryErrorKind::LimitExceeded, message)
}

fn validate_namespace(namespace: &str) -> Result<(), StyleRegistryError> {
    if namespace.is_empty() || namespace.len() > MAX_STYLE_NAMESPACE_BYTES {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidNamespace,
            "style namespace is empty or oversized",
        ));
    }
    if namespace.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidNamespace,
            "style namespace contains whitespace or a control character",
        ));
    }
    Ok(())
}

fn validate_property_name(name: &str) -> Result<(), StyleRegistryError> {
    if name.is_empty() || name.len() > MAX_STYLE_PROPERTY_NAME_BYTES {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidPropertyName,
            "style property name is empty or oversized",
        ));
    }
    if name.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidPropertyName,
            "style property name contains whitespace or a control character",
        ));
    }
    Ok(())
}

fn validate_initial_string(value: &str) -> Result<(), StyleRegistryError> {
    if value.is_empty() || value.len() > MAX_STYLE_INITIAL_VALUE_BYTES {
        return Err(limit_error("style initial string value is empty or oversized"));
    }
    if value.chars().any(char::is_control) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidValue,
            "style initial string value contains a control character",
        ));
    }
    Ok(())
}

fn validate_token_name(value: &str) -> Result<(), StyleRegistryError> {
    if value.is_empty() || value.len() > MAX_STYLE_PROPERTY_NAME_BYTES {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidValue,
            "semantic color token is empty or oversized",
        ));
    }
    if value.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleRegistryError::new(
            StyleRegistryErrorKind::InvalidValue,
            "semantic color token contains whitespace or a control character",
        ));
    }
    Ok(())
}

fn validate_length(
    value: LayoutLength,
    max_fixed: u32,
    max_percent: u32,
    max_flex_weight: u32,
) -> Result<(), StyleRegistryError> {
    match value {
        LayoutLength::Fixed(value) if value <= max_fixed => Ok(()),
        LayoutLength::Percent(value) if value <= max_percent => Ok(()),
        LayoutLength::Flex { grow, shrink }
            if grow <= max_flex_weight && shrink <= max_flex_weight =>
        {
            Ok(())
        }
        LayoutLength::Auto => Ok(()),
        LayoutLength::Fixed(_) => Err(schema_mismatch("fixed length is outside schema bounds")),
        LayoutLength::Percent(_) => Err(schema_mismatch("percent length is outside schema bounds")),
        LayoutLength::Flex { .. } => Err(schema_mismatch("flex length is outside schema bounds")),
    }
}

fn ranges_overlap(
    left_start: StylePropertyId,
    left_end: StylePropertyId,
    right_start: StylePropertyId,
    right_end: StylePropertyId,
) -> bool {
    left_start.get() <= right_end.get() && right_start.get() <= left_end.get()
}

fn collect_bounded<T, I>(
    values: I,
    maximum: usize,
    message: &'static str,
) -> Result<Vec<T>, StyleRegistryError>
where
    I: IntoIterator<Item = T>,
{
    let mut iterator = values.into_iter();
    let (lower, upper) = iterator.size_hint();
    if lower > maximum || upper.is_some_and(|value| value > maximum) {
        return Err(limit_error(message));
    }
    let mut collected = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { return Ok(collected) };
        collected.push(value);
    }
    if iterator.next().is_some() {
        return Err(limit_error(message));
    }
    Ok(collected)
}

fn add_size(total: &mut usize, amount: usize) -> Result<(), StyleRegistryError> {
    *total =
        total.checked_add(amount).ok_or_else(|| limit_error("style metadata size overflow"))?;
    Ok(())
}

fn string_size(value: &str) -> Result<usize, StyleRegistryError> {
    4_usize.checked_add(value.len()).ok_or_else(|| limit_error("style string size overflow"))
}

fn value_type_size(value_type: &StyleValueType) -> Result<usize, StyleRegistryError> {
    let size = match value_type {
        StyleValueType::Boolean | StyleValueType::Color | StyleValueType::SemanticColor => 1,
        StyleValueType::Integer { .. } => 1 + 16,
        StyleValueType::FixedPoint { .. } => 1 + 1 + 16,
        StyleValueType::Fraction { .. } => 1 + 8 + 16,
        StyleValueType::Length { .. } => 1 + 12,
        StyleValueType::Text { .. } | StyleValueType::Bytes { .. } => 1 + 4,
        StyleValueType::Enum { values } => {
            let mut total = 3_usize;
            for value in values {
                add_size(&mut total, string_size(value)?)?;
            }
            total
        }
    };
    Ok(size)
}

fn value_size(
    value: &StyleValue,
    value_type: &StyleValueType,
) -> Result<usize, StyleRegistryError> {
    Ok(match (value, value_type) {
        (
            StyleValue::Boolean(_) | StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            _,
        ) => 1,
        (StyleValue::Integer(_), _) => 8,
        (StyleValue::FixedPoint { .. }, _) => 9,
        (StyleValue::Fraction { .. }, _) => 16,
        (StyleValue::Length(value), _) => match value {
            LayoutLength::Fixed(_) | LayoutLength::Percent(_) => 5,
            LayoutLength::Auto => 1,
            LayoutLength::Flex { .. } => 9,
        },
        (StyleValue::Color(_), StyleValueType::Color) => 4,
        (StyleValue::Color(_), StyleValueType::SemanticColor) => 5,
        (StyleValue::SemanticColor(StyleSemanticColor::Token(token)), _) => 1 + string_size(token)?,
        (StyleValue::Text(value) | StyleValue::Enum(value), _) => string_size(value)?,
        (StyleValue::Bytes(value), _) => 4_usize
            .checked_add(value.len())
            .ok_or_else(|| limit_error("style byte size overflow"))?,
        _ => return Err(schema_mismatch("value does not match schema")),
    })
}

fn schema_frontend_size(value_type: &StyleValueType) -> Result<usize, StyleRegistryError> {
    let mut size = 32_usize;
    if let StyleValueType::Enum { values } = value_type {
        for value in values {
            add_size(&mut size, value.len().saturating_mul(2) + 16)?;
        }
    }
    Ok(size)
}

fn value_frontend_size(value: &StyleValue) -> Result<usize, StyleRegistryError> {
    let mut size = 48_usize;
    match value {
        StyleValue::Text(value) | StyleValue::Enum(value) => {
            add_size(&mut size, value.len().saturating_mul(2) + 8)?;
        }
        StyleValue::Bytes(value) => add_size(&mut size, value.len().saturating_mul(5))?,
        StyleValue::SemanticColor(StyleSemanticColor::Token(token)) => {
            add_size(&mut size, token.len().saturating_mul(2) + 16)?;
        }
        _ => {}
    }
    Ok(size)
}

fn write_value_type(writer: &mut Writer, value_type: &StyleValueType) {
    writer.u8(match value_type.kind() {
        StyleValueKind::Boolean => 0,
        StyleValueKind::Integer => 1,
        StyleValueKind::FixedPoint => 2,
        StyleValueKind::Fraction => 3,
        StyleValueKind::Length => 4,
        StyleValueKind::Color => 5,
        StyleValueKind::Text => 6,
        StyleValueKind::Bytes => 7,
        StyleValueKind::Enum => 8,
        StyleValueKind::SemanticColor => 9,
    });
    match value_type {
        StyleValueType::Boolean | StyleValueType::Color | StyleValueType::SemanticColor => {}
        StyleValueType::Integer { min, max } => {
            writer.i64(*min);
            writer.i64(*max);
        }
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => {
            writer.u8(*scale);
            writer.i64(*min_raw);
            writer.i64(*max_raw);
        }
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
            writer.u64(*max_denominator);
            writer.i64(*min_numerator);
            writer.i64(*max_numerator);
        }
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
            writer.u32(*max_fixed);
            writer.u32(*max_percent);
            writer.u32(*max_flex_weight);
        }
        StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
            writer.u32(*max_bytes);
        }
        StyleValueType::Enum { values } => {
            writer.u16(u16::try_from(values.len()).unwrap_or(u16::MAX));
            for value in values {
                writer.string(value);
            }
        }
    }
}

fn read_value_type(reader: &mut Reader<'_>) -> Result<StyleValueType, StyleRegistryError> {
    match reader.u8()? {
        0 => Ok(StyleValueType::Boolean),
        1 => StyleValueType::integer(reader.i64()?, reader.i64()?),
        2 => StyleValueType::fixed_point(reader.u8()?, reader.i64()?, reader.i64()?),
        3 => StyleValueType::fraction(reader.u64()?, reader.i64()?, reader.i64()?),
        4 => Ok(StyleValueType::Length {
            max_fixed: reader.u32()?,
            max_percent: reader.u32()?,
            max_flex_weight: reader.u32()?,
        }),
        5 => Ok(StyleValueType::Color),
        9 => Ok(StyleValueType::SemanticColor),
        6 => StyleValueType::text(usize::try_from(reader.u32()?).unwrap_or(usize::MAX)),
        7 => StyleValueType::bytes(usize::try_from(reader.u32()?).unwrap_or(usize::MAX)),
        8 => {
            let count = usize::from(reader.u16()?);
            if count > MAX_STYLE_ENUM_VALUES {
                return Err(limit_error("enum vocabulary exceeds its limit"));
            }
            let mut values = Vec::with_capacity(count);
            for _ in 0..count {
                values.push(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?);
            }
            StyleValueType::enumeration(values)
        }
        _ => Err(invalid_encoding("unknown style value type tag")),
    }
}

fn write_value(
    writer: &mut Writer,
    value: &StyleValue,
    value_type: &StyleValueType,
) -> Result<(), StyleRegistryError> {
    match (value, value_type) {
        (StyleValue::Boolean(value), StyleValueType::Boolean) => writer.u8(u8::from(*value)),
        (StyleValue::Integer(value), StyleValueType::Integer { .. }) => writer.i64(*value),
        (StyleValue::FixedPoint { raw, scale }, StyleValueType::FixedPoint { .. }) => {
            writer.i64(*raw);
            writer.u8(*scale);
        }
        (StyleValue::Fraction { numerator, denominator }, StyleValueType::Fraction { .. }) => {
            writer.i64(*numerator);
            writer.u64(*denominator);
        }
        (StyleValue::Length(value), StyleValueType::Length { .. }) => write_length(writer, *value),
        (StyleValue::Color(value), StyleValueType::Color) => {
            writer.u8(value.red);
            writer.u8(value.green);
            writer.u8(value.blue);
            writer.u8(value.alpha);
        }
        (StyleValue::Color(value), StyleValueType::SemanticColor) => {
            writer.u8(2);
            writer.u8(value.red);
            writer.u8(value.green);
            writer.u8(value.blue);
            writer.u8(value.alpha);
        }
        (
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            StyleValueType::SemanticColor,
        ) => {
            writer.u8(0);
        }
        (
            StyleValue::SemanticColor(StyleSemanticColor::Token(token)),
            StyleValueType::SemanticColor,
        ) => {
            writer.u8(1);
            writer.string(token);
        }
        (StyleValue::Text(value), StyleValueType::Text { .. })
        | (StyleValue::Enum(value), StyleValueType::Enum { .. }) => writer.string(value),
        (StyleValue::Bytes(value), StyleValueType::Bytes { .. }) => {
            writer.u32(u32::try_from(value.len()).unwrap_or(u32::MAX));
            writer.bytes(value);
        }
        _ => return Err(schema_mismatch("value does not match schema")),
    }
    Ok(())
}

fn read_value(
    reader: &mut Reader<'_>,
    value_type: &StyleValueType,
) -> Result<StyleValue, StyleRegistryError> {
    Ok(match value_type {
        StyleValueType::Boolean => match reader.u8()? {
            0 => StyleValue::Boolean(false),
            1 => StyleValue::Boolean(true),
            _ => return Err(invalid_encoding("boolean initial value is not canonical")),
        },
        StyleValueType::Integer { .. } => StyleValue::Integer(reader.i64()?),
        StyleValueType::FixedPoint { .. } => StyleValue::fixed_point(reader.i64()?, reader.u8()?),
        StyleValueType::Fraction { .. } => StyleValue::fraction(reader.i64()?, reader.u64()?),
        StyleValueType::Length { .. } => StyleValue::Length(read_length(reader)?),
        StyleValueType::Color => StyleValue::Color(PaintColor::rgba(
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
        )),
        StyleValueType::SemanticColor => match reader.u8()? {
            0 => StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
            1 => StyleValue::SemanticColor(StyleSemanticColor::token(
                reader.string(MAX_STYLE_PROPERTY_NAME_BYTES)?,
            )?),
            2 => StyleValue::Color(PaintColor::rgba(
                reader.u8()?,
                reader.u8()?,
                reader.u8()?,
                reader.u8()?,
            )),
            _ => return Err(invalid_encoding("unknown semantic color tag")),
        },
        StyleValueType::Text { max_bytes } => {
            StyleValue::Text(reader.string(usize::try_from(*max_bytes).unwrap_or(usize::MAX))?)
        }
        StyleValueType::Bytes { max_bytes } => {
            let length = usize::try_from(reader.u32()?)
                .map_err(|_| invalid_encoding("byte length cannot be represented"))?;
            if length > usize::try_from(*max_bytes).unwrap_or(usize::MAX) {
                return Err(schema_mismatch("initial bytes exceed schema bounds"));
            }
            StyleValue::Bytes(reader.take(length)?.to_vec())
        }
        StyleValueType::Enum { .. } => {
            StyleValue::Enum(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?)
        }
    })
}

fn write_length(writer: &mut Writer, value: LayoutLength) {
    match value {
        LayoutLength::Fixed(value) => {
            writer.u8(0);
            writer.u32(value);
        }
        LayoutLength::Percent(value) => {
            writer.u8(1);
            writer.u32(value);
        }
        LayoutLength::Auto => writer.u8(2),
        LayoutLength::Flex { grow, shrink } => {
            writer.u8(3);
            writer.u32(grow);
            writer.u32(shrink);
        }
    }
}

fn read_length(reader: &mut Reader<'_>) -> Result<LayoutLength, StyleRegistryError> {
    match reader.u8()? {
        0 => Ok(LayoutLength::Fixed(reader.u32()?)),
        1 => Ok(LayoutLength::Percent(reader.u32()?)),
        2 => Ok(LayoutLength::Auto),
        3 => Ok(LayoutLength::Flex { grow: reader.u32()?, shrink: reader.u32()? }),
        _ => Err(invalid_encoding("unknown style length tag")),
    }
}

fn inheritance_tag(value: StyleInheritance) -> u8 {
    match value {
        StyleInheritance::Inherited => 0,
        StyleInheritance::NotInherited => 1,
    }
}

fn inheritance_from_tag(tag: u8) -> Result<StyleInheritance, StyleRegistryError> {
    match tag {
        0 => Ok(StyleInheritance::Inherited),
        1 => Ok(StyleInheritance::NotInherited),
        _ => Err(invalid_encoding("unknown style inheritance tag")),
    }
}

fn fallback_tag(value: StyleFallbackCategory) -> u8 {
    match value {
        StyleFallbackCategory::CompositedMedia => 0,
        StyleFallbackCategory::Media => 1,
        StyleFallbackCategory::EnhancedCell => 2,
        StyleFallbackCategory::Cell => 3,
        StyleFallbackCategory::Unsupported => 4,
    }
}

fn fallback_from_tag(tag: u8) -> Result<StyleFallbackCategory, StyleRegistryError> {
    match tag {
        0 => Ok(StyleFallbackCategory::CompositedMedia),
        1 => Ok(StyleFallbackCategory::Media),
        2 => Ok(StyleFallbackCategory::EnhancedCell),
        3 => Ok(StyleFallbackCategory::Cell),
        4 => Ok(StyleFallbackCategory::Unsupported),
        _ => Err(invalid_encoding("unknown style fallback tag")),
    }
}

fn access_tag(value: StyleCatalogAccess) -> u8 {
    match value {
        StyleCatalogAccess::Authorable => 0,
        StyleCatalogAccess::ContextOnly => 1,
    }
}

fn access_from_tag(tag: u8) -> Result<StyleCatalogAccess, StyleRegistryError> {
    match tag {
        0 => Ok(StyleCatalogAccess::Authorable),
        1 => Ok(StyleCatalogAccess::ContextOnly),
        _ => Err(invalid_encoding("unknown style access tag")),
    }
}

fn dependency_tag(value: StyleCatalogDependency) -> u8 {
    match value {
        StyleCatalogDependency::None => 0,
        StyleCatalogDependency::State => 1,
        StyleCatalogDependency::Viewport => 2,
        StyleCatalogDependency::Container => 3,
        StyleCatalogDependency::Capability => 4,
        StyleCatalogDependency::Route => 5,
        StyleCatalogDependency::ReducedMotion => 6,
    }
}

fn dependency_from_tag(tag: u8) -> Result<StyleCatalogDependency, StyleRegistryError> {
    match tag {
        0 => Ok(StyleCatalogDependency::None),
        1 => Ok(StyleCatalogDependency::State),
        2 => Ok(StyleCatalogDependency::Viewport),
        3 => Ok(StyleCatalogDependency::Container),
        4 => Ok(StyleCatalogDependency::Capability),
        5 => Ok(StyleCatalogDependency::Route),
        6 => Ok(StyleCatalogDependency::ReducedMotion),
        _ => Err(invalid_encoding("unknown style dependency tag")),
    }
}

fn unknown_policy_tag(value: StyleContextUnknownPolicy) -> u8 {
    match value {
        StyleContextUnknownPolicy::Inactive => 0,
        StyleContextUnknownPolicy::NotApplicable => 1,
    }
}

fn unknown_policy_from_tag(tag: u8) -> Result<StyleContextUnknownPolicy, StyleRegistryError> {
    match tag {
        0 => Ok(StyleContextUnknownPolicy::Inactive),
        1 => Ok(StyleContextUnknownPolicy::NotApplicable),
        _ => Err(invalid_encoding("unknown style unknown-policy tag")),
    }
}

fn generation_tag(value: StyleContextGeneration) -> u8 {
    match value {
        StyleContextGeneration::Static => 0,
        StyleContextGeneration::Frame => 1,
        StyleContextGeneration::Viewport => 2,
        StyleContextGeneration::Container => 3,
        StyleContextGeneration::CapabilityProfile => 4,
        StyleContextGeneration::RouteSession => 5,
    }
}

fn generation_from_tag(tag: u8) -> Result<StyleContextGeneration, StyleRegistryError> {
    match tag {
        0 => Ok(StyleContextGeneration::Static),
        1 => Ok(StyleContextGeneration::Frame),
        2 => Ok(StyleContextGeneration::Viewport),
        3 => Ok(StyleContextGeneration::Container),
        4 => Ok(StyleContextGeneration::CapabilityProfile),
        5 => Ok(StyleContextGeneration::RouteSession),
        _ => Err(invalid_encoding("unknown style generation tag")),
    }
}

fn schema_literal(value_type: &StyleValueType) -> String {
    match value_type {
        StyleValueType::Boolean => String::from("{ kind: \"boolean\" }"),
        StyleValueType::Integer { min, max } => format!(
            "{{ kind: \"integer\", min: {:?}, max: {:?} }}",
            min.to_string(),
            max.to_string()
        ),
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => format!(
            "{{ kind: \"fixed-point\", scale: {scale}, minRaw: {:?}, maxRaw: {:?} }}",
            min_raw.to_string(),
            max_raw.to_string()
        ),
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => format!(
            "{{ kind: \"fraction\", maxDenominator: {:?}, minNumerator: {:?}, maxNumerator: {:?} }}",
            max_denominator.to_string(),
            min_numerator.to_string(),
            max_numerator.to_string()
        ),
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => format!(
            "{{ kind: \"length\", maxFixed: {max_fixed}, maxPercent: {max_percent}, maxFlexWeight: {max_flex_weight} }}"
        ),
        StyleValueType::Color => String::from("{ kind: \"color\" }"),
        StyleValueType::SemanticColor => String::from("{ kind: \"semantic-color\" }"),
        StyleValueType::Text { max_bytes } => {
            format!("{{ kind: \"text\", maxBytes: {max_bytes} }}")
        }
        StyleValueType::Bytes { max_bytes } => {
            format!("{{ kind: \"bytes\", maxBytes: {max_bytes} }}")
        }
        StyleValueType::Enum { values } => format!(
            "{{ kind: \"enum\", values: [{}] }}",
            values.iter().map(|value| json_string(value)).collect::<Vec<_>>().join(", ")
        ),
    }
}

fn value_literal(value: &StyleValue, value_type: &StyleValueType) -> String {
    match value {
        StyleValue::Boolean(value) => format!("{{ kind: \"boolean\", value: {value} }}"),
        StyleValue::Integer(value) => {
            format!("{{ kind: \"integer\", value: {:?} }}", value.to_string())
        }
        StyleValue::FixedPoint { raw, scale } => {
            format!("{{ kind: \"fixed-point\", raw: {:?}, scale: {scale} }}", raw.to_string())
        }
        StyleValue::Fraction { numerator, denominator } => format!(
            "{{ kind: \"fraction\", numerator: {:?}, denominator: {:?} }}",
            numerator.to_string(),
            denominator.to_string()
        ),
        StyleValue::Length(value) => {
            format!("{{ kind: \"length\", value: {} }}", length_literal(*value))
        }
        StyleValue::Color(value) if matches!(value_type, StyleValueType::SemanticColor) => format!(
            "{{ kind: \"semantic-color\", value: {{ kind: \"rgba\", red: {}, green: {}, blue: {}, alpha: {} }} }}",
            value.red, value.green, value.blue, value.alpha
        ),
        StyleValue::Color(value) => format!(
            "{{ kind: \"color\", value: {{ red: {}, green: {}, blue: {}, alpha: {} }} }}",
            value.red, value.green, value.blue, value.alpha
        ),
        StyleValue::SemanticColor(value) => match value {
            StyleSemanticColor::TerminalDefault => {
                String::from("{ kind: \"semantic-color\", value: \"terminal-default\" }")
            }
            StyleSemanticColor::Token(token) => format!(
                "{{ kind: \"semantic-color\", value: {{ kind: \"token\", name: {} }} }}",
                json_string(token)
            ),
        },
        StyleValue::Text(value) => format!("{{ kind: \"text\", value: {} }}", json_string(value)),
        StyleValue::Bytes(value) => format!(
            "{{ kind: \"bytes\", value: [{}] }}",
            value.iter().map(u8::to_string).collect::<Vec<_>>().join(", ")
        ),
        StyleValue::Enum(value) => format!("{{ kind: \"enum\", value: {} }}", json_string(value)),
    }
}

fn length_literal(value: LayoutLength) -> String {
    match value {
        LayoutLength::Fixed(value) => format!("{{ kind: \"fixed\", value: {value} }}"),
        LayoutLength::Percent(value) => format!("{{ kind: \"percent\", value: {value} }}"),
        LayoutLength::Auto => String::from("{ kind: \"auto\" }"),
        LayoutLength::Flex { grow, shrink } => {
            format!("{{ kind: \"flex\", grow: {grow}, shrink: {shrink} }}")
        }
    }
}

fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                let _ = write!(output, "\\u{:04x}", u32::from(character));
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}

struct Writer {
    bytes: Vec<u8>,
}

impl Writer {
    fn with_capacity(capacity: usize) -> Self {
        Self { bytes: Vec::with_capacity(capacity) }
    }

    fn bytes(&mut self, value: &[u8]) {
        self.bytes.extend_from_slice(value);
    }

    fn u8(&mut self, value: u8) {
        self.bytes.push(value);
    }

    fn u16(&mut self, value: u16) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u32(&mut self, value: u32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u64(&mut self, value: u64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn i64(&mut self, value: i64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn string(&mut self, value: &str) {
        self.u32(u32::try_from(value.len()).unwrap_or(u32::MAX));
        self.bytes(value.as_bytes());
    }

    fn finish(self) -> Vec<u8> {
        self.bytes
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, cursor: 0 }
    }

    fn take(&mut self, length: usize) -> Result<&'a [u8], StyleRegistryError> {
        let end = self
            .cursor
            .checked_add(length)
            .ok_or_else(|| invalid_encoding("style registry cursor overflow"))?;
        let value = self
            .bytes
            .get(self.cursor..end)
            .ok_or_else(|| invalid_encoding("style registry payload is truncated"))?;
        self.cursor = end;
        Ok(value)
    }

    fn u8(&mut self) -> Result<u8, StyleRegistryError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, StyleRegistryError> {
        let value = self.take(2)?;
        Ok(u16::from_le_bytes([value[0], value[1]]))
    }

    fn u32(&mut self) -> Result<u32, StyleRegistryError> {
        let value = self.take(4)?;
        Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
    }

    fn u64(&mut self) -> Result<u64, StyleRegistryError> {
        let value = self.take(8)?;
        Ok(u64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    fn i64(&mut self) -> Result<i64, StyleRegistryError> {
        let value = self.take(8)?;
        Ok(i64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    fn string(&mut self, maximum: usize) -> Result<String, StyleRegistryError> {
        let length = usize::try_from(self.u32()?)
            .map_err(|_| invalid_encoding("string length cannot be represented"))?;
        if length > maximum {
            return Err(limit_error("style registry string exceeds its limit"));
        }
        str::from_utf8(self.take(length)?)
            .map(str::to_owned)
            .map_err(|_| invalid_encoding("style registry string is not UTF-8"))
    }

    fn is_empty(&self) -> bool {
        self.cursor == self.bytes.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = include_str!("../../../spec/sytui/styleir-registry.json");

    #[derive(Clone, Debug, Eq, PartialEq)]
    enum JsonValue {
        Null,
        Bool(bool),
        Number(String),
        String(String),
        Array(Vec<Self>),
        Object(std::collections::BTreeMap<String, Self>),
    }

    impl JsonValue {
        fn as_object(&self) -> Option<&std::collections::BTreeMap<String, Self>> {
            match self {
                Self::Object(value) => Some(value),
                _ => None,
            }
        }

        fn as_object_mut(&mut self) -> Option<&mut std::collections::BTreeMap<String, Self>> {
            match self {
                Self::Object(value) => Some(value),
                _ => None,
            }
        }

        fn as_array(&self) -> Option<&[Self]> {
            match self {
                Self::Array(value) => Some(value),
                _ => None,
            }
        }

        fn as_str(&self) -> Option<&str> {
            match self {
                Self::String(value) => Some(value),
                _ => None,
            }
        }

        fn as_u64(&self) -> Option<u64> {
            match self {
                Self::Number(value) => value.parse().ok(),
                _ => None,
            }
        }
    }

    struct JsonParser<'a> {
        input: &'a [u8],
        cursor: usize,
    }

    impl<'a> JsonParser<'a> {
        fn new(input: &'a str) -> Self {
            Self { input: input.as_bytes(), cursor: 0 }
        }

        fn parse(mut self) -> Result<JsonValue, String> {
            let value = self.value()?;
            self.whitespace();
            if self.cursor != self.input.len() {
                return Err("trailing JSON bytes".to_owned());
            }
            Ok(value)
        }

        fn value(&mut self) -> Result<JsonValue, String> {
            self.whitespace();
            match self.input.get(self.cursor).copied() {
                Some(b'n') => self.literal(b"null", JsonValue::Null),
                Some(b't') => self.literal(b"true", JsonValue::Bool(true)),
                Some(b'f') => self.literal(b"false", JsonValue::Bool(false)),
                Some(b'"') => self.string().map(JsonValue::String),
                Some(b'[') => self.array(),
                Some(b'{') => self.object_value(),
                Some(byte) if byte == b'-' || byte.is_ascii_digit() => {
                    self.number().map(JsonValue::Number)
                }
                _ => Err("invalid JSON value".to_owned()),
            }
        }

        fn literal(&mut self, literal: &[u8], value: JsonValue) -> Result<JsonValue, String> {
            if self.input.get(self.cursor..self.cursor + literal.len()) == Some(literal) {
                self.cursor += literal.len();
                Ok(value)
            } else {
                Err("invalid JSON literal".to_owned())
            }
        }

        fn string(&mut self) -> Result<String, String> {
            if self.input.get(self.cursor) != Some(&b'"') {
                return Err("JSON string is missing its opening quote".to_owned());
            }
            self.cursor += 1;
            let mut output = String::new();
            while let Some(byte) = self.input.get(self.cursor).copied() {
                self.cursor += 1;
                match byte {
                    b'"' => return Ok(output),
                    b'\\' => {
                        let escaped = self
                            .input
                            .get(self.cursor)
                            .copied()
                            .ok_or_else(|| "truncated JSON escape".to_owned())?;
                        self.cursor += 1;
                        match escaped {
                            b'"' => output.push('"'),
                            b'\\' => output.push('\\'),
                            b'/' => output.push('/'),
                            b'b' => output.push('\u{0008}'),
                            b'f' => output.push('\u{000c}'),
                            b'n' => output.push('\n'),
                            b'r' => output.push('\r'),
                            b't' => output.push('\t'),
                            b'u' => {
                                let digits = self
                                    .input
                                    .get(self.cursor..self.cursor + 4)
                                    .ok_or_else(|| "truncated JSON unicode escape".to_owned())?;
                                self.cursor += 4;
                                let text = str::from_utf8(digits)
                                    .map_err(|_| "invalid JSON unicode escape".to_owned())?;
                                let code = u32::from_str_radix(text, 16)
                                    .map_err(|_| "invalid JSON unicode escape".to_owned())?;
                                let character = char::from_u32(code)
                                    .ok_or_else(|| "invalid JSON unicode scalar".to_owned())?;
                                output.push(character);
                            }
                            _ => return Err("invalid JSON escape".to_owned()),
                        }
                    }
                    byte if byte < 0x20 => {
                        return Err("JSON string contains a control byte".to_owned());
                    }
                    byte => {
                        let start = self.cursor - 1;
                        let length = byte_utf8_width(byte)
                            .ok_or_else(|| "invalid UTF-8 in JSON string".to_owned())?;
                        if length > 1 {
                            let rest = self
                                .input
                                .get(self.cursor..self.cursor + length - 1)
                                .ok_or_else(|| "truncated UTF-8 in JSON string".to_owned())?;
                            self.cursor += length - 1;
                            let mut bytes = Vec::with_capacity(length);
                            bytes.push(byte);
                            bytes.extend_from_slice(rest);
                            output.push_str(
                                str::from_utf8(&bytes)
                                    .map_err(|_| "invalid UTF-8 in JSON string".to_owned())?,
                            );
                        } else {
                            let character = char::from_u32(u32::from(byte))
                                .ok_or_else(|| "invalid JSON character".to_owned())?;
                            output.push(character);
                        }
                        let _ = start;
                    }
                }
            }
            Err("unterminated JSON string".to_owned())
        }

        fn number(&mut self) -> Result<String, String> {
            let start = self.cursor;
            if self.input.get(self.cursor) == Some(&b'-') {
                self.cursor += 1;
            }
            match self.input.get(self.cursor) {
                Some(b'0') => self.cursor += 1,
                Some(byte) if byte.is_ascii_digit() => {
                    while self.input.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                        self.cursor += 1;
                    }
                }
                _ => return Err("invalid JSON number".to_owned()),
            }
            if self.input.get(self.cursor) == Some(&b'.') {
                self.cursor += 1;
                let fraction_start = self.cursor;
                while self.input.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                    self.cursor += 1;
                }
                if self.cursor == fraction_start {
                    return Err("invalid JSON fraction".to_owned());
                }
            }
            if self.input.get(self.cursor).is_some_and(|byte| *byte == b'e' || *byte == b'E') {
                self.cursor += 1;
                if self.input.get(self.cursor).is_some_and(|byte| *byte == b'+' || *byte == b'-') {
                    self.cursor += 1;
                }
                let exponent_start = self.cursor;
                while self.input.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                    self.cursor += 1;
                }
                if self.cursor == exponent_start {
                    return Err("invalid JSON exponent".to_owned());
                }
            }
            Ok(str::from_utf8(&self.input[start..self.cursor])
                .map_err(|_| "invalid JSON number".to_owned())?
                .to_owned())
        }

        fn array(&mut self) -> Result<JsonValue, String> {
            self.cursor += 1;
            let mut values = Vec::new();
            self.whitespace();
            if self.input.get(self.cursor) == Some(&b']') {
                self.cursor += 1;
                return Ok(JsonValue::Array(values));
            }
            loop {
                values.push(self.value()?);
                self.whitespace();
                match self.input.get(self.cursor).copied() {
                    Some(b',') => {
                        self.cursor += 1;
                    }
                    Some(b']') => {
                        self.cursor += 1;
                        return Ok(JsonValue::Array(values));
                    }
                    _ => return Err("JSON array is missing a separator".to_owned()),
                }
            }
        }

        fn object_value(&mut self) -> Result<JsonValue, String> {
            self.cursor += 1;
            let mut values = std::collections::BTreeMap::new();
            self.whitespace();
            if self.input.get(self.cursor) == Some(&b'}') {
                self.cursor += 1;
                return Ok(JsonValue::Object(values));
            }
            loop {
                self.whitespace();
                let key = self.string()?;
                self.whitespace();
                if self.input.get(self.cursor) != Some(&b':') {
                    return Err("JSON object is missing a colon".to_owned());
                }
                self.cursor += 1;
                let value = self.value()?;
                if values.insert(key, value).is_some() {
                    return Err("duplicate JSON object key".to_owned());
                }
                self.whitespace();
                match self.input.get(self.cursor).copied() {
                    Some(b',') => self.cursor += 1,
                    Some(b'}') => {
                        self.cursor += 1;
                        return Ok(JsonValue::Object(values));
                    }
                    _ => return Err("JSON object is missing a separator".to_owned()),
                }
            }
        }

        fn whitespace(&mut self) {
            while self.input.get(self.cursor).is_some_and(u8::is_ascii_whitespace) {
                self.cursor += 1;
            }
        }
    }

    fn byte_utf8_width(byte: u8) -> Option<usize> {
        match byte {
            0x00..=0x7f => Some(1),
            0xc2..=0xdf => Some(2),
            0xe0..=0xef => Some(3),
            0xf0..=0xf4 => Some(4),
            _ => None,
        }
    }

    fn manifest() -> JsonValue {
        JsonParser::new(MANIFEST).parse().expect("StyleIR registry manifest is valid JSON")
    }

    fn object<'a>(
        value: &'a JsonValue,
        label: &str,
    ) -> &'a std::collections::BTreeMap<String, JsonValue> {
        value.as_object().expect(label)
    }

    fn string_field<'a>(
        value: &'a std::collections::BTreeMap<String, JsonValue>,
        key: &str,
    ) -> &'a str {
        value[key].as_str().expect("manifest field is a string")
    }

    fn number_field(value: &std::collections::BTreeMap<String, JsonValue>, key: &str) -> u64 {
        value[key].as_u64().expect("manifest field is an unsigned number")
    }

    fn string_array<'a>(value: &'a JsonValue, label: &str) -> Vec<&'a str> {
        value
            .as_array()
            .expect(label)
            .iter()
            .map(|entry| entry.as_str().expect("manifest array entry is a string"))
            .collect()
    }

    fn exact_keys(value: &JsonValue, expected: &[&str], label: &str) {
        let mut actual = object(value, label).keys().map(String::as_str).collect::<Vec<_>>();
        let mut expected = expected.to_vec();
        actual.sort_unstable();
        expected.sort_unstable();
        assert_eq!(actual, expected, "{label} fields differ");
    }

    fn decode_hex(value: &str) -> Vec<u8> {
        assert_eq!(value.len() % 2, 0, "hex vector has an odd length");
        assert_eq!(value, value.to_ascii_lowercase(), "hex vector is not canonical lowercase");
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let high = char::from(pair[0]).to_digit(16).expect("hex high nibble");
                let low = char::from(pair[1]).to_digit(16).expect("hex low nibble");
                u8::try_from((high << 4) | low).expect("hex byte")
            })
            .collect()
    }

    fn canonical_json(value: &JsonValue) -> String {
        match value {
            JsonValue::Null => String::from("null"),
            JsonValue::Bool(value) => value.to_string(),
            JsonValue::Number(value) => value.clone(),
            JsonValue::String(value) => super::json_string(value),
            JsonValue::Array(values) => {
                format!("[{}]", values.iter().map(canonical_json).collect::<Vec<_>>().join(","))
            }
            JsonValue::Object(values) => {
                format!(
                    "{{{}}}",
                    values
                        .iter()
                        .map(|(key, value)| format!(
                            "{}:{}",
                            super::json_string(key),
                            canonical_json(value)
                        ))
                        .collect::<Vec<_>>()
                        .join(",")
                )
            }
        }
    }

    fn without_manifest_digest(value: &JsonValue) -> JsonValue {
        let mut value = value.clone();
        value.as_object_mut().expect("manifest root object").remove("manifestDigest");
        value
    }

    #[expect(
        clippy::many_single_char_names,
        reason = "SHA-256 compression uses the standard eight state lanes."
    )]
    #[expect(
        clippy::too_many_lines,
        reason = "The small test-only SHA-256 implementation keeps the algorithm self-contained."
    )]
    fn sha256_hex(value: &[u8]) -> String {
        const INITIAL: [u32; 8] = [
            0x6a09_e667,
            0xbb67_ae85,
            0x3c6e_f372,
            0xa54f_f53a,
            0x510e_527f,
            0x9b05_688c,
            0x1f83_d9ab,
            0x5be0_cd19,
        ];
        const ROUND: [u32; 64] = [
            0x428a_2f98,
            0x7137_4491,
            0xb5c0_fbcf,
            0xe9b5_dba5,
            0x3956_c25b,
            0x59f1_11f1,
            0x923f_82a4,
            0xab1c_5ed5,
            0xd807_aa98,
            0x1283_5b01,
            0x2431_85be,
            0x550c_7dc3,
            0x72be_5d74,
            0x80de_b1fe,
            0x9bdc_06a7,
            0xc19b_f174,
            0xe49b_69c1,
            0xefbe_4786,
            0x0fc1_9dc6,
            0x240c_a1cc,
            0x2de9_2c6f,
            0x4a74_84aa,
            0x5cb0_a9dc,
            0x76f9_88da,
            0x983e_5152,
            0xa831_c66d,
            0xb003_27c8,
            0xbf59_7fc7,
            0xc6e0_0bf3,
            0xd5a7_9147,
            0x06ca_6351,
            0x1429_2967,
            0x27b7_0a85,
            0x2e1b_2138,
            0x4d2c_6dfc,
            0x5338_0d13,
            0x650a_7354,
            0x766a_0abb,
            0x81c2_c92e,
            0x9272_2c85,
            0xa2bf_e8a1,
            0xa81a_664b,
            0xc24b_8b70,
            0xc76c_51a3,
            0xd192_e819,
            0xd699_0624,
            0xf40e_3585,
            0x106a_a070,
            0x19a4_c116,
            0x1e37_6c08,
            0x2748_774c,
            0x34b0_bcb5,
            0x391c_0cb3,
            0x4ed8_aa4a,
            0x5b9c_ca4f,
            0x682e_6ff3,
            0x748f_82ee,
            0x78a5_636f,
            0x84c8_7814,
            0x8cc7_0208,
            0x90be_fffa,
            0xa450_6ceb,
            0xbef9_a3f7,
            0xc671_78f2,
        ];
        let bit_length = u64::try_from(value.len()).unwrap_or(u64::MAX / 8).saturating_mul(8);
        let mut padded = value.to_vec();
        padded.push(0x80);
        while padded.len() % 64 != 56 {
            padded.push(0);
        }
        padded.extend_from_slice(&bit_length.to_be_bytes());
        let mut state = INITIAL;
        for chunk in padded.chunks_exact(64) {
            let mut words = [0_u32; 64];
            for (index, word) in words[..16].iter_mut().enumerate() {
                let offset = index * 4;
                *word = u32::from_be_bytes([
                    chunk[offset],
                    chunk[offset + 1],
                    chunk[offset + 2],
                    chunk[offset + 3],
                ]);
            }
            for index in 16..64 {
                let first = words[index - 15].rotate_right(7)
                    ^ words[index - 15].rotate_right(18)
                    ^ (words[index - 15] >> 3);
                let second = words[index - 2].rotate_right(17)
                    ^ words[index - 2].rotate_right(19)
                    ^ (words[index - 2] >> 10);
                words[index] = words[index - 16]
                    .wrapping_add(first)
                    .wrapping_add(words[index - 7])
                    .wrapping_add(second);
            }
            let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
            for index in 0..64 {
                let choice = (e & f) ^ ((!e) & g);
                let majority = (a & b) ^ (a & c) ^ (b & c);
                let first = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
                let second = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
                let temp1 = h
                    .wrapping_add(first)
                    .wrapping_add(choice)
                    .wrapping_add(ROUND[index])
                    .wrapping_add(words[index]);
                let temp2 = second.wrapping_add(majority);
                h = g;
                g = f;
                f = e;
                e = d.wrapping_add(temp1);
                d = c;
                c = b;
                b = a;
                a = temp1.wrapping_add(temp2);
            }
            state[0] = state[0].wrapping_add(a);
            state[1] = state[1].wrapping_add(b);
            state[2] = state[2].wrapping_add(c);
            state[3] = state[3].wrapping_add(d);
            state[4] = state[4].wrapping_add(e);
            state[5] = state[5].wrapping_add(f);
            state[6] = state[6].wrapping_add(g);
            state[7] = state[7].wrapping_add(h);
        }
        state.iter().fold(String::with_capacity(64), |mut output, word| {
            let _ = write!(output, "{word:08x}");
            output
        })
    }

    fn core_entry(
        id: u32,
        name: &str,
        schema: StyleValueType,
        value: StyleValue,
    ) -> StyleRegistryEntry {
        StyleRegistryEntry::new(
            StylePropertyId::new(id).expect("id"),
            STYLE_CORE_NAMESPACE,
            name,
            schema,
            value,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect("entry")
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut output, byte| {
            let _ = write!(output, "{byte:02x}");
            output
        })
    }

    fn golden_registry() -> StyleRegistry {
        let extension_id = STYLE_PROPERTY_ID_EXTENSION_MIN + 1;
        StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                core_entry(1, "enabled", StyleValueType::Boolean, StyleValue::Boolean(false)),
                core_entry(
                    2,
                    "integer",
                    StyleValueType::integer(-10, 10).expect("integer"),
                    StyleValue::Integer(-3),
                ),
                core_entry(
                    3,
                    "fixed",
                    StyleValueType::fixed_point(3, -10_000, 10_000).expect("fixed"),
                    StyleValue::fixed_point(1_234, 3),
                ),
                core_entry(
                    4,
                    "fraction",
                    StyleValueType::fraction(100, -100, 100).expect("fraction"),
                    StyleValue::fraction(-3, 7),
                ),
                core_entry(
                    5,
                    "width",
                    StyleValueType::length(),
                    StyleValue::Length(LayoutLength::Percent(5_000)),
                ),
                core_entry(
                    6,
                    "color",
                    StyleValueType::Color,
                    StyleValue::Color(PaintColor::rgba(1, 2, 3, 4)),
                ),
                core_entry(
                    7,
                    "label",
                    StyleValueType::text(32).expect("text"),
                    StyleValue::text("hello"),
                ),
                core_entry(
                    8,
                    "bytes",
                    StyleValueType::bytes(4).expect("bytes"),
                    StyleValue::bytes([1, 2, 3]),
                ),
                core_entry(
                    9,
                    "mode",
                    StyleValueType::enumeration(["off", "on"]).expect("enum"),
                    StyleValue::enum_member("on"),
                ),
                core_entry(
                    10,
                    "semantic-color",
                    StyleValueType::SemanticColor,
                    StyleValue::SemanticColor(StyleSemanticColor::token("accent").expect("token")),
                ),
                StyleRegistryEntry::new(
                    StylePropertyId::new(extension_id).expect("extension id"),
                    "plugin.alpha",
                    "enabled",
                    StyleValueType::Boolean,
                    StyleValue::Boolean(true),
                    StyleInheritance::Inherited,
                    StyleFallbackCategory::EnhancedCell,
                )
                .expect("extension"),
            ],
            [StyleExtensionRange::new("plugin.alpha", extension_id, extension_id + 1)
                .expect("range")],
        )
        .expect("golden registry")
    }

    #[test]
    fn metadata_is_sorted_and_duplicates_reject() {
        let registry = StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                core_entry(2, "visible", StyleValueType::Boolean, StyleValue::Boolean(true)),
                core_entry(
                    1,
                    "background",
                    StyleValueType::Color,
                    StyleValue::Color(PaintColor::rgb(1, 2, 3)),
                ),
            ],
            [],
        )
        .expect("registry");
        assert_eq!(registry.entries()[0].id().get(), 1);
        let duplicate_id = StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                core_entry(1, "one", StyleValueType::Boolean, StyleValue::Boolean(false)),
                core_entry(1, "two", StyleValueType::Boolean, StyleValue::Boolean(false)),
            ],
            [],
        )
        .expect_err("duplicate id");
        assert_eq!(duplicate_id.kind(), StyleRegistryErrorKind::DuplicatePropertyId);
        let duplicate_name = StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                core_entry(1, "same", StyleValueType::Boolean, StyleValue::Boolean(false)),
                core_entry(2, "same", StyleValueType::Boolean, StyleValue::Boolean(true)),
            ],
            [],
        )
        .expect_err("duplicate name");
        assert_eq!(duplicate_name.kind(), StyleRegistryErrorKind::DuplicatePropertyName);
    }

    #[test]
    fn schemas_validate_enum_numeric_and_canonical_lengths() {
        let enum_schema = StyleValueType::enumeration(["off", "on"]).expect("enum");
        let entry = core_entry(1, "mode", enum_schema, StyleValue::enum_member("on"));
        assert_eq!(entry.value_type().enum_values().expect("values"), ["off", "on"]);
        let wrong = StyleRegistryEntry::new(
            StylePropertyId::new(2).expect("id"),
            STYLE_CORE_NAMESPACE,
            "mode",
            StyleValueType::enumeration(["off", "on"]).expect("enum"),
            StyleValue::enum_member("other"),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect_err("unknown enum");
        assert_eq!(wrong.kind(), StyleRegistryErrorKind::SchemaMismatch);
        assert!(
            StyleRegistryEntry::new(
                StylePropertyId::new(3).expect("id"),
                STYLE_CORE_NAMESPACE,
                "width",
                StyleValueType::length(),
                StyleValue::Length(LayoutLength::Fixed(crate::style_ir::MAX_STYLE_DIMENSION + 1)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell
            )
            .is_err()
        );
        assert!(
            StyleRegistryEntry::new(
                StylePropertyId::new(4).expect("id"),
                STYLE_CORE_NAMESPACE,
                "percent",
                StyleValueType::length(),
                StyleValue::Length(LayoutLength::Percent(
                    crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS + 1
                )),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell
            )
            .is_err()
        );
        assert!(
            StyleRegistryEntry::new(
                StylePropertyId::new(5).expect("id"),
                STYLE_CORE_NAMESPACE,
                "flex",
                StyleValueType::length(),
                StyleValue::Length(LayoutLength::Flex {
                    grow: crate::style_ir::MAX_STYLE_FLEX_WEIGHT + 1,
                    shrink: 0,
                }),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            )
            .is_err()
        );
    }

    #[test]
    fn numeric_values_are_lossless_and_distinct_in_generated_metadata() {
        let registry = StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                core_entry(
                    1,
                    "integer",
                    StyleValueType::integer(i64::MIN, i64::MAX).expect("integer"),
                    StyleValue::Integer(i64::MAX),
                ),
                core_entry(
                    2,
                    "fixed",
                    StyleValueType::fixed_point(3, -10_000, 10_000).expect("fixed"),
                    StyleValue::fixed_point(-1_234, 3),
                ),
                core_entry(
                    3,
                    "fraction",
                    StyleValueType::fraction(u64::MAX, i64::MIN, i64::MAX).expect("fraction"),
                    StyleValue::fraction(i64::MIN, u64::MAX),
                ),
            ],
            [],
        )
        .expect("registry");
        let metadata = registry.frontend_metadata().expect("metadata");
        assert!(metadata.contains("value: \"9223372036854775807\""));
        assert!(metadata.contains("kind: \"fixed-point\""));
        assert!(metadata.contains("kind: \"fraction\""));
        let bytes = registry.canonical_bytes().expect("bytes");
        assert_eq!(StyleRegistry::from_bytes(&bytes).expect("round trip"), registry);
    }

    #[test]
    fn context_metadata_and_semantic_colors_are_canonical_registry_fields() {
        let context = core_entry(1, "hover", StyleValueType::Boolean, StyleValue::Boolean(false))
            .with_context(
                StyleCatalogAccess::ContextOnly,
                StyleCatalogDependency::State,
                StyleContextUnknownPolicy::Inactive,
                StyleContextGeneration::Frame,
            )
            .expect("context metadata");
        assert!(context.is_context_only());
        assert_eq!(context.dependency(), StyleCatalogDependency::State);
        assert_eq!(context.unknown_policy(), StyleContextUnknownPolicy::Inactive);
        assert_eq!(context.generation(), StyleContextGeneration::Frame);

        let color = core_entry(
            2,
            "color",
            StyleValueType::SemanticColor,
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
        );
        let token = core_entry(
            3,
            "background-color",
            StyleValueType::SemanticColor,
            StyleValue::SemanticColor(StyleSemanticColor::token("canvas").expect("token")),
        );
        let explicit = core_entry(
            4,
            "explicit-color",
            StyleValueType::SemanticColor,
            StyleValue::Color(PaintColor::rgba(1, 2, 3, 4)),
        );
        let registry = StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [context, color, token, explicit],
            [],
        )
        .expect("registry");
        let bytes = registry.canonical_bytes().expect("canonical bytes");
        assert_eq!(StyleRegistry::from_bytes(&bytes).expect("round trip"), registry);
        let metadata = registry.frontend_metadata().expect("frontend metadata");
        assert!(metadata.contains("kind: \"semantic-color\""));
        assert!(metadata.contains("terminal-default"));
        assert!(metadata.contains("name: \"canvas\""));

        let invalid = core_entry(4, "invalid", StyleValueType::Boolean, StyleValue::Boolean(false))
            .with_context(
                StyleCatalogAccess::Authorable,
                StyleCatalogDependency::State,
                StyleContextUnknownPolicy::Inactive,
                StyleContextGeneration::Frame,
            )
            .expect_err("authorable runtime metadata");
        assert_eq!(invalid.kind(), StyleRegistryErrorKind::ConflictingProperty);
    }

    #[test]
    fn extension_ranges_require_the_same_stable_owner() {
        assert!(
            StyleExtensionRange::new(
                STYLE_CORE_NAMESPACE,
                STYLE_PROPERTY_ID_EXTENSION_MIN,
                STYLE_PROPERTY_ID_EXTENSION_MIN + 1,
            )
            .is_err()
        );
        assert!(
            StyleRegistryEntry::new(
                StylePropertyId::new(STYLE_PROPERTY_ID_EXTENSION_MIN).expect("id"),
                STYLE_CORE_NAMESPACE,
                "impersonated",
                StyleValueType::Boolean,
                StyleValue::Boolean(false),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            )
            .is_err()
        );
        let range = StyleExtensionRange::new(
            "plugin.alpha",
            STYLE_PROPERTY_ID_EXTENSION_MIN,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 2,
        )
        .expect("range");
        let entry = StyleRegistryEntry::new(
            StylePropertyId::new(STYLE_PROPERTY_ID_EXTENSION_MIN + 1).expect("id"),
            "plugin.alpha",
            "value",
            StyleValueType::Boolean,
            StyleValue::Boolean(false),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect("entry");
        assert_eq!(
            StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [entry.clone()], [])
                .expect_err("unreserved")
                .kind(),
            StyleRegistryErrorKind::UnknownProperty
        );
        let registry =
            StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [entry], [range.clone()])
                .expect("owned");
        assert_eq!(registry.extension_ranges()[0].namespace(), "plugin.alpha");
        let bytes = registry.canonical_bytes().expect("extension bytes");
        assert_eq!(StyleRegistry::from_bytes(&bytes).expect("extension round trip"), registry);
        let wrong_owner = StyleRegistryEntry::new(
            StylePropertyId::new(STYLE_PROPERTY_ID_EXTENSION_MIN + 1).expect("id"),
            "plugin.beta",
            "other",
            StyleValueType::Boolean,
            StyleValue::Boolean(false),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect("entry");
        assert_eq!(
            StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [wrong_owner], [range])
                .expect_err("owner conflict")
                .kind(),
            StyleRegistryErrorKind::ExtensionOwnershipConflict
        );
        let overlap = StyleExtensionRange::new(
            "plugin.beta",
            STYLE_PROPERTY_ID_EXTENSION_MIN + 2,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 4,
        )
        .expect("range");
        let first = StyleExtensionRange::new(
            "plugin.alpha",
            STYLE_PROPERTY_ID_EXTENSION_MIN,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 2,
        )
        .expect("range");
        assert_eq!(
            StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, [], [first, overlap])
                .expect_err("overlap")
                .kind(),
            StyleRegistryErrorKind::ExtensionRangeOverlap
        );
    }

    #[test]
    fn version_compatibility_is_minor_forward_only() {
        let supported = StyleRegistry::new(Revision::new(0, 2), [], []).expect("registry");
        assert!(supported.supports_revision(Revision::new(0, 1)));
        assert!(!supported.supports_revision(Revision::new(0, 3)));
        assert!(!supported.supports_revision(Revision::new(1, 0)));
    }

    #[test]
    fn aggregate_budget_rejects_before_encoding_and_decode_allocation() {
        let schema = StyleValueType::text(MAX_STYLE_INITIAL_VALUE_BYTES).expect("schema");
        let value = "x".repeat(MAX_STYLE_INITIAL_VALUE_BYTES);
        let entries = (0..70_u32).map(|id| {
            core_entry(
                id + 1,
                &format!("text-{id}"),
                schema.clone(),
                StyleValue::text(value.clone()),
            )
        });
        assert_eq!(
            StyleRegistry::new(CURRENT_STYLE_REGISTRY_REVISION, entries, [])
                .expect_err("budget")
                .kind(),
            StyleRegistryErrorKind::LimitExceeded
        );
        let registry = StyleRegistry::new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [core_entry(1, "enabled", StyleValueType::Boolean, StyleValue::Boolean(false))],
            [],
        )
        .expect("registry");
        let mut bytes = registry.canonical_bytes().expect("bytes");
        bytes[10..14].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(
            StyleRegistry::from_bytes(&bytes).expect_err("header").kind(),
            StyleRegistryErrorKind::LimitExceeded
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "The closed-schema manifest test keeps every contract field in one audit."
    )]
    fn frontend_metadata_is_deterministic_and_manifest_bound() {
        let registry = golden_registry();
        let metadata = registry.frontend_metadata().expect("metadata");
        assert_eq!(metadata, registry.frontend_metadata().expect("repeat"));
        assert!(metadata.contains("export type StyleValueType"));
        assert!(metadata.contains("initialValue: { kind: \"boolean\", value: false }"));
        assert!(metadata.contains("kind: \"fixed-point\""));
        assert!(metadata.contains("kind: \"fraction\""));
        let parsed = manifest();
        exact_keys(
            &parsed,
            &[
                "binary",
                "contractId",
                "digestScope",
                "frontend",
                "hashAlgorithm",
                "manifestDigest",
                "numericSemantics",
                "revision",
                "vectors",
            ],
            "StyleIR registry manifest",
        );
        let root = object(&parsed, "StyleIR registry manifest");
        assert_eq!(string_field(root, "contractId"), "sytui.style-registry");
        assert_eq!(string_field(root, "revision"), "0.3");
        assert_eq!(string_field(root, "hashAlgorithm"), "sha256");
        assert_eq!(string_field(root, "digestScope"), "canonical-json-with-manifestDigest-omitted");
        assert_eq!(string_field(root, "manifestDigest"), STYLE_REGISTRY_MANIFEST_DIGEST);
        assert_eq!(
            sha256_hex(canonical_json(&without_manifest_digest(&parsed)).as_bytes()),
            STYLE_REGISTRY_MANIFEST_DIGEST
        );

        let binary = root.get("binary").expect("binary manifest");
        exact_keys(
            binary,
            &[
                "endianness",
                "entryOrder",
                "fallbackTags",
                "accessTags",
                "dependencyTags",
                "generationTags",
                "headerOrder",
                "initialValueOrder",
                "inheritanceTags",
                "lengthTags",
                "magic",
                "ordering",
                "rangeOrder",
                "semanticColorTags",
                "unknownPolicyTags",
                "valueTypeOrder",
                "valueTypeTags",
            ],
            "binary manifest",
        );
        let binary_object = object(binary, "binary manifest");
        assert_eq!(string_field(binary_object, "magic"), "SYRG");
        assert_eq!(string_field(binary_object, "endianness"), "little");
        assert_eq!(
            string_array(binary_object.get("headerOrder").expect("header order"), "header order"),
            vec!["magic:u8[4]", "major:u16", "minor:u16", "rangeCount:u16", "entryCount:u32"]
        );
        assert_eq!(
            string_array(binary_object.get("rangeOrder").expect("range order"), "range order"),
            vec!["start:u32", "end:u32", "namespace:utf8"]
        );
        assert_eq!(
            string_array(binary_object.get("entryOrder").expect("entry order"), "entry order"),
            vec![
                "id:u32",
                "namespace:utf8",
                "name:utf8",
                "valueType",
                "initialValue",
                "inheritance:u8",
                "fallback:u8",
                "access:u8",
                "dependency:u8",
                "unknownPolicy:u8",
                "generation:u8"
            ]
        );
        let tags = binary_object.get("valueTypeTags").expect("value type tags");
        exact_keys(
            tags,
            &[
                "boolean",
                "bytes",
                "color",
                "enum",
                "fixed-point",
                "fraction",
                "integer",
                "length",
                "semantic-color",
                "text",
            ],
            "value type tags",
        );
        let tag_object = object(tags, "value type tags");
        for (name, expected) in [
            ("boolean", 0),
            ("integer", 1),
            ("fixed-point", 2),
            ("fraction", 3),
            ("length", 4),
            ("color", 5),
            ("text", 6),
            ("bytes", 7),
            ("enum", 8),
            ("semantic-color", 9),
        ] {
            assert_eq!(number_field(tag_object, name), expected);
        }
        let length_tags = binary_object.get("lengthTags").expect("length tags");
        exact_keys(length_tags, &["auto", "fixed", "flex", "percent"], "length tags");
        let length_tag_object = object(length_tags, "length tags");
        for (name, expected) in [("fixed", 0), ("percent", 1), ("auto", 2), ("flex", 3)] {
            assert_eq!(number_field(length_tag_object, name), expected);
        }
        let semantic_color_tags =
            binary_object.get("semanticColorTags").expect("semantic color tags");
        exact_keys(semantic_color_tags, &["terminal-default", "token"], "semantic color tags");
        let semantic_color_tag_object = object(semantic_color_tags, "semantic color tags");
        assert_eq!(number_field(semantic_color_tag_object, "terminal-default"), 0);
        assert_eq!(number_field(semantic_color_tag_object, "token"), 1);
        let access_tags = binary_object.get("accessTags").expect("access tags");
        exact_keys(access_tags, &["authorable", "context-only"], "access tags");
        let access_tag_object = object(access_tags, "access tags");
        assert_eq!(number_field(access_tag_object, "authorable"), 0);
        assert_eq!(number_field(access_tag_object, "context-only"), 1);
        let dependency_tags = binary_object.get("dependencyTags").expect("dependency tags");
        exact_keys(
            dependency_tags,
            &["none", "state", "viewport", "container", "capability", "route", "reduced-motion"],
            "dependency tags",
        );
        let dependency_tag_object = object(dependency_tags, "dependency tags");
        for (name, expected) in [
            ("none", 0),
            ("state", 1),
            ("viewport", 2),
            ("container", 3),
            ("capability", 4),
            ("route", 5),
            ("reduced-motion", 6),
        ] {
            assert_eq!(number_field(dependency_tag_object, name), expected);
        }
        let unknown_policy_tags =
            binary_object.get("unknownPolicyTags").expect("unknown policy tags");
        exact_keys(unknown_policy_tags, &["inactive", "not-applicable"], "unknown policy tags");
        let unknown_policy_tag_object = object(unknown_policy_tags, "unknown policy tags");
        assert_eq!(number_field(unknown_policy_tag_object, "inactive"), 0);
        assert_eq!(number_field(unknown_policy_tag_object, "not-applicable"), 1);
        let generation_tags = binary_object.get("generationTags").expect("generation tags");
        exact_keys(
            generation_tags,
            &["static", "frame", "viewport", "container", "capability-profile", "route-session"],
            "generation tags",
        );
        let generation_tag_object = object(generation_tags, "generation tags");
        for (name, expected) in [
            ("static", 0),
            ("frame", 1),
            ("viewport", 2),
            ("container", 3),
            ("capability-profile", 4),
            ("route-session", 5),
        ] {
            assert_eq!(number_field(generation_tag_object, name), expected);
        }
        let inheritance_tags = binary_object.get("inheritanceTags").expect("inheritance tags");
        exact_keys(inheritance_tags, &["inherited", "not-inherited"], "inheritance tags");
        let inheritance_tag_object = object(inheritance_tags, "inheritance tags");
        assert_eq!(number_field(inheritance_tag_object, "inherited"), 0);
        assert_eq!(number_field(inheritance_tag_object, "not-inherited"), 1);
        let fallback_tags = binary_object.get("fallbackTags").expect("fallback tags");
        exact_keys(
            fallback_tags,
            &["cell", "composited-media", "enhanced-cell", "media", "unsupported"],
            "fallback tags",
        );
        let fallback_tag_object = object(fallback_tags, "fallback tags");
        for (name, expected) in [
            ("composited-media", 0),
            ("media", 1),
            ("enhanced-cell", 2),
            ("cell", 3),
            ("unsupported", 4),
        ] {
            assert_eq!(number_field(fallback_tag_object, name), expected);
        }
        let value_type_order = binary_object.get("valueTypeOrder").expect("value type order");
        exact_keys(
            value_type_order,
            &[
                "boolean",
                "bytes",
                "color",
                "enum",
                "fixed-point",
                "fraction",
                "integer",
                "length",
                "semantic-color",
                "text",
            ],
            "value type order",
        );
        let value_type_order_object = object(value_type_order, "value type order");
        for (name, fields) in [
            ("boolean", vec![]),
            ("integer", vec!["min:i64", "max:i64"]),
            ("fixed-point", vec!["scale:u8", "minRaw:i64", "maxRaw:i64"]),
            ("fraction", vec!["maxDenominator:u64", "minNumerator:i64", "maxNumerator:i64"]),
            ("length", vec!["maxFixed:u32", "maxPercent:u32", "maxFlexWeight:u32"]),
            ("color", vec![]),
            ("semantic-color", vec![]),
            ("text", vec!["maxBytes:u32"]),
            ("bytes", vec!["maxBytes:u32"]),
            ("enum", vec!["count:u16", "values:utf8[]"]),
        ] {
            assert_eq!(string_array(&value_type_order_object[name], "value type fields"), fields);
        }
        let initial_value_order =
            binary_object.get("initialValueOrder").expect("initial value order");
        exact_keys(
            initial_value_order,
            &[
                "boolean",
                "bytes",
                "color",
                "enum",
                "fixed-point",
                "fraction",
                "integer",
                "length",
                "semantic-color",
                "text",
            ],
            "initial value order",
        );
        let initial_value_order_object = object(initial_value_order, "initial value order");
        for (name, fields) in [
            ("boolean", vec!["value:u8"]),
            ("integer", vec!["value:i64"]),
            ("fixed-point", vec!["raw:i64", "scale:u8"]),
            ("fraction", vec!["numerator:i64", "denominator:u64"]),
            ("length", vec!["lengthTag:u8", "tag-payload"]),
            ("color", vec!["red:u8", "green:u8", "blue:u8", "alpha:u8"]),
            ("semantic-color", vec!["semanticColorTag:u8", "token:utf8 when tag=token"]),
            ("text", vec!["length:u32", "bytes:utf8"]),
            ("bytes", vec!["length:u32", "bytes:u8[]"]),
            ("enum", vec!["length:u32", "bytes:utf8"]),
        ] {
            assert_eq!(
                string_array(&initial_value_order_object[name], "initial value fields"),
                fields
            );
        }
        let ordering = binary_object.get("ordering").expect("ordering");
        exact_keys(ordering, &["entries", "ranges"], "ordering");
        let ordering_object = object(ordering, "ordering");
        assert_eq!(string_field(ordering_object, "entries"), "ascending id");
        assert_eq!(string_field(ordering_object, "ranges"), "ascending start then end");
        let frontend = root.get("frontend").expect("frontend manifest");
        exact_keys(
            frontend,
            &["declarationSource", "integerEncoding", "numericEncoding"],
            "frontend manifest",
        );
        let frontend_object = object(frontend, "frontend manifest");
        assert_eq!(string_field(frontend_object, "declarationSource"), "rust-registry");
        assert_eq!(string_field(frontend_object, "integerEncoding"), "canonical-decimal-string");
        assert_eq!(string_field(frontend_object, "numericEncoding"), "discriminated-raw-values");
        let semantics = root.get("numericSemantics").expect("numeric semantics");
        exact_keys(semantics, &["fixed-point", "fraction"], "numeric semantics");
        let semantics_object = object(semantics, "numeric semantics");
        assert_eq!(
            string_field(semantics_object, "fixed-point"),
            "value = raw / 10^scale; raw remains signed i64"
        );
        assert_eq!(
            string_field(semantics_object, "fraction"),
            "value = numerator / denominator; denominator must be positive u64"
        );

        let vectors = root["vectors"].as_array().expect("manifest vectors");
        assert_eq!(vectors.len(), 1);
        let vector = &vectors[0];
        exact_keys(
            vector,
            &[
                "canonicalBytesHex",
                "canonicalBytesSha256",
                "frontendMetadataSha256",
                "frontendMetadataUtf8Hex",
                "id",
                "revision",
            ],
            "StyleIR registry vector",
        );
        let vector_object = object(vector, "StyleIR registry vector");
        assert_eq!(string_field(vector_object, "id"), "all-value-kinds");
        assert_eq!(string_field(vector_object, "revision"), "0.3");
        let binary_bytes = decode_hex(string_field(vector_object, "canonicalBytesHex"));
        let frontend_bytes = decode_hex(string_field(vector_object, "frontendMetadataUtf8Hex"));
        assert_eq!(hex(&binary_bytes), string_field(vector_object, "canonicalBytesHex"));
        assert_eq!(hex(&frontend_bytes), string_field(vector_object, "frontendMetadataUtf8Hex"));
        assert_eq!(sha256_hex(&binary_bytes), string_field(vector_object, "canonicalBytesSha256"));
        assert_eq!(
            sha256_hex(&frontend_bytes),
            string_field(vector_object, "frontendMetadataSha256")
        );
        assert_eq!(binary_bytes, registry.canonical_bytes().expect("golden bytes"));
        assert_eq!(frontend_bytes, metadata.as_bytes());
        assert_eq!(StyleRegistry::from_bytes(&binary_bytes).expect("golden decode"), registry);
    }
}
