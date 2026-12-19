use super::contracts::{
    CAPABILITY_DEPENDENCIES, CONTAINER_DEPENDENCIES, GROUP_DEPENDENCIES, KEYFRAME_DEPENDENCIES,
    MOTION_DEPENDENCIES, PEER_DEPENDENCIES, ROUTE_DEPENDENCIES, STATE_DEPENDENCIES,
    VIEWPORT_DEPENDENCIES,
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

const fn inventory() -> [StyleVariantContract; VARIANT_COUNT] {
    let mut output = [STATE_CAPABILITY_VARIANTS[0]; VARIANT_COUNT];
    let mut index = 0;
    let mut source = 0;
    while source < STATE_CAPABILITY_VARIANTS.len() {
        output[index] = STATE_CAPABILITY_VARIANTS[source];
        index += 1;
        source += 1;
    }
    source = 0;
    while source < RELATIONSHIP_VARIANTS.len() {
        output[index] = RELATIONSHIP_VARIANTS[source];
        index += 1;
        source += 1;
    }
    source = 0;
    while source < CONTAINER_VARIANTS.len() {
        output[index] = CONTAINER_VARIANTS[source];
        index += 1;
        source += 1;
    }
    source = 0;
    while source < ENVIRONMENT_VARIANTS.len() {
        output[index] = ENVIRONMENT_VARIANTS[source];
        index += 1;
        source += 1;
    }
    source = 0;
    while source < UNSUPPORTED_VARIANTS.len() {
        output[index] = UNSUPPORTED_VARIANTS[source];
        index += 1;
        source += 1;
    }
    output
}

/// Runtime variant prefixes are kept separate from authorable utilities.
pub const STYLE_VARIANT_INVENTORY: &[StyleVariantContract] = &inventory();
