use super::*;
use crate::GraphicsFrameResource;

const CONTENT_HASH_VECTORS: &[(&[u8], [u8; GRAPHICS_RESOURCE_DIGEST_BYTES])] = &[
    (
        b"",
        [
            0x25, 0x23, 0x22, 0x84, 0xe4, 0x9c, 0xf2, 0xcb, 0xe4, 0x9c, 0xf2, 0xcb, 0x25, 0x23,
            0x22, 0x84, 0x87, 0xca, 0xeb, 0x85, 0xb1, 0x79, 0x37, 0x9e, 0x93, 0xfd, 0x59, 0x66,
            0xb8, 0xfe, 0xe8, 0xd6,
        ],
    ),
    (
        b"abc",
        [
            0x4b, 0x57, 0x41, 0x05, 0x19, 0xa2, 0x1f, 0xe7, 0xac, 0x51, 0x42, 0x41, 0xf7, 0x84,
            0xab, 0x7b, 0x69, 0x38, 0xf9, 0x14, 0x64, 0x4c, 0xf3, 0xba, 0xed, 0x96, 0xc7, 0x95,
            0xe5, 0x3a, 0x86, 0xe6,
        ],
    ),
    (
        &[1, 2, 3, 4],
        [
            0x5d, 0x78, 0x65, 0x51, 0x77, 0x5e, 0x7a, 0xbe, 0x18, 0x5c, 0x33, 0x0f, 0x46, 0xfb,
            0xbf, 0xa4, 0xd7, 0xd0, 0x3e, 0xeb, 0xef, 0xd7, 0x8b, 0xba, 0x0b, 0x7d, 0xa2, 0x90,
            0xfc, 0x59, 0x10, 0x6a,
        ],
    ),
];

#[test]
fn content_hash_vectors_are_stable() {
    for (bytes, expected) in CONTENT_HASH_VECTORS {
        assert_eq!(GraphicsResourceContentHash::from_bytes(bytes).as_bytes(), *expected);
    }
}

fn reconcile(
    manager: &mut GraphicsEvictionManager,
    plan: &GraphicsFramePlan,
) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
    let result = manager.prepare_reconcile(plan)?;
    let token = result.token();
    for deletion in result.terminal_deletions() {
        manager.acknowledge_terminal_deletion(token, deletion.id())?;
    }
    for reclaim in result.resource_reclaims() {
        manager.acknowledge_resource_reclaim(token, reclaim.resource())?;
    }
    manager.commit_reconcile()
}

fn reconcile_at(
    manager: &mut GraphicsEvictionManager,
    epoch: u64,
    plan: &GraphicsFramePlan,
) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
    let result = manager.prepare_reconcile_at(epoch, plan)?;
    let token = result.token();
    for deletion in result.terminal_deletions() {
        manager.acknowledge_terminal_deletion(token, deletion.id())?;
    }
    for reclaim in result.resource_reclaims() {
        manager.acknowledge_resource_reclaim(token, reclaim.resource())?;
    }
    manager.commit_reconcile()
}

fn resource(id: u64, byte: u8) -> GraphicsFrameResource {
    let identity = PaintResourceRef::image(id, 1).expect("resource identity");
    GraphicsFrameResource::new(identity, 1, 1, [byte; 4]).expect("resource")
}

fn plan(
    resources: &[GraphicsFrameResource],
    placements: &[GraphicsFramePlacement],
) -> GraphicsFramePlan {
    let mut plan = GraphicsFramePlan::empty_with_budget(
        GraphicsBudget::with_bounds(32, 64, 4, 4, 16, 8, 8, 8, 1).expect("budget"),
    )
    .expect("plan");
    for resource in resources {
        plan.push_resource(resource.clone()).expect("resource admission");
    }
    for placement in placements {
        plan.push_placement(*placement).expect("placement admission");
    }
    plan.set_damage([crate::PaintRect::new(0, 0, 1, 1)]).expect("damage");
    plan.validate().expect("valid plan");
    plan
}

