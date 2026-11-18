//! Bounded, revisioned values used by runtime style-parameter mutations.

use alloc::string::String;

use crate::{
    BoundedBytes, BoundedText, LimitError, LimitKind, ProtocolError, ValueError, ValueKind,
};

/// Maximum runtime style slots addressable by one compiled program.
pub const MAX_STYLE_PARAMETER_SLOTS: u32 = 64;
/// Maximum text/byte payload retained by one style parameter value.
pub const MAX_STYLE_PARAMETER_VALUE_BYTES: u32 = 4_096;
/// Maximum fixed-cell value accepted by the wire style length.
pub const MAX_STYLE_PARAMETER_DIMENSION: u32 = 32_768;
/// Maximum percentage basis points accepted by the wire style length.
pub const MAX_STYLE_PARAMETER_PERCENT_BASIS_POINTS: u32 = 100_000;
/// Maximum flex weight accepted by the wire style length.
pub const MAX_STYLE_PARAMETER_FLEX_WEIGHT: u32 = 1_000_000;

/// Typed style-parameter value discriminants.
pub const STYLE_PARAMETER_VALUE_TAG_BOOL: u8 = 0;
/// Wire tag that marks an integer parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_INTEGER: u8 = 1;
/// Wire tag that marks a fixed-point parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_FIXED_POINT: u8 = 2;
/// Wire tag that marks a fraction parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_FRACTION: u8 = 3;
/// Wire tag that marks a length parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_LENGTH: u8 = 4;
/// Wire tag that marks a color parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_COLOR: u8 = 5;
/// Wire tag that marks a semantic-color parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR: u8 = 6;
/// Wire tag that marks a text parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_TEXT: u8 = 7;
/// Wire tag that marks a byte-string parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_BYTES: u8 = 8;
/// Wire tag that marks an enum parameter value.
pub const STYLE_PARAMETER_VALUE_TAG_ENUM: u8 = 9;
/// Canonical layout-length discriminants.
pub const STYLE_PARAMETER_LENGTH_TAG_AUTO: u8 = 0;
/// Wire tag that marks a fixed cell length.
pub const STYLE_PARAMETER_LENGTH_TAG_FIXED: u8 = 1;
/// Wire tag that marks a percentage length.
pub const STYLE_PARAMETER_LENGTH_TAG_PERCENT: u8 = 2;
/// Wire tag that marks a flex length.
pub const STYLE_PARAMETER_LENGTH_TAG_FLEX: u8 = 3;
/// Semantic-color discriminants.
pub const STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT: u8 = 0;
/// Semantic-color tag of a theme token.
pub const STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN: u8 = 1;
/// Semantic-color tag of a 16-color index.
pub const STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16: u8 = 2;
/// Semantic-color tag of a 256-color index.
pub const STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI256: u8 = 3;

/// Typed layout value carried by a style-parameter update.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleParameterLength {
    /// Intrinsic sizing.
    Auto,
    /// Fixed terminal cells.
    Fixed(u32),
    /// Percentage in basis points.
    Percent(u32),
    /// Flex grow/shrink weights.
    Flex {
        /// Grow weight.
        grow: u32,
        /// Shrink weight.
        shrink: u32,
    },
}

/// Semantic color value carried by a style-parameter update.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleParameterSemanticColor {
    /// Use the terminal's default color.
    TerminalDefault,
    /// Resolve a bounded theme token at the style boundary.
    Token(BoundedText),
    /// A 16-color palette index.
    Ansi16(u8),
    /// A 256-color palette index.
    Ansi256(u8),
}

