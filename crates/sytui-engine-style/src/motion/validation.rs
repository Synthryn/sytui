use std::fmt;

use crate::{StylePropertyId, StyleValue};

use super::interpolation::{
    CompiledMotionProperty, MotionPropertyMode, concrete_values_compatible, is_interpolable_schema,
};
use super::model::MotionPropertyRef;
use super::scheduling::MotionCompiler;

/// Maximum properties in one transition or keyframe set.
pub const MAX_MOTION_PROPERTIES: usize = 16;
/// Maximum keyframes in one named keyframe set.
pub const MAX_MOTION_KEYFRAMES: usize = 64;
/// Maximum property declarations across one named keyframe set.
pub const MAX_MOTION_KEYFRAME_DECLARATIONS: usize = 256;
/// Maximum transition, animation, or keyframe sets in one declaration list.
pub const MAX_MOTION_TIMELINES: usize = 16;
/// Maximum UTF-8 bytes in a named animation or keyframe set.
pub const MAX_MOTION_NAME_BYTES: usize = 128;
/// Maximum duration admitted by the application timeline.
pub const MAX_MOTION_DURATION_MS: u32 = crate::MAX_LAYOUT_DIMENSION;
/// Maximum delay admitted by the application timeline.
pub const MAX_MOTION_DELAY_MS: u32 = crate::MAX_LAYOUT_DIMENSION;
/// Maximum finite repeat count admitted by the application timeline.
pub const MAX_MOTION_REPEAT: u32 = crate::MAX_LAYOUT_DIMENSION;
/// Maximum keyframe offset in basis points (`10_000` is 100%).
pub const MAX_MOTION_OFFSET: u16 = 10_000;

/// Bounds applied before motion declarations allocate or compile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MotionLimits {
    /// Maximum properties in one declaration.
    pub max_properties: usize,
    /// Maximum keyframes in one named set.
    pub max_keyframes: usize,
    /// Maximum total property declarations in one named set.
    pub max_keyframe_declarations: usize,
    /// Maximum name length in UTF-8 bytes.
    pub max_name_bytes: usize,
    /// Maximum duration in milliseconds.
    pub max_duration_ms: u32,
    /// Maximum delay in milliseconds.
    pub max_delay_ms: u32,
    /// Maximum finite repeat count.
    pub max_repeat: u32,
    /// Maximum transition, animation, and keyframe sets in one input.
    pub max_timelines: usize,
}

impl MotionLimits {
    /// Construct and validate custom motion bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    #[expect(
        clippy::too_many_arguments,
        reason = "The bounded constructor mirrors the independently configurable motion limits."
    )]
    pub fn new(
        max_properties: usize,
        max_keyframes: usize,
        max_keyframe_declarations: usize,
        max_name_bytes: usize,
        max_duration_ms: u32,
        max_delay_ms: u32,
        max_repeat: u32,
        max_timelines: usize,
    ) -> Result<Self, MotionCompileError> {
        let limits = Self {
            max_properties,
            max_keyframes,
            max_keyframe_declarations,
            max_name_bytes,
            max_duration_ms,
            max_delay_ms,
            max_repeat,
            max_timelines,
        };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate custom bounds against the canonical application ceiling.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    pub fn validate(self) -> Result<(), MotionCompileError> {
        if self.max_properties == 0 || self.max_properties > MAX_MOTION_PROPERTIES {
            return Err(MotionCompileError::limit(format!(
                "motion property limit must be in 1..={MAX_MOTION_PROPERTIES}"
            )));
        }
        if self.max_keyframes == 0 || self.max_keyframes > MAX_MOTION_KEYFRAMES {
            return Err(MotionCompileError::limit(format!(
                "motion keyframe limit must be in 1..={MAX_MOTION_KEYFRAMES}"
            )));
        }
        if self.max_keyframe_declarations == 0
            || self.max_keyframe_declarations > MAX_MOTION_KEYFRAME_DECLARATIONS
        {
            return Err(MotionCompileError::limit(format!(
                "motion keyframe declaration limit must be in 1..={MAX_MOTION_KEYFRAME_DECLARATIONS}"
            )));
        }
        if self.max_name_bytes == 0 || self.max_name_bytes > MAX_MOTION_NAME_BYTES {
            return Err(MotionCompileError::limit(format!(
                "motion name limit must be in 1..={MAX_MOTION_NAME_BYTES}"
            )));
        }
        if self.max_duration_ms > MAX_MOTION_DURATION_MS {
            return Err(MotionCompileError::limit(format!(
                "motion duration limit exceeds maximum {MAX_MOTION_DURATION_MS}"
            )));
        }
        if self.max_delay_ms > MAX_MOTION_DELAY_MS {
            return Err(MotionCompileError::limit(format!(
                "motion delay limit exceeds maximum {MAX_MOTION_DELAY_MS}"
            )));
        }
        if self.max_repeat > MAX_MOTION_REPEAT {
            return Err(MotionCompileError::limit(format!(
                "motion repeat limit exceeds maximum {MAX_MOTION_REPEAT}"
            )));
        }
        if self.max_timelines == 0 || self.max_timelines > MAX_MOTION_TIMELINES {
            return Err(MotionCompileError::limit(format!(
                "motion timeline limit must be in 1..={MAX_MOTION_TIMELINES}"
            )));
        }
        Ok(())
    }
}