fn visible(id: u64, resource: PaintResourceRef) -> GraphicsFramePlacement {
    GraphicsFramePlacement::new(id, resource, crate::PaintRect::new(0, 0, 1, 1))
}

#[test]
fn grace_keeps_hidden_resources_warm_then_reclaims_oldest_first() {
    let one = resource(1, 1);
    let two = resource(2, 2);
    let three = resource(3, 3);
    let budget = GraphicsBudget::with_bounds(12, 64, 4, 4, 16, 3, 8, 3, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(2).expect("policy"),
    )
    .expect("manager");
    reconcile(&mut manager, &plan(&[one.clone(), two.clone()], &[])).expect("warm resources");
    let first = reconcile(&mut manager, &plan(&[two.clone(), three.clone()], &[])).expect("grace");
    assert!(first.resource_reclaims().is_empty());
    assert_eq!(manager.stats().resources, 3);
    let second = reconcile(&mut manager, &plan(&[two, three], &[])).expect("expiry");
    assert_eq!(
        second.resource_reclaims().iter().map(|reclaim| reclaim.resource()).collect::<Vec<_>>(),
        vec![one.resource()]
    );
}

#[test]
fn hard_pressure_evicts_hidden_content_before_grace_expires() {
    let first = resource(1, 1);
    let second = resource(2, 2);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(MAX_GRAPHICS_EVICTION_GRACE_FRAMES).expect("policy"),
    )
    .expect("manager");
    reconcile(&mut manager, &plan(std::slice::from_ref(&first), &[])).expect("initial");
    let pressure =
        reconcile(&mut manager, &plan(std::slice::from_ref(&second), &[])).expect("pressure");
    assert_eq!(
        pressure.resource_reclaims().iter().map(|reclaim| reclaim.resource()).collect::<Vec<_>>(),
        vec![first.resource()]
    );
    assert!(manager.resources().all(|entry| entry.resource() != first.resource()));
}

#[test]
fn same_identity_shape_and_size_with_changed_payload_is_rejected() {
    let first = resource(1, 1);
    let changed = resource(1, 2);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
    reconcile(&mut manager, &plan(std::slice::from_ref(&first), &[])).expect("initial");
    let error = manager
        .prepare_reconcile(&plan(std::slice::from_ref(&changed), &[]))
        .expect_err("changed payload");
    assert_eq!(error.kind(), GraphicsEvictionErrorKind::IdentityCollision);
    assert_eq!(manager.resources().count(), 1);
    assert_eq!(
        manager.resources().next().expect("resource").content_hash(),
        GraphicsResourceContentHash::from_bytes(first.rgba())
    );
}

#[test]
fn visible_and_referenced_resources_are_never_evicted() {
    let visible_resource = resource(1, 1);
    let referenced_resource = resource(2, 2);
    let incoming = resource(3, 3);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(0).expect("policy"),
    )
    .expect("manager");
    reconcile(
        &mut manager,
        &plan(
            &[visible_resource.clone(), referenced_resource.clone()],
            &[visible(1, visible_resource.resource()), visible(2, referenced_resource.resource())],
        ),
    )
    .expect("initial");
    manager.retain(referenced_resource.resource()).expect("reference");
    let pressure = reconcile(
        &mut manager,
        &plan(
            &[visible_resource.clone(), referenced_resource.clone(), incoming],
            &[visible(1, visible_resource.resource())],
        ),
    )
    .expect("hard pressure evicts only unprotected content");
    assert_eq!(
        pressure.resource_reclaims().iter().map(|reclaim| reclaim.resource()).collect::<Vec<_>>(),
        vec![PaintResourceRef::image(3, 1).expect("resource")]
    );
    assert!(manager.resources().any(|entry| entry.resource() == visible_resource.resource()));
    assert!(manager.resources().any(|entry| entry.resource() == referenced_resource.resource()));
}

