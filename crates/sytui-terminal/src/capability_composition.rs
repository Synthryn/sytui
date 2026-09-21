//! Explicit evidence and retained data for terminal graphics composition.
//!
//! This module is a capability model, not a graphics protocol or renderer. A
//! media resource only says that media exists; composition, interaction, and
//! animation are separate features and are never inferred from an image being
//! displayed.

mod evidence;
mod merge;
mod model;
mod selection;
mod validation;

pub use evidence::{
    AnimationFrameCapabilityReason, KittyAnimationPhysicalCapture, KittyAnimationProfileIdentity,
    MAX_KITTY_ANIMATION_PROFILE_BYTES, sha256_hex,
};
pub use merge::{
    COMPOSITION_ANIMATION_FRAMES, COMPOSITION_INTERACTIVE_PLACEMENT,
    COMPOSITION_STATIC_COMPOSITION, COMPOSITION_STATIC_MEDIA, CompositionCapabilities,
    CompositionCapabilityError, CompositionFeature, CompositionTier,
};
pub use model::{Composition, CompositionModel};
pub use selection::KittyAnimationCapabilityContext;
pub use validation::{
    AnimationId, AnimationLoop, AnimationSpec, CompositionError, CompositionId,
    CompositionPlaceholder, CompositionPlacement, CompositionResult, CropRect, GraphicsOffset,
    GraphicsPlacement, GraphicsResource, GraphicsResourceId, GraphicsResourceKind,
    GraphicsResourceState, MAX_COMPOSITION_ANIMATION_FRAMES, MAX_COMPOSITION_PLACEHOLDER_BYTES,
    MAX_COMPOSITION_PLACEMENTS, MAX_COMPOSITION_RESOURCES, Offset, Placeholder, Placement,
    PlacementAnchor, PlacementCrop, PlacementId, PlacementOffset, PlacementSize,
    PlacementTextLayer, PlacementUpdate, RelativePlacement, ResourceId, ScrollAxis, ScrollBinding,
    TextLayer,
};

