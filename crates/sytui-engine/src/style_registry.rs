//! Canonical, versioned metadata for `StyleIR` properties.
//!
//! The registry is the native source of truth for property identity and
//! admission metadata.  Frontends may consume the generated declaration
//! text, but they do not define property names, values, inheritance, or
//! fallback behavior.

use std::{fmt, fmt::Write as _, str};

use sytui_protocol::{Revision, RevisionError};

use crate::{LayoutLength, PaintColor};

/// Magic bytes at the start of a canonical `StyleIR` registry payload.
pub const STYLE_REGISTRY_MAGIC: [u8; 4] = *b"SYRG";
/// Registry revision currently emitted by the engine.
pub const CURRENT_STYLE_REGISTRY_REVISION: Revision = Revision::new(0, 1);
/// Alias for callers that refer to the registry's version explicitly.
pub type StyleRegistryRevision = Revision;

/// The lowest valid property identifier.
pub const STYLE_PROPERTY_ID_MIN: u32 = 1;
/// The highest identifier reserved for core properties.
pub const STYLE_PROPERTY_ID_CORE_MAX: u32 = 0x7fff_ffff;
/// The first identifier available to an explicitly reserved extension range.
pub const STYLE_PROPERTY_ID_EXTENSION_MIN: u32 = 0x8000_0000;
/// The highest representable property identifier.
pub const STYLE_PROPERTY_ID_MAX: u32 = u32::MAX;
/// Maximum number of properties in one registry.
pub const MAX_STYLE_REGISTRY_ENTRIES: usize = 65_536;
/// Maximum number of reserved extension ranges in one registry.
pub const MAX_STYLE_EXTENSION_RANGES: usize = 256;
/// Maximum UTF-8 bytes in one property name.
pub const MAX_STYLE_PROPERTY_NAME_BYTES: usize = 128;
/// Maximum UTF-8 bytes in one string-valued initial value.
pub const MAX_STYLE_INITIAL_VALUE_BYTES: usize = 4_096;
/// Maximum bytes in one binary-valued initial value.
pub const MAX_STYLE_INITIAL_BYTES: usize = 4_096;

/// Classification for a registry construction or decoding failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleRegistryErrorKind {
    /// A registry or requested revision cannot be consumed.
    IncompatibleRevision,
    /// A property identifier is zero or outside its permitted range.
    InvalidPropertyId,
    /// A property name is empty, oversized, or contains forbidden characters.
    InvalidPropertyName,
    /// An initial value does not match its declared value type.
    InvalidValue,
    /// Two entries use the same property identifier.
    DuplicatePropertyId,
    /// Two entries use the same property name.
    DuplicatePropertyName,
    /// An entry refers to an extension range that was not reserved.
    UnknownProperty,
    /// Two metadata records claim incompatible meanings for one identity.
    ConflictingProperty,
    /// An extension range is malformed.
    InvalidExtensionRange,
    /// Extension ranges overlap without being the same range.
    ExtensionRangeOverlap,
    /// A serialized payload contains an unknown or non-canonical value.
    InvalidEncoding,
    /// A serialized or constructed collection exceeds a hard bound.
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

    /// Return whether this identifier belongs to the reserved extension half.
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

/// An explicitly reserved range for extension-owned properties.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleExtensionRange {
    start: StylePropertyId,
    end: StylePropertyId,
}

impl StyleExtensionRange {
    /// Construct an extension range from inclusive raw identifiers.
    ///
    /// # Errors
    ///
    /// Returns an error when either endpoint is a core/zero identifier or the
    /// endpoints are reversed.
    pub fn try_new(start: u32, end: u32) -> Result<Self, StyleRegistryError> {
        if start < STYLE_PROPERTY_ID_EXTENSION_MIN
            || end < STYLE_PROPERTY_ID_EXTENSION_MIN
            || start > end
        {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidExtensionRange,
                "extension range must be ordered and use extension identifiers",
            ));
        }
        Ok(Self { start: StylePropertyId(start), end: StylePropertyId(end) })
    }

    /// Alias for [`Self::try_new`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::try_new`].
    pub fn new(start: u32, end: u32) -> Result<Self, StyleRegistryError> {
        Self::try_new(start, end)
    }

    /// Return the first identifier in the inclusive range.
    pub const fn start(self) -> StylePropertyId {
        self.start
    }

    /// Return the final identifier in the inclusive range.
    pub const fn end(self) -> StylePropertyId {
        self.end
    }

    /// Return whether `id` is covered by this range.
    pub const fn contains(self, id: StylePropertyId) -> bool {
        id.get() >= self.start.get() && id.get() <= self.end.get()
    }

    /// Return whether this range fully contains `other`.
    pub const fn contains_range(self, other: Self) -> bool {
        self.start.get() <= other.start.get() && self.end.get() >= other.end.get()
    }
}

/// Type contract for a property initial value.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleValueType {
    /// A boolean value.
    Boolean,
    /// A signed integer value.
    Integer,
    /// A deterministic signed numeric value.
    Number,
    /// A bounded cell length consumed by the existing layout model.
    Length,
    /// An RGBA color consumed by the existing paint model.
    Color,
    /// Arbitrary user-facing text.
    Text,
    /// Bounded opaque bytes.
    Bytes,
    /// A named value from a property-owned enum vocabulary.
    Enum,
}

