use super::*;

const fn capability(tier: StyleCapabilityTier, generation: u64) -> StyleCapabilityEvidence {
    StyleCapabilityEvidence::new(tier, generation)
        .with_color_depth(StyleColorDepth::TrueColor)
        .with_mouse(true)
        .with_pixel_geometry(true)
        .with_synchronized_output(true)
}

fn environment(
    tier: StyleCapabilityTier,
    route: StyleRouteKind,
    reduced: bool,
) -> StyleEnvironment {
    let generation = 7;
    StyleEnvironment::for_generation(
        generation,
        capability(tier, generation),
        StyleRouteEvidence::new(route, generation),
        StyleMotionEvidence::new(
            if reduced { StyleMotionPreference::Reduced } else { StyleMotionPreference::Standard },
            generation,
        ),
    )
}

#[test]
fn capability_truth_table_uses_tiers_and_feature_evidence() {
    let cell = environment(StyleCapabilityTier::Cell, StyleRouteKind::Local, false);
    assert!(cell.evaluate("cell").is_active());
    assert!(!cell.evaluate("media").is_active());
    assert_eq!(
        cell.evaluate("media").reason(),
        Some(StyleVariantReasonCode::Capability(StyleCapabilityReasonCode::TierUnavailable))
    );

    let rich = environment(StyleCapabilityTier::InteractiveGraphics, StyleRouteKind::Local, false);
    assert!(rich.evaluate("media").is_active());
    assert!(rich.evaluate("interactive-graphics").is_active());
    assert!(rich.evaluate("truecolor").is_active());
}

#[test]
fn route_variants_use_reason_categories_not_identity() {
    let ssh = environment(StyleCapabilityTier::Cell, StyleRouteKind::Ssh, false);
    assert!(ssh.evaluate("remote").is_active());
    assert!(ssh.evaluate("ssh").is_active());
    assert!(!ssh.evaluate("tmux").is_active());
    assert_eq!(
        ssh.evaluate("tmux").reason(),
        Some(StyleVariantReasonCode::Route(StyleRouteReasonCode::Mismatch))
    );
}

#[test]
fn unknown_and_stale_evidence_stay_inactive() {
    let unknown = StyleEnvironment::unknown(3);
    assert!(!unknown.evaluate("cell").is_active());
    assert!(!unknown.evaluate("local").is_active());
    assert_eq!(
        unknown.evaluate("local").reason(),
        Some(StyleVariantReasonCode::Route(StyleRouteReasonCode::Unknown))
    );
    assert!(unknown.allows_motion(StyleMotionKind::Functional));
    assert!(!unknown.allows_motion(StyleMotionKind::Decorative));

    let stale = StyleEnvironment::for_generation(
        4,
        capability(StyleCapabilityTier::Media, 3),
        StyleRouteEvidence::new(StyleRouteKind::Local, 4),
        StyleMotionEvidence::new(StyleMotionPreference::Standard, 3),
    );
    assert!(!stale.evaluate("media").is_active());
    assert_eq!(
        stale.evaluate("media").reason(),
        Some(StyleVariantReasonCode::Capability(StyleCapabilityReasonCode::StaleGeneration))
    );
    assert_eq!(
        stale.evaluate("motion-safe").reason(),
        Some(StyleVariantReasonCode::Motion(StyleMotionReasonCode::StaleGeneration))
    );
}

#[test]
fn route_generation_invalidates_old_rich_profile() {
    let before = environment(StyleCapabilityTier::Media, StyleRouteKind::Local, false);
    let after = StyleEnvironment::for_generation(
        8,
        capability(StyleCapabilityTier::Media, 7),
        StyleRouteEvidence::new(StyleRouteKind::Ssh, 8),
        StyleMotionEvidence::new(StyleMotionPreference::Standard, 8),
    );
    let invalidation = after.invalidation_from(before);
    assert!(invalidation.profile_changed());
    assert!(invalidation.route_changed());
    assert!(invalidation.affects(StyleCatalogDependency::Capability));
    assert!(!after.evaluate("media").is_active());
}

#[test]
fn downgrade_is_appearance_only_and_reduced_motion_suppresses_decorative_motion() {
    let reduced = environment(StyleCapabilityTier::Cell, StyleRouteKind::Local, true);
    let decision = reduced.resolve_tier(StyleCapabilityTier::Media);
    assert_eq!(decision.selected(), Some(StyleCapabilityTier::Cell));
    assert!(decision.is_downgraded());
    assert!(decision.preserves_function());
    assert!(!reduced.allows_motion(StyleMotionKind::Decorative));
    assert!(reduced.allows_motion(StyleMotionKind::Functional));
    assert!(!reduced.evaluate("motion-safe").is_active());
    assert!(reduced.evaluate("motion-reduce").is_active());
}

#[test]
fn constrained_routes_suppress_decorative_motion_but_keep_functional_motion() {
    let constrained =
        environment(StyleCapabilityTier::Cell, StyleRouteKind::BandwidthConstrained, false);
    assert!(!constrained.allows_motion(StyleMotionKind::Decorative));
    assert!(constrained.allows_motion(StyleMotionKind::Functional));
}

#[test]
fn stale_route_evidence_suppresses_decorative_motion() {
    let stale = StyleEnvironment::for_generation(
        8,
        capability(StyleCapabilityTier::Cell, 8),
        StyleRouteEvidence::new(StyleRouteKind::BandwidthConstrained, 7),
        StyleMotionEvidence::new(StyleMotionPreference::Standard, 8),
    );
    assert!(!stale.allows_motion(StyleMotionKind::Decorative));
    assert!(stale.allows_motion(StyleMotionKind::Functional));
}