#[cfg(test)]
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, GraphicsCapabilityProfile, TerminalRouteCapabilities, TransferCapabilities,
    TransferMedia, TransferRoute,
};
#[cfg(test)]
use evidence::{
    KittyAnimationFrameCapture, KittyAnimationOperation, KittyAnimationOperationCapture,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn resource_id(value: u64) -> CompositionResult<GraphicsResourceId> {
        GraphicsResourceId::new(value)
    }

    fn placement_id(value: u64) -> CompositionResult<PlacementId> {
        PlacementId::new(value)
    }

    #[test]
    fn media_only_does_not_infer_composition_interaction_or_animation() {
        let capabilities = CompositionCapabilities::kitty_media_only(3);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert!(!capabilities.supports(CompositionFeature::InteractivePlacement));
        assert!(!capabilities.supports(CompositionFeature::AnimationFrames));
        assert!(capabilities.evidence(CompositionFeature::AnimationFrames).state.is_unknown());
    }

    #[test]
    fn projection_reuses_shared_evidence_without_inference() {
        let mut ledger = CapabilityLedger::new(3);
        let _ = ledger.observe(
            COMPOSITION_STATIC_MEDIA,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        let capabilities = CompositionCapabilities::from_ledger(&ledger);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert_eq!(capabilities.session_generation(), 3);
    }

    #[test]
    fn generic_animation_evidence_paths_never_authorize_the_feature() {
        let sources = [
            CapabilityEvidenceSource::Probe,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityEvidenceSource::Observation,
            CapabilityEvidenceSource::Capture,
            CapabilityEvidenceSource::TerminalName,
        ];
        for source in sources {
            let mut capabilities = CompositionCapabilities::unknown(3);
            let evidence = capabilities.record(
                CompositionFeature::AnimationFrames,
                CapabilityEvidence::Supported,
                source,
                CapabilityConfidence::Confirmed,
            );
            assert!(evidence.state.is_unknown());
            assert!(!capabilities.supports(CompositionFeature::AnimationFrames));
        }

        let mut capabilities = CompositionCapabilities::unknown(3);
        assert_eq!(
            capabilities.merge(
                CompositionFeature::AnimationFrames,
                CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Supported,
                    CapabilityEvidenceSource::ProbeReply,
                    CapabilityConfidence::Confirmed,
                    3,
                    1,
                ),
            ),
            Err(CompositionCapabilityError::AnimationRequiresTypedProof)
        );
        assert!(!capabilities.supports(CompositionFeature::AnimationFrames));

        let mut ledger = CapabilityLedger::new(3);
        let _ = ledger.observe(
            COMPOSITION_ANIMATION_FRAMES,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        assert!(
            !CompositionCapabilities::from_ledger(&ledger)
                .supports(CompositionFeature::AnimationFrames)
        );
    }

    #[test]
    fn physical_digest_uses_sha256() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    fn animation_generation(generation: u64, route: &str) -> crate::ProbeGeneration {
        crate::ProbeGeneration::new(generation, route).expect("bounded generation")
    }

    fn animation_profile_identity(
        identity: &str,
    ) -> Result<KittyAnimationProfileIdentity, AnimationFrameCapabilityReason> {
        KittyAnimationProfileIdentity::new(identity)
    }

    fn animation_operation(
        operation: KittyAnimationOperation,
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        capture_id: u64,
    ) -> Result<KittyAnimationOperationCapture, AnimationFrameCapabilityReason> {
        KittyAnimationOperationCapture::new(operation, generation, profile, capture_id, 257)
    }

    fn animation_context(
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        capture: Option<KittyAnimationPhysicalCapture>,
    ) -> KittyAnimationCapabilityContext {
        let session_generation = generation.session();
        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Observed,
            session_generation,
            1,
        );
        let mut route = TerminalRouteCapabilities::unavailable_for(session_generation);
        route.graphics.images = evidence;
        let transfer = TransferCapabilities::from_observations(
            crate::TransferRouteEvidence::new(TransferRoute::Local, evidence),
            &[crate::TransferCapabilityObservation::new(
                TransferMedia::Direct,
                CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Supported,
                    CapabilityEvidenceSource::ProbeReply,
                    CapabilityConfidence::Confirmed,
                    session_generation,
                    1,
                ),
                crate::TransferReplyExpectation::None,
                crate::TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        KittyAnimationCapabilityContext::new(
            generation,
            profile,
            GraphicsCapabilityProfile::partial(session_generation),
            route,
            transfer,
            capture,
        )
        .expect("complete animation context")
    }

    #[test]
    fn animation_decision_requires_typed_physical_proof_and_keeps_static_media() {
        let generation = 7;
        let composition = CompositionCapabilities::media_only(generation);
        let profile = animation_profile_identity("kitty-0.48.1-macos-arm64").expect("profile");
        let context =
            animation_context(animation_generation(generation, "kitty-reference"), profile, None);

        assert!(composition.supports(CompositionFeature::StaticMedia));
        assert_eq!(
            composition.animation_frame_decision(&context),
            Err(AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable)
        );
        assert!(composition.supports(CompositionFeature::StaticMedia));
        assert!(!composition.supports(CompositionFeature::AnimationFrames));
    }

    #[test]
    fn animation_capture_correlation_rejects_missing_tampered_cross_route_and_swapped_profile() {
        let generation = animation_generation(7, "kitty-reference");
        let profile = animation_profile_identity("kitty-0.48.1-macos-arm64").expect("profile");
        let load = animation_operation(
            KittyAnimationOperation::FrameLoad,
            generation.clone(),
            profile.clone(),
            1,
        )
        .expect("load");
        let compose = animation_operation(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            profile.clone(),
            1,
        )
        .expect("compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                None,
                Some(compose),
            ),
            Err(AnimationFrameCapabilityReason::MissingFrameLoad)
        );
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                None,
            ),
            Err(AnimationFrameCapabilityReason::MissingFrameCompose)
        );

        let cross_route = animation_operation(
            KittyAnimationOperation::FrameCompose,
            animation_generation(7, "other-route"),
            profile.clone(),
            1,
        )
        .expect("cross-route compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                Some(cross_route),
            ),
            Err(AnimationFrameCapabilityReason::GenerationMismatch)
        );

        let swapped_profile = animation_operation(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            animation_profile_identity("kitty-swapped").expect("swapped profile"),
            1,
        )
        .expect("swapped compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                Some(swapped_profile),
            ),
            Err(AnimationFrameCapabilityReason::ProfileMismatch)
        );

        let invalid_kind = animation_operation(
            KittyAnimationOperation::FrameLoad,
            generation.clone(),
            profile.clone(),
            1,
        )
        .expect("invalid compose kind");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                Some(invalid_kind),
            ),
            Err(AnimationFrameCapabilityReason::InvalidOperation)
        );

        let tampered = animation_operation(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            profile.clone(),
            2,
        )
        .expect("tampered compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation,
                profile,
                Some(load),
                Some(tampered),
            ),
            Err(AnimationFrameCapabilityReason::CaptureMismatch)
        );
    }

    #[test]
    fn placement_keeps_crop_alpha_signed_z_and_text_layer_independent() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let placement = CompositionPlacement::new(placement_id(1)?, resource)
            .with_position(PlacementOffset::new(-2, 3))
            .with_offset(PlacementOffset::new(4, -5))
            .with_crop(CropRect::new(1, 2, 3, 4))
            .with_alpha(127)
            .with_z_index(-9)
            .above_text();

        assert_eq!(placement.position, PlacementOffset::new(-2, 3));
        assert_eq!(placement.offset, PlacementOffset::new(4, -5));
        assert_eq!(placement.crop, Some(CropRect::new(1, 2, 3, 4)));
        assert_eq!(placement.alpha, 127);
        assert_eq!(placement.z_index, -9);
        assert_eq!(placement.text_layer, PlacementTextLayer::AboveText);
        Ok(())
    }

    #[test]
    fn model_supports_update_move_replacement_and_explicit_deletion() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let placement = placement_id(1)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());
        assert!(model.insert_placement(CompositionPlacement::new(placement, resource)).is_ok());
        assert!(model.move_placement(placement, PlacementOffset::new(7, -3)).is_ok());
        assert_eq!(
            model.placement(placement).map(|item| item.position),
            Some(PlacementOffset::new(7, -3))
        );

        let replacement = GraphicsResource::media(resource)
            .with_revision(2)
            .with_placeholder(CompositionPlaceholder::new("unavailable"));
        assert!(model.replace_resource(replacement).is_ok());
        assert_eq!(model.resource(resource).map(|item| item.revision), Some(2));
        assert!(model.delete_resource(resource).is_err());
        assert!(model.delete_placement(placement).is_ok());
        assert!(model.delete_resource(resource).is_ok());
        Ok(())
    }

    #[test]
    fn dangling_relative_anchor_is_rejected_and_anchor_delete_is_safe() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let anchor = placement_id(1)?;
        let child = placement_id(2)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());

        let dangling = CompositionPlacement::new(child, resource).with_relative(
            RelativePlacement::new(PlacementAnchor::Placement(anchor), PlacementOffset::default()),
        );
        assert_eq!(model.insert_placement(dangling), Err(CompositionError::MissingReference));

        assert!(model.insert_placement(CompositionPlacement::new(anchor, resource)).is_ok());
        let child = CompositionPlacement::new(child, resource).with_relative(
            RelativePlacement::new(PlacementAnchor::Placement(anchor), PlacementOffset::default()),
        );
        assert!(model.insert_placement(child).is_ok());
        assert_eq!(model.delete_placement(anchor), Err(CompositionError::AnchorInUse));
        assert!(model.placement(anchor).is_some());
        Ok(())
    }

    #[test]
    fn two_and_three_node_relative_cycles_are_rejected_without_mutation() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let first = placement_id(1)?;
        let second = placement_id(2)?;
        let third = placement_id(3)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());
        for id in [first, second, third] {
            assert!(model.insert_placement(CompositionPlacement::new(id, resource)).is_ok());
        }

        let first_to_second = PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(second),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert!(model.update_placement(first, first_to_second).is_ok());

        let replacement = CompositionPlacement::new(second, resource).with_relative(
            RelativePlacement::new(PlacementAnchor::Placement(first), PlacementOffset::default()),
        );
        assert_eq!(model.replace_placement(replacement), Err(CompositionError::RelativeCycle));
        assert_eq!(model.placement(second).and_then(|item| item.relative), None);

        let second_to_third = PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(third),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert!(model.update_placement(second, second_to_third).is_ok());
        let third_to_first = PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(first),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert_eq!(
            model.update_placement(third, third_to_first),
            Err(CompositionError::RelativeCycle)
        );
        assert_eq!(model.placement(third).and_then(|item| item.relative), None);
        Ok(())
    }

    #[test]
    fn valid_relative_dag_updates_and_replacements_remain_admitted() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let root = placement_id(1)?;
        let middle = placement_id(2)?;
        let leaf = placement_id(3)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());
        for id in [root, middle, leaf] {
            assert!(model.insert_placement(CompositionPlacement::new(id, resource)).is_ok());
        }

        let anchor_update = |anchor| PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(anchor),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert!(model.update_placement(middle, anchor_update(root)).is_ok());
        assert!(model.update_placement(leaf, anchor_update(middle)).is_ok());
        assert!(
            model
                .replace_placement(CompositionPlacement::new(leaf, resource).with_relative(
                    RelativePlacement::new(
                        PlacementAnchor::Placement(root),
                        PlacementOffset::new(2, -1),
                    )
                ),)
                .is_ok()
        );
        assert_eq!(
            model.placement(leaf).and_then(|item| item.relative),
            Some(RelativePlacement::new(
                PlacementAnchor::Placement(root),
                PlacementOffset::new(2, -1),
            ))
        );
        Ok(())
    }

    #[test]
    fn relative_placement_and_animation_are_explicit() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let anchor = placement_id(1)?;
        let child = placement_id(2)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::composition(resource)).is_ok());
        assert!(model.insert_placement(CompositionPlacement::new(anchor, resource)).is_ok());
        let animation = AnimationSpec::new(AnimationId::new(1)?, 2, 100, AnimationLoop::Repeat);
        let placement = CompositionPlacement::new(child, resource)
            .with_relative(RelativePlacement::new(
                PlacementAnchor::Placement(anchor),
                PlacementOffset::new(1, 2),
            ))
            .with_animation(animation)
            .with_interactive(true);
        assert!(model.insert_placement(placement).is_ok());
        assert!(model.placement(child).is_some_and(|item| item.animation == Some(animation)));
        Ok(())
    }
}
