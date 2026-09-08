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

/// Rendering tiers ordered from the portable cell floor to interactive media.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCapabilityTier {
    /// No current tier evidence is available.
    #[default]
    Unknown,
    /// Ordinary terminal cell output.
    Cell,
    /// Cell output with enhanced colour/input/update support.
    EnhancedCell,
    /// Static media output.
    Media,
    /// Geometry-aware composed media output.
    CompositedMedia,
    /// Placement-aware interactive graphics output.
    InteractiveGraphics,
}

impl StyleCapabilityTier {
    /// Every known tier in weakest-to-strongest order.
    pub const ALL: [Self; 5] = [
        Self::Cell,
        Self::EnhancedCell,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
    ];

    /// Return the stable tier spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Cell => "cell",
            Self::EnhancedCell => "enhanced-cell",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
        }
    }

    /// Return whether the tier is known.
    pub const fn is_known(self) -> bool {
        !matches!(self, Self::Unknown)
    }

    /// Return a stable ordinal, or `None` for unknown evidence.
    pub const fn rank(self) -> Option<u8> {
        match self {
            Self::Unknown => None,
            Self::Cell => Some(0),
            Self::EnhancedCell => Some(1),
            Self::Media => Some(2),
            Self::CompositedMedia => Some(3),
            Self::InteractiveGraphics => Some(4),
        }
    }

    /// Return whether this tier can provide the requested tier's appearance.
    pub const fn satisfies(self, requested: Self) -> bool {
        match (self.rank(), requested.rank()) {
            (Some(actual), Some(required)) => actual >= required,
            _ => false,
        }
    }

    /// Return the strongest tier at or below both arguments.
    #[must_use]
    pub const fn min(self, requested: Self) -> Self {
        match (self.rank(), requested.rank()) {
            (Some(actual), Some(required)) if actual <= required => self,
            (Some(_), Some(_)) => requested,
            _ => Self::Unknown,
        }
    }
}

/// Terminal colour-depth evidence used by colour capability variants.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleColorDepth {
    /// No current colour-depth evidence is available.
    #[default]
    Unknown,
    /// Monochrome output.
    Monochrome,
    /// ANSI 16-colour output.
    Ansi16,
    /// ANSI 256-colour output.
    Ansi256,
    /// Direct RGB output.
    TrueColor,
}

impl StyleColorDepth {
    /// Return the stable spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Monochrome => "monochrome",
            Self::Ansi16 => "ansi16",
            Self::Ansi256 => "ansi256",
            Self::TrueColor => "truecolor",
        }
    }

    fn matches_prefix(self, prefix: &str) -> bool {
        match prefix {
            "mono" => matches!(self, Self::Monochrome),
            "ansi16" => matches!(self, Self::Ansi16),
            "ansi256" => matches!(self, Self::Ansi256),
            "truecolor" => matches!(self, Self::TrueColor),
            _ => false,
        }
    }
}

/// Stable reason codes for capability decisions and downgrades.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCapabilityReasonCode {
    /// No trustworthy capability evidence is available.
    Unknown,
    /// Evidence belongs to a different profile or route generation.
    StaleGeneration,
    /// A lower visual tier was selected for the requested appearance.
    TierUnavailable,
    /// The requested colour depth was not proven.
    ColorDepthUnavailable,
    /// Mouse support was not proven.
    MouseUnavailable,
    /// Pixel geometry support was not proven.
    PixelGeometryUnavailable,
    /// Synchronized output support was not proven.
    SynchronizedOutputUnavailable,
    /// A remote route is required by the predicate.
    RouteUnavailable,
}

impl StyleCapabilityReasonCode {
    /// Return the stable machine-readable code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "capability-unknown",
            Self::StaleGeneration => "capability-stale-generation",
            Self::TierUnavailable => "capability-tier-unavailable",
            Self::ColorDepthUnavailable => "capability-color-depth-unavailable",
            Self::MouseUnavailable => "capability-mouse-unavailable",
            Self::PixelGeometryUnavailable => "capability-pixel-geometry-unavailable",
            Self::SynchronizedOutputUnavailable => "capability-synchronized-output-unavailable",
            Self::RouteUnavailable => "capability-route-unavailable",
        }
    }
}

/// One generation-scoped capability profile.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCapabilityEvidence {
    tier: StyleCapabilityTier,
    color_depth: StyleColorDepth,
    mouse: Option<bool>,
    pixel_geometry: Option<bool>,
    synchronized_output: Option<bool>,
    generation: u64,
}

