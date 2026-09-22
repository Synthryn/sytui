#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "bounded animation policy fixtures fail immediately when malformed"
)]

use super::*;
use crate::{
    AnimationFrameCapabilityReason, AnimationFrameRequest, AnimationLoop, CompositionCapabilities,
    KittyAnimationCapabilityContext, KittyAnimationFrameInput, KittyFrameResource, ProbeGeneration,
    TransferRoute,
};
use sytui_engine::{MotionPolicy, StyleMotionKind};

fn evidence() -> crate::CapabilityEvidenceRecord {
    crate::CapabilityEvidenceRecord::new(
        crate::CapabilityEvidence::Supported,
        crate::CapabilityEvidenceSource::ProbeReply,
        crate::CapabilityConfidence::Confirmed,
        7,
        1,
    )
}

fn capability_context(
    route_kind: TransferRoute,
) -> (CompositionCapabilities, KittyAnimationCapabilityContext) {
    let generation =
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("bounded generation"));
    let capture = crate::KittyAnimationPhysicalCapture::from_transcript(include_bytes!(
        "../tests/fixtures/kitty-animation-physical.transcript"
    ))
    .unwrap_or_else(|_| panic!("physical capture"));
    let profile = crate::KittyAnimationProfileIdentity::new(capture.profile().as_str())
        .unwrap_or_else(|_| panic!("profile"));
    let mut route = crate::TerminalRouteCapabilities::unavailable_for(7);
    route.graphics.images = evidence();
    let transfer = crate::TransferCapabilities::from_observations(
        crate::TransferRouteEvidence::new(route_kind, evidence()),
        &[crate::TransferCapabilityObservation::new(
            crate::TransferMedia::Direct,
            evidence(),
            crate::TransferReplyExpectation::None,
            crate::TransferLimits::default_for(crate::TransferMedia::Direct),
        )],
    );
    let context = KittyAnimationCapabilityContext::new(
        generation,
        profile,
        crate::GraphicsCapabilityProfile::partial(7),
        route,
        transfer,
        Some(capture),
    )
    .unwrap_or_else(|_| panic!("capability context"));
    (CompositionCapabilities::media_only(7), context)
}

fn stale_route_context() -> KittyAnimationCapabilityContext {
    let generation =
        ProbeGeneration::new(7, "old-route").unwrap_or_else(|_| panic!("stale generation"));
    let profile = crate::KittyAnimationProfileIdentity::new("kitty-stale")
        .unwrap_or_else(|_| panic!("stale profile"));
    let mut route = crate::TerminalRouteCapabilities::unavailable_for(7);
    route.graphics.images = evidence();
    let transfer = crate::TransferCapabilities::from_observations(
        crate::TransferRouteEvidence::new(TransferRoute::Local, evidence()),
        &[crate::TransferCapabilityObservation::new(
            crate::TransferMedia::Direct,
            evidence(),
            crate::TransferReplyExpectation::None,
            crate::TransferLimits::default_for(crate::TransferMedia::Direct),
        )],
    );
    KittyAnimationCapabilityContext::new(
        generation,
        profile,
        crate::GraphicsCapabilityProfile::partial(7),
        route,
        transfer,
        None,
    )
    .unwrap_or_else(|_| panic!("stale context"))
}

fn request(frame: u32, final_frame: bool) -> AnimationFrameRequest {
    let handle =
        crate::AnimationHandle::new_for_test(1, 1, 7).unwrap_or_else(|| panic!("animation handle"));
    AnimationFrameRequest {
        handle,
        frame: crate::AnimationFrame::new(frame),
        time: crate::AnimationTime::from_micros(1),
        final_frame,
    }
}

fn image() -> KittyFrameResource {
    KittyFrameResource { id: 9, generation: 1, width: 4, height: 4, rgba: vec![0; 64] }
}

fn options(route: TransferRoute) -> AnimationPlaybackOptions {
    AnimationPlaybackOptions::new(route, StyleMotionKind::Functional)
}

fn cache(loop_mode: AnimationLoop) -> AnimationPlaybackCacheEvidence {
    let handle =
        crate::AnimationHandle::new_for_test(1, 1, 7).unwrap_or_else(|| panic!("animation handle"));
    AnimationPlaybackCacheEvidence::for_image(
        handle,
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation")),
        &image(),
        1,
        loop_mode,
    )
}

