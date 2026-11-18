//! Redacted assignment evidence for one class lowering.
//!
//! Each entry names one retained style key written by the actual lowering,
//! why it was written (`cause`), and which canonical properties contributed
//! to the final value. Evidence is recorded by the lowering itself as it
//! inserts values, never inferred afterwards. A later insertion for the same
//! key replaces the earlier entry, so the last writer always wins and an
//! unknown assignment erases earlier known evidence.

use std::collections::BTreeMap;

use crate::{StylePropertyId, StyleValueKind};

/// Maximum number of contributor summaries retained per entry.
pub const MAX_STYLE_ASSIGNMENT_CONTRIBUTORS: usize = 3;
/// Maximum entries: the retained property bound plus fixed synthetic keys.
pub const MAX_STYLE_ASSIGNMENT_ENTRIES: usize = 256 + 8;

/// Why the lowering wrote one retained key.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleAssignmentCause {
    /// The key mirrors a computed property value or a lowered style field.
    Computed,
    /// The key is the composed emphasis list of several text properties.
    Emphasis,
    /// The key is the lowered overflow policy.
    Overflow,
    /// A context-dependent length overwrote the lowered key.
    Context,
    /// The lowering wrote the key without attributable contributors.
    Unknown,
}

impl StyleAssignmentCause {
    /// Return the stable cause spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Computed => "computed",
            Self::Emphasis => "emphasis",
            Self::Overflow => "overflow",
            Self::Context => "context",
            Self::Unknown => "unknown",
        }
    }
}

/// One retained key with its cause, redacted value, and contributors.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleAssignmentEntry {
    pub(crate) target: String,
    pub(crate) cause: StyleAssignmentCause,
    pub(crate) known: bool,
    pub(crate) value: StyleValueInspection,
    pub(crate) contributors: [Option<StylePropertyId>; MAX_STYLE_ASSIGNMENT_CONTRIBUTORS],
    pub(crate) contributor_count: usize,
}

impl StyleAssignmentEntry {
    /// Return the retained style key; it is a closed catalogue spelling, never
    /// authored text.
    #[must_use]
    pub fn target(&self) -> &str {
        &self.target
    }

    /// Return why the key was written.
    #[must_use]
    pub const fn cause(&self) -> StyleAssignmentCause {
        self.cause
    }

    /// Return whether the contributors are observed. `false` is explicit
    /// absence of evidence, not an empty contributor set.
    #[must_use]
    pub const fn is_known(&self) -> bool {
        self.known
    }

    /// Return the redacted scalar summary of the written value.
    #[must_use]
    pub const fn value(&self) -> StyleValueInspection {
        self.value
    }

    /// Return up to three contributors in contribution order.
    pub fn contributors(&self) -> impl Iterator<Item = StylePropertyId> + '_ {
        self.contributors.iter().flatten().copied()
    }

    /// Return the true contributor count, which may exceed the retained three.
    #[must_use]
    pub const fn contributor_count(&self) -> usize {
        self.contributor_count
    }
}

/// Bounded assignment evidence in ascending retained-key order.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleAssignmentInspection {
    pub(crate) entries: Vec<StyleAssignmentEntry>,
    pub(crate) truncated: bool,
}

impl StyleAssignmentInspection {
    /// Return entries in ascending retained-key order.
    #[must_use]
    pub fn entries(&self) -> &[StyleAssignmentEntry] {
        &self.entries
    }

    /// Return whether the entry bound dropped assignments.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Look up one retained key.
    #[must_use]
    pub fn entry(&self, target: &str) -> Option<&StyleAssignmentEntry> {
        self.entries.iter().find(|entry| entry.target == target)
    }

    /// Return the dynamic heap allocation owned by this evidence, using the
    /// same checked rules as `ResolvedStyleInspection::checked_heap_bytes`.
    #[must_use]
    pub fn checked_heap_bytes(&self) -> Option<usize> {
        let mut total = storage::vec_bytes::<StyleAssignmentEntry>(self.entries.capacity())?;
        for entry in &self.entries {
            total = storage::add(total, entry.target.capacity())?;
        }
        Some(total)
    }
}

/// Final `StyleIR` scalar fields that the retained lowering reads back.
///
/// Padding fields are written by `apply_style_value` too, but retained
/// padding keys mirror their own computed property, so no consumer reads the
/// lowered padding fields and they are not tracked.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LoweredField {
    Direction,
    Width,
    Height,
    Gap,
    Justify,
    Align,
    TextAlign,
    Overflow,
    Foreground,
    Background,
    BorderColor,
    BorderTop,
    BorderRight,
    BorderBottom,
    BorderLeft,
    Radius,
    Opacity,
}

