//! Runtime predicates for capability, route, and motion style variants.
//!
//! Evidence is deliberately feature-level and generation-scoped.  This
//! boundary does not inspect terminal identity, and an unknown or stale
//! observation never activates a variant.  Lowering a requested capability
//! tier only changes the visual representation; input and other required
//! behaviour remain outside this decision.

use crate::{
    STYLE_VARIANT_INVENTORY, StyleCapabilityRequirement, StyleCatalogDependency,
    StyleContextGeneration, StyleVariantContract,
};

mod capability;
mod route_motion;
pub use capability::*;
pub use route_motion::*;

/// Motion kind used to ensure reduced motion never disables required function.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleMotionKind {
    /// A visual-only transition, animation, or decoration.
    Decorative,
    /// Input, focus, feedback, or other required behaviour.
    Functional,
}

/// Expected generations for the runtime environment.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleEnvironmentGenerations {
    profile: u64,
    route: u64,
    motion: u64,
}

impl StyleEnvironmentGenerations {
    /// Construct explicit capability-profile, route, and motion generations.
    #[must_use]
    pub const fn new(profile: u64, route: u64, motion: u64) -> Self {
        Self { profile, route, motion }
    }

    /// Construct generations sharing one session/profile generation.
    #[must_use]
    pub const fn for_generation(generation: u64) -> Self {
        Self::new(generation, generation, generation)
    }

    /// Return capability-profile generation.
    #[must_use]
    pub const fn profile(self) -> u64 {
        self.profile
    }

    /// Return route/session generation.
    #[must_use]
    pub const fn route(self) -> u64 {
        self.route
    }

    /// Return reduced-motion generation.
    #[must_use]
    pub const fn motion(self) -> u64 {
        self.motion
    }

    /// Return the generation used by one catalog context scope.
    #[must_use]
    pub const fn for_context(self, generation: StyleContextGeneration) -> u64 {
        match generation {
            StyleContextGeneration::CapabilityProfile => self.profile,
            StyleContextGeneration::RouteSession => self.route,
            _ => 0,
        }
    }
}

/// A style variant's environment decision.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleVariantDecision {
    active: bool,
    dependency: StyleCatalogDependency,
    generation: StyleContextGeneration,
    reason: Option<StyleVariantReasonCode>,
}

impl StyleVariantDecision {
    const fn active(contract: StyleVariantContract) -> Self {
        Self {
            active: true,
            dependency: contract.dependency(),
            generation: contract.generation(),
            reason: None,
        }
    }

    const fn inactive(contract: StyleVariantContract, reason: StyleVariantReasonCode) -> Self {
        Self {
            active: false,
            dependency: contract.dependency(),
            generation: contract.generation(),
            reason: Some(reason),
        }
    }

    /// Return whether the variant is active.
    #[must_use]
    pub const fn is_active(self) -> bool {
        self.active
    }

    /// Return the runtime dependency consulted by the variant.
    #[must_use]
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation scope.
    #[must_use]
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return the reason when the variant is inactive.
    #[must_use]
    pub const fn reason(self) -> Option<StyleVariantReasonCode> {
        self.reason
    }
}

/// Stable reason categories returned by environment variant evaluation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleVariantReasonCode {
    /// The variant is absent or explicitly unsupported in the catalog.
    UnsupportedVariant,
    /// A capability predicate failed.
    Capability(StyleCapabilityReasonCode),
    /// A route predicate failed.
    Route(StyleRouteReasonCode),
    /// A motion predicate failed.
    Motion(StyleMotionReasonCode),
}

impl StyleVariantReasonCode {
    /// Return the stable machine-readable code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UnsupportedVariant => "variant-unsupported",
            Self::Capability(reason) => reason.as_str(),
            Self::Route(reason) => reason.as_str(),
            Self::Motion(reason) => reason.as_str(),
        }
    }
}

/// Changes between two environment snapshots.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StyleEnvironmentInvalidation {
    profile_changed: bool,
    route_changed: bool,
    motion_changed: bool,
}

impl StyleEnvironmentInvalidation {
    /// Return whether capability-profile variants must be recomputed.
    #[must_use]
    pub const fn profile_changed(self) -> bool {
        self.profile_changed
    }

    /// Return whether route variants must be recomputed.
    #[must_use]
    pub const fn route_changed(self) -> bool {
        self.route_changed
    }

    /// Return whether reduced-motion variants must be recomputed.
    #[must_use]
    pub const fn motion_changed(self) -> bool {
        self.motion_changed
    }

