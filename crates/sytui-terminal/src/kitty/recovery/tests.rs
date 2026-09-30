use super::*;
use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
use crate::{GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind, TerminalSize};

fn resource(id: u64, visible: bool) -> (GraphicsResourceLedger, GraphicsResourceKey) {
    let mut resources = GraphicsResourceLedger::new();
    let key = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(id).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            &[1, 2, 3, 4],
        ))
        .unwrap_or_else(|_| panic!("resource"));
    resources.set_visible(key, visible).unwrap_or_else(|_| panic!("visible"));
    (resources, key)
}

fn session(io: FakeTerminalIo) -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
    TerminalSession::open_headless(io, FakeTerminalPlatform::default())
        .unwrap_or_else(|_| panic!("session"))
}

fn session_at(
    io: FakeTerminalIo,
    generation: u64,
) -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
    let mut session = session(io);
    if generation != 0 {
        let witness =
            ProbeGeneration::new(generation, "0").unwrap_or_else(|_| panic!("generation"));
        session.reconnect_probes(witness, 0).unwrap_or_else(|_| panic!("reconnect"));
    }
    session
}

#[test]
fn reset_rebuilds_visible_once_and_keeps_hidden_lazy() {
    let (mut resources, visible) = resource(1, true);
    let hidden = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(2).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            &[5, 6, 7, 8],
        ))
        .unwrap_or_else(|_| panic!("resource"));
    let mut recovery = KittyRecovery::new(resources);
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    assert_eq!(recovery.residencies().len(), 1);
    assert_eq!(recovery.stats().resources, 2);
    let mut session = session_at(FakeTerminalIo::default(), 1);
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert_eq!(recovery.write_pending(&mut session), Ok(0));
    let lazy = recovery
        .ensure_residency_local(hidden, KittyFormat::Rgba)
        .unwrap_or_else(|_| panic!("lazy upload"));
    assert_eq!(lazy.image_id().get(), 2);
    assert!(recovery.resources().lookup(visible).is_ok());
}

#[test]
fn explicit_hidden_residency_is_rebuilt_but_unrequested_hidden_stays_lazy() {
    let (mut resources, requested) = resource(1, false);
    let unrequested = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(2).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            &[5, 6, 7, 8],
        ))
        .unwrap_or_else(|_| panic!("resource"));
    let mut recovery = KittyRecovery::new(resources);
    recovery
        .ensure_residency_local(requested, KittyFormat::Rgba)
        .unwrap_or_else(|_| panic!("requested residency"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));

    assert!(recovery.lookup_residency(requested, KittyFormat::Rgba).is_ok());
    assert!(recovery.lookup_residency(unrequested, KittyFormat::Rgba).is_err());
}

#[test]
fn visible_resource_is_admitted_lazily_once_without_an_explicit_reset() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let mut session = session(FakeTerminalIo::default());
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert_eq!(recovery.write_pending(&mut session), Ok(0));
    assert_eq!(recovery.residencies().stats().confirmed, 0);
    assert!(recovery.lookup_residency(key, KittyFormat::Rgba).is_ok());
}

#[test]
fn placement_frame_contains_transfer_before_placement_command() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let mut session = session_at(FakeTerminalIo::default(), 1);
    recovery.write_pending(&mut session).unwrap_or_else(|_| panic!("write"));
    let output = session.io().output();
    let transfer_end = output
        .windows(2)
        .position(|window| window == crate::KITTY_APC_TERMINATOR)
        .unwrap_or_else(|| panic!("transfer"));
    let transfer_end = transfer_end + crate::KITTY_APC_TERMINATOR.len();
    assert!(output[..transfer_end].windows(4).any(|window| window == b"i=1,"));
    assert!(output[transfer_end..].windows(4).any(|window| window == b"a=p,"));
}

