use sytui_engine::{MotionPolicy, StyleRouteKind};

use crate::{
    AnimationFrameCapabilityReason, CompositionCapabilities, KittyAnimationCapabilityContext,
    TransferRoute,
};

use super::{
    model::{
        AnimationPlaybackDecision, AnimationPlaybackMode, AnimationPlaybackOptions,
        AnimationPlaybackReason,
    },
    validation::{cache_loop_is_incompatible, route_kind_contradicts, terminal_cache_requested},
};

/// Select a playback owner without touching terminal state.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AnimationPlaybackPolicy;

impl AnimationPlaybackPolicy {
    /// Construct the fixed policy table.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Select a policy after validating the complete Kitty capability proof.
    #[must_use]
    pub fn evaluate(
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        options: AnimationPlaybackOptions,
    ) -> AnimationPlaybackDecision {
        if options.forced_cell {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ForcedCell);
        }
        if !options.visible {
            return decision(AnimationPlaybackMode::Idle, AnimationPlaybackReason::Hidden);
        }
        match options.motion {
            MotionPolicy::Disabled => {
                return decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::MotionDisabled,
                );
            }
            MotionPolicy::Reduced => {
                return decision(
                    AnimationPlaybackMode::Final,
                    AnimationPlaybackReason::ReducedMotion,
                );
            }
            MotionPolicy::Full => {}
        }
        if !options.resource_budget_ok {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ResourceBudget);
        }
        let route_is_remote =
            matches!(options.route, TransferRoute::Ssh) || options.route_kind.is_remote();
        let route_is_constrained = options.route_kind == StyleRouteKind::BandwidthConstrained;
        if route_kind_contradicts(options.route, options.route_kind) {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ContradictoryRoute,
            );
        }
        if !matches!(options.route, TransferRoute::Local | TransferRoute::Ssh) {
            let reason =
                if matches!(options.route, TransferRoute::Unknown | TransferRoute::Contradictory) {
                    AnimationPlaybackReason::ContradictoryRoute
                } else {
                    AnimationPlaybackReason::UnsupportedRoute
                };
            return decision(AnimationPlaybackMode::Cell, reason);
        }
        let Some(context) = context else {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::Capability(
                    AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable,
                ),
            );
        };
        if context.transfer_route() != options.route {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ContradictoryRoute,
            );
        }
        if let Err(reason) = capabilities.animation_frame_decision(context) {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::Capability(reason),
            );
        }
        let cache_ready = terminal_cache_requested(&options);
        if route_is_constrained && !cache_ready {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ConstrainedRoute,
            );
        }
        if route_is_remote {
            if cache_ready {
                decision(
                    AnimationPlaybackMode::Terminal,
                    AnimationPlaybackReason::RemoteTerminalPlayback,
                )
            } else if cache_loop_is_incompatible(&options) {
                decision(AnimationPlaybackMode::Client, AnimationPlaybackReason::LoopIncompatible)
            } else {
                decision(
                    AnimationPlaybackMode::Client,
                    AnimationPlaybackReason::RemoteClientPlayback,
                )
            }
        } else {
            decision(AnimationPlaybackMode::Client, AnimationPlaybackReason::LocalClientPlayback)
        }
    }

    /// Select a policy from a precomputed capability result.
    ///
    /// This small pure seam is useful for policy-table tests and for hosts
    /// that already evaluated the profile before entering the render loop.
    #[must_use]
    pub fn from_capability(
        capability: Result<(), AnimationFrameCapabilityReason>,
        options: AnimationPlaybackOptions,
    ) -> AnimationPlaybackDecision {
        if options.forced_cell {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ForcedCell);
        }
        if !options.visible {
            return decision(AnimationPlaybackMode::Idle, AnimationPlaybackReason::Hidden);
        }
        match options.motion {
            MotionPolicy::Disabled => {
                return decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::MotionDisabled,
                );
            }
            MotionPolicy::Reduced => {
                return decision(
                    AnimationPlaybackMode::Final,
                    AnimationPlaybackReason::ReducedMotion,
                );
            }
            MotionPolicy::Full => {}
        }
        if !options.resource_budget_ok {
            return decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::ResourceBudget);
        }
        if route_kind_contradicts(options.route, options.route_kind) {
            return decision(
                AnimationPlaybackMode::Cell,
                AnimationPlaybackReason::ContradictoryRoute,
            );
        }
        if !matches!(options.route, TransferRoute::Local | TransferRoute::Ssh) {
            let reason =
                if matches!(options.route, TransferRoute::Unknown | TransferRoute::Contradictory) {
                    AnimationPlaybackReason::ContradictoryRoute
                } else {
                    AnimationPlaybackReason::UnsupportedRoute
                };
            return decision(AnimationPlaybackMode::Cell, reason);
        }
        let Err(reason) = capability else {
            let remote = options.route == TransferRoute::Ssh || options.route_kind.is_remote();
            let cache_ready = terminal_cache_requested(&options);
            if options.route_kind == StyleRouteKind::BandwidthConstrained && !cache_ready {
                return decision(
                    AnimationPlaybackMode::Cell,
                    AnimationPlaybackReason::ConstrainedRoute,
                );
            }
            return if remote && cache_ready {
                decision(
                    AnimationPlaybackMode::Terminal,
                    AnimationPlaybackReason::RemoteTerminalPlayback,
                )
            } else if remote && cache_loop_is_incompatible(&options) {
                decision(AnimationPlaybackMode::Client, AnimationPlaybackReason::LoopIncompatible)
            } else if remote {
                decision(
                    AnimationPlaybackMode::Client,
                    AnimationPlaybackReason::RemoteClientPlayback,
                )
            } else {
                decision(
                    AnimationPlaybackMode::Client,
                    AnimationPlaybackReason::LocalClientPlayback,
                )
            };
        };
        decision(AnimationPlaybackMode::Cell, AnimationPlaybackReason::Capability(reason))
    }
}

pub(super) const fn decision(
    mode: AnimationPlaybackMode,
    reason: AnimationPlaybackReason,
) -> AnimationPlaybackDecision {
    AnimationPlaybackDecision { mode, reason }
}
