use super::validation::{
    cell_failure, composited_media_failure, enhanced_cell_failure, interactive_graphics_failure,
    media_failure,
};
use super::{CapabilityTier, DowngradeReason, TierDecision, TierEvaluation, TierEvidence};

impl CapabilityTier {
    /// Every tier in stable weakest-to-strongest order.
    pub const ALL: [Self; 5] = [
        Self::Cell,
        Self::EnhancedCell,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
    ];

    /// Return the stable wire/diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cell => "cell",
            Self::EnhancedCell => "enhanced-cell",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
        }
    }

    /// Return the tier's stable ordinal.
    #[must_use]
    pub const fn rank(self) -> u8 {
        match self {
            Self::Cell => 0,
            Self::EnhancedCell => 1,
            Self::Media => 2,
            Self::CompositedMedia => 3,
            Self::InteractiveGraphics => 4,
        }
    }

    /// Return the next lower tier, if one exists.
    #[must_use]
    pub const fn lower(self) -> Option<Self> {
        match self {
            Self::Cell => None,
            Self::EnhancedCell => Some(Self::Cell),
            Self::Media => Some(Self::EnhancedCell),
            Self::CompositedMedia => Some(Self::Media),
            Self::InteractiveGraphics => Some(Self::CompositedMedia),
        }
    }

    /// Return whether this tier's complete predicate passes.
    #[must_use]
    pub fn is_supported(self, evidence: &TierEvidence) -> bool {
        self.failure_reason(evidence).is_none()
    }

    /// Return the first failed predicate in stable evaluation order.
    #[must_use]
    pub fn failure_reason(self, evidence: &TierEvidence) -> Option<DowngradeReason> {
        match self {
            Self::Cell => cell_failure(evidence),
            Self::EnhancedCell => enhanced_cell_failure(evidence),
            Self::Media => media_failure(evidence),
            Self::CompositedMedia => composited_media_failure(evidence),
            Self::InteractiveGraphics => interactive_graphics_failure(evidence),
        }
    }

    /// Evaluate this tier and lower tiers, returning the strongest passing one.
    #[must_use]
    pub fn resolve(self, evidence: &TierEvidence) -> TierDecision {
        TierPolicy::resolve(self, evidence)
    }
}

/// Stateless tier evaluator with one fixed, deterministic policy.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TierPolicy;

impl TierPolicy {
    /// Construct the fixed capability policy.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Select the strongest tier in the complete tier ladder.
    #[must_use]
    pub fn evaluate(evidence: &TierEvidence) -> TierDecision {
        Self::resolve(CapabilityTier::InteractiveGraphics, evidence)
    }

    /// Resolve a requested tier by trying only that tier and lower tiers.
    #[must_use]
    pub fn resolve(requested: CapabilityTier, evidence: &TierEvidence) -> TierDecision {
        let reason = requested.failure_reason(evidence);
        let mut candidate = Some(requested);
        while let Some(tier) = candidate {
            if tier.is_supported(evidence) {
                return TierDecision { requested, tier: Some(tier), reason };
            }
            candidate = tier.lower();
        }
        TierDecision { requested, tier: None, reason }
    }

    /// Return one result per tier in stable weakest-to-strongest order.
    #[must_use]
    pub fn evaluate_all(evidence: &TierEvidence) -> [TierEvaluation; 5] {
        CapabilityTier::ALL
            .map(|tier| TierEvaluation { tier, reason: tier.failure_reason(evidence) })
    }
}

/// Select the strongest tier from evidence.
#[must_use]
pub fn select_tier(evidence: &TierEvidence) -> TierDecision {
    TierPolicy::evaluate(evidence)
}

/// Resolve one requested tier using deterministic lower-tier fallback.
#[must_use]
pub fn resolve_tier(requested: CapabilityTier, evidence: &TierEvidence) -> TierDecision {
    TierPolicy::resolve(requested, evidence)
}