const LOWERED_FIELDS: usize = 17;

impl LoweredField {
    const fn slot(self) -> usize {
        self as usize
    }
}

/// Collects assignments while a lowering inserts retained keys, plus the
/// ephemeral last-writer table of the lowered fields (fixed ids, no heap).
#[derive(Debug, Default)]
pub struct StyleAssignmentRecorder {
    entries: BTreeMap<String, StyleAssignmentEntry>,
    truncated: bool,
    fields: [Option<StylePropertyId>; LOWERED_FIELDS],
}

impl StyleAssignmentRecorder {
    /// Record the actual insertion of `value` under `target`, replacing any
    /// earlier evidence for the same key. An unknown or contributor-less
    /// insertion erases earlier known evidence.
    pub fn record(
        &mut self,
        target: &str,
        cause: StyleAssignmentCause,
        value: &sytui_protocol::PropertyValue,
        contributors: &[StylePropertyId],
        known: bool,
    ) {
        if !self.entries.contains_key(target) && self.entries.len() >= MAX_STYLE_ASSIGNMENT_ENTRIES
        {
            self.truncated = true;
            return;
        }
        let mut retained = [None; MAX_STYLE_ASSIGNMENT_CONTRIBUTORS];
        let (cause, contributor_count) = if known {
            for (slot, property) in retained.iter_mut().zip(contributors) {
                *slot = Some(*property);
            }
            (cause, contributors.len())
        } else {
            (StyleAssignmentCause::Unknown, 0)
        };
        self.entries.insert(
            target.to_owned(),
            StyleAssignmentEntry {
                target: target.to_owned(),
                cause,
                known,
                value: summarize(value),
                contributors: retained,
                contributor_count,
            },
        );
    }

    /// Record that `property` actually assigned `field`, including when the
    /// assigned value equals the previous one.
    pub(crate) fn assign_field(&mut self, field: LoweredField, property: StylePropertyId) {
        self.fields[field.slot()] = Some(property);
    }

    /// Return the last property that actually assigned `field`.
    pub(crate) fn field_source(&self, field: LoweredField) -> Option<StylePropertyId> {
        self.fields[field.slot()]
    }

    /// Forget a key the lowering removed again.
    pub(crate) fn forget(&mut self, target: &str) {
        self.entries.remove(target);
    }

    /// Consume the recorder and return the recorded assignments.
    #[must_use]
    pub fn finish(self) -> StyleAssignmentInspection {
        let mut entries = Vec::with_capacity(self.entries.len());
        entries.extend(self.entries.into_values());
        StyleAssignmentInspection { entries, truncated: self.truncated }
    }
}

fn summarize(value: &sytui_protocol::PropertyValue) -> StyleValueInspection {
    use sytui_protocol::PropertyValue;
    match value {
        PropertyValue::Bool(value) => StyleValueInspection::Boolean(*value),
        PropertyValue::Integer(value) => StyleValueInspection::Integer(*value),
        PropertyValue::Text(text) => StyleValueInspection::Text { bytes: text.as_str().len() },
        PropertyValue::Bytes(bytes) => {
            StyleValueInspection::Bytes { bytes: bytes.as_slice().len() }
        }
        PropertyValue::Gradient(gradient) => StyleValueInspection::Gradient {
            stops: gradient.as_ref().map_or(0, |value| value.stops().len()),
        },
        PropertyValue::Shadow(shadow) => StyleValueInspection::Shadow { present: shadow.is_some() },
    }
}

/// Bounded summary of a typed style length.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLengthInspection {
    /// An automatic layout length.
    Auto,
    /// A fixed cell length with its scalar value.
    Fixed(u32),
    /// A percentage with its bounded basis-point scalar.
    Percent(u32),
    /// A flex length with grow and shrink scalars.
    Flex {
        /// Grow factor.
        grow: u32,
        /// Shrink factor.
        shrink: u32,
    },
    /// A logical-pixel length with its scalar value.
    PixelLogical(u32),
    /// A viewport-relative length; the axis and basis are retained.
    Viewport {
        /// Axis the basis applies to.
        axis: crate::StyleUnitAxis,
        /// Percentage of the viewport extent, in basis points.
        basis_points: u32,
    },
    /// A container-relative length; the axis and basis are retained.
    Container {
        /// Axis the basis applies to.
        axis: crate::StyleUnitAxis,
        /// Percentage of the container extent, in basis points.
        basis_points: u32,
    },
    /// A bounded min/max expression, without recursively exposing its values.
    MinMax,
}