impl StyleCapabilityEvidence {
    /// Construct a profile with a known tier and unknown optional features.
    pub const fn new(tier: StyleCapabilityTier, generation: u64) -> Self {
        Self {
            tier,
            color_depth: StyleColorDepth::Unknown,
            mouse: None,
            pixel_geometry: None,
            synchronized_output: None,
            generation,
        }
    }

    /// Construct an all-unknown profile for one generation.
    pub const fn unknown(generation: u64) -> Self {
        Self::new(StyleCapabilityTier::Unknown, generation)
    }

    /// Set colour-depth evidence without changing its generation.
    #[must_use]
    pub const fn with_color_depth(mut self, color_depth: StyleColorDepth) -> Self {
        self.color_depth = color_depth;
        self
    }

    /// Set mouse evidence without changing its generation.
    #[must_use]
    pub const fn with_mouse(mut self, supported: bool) -> Self {
        self.mouse = Some(supported);
        self
    }

    /// Set pixel-geometry evidence without changing its generation.
    #[must_use]
    pub const fn with_pixel_geometry(mut self, supported: bool) -> Self {
        self.pixel_geometry = Some(supported);
        self
    }

    /// Set synchronized-output evidence without changing its generation.
    #[must_use]
    pub const fn with_synchronized_output(mut self, supported: bool) -> Self {
        self.synchronized_output = Some(supported);
        self
    }

    /// Return the selected capability tier.
    pub const fn tier(self) -> StyleCapabilityTier {
        self.tier
    }

    /// Return the observed colour depth.
    pub const fn color_depth(self) -> StyleColorDepth {
        self.color_depth
    }

    /// Return the optional mouse observation.
    pub const fn mouse(self) -> Option<bool> {
        self.mouse
    }

    /// Return the optional pixel-geometry observation.
    pub const fn pixel_geometry(self) -> Option<bool> {
        self.pixel_geometry
    }

    /// Return the optional synchronized-output observation.
    pub const fn synchronized_output(self) -> Option<bool> {
        self.synchronized_output
    }