#[test]
fn recovery_placement_frame_uses_one_based_absolute_coordinates() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(4, 6, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let mut session = session_at(FakeTerminalIo::default(), 1);
    recovery.write_pending(&mut session).unwrap_or_else(|_| panic!("write"));
    let output = session.io().output();
    let transfer_end = output
        .windows(2)
        .position(|window| window == crate::KITTY_APC_TERMINATOR)
        .unwrap_or_else(|| panic!("transfer"))
        + crate::KITTY_APC_TERMINATOR.len();
    assert_eq!(&output[transfer_end..], b"\x1b[7;5H\x1b_Ga=p,i=1,p=1,c=1,r=1,C=1\x1b\\");
}

#[test]
fn recovery_placement_frame_preserves_bottom_edge_position() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(79, 23, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let mut session = session_at(FakeTerminalIo::default(), 1);
    recovery.write_pending(&mut session).unwrap_or_else(|_| panic!("write"));
    let output = session.io().output();
    let transfer_end = output
        .windows(2)
        .position(|window| window == crate::KITTY_APC_TERMINATOR)
        .unwrap_or_else(|| panic!("transfer"))
        + crate::KITTY_APC_TERMINATOR.len();
    assert_eq!(&output[transfer_end..], b"\x1b[24;80H\x1b_Ga=p,i=1,p=1,c=1,r=1,C=1\x1b\\");
}

#[test]
fn negative_placement_origin_is_rejected_before_recovery_mutation() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    let session = session(FakeTerminalIo::default());
    let state_before = recovery.state();
    let generation_before = recovery.generation().clone();
    let stats_before = recovery.stats();
    let output_before = session.io().output().to_vec();

    for geometry in
        [TerminalPlacementGeometry::new(-1, 0, 1, 1), TerminalPlacementGeometry::new(0, -1, 1, 1)]
    {
        assert_eq!(
            recovery.create_placement(
                &session,
                KittyRecoveryPlacementSpec::new(key, KittyFormat::Rgba, geometry),
            ),
            Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry)),
        );
        assert_eq!(recovery.state(), state_before);
        assert_eq!(recovery.generation(), &generation_before);
        assert_eq!(recovery.stats(), stats_before);
        assert_eq!(session.io().output(), output_before);
    }

    let placement = recovery
        .create_placement(
            &session,
            KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ),
        )
        .unwrap_or_else(|_| panic!("valid placement after rejection"));
    assert_eq!(placement.id().get(), 1);
    assert_eq!(placement.image_id().get(), 1);
}

#[test]
fn placement_delete_is_queued_before_local_retirement() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    let placement = recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    assert!(recovery.delete_placement_local(placement.id()).unwrap_or_else(|_| panic!("queue")));
    assert!(recovery.lookup_placement(placement.id()).is_ok());
    let mut session = session(FakeTerminalIo::default());
    assert_eq!(recovery.write_pending(&mut session), Ok(2));
    assert!(matches!(
        recovery.lookup_placement(placement.id()),
        Err(KittyRecoveryError::MissingPlacement { .. })
    ));
    assert_eq!(recovery.residencies().len(), 0);
}

#[test]
fn partial_placement_cleanup_keeps_plan_for_retry() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    let placement = recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    recovery.delete_placement_local(placement.id()).unwrap_or_else(|_| panic!("queue"));
    let mut session = session(FakeTerminalIo::default());
    session.io_mut_for_test().fail_write(crate::TerminalIoError::Failed);
    assert!(recovery.write_pending(&mut session).is_err());
    assert!(recovery.lookup_placement(placement.id()).is_ok());
    assert_eq!(recovery.write_pending(&mut session), Ok(2));
    assert!(matches!(
        recovery.lookup_placement(placement.id()),
        Err(KittyRecoveryError::MissingPlacement { .. })
    ));
}