impl StyleLengthInspection {
    /// Return the stable length-kind code.
    #[must_use]
    pub const fn kind(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Fixed(_) => "fixed",
            Self::Percent(_) => "percent",
            Self::Flex { .. } => "flex",
            Self::PixelLogical(_) => "pixel-logical",
            Self::Viewport { .. } => "viewport",
            Self::Container { .. } => "container",
            Self::MinMax => "minmax",
        }
    }
}

/// Redacted scalar summary of one static or typed style value.
///
/// Text, enum spellings, semantic token names, and opaque bytes are never
/// retained.  Numeric values remain available as bounded scalar evidence.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleValueInspection {
    /// Boolean scalar.
    Boolean(bool),
    /// Signed integer scalar.
    Integer(i64),
    /// Fixed-point scalar and scale.
    FixedPoint {
        /// Raw scaled integer.
        raw: i64,
        /// Decimal scale.
        scale: u8,
    },
    /// Fraction scalar.
    Fraction {
        /// Dividend of the fraction.
        numerator: i64,
        /// Positive denominator.
        denominator: u64,
    },
    /// Typed length summary.
    Length(StyleLengthInspection),
    /// Color summary retaining alpha only.
    Color {
        /// Alpha channel.
        alpha: u8,
    },
    /// Semantic color summary; token names are intentionally absent.
    SemanticColor {
        /// Whether the color is a theme token.
        token: bool,
    },
    /// Gradient summary; zero stops represents explicit absence.
    Gradient {
        /// Number of stops.
        stops: usize,
    },
    /// Shadow presence; colors and geometry are omitted.
    Shadow {
        /// Whether a shadow is present.
        present: bool,
    },
    /// Text summary retaining only its UTF-8 byte length.
    Text {
        /// UTF-8 byte length.
        bytes: usize,
    },
    /// Opaque-byte summary retaining only its byte length.
    Bytes {
        /// Byte length.
        bytes: usize,
    },
    /// Enum summary; the member spelling is intentionally absent.
    Enum,
    /// A late-bound runtime slot with no value payload.
    Slot {
        /// Property the slot belongs to.
        property: StylePropertyId,
        /// Slot index within the declaration.
        index: usize,
        /// Value kind the slot resolves to.
        kind: StyleValueKind,
    },
}

impl StyleValueInspection {
    /// Return the canonical value kind.
    #[must_use]
    pub const fn kind(self) -> StyleValueKind {
        match self {
            Self::Boolean(_) => StyleValueKind::Boolean,
            Self::Integer(_) => StyleValueKind::Integer,
            Self::FixedPoint { .. } => StyleValueKind::FixedPoint,
            Self::Fraction { .. } => StyleValueKind::Fraction,
            Self::Length(_) => StyleValueKind::Length,
            Self::Color { .. } => StyleValueKind::Color,
            Self::SemanticColor { .. } => StyleValueKind::SemanticColor,
            Self::Gradient { .. } => StyleValueKind::Gradient,
            Self::Shadow { .. } => StyleValueKind::Shadow,
            Self::Text { .. } => StyleValueKind::Text,
            Self::Bytes { .. } => StyleValueKind::Bytes,
            Self::Enum => StyleValueKind::Enum,
            Self::Slot { kind, .. } => kind,
        }
    }

    /// Return the stable value-kind code.
    #[must_use]
    pub const fn kind_code(self) -> &'static str {
        self.kind().as_str()
    }

    /// Return whether this summary intentionally omits a source value.
    #[must_use]
    pub const fn is_redacted(self) -> bool {
        matches!(
            self,
            Self::SemanticColor { token: true }
                | Self::Gradient { .. }
                | Self::Shadow { .. }
                | Self::Text { .. }
                | Self::Bytes { .. }
                | Self::Enum
        )
    }
}

/// Checked arithmetic shared by every owned-allocation sizing method.
pub mod storage {
    /// Bytes owned by one `Vec` allocation with `capacity` elements of `T`.
    #[must_use]
    pub const fn vec_bytes<T>(capacity: usize) -> Option<usize> {
        capacity.checked_mul(core::mem::size_of::<T>())
    }

    /// Checked addition of two allocation sizes.
    #[must_use]
    pub const fn add(left: usize, right: usize) -> Option<usize> {
        left.checked_add(right)
    }
}