#[test]
fn policy_table_fails_closed_before_capability_lookup() {
    let unknown = CompositionCapabilities::unknown(7);
    let forced = AnimationPlaybackPolicy::evaluate(
        &unknown,
        None,
        options(TransferRoute::Local).force_cells(),
    );
    assert_eq!(forced.mode, AnimationPlaybackMode::Cell);
    assert_eq!(forced.reason, AnimationPlaybackReason::ForcedCell);

    let hidden =
        AnimationPlaybackPolicy::evaluate(&unknown, None, options(TransferRoute::Local).hidden());
    assert_eq!(
        hidden,
        AnimationPlaybackDecision {
            mode: AnimationPlaybackMode::Idle,
            reason: AnimationPlaybackReason::Hidden
        }
    );
}

#[test]
fn reduced_motion_selects_final_without_terminal_output() {
    let decision = AnimationPlaybackPolicy::from_capability(
        Ok(()),
        options(TransferRoute::Local).with_motion(MotionPolicy::Reduced),
    );
    assert_eq!(decision.mode, AnimationPlaybackMode::Final);
    assert_eq!(decision.reason, AnimationPlaybackReason::ReducedMotion);
}

#[test]
fn remote_cache_is_the_only_terminal_controlled_path() {
    let cached = AnimationPlaybackPolicy::from_capability(
        Ok(()),
        options(TransferRoute::Ssh).with_cache_evidence(cache(AnimationLoop::Repeat)),
    );
    assert_eq!(cached.mode, AnimationPlaybackMode::Terminal);
    let uncached = AnimationPlaybackPolicy::from_capability(Ok(()), options(TransferRoute::Ssh));
    assert_eq!(uncached.mode, AnimationPlaybackMode::Client);
    let local = AnimationPlaybackPolicy::from_capability(
        Ok(()),
        options(TransferRoute::Local).with_cache_evidence(cache(AnimationLoop::Repeat)),
    );
    assert_eq!(local.mode, AnimationPlaybackMode::Client);
}

#[test]
fn one_shot_and_ping_pong_cache_evidence_stay_client_driven() {
    for loop_mode in [AnimationLoop::Once, AnimationLoop::PingPong] {
        let decision = AnimationPlaybackPolicy::from_capability(
            Ok(()),
            options(TransferRoute::Ssh).with_cache_evidence(cache(loop_mode)),
        );
        assert_eq!(decision.mode, AnimationPlaybackMode::Client);
        assert_eq!(decision.reason, AnimationPlaybackReason::LoopIncompatible);
    }
}

#[test]
fn stale_and_contradictory_routes_are_cell_only() {
    let stale = AnimationPlaybackPolicy::from_capability(
        Err(AnimationFrameCapabilityReason::GenerationMismatch),
        options(TransferRoute::Ssh).with_cache_evidence(cache(AnimationLoop::Repeat)),
    );
    assert!(stale.is_cell_fallback());
    let contradictory =
        AnimationPlaybackPolicy::from_capability(Ok(()), options(TransferRoute::Contradictory));
    assert_eq!(contradictory.reason, AnimationPlaybackReason::ContradictoryRoute);
}

#[test]
fn cached_ssh_uses_terminal_controlled_playback_and_commits_transactionally() {
    let (capabilities, context) = capability_context(TransferRoute::Ssh);
    let generation =
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
    let bridge = KittyAnimationPlaybackBridge::for_generation(generation);
    let (candidate, frame) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
            options(TransferRoute::Ssh).with_cache_evidence(cache(AnimationLoop::Repeat)),
        )
        .unwrap_or_else(|_| panic!("terminal playback"));
    assert!(frame.decision().is_terminal_controlled());
    assert!(frame.is_animated());
    assert!(frame.envelope().as_bytes().windows(4).any(|window| window == b"a=a,"));
    assert!(frame.envelope().as_bytes().windows(3).any(|window| window == b"s=3"));
    let mut published = bridge;
    published.commit(candidate).unwrap_or_else(|_| panic!("commit"));
    assert_eq!(published.lowerer().residency_count(), 1);
}

