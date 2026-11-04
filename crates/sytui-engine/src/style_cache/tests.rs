use super::*;
use crate::{
    PaintColor, RelationshipNode, STYLE_CORE_NAMESPACE, StyleCacheContext, StyleCapabilityEvidence,
    StyleCapabilityTier, StyleCatalog, StyleColorDepth, StyleEnvironment,
    StyleEnvironmentGenerations, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
    StyleRouteKind, StyleTheme, StyleTokenValue, StyleValue,
};
use sytui_protocol::{NodeGeneration, NodeId};

fn catalog() -> &'static StyleCatalog {
    crate::canonical_style_catalog().expect("canonical catalog")
}

fn theme(color: PaintColor) -> StyleTheme {
    StyleTheme::new()
        .with_token(
            crate::StyleToken::named("brand", StyleTokenValue::Literal(StyleValue::Color(color)))
                .expect("token"),
        )
        .expect("theme")
}

fn relationship_target(id: u64, generation: u64) -> RelationshipNode {
    RelationshipNode::new(
        NodeId::new(id).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

fn environment(
    tier: StyleCapabilityTier,
    route: StyleRouteKind,
    motion: StyleMotionPreference,
    generation: u64,
) -> StyleEnvironment {
    StyleEnvironment::for_generation(
        generation,
        StyleCapabilityEvidence::new(tier, generation).with_color_depth(StyleColorDepth::TrueColor),
        StyleRouteEvidence::new(route, generation),
        StyleMotionEvidence::new(motion, generation),
    )
}

#[test]
fn stable_frames_reuse_parse_compilation_and_program() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let context = StyleCacheContext::new();
    let first = cache.program("text-[brand]", &theme, context).expect("first");
    let second = cache.program("text-[brand]", &theme, context).expect("second");
    assert_eq!(first, second);
    assert_eq!(cache.interner().parse_count(), 1);
    assert_eq!(cache.stats().hits, 1);
}

#[test]
fn cloned_cache_reuses_resident_entries_without_duplicating_them() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let context = StyleCacheContext::new();
    let first = cache.program("text-[brand] shadow-md", &theme, context).expect("first");
    let resident = cache.stats().resident_entries;
    let mut clone = cache.clone();
    for _ in 0..3 {
        let again = clone.program("text-[brand] shadow-md", &theme, context).expect("clone hit");
        assert_eq!(again, first);
        clone = clone.clone();
    }
    let stats = clone.stats();
    assert_eq!((stats.hits, stats.misses), (3, 1), "every clone generation hits");
    assert_eq!(stats.resident_entries, resident, "clones must not orphan or duplicate entries");
    assert_eq!(clone.interner().parse_count(), 1);
}

#[test]
fn unrelated_theme_changes_keep_dependent_program_resident() {
    let mut cache = StyleCache::new(catalog());
    let first_theme = theme(PaintColor::rgb(1, 2, 3));
    let second_theme = first_theme
        .clone()
        .with_token(
            crate::StyleToken::named("other", StyleValue::Color(PaintColor::rgb(4, 5, 6)))
                .expect("token"),
        )
        .expect("theme");
    let first = cache.program("text-red", &first_theme, StyleCacheContext::new()).expect("first");
    let second =
        cache.program("text-red", &second_theme, StyleCacheContext::new()).expect("second");
    assert_eq!(first, second);
    assert_eq!(cache.stats().entries, 1);
    assert_eq!(cache.invalidate_theme(&second_theme), 0);
}

#[test]
fn changed_theme_token_invalidates_only_the_dependent_program() {
    let mut cache = StyleCache::new(catalog());
    let first_theme = theme(PaintColor::rgb(1, 2, 3));
    let second_theme = first_theme
        .clone()
        .with_token(
            crate::StyleToken::named("brand", StyleValue::Color(PaintColor::rgb(7, 8, 9)))
                .expect("token"),
        )
        .expect("theme");
    let dependent =
        cache.program("text-[brand]", &first_theme, StyleCacheContext::new()).expect("dependent");
    let independent =
        cache.program("text-red", &first_theme, StyleCacheContext::new()).expect("independent");
    assert_ne!(dependent, independent);
    assert_eq!(cache.invalidate_theme(&second_theme), 1);
    assert_eq!(cache.stats().entries, 1);
}