impl Default for MotionLimits {
    fn default() -> Self {
        Self {
            max_properties: MAX_MOTION_PROPERTIES,
            max_keyframes: MAX_MOTION_KEYFRAMES,
            max_keyframe_declarations: MAX_MOTION_KEYFRAME_DECLARATIONS,
            max_name_bytes: MAX_MOTION_NAME_BYTES,
            max_duration_ms: MAX_MOTION_DURATION_MS,
            max_delay_ms: MAX_MOTION_DELAY_MS,
            max_repeat: MAX_MOTION_REPEAT,
            max_timelines: MAX_MOTION_TIMELINES,
        }
    }
}

/// Stable classification for a failed motion declaration.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum MotionCompileErrorKind {
    /// The declaration shape or value is malformed.
    InvalidValue,
    /// A property/name cannot be resolved in the canonical catalog.
    UnknownProperty,
    /// A property is known but cannot be used by the motion boundary.
    UnsupportedProperty,
    /// A declaration violates a configured bound.
    LimitExceeded,
    /// A property or keyframe name occurs more than once where uniqueness is required.
    Duplicate,
    /// A referenced keyframe set does not exist.
    MissingKeyframes,
}

impl MotionCompileErrorKind {
    /// Return the stable diagnostic code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidValue => "SYTUI_MOTION_INVALID_VALUE",
            Self::UnknownProperty => "SYTUI_MOTION_UNKNOWN_PROPERTY",
            Self::UnsupportedProperty => "SYTUI_MOTION_UNSUPPORTED_PROPERTY",
            Self::LimitExceeded => "SYTUI_MOTION_LIMIT_EXCEEDED",
            Self::Duplicate => "SYTUI_MOTION_DUPLICATE",
            Self::MissingKeyframes => "SYTUI_MOTION_MISSING_KEYFRAMES",
        }
    }

    /// Alias for [`Self::as_str`].
    #[must_use]
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// Error returned when a typed motion declaration cannot be compiled.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionCompileError {
    kind: MotionCompileErrorKind,
    property: Option<StylePropertyId>,
    name: Option<String>,
    message: String,
}

impl MotionCompileError {
    pub(super) fn new(
        kind: MotionCompileErrorKind,
        property: Option<StylePropertyId>,
        name: Option<String>,
        message: impl Into<String>,
    ) -> Self {
        Self { kind, property, name, message: message.into() }
    }

    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self::new(MotionCompileErrorKind::InvalidValue, None, None, message)
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self::new(MotionCompileErrorKind::LimitExceeded, None, None, message)
    }

    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(&self) -> MotionCompileErrorKind {
        self.kind
    }

    /// Return the stable diagnostic code.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.kind.code()
    }

    /// Return the property identity associated with this error, when known.
    #[must_use]
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the keyframe or property name associated with this error.
    #[must_use]
    pub fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    /// Return the stable error detail.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for MotionCompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code(), self.message)
    }
}

