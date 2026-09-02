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
pub const CURRENT_STYLE_REGISTRY_REVISION: Revision = Revision::new(0, 1);
/// SHA-256 digest of the checked-in registry manifest's canonical contents.
pub const STYLE_REGISTRY_MANIFEST_DIGEST: &str =
    "7a58026d1a3632e0a6d37824943e8294b93ea5d26926f456e130f7abb2c273f9";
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

    fn validate(&self) -> Result<(), StyleRegistryError> {
        match self {
            Self::Boolean | Self::Color => Ok(()),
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
            Self::Text(_) => StyleValueKind::Text,
            Self::Bytes(_) => StyleValueKind::Bytes,
            Self::Enum(_) => StyleValueKind::Enum,
        }
    }

    fn validate_against(&self, schema: &StyleValueType) -> Result<(), StyleRegistryError> {
        if self.kind() != schema.kind() {
            return Err(schema_mismatch("value kind does not match schema"));
        }
        match (self, schema) {
            (Self::Boolean(_), StyleValueType::Boolean)
            | (Self::Color(_), StyleValueType::Color) => Ok(()),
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
        validate_property_name(&name)?;
        value_type.validate()?;
        initial_value.validate_against(&value_type)?;
        Ok(Self { id, namespace, name, value_type, initial_value, inheritance, fallback })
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

    /// Return the inheritance rule.
    pub const fn inheritance(&self) -> StyleInheritance {
        self.inheritance
    }

    /// Return the lower-tier fallback category.
    pub const fn fallback(&self) -> StyleFallbackCategory {
        self.fallback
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
    const fn as_str(self) -> &'static str {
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
        }
        for pair in self.extension_ranges.windows(2) {
            if ranges_overlap(pair[0].start(), pair[0].end(), pair[1].start(), pair[1].end()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionRangeOverlap,
                    "style extension ranges overlap",
                ));
            }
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
            write_value(&mut writer, entry.initial_value());
            writer.u8(inheritance_tag(entry.inheritance));
            writer.u8(fallback_tag(entry.fallback));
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
        let minimum = 14_usize
            .checked_add(
                range_count
                    .checked_mul(12)
                    .ok_or_else(|| limit_error("style registry size overflow"))?,
            )
            .and_then(|value| value.checked_add(entry_count.checked_mul(12).unwrap_or(usize::MAX)))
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
            entries.push(StyleRegistryEntry::new(
                id,
                namespace,
                name,
                value_type,
                initial_value,
                inheritance,
                fallback,
            )?);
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
        output.push_str("export type StyleValueType =\n  | { readonly kind: \"boolean\" }\n  | { readonly kind: \"integer\"; readonly min: string; readonly max: string }\n  | { readonly kind: \"fixed-point\"; readonly scale: number; readonly minRaw: string; readonly maxRaw: string }\n  | { readonly kind: \"fraction\"; readonly maxDenominator: string; readonly minNumerator: string; readonly maxNumerator: string }\n  | { readonly kind: \"length\"; readonly maxFixed: number; readonly maxPercent: number; readonly maxFlexWeight: number }\n  | { readonly kind: \"color\" }\n  | { readonly kind: \"text\"; readonly maxBytes: number }\n  | { readonly kind: \"bytes\"; readonly maxBytes: number }\n  | { readonly kind: \"enum\"; readonly values: readonly string[] };\n");
        output.push_str("export type StyleInitialValue =\n  | { readonly kind: \"boolean\"; readonly value: boolean }\n  | { readonly kind: \"integer\"; readonly value: string }\n  | { readonly kind: \"fixed-point\"; readonly raw: string; readonly scale: number }\n  | { readonly kind: \"fraction\"; readonly numerator: string; readonly denominator: string }\n  | { readonly kind: \"length\"; readonly value: StyleLengthValue }\n  | { readonly kind: \"color\"; readonly value: { readonly red: number; readonly green: number; readonly blue: number; readonly alpha: number } }\n  | { readonly kind: \"text\"; readonly value: string }\n  | { readonly kind: \"bytes\"; readonly value: readonly number[] }\n  | { readonly kind: \"enum\"; readonly value: string };\n");
        output.push_str("export interface StylePropertyMetadata { readonly id: number; readonly namespace: string; readonly name: string; readonly valueType: StyleValueType; readonly initialValue: StyleInitialValue; readonly inheritance: \"inherited\" | \"not-inherited\"; readonly fallback: \"composited-media\" | \"media\" | \"enhanced-cell\" | \"cell\" | \"unsupported\" }\n");
        output.push_str("export const STYLE_PROPERTIES: readonly StylePropertyMetadata[] = [\n");
        for entry in &self.entries {
            let _ = writeln!(
                output,
                "  {{ id: {}, namespace: {}, name: {}, valueType: {}, initialValue: {}, inheritance: {:?}, fallback: {:?} }},",
                entry.id().get(),
                json_string(entry.namespace()),
                json_string(entry.name()),
                schema_literal(entry.value_type()),
                value_literal(entry.initial_value()),
                entry.inheritance.as_str(),
                entry.fallback.as_str()
            );
        }
        output.push_str("] as const;\n");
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
            add_size(&mut size, value_size(entry.initial_value())?)?;
            add_size(&mut size, 2)?;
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
        StyleValueType::Boolean | StyleValueType::Color => 1,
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

fn value_size(value: &StyleValue) -> Result<usize, StyleRegistryError> {
    Ok(match value {
        StyleValue::Boolean(_) => 1,
        StyleValue::Integer(_) => 8,
        StyleValue::FixedPoint { .. } => 9,
        StyleValue::Fraction { .. } => 16,
        StyleValue::Length(value) => match value {
            LayoutLength::Fixed(_) | LayoutLength::Percent(_) => 5,
            LayoutLength::Auto => 1,
            LayoutLength::Flex { .. } => 9,
        },
        StyleValue::Color(_) => 4,
        StyleValue::Text(value) | StyleValue::Enum(value) => string_size(value)?,
        StyleValue::Bytes(value) => 4_usize
            .checked_add(value.len())
            .ok_or_else(|| limit_error("style byte size overflow"))?,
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
    });
    match value_type {
        StyleValueType::Boolean | StyleValueType::Color => {}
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

fn write_value(writer: &mut Writer, value: &StyleValue) {
    match value {
        StyleValue::Boolean(value) => writer.u8(u8::from(*value)),
        StyleValue::Integer(value) => writer.i64(*value),
        StyleValue::FixedPoint { raw, scale } => {
            writer.i64(*raw);
            writer.u8(*scale);
        }
        StyleValue::Fraction { numerator, denominator } => {
            writer.i64(*numerator);
            writer.u64(*denominator);
        }
        StyleValue::Length(value) => write_length(writer, *value),
        StyleValue::Color(value) => {
            writer.u8(value.red);
            writer.u8(value.green);
            writer.u8(value.blue);
            writer.u8(value.alpha);
        }
        StyleValue::Text(value) | StyleValue::Enum(value) => writer.string(value),
        StyleValue::Bytes(value) => {
            writer.u32(u32::try_from(value.len()).unwrap_or(u32::MAX));
            writer.bytes(value);
        }
    }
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

fn value_literal(value: &StyleValue) -> String {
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
        StyleValue::Color(value) => format!(
            "{{ kind: \"color\", value: {{ red: {}, green: {}, blue: {}, alpha: {} }} }}",
            value.red, value.green, value.blue, value.alpha
        ),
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

    fn manifest_field<'a>(manifest: &'a str, key: &str) -> &'a str {
        let marker = format!("\"{key}\": \"");
        let start = manifest.find(&marker).expect("manifest field") + marker.len();
        let rest = &manifest[start..];
        let end = rest.find('"').expect("manifest field end");
        &rest[..end]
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
    fn extension_ranges_require_the_same_stable_owner() {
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
    fn frontend_metadata_is_deterministic_and_manifest_bound() {
        let registry = golden_registry();
        let metadata = registry.frontend_metadata().expect("metadata");
        assert_eq!(metadata, registry.frontend_metadata().expect("repeat"));
        assert!(metadata.contains("export type StyleValueType"));
        assert!(metadata.contains("initialValue: { kind: \"boolean\", value: false }"));
        assert!(metadata.contains("kind: \"fixed-point\""));
        assert!(metadata.contains("kind: \"fraction\""));
        let manifest = include_str!("../../../spec/sytui/styleir-registry.json");
        assert!(manifest.contains("\"contractId\": \"sytui.style-registry\""));
        assert!(manifest.contains("\"revision\": \"0.1\""));
        assert!(manifest.contains("\"valueTypeTags\": {"));
        assert_eq!(manifest_field(manifest, "manifestDigest"), STYLE_REGISTRY_MANIFEST_DIGEST);
        assert_eq!(
            hex(registry.canonical_bytes().expect("bytes").as_slice()),
            manifest_field(manifest, "canonicalBytesHex")
        );
        assert_eq!(hex(metadata.as_bytes()), manifest_field(manifest, "frontendMetadataUtf8Hex"));
        let digest = manifest_field(manifest, "manifestDigest");
        assert_eq!(digest.len(), 64);
        assert!(digest.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }
}
