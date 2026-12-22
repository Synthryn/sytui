//! Typed registry value schemas and canonical initial values.

use super::rich_values::{StyleGradient, StyleShadow};
use crate::{LayoutLength, PaintColor};

use super::catalog::{
    MAX_STYLE_ENUM_BYTES, MAX_STYLE_ENUM_VALUES, MAX_STYLE_INITIAL_BYTES,
    MAX_STYLE_INITIAL_VALUE_BYTES, StyleRegistryError, StyleSemanticColor,
};
use super::validation::{
    collect_bounded, invalid_schema, limit_error, schema_mismatch, validate_initial_string,
    validate_length, validate_token_name,
};

/// Kind of a typed `StyleIR` property value.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleValueKind {
    /// A true or false value.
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
    /// Nullable bounded gradient intent.
    Gradient,
    /// Nullable bounded shadow intent.
    Shadow,
    /// Arbitrary user-facing text.
    Text,
    /// Opaque bounded bytes.
    Bytes,
    /// Member of a property-owned vocabulary.
    Enum,
}

impl StyleValueKind {
    /// Return the stable metadata spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Boolean => "boolean",
            Self::Integer => "integer",
            Self::FixedPoint => "fixed-point",
            Self::Fraction => "fraction",
            Self::Length => "length",
            Self::Color => "color",
            Self::SemanticColor => "semantic-color",
            Self::Gradient => "gradient",
            Self::Shadow => "shadow",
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
    Integer {
        /// Smallest allowed value.
        min: i64,
        /// Largest allowed value.
        max: i64,
    },
    /// A fixed-point raw integer with decimal `scale` and raw bounds.
    FixedPoint {
        /// Decimal scale.
        scale: u8,
        /// Smallest allowed raw value.
        min_raw: i64,
        /// Largest allowed raw value.
        max_raw: i64,
    },
    /// A fraction with positive denominator and numerator bounds.
    Fraction {
        /// Largest allowed denominator.
        max_denominator: u64,
        /// Smallest allowed numerator.
        min_numerator: i64,
        /// Largest allowed numerator.
        max_numerator: i64,
    },
    /// A length constrained by canonical `StyleIR` layout limits.
    Length {
        /// Largest fixed cell length.
        max_fixed: u32,
        /// Largest percentage.
        max_percent: u32,
        /// Largest flex weight.
        max_flex_weight: u32,
    },
    /// An RGBA color schema.
    Color,
    /// A terminal default, bounded theme-token, or explicit RGBA color schema.
    SemanticColor,
    /// A nullable bounded gradient.
    Gradient,
    /// A nullable bounded shadow.
    Shadow,
    /// Text with a UTF-8 byte bound.
    Text {
        /// Largest allowed byte length.
        max_bytes: u32,
    },
    /// Opaque bytes with a byte bound.
    Bytes {
        /// Largest allowed byte length.
        max_bytes: u32,
    },
    /// A sorted, unique enum vocabulary.
    Enum {
        /// Allowed member spellings.
        values: Vec<String>,
    },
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
    #[must_use]
    pub const fn length() -> Self {
        Self::Length {
            max_fixed: crate::style_ir::MAX_STYLE_DIMENSION,
            max_percent: crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS,
            max_flex_weight: crate::style_ir::MAX_STYLE_FLEX_WEIGHT,
        }
    }

    /// Construct a bounded positioning length schema without flex values.
    #[must_use]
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
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
    #[must_use]
    pub const fn kind(&self) -> StyleValueKind {
        match self {
            Self::Boolean => StyleValueKind::Boolean,
            Self::Integer { .. } => StyleValueKind::Integer,
            Self::FixedPoint { .. } => StyleValueKind::FixedPoint,
            Self::Fraction { .. } => StyleValueKind::Fraction,
            Self::Length { .. } => StyleValueKind::Length,
            Self::Color => StyleValueKind::Color,
            Self::SemanticColor => StyleValueKind::SemanticColor,
            Self::Gradient => StyleValueKind::Gradient,
            Self::Shadow => StyleValueKind::Shadow,
            Self::Text { .. } => StyleValueKind::Text,
            Self::Bytes { .. } => StyleValueKind::Bytes,
            Self::Enum { .. } => StyleValueKind::Enum,
        }
    }

    /// Return the enum vocabulary, when this is an enum schema.
    #[must_use]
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