impl std::error::Error for MotionCompileError {}

/// Stable non-fatal diagnostic emitted for a discrete or simplified motion.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum MotionDiagnosticCode {
    /// A known property has no typed interpolation contract.
    NonAnimatableProperty,
    /// A keyframe property has incompatible value kinds.
    ValueKindMismatch,
    /// A known property is outside the executable catalog support boundary.
    UnsupportedProperty,
    /// Motion policy intentionally removed continuous motion.
    MotionDisabled,
    /// Motion policy intentionally reduced continuous motion.
    MotionSimplified,
}

impl MotionDiagnosticCode {
    /// Return the stable machine-readable code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NonAnimatableProperty => "SYTUI_MOTION_NON_ANIMATABLE_PROPERTY",
            Self::ValueKindMismatch => "SYTUI_MOTION_VALUE_KIND_MISMATCH",
            Self::UnsupportedProperty => "SYTUI_MOTION_UNSUPPORTED_PROPERTY",
            Self::MotionDisabled => "SYTUI_MOTION_DISABLED",
            Self::MotionSimplified => "SYTUI_MOTION_SIMPLIFIED",
        }
    }

    /// Alias for [`Self::as_str`].
    #[must_use]
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// One stable non-fatal motion diagnostic.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionDiagnostic {
    code: MotionDiagnosticCode,
    property: Option<StylePropertyId>,
    property_name: Option<String>,
    detail: String,
}

impl MotionDiagnostic {
    pub(super) fn new(
        code: MotionDiagnosticCode,
        property: Option<StylePropertyId>,
        property_name: Option<&str>,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            code,
            property,
            property_name: property_name.map(str::to_owned),
            detail: detail.into(),
        }
    }

    /// Return the stable diagnostic classification.
    #[must_use]
    pub const fn kind(&self) -> MotionDiagnosticCode {
        self.code
    }

    /// Return the stable diagnostic code.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.code.code()
    }

    /// Return the associated property identity, when known.
    #[must_use]
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the associated canonical property name, when known.
    #[must_use]
    pub fn property_name(&self) -> Option<&str> {
        self.property_name.as_deref()
    }

    /// Return the stable diagnostic detail.
    #[must_use]
    pub fn detail(&self) -> &str {
        &self.detail
    }

    /// Return a complete stable diagnostic string.
    #[must_use]
    pub fn message(&self) -> String {
        match self.property_name() {
            Some(name) => format!("{}: {} ({name})", self.code(), self.detail),
            None => format!("{}: {}", self.code(), self.detail),
        }
    }
}

impl MotionLimits {
    pub(super) const fn const_default() -> Self {
        Self {
            max_properties: MAX_MOTION_PROPERTIES,
            max_keyframes: MAX_MOTION_KEYFRAMES,
            max_keyframe_declarations: MAX_MOTION_KEYFRAME_DECLARATIONS,
            max_name_bytes: MAX_MOTION_NAME_BYTES,
            max_duration_ms: MAX_MOTION_DURATION_MS,
            max_delay_ms: MAX_MOTION_DELAY_MS,
            max_repeat: MAX_MOTION_REPEAT,
            max_timelines: MAX_MOTION_TIMELINES,
        }
    }
}