#[test]
fn static_context_generations_do_not_change_static_cache_keys() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let static_context = StyleCacheContext::new().with_viewport_generation(1);
    let static_again = StyleCacheContext::new().with_viewport_generation(2);
    cache.program("text-red", &theme, static_context).expect("static");
    cache.program("text-red", &theme, static_again).expect("static again");
    assert_eq!(cache.stats().hits, 1);

    let program = cache
        .program("sm:text-red", &theme, StyleCacheContext::new())
        .expect("responsive variants remain inactive without viewport evidence");
    assert!(program.is_empty());
}

#[test]
fn relationship_identity_and_generation_are_exact() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let target = relationship_target(4, 1);
    let first = StyleCacheContext::new()
        .with_state(StyleCacheNodeIdentity::new(4, 1), 1)
        .with_relationship(target, 1);
    let program = cache
        .program("group-hover:text-red", &theme, first)
        .expect("relationship variants remain inactive without relationship evidence");
    assert!(program.is_empty());
    assert_eq!(cache.invalidate_context(first.with_relationship(target, 2)), 1);
}

#[test]
fn environment_generations_invalidate_only_their_dependency_family() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let context = StyleCacheContext::new()
        .with_environment_generations(StyleEnvironmentGenerations::new(1, 1, 1));
    cache.program("media:text-red", &theme, context).expect("capability");
    cache.program("ssh:text-red", &theme, context).expect("route");
    cache.program("motion-reduce:text-red", &theme, context).expect("motion");
    let profile_changed =
        context.with_environment_generations(StyleEnvironmentGenerations::new(2, 1, 1));
    assert_eq!(cache.invalidate_context(profile_changed), 2);
    assert_eq!(cache.stats().entries, 1);
    let route_changed =
        profile_changed.with_environment_generations(StyleEnvironmentGenerations::new(2, 2, 1));
    assert_eq!(cache.invalidate_context(route_changed), 1);
    assert_eq!(cache.stats().entries, 0);
}

#[test]
fn environment_variants_publish_only_with_matching_evidence() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let unknown = cache
        .program("motion-reduce:text-red", &theme, StyleCacheContext::new())
        .expect("unknown environment remains valid");
    assert!(unknown.is_empty(), "unknown motion evidence activated a variant");

    let reduced = environment(
        StyleCapabilityTier::Cell,
        StyleRouteKind::Local,
        StyleMotionPreference::Reduced,
        1,
    );
    let active = cache
        .program(
            "motion-reduce:text-red",
            &theme,
            StyleCacheContext::new().with_environment(reduced),
        )
        .expect("reduced motion evidence");
    assert_eq!(active.len(), 1);

    let inactive = cache
        .program(
            "media:text-red",
            &theme,
            StyleCacheContext::new().with_environment(environment(
                StyleCapabilityTier::Cell,
                StyleRouteKind::Local,
                StyleMotionPreference::Standard,
                1,
            )),
        )
        .expect("cell evidence");
    assert!(inactive.is_empty(), "cell evidence activated a media variant");

    let media = cache
        .program(
            "media:text-red",
            &theme,
            StyleCacheContext::new().with_environment(environment(
                StyleCapabilityTier::Media,
                StyleRouteKind::Local,
                StyleMotionPreference::Standard,
                2,
            )),
        )
        .expect("media evidence");
    assert_eq!(media.len(), 1);
}

#[test]
fn generic_cache_keeps_responsive_variants_inactive_without_viewport() {
    let mut cache = StyleCache::new(catalog());
    let program = cache
        .program("sm:text-red", &theme(PaintColor::rgb(1, 2, 3)), StyleCacheContext::new())
        .expect("responsive variants remain inactive without viewport evidence");
    assert!(program.is_empty());
}

