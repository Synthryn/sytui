use super::{
    StyleCapabilityRequirement, StyleCatalogDependency, StyleContextGeneration,
    StyleContextUnknownPolicy,
};

/// One accepted utility-to-property mapping for the closed catalog.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleUtilityContract {
    pub(super) utility: &'static str,
    pub(super) properties: &'static [&'static str],
    pub(super) values: &'static [&'static str],
}

impl StyleUtilityContract {
    /// Return the complete utility spelling or bounded dynamic pattern.
    #[must_use]
    pub const fn utility(self) -> &'static str {
        self.utility
    }

    /// Return every canonical property receiving this utility.
    #[must_use]
    pub const fn properties(self) -> &'static [&'static str] {
        self.properties
    }

    /// Return the first canonical property receiving this utility.
    ///
    /// Compound utilities expose their complete emitted set through
    /// [`Self::properties`].
    #[must_use]
    pub const fn property(self) -> &'static str {
        if self.properties.is_empty() { "" } else { self.properties[0] }
    }

    /// Return fixed accepted values; an empty list denotes a typed value.
    #[must_use]
    pub const fn values(self) -> &'static [&'static str] {
        self.values
    }
}

/// One runtime variant prefix and its dependency contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleVariantContract {
    pub(super) prefix: &'static str,
    pub(super) property: &'static str,
    pub(super) dependency: StyleCatalogDependency,
    pub(super) required_capability: StyleCapabilityRequirement,
    pub(super) unknown_policy: StyleContextUnknownPolicy,
    pub(super) generation: StyleContextGeneration,
    pub(super) supported: bool,
    pub(super) support_reason: Option<&'static str>,
    pub(super) dependencies: &'static [&'static str],
}

impl StyleVariantContract {
    /// Return the complete variant prefix or bounded dynamic pattern.
    #[must_use]
    pub const fn prefix(self) -> &'static str {
        self.prefix
    }

    /// Return the context property consulted by this variant.
    #[must_use]
    pub const fn property(self) -> &'static str {
        self.property
    }

    /// Return the runtime dependency consulted by this variant.
    #[must_use]
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the capability predicate required by this variant.
    #[must_use]
    pub const fn required_capability(self) -> StyleCapabilityRequirement {
        self.required_capability
    }

    /// Return whether this variant requires an exact render-tier match rather
    /// than a stronger tier that also satisfies the predicate.
    #[must_use]
    pub const fn requires_exact_tier(self) -> bool {
        matches!(self.required_capability, StyleCapabilityRequirement::InteractiveGraphics)
    }

    /// Return the fail-closed behavior when context evidence is unknown.
    #[must_use]
    pub const fn unknown_policy(self) -> StyleContextUnknownPolicy {
        self.unknown_policy
    }

    /// Return the generation that invalidates this variant.
    #[must_use]
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return whether the variant is currently representable.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        self.supported
    }

    /// Return an explicit unsupported reason, when applicable.
    #[must_use]
    pub const fn support_reason(self) -> Option<&'static str> {
        self.support_reason
    }

    /// Return dependency labels used by the invalidation index.
    #[must_use]
    pub const fn dependencies(self) -> &'static [&'static str] {
        self.dependencies
    }
}

pub(super) const STATE_DEPENDENCIES: &[&str] = &["state"];
pub(super) const VIEWPORT_DEPENDENCIES: &[&str] = &["viewport"];
pub(super) const CAPABILITY_DEPENDENCIES: &[&str] = &["capability", "generation"];
pub(super) const ROUTE_DEPENDENCIES: &[&str] = &["route", "session-generation"];
pub(super) const MOTION_DEPENDENCIES: &[&str] = &["reduced-motion", "generation"];
pub(super) const GROUP_DEPENDENCIES: &[&str] = &["state", "ancestor-relationship"];
pub(super) const PEER_DEPENDENCIES: &[&str] = &["state", "sibling-relationship"];
pub(super) const CONTAINER_DEPENDENCIES: &[&str] = &["container", "layout-generation"];
pub(super) const KEYFRAME_DEPENDENCIES: &[&str] = &["animation", "clock-generation"];

pub(super) const fn concat<T: Copy, const N: usize>(parts: &[&[T]]) -> [T; N] {
    let mut out = [parts[0][0]; N];
    let (mut part, mut at) = (0, 0);
    while part < parts.len() {
        let mut index = 0;
        while index < parts[part].len() {
            out[at] = parts[part][index];
            at += 1;
            index += 1;
        }
        part += 1;
    }
    out
}
