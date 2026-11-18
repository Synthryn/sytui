//! Context keys that identify a cached style: state, relationships, capabilities and motion.

use crate::{
    RelationshipNode, StyleCacheContext, StyleCacheNodeIdentity, StyleCatalog,
    StyleCatalogDependency, StyleEnvironment,
};

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct StateContextKey {
    identity: Option<StyleCacheNodeIdentity>,
    generation: u64,
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct RelationshipContextKey {
    target: Option<RelationshipNode>,
    generation: u64,
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct CapabilityGenerations {
    profile: u64,
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct MotionGenerations {
    profile: u64,
    motion: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub(super) struct ContextKey {
    state: Option<StateContextKey>,
    relationship: Option<RelationshipContextKey>,
    viewport_generation: Option<u64>,
    container_generation: Option<u64>,
    capability_generations: Option<CapabilityGenerations>,
    route_generation: Option<u64>,
    motion_generations: Option<MotionGenerations>,
    environment: Option<StyleEnvironment>,
    viewport: Option<u64>,
    runtime_state: Option<(u32, u32)>,
}

impl ContextKey {
    pub(super) fn from_classes(
        classes: &crate::ParsedUtilityList,
        catalog: &StyleCatalog,
        context: StyleCacheContext,
    ) -> Self {
        let mut dependencies = DependencyKinds::default();
        for token in classes.iter() {
            for prefix in token.prefixes() {
                let name = prefix.unescaped();
                dependency_for_prefix(catalog, &name, &mut dependencies);
            }
        }
        let environment = context.environment;
        Self {
            state: dependencies.state.then_some(StateContextKey {
                identity: context.state_identity,
                generation: context.state_generation,
            }),
            relationship: dependencies.relationship.then_some(RelationshipContextKey {
                target: context.relationship_target,
                generation: context.relationship_generation,
            }),
            viewport_generation: dependencies.viewport.then_some(context.viewport_generation),
            container_generation: dependencies.container.then_some(context.container_generation),
            capability_generations: dependencies
                .profile
                .then_some(CapabilityGenerations { profile: environment.profile() }),
            route_generation: dependencies.route.then_some(environment.route()),
            motion_generations: dependencies.motion.then_some(MotionGenerations {
                profile: environment.profile(),
                motion: environment.motion(),
            }),
            environment: (dependencies.profile || dependencies.route || dependencies.motion)
                .then_some(context.environment_evidence)
                .flatten(),
            viewport: dependencies.viewport.then_some(viewport_key(context)),
            runtime_state: (dependencies.state || dependencies.relationship)
                .then_some(runtime_state_key(context)),
        }
    }

    pub(super) fn affected_by(self, context: StyleCacheContext) -> bool {
        let environment = context.environment;
        self.state.is_some_and(|key| {
            key.generation != context.state_generation && key.identity == context.state_identity
        }) || self.relationship.is_some_and(|key| {
            key.generation != context.relationship_generation
                && key.target == context.relationship_target
        }) || self
            .viewport_generation
            .is_some_and(|generation| generation != context.viewport_generation)
            || self
                .container_generation
                .is_some_and(|generation| generation != context.container_generation)
            || self
                .capability_generations
                .is_some_and(|generations| generations.profile != environment.profile())
            || self.route_generation.is_some_and(|generation| generation != environment.route())
            || self.motion_generations.is_some_and(|generations| {
                generations.profile != environment.profile()
                    || generations.motion != environment.motion()
            })
            || self
                .environment
                .is_some_and(|evidence| Some(evidence) != context.environment_evidence)
            || self.viewport.is_some_and(|viewport| viewport != viewport_key(context))
            || self.runtime_state.is_some_and(|state| state != runtime_state_key(context))
    }

    pub(super) fn has_identity(self, identity: StyleCacheNodeIdentity) -> bool {
        self.state.is_some_and(|key| key.identity == Some(identity))
            || self.relationship.is_some_and(|key| {
                key.target.is_some_and(|target| {
                    target.id().get() == identity.id
                        && target.generation().get() == identity.generation
                })
            })
    }
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "Each runtime context has an independent invalidation dimension."
)]
#[derive(Clone, Copy, Debug, Default)]
struct DependencyKinds {
    state: bool,
    relationship: bool,
    viewport: bool,
    container: bool,
    profile: bool,
    route: bool,
    motion: bool,
}

fn dependency_for_prefix(catalog: &StyleCatalog, prefix: &str, dependencies: &mut DependencyKinds) {
    let relationship = prefix.starts_with("group-") || prefix.starts_with("peer-");
    if relationship {
        dependencies.relationship = true;
    }
    let Some(contract) =
        catalog.variant_contracts().iter().copied().find(|contract| {
            contract.prefix() == prefix || pattern_matches(contract.prefix(), prefix)
        })
    else {
        if prefix.starts_with('@') {
            if prefix == "@container" || prefix.starts_with("@container-") {
                dependencies.container = true;
            } else {
                dependencies.viewport = true;
            }
        }
        return;
    };
    match contract.dependency() {
        StyleCatalogDependency::State => {
            if !relationship {
                dependencies.state = true;
            }
        }
        StyleCatalogDependency::Viewport => dependencies.viewport = true,
        StyleCatalogDependency::Container => dependencies.container = true,
        StyleCatalogDependency::Capability => dependencies.profile = true,
        StyleCatalogDependency::Route => dependencies.route = true,
        StyleCatalogDependency::ReducedMotion => dependencies.motion = true,
        StyleCatalogDependency::None => {}
    }
    if !matches!(
        contract.required_capability(),
        crate::StyleCapabilityRequirement::None | crate::StyleCapabilityRequirement::RemoteSession
    ) {
        dependencies.profile = true;
    }
}

pub(super) fn variant_contract(
    catalog: &StyleCatalog,
    prefix: &str,
) -> Option<crate::StyleVariantContract> {
    catalog
        .variant_contracts()
        .iter()
        .copied()
        .find(|contract| contract.prefix() == prefix || pattern_matches(contract.prefix(), prefix))
}

fn runtime_state_key(context: StyleCacheContext) -> (u32, u32) {
    let mut known = 0;
    let mut active = 0;
    for (index, state) in context.local_state.iter().enumerate() {
        if let Some(value) = state {
            known |= 1_u32 << index;
            if *value {
                active |= 1_u32 << index;
            }
        }
    }
    if let Some(value) = context.local_mouse {
        known |= 1_u32 << 9;
        if value {
            active |= 1_u32 << 9;
        }
    }
    for (index, state) in context.relationship_state.iter().enumerate() {
        if let Some(value) = state {
            let bit = index + 10;
            known |= 1_u32 << bit;
            if *value {
                active |= 1_u32 << bit;
            }
        }
    }
    (known, active)
}

fn viewport_key(context: StyleCacheContext) -> u64 {
    context.viewport.map_or(0, |(columns, rows)| (u64::from(columns) << 32) | u64::from(rows))
}

fn pattern_matches(pattern: &str, value: &str) -> bool {
    let Some(open) = pattern.find('<') else { return false };
    let Some(close_offset) = pattern[open..].find('>') else { return false };
    let close = open + close_offset;
    value.starts_with(&pattern[..open]) && value.ends_with(&pattern[close + 1..])
}