    /// Return whether this change affects one catalog dependency.
    #[must_use]
    pub const fn affects(self, dependency: StyleCatalogDependency) -> bool {
        match dependency {
            StyleCatalogDependency::Capability => self.profile_changed,
            StyleCatalogDependency::Route => self.route_changed,
            StyleCatalogDependency::ReducedMotion => self.motion_changed || self.profile_changed,
            _ => false,
        }
    }

    /// Return whether this change affects a catalog variant contract.
    #[must_use]
    pub const fn affects_contract(self, contract: StyleVariantContract) -> bool {
        self.affects(contract.dependency())
    }

    /// Return whether no environment-dependent style needs recomputation.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        !self.profile_changed && !self.route_changed && !self.motion_changed
    }
}

/// Runtime capability, route, and reduced-motion variant evaluator.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleEnvironment {
    capabilities: StyleCapabilityEvidence,
    route: StyleRouteEvidence,
    motion: StyleMotionEvidence,
    generations: StyleEnvironmentGenerations,
}

impl StyleEnvironment {
    /// Construct an environment whose expected generations come from evidence.
    #[must_use]
    pub const fn new(
        capabilities: StyleCapabilityEvidence,
        route: StyleRouteEvidence,
        motion: StyleMotionEvidence,
    ) -> Self {
        Self {
            capabilities,
            route,
            motion,
            generations: StyleEnvironmentGenerations::new(
                capabilities.generation(),
                route.generation(),
                motion.generation(),
            ),
        }
    }

    /// Construct an environment with one expected session/profile generation.
    #[must_use]
    pub const fn for_generation(
        generation: u64,
        capabilities: StyleCapabilityEvidence,
        route: StyleRouteEvidence,
        motion: StyleMotionEvidence,
    ) -> Self {
        Self::with_generations(
            StyleEnvironmentGenerations::for_generation(generation),
            capabilities,
            route,
            motion,
        )
    }

    /// Construct an environment with explicit expected generations.
    #[must_use]
    pub const fn with_generations(
        generations: StyleEnvironmentGenerations,
        capabilities: StyleCapabilityEvidence,
        route: StyleRouteEvidence,
        motion: StyleMotionEvidence,
    ) -> Self {
        Self { capabilities, route, motion, generations }
    }

    /// Construct an all-unknown environment for one generation.
    #[must_use]
    pub const fn unknown(generation: u64) -> Self {
        Self::for_generation(
            generation,
            StyleCapabilityEvidence::unknown(generation),
            StyleRouteEvidence::unknown(generation),
            StyleMotionEvidence::unknown(generation),
        )
    }

    /// Return the capability evidence.
    #[must_use]
    pub const fn capabilities(self) -> StyleCapabilityEvidence {
        self.capabilities
    }

    /// Return the route evidence.
    #[must_use]
    pub const fn route(self) -> StyleRouteEvidence {
        self.route
    }

    /// Return the reduced-motion evidence.
    #[must_use]
    pub const fn motion(self) -> StyleMotionEvidence {
        self.motion
    }

    /// Return expected generation values.
    #[must_use]
    pub const fn generations(self) -> StyleEnvironmentGenerations {
        self.generations
    }

    /// Evaluate one exact accepted environment variant prefix.
    #[must_use]
    pub fn evaluate(self, prefix: &str) -> StyleVariantDecision {
        let Some(contract) =
            STYLE_VARIANT_INVENTORY.iter().copied().find(|contract| contract.prefix() == prefix)
        else {
            return StyleVariantDecision {
                active: false,
                dependency: StyleCatalogDependency::None,
                generation: StyleContextGeneration::Static,
                reason: Some(StyleVariantReasonCode::UnsupportedVariant),
            };
        };
        if !contract.is_supported() {
            return StyleVariantDecision::inactive(
                contract,
                StyleVariantReasonCode::UnsupportedVariant,
            );
        }

        if matches!(contract.dependency(), StyleCatalogDependency::Capability) {
            if let Some(reason) = self.capability_reason(prefix) {
                return StyleVariantDecision::inactive(
                    contract,
                    StyleVariantReasonCode::Capability(reason),
                );
            }
            return StyleVariantDecision::active(contract);
        }
        if matches!(contract.dependency(), StyleCatalogDependency::Route) {
            if let Some(reason) = self.route.reason_for(prefix, self.generations.route()) {
                return StyleVariantDecision::inactive(
                    contract,
                    StyleVariantReasonCode::Route(reason),
                );
            }
            return StyleVariantDecision::active(contract);
        }
        if matches!(contract.dependency(), StyleCatalogDependency::ReducedMotion) {
            if let Some(reason) = self.motion.reason_for(prefix, self.generations.motion()) {
                return StyleVariantDecision::inactive(
                    contract,
                    StyleVariantReasonCode::Motion(reason),
                );
            }
            return StyleVariantDecision::active(contract);
        }
        StyleVariantDecision::inactive(contract, StyleVariantReasonCode::UnsupportedVariant)
    }

