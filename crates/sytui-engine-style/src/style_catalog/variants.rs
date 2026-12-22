use super::contracts::{
    CAPABILITY_DEPENDENCIES, CONTAINER_DEPENDENCIES, GROUP_DEPENDENCIES, KEYFRAME_DEPENDENCIES,
    MOTION_DEPENDENCIES, PEER_DEPENDENCIES, ROUTE_DEPENDENCIES, STATE_DEPENDENCIES,
    VIEWPORT_DEPENDENCIES, concat,
};
use super::{
    StyleCapabilityRequirement, StyleCatalogDependency, StyleContextGeneration,
    StyleContextUnknownPolicy, StyleVariantContract,
};

mod container;
mod environment;
mod relationship;
mod state_capability;
mod unsupported;

use container::CONTAINER_VARIANTS;
use environment::ENVIRONMENT_VARIANTS;
use relationship::RELATIONSHIP_VARIANTS;
use state_capability::STATE_CAPABILITY_VARIANTS;
use unsupported::UNSUPPORTED_VARIANTS;

const VARIANT_COUNT: usize = STATE_CAPABILITY_VARIANTS.len()
    + RELATIONSHIP_VARIANTS.len()
    + CONTAINER_VARIANTS.len()
    + ENVIRONMENT_VARIANTS.len()
    + UNSUPPORTED_VARIANTS.len();

/// A variant rejected with `reason`, keyed to interaction state.
const fn unsupported_state(prefix: &'static str, reason: &'static str) -> StyleVariantContract {
    StyleVariantContract {
        prefix,
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(reason),
        dependencies: STATE_DEPENDENCIES,
    }
}

/// Runtime variant prefixes are kept separate from authorable utilities.
pub const STYLE_VARIANT_INVENTORY: &[StyleVariantContract] = &concat::<_, VARIANT_COUNT>(&[
    STATE_CAPABILITY_VARIANTS,
    RELATIONSHIP_VARIANTS,
    CONTAINER_VARIANTS,
    ENVIRONMENT_VARIANTS,
    UNSUPPORTED_VARIANTS,
]);