#[test]
fn replacement_reconciles_intents_after_cleanup_and_fences_old_ack() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let old_image =
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    let old_placement = recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    let mut session = session(FakeTerminalIo::default());
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    let replacement = recovery
        .replace_resource(
            &mut session,
            GraphicsResourceInput::new(
                GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ),
        )
        .unwrap_or_else(|_| panic!("replacement"));
    assert_ne!(replacement, key);
    assert!(matches!(
        recovery.confirm_residency(&session, old_image),
        Err(KittyRecoveryError::NotTransmitted { .. })
    ));
    let written = recovery.write_pending(&mut session);
    assert_eq!(
        written,
        Ok(1),
        "written={written:?}, stats={:?}, visible={}",
        recovery.stats(),
        recovery.resources().visible_resources().count()
    );
    let current = recovery
        .lookup_placement(old_placement.id())
        .unwrap_or_else(|_| panic!("current placement"));
    assert_ne!(current.image_id(), old_image.image_id());
    assert_eq!(recovery.resources().bytes(replacement), Ok(&[5, 6, 7, 8][..]));
}

#[test]
fn release_reclaims_terminal_residency_after_bounded_cleanup() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    let mut session = session(FakeTerminalIo::default());
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    recovery.release_resource_local(key).unwrap_or_else(|_| panic!("release"));
    assert!(recovery.resources().lookup(key).is_err());
    assert_eq!(recovery.residencies().len(), 1);
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert_eq!(recovery.residencies().len(), 0);
}

#[test]
fn visibility_toggle_retires_transmission_and_reloads_on_show() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let mut session = session(FakeTerminalIo::default());
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    let sent =
        recovery.lookup_residency(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("residency"));
    recovery.set_visible_local(key, false).unwrap_or_else(|_| panic!("hide"));
    assert!(
        recovery
            .lookup_residency(key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("lost residency"))
            .is_lost()
    );
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert_eq!(recovery.residencies().len(), 0);
    recovery.set_visible_local(key, true).unwrap_or_else(|_| panic!("show"));
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    let current = recovery
        .lookup_residency(key, KittyFormat::Rgba)
        .unwrap_or_else(|_| panic!("current residency"));
    assert_ne!(current.image_id(), sent.image_id());
}

#[test]
fn reconnect_fences_old_placement_and_rebuilds_new_id() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let placement = recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    let old = placement.terminal();
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let current = recovery.lookup_placement(placement.id()).unwrap_or_else(|_| panic!("lookup"));
    assert_ne!(old.session_generation(), current.terminal().session_generation());
    assert_eq!(old.id(), current.terminal().id());
    assert!(matches!(recovery.placement_ledger().session_generation(), 1));
}

#[test]
fn backend_error_and_partial_upload_wait_for_reconnect() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let image =
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    recovery.mark_partial_upload_local(image).unwrap_or_else(|_| panic!("partial"));
    assert_eq!(recovery.state(), KittyRecoveryState::RecoveryPending);
    assert!(matches!(
        recovery.ensure_residency_local(key, KittyFormat::Rgba),
        Err(KittyRecoveryError::InvalidState { .. })
    ));
    recovery.mark_backend_error_local();
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reconnect"));
    assert_eq!(recovery.state(), KittyRecoveryState::Uploading);
}

#[test]
fn partial_terminal_write_is_retryable_only_after_reset() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(8, crate::TerminalIoError::Failed);
    let mut session = session_at(io, 1);
    assert!(recovery.write_next(&mut session).is_err());
    assert_eq!(recovery.state(), KittyRecoveryState::RecoveryPending);
    assert!(
        recovery
            .residencies()
            .lookup(crate::TerminalImageResidencyKey::new(key, KittyFormat::Rgba))
            .unwrap_or_else(|_| panic!("residency"))
            .is_lost()
    );
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reconnect"));
    assert_eq!(recovery.state(), KittyRecoveryState::Uploading);
}