impl StyleValueType {
    /// Return the stable metadata spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Boolean => "boolean",
            Self::Integer => "integer",
            Self::Number => "number",
            Self::Length => "length",
            Self::Color => "color",
            Self::Text => "text",
            Self::Bytes => "bytes",
            Self::Enum => "enum",
        }
    }
}

/// Typed value permitted as a property initial value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleValue {
    /// A boolean initial value.
    Boolean(bool),
    /// A signed integer initial value.
    Integer(i64),
    /// A deterministic signed numeric initial value.
    Number(i64),
    /// A bounded cell length from the existing layout model.
    Length(LayoutLength),
    /// An RGBA color from the existing paint model.
    Color(PaintColor),
    /// Arbitrary user-facing text.
    Text(String),
    /// Bounded opaque bytes.
    Bytes(Vec<u8>),
    /// A property-owned enum member.
    Enum(String),
}

impl StyleValue {
    /// Construct a boolean value.
    pub const fn boolean(value: bool) -> Self {
        Self::Boolean(value)
    }

    /// Construct an integer value.
    pub const fn integer(value: i64) -> Self {
        Self::Integer(value)
    }

    /// Construct a numeric value.
    pub const fn number(value: i64) -> Self {
        Self::Number(value)
    }

    /// Construct a length value using the existing layout representation.
    pub const fn length(value: LayoutLength) -> Self {
        Self::Length(value)
    }

    /// Construct a color value using the existing paint representation.
    pub const fn color(value: PaintColor) -> Self {
        Self::Color(value)
    }

    /// Construct a text value.
    pub fn text(value: impl Into<String>) -> Self {
        Self::Text(value.into())
    }

    /// Construct an opaque byte value.
    pub fn bytes(value: impl Into<Vec<u8>>) -> Self {
        Self::Bytes(value.into())
    }

    /// Construct an enum member value.
    pub fn enum_value(value: impl Into<String>) -> Self {
        Self::Enum(value.into())
    }

    /// Return the value's type contract.
    pub const fn value_type(&self) -> StyleValueType {
        match self {
            Self::Boolean(_) => StyleValueType::Boolean,
            Self::Integer(_) => StyleValueType::Integer,
            Self::Number(_) => StyleValueType::Number,
            Self::Length(_) => StyleValueType::Length,
            Self::Color(_) => StyleValueType::Color,
            Self::Text(_) => StyleValueType::Text,
            Self::Bytes(_) => StyleValueType::Bytes,
            Self::Enum(_) => StyleValueType::Enum,
        }
    }

    /// Alias for [`Self::value_type`].
    pub const fn kind(&self) -> StyleValueType {
        self.value_type()
    }

    fn validate(&self) -> Result<(), StyleRegistryError> {
        match self {
            Self::Text(value) => {
                if value.len() > MAX_STYLE_INITIAL_VALUE_BYTES {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::LimitExceeded,
                        "style initial string value is oversized",
                    ));
                }
                if value.chars().any(char::is_control) {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::InvalidValue,
                        "style initial string value contains a control character",
                    ));
                }
            }
            Self::Enum(value) => {
                if value.is_empty() || value.len() > MAX_STYLE_INITIAL_VALUE_BYTES {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::LimitExceeded,
                        "style initial string value is empty or oversized",
                    ));
                }
                if value.chars().any(char::is_control) {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::InvalidValue,
                        "style initial string value contains a control character",
                    ));
                }
            }
            Self::Bytes(value) if value.len() > MAX_STYLE_INITIAL_BYTES => {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::LimitExceeded,
                    "style initial bytes exceed the registry limit",
                ));
            }
            Self::Boolean(_)
            | Self::Integer(_)
            | Self::Number(_)
            | Self::Length(_)
            | Self::Color(_)
            | Self::Bytes(_) => {}
        }
        Ok(())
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
    /// Return the stable metadata spelling.
    pub const fn as_str(self) -> &'static str {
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
    /// Return the stable metadata spelling.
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

/// Complete canonical metadata for one `StyleIR` property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRegistryEntry {
    id: StylePropertyId,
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
    /// Returns an error when the name, identifier, or initial value is invalid
    /// or the initial value does not match `value_type`.
    pub fn try_new(
        id: StylePropertyId,
        name: impl Into<String>,
        value_type: StyleValueType,
        initial_value: StyleValue,
        inheritance: StyleInheritance,
        fallback: StyleFallbackCategory,
    ) -> Result<Self, StyleRegistryError> {
        let name = name.into();
        validate_property_name(&name)?;
        initial_value.validate()?;
        if initial_value.value_type() != value_type {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::InvalidValue,
                format!(
                    "style property {name:?} declares {} but its initial value is {}",
                    value_type.as_str(),
                    initial_value.value_type().as_str()
                ),
            ));
        }
        Ok(Self { id, name, value_type, initial_value, inheritance, fallback })
    }

    /// Alias for [`Self::try_new`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::try_new`].
    pub fn new(
        id: StylePropertyId,
        name: impl Into<String>,
        value_type: StyleValueType,
        initial_value: StyleValue,
        inheritance: StyleInheritance,
        fallback: StyleFallbackCategory,
    ) -> Result<Self, StyleRegistryError> {
        Self::try_new(id, name, value_type, initial_value, inheritance, fallback)
    }

    /// Return the stable property identity.
    pub const fn id(&self) -> StylePropertyId {
        self.id
    }

    /// Return the canonical property name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the declared value type.
    pub const fn value_type(&self) -> StyleValueType {
        self.value_type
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

    /// Alias for [`Self::fallback`].
    pub const fn fallback_category(&self) -> StyleFallbackCategory {
        self.fallback()
    }

    /// Return whether this property belongs to an extension range.
    pub const fn is_extension(&self) -> bool {
        self.id.is_extension()
    }
}