    /// Return the profile generation.
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return whether this profile belongs to `generation`.
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    fn reason_for(
        self,
        required: StyleCapabilityRequirement,
        exact_tier: bool,
        expected_generation: u64,
    ) -> Option<StyleCapabilityReasonCode> {
        if !self.is_current(expected_generation) {
            return Some(StyleCapabilityReasonCode::StaleGeneration);
        }
        match required {
            StyleCapabilityRequirement::None => {
                if self.tier.is_known() {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::Unknown)
                }
            }
            StyleCapabilityRequirement::TrueColor => {
                if self.color_depth.matches_prefix("truecolor") {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::ColorDepthUnavailable)
                }
            }
            StyleCapabilityRequirement::Mouse => match self.mouse {
                Some(true) => None,
                Some(false) => Some(StyleCapabilityReasonCode::MouseUnavailable),
                None => Some(StyleCapabilityReasonCode::Unknown),
            },
            StyleCapabilityRequirement::PixelGeometry => match self.pixel_geometry {
                Some(true) => None,
                Some(false) => Some(StyleCapabilityReasonCode::PixelGeometryUnavailable),
                None => Some(StyleCapabilityReasonCode::Unknown),
            },
            StyleCapabilityRequirement::SynchronizedOutput => match self.synchronized_output {
                Some(true) => None,
                Some(false) => Some(StyleCapabilityReasonCode::SynchronizedOutputUnavailable),
                None => Some(StyleCapabilityReasonCode::Unknown),
            },
            StyleCapabilityRequirement::Media => {
                if self.tier.satisfies(StyleCapabilityTier::Media) {
                    None
                } else {
                    Some(if self.tier.is_known() {
                        StyleCapabilityReasonCode::TierUnavailable
                    } else {
                        StyleCapabilityReasonCode::Unknown
                    })
                }
            }
            StyleCapabilityRequirement::CompositedMedia => {
                if self.tier.satisfies(StyleCapabilityTier::CompositedMedia) {
                    None
                } else {
                    Some(if self.tier.is_known() {
                        StyleCapabilityReasonCode::TierUnavailable
                    } else {
                        StyleCapabilityReasonCode::Unknown
                    })
                }
            }
            StyleCapabilityRequirement::InteractiveGraphics => {
                if exact_tier {
                    if self.tier == StyleCapabilityTier::InteractiveGraphics {
                        None
                    } else {
                        Some(if self.tier.is_known() {
                            StyleCapabilityReasonCode::TierUnavailable
                        } else {
                            StyleCapabilityReasonCode::Unknown
                        })
                    }
                } else if self.tier.satisfies(StyleCapabilityTier::InteractiveGraphics) {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::TierUnavailable)
                }
            }
            StyleCapabilityRequirement::RemoteSession => {
                Some(StyleCapabilityReasonCode::RouteUnavailable)
            }
        }
    }

    fn variant_reason(
        &self,
        prefix: &str,
        expected_generation: u64,
    ) -> Option<StyleCapabilityReasonCode> {
        let required = match prefix {
            "cell" => {
                return self.reason_for(
                    StyleCapabilityRequirement::None,
                    false,
                    expected_generation,
                );
            }
            "enhanced-cell" => {
                return if !self.is_current(expected_generation) {
                    Some(StyleCapabilityReasonCode::StaleGeneration)
                } else if self.tier.satisfies(StyleCapabilityTier::EnhancedCell) {
                    None
                } else if self.tier.is_known() {
                    Some(StyleCapabilityReasonCode::TierUnavailable)
                } else {
                    Some(StyleCapabilityReasonCode::Unknown)
                };
            }
            "media" | "gfx" => StyleCapabilityRequirement::Media,
            "composited-media" => StyleCapabilityRequirement::CompositedMedia,
            "interactive-graphics" => StyleCapabilityRequirement::InteractiveGraphics,
            "mono" | "ansi16" | "ansi256" | "truecolor" => {
                if !self.is_current(expected_generation) {
                    return Some(StyleCapabilityReasonCode::StaleGeneration);
                }
                return if self.color_depth.matches_prefix(prefix) {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::ColorDepthUnavailable)
                };
            }
            "mouse" => StyleCapabilityRequirement::Mouse,
            "pixel-geometry" => StyleCapabilityRequirement::PixelGeometry,
            "sync-output" => StyleCapabilityRequirement::SynchronizedOutput,
            _ => return None,
        };
        self.reason_for(required, prefix == "interactive-graphics", expected_generation)
    }
}

/// A route category derived from observed transport behaviour.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleRouteKind {
    /// No route has been proven.
    #[default]
    Unknown,
    /// A direct local route.
    Local,
    /// A remote route without a narrower classification.
    Remote,
    /// An SSH route.
    Ssh,
    /// A tmux route.
    Tmux,
    /// A zellij route.
    Zellij,
    /// A mosh route.
    Mosh,
    /// A ConPTY route.
    Conpty,
    /// A nested route.
    Nested,
    /// A route with constrained bandwidth.
    BandwidthConstrained,
}

impl StyleRouteKind {
    /// Return the stable route spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Local => "local",
            Self::Remote => "remote",
            Self::Ssh => "ssh",
            Self::Tmux => "tmux",
            Self::Zellij => "zellij",
            Self::Mosh => "mosh",
            Self::Conpty => "conpty",
            Self::Nested => "nested",
            Self::BandwidthConstrained => "bandwidth-constrained",
        }
    }

    /// Return whether this route is remote.
    pub const fn is_remote(self) -> bool {
        matches!(self, Self::Remote | Self::Ssh | Self::Mosh)
    }
}

/// Stable reason codes for route predicates.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleRouteReasonCode {
    /// No route evidence is available.
    Unknown,
    /// Route evidence belongs to another session generation.
    StaleGeneration,
    /// The current route does not match the requested route predicate.
    Mismatch,
}

impl StyleRouteReasonCode {
    /// Return the stable machine-readable code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "route-unknown",
            Self::StaleGeneration => "route-stale-generation",
            Self::Mismatch => "route-mismatch",
        }
    }
}

/// One generation-scoped observed route.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleRouteEvidence {
    kind: StyleRouteKind,
    generation: u64,
}

impl StyleRouteEvidence {
    /// Construct route evidence.
    pub const fn new(kind: StyleRouteKind, generation: u64) -> Self {
        Self { kind, generation }
    }

    /// Construct unknown route evidence.
    pub const fn unknown(generation: u64) -> Self {
        Self::new(StyleRouteKind::Unknown, generation)
    }