#[test]
fn partial_non_final_transfer_fences_the_session() {
    let mut resources = GraphicsResourceLedger::new();
    let bytes = vec![3_u8; 2_000];
    let key = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            20,
            25,
            &bytes,
        ))
        .unwrap_or_else(|_| panic!("resource"));
    resources.set_visible(key, true).unwrap_or_else(|_| panic!("visible"));
    let limits = KittyRecoveryLimits::with_bounds(4, 4_000)
        .and_then(|limits| limits.with_transfer(TransferLimits::new(4, 2_000)))
        .unwrap_or_else(|_| panic!("limits"));
    let mut recovery =
        KittyRecovery::with_limits(resources, limits).unwrap_or_else(|_| panic!("recovery"));
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let mut io = FakeTerminalIo::default();
    io.fail_after_bytes(100, crate::TerminalIoError::Failed);
    let mut session = session_at(io, 1);
    let result = recovery.write_next(&mut session);
    assert!(result.is_err(), "result={result:?}, bytes={}", session.io().output().len());
    assert_eq!(session.write_frame(b"later"), Err(crate::SessionError::OutputFenced));
}

#[test]
fn action_bound_is_checked_before_transfer_framing() {
    let mut resources = GraphicsResourceLedger::new();
    let bytes = vec![3_u8; 2_000];
    let key = resources
        .insert(GraphicsResourceInput::new(
            GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            20,
            25,
            &bytes,
        ))
        .unwrap_or_else(|_| panic!("resource"));
    resources.set_visible(key, true).unwrap_or_else(|_| panic!("visible"));
    let limits = KittyRecoveryLimits::with_bounds(4, 4)
        .and_then(|limits| limits.with_transfer(TransferLimits::new(4, 2_000)))
        .unwrap_or_else(|_| panic!("limits"));
    let mut recovery =
        KittyRecovery::with_limits(resources, limits).unwrap_or_else(|_| panic!("recovery"));
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    let mut session = session_at(FakeTerminalIo::default(), 1);
    assert!(matches!(
        recovery.write_next(&mut session),
        Err(KittyRecoveryError::ActionLimitExceeded { .. })
    ));
    assert!(session.io().output().is_empty());
    assert_eq!(recovery.residencies().stats().unknown, 1);
}

#[test]
fn mismatched_route_witness_fails_before_upload_or_close() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let mut session = session(FakeTerminalIo::default());
    let witness = ProbeGeneration::new(0, "other-route").unwrap_or_else(|_| panic!("witness"));
    session.reconnect_probes(witness, 0).unwrap_or_else(|_| panic!("reconnect"));
    assert!(matches!(
        recovery.ensure_residency(&session, key, KittyFormat::Rgba),
        Err(KittyRecoveryError::SessionMismatch { .. })
    ));
    assert_eq!(recovery.residencies().len(), 0);
    assert!(matches!(
        recovery.close_with_session(&mut session),
        Err(KittyRecoveryError::SessionMismatch { .. })
    ));
    assert_ne!(recovery.state(), KittyRecoveryState::Closed);
}

#[test]
fn kitty_format_mismatch_is_rejected_before_residency_or_placement_mutation() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    assert!(matches!(
        recovery.ensure_residency_local(key, KittyFormat::Rgb),
        Err(KittyRecoveryError::FormatMismatch { .. })
    ));
    assert_eq!(recovery.residencies().len(), 0);
    assert!(matches!(
        recovery.create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgb,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        )),
        Err(KittyRecoveryError::FormatMismatch { .. })
    ));
    assert_eq!(recovery.residencies().len(), 0);
    assert!(
        recovery
            .lookup_placement(KittyRecoveryPlacementId::new(1).unwrap_or_else(|| panic!("id")))
            .is_err()
    );
}

#[test]
fn premature_ack_is_nonmutating_until_exact_frame_write() {
    let (resources, key) = resource(1, false);
    let mut recovery = KittyRecovery::new(resources);
    let image =
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    let session = session(FakeTerminalIo::default());
    assert!(matches!(
        recovery.confirm_residency(&session, image),
        Err(KittyRecoveryError::NotTransmitted { .. })
    ));
    assert!(
        recovery
            .residencies()
            .lookup(crate::TerminalImageResidencyKey::new(key, KittyFormat::Rgba))
            .unwrap_or_else(|_| panic!("residency"))
            .is_unknown()
    );
    let mut session = session;
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert!(recovery.confirm_residency(&session, image).is_ok());
}

