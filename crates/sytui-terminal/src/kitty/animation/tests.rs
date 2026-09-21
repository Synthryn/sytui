#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "bounded protocol fixtures fail immediately when malformed"
)]

use super::*;
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    GraphicsCapabilityProfile, KittyAnimationPhysicalCapture, KittyAnimationProfileIdentity,
    ProbeGeneration, TerminalRouteCapabilities, TransferCapabilities,
    TransferCapabilityObservation, TransferMedia, TransferReplyExpectation, TransferRoute,
    TransferRouteEvidence,
};

fn image() -> KittyFrameResource {
    KittyFrameResource { id: 9, generation: 1, width: 4, height: 4, rgba: vec![0; 64] }
}

fn request(frame: u32, final_frame: bool, handle_id: u64) -> AnimationFrameRequest {
    let handle = crate::AnimationHandle::new_for_test(handle_id, 1, 7).expect("handle");
    AnimationFrameRequest {
        handle,
        frame: AnimationFrame::new(frame),
        time: crate::AnimationTime::from_micros(1),
        final_frame,
    }
}

fn context() -> (CompositionCapabilities, KittyAnimationCapabilityContext) {
    let capture = KittyAnimationPhysicalCapture::from_transcript(include_bytes!(
        "../../../tests/fixtures/kitty-animation-physical.transcript"
    ))
    .expect("capture");
    let generation = ProbeGeneration::new(7, "kitty-reference").expect("generation");
    let profile = KittyAnimationProfileIdentity::new(capture.profile().as_str()).expect("profile");
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    );
    let mut route = TerminalRouteCapabilities::unavailable_for(7);
    route.graphics.images = evidence;
    let transfer = TransferCapabilities::from_observations(
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
        &[TransferCapabilityObservation::new(
            TransferMedia::Direct,
            evidence,
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        )],
    );
    let context = KittyAnimationCapabilityContext::new(
        generation,
        profile,
        GraphicsCapabilityProfile::partial(7),
        route,
        transfer,
        Some(capture),
    )
    .expect("context");
    (CompositionCapabilities::media_only(7), context)
}

fn prepare_root(
    lowerer: &KittyAnimationLowerer,
    capabilities: &CompositionCapabilities,
    context: &KittyAnimationCapabilityContext,
) -> (KittyAnimationLowerer, KittyAnimationFrameResult) {
    lowerer
        .lower(
            capabilities,
            Some(context),
            &request(0, false, 1),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
        )
        .expect("root lowering")
}

#[test]
fn candidate_is_unpublished_until_commit_and_retry_is_identical() {
    let (capabilities, context) = context();
    let lowerer = KittyAnimationLowerer::new(7);
    let (candidate, first) = prepare_root(&lowerer, &capabilities, &context);
    assert_eq!(lowerer.resource_count(), 0);
    assert_eq!(lowerer.residency_count(), 0);
    let (_, retry) = prepare_root(&lowerer, &capabilities, &context);
    assert_eq!(first.envelope().as_bytes(), retry.envelope().as_bytes());
    let (cleanup_candidate, cleanup) =
        lowerer.prepare_cleanup_after_failure(&candidate, b"cells").expect("failure cleanup");
    assert!(cleanup.has_graphics());
    assert_eq!(lowerer.residency_count(), 0);
    let mut recovered = lowerer.clone();
    recovered.commit(cleanup_candidate).expect("cleanup commit");
    assert_eq!(recovered.residency_count(), 0);
    let mut published = lowerer;
    published.commit(candidate).expect("commit");
    assert_eq!(published.resource_count(), 1);
    assert_eq!(published.residency_count(), 1);
}

