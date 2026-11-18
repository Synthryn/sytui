//! Motion declarations: properties, values, keyframes, transitions and animations.

use super::interpolation::CompiledMotionProperty;
use super::timing::{MotionEasing, MotionPolicy, MotionStatus, MotionTiming};
use super::validation::{
    MAX_MOTION_KEYFRAMES, MAX_MOTION_NAME_BYTES, MAX_MOTION_PROPERTIES, MAX_MOTION_TIMELINES,
    MotionCompileError, MotionDiagnostic, collect_bounded, validate_name,
};
use crate::{StylePropertyId, StyleValue};

/// A property reference accepted by a transition or keyframe declaration.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum MotionPropertyRef {
    /// A canonical registry property identity.
    Id(StylePropertyId),
    /// A canonical property name resolved during compilation.
    Name(String),
}

impl From<StylePropertyId> for MotionPropertyRef {
    fn from(value: StylePropertyId) -> Self {
        Self::Id(value)
    }
}

impl From<&str> for MotionPropertyRef {
    fn from(value: &str) -> Self {
        Self::Name(value.to_owned())
    }
}

impl From<String> for MotionPropertyRef {
    fn from(value: String) -> Self {
        Self::Name(value)
    }
}

/// One keyframe property value before catalog resolution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionValueDeclaration {
    property: MotionPropertyRef,
    value: StyleValue,
}

impl MotionValueDeclaration {
    /// Construct one typed property value.
    #[must_use]
    pub fn new(property: impl Into<MotionPropertyRef>, value: StyleValue) -> Self {
        Self { property: property.into(), value }
    }

    /// Return the unresolved property reference.
    #[must_use]
    pub const fn property(&self) -> &MotionPropertyRef {
        &self.property
    }

    /// Return the typed value.
    #[must_use]
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }
}

/// One keyframe at a normalized offset.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionKeyframe {
    offset: u16,
    declarations: Vec<MotionValueDeclaration>,
}

impl MotionKeyframe {
    /// Construct a keyframe while enforcing the canonical declaration bound.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] declarations. The iterator is consumed only
    /// through the bound plus one element.
    pub fn new<I>(offset: u16, declarations: I) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = MotionValueDeclaration>,
    {
        Ok(Self {
            offset,
            declarations: collect_bounded(
                declarations,
                MAX_MOTION_PROPERTIES,
                "motion keyframe property limit exceeded",
            )?,
        })
    }

    /// Construct a keyframe from property/value pairs.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] declarations.
    pub fn from_values<I, P>(offset: u16, declarations: I) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = (P, StyleValue)>,
        P: Into<MotionPropertyRef>,
    {
        Self::new(
            offset,
            declarations
                .into_iter()
                .map(|(property, value)| MotionValueDeclaration::new(property, value)),
        )
    }

    /// Return the normalized offset in basis points.
    #[must_use]
    pub const fn offset(&self) -> u16 {
        self.offset
    }

    /// Return property declarations in source order.
    #[must_use]
    pub fn declarations(&self) -> &[MotionValueDeclaration] {
        &self.declarations
    }
}

/// A named, bounded keyframe declaration set.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyframeSet {
    name: String,
    frames: Vec<MotionKeyframe>,
}

impl KeyframeSet {
    /// Construct a named keyframe set while enforcing the canonical frame bound.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_KEYFRAMES`] frames. The iterator is consumed only through
    /// the bound plus one element.
    pub fn new<I>(name: impl AsRef<str>, frames: I) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = MotionKeyframe>,
    {
        validate_name(name.as_ref(), MAX_MOTION_NAME_BYTES, "keyframe name")?;
        Ok(Self {
            name: name.as_ref().to_owned(),
            frames: collect_bounded(
                frames,
                MAX_MOTION_KEYFRAMES,
                "motion keyframe limit exceeded",
            )?,
        })
    }

    /// Return the keyframe set name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return keyframes in source order.
    #[must_use]
    pub fn frames(&self) -> &[MotionKeyframe] {
        &self.frames
    }
}

/// A transition declaration before catalog resolution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TransitionDeclaration {
    properties: Vec<MotionPropertyRef>,
    timing: MotionTiming,
}

impl TransitionDeclaration {
    /// Construct a transition declaration with a duration.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] properties.
    pub fn new<I, P>(properties: I, duration_ms: u32) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = P>,
        P: Into<MotionPropertyRef>,
    {
        Ok(Self {
            properties: collect_bounded(
                properties.into_iter().map(Into::into),
                MAX_MOTION_PROPERTIES,
                "motion transition property limit exceeded",
            )?,
            timing: MotionTiming::new(duration_ms),
        })
    }