#[test]
fn session_reconnect_derives_full_witness_before_rebuild() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let mut session = session(FakeTerminalIo::default());
    recovery.bind_session(&session).unwrap_or_else(|_| panic!("bind"));
    let generation =
        ProbeGeneration::new(1, "reconnected").unwrap_or_else(|_| panic!("generation"));
    session.reconnect_probes(generation, 0).unwrap_or_else(|_| panic!("reconnect"));
    recovery.reconnect_session(&session).unwrap_or_else(|_| panic!("recovery reconnect"));
    assert_eq!(recovery.generation().route(), "reconnected");
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert!(recovery.lookup_residency(key, KittyFormat::Rgba).is_ok());
}

#[test]
fn repeated_reconnect_after_success_is_idempotent() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let mut session = session(FakeTerminalIo::default());
    recovery.bind_session(&session).unwrap_or_else(|_| panic!("bind"));
    recovery
        .ensure_residency(&session, key, KittyFormat::Rgba)
        .unwrap_or_else(|_| panic!("residency"));
    assert_eq!(recovery.reconnect_session(&session), Ok(()));
    assert_eq!(recovery.write_pending(&mut session), Ok(1));
    assert_eq!(recovery.reconnect_session(&session), Ok(()));
    assert_eq!(recovery.session_generation(), session.probe_generation().session());
}

#[test]
fn replacement_action_bound_fails_before_resource_mutation() {
    let (resources, key) = resource(1, true);
    let limits = KittyRecoveryLimits::with_bounds(4, 1).unwrap_or_else(|_| panic!("limits"));
    let mut recovery =
        KittyRecovery::with_limits(resources, limits).unwrap_or_else(|_| panic!("recovery"));
    recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    let mut session = session(FakeTerminalIo::default());
    let result = recovery.replace_resource(
        &mut session,
        GraphicsResourceInput::new(
            GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            &[8, 9, 10, 11],
        ),
    );
    assert!(matches!(result, Err(KittyRecoveryError::ActionLimitExceeded { .. })));
    assert!(recovery.resources().lookup(key).is_ok());
}

#[test]
fn replacement_cleanup_failure_rolls_back_without_exposing_new_generation() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let placement = recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    let mut session = session(FakeTerminalIo::default());
    session.io_mut_for_test().fail_write(crate::TerminalIoError::Failed);
    let input = GraphicsResourceInput::new(
        GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
        GraphicsResourceKind::Media,
        GraphicsEncoding::RawRgba,
        1,
        1,
        &[8, 9, 10, 11],
    );
    assert!(recovery.replace_resource(&mut session, input).is_err());
    assert!(recovery.resources().lookup(key).is_ok());
    assert!(recovery.lookup_placement(placement.id()).is_ok());
    assert_eq!(recovery.residencies().len(), 1);
    let replacement = recovery
        .replace_resource(&mut session, input)
        .unwrap_or_else(|_| panic!("retry replacement"));
    assert_ne!(replacement, key);
    assert!(recovery.lookup_placement(placement.id()).is_ok());
}

