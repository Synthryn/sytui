use super::builder::dependency_for;
use super::{
    DirtyFlags, LayoutLength, STYLE_CORE_NAMESPACE, StyleCapabilityRequirement, StyleCatalogAccess,
    StyleCatalogDependency, StyleCatalogValuePolicy, StyleColor, StyleContextGeneration,
    StyleContextUnknownPolicy, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePaintCellOutcome, StylePaintDegradation, StylePaintReasonCode, StylePaintRichOutcome,
    StylePropertyFamily, StylePropertyId, StyleRegistryEntry, StyleRegistryError,
    StyleSemanticColor, StyleSupport, StyleValue, StyleValueType, access_for, capability_for,
    degradation_reason_for, generation_for, invalidation_flag, paint_degradation_for,
    validate_animation_name, validate_grid_track_list, validate_paint_text,
    validate_transition_property, value_policy_for,
};

/// Complete catalog metadata for one `StyleIR` property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCatalogEntry {
    pub(super) metadata: StyleRegistryEntry,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    support: StyleSupport,
    value_policy: StyleCatalogValuePolicy,
    capability: StyleCapabilityRequirement,
    degradation_reason: String,
    paint_degradation: StylePaintDegradation,
}

impl StyleCatalogEntry {
    /// Construct one catalog entry from validated registry metadata.
    #[must_use]
    pub fn new(
        metadata: StyleRegistryEntry,
        family: StylePropertyFamily,
        invalidation: StyleInvalidation,
        support: StyleSupport,
    ) -> Self {
        let value_policy = value_policy_for(metadata.name());
        let capability = if matches!(&support, StyleSupport::Unsupported(_)) {
            StyleCapabilityRequirement::None
        } else {
            capability_for(metadata.name())
        };
        let degradation_reason = match &support {
            StyleSupport::Accepted => degradation_reason_for(metadata.name(), metadata.fallback()),
            StyleSupport::Unsupported(reason) => reason.as_str(),
        }
        .to_owned();
        let paint_degradation =
            paint_degradation_for(metadata.name(), &support, metadata.fallback(), capability);
        let external = metadata.namespace() != STYLE_CORE_NAMESPACE;
        let access = if external { metadata.access() } else { access_for(metadata.name()) };
        let dependency =
            if external { metadata.dependency() } else { dependency_for(metadata.name()) };
        let unknown_policy = if external {
            metadata.unknown_policy()
        } else if access == StyleCatalogAccess::ContextOnly {
            StyleContextUnknownPolicy::Inactive
        } else {
            StyleContextUnknownPolicy::NotApplicable
        };
        let generation = if external { metadata.generation() } else { generation_for(dependency) };
        let metadata = if external {
            metadata
        } else {
            metadata.with_context_unchecked(access, dependency, unknown_policy, generation)
        };
        let invalidation = if access == StyleCatalogAccess::ContextOnly {
            StyleInvalidation::AllContext
        } else {
            invalidation
        };
        Self {
            metadata,
            family,
            invalidation,
            support,
            value_policy,
            capability,
            degradation_reason,
            paint_degradation,
        }
    }

    /// Return the underlying canonical registry metadata.
    #[must_use]
    pub const fn metadata(&self) -> &StyleRegistryEntry {
        &self.metadata
    }

    /// Alias for [`Self::metadata`].
    #[must_use]
    pub const fn entry(&self) -> &StyleRegistryEntry {
        self.metadata()
    }

    /// Return the stable property identity.
    #[must_use]
    pub const fn id(&self) -> StylePropertyId {
        self.metadata.id()
    }

    /// Return the owning namespace.
    #[must_use]
    pub fn namespace(&self) -> &str {
        self.metadata.namespace()
    }

    /// Return the canonical property name.
    #[must_use]
    pub fn name(&self) -> &str {
        self.metadata.name()
    }

    /// Return the typed value schema.
    #[must_use]
    pub fn value_type(&self) -> &StyleValueType {
        self.metadata.value_type()
    }

    /// Return the typed default value.
    #[must_use]
    pub fn initial_value(&self) -> &StyleValue {
        self.metadata.initial_value()
    }

    /// Alias for [`Self::initial_value`] used by style resolution callers.
    #[must_use]
    pub fn default_value(&self) -> &StyleValue {
        self.initial_value()
    }

    /// Return the inheritance rule.
    #[must_use]
    pub const fn inheritance(&self) -> StyleInheritance {
        self.metadata.inheritance()
    }

    /// Return the lower-tier fallback category.
    #[must_use]
    pub const fn fallback(&self) -> StyleFallbackCategory {
        self.metadata.fallback()
    }

