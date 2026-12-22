//! Variants the terminal host recognizes but cannot honor, with the reason for each.

use super::{
    KEYFRAME_DEPENDENCIES, StyleCapabilityRequirement, StyleCatalogDependency,
    StyleContextGeneration, StyleContextUnknownPolicy, StyleVariantContract, unsupported_state,
};

const fn needs_value(prefix: &'static str) -> StyleVariantContract {
    unsupported_state(prefix, "the variant needs a value or condition before it can be evaluated")
}

const fn no_route(prefix: &'static str) -> StyleVariantContract {
    unsupported_state(prefix, "no executable terminal selector or media-query route exists")
}

pub(super) const UNSUPPORTED_VARIANTS: &[StyleVariantContract] = &[
    needs_value("data"),
    needs_value("aria"),
    needs_value("supports"),
    needs_value("has"),
    needs_value("max"),
    needs_value("min"),
    no_route("*"),
    no_route("**"),
    no_route("after"),
    no_route("backdrop"),
    no_route("before"),
    no_route("details-content"),
    no_route("file"),
    no_route("in"),
    no_route("inverted-colors"),
    no_route("marker"),
    no_route("noscript"),
    no_route("nth"),
    no_route("nth-last"),
    no_route("nth-last-of-type"),
    no_route("nth-of-type"),
    no_route("selection"),
    no_route("starting"),
    StyleVariantContract {
        prefix: "keyframes",
        property: "",
        dependency: StyleCatalogDependency::ReducedMotion,
        required_capability: StyleCapabilityRequirement::InteractiveGraphics,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: false,
        support_reason: Some("keyframe playback is deferred until a typed runtime timeline exists"),
        dependencies: KEYFRAME_DEPENDENCIES,
    },
];