    /// Return the observed route category.
    pub const fn kind(self) -> StyleRouteKind {
        self.kind
    }

    /// Return the route/session generation.
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return whether this route belongs to `generation`.
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    fn reason_for(self, prefix: &str, expected_generation: u64) -> Option<StyleRouteReasonCode> {
        if !self.is_current(expected_generation) {
            return Some(StyleRouteReasonCode::StaleGeneration);
        }
        if matches!(self.kind, StyleRouteKind::Unknown) {
            return Some(StyleRouteReasonCode::Unknown);
        }
        let matches = match prefix {
            "local" => self.kind == StyleRouteKind::Local,
            "remote" => self.kind.is_remote(),
            "ssh" => self.kind == StyleRouteKind::Ssh,
            "tmux" => self.kind == StyleRouteKind::Tmux,
            "zellij" => self.kind == StyleRouteKind::Zellij,
            "mosh" => self.kind == StyleRouteKind::Mosh,
            "conpty" => self.kind == StyleRouteKind::Conpty,
            "nested" => self.kind == StyleRouteKind::Nested,
            "bandwidth-constrained" => self.kind == StyleRouteKind::BandwidthConstrained,
            _ => false,
        };
        (!matches).then_some(StyleRouteReasonCode::Mismatch)
    }
}

/// Reduced-motion preference derived from generation-scoped evidence.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleMotionPreference {
    /// No current preference evidence is available.
    #[default]
    Unknown,
    /// Decorative motion is allowed.
    Standard,
    /// Decorative motion must be suppressed.
    Reduced,
}

/// Stable reason codes for reduced-motion predicates.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleMotionReasonCode {
    /// No preference evidence is available.
    Unknown,
    /// Preference evidence belongs to another profile generation.
    StaleGeneration,
    /// The preference does not match the requested motion variant.
    Mismatch,
}

impl StyleMotionReasonCode {
    /// Return the stable machine-readable code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "motion-unknown",
            Self::StaleGeneration => "motion-stale-generation",
            Self::Mismatch => "motion-mismatch",
        }
    }
}

/// One generation-scoped reduced-motion observation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleMotionEvidence {
    preference: StyleMotionPreference,
    generation: u64,
}

impl StyleMotionEvidence {
    /// Construct a motion preference observation.
    pub const fn new(preference: StyleMotionPreference, generation: u64) -> Self {
        Self { preference, generation }
    }

    /// Construct unknown preference evidence.
    pub const fn unknown(generation: u64) -> Self {
        Self::new(StyleMotionPreference::Unknown, generation)
    }

    /// Return the preference.
    pub const fn preference(self) -> StyleMotionPreference {
        self.preference
    }

    /// Return the profile generation.
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return whether this observation belongs to `generation`.
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    /// Return whether a motion kind is allowed for the current preference.
    pub const fn allows(self, kind: StyleMotionKind, expected_generation: u64) -> bool {
        if matches!(kind, StyleMotionKind::Functional) {
            return true;
        }
        if !self.is_current(expected_generation) {
            return false;
        }
        !matches!(
            (self.preference, kind),
            (StyleMotionPreference::Reduced, StyleMotionKind::Decorative)
                | (StyleMotionPreference::Unknown, _)
        )
    }