#[test]
fn scheduler_indices_map_to_single_terminal_frames_for_repeat_and_pingpong() {
    let (capabilities, context) = context();
    let original = KittyAnimationLowerer::new(7);
    let (root_candidate, root_result) = prepare_root(&original, &capabilities, &context);
    let mut lowerer = original;
    lowerer.commit(root_candidate).expect("root commit");
    assert_eq!(root_result.frame_id(), Some(1));

    let mut changed = vec![0; 64];
    changed[0..4].copy_from_slice(&[1, 2, 3, 4]);
    let (jump_candidate, jump) = lowerer
        .lower(
            &capabilities,
            Some(&context),
            &request(4, true, 1),
            &image(),
            &KittyAnimationFrameInput::full(changed.clone()),
            b"cells",
        )
        .expect("jump");
    assert_eq!(jump.frame_id(), Some(2));
    assert!(jump.envelope().as_bytes().windows(4).any(|window| window == b"a=f,"));
    lowerer.commit(jump_candidate).expect("jump commit");

    let (repeat_candidate, repeat) = lowerer
        .lower(
            &capabilities,
            Some(&context),
            &request(4, false, 1),
            &image(),
            &KittyAnimationFrameInput::full(changed.clone()),
            b"cells",
        )
        .expect("repeat");
    assert_eq!(repeat.frame_id(), Some(2));
    assert!(!repeat.envelope().as_bytes().windows(4).any(|window| window == b"a=f,"));
    lowerer.commit(repeat_candidate).expect("repeat commit");

    let (back_candidate, back) = lowerer
        .lower(
            &capabilities,
            Some(&context),
            &request(0, false, 1),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
        )
        .expect("pingpong");
    assert_eq!(back.frame_id(), Some(1));
    assert!(!back.envelope().as_bytes().windows(4).any(|window| window == b"a=f,"));
    lowerer.commit(back_candidate).expect("back commit");
}

#[test]
fn first_request_can_jump_to_a_later_final_frame() {
    let (capabilities, context) = context();
    let lowerer = KittyAnimationLowerer::new(7);
    let (candidate, result) = lowerer
        .lower(
            &capabilities,
            Some(&context),
            &request(4, true, 1),
            &image(),
            &KittyAnimationFrameInput::full(vec![1; 64]),
            b"cells",
        )
        .expect("jump");
    assert_eq!(result.frame_id(), Some(2));
    assert!(result.envelope().as_bytes().windows(4).any(|window| window == b"a=f,"));
    assert!(result.envelope().as_bytes().windows(4).any(|window| window == b"s=1,"));
    assert_eq!(candidate.frame_count(), 2);
}

#[test]
fn changed_loaded_frame_uses_edit_residency_and_unequal_composition_fails() {
    let (capabilities, context) = context();
    let original = KittyAnimationLowerer::new(7);
    let (root_candidate, _) = prepare_root(&original, &capabilities, &context);
    let mut lowerer = original;
    lowerer.commit(root_candidate).expect("root commit");
    let frame = KittyAnimationFrameInput::full(vec![1; 64]);
    let (candidate, _) = lowerer
        .lower(&capabilities, Some(&context), &request(1, false, 1), &image(), &frame, b"cells")
        .expect("first frame");
    lowerer.commit(candidate).expect("frame commit");
    let mut edited = vec![1; 64];
    edited[0] = 2;
    let (candidate, edit) = lowerer
        .lower(
            &capabilities,
            Some(&context),
            &request(1, false, 1),
            &image(),
            &KittyAnimationFrameInput::full(edited),
            b"cells",
        )
        .expect("edit");
    assert!(edit.envelope().as_bytes().windows(4).any(|window| window == b"r=2,"));
    lowerer.commit(candidate).expect("edit commit");
    let unequal = KittyAnimationComposition::new(
        AnimationFrame::new(1),
        AnimationFrame::new(1),
        KittyAnimationRect::new(0, 0, 1, 1),
        KittyAnimationRect::new(0, 0, 2, 1),
    );
    let error = lowerer.lower(
        &capabilities,
        Some(&context),
        &request(1, false, 1),
        &image(),
        &KittyAnimationFrameInput::full(vec![1; 64]).with_composition(unequal),
        b"cells",
    );
    assert!(matches!(error, Err(KittyAnimationError::InvalidRectangle)));
}