#[test]
fn lru_eviction_is_bounded_and_deterministic() {
    let mut cache = StyleCache::with_limits(catalog(), 1, 64 * 1024).expect("limits");
    let theme = theme(PaintColor::rgb(1, 2, 3));
    cache.program("text-red", &theme, StyleCacheContext::new()).expect("red");
    cache.program("text-blue", &theme, StyleCacheContext::new()).expect("blue");
    assert_eq!(cache.stats().entries, 1);
    assert_eq!(cache.stats().evictions, 2);
    cache.program("text-blue", &theme, StyleCacheContext::new()).expect("blue hit");
    assert_eq!(cache.stats().hits, 1);
}

#[test]
fn style_ir_is_cached_and_property_dependencies_remain_exact() {
    let mut cache = StyleCache::new(catalog());
    let theme = theme(PaintColor::rgb(1, 2, 3));
    let style = cache.style_ir("text-[brand]", &theme, StyleCacheContext::new()).expect("style");
    assert_eq!(style.paint().foreground(), PaintColor::rgb(1, 2, 3));
    let property = catalog().get_by_name(STYLE_CORE_NAMESPACE, "color").expect("color").id();
    let program = cache.program("text-[brand]", &theme, StyleCacheContext::new()).expect("program");
    assert!(program.property_dependencies(property).is_some());
    let identity = StyleCacheNodeIdentity::new(8, 1);
    assert_eq!(cache.invalidate_identity(identity), 0);
}

#[test]
fn failed_compilation_drops_resident_source_and_recovers() {
    let mut cache = StyleCache::new(catalog());
    let valid = cache.intern("text-red").expect("valid source");
    assert!(cache.intern("unknown-utility").is_ok());
    let error = cache.compilation("unknown-utility").expect_err("unknown utility");
    assert_eq!(error.kind(), StyleCacheErrorKind::Compiler);
    assert_eq!(cache.stats().interned_entries, 0);
    assert_eq!(cache.stats().compilation_entries, 0);
    assert!(cache.interner().get(valid.id()).is_none());
    assert!(cache.interner().get_by_source("unknown-utility").is_none());
    cache.compilation("text-red").expect("recovered source");
    assert_eq!(cache.stats().interned_entries, 1);
    assert_eq!(cache.stats().compilation_entries, 1);
}

#[test]
fn full_interner_recovers_without_reusing_stale_handles() {
    let mut cache = StyleCache::new(catalog());
    let first = cache.intern("w-[1c]").expect("first source");
    for value in 2..=crate::MAX_UTILITY_INTERNED_LISTS {
        let source = format!("w-[{value}c]");
        cache.intern(&source).expect("bounded source");
    }
    let recovered = cache
        .intern(&format!("w-[{}c]", crate::MAX_UTILITY_INTERNED_LISTS + 1))
        .expect("recovered source");
    assert_ne!(first, recovered);
    assert!(cache.interner().get(first.id()).is_none());
    assert_eq!(cache.stats().interned_entries, 1);
    assert_eq!(cache.stats().parses, crate::MAX_UTILITY_INTERNED_LISTS + 1);
}

#[test]
fn resident_weight_covers_lists_compilations_programs_and_style_ir() {
    let limit = 64 * 1024;
    let mut cache = StyleCache::with_limits(catalog(), 2, limit).expect("limits");
    let theme = theme(PaintColor::rgb(1, 2, 3));
    cache.style_ir("text-red", &theme, StyleCacheContext::new()).expect("first style");
    cache.style_ir("text-blue", &theme, StyleCacheContext::new()).expect("second style");
    let stats = cache.stats();
    assert!(stats.weight <= limit);
    assert_eq!(stats.entries, 2);
    assert!(stats.resident_entries >= stats.entries);
    assert_eq!(stats.style_ir_entries, 2);
}