#[test]
fn terminal_deletion_is_separate_from_resource_reclamation() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(1).expect("policy"),
    )
    .expect("manager");
    reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]))
        .expect("visible");
    let hidden = reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[])).expect("hidden");
    assert_eq!(
        hidden.terminal_deletions().iter().map(|delete| delete.id()).collect::<Vec<_>>(),
        vec![7]
    );
    assert!(hidden.resource_reclaims().is_empty());
    let reclaimed = reconcile(&mut manager, &plan(&[], &[])).expect("reclaim");
    assert!(reclaimed.terminal_deletions().is_empty());
    assert_eq!(reclaimed.resource_reclaims().len(), 1);
}

#[test]
fn cleanup_prepare_commit_keeps_state_until_independent_acks_arrive() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(0).expect("policy"),
    )
    .expect("manager");
    reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]))
        .expect("visible");

    let hidden = plan(std::slice::from_ref(&image), &[]);
    let prepared = manager.prepare_reconcile(&hidden).expect("prepare");
    assert_eq!(manager.stats().placements, 1);
    assert_eq!(manager.stats().resources, 1);
    assert!(
        prepared.terminal_deletions().iter().all(|deletion| deletion.token() == prepared.token())
    );
    assert!(prepared.resource_reclaims().iter().all(|reclaim| reclaim.token() == prepared.token()));
    assert_eq!(manager.prepare_reconcile(&hidden).expect("replay prepare"), prepared);

    manager
        .acknowledge_resource_reclaim(prepared.token(), image.resource())
        .expect("resource acknowledgement");
    let error = manager.commit_reconcile().expect_err("terminal acknowledgement");
    assert_eq!(error.kind(), GraphicsEvictionErrorKind::UnacknowledgedCleanup);
    assert_eq!(manager.stats().placements, 1);
    manager.acknowledge_terminal_deletion(prepared.token(), 7).expect("terminal retry");
    manager.commit_reconcile().expect("commit");
    assert_eq!(manager.stats().placements, 0);
    assert_eq!(manager.stats().resources, 0);

    assert_eq!(manager.prepare_reconcile_at(2, &hidden).expect("exact replay"), prepared);
    let conflict =
        plan(std::slice::from_ref(&image), &[visible(7, image.resource()).with_source_order(1)]);
    assert_eq!(
        manager.prepare_reconcile_at(2, &conflict).expect_err("conflicting epoch").kind(),
        GraphicsEvictionErrorKind::ConflictingEpoch
    );
}

#[test]
fn stale_cleanup_token_cannot_delete_a_reused_placement() {
    let first = resource(1, 1);
    let second = resource(2, 2);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(0).expect("policy"),
    )
    .expect("manager");
    let initial = plan(std::slice::from_ref(&first), &[visible(7, first.resource())]);
    let initial_result = manager.prepare_reconcile(&initial).expect("initial prepare");
    manager.commit_reconcile().expect("initial commit");

    let hidden =
        manager.prepare_reconcile(&plan(std::slice::from_ref(&first), &[])).expect("hidden");
    for deletion in hidden.terminal_deletions() {
        manager.acknowledge_terminal_deletion(hidden.token(), deletion.id()).expect("delete");
    }
    for reclaim in hidden.resource_reclaims() {
        manager.acknowledge_resource_reclaim(hidden.token(), reclaim.resource()).expect("reclaim");
    }
    manager.commit_reconcile().expect("hidden commit");

    let replacement = plan(std::slice::from_ref(&second), &[visible(7, second.resource())]);
    let replacement_result = manager.prepare_reconcile(&replacement).expect("replacement");
    assert_ne!(replacement_result.token(), initial_result.token());
    assert_eq!(
        manager
            .acknowledge_terminal_deletion(hidden.token(), 7)
            .expect_err("late acknowledgement")
            .kind(),
        GraphicsEvictionErrorKind::StaleCleanupToken
    );
    manager.commit_reconcile().expect("replacement commit");
    assert_eq!(manager.placements().next().expect("replacement").resource(), second.resource());
    assert_eq!(
        manager
            .acknowledge_terminal_deletion(hidden.token(), 7)
            .expect_err("late acknowledgement after commit")
            .kind(),
        GraphicsEvictionErrorKind::StaleCleanupToken
    );
}