    /// Construct a transition from complete timing metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator contains more than
    /// [`MAX_MOTION_PROPERTIES`] properties.
    pub fn with_timing<I, P>(
        properties: I,
        timing: MotionTiming,
    ) -> Result<Self, MotionCompileError>
    where
        I: IntoIterator<Item = P>,
        P: Into<MotionPropertyRef>,
    {
        Ok(Self {
            properties: collect_bounded(
                properties.into_iter().map(Into::into),
                MAX_MOTION_PROPERTIES,
                "motion transition property limit exceeded",
            )?,
            timing,
        })
    }

    /// Return transition properties in source order.
    #[must_use]
    pub fn properties(&self) -> &[MotionPropertyRef] {
        &self.properties
    }

    /// Return transition timing.
    #[must_use]
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return a transition with a changed delay.
    #[must_use]
    pub const fn with_delay(mut self, value: u32) -> Self {
        self.timing = self.timing.with_delay(value);
        self
    }

    /// Return a transition with a changed easing.
    #[must_use]
    pub const fn with_easing(mut self, value: MotionEasing) -> Self {
        self.timing = self.timing.with_easing(value);
        self
    }
}

/// An animation declaration referencing a named keyframe set.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnimationDeclaration {
    name: String,
    timing: MotionTiming,
}

impl AnimationDeclaration {
    /// Construct an animation declaration with a duration.
    ///
    /// # Errors
    ///
    /// Returns an error when the animation name is not a bounded identifier.
    pub fn new(name: impl AsRef<str>, duration_ms: u32) -> Result<Self, MotionCompileError> {
        validate_name(name.as_ref(), MAX_MOTION_NAME_BYTES, "animation name")?;
        Ok(Self { name: name.as_ref().to_owned(), timing: MotionTiming::new(duration_ms) })
    }

    /// Construct an animation declaration from complete timing metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when the animation name is not a bounded identifier.
    pub fn with_timing(
        name: impl AsRef<str>,
        timing: MotionTiming,
    ) -> Result<Self, MotionCompileError> {
        validate_name(name.as_ref(), MAX_MOTION_NAME_BYTES, "animation name")?;
        Ok(Self { name: name.as_ref().to_owned(), timing })
    }

    /// Return the referenced keyframe set name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return animation timing.
    #[must_use]
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }
}

/// Complete motion declaration input for one style program.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct MotionDeclarations {
    transitions: Vec<TransitionDeclaration>,
    keyframes: Vec<KeyframeSet>,
    animations: Vec<AnimationDeclaration>,
}

impl MotionDeclarations {
    /// Construct an empty declaration set.
    #[must_use]
    pub const fn new() -> Self {
        Self { transitions: Vec::new(), keyframes: Vec::new(), animations: Vec::new() }
    }

    /// Add a transition declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when this input already contains
    /// [`MAX_MOTION_TIMELINES`] declarations.
    pub fn push_transition(
        &mut self,
        transition: TransitionDeclaration,
    ) -> Result<(), MotionCompileError> {
        self.reserve_timeline()?;
        self.transitions.push(transition);
        Ok(())
    }

    /// Add a keyframe set.
    ///
    /// # Errors
    ///
    /// Returns an error when this input already contains
    /// [`MAX_MOTION_TIMELINES`] declarations.
    pub fn push_keyframes(&mut self, keyframes: KeyframeSet) -> Result<(), MotionCompileError> {
        self.reserve_timeline()?;
        self.keyframes.push(keyframes);
        Ok(())
    }

    /// Add an animation declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when this input already contains
    /// [`MAX_MOTION_TIMELINES`] declarations.
    pub fn push_animation(
        &mut self,
        animation: AnimationDeclaration,
    ) -> Result<(), MotionCompileError> {
        self.reserve_timeline()?;
        self.animations.push(animation);
        Ok(())
    }

    /// Return transitions in source order.
    #[must_use]
    pub fn transitions(&self) -> &[TransitionDeclaration] {
        &self.transitions
    }

    /// Return keyframe sets in source order.
    #[must_use]
    pub fn keyframes(&self) -> &[KeyframeSet] {
        &self.keyframes
    }

    /// Return animations in source order.
    #[must_use]
    pub fn animations(&self) -> &[AnimationDeclaration] {
        &self.animations
    }

    fn reserve_timeline(&self) -> Result<(), MotionCompileError> {
        let count = self
            .transitions
            .len()
            .checked_add(self.keyframes.len())
            .and_then(|count| count.checked_add(self.animations.len()))
            .ok_or_else(|| MotionCompileError::limit("motion timeline count overflow"))?;
        if count >= MAX_MOTION_TIMELINES {
            return Err(MotionCompileError::limit("motion timeline limit exceeded"));
        }
        Ok(())
    }
}