/// Mutable construction helper that makes extension ownership explicit.
#[derive(Clone, Debug)]
pub struct StyleRegistryBuilder {
    revision: Revision,
    entries: Vec<StyleRegistryEntry>,
    extension_ranges: Vec<StyleExtensionRange>,
}

impl StyleRegistryBuilder {
    /// Start a registry for `revision`.
    pub fn new(revision: Revision) -> Self {
        Self { revision, entries: Vec::new(), extension_ranges: Vec::new() }
    }

    /// Start a registry at [`CURRENT_STYLE_REGISTRY_REVISION`].
    pub fn current() -> Self {
        Self::new(CURRENT_STYLE_REGISTRY_REVISION)
    }

    /// Reserve an inclusive extension range before registering its entries.
    ///
    /// # Errors
    ///
    /// Returns an error when the range overlaps a different reservation or
    /// the registry's range bound is exceeded.
    pub fn reserve_extension_range(
        &mut self,
        range: StyleExtensionRange,
    ) -> Result<&mut Self, StyleRegistryError> {
        if self.extension_ranges.len() >= MAX_STYLE_EXTENSION_RANGES {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style extension range limit exceeded",
            ));
        }
        if self.extension_ranges.iter().any(|existing| ranges_overlap(*existing, range)) {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::ExtensionRangeOverlap,
                "style extension ranges overlap",
            ));
        }
        self.extension_ranges.push(range);
        self.extension_ranges.sort_unstable();
        Ok(self)
    }

    /// Register one core or explicitly reserved extension property.
    ///
    /// # Errors
    ///
    /// Returns an error for duplicate identities/names, unreserved extension
    /// identifiers, or an over-sized registry.
    pub fn register(&mut self, entry: StyleRegistryEntry) -> Result<&mut Self, StyleRegistryError> {
        if self.entries.len() >= MAX_STYLE_REGISTRY_ENTRIES {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style registry entry limit exceeded",
            ));
        }
        if entry.is_extension()
            && !self.extension_ranges.iter().any(|range| range.contains(entry.id()))
        {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::UnknownProperty,
                format!("extension style property {} has no reserved range", entry.id()),
            ));
        }
        if self.entries.iter().any(|existing| existing.id() == entry.id()) {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::DuplicatePropertyId,
                format!("style property identifier {} is already registered", entry.id()),
            ));
        }
        if self.entries.iter().any(|existing| existing.name() == entry.name()) {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::DuplicatePropertyName,
                format!("style property name {:?} is already registered", entry.name()),
            ));
        }
        self.entries.push(entry);
        Ok(self)
    }

    /// Finish construction and return sorted, validated metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when a registered entry or extension reservation is
    /// invalid or conflicting.
    pub fn build(self) -> Result<StyleRegistry, StyleRegistryError> {
        StyleRegistry::try_new_with_extensions(self.revision, self.entries, self.extension_ranges)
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
    /// Construct an empty current-revision registry.
    pub fn empty() -> Self {
        Self {
            revision: CURRENT_STYLE_REGISTRY_REVISION,
            entries: Vec::new(),
            extension_ranges: Vec::new(),
        }
    }

    /// Construct a current-revision registry from core entries.
    ///
    /// # Errors
    ///
    /// Returns an error when entries contain duplicate or invalid metadata.
    pub fn new<I>(entries: I) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleRegistryEntry>,
    {
        Self::try_new(CURRENT_STYLE_REGISTRY_REVISION, entries)
    }

    /// Construct a registry from core entries at an explicit revision.
    ///
    /// # Errors
    ///
    /// Returns an error when entries contain duplicate or invalid metadata.
    pub fn try_new<I>(revision: Revision, entries: I) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleRegistryEntry>,
    {
        Self::try_new_with_extensions(revision, entries, [])
    }

    /// Construct a registry with explicitly reserved extension ranges.
    ///
    /// # Errors
    ///
    /// Returns an error when ranges overlap or entries contain duplicate,
    /// invalid, or unreserved extension metadata.
    pub fn try_new_with_extensions<I, R>(
        revision: Revision,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleRegistryEntry>,
        R: IntoIterator<Item = StyleExtensionRange>,
    {
        let extension_ranges = collect_bounded(
            extension_ranges,
            MAX_STYLE_EXTENSION_RANGES,
            "style extension range limit exceeded",
        )?;
        let mut sorted_ranges = extension_ranges;
        sorted_ranges.sort_unstable();
        for pair in sorted_ranges.windows(2) {
            if ranges_overlap(pair[0], pair[1]) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionRangeOverlap,
                    "style extension ranges overlap",
                ));
            }
        }

        let entries = collect_bounded(
            entries,
            MAX_STYLE_REGISTRY_ENTRIES,
            "style registry entry limit exceeded",
        )?;
        let mut registry = Self { revision, entries, extension_ranges: sorted_ranges };
        registry.validate_entries()?;
        registry.entries.sort_unstable_by_key(StyleRegistryEntry::id);
        Ok(registry)
    }

    /// Return the registry revision.
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Alias for [`Self::revision`].
    pub const fn version(&self) -> Revision {
        self.revision()
    }

    /// Return entries in ascending identifier order.
    pub fn entries(&self) -> &[StyleRegistryEntry] {
        &self.entries
    }

    /// Return reserved extension ranges in ascending endpoint order.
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

    /// Validate all registry invariants without changing the registry.
    ///
    /// # Errors
    ///
    /// Returns an error when an entry or extension reservation is invalid or
    /// conflicts with another record.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        if self.extension_ranges.len() > MAX_STYLE_EXTENSION_RANGES {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style extension range limit exceeded",
            ));
        }
        for pair in self.extension_ranges.windows(2) {
            if ranges_overlap(pair[0], pair[1]) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionRangeOverlap,
                    "style extension ranges overlap",
                ));
            }
        }
        if self.entries.len() > MAX_STYLE_REGISTRY_ENTRIES {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style registry entry limit exceeded",
            ));
        }
        self.validate_entries()
    }

    /// Look up a property by stable identifier.
    pub fn get(&self, id: StylePropertyId) -> Option<&StyleRegistryEntry> {
        self.entries
            .binary_search_by_key(&id, StyleRegistryEntry::id)
            .ok()
            .map(|index| &self.entries[index])
    }

    /// Alias for [`Self::get`].
    pub fn entry(&self, id: StylePropertyId) -> Option<&StyleRegistryEntry> {
        self.get(id)
    }

    /// Look up a property by canonical name.
    pub fn get_by_name(&self, name: &str) -> Option<&StyleRegistryEntry> {
        self.entries.iter().find(|entry| entry.name() == name)
    }

    /// Require a property to exist in this registry.
    ///
    /// # Errors
    ///
    /// Returns [`StyleRegistryErrorKind::UnknownProperty`] when `id` is not
    /// registered.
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

    /// Return whether this registry is compatible with `required` metadata.
    pub fn compatible_with(&self, required: &Self) -> bool {
        if !self.supports_revision(required.revision) {
            return false;
        }
        if required.extension_ranges.iter().any(|range| {
            !self.extension_ranges.iter().any(|supported| supported.contains_range(*range))
        }) {
            return false;
        }
        required.entries.iter().all(|entry| self.get(entry.id()) == Some(entry))
    }

    /// Require this registry to support all metadata in `required`.
    ///
    /// # Errors
    ///
    /// Returns a stable unknown/conflict/revision error for the first
    /// incompatible part.
    pub fn require_compatible_with(&self, required: &Self) -> Result<(), StyleRegistryError> {
        self.require_revision(required.revision)?;
        for range in &required.extension_ranges {
            if !self.extension_ranges.iter().any(|supported| supported.contains_range(*range)) {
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

    /// Merge disjoint metadata while rejecting conflicting identities.
    ///
    /// The result uses the newer minor revision.  A major-version mismatch,
    /// overlapping non-identical extension reservations, or conflicting
    /// entries is rejected instead of silently choosing one meaning.
    ///
    /// # Errors
    ///
    /// Returns an error when revisions, extension reservations, or entries
    /// conflict.
    pub fn merge(&self, other: &Self) -> Result<Self, StyleRegistryError> {
        if self.revision.major() != other.revision.major() {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::IncompatibleRevision,
                "style registries use different major revisions",
            ));
        }
        let revision =
            Revision::new(self.revision.major(), self.revision.minor().max(other.revision.minor()));
        let mut ranges = self.extension_ranges.clone();
        for range in &other.extension_ranges {
            if ranges.contains(range) {
                continue;
            }
            if ranges.iter().any(|existing| ranges_overlap(*existing, *range)) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::ExtensionRangeOverlap,
                    "style extension ranges overlap",
                ));
            }
            ranges.push(*range);
        }
        let mut entries = self.entries.clone();
        for entry in &other.entries {
            match entries.iter().find(|existing| existing.id() == entry.id()) {
                Some(existing) if existing == entry => continue,
                Some(_) => {
                    return Err(StyleRegistryError::new(
                        StyleRegistryErrorKind::ConflictingProperty,
                        format!(
                            "style property identifier {} has conflicting metadata",
                            entry.id()
                        ),
                    ));
                }
                None => entries.push(entry.clone()),
            }
        }
        Self::try_new_with_extensions(revision, entries, ranges)
    }

    /// Return canonical bytes for the registry.
    pub fn canonical_bytes(&self) -> Vec<u8> {
        let mut writer = CanonicalWriter::new();
        writer.bytes(&STYLE_REGISTRY_MAGIC);
        writer.u16(self.revision.major());
        writer.u16(self.revision.minor());
        writer.u16(u16::try_from(self.extension_ranges.len()).unwrap_or(u16::MAX));
        writer.u32(u32::try_from(self.entries.len()).unwrap_or(u32::MAX));
        for range in &self.extension_ranges {
            writer.u32(range.start().get());
            writer.u32(range.end().get());
        }
        for entry in &self.entries {
            writer.u32(entry.id().get());
            writer.string(entry.name());
            writer.u8(value_type_tag(entry.value_type()));
            write_style_value(&mut writer, entry.initial_value());
            writer.u8(inheritance_tag(entry.inheritance()));
            writer.u8(fallback_tag(entry.fallback()));
        }
        writer.finish()
    }

    /// Alias for [`Self::canonical_bytes`].
    pub fn canonical_serialization(&self) -> Vec<u8> {
        self.canonical_bytes()
    }

    /// Decode a canonical registry payload.
    ///
    /// Older minor revisions are accepted.  Future minor revisions and all
    /// unknown major revisions fail closed.
    ///
    /// # Errors
    ///
    /// Returns an error when the payload is unsupported, malformed, truncated,
    /// non-canonical, or contains conflicting metadata.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StyleRegistryError> {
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
            .map_err(|_| invalid_encoding("style registry entry count cannot be represented"))?;
        if range_count > MAX_STYLE_EXTENSION_RANGES {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style extension range limit exceeded",
            ));
        }
        if entry_count > MAX_STYLE_REGISTRY_ENTRIES {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style registry entry limit exceeded",
            ));
        }
        let mut ranges = Vec::with_capacity(range_count);
        for _ in 0..range_count {
            ranges.push(StyleExtensionRange::try_new(reader.u32()?, reader.u32()?)?);
        }
        let mut entries = Vec::with_capacity(entry_count);
        for _ in 0..entry_count {
            let id = StylePropertyId::new(reader.u32()?)?;
            let name = reader.string(MAX_STYLE_PROPERTY_NAME_BYTES)?;
            let value_type = value_type_from_tag(reader.u8()?)?;
            let initial_value = read_style_value(&mut reader, value_type)?;
            let inheritance = inheritance_from_tag(reader.u8()?)?;
            let fallback = fallback_from_tag(reader.u8()?)?;
            entries.push(StyleRegistryEntry::try_new(
                id,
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
        let registry = Self::try_new_with_extensions(revision, entries, ranges)?;
        if registry.canonical_bytes() != bytes {
            return Err(invalid_encoding("style registry payload is not canonical"));
        }
        Ok(registry)
    }

    /// Alias for [`Self::from_bytes`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::from_bytes`].
    pub fn from_canonical_bytes(bytes: &[u8]) -> Result<Self, StyleRegistryError> {
        Self::from_bytes(bytes)
    }

    /// Return a deterministic FNV-1a hash of [`Self::canonical_bytes`].
    pub fn stable_hash(&self) -> u64 {
        fnv1a(&self.canonical_bytes())
    }

    /// Alias for [`Self::stable_hash`].
    pub fn canonical_hash(&self) -> u64 {
        self.stable_hash()
    }

    /// Generate frontend declarations from the canonical Rust metadata.
    pub fn generate_frontend_metadata(&self) -> String {
        let mut output = String::with_capacity(512 + self.entries.len() * 160);
        output.push_str("// Generated from the Rust StyleIR registry. Do not edit.\n");
        let _ = writeln!(
            output,
            "export const STYLE_REGISTRY_REVISION = {:?} as const;",
            self.revision.to_string()
        );
        let _ = writeln!(
            output,
            "export const STYLE_REGISTRY_HASH = {:?} as const;",
            format!("{:016x}", self.stable_hash())
        );
        output.push_str(
            "export interface StylePropertyMetadata { readonly id: number; readonly name: string; readonly valueType: string; readonly initialValue: unknown; readonly inheritance: string; readonly fallback: string; }\n",
        );
        output.push_str("export const STYLE_PROPERTIES: readonly StylePropertyMetadata[] = [\n");
        for entry in &self.entries {
            let _ = writeln!(
                output,
                "  {{ id: {}, name: {}, valueType: {:?}, initialValue: {}, inheritance: {:?}, fallback: {:?} }},",
                entry.id().get(),
                json_string(entry.name()),
                entry.value_type().as_str(),
                frontend_literal(entry.initial_value()),
                entry.inheritance().as_str(),
                entry.fallback().as_str(),
            );
        }
        output.push_str("] as const;\n");
        output
    }

    /// Alias for [`Self::generate_frontend_metadata`].
    pub fn generate_frontend_declarations(&self) -> String {
        self.generate_frontend_metadata()
    }

    /// Alias for [`Self::generate_frontend_metadata`].
    pub fn frontend_metadata(&self) -> String {
        self.generate_frontend_metadata()
    }

    fn validate_entries(&self) -> Result<(), StyleRegistryError> {
        let mut ids = std::collections::BTreeSet::new();
        let mut names = std::collections::BTreeSet::new();
        for entry in &self.entries {
            if entry.is_extension()
                && !self.extension_ranges.iter().any(|range| range.contains(entry.id()))
            {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::UnknownProperty,
                    format!("extension style property {} has no reserved range", entry.id()),
                ));
            }
            if !ids.insert(entry.id()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::DuplicatePropertyId,
                    format!("style property identifier {} is duplicated", entry.id()),
                ));
            }
            if !names.insert(entry.name().to_owned()) {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::DuplicatePropertyName,
                    format!("style property name {:?} is duplicated", entry.name()),
                ));
            }
        }
        Ok(())
    }
}