/// A complete typed value accepted by a runtime style parameter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleParameterValue {
    /// Boolean value.
    Bool(bool),
    /// Signed integer value.
    Integer(i64),
    /// Fixed-point raw value and decimal scale.
    FixedPoint {
        /// The scaled integer.
        raw: i64,
        /// Decimal places.
        scale: u8,
    },
    /// Fraction numerator and positive denominator.
    Fraction {
        /// Dividend of the fraction.
        numerator: i64,
        /// The positive denominator.
        denominator: u64,
    },
    /// Canonical layout length.
    Length(StyleParameterLength),
    /// RGBA color channels.
    Color {
        /// Red channel.
        red: u8,
        /// Green channel.
        green: u8,
        /// Blue channel.
        blue: u8,
        /// Alpha channel.
        alpha: u8,
    },
    /// Terminal default, palette identity or bounded theme token.
    SemanticColor(StyleParameterSemanticColor),
    /// Bounded UTF-8 text.
    Text(BoundedText),
    /// Bounded opaque bytes.
    Bytes(BoundedBytes),
    /// Bounded enum member text.
    Enum(BoundedText),
}

impl StyleParameterValue {
    /// Validate representation-level bounds before encoding or application.
    ///
    /// # Errors
    ///
    /// Returns an error when a length, denominator, or nested text value is
    /// outside the protocol's fixed bounds.
    pub fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            Self::SemanticColor(StyleParameterSemanticColor::Ansi16(index)) if *index > 15 => {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::from(*index),
                    maximum: 15,
                }
                .into())
            }
            Self::Fraction { denominator, .. } if *denominator == 0 => {
                Err(ValueError::Zero { kind: ValueKind::StyleParameterDenominator }.into())
            }
            Self::Length(StyleParameterLength::Fixed(value))
                if *value > MAX_STYLE_PARAMETER_DIMENSION =>
            {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::from(*value),
                    maximum: u64::from(MAX_STYLE_PARAMETER_DIMENSION),
                }
                .into())
            }
            Self::Length(StyleParameterLength::Percent(value))
                if *value > MAX_STYLE_PARAMETER_PERCENT_BASIS_POINTS =>
            {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::from(*value),
                    maximum: u64::from(MAX_STYLE_PARAMETER_PERCENT_BASIS_POINTS),
                }
                .into())
            }
            Self::Length(StyleParameterLength::Flex { grow, shrink })
                if *grow > MAX_STYLE_PARAMETER_FLEX_WEIGHT
                    || *shrink > MAX_STYLE_PARAMETER_FLEX_WEIGHT =>
            {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::from((*grow).max(*shrink)),
                    maximum: u64::from(MAX_STYLE_PARAMETER_FLEX_WEIGHT),
                }
                .into())
            }
            Self::SemanticColor(StyleParameterSemanticColor::Token(token)) if token.is_empty() => {
                Err(ValueError::Empty { kind: ValueKind::StyleParameterToken }.into())
            }
            Self::Enum(value) if value.is_empty() => {
                Err(ValueError::Empty { kind: ValueKind::Text }.into())
            }
            Self::SemanticColor(StyleParameterSemanticColor::Token(token))
                if token.len()
                    > usize::try_from(MAX_STYLE_PARAMETER_VALUE_BYTES).unwrap_or(usize::MAX) =>
            {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::try_from(token.len()).unwrap_or(u64::MAX),
                    maximum: u64::from(MAX_STYLE_PARAMETER_VALUE_BYTES),
                }
                .into())
            }
            Self::Text(value) | Self::Enum(value)
                if value.len()
                    > usize::try_from(MAX_STYLE_PARAMETER_VALUE_BYTES).unwrap_or(usize::MAX) =>
            {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::try_from(value.len()).unwrap_or(u64::MAX),
                    maximum: u64::from(MAX_STYLE_PARAMETER_VALUE_BYTES),
                }
                .into())
            }
            Self::Bytes(value)
                if value.len()
                    > usize::try_from(MAX_STYLE_PARAMETER_VALUE_BYTES).unwrap_or(usize::MAX) =>
            {
                Err(LimitError::Exceeded {
                    kind: LimitKind::StyleParameter,
                    actual: u64::try_from(value.len()).unwrap_or(u64::MAX),
                    maximum: u64::from(MAX_STYLE_PARAMETER_VALUE_BYTES),
                }
                .into())
            }
            _ => Ok(()),
        }
    }

    /// Return the stable wire discriminant.
    #[must_use]
    pub const fn tag(&self) -> u8 {
        match self {
            Self::Bool(_) => STYLE_PARAMETER_VALUE_TAG_BOOL,
            Self::Integer(_) => STYLE_PARAMETER_VALUE_TAG_INTEGER,
            Self::FixedPoint { .. } => STYLE_PARAMETER_VALUE_TAG_FIXED_POINT,
            Self::Fraction { .. } => STYLE_PARAMETER_VALUE_TAG_FRACTION,
            Self::Length(_) => STYLE_PARAMETER_VALUE_TAG_LENGTH,
            Self::Color { .. } => STYLE_PARAMETER_VALUE_TAG_COLOR,
            Self::SemanticColor(_) => STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR,
            Self::Text(_) => STYLE_PARAMETER_VALUE_TAG_TEXT,
            Self::Bytes(_) => STYLE_PARAMETER_VALUE_TAG_BYTES,
            Self::Enum(_) => STYLE_PARAMETER_VALUE_TAG_ENUM,
        }
    }

    /// Return UTF-8/opaque bytes charged against the batch text budget.
    #[must_use]
    pub fn encoded_bytes(&self) -> usize {
        match self {
            Self::SemanticColor(StyleParameterSemanticColor::Token(value))
            | Self::Text(value)
            | Self::Enum(value) => value.len(),
            Self::Bytes(value) => value.len(),
            Self::Bool(_)
            | Self::Integer(_)
            | Self::FixedPoint { .. }
            | Self::Fraction { .. }
            | Self::Length(_)
            | Self::Color { .. }
            | Self::SemanticColor(
                StyleParameterSemanticColor::TerminalDefault
                | StyleParameterSemanticColor::Ansi16(_)
                | StyleParameterSemanticColor::Ansi256(_),
            ) => 0,
        }
    }
}