/// One compiled keyframe declaration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionValue {
    pub(super) property: CompiledMotionProperty,
    pub(super) value: StyleValue,
}

impl CompiledMotionValue {
    /// Return the resolved property contract.
    #[must_use]
    pub const fn property(&self) -> &CompiledMotionProperty {
        &self.property
    }

    /// Return the typed value.
    #[must_use]
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }
}

/// One compiled keyframe at a normalized offset.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionKeyframe {
    pub(super) offset: u16,
    pub(super) declarations: Vec<CompiledMotionValue>,
}

impl CompiledMotionKeyframe {
    /// Return the normalized offset in basis points.
    #[must_use]
    pub const fn offset(&self) -> u16 {
        self.offset
    }

    /// Return compiled values in source order.
    #[must_use]
    pub fn declarations(&self) -> &[CompiledMotionValue] {
        &self.declarations
    }
}

/// Compiled named keyframes retained for the interpolation phase.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledKeyframes {
    pub(super) name: String,
    pub(super) frames: Vec<CompiledMotionKeyframe>,
    pub(super) properties: Vec<CompiledMotionProperty>,
    pub(super) diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledKeyframes {
    /// Return the canonical keyframe set name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return compiled keyframes in source order.
    #[must_use]
    pub fn frames(&self) -> &[CompiledMotionKeyframe] {
        &self.frames
    }

    /// Return the union of properties in first-seen order.
    #[must_use]
    pub fn properties(&self) -> &[CompiledMotionProperty] {
        &self.properties
    }

    /// Return non-fatal diagnostics.
    #[must_use]
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }

    /// Return whether any property changes discretely.
    #[must_use]
    pub fn has_discrete_properties(&self) -> bool {
        self.properties.iter().any(|property| !property.is_interpolated())
    }
}

/// Compiled transition declaration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledTransition {
    pub(super) properties: Vec<CompiledMotionProperty>,
    pub(super) timing: MotionTiming,
    pub(super) status: MotionStatus,
    pub(super) diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledTransition {
    /// Return compiled properties in source order.
    #[must_use]
    pub fn properties(&self) -> &[CompiledMotionProperty] {
        &self.properties
    }

    /// Return policy-adjusted timing.
    #[must_use]
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return policy-adjusted status.
    #[must_use]
    pub const fn status(&self) -> MotionStatus {
        self.status
    }

    /// Return non-fatal diagnostics.
    #[must_use]
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }
}

/// Compiled animation declaration and its resolved keyframes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledAnimation {
    pub(super) name: String,
    pub(super) timing: MotionTiming,
    pub(super) status: MotionStatus,
    pub(super) keyframes: CompiledKeyframes,
    pub(super) diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledAnimation {
    /// Return the referenced keyframe set name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return policy-adjusted timing.
    #[must_use]
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return policy-adjusted status.
    #[must_use]
    pub const fn status(&self) -> MotionStatus {
        self.status
    }

    /// Return compiled named keyframes.
    #[must_use]
    pub const fn keyframes(&self) -> &CompiledKeyframes {
        &self.keyframes
    }

    /// Return non-fatal diagnostics from policy and keyframe compilation.
    #[must_use]
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }
}

/// Complete compiled motion timeline collection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledMotionTimeline {
    pub(super) transitions: Vec<CompiledTransition>,
    pub(super) keyframes: Vec<CompiledKeyframes>,
    pub(super) animations: Vec<CompiledAnimation>,
    pub(super) policy: MotionPolicy,
    pub(super) diagnostics: Vec<MotionDiagnostic>,
}

impl CompiledMotionTimeline {
    /// Return transitions in source order.
    #[must_use]
    pub fn transitions(&self) -> &[CompiledTransition] {
        &self.transitions
    }

    /// Return named keyframes in source order.
    #[must_use]
    pub fn keyframes(&self) -> &[CompiledKeyframes] {
        &self.keyframes
    }

    /// Return animations in source order.
    #[must_use]
    pub fn animations(&self) -> &[CompiledAnimation] {
        &self.animations
    }

    /// Return the policy used during compilation.
    #[must_use]
    pub const fn policy(&self) -> MotionPolicy {
        self.policy
    }

    /// Return all non-fatal diagnostics in deterministic declaration order.
    #[must_use]
    pub fn diagnostics(&self) -> &[MotionDiagnostic] {
        &self.diagnostics
    }

    /// Return whether this compilation contains no executable timeline.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.transitions.is_empty() && self.animations.is_empty() && self.keyframes.is_empty()
    }
}
