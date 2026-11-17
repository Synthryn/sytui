use crate::{
    LayoutLength, StyleInvalidation, StylePropertyId, StyleValue, StyleValueKind, StyleValueType,
};

/// Whether a property is continuously interpolable or changes discretely.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionPropertyMode {
    /// The property schema has a typed interpolation contract.
    Interpolated,
    /// The property changes only at a discrete timeline boundary.
    Discrete,
}

impl MotionPropertyMode {
    /// Return whether interpolation is admitted by the declaration compiler.
    #[must_use]
    pub const fn is_interpolated(self) -> bool {
        matches!(self, Self::Interpolated)
    }
}

/// A resolved property contract retained by a compiled timeline.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionProperty {
    pub(super) id: StylePropertyId,
    pub(super) name: String,
    pub(super) mode: MotionPropertyMode,
    pub(super) value_kind: StyleValueKind,
    pub(super) value_type: StyleValueType,
    pub(super) invalidation: StyleInvalidation,
}

impl CompiledMotionProperty {
    /// Return the canonical property identity.
    #[must_use]
    pub const fn id(&self) -> StylePropertyId {
        self.id
    }

    /// Return the canonical property name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return interpolation mode.
    #[must_use]
    pub const fn mode(&self) -> MotionPropertyMode {
        self.mode
    }

    /// Return the value schema kind.
    #[must_use]
    pub const fn value_kind(&self) -> StyleValueKind {
        self.value_kind
    }

    /// Return the resolved value schema used to validate sampled values.
    #[must_use]
    pub const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the invalidation class used by the owning style catalog.
    #[must_use]
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.invalidation
    }

    /// Return whether this property has a typed interpolation contract.
    #[must_use]
    pub const fn is_interpolated(&self) -> bool {
        self.mode.is_interpolated()
    }
}

pub(super) fn is_interpolable_schema(name: &str, kind: StyleValueKind) -> bool {
    matches!(
        kind,
        StyleValueKind::Integer
            | StyleValueKind::FixedPoint
            | StyleValueKind::Fraction
            | StyleValueKind::Length
            | StyleValueKind::Color
    ) || (matches!(name, "color" | "background-color" | "border-color" | "outline-color")
        && matches!(kind, StyleValueKind::SemanticColor))
}

pub(super) fn concrete_mode(
    property: &CompiledMotionProperty,
    values: &[&StyleValue],
) -> MotionPropertyMode {
    if property.mode == MotionPropertyMode::Discrete
        || !is_interpolable_schema(property.name(), property.value_kind())
        || values.is_empty()
        || !concrete_values_compatible(property, values)
    {
        MotionPropertyMode::Discrete
    } else {
        MotionPropertyMode::Interpolated
    }
}

pub(super) fn concrete_values_compatible(
    property: &CompiledMotionProperty,
    values: &[&StyleValue],
) -> bool {
    let Some(first) = values.first() else { return false };
    if !schema_accepts_value(property.value_kind(), first.kind()) {
        return false;
    }
    values.iter().all(|value| concrete_values_match(first, value))
}

fn schema_accepts_value(schema: StyleValueKind, value: StyleValueKind) -> bool {
    schema == value || (schema == StyleValueKind::SemanticColor && value == StyleValueKind::Color)
}

fn concrete_values_match(first: &StyleValue, value: &StyleValue) -> bool {
    match (first, value) {
        (StyleValue::Color(_), StyleValue::Color(_)) => true,
        (
            StyleValue::FixedPoint { scale: left, .. },
            StyleValue::FixedPoint { scale: right, .. },
        ) => left == right,
        (StyleValue::Length(left), StyleValue::Length(right)) => {
            length_families_match(*left, *right)
        }
        (left, right)
            if left.kind() == right.kind()
                && !matches!(
                    left,
                    StyleValue::SemanticColor(_) | StyleValue::Gradient(_) | StyleValue::Shadow(_)
                ) =>
        {
            true
        }
        _ => false,
    }
}

fn length_families_match(left: LayoutLength, right: LayoutLength) -> bool {
    matches!(
        (left, right),
        (LayoutLength::Fixed(_), LayoutLength::Fixed(_))
            | (LayoutLength::Percent(_), LayoutLength::Percent(_))
            | (LayoutLength::Flex { .. }, LayoutLength::Flex { .. })
    )
}