    fn reason_for(self, prefix: &str, expected_generation: u64) -> Option<StyleMotionReasonCode> {
        if !self.is_current(expected_generation) {
            return Some(StyleMotionReasonCode::StaleGeneration);
        }
        let expected = match prefix {
            "motion-safe" => StyleMotionPreference::Standard,
            "motion-reduce" => StyleMotionPreference::Reduced,
            _ => return None,
        };
        if self.preference == StyleMotionPreference::Unknown {
            Some(StyleMotionReasonCode::Unknown)
        } else {
            (self.preference != expected).then_some(StyleMotionReasonCode::Mismatch)
        }
    }
}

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
    pub const fn new(profile: u64, route: u64, motion: u64) -> Self {
        Self { profile, route, motion }
    }

    /// Construct generations sharing one session/profile generation.
    pub const fn for_generation(generation: u64) -> Self {
        Self::new(generation, generation, generation)
    }

    /// Return capability-profile generation.
    pub const fn profile(self) -> u64 {
        self.profile
    }

    /// Return route/session generation.
    pub const fn route(self) -> u64 {
        self.route
    }

    /// Return reduced-motion generation.
    pub const fn motion(self) -> u64 {
        self.motion
    }

    /// Return the generation used by one catalog context scope.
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
    pub const fn is_active(self) -> bool {
        self.active
    }

    /// Return the runtime dependency consulted by the variant.
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation scope.
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return the reason when the variant is inactive.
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
    pub const fn profile_changed(self) -> bool {
        self.profile_changed
    }

    /// Return whether route variants must be recomputed.
    pub const fn route_changed(self) -> bool {
        self.route_changed
    }

    /// Return whether reduced-motion variants must be recomputed.
    pub const fn motion_changed(self) -> bool {
        self.motion_changed
    }

    /// Return whether this change affects one catalog dependency.
    pub const fn affects(self, dependency: StyleCatalogDependency) -> bool {
        match dependency {
            StyleCatalogDependency::Capability => self.profile_changed,
            StyleCatalogDependency::Route => self.route_changed,
            StyleCatalogDependency::ReducedMotion => self.motion_changed || self.profile_changed,
            _ => false,
        }
    }

    /// Return whether this change affects a catalog variant contract.
    pub const fn affects_contract(self, contract: StyleVariantContract) -> bool {
        self.affects(contract.dependency())
    }

    /// Return whether no environment-dependent style needs recomputation.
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
    pub const fn with_generations(
        generations: StyleEnvironmentGenerations,
        capabilities: StyleCapabilityEvidence,
        route: StyleRouteEvidence,
        motion: StyleMotionEvidence,
    ) -> Self {
        Self { capabilities, route, motion, generations }
    }

    /// Construct an all-unknown environment for one generation.
    pub const fn unknown(generation: u64) -> Self {
        Self::for_generation(
            generation,
            StyleCapabilityEvidence::unknown(generation),
            StyleRouteEvidence::unknown(generation),
            StyleMotionEvidence::unknown(generation),
        )
    }

    /// Return the capability evidence.
    pub const fn capabilities(self) -> StyleCapabilityEvidence {
        self.capabilities
    }

    /// Return the route evidence.
    pub const fn route(self) -> StyleRouteEvidence {
        self.route
    }

    /// Return the reduced-motion evidence.
    pub const fn motion(self) -> StyleMotionEvidence {
        self.motion
    }

    /// Return expected generation values.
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
    pub const fn requested(self) -> StyleCapabilityTier {
        self.requested
    }

    /// Return the selected visual tier, if evidence permits one.
    pub const fn selected(self) -> Option<StyleCapabilityTier> {
        self.selected
    }

    /// Return the downgrade reason, if the requested tier was unavailable.
    pub const fn reason(self) -> Option<StyleCapabilityReasonCode> {
        self.reason
    }

    /// Return whether this decision leaves required function untouched.
    pub const fn preserves_function(self) -> bool {
        self.preserves_function
    }

    /// Return whether this decision changed only appearance.
    pub fn is_downgraded(self) -> bool {
        self.selected != Some(self.requested)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn capability(tier: StyleCapabilityTier, generation: u64) -> StyleCapabilityEvidence {
        StyleCapabilityEvidence::new(tier, generation)
            .with_color_depth(StyleColorDepth::TrueColor)
            .with_mouse(true)
            .with_pixel_geometry(true)
            .with_synchronized_output(true)
    }

    fn environment(
        tier: StyleCapabilityTier,
        route: StyleRouteKind,
        reduced: bool,
    ) -> StyleEnvironment {
        let generation = 7;
        StyleEnvironment::for_generation(
            generation,
            capability(tier, generation),
            StyleRouteEvidence::new(route, generation),
            StyleMotionEvidence::new(
                if reduced {
                    StyleMotionPreference::Reduced
                } else {
                    StyleMotionPreference::Standard
                },
                generation,
            ),
        )
    }

    #[test]
    fn capability_truth_table_uses_tiers_and_feature_evidence() {
        let cell = environment(StyleCapabilityTier::Cell, StyleRouteKind::Local, false);
        assert!(cell.evaluate("cell").is_active());
        assert!(!cell.evaluate("media").is_active());
        assert_eq!(
            cell.evaluate("media").reason(),
            Some(StyleVariantReasonCode::Capability(StyleCapabilityReasonCode::TierUnavailable))
        );

        let rich =
            environment(StyleCapabilityTier::InteractiveGraphics, StyleRouteKind::Local, false);
        assert!(rich.evaluate("media").is_active());
        assert!(rich.evaluate("interactive-graphics").is_active());
        assert!(rich.evaluate("truecolor").is_active());
    }

    #[test]
    fn route_variants_use_reason_categories_not_identity() {
        let ssh = environment(StyleCapabilityTier::Cell, StyleRouteKind::Ssh, false);
        assert!(ssh.evaluate("remote").is_active());
        assert!(ssh.evaluate("ssh").is_active());
        assert!(!ssh.evaluate("tmux").is_active());
        assert_eq!(
            ssh.evaluate("tmux").reason(),
            Some(StyleVariantReasonCode::Route(StyleRouteReasonCode::Mismatch))
        );
    }

    #[test]
    fn unknown_and_stale_evidence_stay_inactive() {
        let unknown = StyleEnvironment::unknown(3);
        assert!(!unknown.evaluate("cell").is_active());
        assert!(!unknown.evaluate("local").is_active());
        assert_eq!(
            unknown.evaluate("local").reason(),
            Some(StyleVariantReasonCode::Route(StyleRouteReasonCode::Unknown))
        );
        assert!(unknown.allows_motion(StyleMotionKind::Functional));
        assert!(!unknown.allows_motion(StyleMotionKind::Decorative));

        let stale = StyleEnvironment::for_generation(
            4,
            capability(StyleCapabilityTier::Media, 3),
            StyleRouteEvidence::new(StyleRouteKind::Local, 4),
            StyleMotionEvidence::new(StyleMotionPreference::Standard, 3),
        );
        assert!(!stale.evaluate("media").is_active());
        assert_eq!(
            stale.evaluate("media").reason(),
            Some(StyleVariantReasonCode::Capability(StyleCapabilityReasonCode::StaleGeneration))
        );
        assert_eq!(
            stale.evaluate("motion-safe").reason(),
            Some(StyleVariantReasonCode::Motion(StyleMotionReasonCode::StaleGeneration))
        );
    }

    #[test]
    fn route_generation_invalidates_old_rich_profile() {
        let before = environment(StyleCapabilityTier::Media, StyleRouteKind::Local, false);
        let after = StyleEnvironment::for_generation(
            8,
            capability(StyleCapabilityTier::Media, 7),
            StyleRouteEvidence::new(StyleRouteKind::Ssh, 8),
            StyleMotionEvidence::new(StyleMotionPreference::Standard, 8),
        );
        let invalidation = after.invalidation_from(before);
        assert!(invalidation.profile_changed());
        assert!(invalidation.route_changed());
        assert!(invalidation.affects(StyleCatalogDependency::Capability));
        assert!(!after.evaluate("media").is_active());
    }

    #[test]
    fn downgrade_is_appearance_only_and_reduced_motion_suppresses_decorative_motion() {
        let reduced = environment(StyleCapabilityTier::Cell, StyleRouteKind::Local, true);
        let decision = reduced.resolve_tier(StyleCapabilityTier::Media);
        assert_eq!(decision.selected(), Some(StyleCapabilityTier::Cell));
        assert!(decision.is_downgraded());
        assert!(decision.preserves_function());
        assert!(!reduced.allows_motion(StyleMotionKind::Decorative));
        assert!(reduced.allows_motion(StyleMotionKind::Functional));
        assert!(!reduced.evaluate("motion-safe").is_active());
        assert!(reduced.evaluate("motion-reduce").is_active());
    }

    #[test]
    fn constrained_routes_suppress_decorative_motion_but_keep_functional_motion() {
        let constrained =
            environment(StyleCapabilityTier::Cell, StyleRouteKind::BandwidthConstrained, false);
        assert!(!constrained.allows_motion(StyleMotionKind::Decorative));
        assert!(constrained.allows_motion(StyleMotionKind::Functional));
    }

    #[test]
    fn stale_route_evidence_suppresses_decorative_motion() {
        let stale = StyleEnvironment::for_generation(
            8,
            capability(StyleCapabilityTier::Cell, 8),
            StyleRouteEvidence::new(StyleRouteKind::BandwidthConstrained, 7),
            StyleMotionEvidence::new(StyleMotionPreference::Standard, 8),
        );
        assert!(!stale.allows_motion(StyleMotionKind::Decorative));
        assert!(stale.allows_motion(StyleMotionKind::Functional));
    }
}