    /// Return the strongest independently observed capability needed by the
    /// property before its lower-tier fallback is selected.
    #[must_use]
    pub const fn capability(&self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Alias for [`Self::capability`] used by requirement-oriented callers.
    #[must_use]
    pub const fn required_capability(&self) -> StyleCapabilityRequirement {
        self.capability()
    }

    /// Explicitly named alias for manifest and compiler consumers.
    #[must_use]
    pub const fn capability_requirement(&self) -> StyleCapabilityRequirement {
        self.capability()
    }

    /// Return whether this property can be set by a frontend.
    #[must_use]
    pub const fn access(&self) -> StyleCatalogAccess {
        self.metadata.access()
    }

    /// Return whether this property is an authorable style setter.
    #[must_use]
    pub const fn is_authorable(&self) -> bool {
        matches!(self.access(), StyleCatalogAccess::Authorable)
    }

    /// Compatibility spelling for setter-facing consumers.
    #[must_use]
    pub const fn is_settable(&self) -> bool {
        self.is_authorable()
    }

    /// Return whether this property is supplied by the runtime context.
    #[must_use]
    pub const fn is_context_only(&self) -> bool {
        matches!(self.access(), StyleCatalogAccess::ContextOnly)
    }

    /// Return the runtime dependency consulted by this property or predicate.
    #[must_use]
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.metadata.dependency()
    }

    /// Return the fail-closed policy for unknown runtime evidence.
    #[must_use]
    pub const fn unknown_policy(&self) -> StyleContextUnknownPolicy {
        self.metadata.unknown_policy()
    }

    /// Return the generation scope that invalidates runtime evidence.
    #[must_use]
    pub const fn generation(&self) -> StyleContextGeneration {
        self.metadata.generation()
    }