impl Default for StyleRegistry {
    fn default() -> Self {
        Self::empty()
    }
}

impl TryFrom<&[u8]> for StyleRegistry {
    type Error = StyleRegistryError;

    fn try_from(value: &[u8]) -> Result<Self, Self::Error> {
        Self::from_bytes(value)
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

fn ranges_overlap(left: StyleExtensionRange, right: StyleExtensionRange) -> bool {
    left.start().get() <= right.end().get() && right.start().get() <= left.end().get()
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
        return Err(StyleRegistryError::new(StyleRegistryErrorKind::LimitExceeded, message));
    }
    let mut collected = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { return Ok(collected) };
        collected.push(value);
    }
    if iterator.next().is_some() {
        return Err(StyleRegistryError::new(StyleRegistryErrorKind::LimitExceeded, message));
    }
    Ok(collected)
}

fn value_type_tag(value_type: StyleValueType) -> u8 {
    match value_type {
        StyleValueType::Boolean => 0,
        StyleValueType::Integer => 1,
        StyleValueType::Number => 2,
        StyleValueType::Length => 3,
        StyleValueType::Color => 4,
        StyleValueType::Text => 5,
        StyleValueType::Bytes => 6,
        StyleValueType::Enum => 7,
    }
}

fn value_type_from_tag(tag: u8) -> Result<StyleValueType, StyleRegistryError> {
    match tag {
        0 => Ok(StyleValueType::Boolean),
        1 => Ok(StyleValueType::Integer),
        2 => Ok(StyleValueType::Number),
        3 => Ok(StyleValueType::Length),
        4 => Ok(StyleValueType::Color),
        5 => Ok(StyleValueType::Text),
        6 => Ok(StyleValueType::Bytes),
        7 => Ok(StyleValueType::Enum),
        _ => Err(invalid_encoding("unknown style value type tag")),
    }
}