#[test]
fn fallback_close_reset_and_restart_retire_only_on_commit() {
    let (capabilities, context) = context();
    let original = KittyAnimationLowerer::new(7);
    let (root_candidate, _) = prepare_root(&original, &capabilities, &context);
    let mut lowerer = original;
    lowerer.commit(root_candidate).expect("root commit");
    let (downgrade_candidate, fallback) = lowerer
        .lower(
            &CompositionCapabilities::media_only(7),
            None,
            &request(1, false, 1),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
        )
        .expect("fallback");
    assert!(!fallback.is_animated());
    assert!(fallback.envelope().has_graphics());
    assert_eq!(lowerer.residency_count(), 1);
    lowerer.commit(downgrade_candidate).expect("downgrade commit");
    assert_eq!(lowerer.residency_count(), 0);
    let (restart_candidate, restart) = lowerer
        .lower(
            &capabilities,
            Some(&context),
            &request(0, false, 2),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
        )
        .expect("restart");
    assert!(restart.is_animated());
    lowerer.commit(restart_candidate).expect("restart commit");
    let (close_candidate, close) = lowerer.prepare_close(b"cells").expect("close");
    assert!(close.has_graphics());
    assert_eq!(lowerer.residency_count(), 1);
    lowerer.commit(close_candidate).expect("close commit");
    assert_eq!(lowerer.residency_count(), 0);
    assert!(matches!(
        lowerer.lower(
            &capabilities,
            Some(&context),
            &request(0, false, 3),
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells"
        ),
        Err(KittyAnimationError::Closed)
    ));
}

#[test]
fn terminal_errors_and_generation_reset_are_deterministic() {
    let (capabilities, context) = context();
    let original = KittyAnimationLowerer::new(7);
    let (root_candidate, root) = prepare_root(&original, &capabilities, &context);
    let mut lowerer = original;
    lowerer.commit(root_candidate).expect("root commit");
    let old_id = root.image_id().expect("image id");
    assert_eq!(
        lowerer.report_terminal_error(old_id, KittyAnimationTerminalError::EnOent),
        Err(KittyAnimationError::TerminalMissing)
    );
    assert_eq!(
        lowerer.report_terminal_error(old_id, KittyAnimationTerminalError::EnSpc),
        Err(KittyAnimationError::TerminalStorageFull)
    );
    let reset_id = lowerer.image_id().expect("lost image");
    let (reset_candidate, reset) = lowerer.prepare_reset(8, b"cells").expect("reset");
    assert!(reset.has_graphics());
    assert_eq!(lowerer.session_generation(), 7);
    lowerer.commit(reset_candidate).expect("reset commit");
    assert_eq!(lowerer.session_generation(), 8);
    assert_eq!(lowerer.resource_count(), 0);
    assert_eq!(lowerer.residency_count(), 0);
    assert_eq!(reset_id, old_id);
}

#[test]
fn moderate_frame_bound_and_partial_animation_chunks_are_checked() {
    let (capabilities, context) = context();
    let lowerer = KittyAnimationLowerer::with_limits(
        7,
        GraphicsResourceLimits::default(),
        TerminalImageResidencyLimits::default(),
        64,
        TransferLimits::new(4, 8),
    )
    .expect("limits");
    let error = lowerer.lower(
        &capabilities,
        Some(&context),
        &request(0, false, 1),
        &image(),
        &KittyAnimationFrameInput::full(vec![0; 64]),
        b"cells",
    );
    assert!(matches!(error, Err(KittyAnimationError::LimitExceeded)));
    let payload =
        crate::KittyTransferPayload::rgba(1, 2, [0, 1, 2, 3, 4, 5, 6, 7]).expect("payload");
    let transfer = crate::KittyTransferFrame::new_with_action(
        &payload,
        TransferLimits::new(4, 8),
        crate::KittyAction::TransmitFrame,
        [crate::KittyField::ImageId(crate::KittyImageId::new(1).expect("id"))],
    )
    .expect("transfer");
    assert!(transfer.chunks().skip(1).all(|chunk| chunk.starts_with(b"\x1b_Ga=f,m=")));
}