    /// Return semantic terminal-default/token metadata for a color property.
    #[must_use]
    pub fn semantic_color(&self) -> Option<StyleColor> {
        match self.initial_value() {
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault) => {
                Some(StyleColor::TerminalDefault)
            }
            StyleValue::SemanticColor(StyleSemanticColor::Token(token)) if token == "canvas" => {
                Some(StyleColor::Token("canvas"))
            }
            _ => None,
        }
    }

    /// Alias for [`Self::semantic_color`] used by default-resolution callers.
    #[must_use]
    pub fn semantic_default(&self) -> Option<StyleColor> {
        self.semantic_color()
    }

    /// Return the deterministic explanation for the lower-tier degradation.
    #[must_use]
    pub fn degradation_reason(&self) -> &str {
        &self.degradation_reason
    }

    /// Alias for [`Self::degradation_reason`] used by fallback callers.
    #[must_use]
    pub fn fallback_reason(&self) -> &str {
        self.degradation_reason()
    }

    /// Return the complete style-to-paint lowering coverage record.
    #[must_use]
    pub const fn paint_degradation(&self) -> StylePaintDegradation {
        self.paint_degradation
    }

    /// Alias for [`Self::paint_degradation`] used by coverage consumers.
    #[must_use]
    pub const fn paint_coverage(&self) -> StylePaintDegradation {
        self.paint_degradation()
    }

    /// Return the highest executable rich lowering tier.
    #[must_use]
    pub const fn rich_outcome(&self) -> StylePaintRichOutcome {
        self.paint_degradation.rich()
    }

    /// Return the safe cell-tier lowering outcome.
    #[must_use]
    pub const fn cell_outcome(&self) -> StylePaintCellOutcome {
        self.paint_degradation.cell()
    }

    /// Return the stable style-to-paint reason code.
    #[must_use]
    pub const fn degradation_code(&self) -> &'static str {
        self.paint_degradation.reason_code()
    }

    /// Return the typed style-to-paint reason code.
    #[must_use]
    pub const fn paint_reason_code(&self) -> StylePaintReasonCode {
        self.paint_degradation.reason()
    }

    /// Return the lower-tier degradation category.
    #[must_use]
    pub const fn degradation(&self) -> StyleFallbackCategory {
        self.fallback()
    }

    /// Explicitly named alias for manifest and compiler consumers.
    #[must_use]
    pub const fn degradation_category(&self) -> StyleFallbackCategory {
        self.degradation()
    }

    /// Return the property family.
    #[must_use]
    pub const fn family(&self) -> StylePropertyFamily {
        self.family
    }

    /// Alias for [`Self::family`] used by property inspection callers.
    #[must_use]
    pub const fn property_family(&self) -> StylePropertyFamily {
        self.family()
    }

    /// Return the invalidation class.
    #[must_use]
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.invalidation
    }

    /// Alias for [`Self::invalidation`] used by invalidation callers.
    #[must_use]
    pub const fn invalidation_class(&self) -> StyleInvalidation {
        self.invalidation()
    }

    /// Return the retained invalidation flags.
    #[must_use]
    pub const fn dirty_flags(&self) -> DirtyFlags {
        self.invalidation.flags()
    }

    /// Return the closed invalidation dependency closure in stable order.
    pub fn invalidation_flags(&self) -> impl Iterator<Item = &'static str> {
        self.dirty_flags().iter().map(invalidation_flag)
    }

    /// Return support status and, for unsupported entries, the reason.
    #[must_use]
    pub fn support(&self) -> &StyleSupport {
        &self.support
    }

    /// Return whether this entry is accepted by SyTUI.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        self.support.is_supported()
    }

    /// Return whether this entry is an explicit unsupported boundary.
    #[must_use]
    pub const fn is_unsupported(&self) -> bool {
        !self.is_supported()
    }

    /// Return the unsupported reason, when this entry is not accepted.
    #[must_use]
    pub fn unsupported_reason(&self) -> Option<&str> {
        self.support.reason()
    }

    /// Return the explicit support reason for an unsupported entry.
    #[must_use]
    pub fn support_reason(&self) -> Option<&str> {
        self.unsupported_reason()
    }

    /// Return the catalog-specific value restriction.
    #[must_use]
    pub const fn value_policy(&self) -> StyleCatalogValuePolicy {
        self.value_policy
    }

    /// Validate a candidate value against the registry and catalog policy.
    ///
    /// # Errors
    ///
    /// Returns an error when the value does not satisfy the property's closed
    /// schema or its family-specific restriction.
    pub fn validate_value(&self, value: &StyleValue) -> Result<(), StyleRegistryError> {
        self.metadata.validate_value(value)?;
        match self.value_policy {
            StyleCatalogValuePolicy::Registry => Ok(()),
            StyleCatalogValuePolicy::FixedPercentLength => match value {
                StyleValue::Length(LayoutLength::Fixed(_) | LayoutLength::Percent(_)) => Ok(()),
                StyleValue::Length(_) => Err(StyleRegistryError::new_for_catalog(
                    "style spacing or offset requires fixed or percent length",
                )),
                _ => Err(StyleRegistryError::new_for_catalog(
                    "style spacing or offset requires a length value",
                )),
            },
            StyleCatalogValuePolicy::PositionLength => match value {
                StyleValue::Length(
                    LayoutLength::Fixed(_) | LayoutLength::Percent(_) | LayoutLength::Auto,
                ) => Ok(()),
                StyleValue::Length(_) => Err(StyleRegistryError::new_for_catalog(
                    "style positioning requires fixed, percent, or auto length",
                )),
                _ => Err(StyleRegistryError::new_for_catalog(
                    "style positioning requires a length value",
                )),
            },
            StyleCatalogValuePolicy::FixedLength => match value {
                StyleValue::Length(LayoutLength::Fixed(_)) => Ok(()),
                StyleValue::Length(_) => Err(StyleRegistryError::new_for_catalog(
                    "style border requires fixed cell length",
                )),
                _ => {
                    Err(StyleRegistryError::new_for_catalog("style border requires a length value"))
                }
            },
            StyleCatalogValuePolicy::GridTrackList => match value {
                StyleValue::Text(value) => validate_grid_track_list(value),
                _ => Err(StyleRegistryError::new_for_catalog(
                    "grid track properties require text syntax",
                )),
            },
            StyleCatalogValuePolicy::PositiveFraction => match value {
                StyleValue::Fraction { numerator, denominator }
                    if *numerator > 0 && *denominator > 0 =>
                {
                    Ok(())
                }
                _ => Err(StyleRegistryError::new_for_catalog(
                    "aspect ratio must be a positive fraction",
                )),
            },
            StyleCatalogValuePolicy::Gradient => match value {
                StyleValue::Gradient(_) => Ok(()),
                _ => validate_paint_text(value, "gradient"),
            },
            StyleCatalogValuePolicy::Shadow => match value {
                StyleValue::Shadow(_) => Ok(()),
                _ => validate_paint_text(value, "shadow"),
            },
            StyleCatalogValuePolicy::Transform => validate_paint_text(value, "transform"),
            StyleCatalogValuePolicy::TransitionProperty => validate_transition_property(value),
            StyleCatalogValuePolicy::AnimationName => validate_animation_name(value),
        }
    }

    /// Validate a value submitted through a frontend setter.
    ///
    /// Runtime context predicates are intentionally read-only and cannot be
    /// authored even when their stored observation has a matching schema.
    ///
    /// # Errors
    ///
    /// Returns an error when this entry is unsupported, context-only, or the
    /// value does not satisfy its typed schema.
    pub fn validate_authorable_value(&self, value: &StyleValue) -> Result<(), StyleRegistryError> {
        if !self.is_authorable() || !self.is_supported() {
            return Err(StyleRegistryError::new_for_catalog(
                "unsupported or context-only style property cannot be set by a frontend",
            ));
        }
        self.validate_value(value)
    }
}