impl MotionCompiler<'_> {
    pub(super) fn resolve_property(
        &self,
        property: &MotionPropertyRef,
    ) -> Result<CompiledMotionProperty, MotionCompileError> {
        let entry = match property {
            MotionPropertyRef::Id(id) => self.catalog.get(*id),
            MotionPropertyRef::Name(name) => {
                validate_name(name, self.limits.max_name_bytes, "motion property name")?;
                self.catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name)
            }
        }
        .ok_or_else(|| {
            let (property, name) = match property {
                MotionPropertyRef::Id(id) => (Some(*id), None),
                MotionPropertyRef::Name(name) => (None, Some(name.clone())),
            };
            MotionCompileError::new(
                MotionCompileErrorKind::UnknownProperty,
                property,
                name,
                "motion property is absent from the canonical style catalog",
            )
        })?;
        if matches!(
            entry.value_type(),
            crate::StyleValueType::Gradient | crate::StyleValueType::Shadow
        ) {
            return Err(MotionCompileError::new(
                MotionCompileErrorKind::UnsupportedProperty,
                Some(entry.id()),
                Some(entry.name().to_owned()),
                "rich style motion has no executable interpolation or parameter carrier",
            ));
        }
        let mode = if entry.is_supported()
            && is_interpolable_schema(entry.name(), entry.value_type().kind())
        {
            MotionPropertyMode::Interpolated
        } else {
            MotionPropertyMode::Discrete
        };
        Ok(CompiledMotionProperty {
            id: entry.id(),
            name: entry.name().to_owned(),
            mode,
            value_kind: entry.value_type().kind(),
            value_type: entry.value_type().clone(),
            invalidation: entry.invalidation(),
        })
    }

    pub(super) fn record_mode_diagnostic(
        &self,
        property: &CompiledMotionProperty,
        diagnostics: &mut Vec<MotionDiagnostic>,
    ) {
        if !self.catalog.get(property.id).is_some_and(crate::StyleCatalogEntry::is_supported) {
            diagnostics.push(MotionDiagnostic::new(
                MotionDiagnosticCode::UnsupportedProperty,
                Some(property.id),
                Some(&property.name),
                "property is retained as a discrete state change because its catalog support is explicit",
            ));
        } else if !property.is_interpolated() {
            diagnostics.push(MotionDiagnostic::new(
                MotionDiagnosticCode::NonAnimatableProperty,
                Some(property.id),
                Some(&property.name),
                "property changes discretely because no typed interpolation contract exists",
            ));
        }
    }

    pub(super) fn record_keyframe_diagnostic(
        &self,
        property: &CompiledMotionProperty,
        values: &[&StyleValue],
        diagnostics: &mut Vec<MotionDiagnostic>,
    ) {
        if !self.catalog.get(property.id).is_some_and(crate::StyleCatalogEntry::is_supported)
            || !is_interpolable_schema(property.name(), property.value_kind)
        {
            self.record_mode_diagnostic(property, diagnostics);
        } else if !concrete_values_compatible(property, values) {
            diagnostics.push(MotionDiagnostic::new(
                MotionDiagnosticCode::ValueKindMismatch,
                Some(property.id),
                Some(&property.name),
                "keyframe values do not share one typed interpolation kind",
            ));
        }
    }
}
pub(super) fn collect_bounded<I>(
    values: I,
    maximum: usize,
    message: &str,
) -> Result<Vec<I::Item>, MotionCompileError>
where
    I: IntoIterator,
{
    let mut iterator = values.into_iter();
    let (lower, upper) = iterator.size_hint();
    if lower > maximum || upper.is_some_and(|count| count > maximum) {
        return Err(MotionCompileError::limit(message));
    }
    let mut retained = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { break };
        retained.push(value);
    }
    if iterator.next().is_some() {
        return Err(MotionCompileError::limit(message));
    }
    Ok(retained)
}

pub(super) fn validate_name(
    value: &str,
    maximum: usize,
    label: &str,
) -> Result<(), MotionCompileError> {
    if value.is_empty() || value.len() > maximum {
        return Err(MotionCompileError::invalid(format!(
            "{label} must be 1..={maximum} UTF-8 bytes"
        )));
    }
    if value.bytes().next().is_none_or(|byte| !byte.is_ascii_alphabetic() && byte != b'_')
        || !value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(MotionCompileError::invalid(format!("{label} must be an ASCII identifier")));
    }
    Ok(())
}
