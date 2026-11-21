#[cfg(test)]
mod tests {
    use super::*;
    use crate::{GraphicsResourceInput, GraphicsResourceKind, GraphicsResourceLedger};

    fn resource_ledger() -> GraphicsResourceLedger {
        GraphicsResourceLedger::new()
    }

    fn resource(ledger: &mut GraphicsResourceLedger, id: u64, bytes: &[u8]) -> GraphicsResourceKey {
        ledger
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(id).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                bytes,
            ))
            .expect("resource")
    }

    #[test]
    fn upload_reuses_one_id_and_tracks_exact_state_transitions() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();

        let unknown = ledger.upload(key, KittyFormat::Rgba).expect("upload");
        assert_eq!(unknown.image_id().get(), DEFAULT_TERMINAL_IMAGE_ID);
        assert_eq!(unknown.state(), TerminalImageResidencyState::Unknown);
        assert_eq!(ledger.upload(key, KittyFormat::Rgba), Ok(unknown));

        let confirmed = ledger.confirm(unknown).expect("confirm");
        assert_eq!(confirmed.state(), TerminalImageResidencyState::Confirmed);
        assert_eq!(ledger.confirm(unknown), Ok(confirmed));
        assert_eq!(ledger.stats().confirmed, 1);

        let lost = ledger.mark_lost(confirmed).expect("loss");
        assert_eq!(lost.state(), TerminalImageResidencyState::Lost);
        assert_eq!(ledger.mark_lost(confirmed), Ok(lost));
        assert!(matches!(
            ledger.confirm(lost),
            Err(TerminalImageResidencyError::InvalidTransition {
                from: TerminalImageResidencyState::Lost,
                to: TerminalImageResidencyState::Confirmed,
            })
        ));
    }

    #[test]
    fn one_resource_can_have_multiple_terminal_formats_without_payload_copy() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();

        let rgba = ledger.upload(key, KittyFormat::Rgba).expect("rgba");
        let rgb = ledger.upload(key, KittyFormat::Rgb).expect("rgb");
        assert_ne!(rgba.image_id(), rgb.image_id());
        assert_eq!(rgba.resource(), rgb.resource());
        assert_eq!(ledger.len(), 2);
        assert_eq!(resources.resident_bytes(), 4);
        assert_eq!(ledger.stats().residencies, 2);
    }

    #[test]
    fn newer_resource_generation_invalidates_old_id_before_confirmation() {
        let mut resources = resource_ledger();
        let old = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old_residency = ledger.upload(old, KittyFormat::Rgba).expect("old upload");

        let new = resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ))
            .expect("new resource");
        let new_residency = ledger.upload(new, KittyFormat::Rgba).expect("new upload");
        assert_ne!(old_residency.image_id(), new_residency.image_id());
        assert!(matches!(
            ledger.confirm(old_residency),
            Err(TerminalImageResidencyError::StaleGeneration { .. })
        ));
        assert_eq!(
            ledger.confirm(new_residency).expect("new confirm").state(),
            TerminalImageResidencyState::Confirmed
        );
    }

    #[test]
    fn reset_fences_old_session_tokens_and_restarts_ids() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old = ledger.upload(key, KittyFormat::Rgba).expect("old upload");
        ledger.confirm(old).expect("old confirm");
        ledger.reset();
        let current = ledger.upload(key, KittyFormat::Rgba).expect("current upload");
        assert_eq!(current.image_id().get(), DEFAULT_TERMINAL_IMAGE_ID);
        assert_ne!(current.session_generation(), old.session_generation());
        assert!(matches!(
            ledger.confirm(old),
            Err(TerminalImageResidencyError::StaleSession { .. })
        ));
        assert_eq!(
            ledger.confirm(current).expect("current confirm").state(),
            TerminalImageResidencyState::Confirmed
        );
    }

    #[test]
    fn id_based_transitions_require_the_original_session_generation() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old = ledger.upload(key, KittyFormat::Rgba).expect("old upload");
        ledger.reset();
        let current = ledger.upload(key, KittyFormat::Rgba).expect("current upload");
        assert_eq!(old.image_id(), current.image_id());

        assert!(matches!(
            ledger.confirm_id(current.key(), current.image_id(), old.session_generation()),
            Err(TerminalImageResidencyError::StaleSession { .. })
        ));
        assert!(matches!(
            ledger.mark_lost_id(current.key(), current.image_id(), old.session_generation()),
            Err(TerminalImageResidencyError::StaleSession { .. })
        ));
        assert_eq!(
            ledger
                .confirm_id(current.key(), current.image_id(), current.session_generation())
                .expect("current confirmation")
                .state(),
            TerminalImageResidencyState::Confirmed
        );
    }

    #[test]
    fn remove_reclaims_lost_residency_without_accepting_stale_token() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let image = ledger.upload(key, KittyFormat::Rgba).expect("image");
        assert!(matches!(
            ledger.remove(image),
            Err(TerminalImageResidencyError::InvalidTransition { .. })
        ));
        let lost = ledger.mark_lost(image).expect("lost");
        ledger.remove(lost).expect("remove");
        assert!(ledger.is_empty());
        assert!(matches!(ledger.mark_lost(lost), Err(TerminalImageResidencyError::Missing { .. })));
    }

    #[test]
    fn removing_new_generation_keeps_resource_generation_high_water() {
        let mut resources = resource_ledger();
        let old = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old_image = ledger.upload(old, KittyFormat::Rgba).expect("old image");
        let old_lost = ledger.mark_lost(old_image).expect("old lost");
        ledger.remove(old_lost).expect("old remove");
        let new = resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ))
            .expect("replacement");
        let new_image = ledger.upload(new, KittyFormat::Rgba).expect("new image");
        let new_lost = ledger.mark_lost(new_image).expect("new lost");
        ledger.remove(new_lost).expect("new remove");
        assert!(matches!(
            ledger.upload(old, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::StaleGeneration { .. })
        ));
    }

    #[test]
    fn reset_for_rejects_generation_reuse_and_rollback_without_clearing() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let current = ledger.upload(key, KittyFormat::Rgba).expect("upload");

        assert_eq!(
            ledger.reset_for(0),
            Err(TerminalImageResidencyError::SessionGenerationRollback {
                current: 0,
                requested: 0,
            })
        );
        assert_eq!(ledger.lookup(current.key()), Ok(current));
        ledger.reset_for(2).expect("advance generation");
        assert_eq!(ledger.session_generation(), 2);
        assert_eq!(
            ledger.reset_for(1),
            Err(TerminalImageResidencyError::SessionGenerationRollback {
                current: 2,
                requested: 1,
            })
        );
        assert_eq!(ledger.session_generation(), 2);
    }

    #[test]
    fn bounds_are_checked_before_residency_or_id_allocation() {
        let limits = TerminalImageResidencyLimits::with_bounds(1, 1, 2).expect("limits");
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let mut resources = resource_ledger();
        let first_key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let second_key = resource(&mut resources, 2, &[5, 6, 7, 8]);
        let first = ledger.upload(first_key, KittyFormat::Rgba).expect("first");
        assert_eq!(
            ledger.upload(second_key, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::ResidencyLimitExceeded { actual: 2, maximum: 1 })
        );
        assert_eq!(ledger.lookup(first.key()), Ok(first));
    }

    #[test]
    fn id_exhaustion_is_explicit_and_does_not_alias() {
        let limits = TerminalImageResidencyLimits::with_bounds(3, 1, 2).expect("limits");
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let mut resources = resource_ledger();
        let first_key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let second_key = resource(&mut resources, 2, &[5, 6, 7, 8]);
        let third_key = resource(&mut resources, 3, &[9, 10, 11, 12]);
        let first = ledger.upload(first_key, KittyFormat::Rgba).expect("first");
        let second = ledger.upload(second_key, KittyFormat::Rgba).expect("second");
        assert_ne!(first.image_id(), second.image_id());
        assert_eq!(
            ledger.upload(third_key, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::IdExhausted)
        );
        assert_eq!(ledger.len(), 2);
    }

    #[test]
    fn process_probe_id_is_not_reused_by_runtime_images_across_reset() {
        let route = crate::TransferRouteEvidence::new(
            crate::TransferRoute::Unknown,
            crate::CapabilityEvidenceRecord::unknown(0),
        );
        let mut probe = crate::KittyGraphicsProbe::with_process_unique_id_and_encoding(
            route,
            GraphicsEncoding::RawRgb,
        )
        .expect("process probe");
        probe.start(crate::ProbeGeneration::default()).expect("start probe");
        let probe_id = probe.id().get();
        assert!(probe_id < u32::MAX, "test requires a following wire id");

        let limits =
            TerminalImageResidencyLimits::with_bounds(1, probe_id, u32::MAX).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");

        let image = ledger.upload(key, KittyFormat::Rgba).expect("skip probe id");
        assert!(image.image_id().get() > probe_id);
        ledger.reset();
        let replacement = ledger.upload(key, KittyFormat::Rgba).expect("reserve safe image id");
        assert_ne!(replacement.session_generation(), image.session_generation());
        assert_ne!(replacement.image_id().get(), probe_id);
    }

    #[test]
    fn repeated_upload_delete_reset_releases_image_reservations() {
        let limits = TerminalImageResidencyLimits::with_bounds(1, 1, 1).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);

        for session in 0..512_u64 {
            let mut ledger = TerminalImageResidencyLedger::with_limits_for_session(limits, session)
                .expect("ledger");
            let image = ledger.upload(key, KittyFormat::Rgba).expect("upload");
            assert_eq!(image.image_id().get(), 1);
            let lost = ledger.mark_lost(image).expect("mark lost");
            ledger.remove(lost).expect("remove");
            ledger.reset();
        }
    }

    #[test]
    fn active_probe_reservation_survives_bounded_probe_history() {
        let route = crate::TransferRouteEvidence::new(
            crate::TransferRoute::Unknown,
            crate::CapabilityEvidenceRecord::unknown(0),
        );
        let mut probe = crate::KittyGraphicsProbe::with_process_unique_id_and_encoding(
            route,
            GraphicsEncoding::RawRgb,
        )
        .expect("process probe");
        let probe_id = probe.id().get();
        probe.start(crate::ProbeGeneration::default()).expect("start probe");
        for _ in 0..256 {
            crate::KittyGraphicsProbe::with_process_unique_id_and_encoding(
                route,
                GraphicsEncoding::RawRgb,
            )
            .expect("history probe");
        }

        let limits =
            TerminalImageResidencyLimits::with_bounds(1, probe_id, probe_id).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        assert_eq!(
            ledger.upload(key, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::IdExhausted)
        );
    }

    #[test]
    fn remove_clone_and_drop_release_runtime_image_reservations() {
        let image_id = u32::MAX - 7;
        let limits =
            TerminalImageResidencyLimits::with_bounds(1, image_id, image_id).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let image = ledger.upload(key, KittyFormat::Rgba).expect("upload");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.image_id()), 1);

        let mut clone = ledger.clone();
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.image_id()), 2);
        let clone_lost = clone.mark_lost(image).expect("clone loss");
        clone.remove(clone_lost).expect("clone remove");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.image_id()), 1);
        drop(clone);

        let lost = ledger.mark_lost(image).expect("loss");
        ledger.remove(lost).expect("remove");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.image_id()), 0);

        let mut dropped = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let replacement = dropped.upload(key, KittyFormat::Rgba).expect("replacement");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(replacement.image_id()), 1);
        drop(dropped);
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(replacement.image_id()), 0);
    }

    #[test]
    fn adopting_moves_a_confirmed_image_to_a_new_resource_under_its_id() {
        let mut resources = resource_ledger();
        let old = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let new = resource(&mut resources, 2, &[5, 6, 7, 8]);
        let image_id = u32::MAX - 11;
        let limits =
            TerminalImageResidencyLimits::with_bounds(1, image_id, image_id).expect("limits");
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let unknown = ledger.upload(old, KittyFormat::Rgba).expect("upload");
        assert!(matches!(
            ledger.adopt(unknown, new),
            Err(TerminalImageResidencyError::InvalidTransition { .. })
        ));
        let confirmed = ledger.confirm(unknown).expect("confirm");

        let adopted = ledger.adopt(confirmed, new).expect("adopt");
        assert_eq!(adopted.image_id(), confirmed.image_id());
        assert_eq!(adopted.resource(), new);
        assert!(adopted.is_confirmed());
        assert_eq!(ledger.len(), 1);
        assert!(!ledger.contains(confirmed.key()));
        assert_eq!(ledger.lookup_id(confirmed.image_id()), Ok(adopted));
        assert_eq!(ledger.adopt(confirmed, new), Err(TerminalImageResidencyError::Missing { key: confirmed.key() }));
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(adopted.image_id()), 1);

        let lost = ledger.mark_lost(adopted).expect("loss");
        ledger.remove(lost).expect("remove");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(adopted.image_id()), 0);
    }
}
