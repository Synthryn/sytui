//! Deterministic policy and lifecycle bridge for terminal animation playback.
//!
//! [`AnimationScheduler`](crate::AnimationScheduler) remains backend-neutral:
//! it emits frame requests and owns no terminal resources.  This module makes
//! the one terminal decision at that boundary, then delegates all Kitty bytes
//! and transactional resource publication to [`KittyAnimationLowerer`].

mod commands;
mod lifecycle;
mod model;
mod timing;
mod validation;

pub use lifecycle::KittyAnimationPlaybackBridge;
pub use model::{
    AnimationCacheEvidence, AnimationPlaybackCacheEvidence, AnimationPlaybackDecision,
    AnimationPlaybackMode, AnimationPlaybackOptions, AnimationPlaybackReason,
    KittyAnimationPlaybackFrame,
};
pub use timing::AnimationPlaybackPolicy;

/// Compatibility spelling for hosts that call the adapter a playback bridge.
pub type AnimationPlaybackBridge = KittyAnimationPlaybackBridge;

/// Compatibility spelling for the policy table.
pub type TerminalAnimationPolicy = AnimationPlaybackPolicy;

#[cfg(test)]
#[path = "animation_playback_tests.rs"]
mod tests;