#[test]
fn replacement_rejects_exhausted_placement_namespace_before_cleanup() {
    let (resources, key) = resource(1, true);
    let placement_limits = crate::TerminalPlacementLimits::with_bounds(4, 1, 1)
        .unwrap_or_else(|_| panic!("placement limits"));
    let mut recovery = KittyRecovery::with_ledger_limits(
        resources,
        crate::TerminalImageResidencyLimits::default(),
        placement_limits,
        KittyRecoveryLimits::default(),
    )
    .unwrap_or_else(|_| panic!("recovery"));
    let placement = recovery
        .create_placement_local(KittyRecoveryPlacementSpec::new(
            key,
            KittyFormat::Rgba,
            TerminalPlacementGeometry::new(0, 0, 1, 1),
        ))
        .unwrap_or_else(|_| panic!("placement"));
    let old_image = placement.image();
    let mut session = session(FakeTerminalIo::default());
    let input = GraphicsResourceInput::new(
        GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
        GraphicsResourceKind::Media,
        GraphicsEncoding::RawRgba,
        1,
        1,
        &[8, 9, 10, 11],
    );

    let first = recovery.replace_resource(&mut session, input);
    assert!(matches!(
        first,
        Err(KittyRecoveryError::Placement(TerminalPlacementError::IdExhausted))
    ));
    assert!(recovery.resources().lookup(key).is_ok());
    assert_eq!(recovery.lookup_placement(placement.id()), Ok(placement));
    assert_eq!(recovery.lookup_residency(key, KittyFormat::Rgba), Ok(old_image));
    assert!(session.io().output().is_empty());

    let retry = recovery.replace_resource(&mut session, input);
    assert!(matches!(
        retry,
        Err(KittyRecoveryError::Placement(TerminalPlacementError::IdExhausted))
    ));
    assert!(recovery.resources().lookup(key).is_ok());
    assert_eq!(recovery.lookup_placement(placement.id()), Ok(placement));
    assert_eq!(recovery.lookup_residency(key, KittyFormat::Rgba), Ok(old_image));
}

#[test]
fn close_preserves_resources_and_rejects_later_work() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    let bytes = recovery.resources().bytes(key).unwrap_or_else(|_| panic!("bytes")).to_vec();
    assert_eq!(recovery.abandon_local(), KittyRecoveryCloseOutcome::Closed);
    assert_eq!(recovery.resources().bytes(key), Ok(bytes.as_slice()));
    assert_eq!(recovery.abandon_local(), KittyRecoveryCloseOutcome::AlreadyClosed);
    assert!(matches!(recovery.reset_for_test(), Err(KittyRecoveryError::Closed)));
}

#[test]
fn reset_limit_is_bounded_and_generation_rollback_is_non_destructive() {
    let (resources, key) = resource(1, true);
    let limits = KittyRecoveryLimits::with_bounds(1, 4).unwrap_or_else(|_| panic!("limits"));
    let mut recovery = KittyRecovery::with_ledger_limits(
        resources,
        crate::TerminalImageResidencyLimits::new(4).unwrap_or_else(|_| panic!("images")),
        crate::TerminalPlacementLimits::new(4).unwrap_or_else(|_| panic!("placements")),
        limits,
    )
    .unwrap_or_else(|_| panic!("recovery"));
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    assert_eq!(
        recovery.reset_for_generation_local(
            ProbeGeneration::new(0, "0").unwrap_or_else(|_| panic!("generation")),
        ),
        Err(KittyRecoveryError::SessionGenerationRollback { current: 0, requested: 0 })
    );
    recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
    assert!(matches!(
        recovery.reset_for_test(),
        Err(KittyRecoveryError::ResetLimitExceeded { .. })
    ));
    assert_eq!(recovery.resources().len(), 1);
}

#[test]
fn close_with_session_emits_cleanup_before_fencing_tokens() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    let mut session = session_at(FakeTerminalIo::default(), 0);
    assert_eq!(recovery.close_with_session(&mut session), Ok(KittyRecoveryCloseOutcome::Closed));
    assert!(!session.io().output().is_empty());
    assert_eq!(session.size(), TerminalSize::new(80, 24));
}

#[test]
fn close_cleanup_failure_keeps_close_retryable() {
    let (resources, key) = resource(1, true);
    let mut recovery = KittyRecovery::new(resources);
    let mut session = session(FakeTerminalIo::default());
    recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
    session.io_mut_for_test().fail_write(crate::TerminalIoError::Failed);
    assert!(recovery.close_with_session(&mut session).is_err());
    assert_eq!(recovery.state(), KittyRecoveryState::Closing);
    assert_eq!(recovery.close_with_session(&mut session), Ok(KittyRecoveryCloseOutcome::Closed));
    assert_eq!(recovery.resources().len(), 1);
}