#[test]
fn incomplete_cache_stays_client_driven_until_the_final_frame_is_resident() {
    let (capabilities, context) = capability_context(TransferRoute::Ssh);
    let generation =
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
    let cache = cache(AnimationLoop::Repeat);
    let cache = AnimationPlaybackCacheEvidence::for_image(
        cache.handle(),
        cache.generation().clone(),
        &image(),
        2,
        cache.loop_mode(),
    );
    let bridge = KittyAnimationPlaybackBridge::for_generation(generation);
    let options = options(TransferRoute::Ssh).with_cache_evidence(cache);
    let (bridge, first) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
            options.clone(),
        )
        .unwrap_or_else(|_| panic!("first frame"));
    assert_eq!(first.decision().mode, AnimationPlaybackMode::Client);
    assert!(!first.envelope().as_bytes().windows(3).any(|window| window == b"s=3"));

    let (candidate, second) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(1, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![1; 64])
                .with_base_frame(crate::AnimationFrame::new(0)),
            b"cells",
            options,
        )
        .unwrap_or_else(|_| panic!("second frame"));
    assert_eq!(second.decision().mode, AnimationPlaybackMode::Terminal);
    assert!(second.envelope().as_bytes().windows(3).any(|window| window == b"s=3"));
    let mut published = bridge;
    published.commit(candidate).unwrap_or_else(|_| panic!("second commit"));
}

#[test]
fn same_session_route_context_mismatch_falls_back_and_retires_graphics() {
    let (capabilities, context) = capability_context(TransferRoute::Local);
    let generation =
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
    let bridge = KittyAnimationPlaybackBridge::for_generation(generation);
    let (bridge, _) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
            options(TransferRoute::Local),
        )
        .unwrap_or_else(|_| panic!("initial animation"));
    assert!(bridge.has_state());

    let stale = stale_route_context();
    let (candidate, fallback) = bridge
        .prepare(
            &capabilities,
            Some(&stale),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"route-cells",
            options(TransferRoute::Local),
        )
        .unwrap_or_else(|_| panic!("stale route fallback"));
    assert!(fallback.is_cell_fallback());
    assert!(fallback.envelope().has_graphics());
    assert!(!candidate.has_state());
}

#[test]
fn same_session_route_transition_drops_old_namespace_before_new_cells() {
    let (capabilities, context) = capability_context(TransferRoute::Local);
    let bridge = KittyAnimationPlaybackBridge::for_generation(
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation")),
    );
    let (bridge, _) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
            options(TransferRoute::Local),
        )
        .unwrap_or_else(|_| panic!("initial animation"));
    let (candidate, transition) = bridge
        .prepare_route_transition(
            ProbeGeneration::new(7, "replacement-route")
                .unwrap_or_else(|_| panic!("replacement route")),
            b"replacement-cells",
        )
        .unwrap_or_else(|_| panic!("same-session transition"));
    assert_eq!(transition.as_bytes(), b"replacement-cells");
    assert!(!transition.has_graphics());
    assert!(!candidate.has_state());
}

#[test]
fn generation_reset_retires_same_route_ids_before_accepting_new_cells() {
    let (capabilities, context) = capability_context(TransferRoute::Local);
    let bridge = KittyAnimationPlaybackBridge::for_generation(
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation")),
    );
    let (bridge, _) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
            options(TransferRoute::Local),
        )
        .unwrap_or_else(|_| panic!("initial animation"));
    let (candidate, reset) = bridge
        .prepare_route_transition(
            ProbeGeneration::new(8, "kitty-reference")
                .unwrap_or_else(|_| panic!("reset generation")),
            b"reset-cells",
        )
        .unwrap_or_else(|_| panic!("generation reset"));
    assert!(reset.has_graphics());
    assert!(reset.as_bytes().ends_with(b"reset-cells"));
    assert!(!candidate.has_state());
    assert_eq!(candidate.generation().session(), 8);
}

#[test]
fn forced_cells_retire_published_animation_and_route_change_drops_old_ids() {
    let (capabilities, context) = capability_context(TransferRoute::Local);
    let generation =
        ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
    let bridge = KittyAnimationPlaybackBridge::for_generation(generation);
    let (bridge, _) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
            options(TransferRoute::Local),
        )
        .unwrap_or_else(|_| panic!("initial animation"));
    let (forced, fallback) = bridge
        .prepare(
            &capabilities,
            Some(&context),
            &request(0, false),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"final-cells",
            options(TransferRoute::Local).force_cells(),
        )
        .unwrap_or_else(|_| panic!("forced cells"));
    assert!(fallback.is_cell_fallback());
    assert!(fallback.envelope().has_graphics());
    let mut bridge = bridge;
    bridge.commit(forced).unwrap_or_else(|_| panic!("fallback commit"));
    assert!(!bridge.has_state());

    let (next, transition) = bridge
        .prepare_route_transition(
            ProbeGeneration::new(8, "other-route").unwrap_or_else(|_| panic!("route")),
            b"route-cells",
        )
        .unwrap_or_else(|_| panic!("route transition"));
    assert_eq!(transition.as_bytes(), b"route-cells");
    assert!(!transition.has_graphics());
    assert!(!next.has_state());
}