#[test]
fn discard_after_partial_ack_keeps_cleanup_retryable() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(0).expect("policy"),
    )
    .expect("manager");
    reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]))
        .expect("visible");
    let prepared =
        manager.prepare_reconcile(&plan(std::slice::from_ref(&image), &[])).expect("prepare");
    manager.acknowledge_resource_reclaim(prepared.token(), image.resource()).expect("resource ack");
    assert_eq!(
        manager.discard_reconcile().expect_err("partial discard").kind(),
        GraphicsEvictionErrorKind::DiscardAfterAcknowledgement
    );
    assert!(manager.pending_result().is_some());
    manager.acknowledge_terminal_deletion(prepared.token(), 7).expect("terminal retry");
    manager.commit_reconcile().expect("commit retry");
    assert_eq!(manager.stats().resources, 0);
}

#[test]
fn planless_noop_pressure_preserves_replay_record() {
    let image = resource(1, 1);
    let second = resource(2, 2);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
    let initial = plan(std::slice::from_ref(&image), &[visible(7, image.resource())]);
    let initial_result = reconcile(&mut manager, &initial).expect("initial");

    let pressure = manager.prepare_eviction().expect("noop pressure");
    assert!(pressure.is_empty());
    manager.commit_reconcile().expect("noop commit");
    assert_eq!(manager.prepare_reconcile_at(1, &initial).expect("replay"), initial_result);

    let changed = plan(&[image.clone(), second.clone()], &[visible(7, image.resource())]);
    let changed_result = manager.prepare_reconcile_at(2, &changed).expect("pressure change");
    assert_eq!(changed_result.resource_reclaims().len(), 1);
    manager
        .acknowledge_resource_reclaim(changed_result.token(), second.resource())
        .expect("pressure reclaim");
    manager.commit_reconcile().expect("pressure commit");
    assert_eq!(manager.prepare_reconcile_at(2, &changed).expect("changed replay"), changed_result);
}

#[test]
fn explicit_epoch_makes_reconciliation_order_reproducible() {
    let first = resource(1, 1);
    let second = resource(2, 2);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let policy = GraphicsEvictionPolicy::new(0).expect("policy");
    let mut left = GraphicsEvictionManager::with_policy(budget, policy).expect("manager");
    let mut right = GraphicsEvictionManager::with_policy(budget, policy).expect("manager");
    let initial = plan(&[first], &[]);
    let pressure = plan(&[second], &[]);
    reconcile_at(&mut left, 4, &initial).expect("initial");
    reconcile_at(&mut right, 4, &initial).expect("initial");
    assert_eq!(
        reconcile_at(&mut left, 5, &pressure).expect("pressure"),
        reconcile_at(&mut right, 5, &pressure).expect("pressure")
    );
}

#[test]
fn lifecycle_overflow_is_rejected_without_mutation() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
    manager.epoch = u64::MAX;
    let error =
        manager.prepare_reconcile(&plan(std::slice::from_ref(&image), &[])).expect_err("overflow");
    assert_eq!(error.kind(), GraphicsEvictionErrorKind::EpochOverflow);
    assert!(manager.resources.is_empty());
    assert!(manager.pending.is_none());
}

#[test]
fn cleanup_generation_rejects_zero_and_exhausts_after_u64_max() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
    manager.next_cleanup_generation = 0;
    let error = manager
        .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
        .expect_err("generation");
    assert_eq!(error.kind(), GraphicsEvictionErrorKind::CleanupGenerationExhausted);
    assert_eq!(manager.epoch, 0);
    assert!(GraphicsCleanupToken::new(0).is_err());
    assert!(GraphicsCleanupToken::new(u64::MAX).is_ok());

    manager.next_cleanup_generation = u64::MAX;
    let result = manager
        .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
        .expect("maximum generation");
    assert_eq!(result.token().generation(), u64::MAX);
    manager.commit_reconcile().expect("maximum generation commit");
    let error = manager
        .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
        .expect_err("exhausted generation");
    assert_eq!(error.kind(), GraphicsEvictionErrorKind::CleanupGenerationExhausted);
}