    /// Check that the schema's own bounds are coherent.
    ///
    /// # Errors
    ///
    /// Returns an error when the bounds are reversed or exceed the registry
    /// limits, or the enum vocabulary is not sorted and unique.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        match self {
            Self::Boolean | Self::Color | Self::SemanticColor | Self::Gradient | Self::Shadow => {
                Ok(())
            }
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
    /// A true or false value.
    Boolean(bool),
    /// Signed integer value.
    Integer(i64),
    /// Fixed-point raw value and decimal scale.
    FixedPoint {
        /// Raw scaled integer.
        raw: i64,
        /// Decimal scale.
        scale: u8,
    },
    /// Fraction numerator and positive denominator.
    Fraction {
        /// Dividend of the fraction.
        numerator: i64,
        /// Positive denominator.
        denominator: u64,
    },
    /// Existing bounded cell length.
    Length(LayoutLength),
    /// Existing RGBA paint color.
    Color(PaintColor),
    /// Semantic terminal default or theme token color.
    SemanticColor(StyleSemanticColor),
    /// Explicit absence overrides lower gradient declarations.
    Gradient(Option<StyleGradient>),
    /// Explicit absence overrides lower shadow declarations.
    Shadow(Option<StyleShadow>),
    /// UTF-8 text value.
    Text(String),
    /// Opaque bounded bytes.
    Bytes(Vec<u8>),
    /// Enum vocabulary member.
    Enum(String),
}

impl StyleValue {
    /// Construct a fixed-point value.
    #[must_use]
    pub const fn fixed_point(raw: i64, scale: u8) -> Self {
        Self::FixedPoint { raw, scale }
    }

    /// Construct a fraction value.
    #[must_use]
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
    #[must_use]
    pub const fn kind(&self) -> StyleValueKind {
        match self {
            Self::Boolean(_) => StyleValueKind::Boolean,
            Self::Integer(_) => StyleValueKind::Integer,
            Self::FixedPoint { .. } => StyleValueKind::FixedPoint,
            Self::Fraction { .. } => StyleValueKind::Fraction,
            Self::Length(_) => StyleValueKind::Length,
            Self::Color(_) => StyleValueKind::Color,
            Self::SemanticColor(_) => StyleValueKind::SemanticColor,
            Self::Gradient(_) => StyleValueKind::Gradient,
            Self::Shadow(_) => StyleValueKind::Shadow,
            Self::Text(_) => StyleValueKind::Text,
            Self::Bytes(_) => StyleValueKind::Bytes,
            Self::Enum(_) => StyleValueKind::Enum,
        }
    }

    pub(super) fn validate_against(
        &self,
        schema: &StyleValueType,
    ) -> Result<(), StyleRegistryError> {
        if self.kind() != schema.kind()
            && !(matches!(schema, StyleValueType::SemanticColor) && matches!(self, Self::Color(_)))
        {
            return Err(schema_mismatch("value kind does not match schema"));
        }
        match (self, schema) {
            (Self::Gradient(_), StyleValueType::Gradient)
            | (Self::Shadow(_), StyleValueType::Shadow)
            | (Self::Boolean(_), StyleValueType::Boolean)
            | (Self::Color(_), StyleValueType::Color | StyleValueType::SemanticColor) => Ok(()),
            (Self::SemanticColor(value), StyleValueType::SemanticColor) => {
                if let StyleSemanticColor::Token(token) = value {
                    validate_token_name(token)?;
                }
                if matches!(value, StyleSemanticColor::Ansi16(index) if *index > 15) {
                    return Err(schema_mismatch("ansi16 color index is outside 0..=15"));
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

/// Keep terminal palette identity separate from its renderer-specific RGB fallback.
pub(crate) fn terminal_color_identity(value: &str) -> Option<StyleSemanticColor> {
    let normalized;
    let value = if value.bytes().any(|byte| byte.is_ascii_uppercase()) {
        normalized = value.to_ascii_lowercase();
        normalized.as_str()
    } else {
        value
    };
    if let Some(index) = value.strip_prefix("ansi256:").or_else(|| value.strip_prefix("ansi256-")) {
        if index.is_empty()
            || (index.len() > 1 && index.starts_with('0'))
            || !index.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        return index.parse::<u8>().ok().map(StyleSemanticColor::Ansi256);
    }
    let name =
        value.strip_prefix("ansi16:").or_else(|| value.strip_prefix("ansi16-")).unwrap_or(value);
    let index = match name {
        "black" => 0,
        "red" => 1,
        "green" => 2,
        "yellow" => 3,
        "blue" => 4,
        "magenta" | "purple" => 5,
        "cyan" => 6,
        "white" => 7,
        "bright-black" | "gray" | "grey" => 8,
        "bright-red" => 9,
        "bright-green" => 10,
        "bright-yellow" => 11,
        "bright-blue" => 12,
        "bright-magenta" => 13,
        "bright-cyan" => 14,
        "bright-white" => 15,
        _ => return None,
    };
    Some(StyleSemanticColor::Ansi16(index))
}
