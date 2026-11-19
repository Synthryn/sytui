//! Typed transition and keyframe compiler over the canonical style catalog.

use crate::StyleCatalog;

use super::interpolation::{CompiledMotionProperty, MotionPropertyMode, concrete_mode};
use super::model::{
    AnimationDeclaration, CompiledAnimation, CompiledKeyframes, CompiledMotionKeyframe,
    CompiledMotionTimeline, CompiledMotionValue, CompiledTransition, KeyframeSet,
    MotionDeclarations, MotionKeyframe, TransitionDeclaration,
};
use super::timing::MotionPolicy;
use super::validation::{
    MAX_MOTION_OFFSET, MotionCompileError, MotionCompileErrorKind, MotionDiagnostic, MotionLimits,
    validate_name,
};

/// Typed transition/keyframe compiler over the canonical style catalog.
#[derive(Debug)]
pub struct MotionCompiler<'a> {
    pub(super) catalog: &'a StyleCatalog,
    pub(super) limits: MotionLimits,
    pub(super) policy: MotionPolicy,
}

impl<'a> MotionCompiler<'a> {
    /// Construct a compiler with canonical bounds and full motion policy.
    #[must_use]
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog, limits: MotionLimits::const_default(), policy: MotionPolicy::Full }
    }

    /// Construct a compiler with custom bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied limits exceed the canonical ceiling.
    pub fn with_limits(
        catalog: &'a StyleCatalog,
        limits: MotionLimits,
    ) -> Result<Self, MotionCompileError> {
        limits.validate()?;
        Ok(Self { catalog, limits, policy: MotionPolicy::Full })
    }

    /// Return the catalog used for property identity and value validation.
    #[must_use]
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Return configured motion bounds.
    #[must_use]
    pub const fn limits(&self) -> MotionLimits {
        self.limits
    }

    /// Return the host motion policy.
    #[must_use]
    pub const fn policy(&self) -> MotionPolicy {
        self.policy
    }

    /// Return a compiler with a host motion policy.
    #[must_use]
    pub const fn with_policy(mut self, policy: MotionPolicy) -> Self {
        self.policy = policy;
        self
    }

    /// Compile one transition declaration transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when timing, property identity, or declaration bounds
    /// are invalid.
    pub fn compile_transition(
        &self,
        declaration: &TransitionDeclaration,
    ) -> Result<CompiledTransition, MotionCompileError> {
        let timing = self.apply_timing(declaration.timing())?;
        if declaration.properties().is_empty() {
            return Err(MotionCompileError::invalid(
                "motion transition must name at least one property",
            ));
        }
        if declaration.properties().len() > self.limits.max_properties {
            return Err(MotionCompileError::limit("motion transition property limit exceeded"));
        }
        let mut properties = Vec::with_capacity(declaration.properties().len());
        let mut diagnostics = Vec::new();
        for property in declaration.properties() {
            let property = self.resolve_property(property)?;
            if properties.iter().any(|item: &CompiledMotionProperty| item.id == property.id) {
                return Err(MotionCompileError::new(
                    MotionCompileErrorKind::Duplicate,
                    Some(property.id),
                    Some(property.name.clone()),
                    "motion transition property occurs more than once",
                ));
            }
            self.record_mode_diagnostic(&property, &mut diagnostics);
            properties.push(property);
        }
        let (timing, status) = self.policy_timing(timing, &mut diagnostics);
        Ok(CompiledTransition { properties, timing, status, diagnostics })
    }

    /// Compile one named keyframe set transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when names, offsets, values, or declaration bounds are
    /// invalid.
    pub fn compile_keyframes(
        &self,
        declaration: &KeyframeSet,
    ) -> Result<CompiledKeyframes, MotionCompileError> {
        validate_name(declaration.name(), self.limits.max_name_bytes, "keyframe name")?;
        if declaration.frames().len() < 2 {
            return Err(MotionCompileError::invalid(
                "motion keyframe set must contain at least two frames",
            ));
        }
        if declaration.frames().len() > self.limits.max_keyframes {
            return Err(MotionCompileError::limit("motion keyframe limit exceeded"));
        }

        let mut frames = Vec::with_capacity(declaration.frames().len());
        let mut diagnostics = Vec::new();
        let mut previous_offset = None;
        let mut total_declarations = 0_usize;
        for frame in declaration.frames() {
            if frame.offset() > MAX_MOTION_OFFSET {
                return Err(MotionCompileError::invalid(format!(
                    "motion keyframe offset {} exceeds {MAX_MOTION_OFFSET}",
                    frame.offset()
                )));
            }
            if previous_offset.is_some_and(|previous| frame.offset() < previous) {
                return Err(MotionCompileError::invalid(
                    "motion keyframe offsets must be in nondecreasing order",
                ));
            }
            previous_offset = Some(frame.offset());
            total_declarations =
                total_declarations.checked_add(frame.declarations().len()).ok_or_else(|| {
                    MotionCompileError::limit("motion keyframe declaration count overflow")
                })?;
            if total_declarations > self.limits.max_keyframe_declarations {
                return Err(MotionCompileError::limit(
                    "motion keyframe declaration limit exceeded",
                ));
            }
            if frame.declarations().len() > self.limits.max_properties {
                return Err(MotionCompileError::limit("motion keyframe property limit exceeded"));
            }
            let compiled = self.compile_frame_declarations(frame)?;
            frames.push(CompiledMotionKeyframe { offset: frame.offset(), declarations: compiled });
        }

        let mut properties = self.collect_keyframe_properties(&frames)?;
        self.apply_keyframe_modes(&mut frames, &mut properties, &mut diagnostics);
        Ok(CompiledKeyframes {
            name: declaration.name().to_owned(),
            frames,
            properties,
            diagnostics,
        })
    }

    fn compile_frame_declarations(
        &self,
        frame: &MotionKeyframe,
    ) -> Result<Vec<CompiledMotionValue>, MotionCompileError> {
        let mut compiled = Vec::with_capacity(frame.declarations().len());
        for declaration in frame.declarations() {
            let property = self.resolve_property(declaration.property())?;
            if compiled.iter().any(|item: &CompiledMotionValue| item.property.id() == property.id) {
                return Err(MotionCompileError::new(
                    MotionCompileErrorKind::Duplicate,
                    Some(property.id),
                    Some(property.name),
                    "motion keyframe property occurs more than once at one offset",
                ));
            }
            let entry = self.catalog.get(property.id).ok_or_else(|| {
                MotionCompileError::new(
                    MotionCompileErrorKind::UnknownProperty,
                    Some(property.id),
                    Some(property.name.clone()),
                    "motion property disappeared from the style catalog",
                )
            })?;
            entry.validate_value(declaration.value()).map_err(|error| {
                MotionCompileError::new(
                    MotionCompileErrorKind::InvalidValue,
                    Some(property.id),
                    Some(property.name.clone()),
                    error.to_string(),
                )
            })?;
            compiled.push(CompiledMotionValue { property, value: declaration.value().clone() });
        }
        Ok(compiled)
    }

    fn collect_keyframe_properties(
        &self,
        frames: &[CompiledMotionKeyframe],
    ) -> Result<Vec<CompiledMotionProperty>, MotionCompileError> {
        let mut properties: Vec<CompiledMotionProperty> = Vec::new();
        for frame in frames {
            for value in &frame.declarations {
                if !properties.iter().any(|item| item.id == value.property.id) {
                    if properties.len() >= self.limits.max_properties {
                        return Err(MotionCompileError::limit(
                            "motion keyframe property limit exceeded",
                        ));
                    }
                    properties.push(value.property.clone());
                }
            }
        }
        Ok(properties)
    }

    fn apply_keyframe_modes(
        &self,
        frames: &mut [CompiledMotionKeyframe],
        properties: &mut [CompiledMotionProperty],
        diagnostics: &mut Vec<MotionDiagnostic>,
    ) {
        for property in properties {
            let property_id = property.id;
            let values = frames
                .iter()
                .flat_map(|frame| frame.declarations.iter())
                .filter(|value| value.property.id == property_id)
                .map(|value| &value.value)
                .collect::<Vec<_>>();
            let mode = concrete_mode(property, &values);
            property.mode = mode;
            if mode == MotionPropertyMode::Discrete {
                self.record_keyframe_diagnostic(property, &values, diagnostics);
            }
            for frame in &mut *frames {
                for value in &mut frame.declarations {
                    if value.property.id == property_id {
                        value.property.mode = mode;
                    }
                }
            }
        }
    }

    /// Compile an animation declaration against a named keyframe set.
    ///
    /// # Errors
    ///
    /// Returns an error when timing, names, or the supplied keyframe set do
    /// not satisfy the typed timeline contract.
    pub fn compile_animation(
        &self,
        declaration: &AnimationDeclaration,
        keyframes: &KeyframeSet,
    ) -> Result<CompiledAnimation, MotionCompileError> {
        validate_name(declaration.name(), self.limits.max_name_bytes, "animation name")?;
        if declaration.name() != keyframes.name() {
            return Err(MotionCompileError::new(
                MotionCompileErrorKind::MissingKeyframes,
                None,
                Some(declaration.name().to_owned()),
                "animation name does not match the supplied keyframe set",
            ));
        }
        let keyframes = self.compile_keyframes(keyframes)?;
        let mut diagnostics = keyframes.diagnostics().to_vec();
        let timing = self.apply_timing(declaration.timing())?;
        let (timing, status) = self.policy_timing(timing, &mut diagnostics);
        Ok(CompiledAnimation {
            name: declaration.name().to_owned(),
            timing,
            status,
            keyframes,
            diagnostics,
        })
    }

    /// Compile complete transitions, keyframes, and animations transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when any child declaration fails validation or a
    /// referenced keyframe set is missing.
    pub fn compile(
        &self,
        declarations: &MotionDeclarations,
    ) -> Result<CompiledMotionTimeline, MotionCompileError> {
        self.limits.validate()?;
        let timeline_count = declarations
            .transitions()
            .len()
            .checked_add(declarations.keyframes().len())
            .and_then(|count| count.checked_add(declarations.animations().len()))
            .ok_or_else(|| MotionCompileError::limit("motion timeline count overflow"))?;
        if timeline_count > self.limits.max_timelines {
            return Err(MotionCompileError::limit("motion timeline limit exceeded"));
        }

        let mut keyframes = Vec::with_capacity(declarations.keyframes().len());
        for declaration in declarations.keyframes() {
            if keyframes.iter().any(|item: &CompiledKeyframes| item.name == declaration.name()) {
                return Err(MotionCompileError::new(
                    MotionCompileErrorKind::Duplicate,
                    None,
                    Some(declaration.name().to_owned()),
                    "motion keyframe name occurs more than once",
                ));
            }
            keyframes.push(self.compile_keyframes(declaration)?);
        }
        let mut transitions = Vec::with_capacity(declarations.transitions().len());
        let mut diagnostics = Vec::new();
        for declaration in declarations.transitions() {
            let transition = self.compile_transition(declaration)?;
            extend_unique(&mut diagnostics, transition.diagnostics());
            transitions.push(transition);
        }
        let mut animations = Vec::with_capacity(declarations.animations().len());
        for declaration in declarations.animations() {
            let source = declarations
                .keyframes()
                .iter()
                .find(|item| item.name() == declaration.name())
                .ok_or_else(|| {
                    MotionCompileError::new(
                        MotionCompileErrorKind::MissingKeyframes,
                        None,
                        Some(declaration.name().to_owned()),
                        "animation references an unknown keyframe set",
                    )
                })?;
            let animation = self.compile_animation(declaration, source)?;
            extend_unique(&mut diagnostics, animation.diagnostics());
            animations.push(animation);
        }
        for item in &keyframes {
            extend_unique(&mut diagnostics, item.diagnostics());
        }
        Ok(CompiledMotionTimeline {
            transitions,
            keyframes,
            animations,
            policy: self.policy,
            diagnostics,
        })
    }
}
fn extend_unique(diagnostics: &mut Vec<MotionDiagnostic>, additions: &[MotionDiagnostic]) {
    for diagnostic in additions {
        if !diagnostics.contains(diagnostic) {
            diagnostics.push(diagnostic.clone());
        }
    }
}

/// Compile one transition declaration with canonical bounds and full motion policy.
///
/// # Errors
///
/// Returns an error when the declaration is malformed or references an unknown
/// property.
pub fn compile_transition(
    catalog: &StyleCatalog,
    declaration: &TransitionDeclaration,
) -> Result<CompiledTransition, MotionCompileError> {
    MotionCompiler::new(catalog).compile_transition(declaration)
}

/// Compile one named keyframe set with canonical bounds and full motion policy.
///
/// # Errors
///
/// Returns an error when names, offsets, values, or declaration bounds are
/// invalid.
pub fn compile_keyframes(
    catalog: &StyleCatalog,
    declaration: &KeyframeSet,
) -> Result<CompiledKeyframes, MotionCompileError> {
    MotionCompiler::new(catalog).compile_keyframes(declaration)
}

/// Compile a complete motion declaration set with canonical bounds and policy.
///
/// # Errors
///
/// Returns an error when any child declaration fails validation or references a
/// missing keyframe set.
pub fn compile_motion(
    catalog: &StyleCatalog,
    declarations: &MotionDeclarations,
) -> Result<CompiledMotionTimeline, MotionCompileError> {
    MotionCompiler::new(catalog).compile(declarations)
}