#[test]
fn cleanup_generation_survives_old_limit_and_rejects_stale_tokens() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(0).expect("policy"),
    )
    .expect("manager");
    manager.next_cleanup_generation = 1_000_001;

    let initial = manager
        .prepare_reconcile(&plan(std::slice::from_ref(&image), &[visible(7, image.resource())]))
        .expect("post-limit reconcile");
    assert_eq!(initial.token().generation(), 1_000_001);
    manager.commit_reconcile().expect("initial commit");

    let hidden = manager
        .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
        .expect("second reconcile");
    assert_eq!(hidden.token().generation(), 1_000_002);
    assert_eq!(
        manager
            .acknowledge_terminal_deletion(initial.token(), 7)
            .expect_err("stale acknowledgement"),
        GraphicsEvictionError::StaleCleanupToken {
            expected: Some(hidden.token()),
            actual: initial.token(),
        }
    );
    manager.acknowledge_terminal_deletion(hidden.token(), 7).expect("deletion");
    for reclaim in hidden.resource_reclaims() {
        manager.acknowledge_resource_reclaim(hidden.token(), reclaim.resource()).expect("reclaim");
    }
    manager.commit_reconcile().expect("hidden commit");

    let pressure = manager.prepare_eviction().expect("post-limit eviction");
    assert_eq!(pressure.token().generation(), 1_000_003);
    manager.commit_reconcile().expect("pressure commit");

    let mut surface_manager = GraphicsEvictionManager::new(budget).expect("manager");
    surface_manager.next_cleanup_generation = 1_000_001;
    let initial = reconcile(
        &mut surface_manager,
        &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]),
    )
    .expect("surface setup");
    assert_eq!(initial.token().generation(), 1_000_001);
    let cleanup = surface_manager
        .prepare_surface_cleanup(1, image.resource(), 7)
        .expect("post-limit surface cleanup");
    assert_eq!(cleanup.token().generation(), 1_000_002);
    surface_manager.acknowledge_terminal_deletion(cleanup.token(), 7).expect("surface deletion");
    surface_manager
        .acknowledge_resource_reclaim(cleanup.token(), image.resource())
        .expect("surface reclaim");
    surface_manager.commit_reconcile().expect("surface commit");
}

#[test]
fn reference_overflow_is_rejected_without_mutation() {
    let image = resource(1, 1);
    let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
    reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[])).expect("initial");
    manager.resources.get_mut(&image.resource()).expect("resource").references = usize::MAX;
    let error = manager.retain(image.resource()).expect_err("overflow");
    assert_eq!(error.kind(), GraphicsEvictionErrorKind::ReferenceOverflow);
    assert_eq!(manager.resources.get(&image.resource()).expect("resource").references, usize::MAX);
}

#[test]
fn virtualized_scroll_reaches_a_bounded_residency_plateau() {
    let budget = GraphicsBudget::with_bounds(32, 64, 4, 4, 16, 8, 8, 8, 1).expect("budget");
    let mut manager = GraphicsEvictionManager::with_policy(
        budget,
        GraphicsEvictionPolicy::new(2).expect("policy"),
    )
    .expect("manager");
    let resources = (0_u64..128)
        .map(|id| resource(id + 1, u8::try_from(id).unwrap_or(u8::MAX)))
        .collect::<Vec<_>>();
    for offset in 0..100 {
        let visible_resources = &resources[offset..offset + 4];
        let placements = visible_resources
            .iter()
            .enumerate()
            .map(|(index, resource)| visible(index as u64 + 1, resource.resource()))
            .collect::<Vec<_>>();
        reconcile(&mut manager, &plan(visible_resources, &placements)).expect("scroll");
        assert!(manager.stats().resources <= 6);
        assert_eq!(manager.stats().placements, 4);
    }
}
