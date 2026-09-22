//! Capability-tier predicates and conservative fallback selection.
//!
//! A tier is a derived view of independent, generation-scoped evidence.  This
//! module does not probe a terminal and never interprets terminal identity;
//! callers pass the effective route and the observations collected elsewhere.

mod evidence;
mod model;
mod selection;
mod validation;

pub use evidence::TierEvidence;
pub use model::{
    CapabilityTier, DowngradeReason, DowngradeReasonCode, RenderTier, TerminalTier, TierDecision,
    TierEvaluation, TierFailureCode, TierReason, TierResolution, TierSelection,
};
pub use selection::{TierPolicy, resolve_tier, select_tier};

#[cfg(test)]
include!("capability_tiers/tests.rs");
