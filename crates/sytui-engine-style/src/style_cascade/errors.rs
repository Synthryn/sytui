use super::{StylePropertyId, fmt};

/// Stable classification for cascade admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleCascadeErrorKind {
    /// A declaration names no canonical property.
    UnknownProperty,
    /// A declaration targets an explicit unsupported catalog boundary.
    UnsupportedProperty,
    /// A frontend attempted to author a runtime context-only property.
    ContextOnlyProperty,
    /// A declaration value does not satisfy the canonical catalog schema.
    InvalidValue,
    /// A declaration count or source order exceeds the hard bound.
    LimitExceeded,
}

/// Error returned when cascade declarations cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeError {
    kind: StyleCascadeErrorKind,
    message: String,
}

impl StyleCascadeError {
    fn new(kind: StyleCascadeErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn unknown_property(property: StylePropertyId) -> Self {
        Self::new(
            StyleCascadeErrorKind::UnknownProperty,
            format!("style property identifier {property} is not registered"),
        )
    }

    pub(super) fn unsupported_property(name: &str) -> Self {
        Self::new(
            StyleCascadeErrorKind::UnsupportedProperty,
            format!("style property {name} is an unsupported catalog boundary"),
        )
    }

    pub(super) fn context_only_property(name: &str) -> Self {
        Self::new(
            StyleCascadeErrorKind::ContextOnlyProperty,
            format!("style property {name} is supplied by runtime context"),
        )
    }

    pub(super) fn invalid_value(name: &str, detail: &str) -> Self {
        Self::new(
            StyleCascadeErrorKind::InvalidValue,
            format!("style property {name} has an invalid cascade value: {detail}"),
        )
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleCascadeErrorKind::LimitExceeded, message)
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleCascadeErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleCascadeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StyleCascadeError {}