fn inheritance_tag(inheritance: StyleInheritance) -> u8 {
    match inheritance {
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

fn fallback_tag(fallback: StyleFallbackCategory) -> u8 {
    match fallback {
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

struct CanonicalWriter {
    bytes: Vec<u8>,
}

impl CanonicalWriter {
    fn new() -> Self {
        Self { bytes: Vec::with_capacity(512) }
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

fn write_style_value(writer: &mut CanonicalWriter, value: &StyleValue) {
    match value {
        StyleValue::Boolean(value) => writer.u8(u8::from(*value)),
        StyleValue::Integer(value) | StyleValue::Number(value) => writer.i64(*value),
        StyleValue::Length(value) => write_layout_length(writer, *value),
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

fn read_style_value(
    reader: &mut Reader<'_>,
    value_type: StyleValueType,
) -> Result<StyleValue, StyleRegistryError> {
    match value_type {
        StyleValueType::Boolean => match reader.u8()? {
            0 => Ok(StyleValue::Boolean(false)),
            1 => Ok(StyleValue::Boolean(true)),
            _ => Err(invalid_encoding("boolean initial value is not canonical")),
        },
        StyleValueType::Integer => Ok(StyleValue::Integer(reader.i64()?)),
        StyleValueType::Number => Ok(StyleValue::Number(reader.i64()?)),
        StyleValueType::Length => Ok(StyleValue::Length(read_layout_length(reader)?)),
        StyleValueType::Color => Ok(StyleValue::Color(PaintColor::rgba(
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
        ))),
        StyleValueType::Text => Ok(StyleValue::Text(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?)),
        StyleValueType::Enum => Ok(StyleValue::Enum(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?)),
        StyleValueType::Bytes => {
            let length = usize::try_from(reader.u32()?)
                .map_err(|_| invalid_encoding("style initial byte length cannot be represented"))?;
            if length > MAX_STYLE_INITIAL_BYTES {
                return Err(StyleRegistryError::new(
                    StyleRegistryErrorKind::LimitExceeded,
                    "style initial bytes exceed the registry limit",
                ));
            }
            Ok(StyleValue::Bytes(reader.take(length)?.to_vec()))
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

fn frontend_literal(value: &StyleValue) -> String {
    match value {
        StyleValue::Boolean(value) => value.to_string(),
        StyleValue::Integer(value) | StyleValue::Number(value) => value.to_string(),
        StyleValue::Length(value) => json_string(&length_metadata(*value)),
        StyleValue::Color(value) => json_string(&color_metadata(*value)),
        StyleValue::Text(value) | StyleValue::Enum(value) => json_string(value),
        StyleValue::Bytes(value) => {
            let mut output = String::from("[");
            for (index, byte) in value.iter().enumerate() {
                if index != 0 {
                    output.push_str(", ");
                }
                let _ = write!(output, "{byte}");
            }
            output.push(']');
            output
        }
    }
}

fn write_layout_length(writer: &mut CanonicalWriter, value: LayoutLength) {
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

fn read_layout_length(reader: &mut Reader<'_>) -> Result<LayoutLength, StyleRegistryError> {
    match reader.u8()? {
        0 => Ok(LayoutLength::Fixed(reader.u32()?)),
        1 => Ok(LayoutLength::Percent(reader.u32()?)),
        2 => Ok(LayoutLength::Auto),
        3 => Ok(LayoutLength::Flex { grow: reader.u32()?, shrink: reader.u32()? }),
        _ => Err(invalid_encoding("unknown style length tag")),
    }
}

fn length_metadata(value: LayoutLength) -> String {
    match value {
        LayoutLength::Fixed(value) => format!("fixed:{value}"),
        LayoutLength::Percent(value) => format!("percent:{value}"),
        LayoutLength::Auto => String::from("auto"),
        LayoutLength::Flex { grow, shrink } => format!("flex:{grow}:{shrink}"),
    }
}

fn color_metadata(value: PaintColor) -> String {
    format!("#{:02x}{:02x}{:02x}{:02x}", value.red, value.green, value.blue, value.alpha)
}

fn fnv1a(bytes: &[u8]) -> u64 {
    const FNV_OFFSET: u64 = 14_695_981_039_346_656_037;
    const FNV_PRIME: u64 = 1_099_511_628_211;
    let mut hash = FNV_OFFSET;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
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
        self.take(1).map(|value| value[0])
    }

    fn u16(&mut self) -> Result<u16, StyleRegistryError> {
        let value = self.take(2)?;
        Ok(u16::from_le_bytes([value[0], value[1]]))
    }

    fn u32(&mut self) -> Result<u32, StyleRegistryError> {
        let value = self.take(4)?;
        Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
    }

    fn i64(&mut self) -> Result<i64, StyleRegistryError> {
        let value = self.take(8)?;
        Ok(i64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    fn string(&mut self, maximum: usize) -> Result<String, StyleRegistryError> {
        let length = usize::try_from(self.u32()?)
            .map_err(|_| invalid_encoding("style registry string length cannot be represented"))?;
        if length > maximum {
            return Err(StyleRegistryError::new(
                StyleRegistryErrorKind::LimitExceeded,
                "style registry string exceeds its limit",
            ));
        }
        let value = self.take(length)?;
        str::from_utf8(value)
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

    fn property(
        id: u32,
        name: &str,
        value: StyleValue,
        value_type: StyleValueType,
    ) -> StyleRegistryEntry {
        StyleRegistryEntry::try_new(
            StylePropertyId::new(id).expect("property id"),
            name,
            value_type,
            value,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect("property")
    }

    fn registry() -> StyleRegistry {
        StyleRegistry::try_new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                property(
                    20,
                    "background",
                    StyleValue::color(PaintColor::rgb(0x11, 0x22, 0x33)),
                    StyleValueType::Color,
                ),
                property(2, "visible", StyleValue::boolean(true), StyleValueType::Boolean),
            ],
        )
        .expect("registry")
    }

    #[test]
    fn metadata_is_sorted_and_duplicate_ids_or_names_are_rejected() {
        let registry = registry();
        registry.validate().expect("constructed registry is valid");
        assert_eq!(registry.entries()[0].id().get(), 2);
        assert_eq!(registry.entries()[1].id().get(), 20);

        let duplicate_id = StyleRegistry::try_new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                property(1, "one", StyleValue::boolean(false), StyleValueType::Boolean),
                property(1, "two", StyleValue::boolean(false), StyleValueType::Boolean),
            ],
        )
        .expect_err("duplicate ids must reject");
        assert_eq!(duplicate_id.kind(), StyleRegistryErrorKind::DuplicatePropertyId);

        let duplicate_name = StyleRegistry::try_new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                property(1, "same", StyleValue::boolean(false), StyleValueType::Boolean),
                property(2, "same", StyleValue::boolean(true), StyleValueType::Boolean),
            ],
        )
        .expect_err("duplicate names must reject");
        assert_eq!(duplicate_name.kind(), StyleRegistryErrorKind::DuplicatePropertyName);
    }

    #[test]
    fn typed_initial_values_are_checked_at_construction() {
        let error = StyleRegistryEntry::try_new(
            StylePropertyId::new(1).expect("id"),
            "width",
            StyleValueType::Length,
            StyleValue::integer(3),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        )
        .expect_err("mismatched values must reject");
        assert_eq!(error.kind(), StyleRegistryErrorKind::InvalidValue);
    }

    #[test]
    fn extension_ranges_are_reserved_and_outside_entries_are_unknown() {
        let range = StyleExtensionRange::try_new(
            STYLE_PROPERTY_ID_EXTENSION_MIN,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 3,
        )
        .expect("range");
        let extension = property(
            STYLE_PROPERTY_ID_EXTENSION_MIN + 1,
            "extension.value",
            StyleValue::text("x"),
            StyleValueType::Text,
        );
        let mut builder = StyleRegistryBuilder::current();
        let error = builder.register(extension.clone()).expect_err("unreserved extension");
        assert_eq!(error.kind(), StyleRegistryErrorKind::UnknownProperty);
        builder.reserve_extension_range(range).expect("reserve");
        builder.register(extension).expect("reserved extension");
        assert_eq!(builder.build().expect("build").len(), 1);
        assert!(
            StyleExtensionRange::try_new(STYLE_PROPERTY_ID_CORE_MAX, STYLE_PROPERTY_ID_CORE_MAX)
                .is_err()
        );
    }

    #[test]
    fn overlapping_extension_ranges_are_rejected() {
        let first = StyleExtensionRange::try_new(
            STYLE_PROPERTY_ID_EXTENSION_MIN,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 10,
        )
        .expect("range");
        let second = StyleExtensionRange::try_new(
            STYLE_PROPERTY_ID_EXTENSION_MIN + 10,
            STYLE_PROPERTY_ID_EXTENSION_MIN + 20,
        )
        .expect("range");
        let mut builder = StyleRegistryBuilder::current();
        builder.reserve_extension_range(first).expect("first range");
        let error = builder.reserve_extension_range(second).expect_err("overlap");
        assert_eq!(error.kind(), StyleRegistryErrorKind::ExtensionRangeOverlap);
    }

    #[test]
    fn revision_compatibility_is_minor_forward_only() {
        let supported = StyleRegistry::try_new(Revision::new(0, 2), []).expect("registry");
        assert!(supported.supports_revision(Revision::new(0, 1)));
        assert!(supported.supports_revision(Revision::new(0, 2)));
        assert!(!supported.supports_revision(Revision::new(0, 3)));
        assert!(!supported.supports_revision(Revision::new(1, 0)));
        assert_eq!(
            supported.require_revision(Revision::new(1, 0)).expect_err("major mismatch").kind(),
            StyleRegistryErrorKind::IncompatibleRevision
        );
    }

    #[test]
    fn canonical_bytes_round_trip() {
        let registry = registry();
        let bytes = registry.canonical_bytes();
        assert_eq!(&bytes[..4], b"SYRG");
        assert_eq!(StyleRegistry::from_bytes(&bytes).expect("round trip"), registry);
        assert_eq!(StyleRegistry::from_canonical_bytes(&bytes).expect("alias"), registry);
    }

    #[test]
    fn unknown_encoding_and_trailing_bytes_fail_closed() {
        let mut bytes = registry().canonical_bytes();
        bytes[4] = 1;
        assert_eq!(
            StyleRegistry::from_bytes(&bytes).expect_err("future major").kind(),
            StyleRegistryErrorKind::IncompatibleRevision
        );
        let mut bytes = registry().canonical_bytes();
        bytes.push(0);
        assert_eq!(
            StyleRegistry::from_bytes(&bytes).expect_err("trailing bytes").kind(),
            StyleRegistryErrorKind::InvalidEncoding
        );
    }

    #[test]
    fn compatible_registries_allow_new_properties_but_reject_conflicts() {
        let older = registry();
        let newer = StyleRegistry::try_new(
            Revision::new(0, 2),
            [
                property(2, "visible", StyleValue::boolean(true), StyleValueType::Boolean),
                property(
                    20,
                    "background",
                    StyleValue::color(PaintColor::rgb(0x11, 0x22, 0x33)),
                    StyleValueType::Color,
                ),
                property(21, "label", StyleValue::text("default"), StyleValueType::Text),
            ],
        )
        .expect("newer");
        assert!(newer.compatible_with(&older));
        newer.require_compatible_with(&older).expect("older is supported");

        let conflict = StyleRegistry::try_new(
            Revision::new(0, 2),
            [property(2, "visible", StyleValue::boolean(false), StyleValueType::Boolean)],
        )
        .expect("conflicting registry");
        assert_eq!(
            newer.require_compatible_with(&conflict).expect_err("conflict").kind(),
            StyleRegistryErrorKind::ConflictingProperty
        );
    }

    #[test]
    fn frontend_metadata_is_deterministic_and_rust_owned() {
        let first = registry();
        let second = StyleRegistry::try_new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [
                property(2, "visible", StyleValue::boolean(true), StyleValueType::Boolean),
                property(
                    20,
                    "background",
                    StyleValue::color(PaintColor::rgb(0x11, 0x22, 0x33)),
                    StyleValueType::Color,
                ),
            ],
        )
        .expect("same metadata");
        assert_eq!(first.generate_frontend_metadata(), second.generate_frontend_declarations());
        assert!(
            first.frontend_metadata().starts_with("// Generated from the Rust StyleIR registry")
        );
        assert!(first.frontend_metadata().contains("STYLE_REGISTRY_REVISION"));
        assert!(first.frontend_metadata().contains("name: \"visible\""));
    }

    #[test]
    fn merge_accepts_equal_entries_and_rejects_conflicting_ids() {
        let left = registry();
        let right = StyleRegistry::try_new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [property(
                20,
                "background",
                StyleValue::color(PaintColor::rgb(0x11, 0x22, 0x33)),
                StyleValueType::Color,
            )],
        )
        .expect("right");
        assert_eq!(left.merge(&right).expect("equal merge"), left);

        let conflict = StyleRegistry::try_new(
            CURRENT_STYLE_REGISTRY_REVISION,
            [property(
                20,
                "background",
                StyleValue::color(PaintColor::rgb(0x44, 0x55, 0x66)),
                StyleValueType::Color,
            )],
        )
        .expect("conflict");
        assert_eq!(
            left.merge(&conflict).expect_err("conflicting merge").kind(),
            StyleRegistryErrorKind::ConflictingProperty
        );
    }
}