/// Program/slot lifetime identity carried by the parameter mutation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleParameterId {
    program: u64,
    slot_owner: u64,
    slot_generation: u32,
    slot_index: u32,
}

impl StyleParameterId {
    /// Construct a non-zero, bounded program/slot identity.
    ///
    /// # Errors
    ///
    /// Returns an error when a lifetime owner is zero or the slot index is
    /// outside [`MAX_STYLE_PARAMETER_SLOTS`].
    pub fn new(
        program: u64,
        slot_owner: u64,
        slot_generation: u32,
        slot_index: u32,
    ) -> Result<Self, ProtocolError> {
        if program == 0 {
            return Err(ValueError::Zero { kind: ValueKind::StyleProgramId }.into());
        }
        if slot_owner == 0 {
            return Err(ValueError::Zero { kind: ValueKind::StyleSlotOwner }.into());
        }
        if slot_index >= MAX_STYLE_PARAMETER_SLOTS {
            return Err(LimitError::Exceeded {
                kind: LimitKind::StyleParameter,
                actual: u64::from(slot_index),
                maximum: u64::from(MAX_STYLE_PARAMETER_SLOTS - 1),
            }
            .into());
        }
        Ok(Self { program, slot_owner, slot_generation, slot_index })
    }

    /// Validate this identity without allocating a replacement.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is zero or outside the slot bound.
    pub fn validate(self) -> Result<(), ProtocolError> {
        Self::new(self.program, self.slot_owner, self.slot_generation, self.slot_index).map(|_| ())
    }

    /// Return the program owner identity.
    #[must_use]
    pub const fn program(self) -> u64 {
        self.program
    }

    /// Return the compiler owner identity for the slot.
    #[must_use]
    pub const fn slot_owner(self) -> u64 {
        self.slot_owner
    }

    /// Return the compiler generation for the slot.
    #[must_use]
    pub const fn slot_generation(self) -> u32 {
        self.slot_generation
    }

    /// Return the zero-based slot index.
    #[must_use]
    pub const fn slot_index(self) -> u32 {
        self.slot_index
    }
}

/// Build a bounded text value for a runtime style parameter.
///
/// # Errors
///
/// Returns an error when the value exceeds the protocol's bounded parameter
/// text limit.
pub fn parameter_text(value: impl Into<String>) -> Result<BoundedText, ProtocolError> {
    BoundedText::try_from_str(&value.into(), MAX_STYLE_PARAMETER_VALUE_BYTES)
        .map_err(ProtocolError::from)
}