    /// Resolve one requested visual tier without changing required function.
    #[must_use]
    pub fn resolve_tier(self, requested: StyleCapabilityTier) -> StyleAppearanceDecision {
        let reason = self.capability_reason_for_tier(requested);
        let selected = if reason == Some(StyleCapabilityReasonCode::Unknown)
            || reason == Some(StyleCapabilityReasonCode::StaleGeneration)
        {
            None
        } else {
            Some(self.capabilities.tier().min(requested))
        };
        StyleAppearanceDecision { requested, selected, reason, preserves_function: true }
    }

    /// Return whether a motion kind remains allowed by current policy.
    #[must_use]
    pub const fn allows_motion(self, kind: StyleMotionKind) -> bool {
        if matches!(kind, StyleMotionKind::Decorative) {
            if !self.route.is_current(self.generations.route()) {
                return false;
            }
            if matches!(self.route.kind(), StyleRouteKind::BandwidthConstrained) {
                return false;
            }
        }
        self.motion.allows(kind, self.generations.motion())
    }

    /// Compare this snapshot with a prior snapshot for targeted invalidation.
    #[must_use]
    pub fn invalidation_from(self, previous: Self) -> StyleEnvironmentInvalidation {
        StyleEnvironmentInvalidation {
            profile_changed: self.generations.profile() != previous.generations.profile()
                || self.generations.route() != previous.generations.route()
                || self.capabilities != previous.capabilities,
            route_changed: self.generations.route() != previous.generations.route()
                || self.route != previous.route,
            motion_changed: self.generations.profile() != previous.generations.profile()
                || self.generations.route() != previous.generations.route()
                || self.generations.motion() != previous.generations.motion()
                || self.motion != previous.motion,
        }
    }

    fn capability_reason(&self, prefix: &str) -> Option<StyleCapabilityReasonCode> {
        if !self.capabilities.is_current(self.generations.profile())
            || !self.capabilities.is_current(self.generations.route())
        {
            return Some(StyleCapabilityReasonCode::StaleGeneration);
        }
        self.capabilities.variant_reason(prefix, self.generations.profile())
    }

    fn capability_reason_for_tier(
        &self,
        requested: StyleCapabilityTier,
    ) -> Option<StyleCapabilityReasonCode> {
        if !self.capabilities.is_current(self.generations.profile())
            || !self.capabilities.is_current(self.generations.route())
        {
            return Some(StyleCapabilityReasonCode::StaleGeneration);
        }
        if !self.capabilities.tier().is_known() || !requested.is_known() {
            return Some(StyleCapabilityReasonCode::Unknown);
        }
        if self.capabilities.tier().satisfies(requested) {
            None
        } else {
            Some(StyleCapabilityReasonCode::TierUnavailable)
        }
    }
}

/// A visual tier selection that explicitly preserves required function.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleAppearanceDecision {
    requested: StyleCapabilityTier,
    selected: Option<StyleCapabilityTier>,
    reason: Option<StyleCapabilityReasonCode>,
    preserves_function: bool,
}

impl StyleAppearanceDecision {
    /// Return the requested visual tier.
    #[must_use]
    pub const fn requested(self) -> StyleCapabilityTier {
        self.requested
    }

    /// Return the selected visual tier, if evidence permits one.
    #[must_use]
    pub const fn selected(self) -> Option<StyleCapabilityTier> {
        self.selected
    }

    /// Return the downgrade reason, if the requested tier was unavailable.
    #[must_use]
    pub const fn reason(self) -> Option<StyleCapabilityReasonCode> {
        self.reason
    }

    /// Return whether this decision leaves required function untouched.
    #[must_use]
    pub const fn preserves_function(self) -> bool {
        self.preserves_function
    }

    /// Return whether this decision changed only appearance.
    #[must_use]
    pub fn is_downgraded(self) -> bool {
        self.selected != Some(self.requested)
    }
}

#[cfg(test)]
mod tests;
