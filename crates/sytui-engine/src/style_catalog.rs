//! The canonical `StyleIR` property vocabulary.
//!
//! [`StyleRegistry`](crate::StyleRegistry) owns the wire-level property
//! metadata. This module adds the authoring-facing catalog metadata that is
//! specific to each accepted `StyleIR` family: family, invalidation, capability
//! requirement, lower-tier degradation, and explicit support boundaries.

use std::{fmt::Write as _, sync::OnceLock};

use sytui_protocol::Revision;

use crate::{
    CURRENT_STYLE_REGISTRY_REVISION, DirtyFlags, LayoutLength, MAX_STYLE_FRONTEND_METADATA_BYTES,
    MAX_STYLE_REGISTRY_ENTRIES, PaintColor, STYLE_CORE_NAMESPACE, StyleFallbackCategory,
    StyleInheritance, StylePropertyId, StyleRegistry, StyleRegistryEntry, StyleRegistryError,
    StyleValue, StyleValueType,
};

pub use crate::style_registry::{
    StyleCatalogAccess, StyleCatalogDependency, StyleContextGeneration, StyleContextUnknownPolicy,
    StyleSemanticColor,
};

/// The catalog contract revision. This is independent from the registry wire
/// revision so catalog metadata can evolve without changing value encoding.
pub const CURRENT_STYLE_CATALOG_REVISION: Revision = Revision::new(0, 10);

/// Number of rows in the checked-in `StyleIR` catalog.
pub const STYLE_CATALOG_ENTRY_COUNT: usize = 194;

/// SHA-256 digest of the checked-in `StyleIR` catalog manifest.
pub const STYLE_CATALOG_MANIFEST_DIGEST: &str =
    "2fa31814e5da620441811bb2cd33f88f11cc94da5531abf45d3ea59c63310942";

/// Immutable compatibility lock for canonical catalog IDs and names.
pub const STYLE_CATALOG_ID_NAME_LOCK: &[(u32, &str)] = &[
    (1, "width"),
    (2, "height"),
    (3, "min-width"),
    (4, "max-width"),
    (5, "min-height"),
    (6, "max-height"),
    (7, "inline-size"),
    (8, "block-size"),
    (9, "min-inline-size"),
    (10, "max-inline-size"),
    (11, "min-block-size"),
    (12, "max-block-size"),
    (13, "aspect-ratio"),
    (14, "box-sizing"),
    (15, "display"),
    (16, "direction"),
    (17, "flex-direction"),
    (18, "flex-wrap"),
    (19, "flex-grow"),
    (20, "flex-shrink"),
    (21, "flex-basis"),
    (22, "order"),
    (23, "z-index"),
    (24, "justify-content"),
    (25, "align-items"),
    (26, "align-content"),
    (27, "align-self"),
    (28, "place-content"),
    (29, "place-items"),
    (30, "place-self"),
    (31, "position"),
    (32, "inset"),
    (33, "inset-inline"),
    (34, "inset-block"),
    (35, "top"),
    (36, "right"),
    (37, "bottom"),
    (38, "left"),
    (39, "grid-template-columns"),
    (40, "grid-template-rows"),
    (41, "grid-auto-columns"),
    (42, "grid-auto-rows"),
    (43, "grid-column"),
    (44, "grid-column-start"),
    (45, "grid-column-end"),
    (46, "grid-row"),
    (47, "grid-row-start"),
    (48, "grid-row-end"),
    (49, "grid-template-areas"),
    (50, "grid-auto-flow"),
    (51, "margin"),
    (52, "margin-top"),
    (53, "margin-right"),
    (54, "margin-bottom"),
    (55, "margin-left"),
    (56, "margin-inline"),
    (57, "margin-block"),
    (58, "padding"),
    (59, "padding-top"),
    (60, "padding-right"),
    (61, "padding-bottom"),
    (62, "padding-left"),
    (63, "padding-inline"),
    (64, "padding-block"),
    (65, "gap"),
    (66, "row-gap"),
    (67, "column-gap"),
    (68, "overflow"),
    (69, "overflow-x"),
    (70, "overflow-y"),
    (71, "font-weight"),
    (72, "font-style"),
    (73, "line-height"),
    (74, "letter-spacing"),
    (75, "text-align"),
    (76, "text-wrap"),
    (77, "white-space"),
    (78, "text-overflow"),
    (79, "text-transform"),
    (80, "text-decoration"),
    (81, "vertical-align"),
    (82, "tab-size"),
    (83, "word-break"),
    (84, "overflow-wrap"),
    (85, "cell-width"),
    (86, "cell-height"),
    (87, "cell-min-width"),
    (88, "cell-max-width"),
    (89, "cell-min-height"),
    (90, "cell-max-height"),
    (91, "glyph-profile"),
    (92, "selectable"),
    (93, "unicode-width"),
    (94, "border-width"),
    (95, "border-top-width"),
    (96, "border-right-width"),
    (97, "border-bottom-width"),
    (98, "border-left-width"),
    (99, "border-style"),
    (100, "border-color"),
    (101, "border-radius"),
    (102, "caret-shape"),
    (103, "cursor-shape"),
    (104, "caret-visible"),
    (105, "caret-blink"),
    (106, "cursor-visible"),
    (107, "cursor-blink"),
    (108, "caret-color"),
    (109, "cursor-color"),
    (110, "float"),
    (111, "clear"),
    (112, "shape-outside"),
    (113, "columns"),
    (114, "column-count"),
    (115, "column-fill"),
    (116, "break-before"),
    (117, "break-after"),
    (118, "break-inside"),
    (119, "page-break-before"),
    (120, "page-break-after"),
    (121, "page-break-inside"),
    (122, "font-family"),
    (123, "font-feature-settings"),
    (124, "font-variant"),
    (125, "font-size"),
    (126, "hyphens"),
    (127, "content"),
    (128, "quotes"),
    (129, "counter-reset"),
    (130, "counter-increment"),
    (131, "scroll-behavior"),
    (132, "scroll-snap-type"),
    (133, "overscroll-behavior"),
    (134, "appearance"),
    (135, "user-select"),
    (136, "cursor"),
    (137, "color"),
    (138, "background-color"),
    (139, "background-gradient"),
    (140, "opacity"),
    (141, "box-shadow"),
    (142, "transform"),
    (143, "disabled"),
    (144, "focusable"),
    (145, "pointer-events"),
    (146, "hover"),
    (147, "focus"),
    (148, "focus-visible"),
    (149, "focus-within"),
    (150, "active"),
    (151, "selected"),
    (152, "checked"),
    (153, "expanded"),
    (154, "viewport-width"),
    (155, "viewport-height"),
    (156, "viewport-min-width"),
    (157, "viewport-max-width"),
    (158, "viewport-min-height"),
    (159, "viewport-max-height"),
    (160, "container-width"),
    (161, "container-height"),
    (162, "container-min-width"),
    (163, "container-max-width"),
    (164, "container-min-height"),
    (165, "container-max-height"),
    (166, "container-name"),
    (167, "container-type"),
    (168, "color-depth"),
    (169, "mouse"),
    (170, "graphics"),
    (171, "pixel-geometry"),
    (172, "synchronized-output"),
    (173, "render-tier"),
    (174, "route"),
    (175, "remote"),
    (176, "multiplexer"),
    (177, "bandwidth"),
    (178, "passthrough"),
    (179, "transition-property"),
    (180, "transition-duration"),
    (181, "transition-delay"),
    (182, "transition-timing-function"),
    (183, "animation-name"),
    (184, "animation-duration"),
    (185, "animation-delay"),
    (186, "animation-timing-function"),
    (187, "animation-iteration-count"),
    (188, "animation-direction"),
    (189, "animation-fill-mode"),
    (190, "animation-play-state"),
    (191, "reduced-motion"),
    (192, "data-state"),
    (193, "outline-width"),
    (194, "outline-color"),
];

/// One accepted utility-to-property mapping for the closed catalog.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleUtilityContract {
    utility: &'static str,
    properties: &'static [&'static str],
    values: &'static [&'static str],
}

impl StyleUtilityContract {
    /// Return the complete utility spelling or bounded dynamic pattern.
    pub const fn utility(self) -> &'static str {
        self.utility
    }

    /// Return every canonical property receiving this utility.
    pub const fn properties(self) -> &'static [&'static str] {
        self.properties
    }

    /// Return the first canonical property receiving this utility.
    ///
    /// Compound utilities expose their complete emitted set through
    /// [`Self::properties`]. This compatibility accessor is retained for
    /// callers that only need a representative property.
    pub const fn property(self) -> &'static str {
        if self.properties.is_empty() { "" } else { self.properties[0] }
    }

    /// Return fixed accepted values; an empty list denotes a typed value.
    pub const fn values(self) -> &'static [&'static str] {
        self.values
    }
}

/// One runtime variant prefix and its dependency contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleVariantContract {
    prefix: &'static str,
    property: &'static str,
    dependency: StyleCatalogDependency,
    required_capability: StyleCapabilityRequirement,
    unknown_policy: StyleContextUnknownPolicy,
    generation: StyleContextGeneration,
    supported: bool,
    support_reason: Option<&'static str>,
    dependencies: &'static [&'static str],
}

impl StyleVariantContract {
    /// Return the complete variant prefix or bounded dynamic pattern.
    pub const fn prefix(self) -> &'static str {
        self.prefix
    }

    /// Return the context property consulted by this variant.
    pub const fn property(self) -> &'static str {
        self.property
    }

    /// Return the runtime dependency consulted by this variant.
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the capability predicate required by this variant.
    pub const fn required_capability(self) -> StyleCapabilityRequirement {
        self.required_capability
    }

    /// Return whether this variant requires an exact render-tier match rather
    /// than a stronger tier that also satisfies the predicate.
    pub const fn requires_exact_tier(self) -> bool {
        matches!(self.required_capability, StyleCapabilityRequirement::InteractiveGraphics)
    }

    /// Return the fail-closed behavior when context evidence is unknown.
    pub const fn unknown_policy(self) -> StyleContextUnknownPolicy {
        self.unknown_policy
    }

    /// Return the generation that invalidates this variant.
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return whether the variant is currently representable.
    pub const fn is_supported(self) -> bool {
        self.supported
    }

    /// Return an explicit unsupported reason, when applicable.
    pub const fn support_reason(self) -> Option<&'static str> {
        self.support_reason
    }

    /// Return dependency labels used by the invalidation index.
    pub const fn dependencies(self) -> &'static [&'static str] {
        self.dependencies
    }
}

const STATE_DEPENDENCIES: &[&str] = &["state"];
const VIEWPORT_DEPENDENCIES: &[&str] = &["viewport"];
const CAPABILITY_DEPENDENCIES: &[&str] = &["capability", "generation"];
const ROUTE_DEPENDENCIES: &[&str] = &["route", "session-generation"];
const MOTION_DEPENDENCIES: &[&str] = &["reduced-motion", "generation"];
const GROUP_DEPENDENCIES: &[&str] = &["state", "ancestor-relationship"];
const PEER_DEPENDENCIES: &[&str] = &["state", "sibling-relationship"];
const CONTAINER_DEPENDENCIES: &[&str] = &["container", "layout-generation"];
const KEYFRAME_DEPENDENCIES: &[&str] = &["animation", "clock-generation"];

/// Runtime variant prefixes are kept separate from authorable utilities.
pub const STYLE_VARIANT_INVENTORY: &[StyleVariantContract] = &[
    StyleVariantContract {
        prefix: "hover",
        property: "hover",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::Mouse,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "focus",
        property: "focus",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "focus-visible",
        property: "focus-visible",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "focus-within",
        property: "focus-within",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "active",
        property: "active",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "selected",
        property: "selected",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "checked",
        property: "checked",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "expanded",
        property: "expanded",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "disabled",
        property: "disabled",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "data-[<key>=<value>]",
        property: "data-state",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "cell",
        property: "render-tier",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "enhanced-cell",
        property: "render-tier",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "media",
        property: "render-tier",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::Media,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "gfx",
        property: "render-tier",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::Media,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "composited-media",
        property: "render-tier",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::CompositedMedia,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "interactive-graphics",
        property: "render-tier",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::InteractiveGraphics,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "mono",
        property: "color-depth",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "ansi16",
        property: "color-depth",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "ansi256",
        property: "color-depth",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "truecolor",
        property: "color-depth",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::TrueColor,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "mouse",
        property: "mouse",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::Mouse,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "pixel-geometry",
        property: "pixel-geometry",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::PixelGeometry,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "sync-output",
        property: "synchronized-output",
        dependency: StyleCatalogDependency::Capability,
        required_capability: StyleCapabilityRequirement::SynchronizedOutput,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: CAPABILITY_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "local",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "remote",
        property: "remote",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::RemoteSession,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "ssh",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::RemoteSession,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "tmux",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "zellij",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "mosh",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::RemoteSession,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "conpty",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "nested",
        property: "route",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "bandwidth-constrained",
        property: "bandwidth",
        dependency: StyleCatalogDependency::Route,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::RouteSession,
        supported: true,
        support_reason: None,
        dependencies: ROUTE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "motion-safe",
        property: "reduced-motion",
        dependency: StyleCatalogDependency::ReducedMotion,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: MOTION_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "motion-reduce",
        property: "reduced-motion",
        dependency: StyleCatalogDependency::ReducedMotion,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::CapabilityProfile,
        supported: true,
        support_reason: None,
        dependencies: MOTION_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "sm",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "md",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "lg",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "xl",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "2xl",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max-sm",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max-md",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max-lg",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max-xl",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max-2xl",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "min-<viewport-condition>",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max-<viewport-condition>",
        property: "viewport-width",
        dependency: StyleCatalogDependency::Viewport,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Viewport,
        supported: true,
        support_reason: None,
        dependencies: VIEWPORT_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("group relationship requires a predicate"),
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-hover",
        property: "hover",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-focus",
        property: "focus",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-focus-visible",
        property: "focus-visible",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-focus-within",
        property: "focus-within",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-active",
        property: "active",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-selected",
        property: "selected",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-checked",
        property: "checked",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-expanded",
        property: "expanded",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-disabled",
        property: "disabled",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-data-[<key>=<value>]",
        property: "data-state",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "group-<selector>",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "group selector predicates are not wired to the Rust relationship index",
        ),
        dependencies: GROUP_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("peer relationship requires a predicate"),
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-hover",
        property: "hover",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-focus",
        property: "focus",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-focus-visible",
        property: "focus-visible",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-focus-within",
        property: "focus-within",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-active",
        property: "active",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-selected",
        property: "selected",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-checked",
        property: "checked",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-expanded",
        property: "expanded",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-disabled",
        property: "disabled",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-data-[<key>=<value>]",
        property: "data-state",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: true,
        support_reason: None,
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "peer-<selector>",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "peer selector predicates are not wired to the Rust relationship index",
        ),
        dependencies: PEER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "@<container-condition>",
        property: "container-width",
        dependency: StyleCatalogDependency::Container,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Container,
        supported: true,
        support_reason: None,
        dependencies: CONTAINER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "@",
        property: "",
        dependency: StyleCatalogDependency::Container,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Container,
        supported: false,
        support_reason: Some("a container condition is required before a query can be evaluated"),
        dependencies: CONTAINER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "@max",
        property: "",
        dependency: StyleCatalogDependency::Container,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Container,
        supported: false,
        support_reason: Some("a container max condition requires a threshold"),
        dependencies: CONTAINER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "@min",
        property: "",
        dependency: StyleCatalogDependency::Container,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Container,
        supported: false,
        support_reason: Some("a container min condition requires a threshold"),
        dependencies: CONTAINER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "@container-size",
        property: "",
        dependency: StyleCatalogDependency::Container,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Container,
        supported: false,
        support_reason: Some("container-size is a utility namespace, not a query condition"),
        dependencies: CONTAINER_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "visited",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "target",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "first",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "last",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "only",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "odd",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "even",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "first-of-type",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "last-of-type",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "only-of-type",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "empty",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "enabled",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "indeterminate",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "default",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "required",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "valid",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "invalid",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "in-range",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "out-of-range",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "placeholder-shown",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "autofill",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "read-only",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "open",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "optional",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "user-valid",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "user-invalid",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "inert",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "dark",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "ltr",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "rtl",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "data",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "aria",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "supports",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "has",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "max",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "min",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "variant has no executable Rust producer, evaluator, and invalidation route",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "aria-<attribute>",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("ARIA predicates are not wired to a Rust style runtime"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "data-<attribute>",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("data presence predicates require the Rust data-state route"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "supports-<condition>",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("feature-support predicates are not wired to a Rust style runtime"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "has-<selector>",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some(
            "has relationship predicates are not wired to a Rust relationship index",
        ),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "*",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "**",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "after",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "any-pointer-coarse",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "any-pointer-fine",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "any-pointer-none",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "backdrop",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "before",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "contrast-less",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "contrast-more",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "details-content",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "file",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "forced-colors",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "in",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "inverted-colors",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "landscape",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "marker",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "noscript",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "nth",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "nth-last",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "nth-last-of-type",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "nth-of-type",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "orientation",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "pointer-coarse",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "pointer-fine",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "pointer-none",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "portrait",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "prefers-color-scheme",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "prefers-contrast",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "prefers-reduced-motion",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "print",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "scripting",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "selection",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
    StyleVariantContract {
        prefix: "starting",
        property: "",
        dependency: StyleCatalogDependency::State,
        required_capability: StyleCapabilityRequirement::None,
        unknown_policy: StyleContextUnknownPolicy::Inactive,
        generation: StyleContextGeneration::Frame,
        supported: false,
        support_reason: Some("no executable terminal selector or media-query route exists"),
        dependencies: STATE_DEPENDENCIES,
    },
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

/// Exact accepted `StyleIR` utility inventory.
pub const STYLE_UTILITY_INVENTORY: &[StyleUtilityContract] = &[
    StyleUtilityContract { utility: "row", properties: &["direction"], values: &["row"] },
    StyleUtilityContract { utility: "col", properties: &["direction"], values: &["column"] },
    StyleUtilityContract { utility: "grow", properties: &["flex-grow"], values: &[] },
    StyleUtilityContract { utility: "gap-<length>", properties: &["gap"], values: &[] },
    StyleUtilityContract { utility: "p-<length>", properties: &["padding"], values: &[] },
    StyleUtilityContract { utility: "w-<length>", properties: &["width"], values: &[] },
    StyleUtilityContract { utility: "h-<length>", properties: &["height"], values: &[] },
    StyleUtilityContract { utility: "min-w-<length>", properties: &["min-width"], values: &[] },
    StyleUtilityContract { utility: "min-h-<length>", properties: &["min-height"], values: &[] },
    StyleUtilityContract { utility: "overflow-clip", properties: &["overflow"], values: &["clip"] },
    StyleUtilityContract {
        utility: "overflow-hidden",
        properties: &["overflow"],
        values: &["hidden"],
    },
    StyleUtilityContract {
        utility: "overflow-scroll",
        properties: &["overflow"],
        values: &["scroll"],
    },
    StyleUtilityContract {
        utility: "overflow-visible",
        properties: &["overflow"],
        values: &["visible"],
    },
    StyleUtilityContract {
        utility: "justify-start",
        properties: &["justify-content"],
        values: &["start"],
    },
    StyleUtilityContract {
        utility: "justify-center",
        properties: &["justify-content"],
        values: &["center"],
    },
    StyleUtilityContract {
        utility: "justify-end",
        properties: &["justify-content"],
        values: &["end"],
    },
    StyleUtilityContract {
        utility: "justify-between",
        properties: &["justify-content"],
        values: &["space-between"],
    },
    StyleUtilityContract {
        utility: "justify-around",
        properties: &["justify-content"],
        values: &["space-around"],
    },
    StyleUtilityContract {
        utility: "justify-evenly",
        properties: &["justify-content"],
        values: &["space-evenly"],
    },
    StyleUtilityContract {
        utility: "items-start",
        properties: &["align-items"],
        values: &["start"],
    },
    StyleUtilityContract {
        utility: "items-center",
        properties: &["align-items"],
        values: &["center"],
    },
    StyleUtilityContract { utility: "items-end", properties: &["align-items"], values: &["end"] },
    StyleUtilityContract {
        utility: "items-stretch",
        properties: &["align-items"],
        values: &["stretch"],
    },
    StyleUtilityContract { utility: "bold", properties: &["font-weight"], values: &["bold"] },
    StyleUtilityContract { utility: "font-bold", properties: &["font-weight"], values: &["bold"] },
    StyleUtilityContract { utility: "italic", properties: &["font-style"], values: &["italic"] },
    StyleUtilityContract {
        utility: "underline",
        properties: &["text-decoration"],
        values: &["underline"],
    },
    StyleUtilityContract {
        utility: "truncate",
        properties: &["text-overflow"],
        values: &["ellipsis"],
    },
    StyleUtilityContract { utility: "text-left", properties: &["text-align"], values: &["start"] },
    StyleUtilityContract {
        utility: "text-center",
        properties: &["text-align"],
        values: &["center"],
    },
    StyleUtilityContract { utility: "text-right", properties: &["text-align"], values: &["end"] },
    StyleUtilityContract { utility: "text-start", properties: &["text-align"], values: &["start"] },
    StyleUtilityContract { utility: "text-end", properties: &["text-align"], values: &["end"] },
    StyleUtilityContract { utility: "selectable", properties: &["selectable"], values: &["true"] },
    StyleUtilityContract { utility: "fg-<color>", properties: &["color"], values: &[] },
    StyleUtilityContract { utility: "text-<color>", properties: &["color"], values: &[] },
    StyleUtilityContract { utility: "bg-<color>", properties: &["background-color"], values: &[] },
    StyleUtilityContract { utility: "border-<color>", properties: &["border-color"], values: &[] },
    StyleUtilityContract { utility: "border", properties: &["border-width"], values: &["1"] },
    StyleUtilityContract { utility: "border-0", properties: &["border-width"], values: &["0"] },
    StyleUtilityContract { utility: "border-1", properties: &["border-width"], values: &["1"] },
    StyleUtilityContract { utility: "border-2", properties: &["border-width"], values: &["2"] },
    StyleUtilityContract { utility: "border-4", properties: &["border-width"], values: &["4"] },
    StyleUtilityContract { utility: "border-8", properties: &["border-width"], values: &["8"] },
    StyleUtilityContract {
        utility: "border-x",
        properties: &["border-left-width", "border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-x-0",
        properties: &["border-left-width", "border-right-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-x-1",
        properties: &["border-left-width", "border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-x-2",
        properties: &["border-left-width", "border-right-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-x-4",
        properties: &["border-left-width", "border-right-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-x-8",
        properties: &["border-left-width", "border-right-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-y",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-y-0",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-y-1",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-y-2",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-y-4",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-y-8",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["8"],
    },
    StyleUtilityContract { utility: "border-t", properties: &["border-top-width"], values: &["1"] },
    StyleUtilityContract {
        utility: "border-t-0",
        properties: &["border-top-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-t-1",
        properties: &["border-top-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-t-2",
        properties: &["border-top-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-t-4",
        properties: &["border-top-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-t-8",
        properties: &["border-top-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-r",
        properties: &["border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-r-0",
        properties: &["border-right-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-r-1",
        properties: &["border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-r-2",
        properties: &["border-right-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-r-4",
        properties: &["border-right-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-r-8",
        properties: &["border-right-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-b",
        properties: &["border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-b-0",
        properties: &["border-bottom-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-b-1",
        properties: &["border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-b-2",
        properties: &["border-bottom-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-b-4",
        properties: &["border-bottom-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-b-8",
        properties: &["border-bottom-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-l",
        properties: &["border-left-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-l-0",
        properties: &["border-left-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-l-1",
        properties: &["border-left-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-l-2",
        properties: &["border-left-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-l-4",
        properties: &["border-left-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-l-8",
        properties: &["border-left-width"],
        values: &["8"],
    },
    StyleUtilityContract { utility: "opacity-<percent>", properties: &["opacity"], values: &[] },
    StyleUtilityContract {
        utility: "rounded-<cells>",
        properties: &["border-radius"],
        values: &[],
    },
    StyleUtilityContract { utility: "disabled", properties: &["disabled"], values: &["true"] },
    StyleUtilityContract { utility: "ring-<cells>", properties: &["outline-width"], values: &[] },
    StyleUtilityContract { utility: "ring-<color>", properties: &["outline-color"], values: &[] },
    StyleUtilityContract { utility: "focusable", properties: &["focusable"], values: &["true"] },
    StyleUtilityContract {
        utility: "pointer-events-auto",
        properties: &["pointer-events"],
        values: &["auto"],
    },
    StyleUtilityContract {
        utility: "pointer-events-none",
        properties: &["pointer-events"],
        values: &["none"],
    },
];

/// A closed family of `StyleIR` properties.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePropertyFamily {
    /// Width, height, min/max, display, and box-sizing properties.
    Sizing,
    /// Flow, flex, positioning, and alignment properties.
    Flow,
    /// Grid track and placement properties.
    Grid,
    /// Margin, padding, and inter-item spacing properties.
    Spacing,
    /// Clipping and terminal scroll-region properties.
    Overflow,
    /// Terminal-safe text measurement and typography properties.
    Typography,
    /// Native cell metrics, glyph policy, and selection properties.
    TerminalCell,
    /// Cell-representable border geometry and color properties.
    Border,
    /// Native caret and terminal cursor properties.
    Cursor,
    /// Cross-backend colors and visual paint intents.
    Paint,
    /// Local interaction state and pointer policy.
    Interaction,
    /// Viewport and container query inputs.
    Responsive,
    /// Feature-level terminal capability observations.
    Capability,
    /// Transport and multiplexer route observations.
    Route,
    /// Bounded transition and animation declarations.
    Motion,
}

impl StylePropertyFamily {
    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sizing => "sizing",
            Self::Flow => "flow",
            Self::Grid => "grid",
            Self::Spacing => "spacing",
            Self::Overflow => "overflow",
            Self::Typography => "typography",
            Self::TerminalCell => "terminal-cell",
            Self::Border => "border",
            Self::Cursor => "cursor",
            Self::Paint => "paint",
            Self::Interaction => "interaction",
            Self::Responsive => "responsive",
            Self::Capability => "capability",
            Self::Route => "route",
            Self::Motion => "motion",
        }
    }
}

/// Semantic terminal color default used when a concrete RGBA value would lose
/// the terminal's configured default or a theme token.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleColor {
    /// Use the terminal's current default foreground/background color.
    TerminalDefault,
    /// Resolve a named theme token through the Rust style resolver.
    Token(&'static str),
}

impl Default for StyleColor {
    fn default() -> Self {
        Self::TerminalDefault
    }
}

impl StyleColor {
    /// Return the stable manifest spelling.
    pub fn as_str(self) -> String {
        match self {
            Self::TerminalDefault => String::from("terminal-default"),
            Self::Token(token) => format!("token:{token}"),
        }
    }

    /// Return the complete semantic color reference.
    pub fn manifest_value(self) -> String {
        self.as_str()
    }

    /// Return the referenced token, when this is a token color.
    pub const fn token(self) -> Option<&'static str> {
        match self {
            Self::TerminalDefault => None,
            Self::Token(token) => Some(token),
        }
    }
}

/// Work invalidated when a property changes.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleInvalidation {
    /// No retained work is invalidated. Used for explicit unsupported values.
    None,
    /// Layout geometry must be recomputed.
    Layout,
    /// Text measurement or wrapping must be recomputed.
    Text,
    /// Cell or paint materialization must be recomputed.
    Paint,
    /// Layout and text measurement both depend on the value.
    LayoutText,
    /// Layout and paint both depend on the value.
    LayoutPaint,
    /// Text and paint both depend on the value.
    TextPaint,
    /// Accessibility and pointer geometry both depend on the value.
    SemanticsHitTest,
    /// Paint, accessibility, and pointer geometry all depend on the value.
    PaintSemanticsHitTest,
    /// Layout, text, and paint all depend on the value.
    LayoutTextPaint,
    /// A runtime context predicate can affect every retained result.
    AllContext,
}

impl StyleInvalidation {
    /// Return the retained invalidation flags for this class.
    pub const fn flags(self) -> DirtyFlags {
        match self {
            Self::None => DirtyFlags::NONE,
            Self::Layout => DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST),
            Self::Text => DirtyFlags::TEXT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST),
            Self::Paint => DirtyFlags::PAINT,
            Self::LayoutText | Self::LayoutTextPaint => DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::HIT_TEST),
            Self::LayoutPaint => {
                DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST)
            }
            Self::TextPaint => {
                DirtyFlags::TEXT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST)
            }
            Self::SemanticsHitTest => DirtyFlags::SEMANTICS.union(DirtyFlags::HIT_TEST),
            Self::PaintSemanticsHitTest => {
                DirtyFlags::PAINT.union(DirtyFlags::SEMANTICS).union(DirtyFlags::HIT_TEST)
            }
            Self::AllContext => DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::SEMANTICS)
                .union(DirtyFlags::HIT_TEST),
        }
    }

    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Layout => "layout",
            Self::Text => "text",
            Self::Paint => "paint",
            Self::LayoutText => "layout-text",
            Self::LayoutPaint => "layout-paint",
            Self::TextPaint => "text-paint",
            Self::SemanticsHitTest => "semantics-hit-test",
            Self::PaintSemanticsHitTest => "paint-semantics-hit-test",
            Self::LayoutTextPaint => "layout-text-paint",
            Self::AllContext => "layout-text-paint-semantics-hit-test",
        }
    }
}

/// Alias emphasizing that an invalidation value is a property class.
pub type StyleInvalidationClass = StyleInvalidation;

impl From<StyleInvalidation> for DirtyFlags {
    fn from(value: StyleInvalidation) -> Self {
        value.flags()
    }
}

/// Minimum independently observed capability needed for the strongest
/// lowering of one accepted property.  The value is a feature predicate, not
/// a terminal-brand check; lower tiers use the entry's fallback category.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCapabilityRequirement {
    /// The property is representable by the ordinary cell path.
    #[default]
    None,
    /// Direct truecolor output is useful for the requested value.
    TrueColor,
    /// Pointer/mouse evidence is required to evaluate the state.
    Mouse,
    /// Measured cell and window pixel dimensions are required.
    PixelGeometry,
    /// Synchronized output is required for the strongest update behavior.
    SynchronizedOutput,
    /// A static media transfer path is required.
    Media,
    /// Alpha, clipping, or stacking requires composited media.
    CompositedMedia,
    /// Placement updates or animation require interactive graphics.
    InteractiveGraphics,
    /// The property is meaningful only on an explicitly observed remote route.
    RemoteSession,
}

impl StyleCapabilityRequirement {
    /// Every capability predicate in deterministic manifest order.
    pub const ALL: [Self; 9] = [
        Self::None,
        Self::TrueColor,
        Self::Mouse,
        Self::PixelGeometry,
        Self::SynchronizedOutput,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
        Self::RemoteSession,
    ];

    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::TrueColor => "truecolor",
            Self::Mouse => "mouse",
            Self::PixelGeometry => "pixel-geometry",
            Self::SynchronizedOutput => "synchronized-output",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
            Self::RemoteSession => "remote-session",
        }
    }
}

/// Compatibility spelling for callers that call the field a capability.
pub type StyleCapability = StyleCapabilityRequirement;

/// Compatibility spelling for callers that call fallback the degradation
/// category.
pub type StyleDegradationCategory = StyleFallbackCategory;

/// Whether a catalog entry is accepted by SyTUI or is retained only as an
/// explicit diagnostic boundary for a browser/document property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleSupport {
    /// The property has a SyTUI-defined meaning.
    Accepted,
    /// The property is intentionally not implemented by the terminal engine.
    Unsupported(String),
}

impl StyleSupport {
    /// Return whether this entry has a SyTUI-defined meaning.
    pub const fn is_supported(&self) -> bool {
        matches!(self, Self::Accepted)
    }

    /// Return the stable support category.
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Unsupported(_) => "unsupported",
        }
    }

    /// Return the explicit unsupported reason, when present.
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Accepted => None,
            Self::Unsupported(reason) => Some(reason),
        }
    }
}

/// Additional value restriction applied by the `StyleIR` catalog.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCatalogValuePolicy {
    /// The registry schema is sufficient for this property.
    Registry,
    /// Spacing lengths may be fixed cells or percentages, but not auto/flex.
    FixedPercentLength,
    /// Positioning lengths may be fixed cells, percentages, or auto values.
    PositionLength,
    /// Border/offset lengths are fixed cell values only.
    FixedLength,
    /// Text is parsed as a bounded grid track list.
    GridTrackList,
    /// Fractions must be strictly positive.
    PositiveFraction,
    /// Bounded terminal gradient source syntax.
    Gradient,
    /// Bounded terminal shadow source syntax.
    Shadow,
    /// Bounded transform source syntax.
    Transform,
    /// Bounded transition property list syntax.
    TransitionProperty,
    /// Bounded animation identifier syntax.
    AnimationName,
}

impl StyleCatalogValuePolicy {
    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Registry => "registry",
            Self::FixedPercentLength => "fixed-percent-length",
            Self::PositionLength => "position-length",
            Self::FixedLength => "fixed-length",
            Self::GridTrackList => "grid-track-list",
            Self::PositiveFraction => "positive-fraction",
            Self::Gradient => "gradient",
            Self::Shadow => "shadow",
            Self::Transform => "transform",
            Self::TransitionProperty => "transition-property",
            Self::AnimationName => "animation-name",
        }
    }
}

/// Highest rendering tier currently executable for one style property.
///
/// The graphics variants are part of the closed vocabulary so a future
/// lowering can extend the manifest without changing its shape. The
/// canonical catalog intentionally uses only `Cell`, `EnhancedCell`, and
/// `Unsupported` until a style-to-`PaintIR` lowering exists.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePaintRichOutcome {
    /// The property is represented by the portable cell path.
    Cell,
    /// The property needs the enhanced cell path, but no graphics protocol.
    EnhancedCell,
    /// A bounded static media lowering represents the property.
    Media,
    /// A bounded composited-media lowering represents the property.
    CompositedMedia,
    /// A placement-aware interactive graphics lowering represents the property.
    InteractiveGraphics,
    /// No current rich lowering accepts the property.
    Unsupported,
}

impl StylePaintRichOutcome {
    /// Every rich outcome in stable tier order.
    pub const ALL: [Self; 6] = [
        Self::Cell,
        Self::EnhancedCell,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
        Self::Unsupported,
    ];

    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cell => "cell",
            Self::EnhancedCell => "enhanced-cell",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
            Self::Unsupported => "unsupported",
        }
    }

    /// Return whether a current lowering exists.
    pub const fn is_supported(self) -> bool {
        !matches!(self, Self::Unsupported)
    }

    /// Return whether the outcome uses an optional graphics tier.
    pub const fn is_graphics(self) -> bool {
        matches!(self, Self::Media | Self::CompositedMedia | Self::InteractiveGraphics)
    }
}

/// Cell-tier result for one style property.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePaintCellOutcome {
    /// The value is represented directly without changing its meaning.
    Direct,
    /// The value is retained through a deterministic visual approximation.
    Approximation,
    /// No safe cell representation is available.
    Unsupported,
}

impl StylePaintCellOutcome {
    /// Every cell outcome in stable order.
    pub const ALL: [Self; 3] = [Self::Direct, Self::Approximation, Self::Unsupported];

    /// Return the stable manifest spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Approximation => "approximation",
            Self::Unsupported => "unsupported",
        }
    }

    /// Return whether the cell tier can represent the value.
    pub const fn is_supported(self) -> bool {
        !matches!(self, Self::Unsupported)
    }

    /// Return whether the cell result intentionally approximates the value.
    pub const fn is_approximation(self) -> bool {
        matches!(self, Self::Approximation)
    }
}

/// Stable reason code explaining a style-to-paint lowering decision.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePaintReasonCode {
    /// The value is represented directly by cells.
    DirectCell,
    /// Rounded geometry is represented by the cell fallback.
    RoundedCellApproximation,
    /// Opacity is preblended against the cell backdrop.
    OpacityCellApproximation,
    /// Text decoration/style is represented by terminal attributes.
    TextCellApproximation,
    /// Focus rings use the enhanced cell border/glyph approximation.
    FocusRingCellApproximation,
    /// The style gradient value has no current typed rich lowering.
    GradientUnavailable,
    /// The style shadow value has no current typed rich lowering.
    ShadowUnavailable,
    /// The style transform value has no current typed rich lowering.
    TransformUnavailable,
    /// Motion declarations have no current typed runtime timeline.
    AnimationUnavailable,
    /// The property is not part of the executable `StyleIR` subset.
    UnsupportedProperty,
}

impl StylePaintReasonCode {
    /// Every reason code in stable declaration order.
    pub const ALL: [Self; 10] = [
        Self::DirectCell,
        Self::RoundedCellApproximation,
        Self::OpacityCellApproximation,
        Self::TextCellApproximation,
        Self::FocusRingCellApproximation,
        Self::GradientUnavailable,
        Self::ShadowUnavailable,
        Self::TransformUnavailable,
        Self::AnimationUnavailable,
        Self::UnsupportedProperty,
    ];

    /// Return the stable machine-readable code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DirectCell => "direct-cell",
            Self::RoundedCellApproximation => "rounded-cell-approximation",
            Self::OpacityCellApproximation => "opacity-cell-approximation",
            Self::TextCellApproximation => "text-cell-approximation",
            Self::FocusRingCellApproximation => "focus-ring-cell-approximation",
            Self::GradientUnavailable => "gradient-unavailable",
            Self::ShadowUnavailable => "shadow-unavailable",
            Self::TransformUnavailable => "transform-unavailable",
            Self::AnimationUnavailable => "animation-unavailable",
            Self::UnsupportedProperty => "unsupported-property",
        }
    }

    /// Return the bounded human-readable explanation for this code.
    pub const fn explanation(self) -> &'static str {
        match self {
            Self::DirectCell => "represented directly by terminal cells",
            Self::RoundedCellApproximation => {
                "rounded geometry uses the deterministic cell approximation"
            }
            Self::OpacityCellApproximation => {
                "opacity is preblended or quantized against the owned cell backdrop"
            }
            Self::TextCellApproximation => {
                "text styling uses the terminal attribute or glyph approximation"
            }
            Self::FocusRingCellApproximation => {
                "focus decoration uses the enhanced-cell border and glyph approximation"
            }
            Self::GradientUnavailable => {
                "style gradient syntax has no current typed rich PaintIR lowering"
            }
            Self::ShadowUnavailable => {
                "style shadow syntax has no current typed rich PaintIR lowering"
            }
            Self::TransformUnavailable => {
                "style transform syntax has no current typed rich PaintIR lowering"
            }
            Self::AnimationUnavailable => {
                "style animation syntax has no current typed runtime timeline"
            }
            Self::UnsupportedProperty => {
                "the property is outside the executable StyleIR paint subset"
            }
        }
    }

    /// Alias for [`Self::as_str`] used by diagnostic consumers.
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// Complete style-to-paint lowering coverage for one catalog entry.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StylePaintDegradation {
    rich: StylePaintRichOutcome,
    cell: StylePaintCellOutcome,
    capability: StyleCapabilityRequirement,
    reason: StylePaintReasonCode,
}

impl StylePaintDegradation {
    /// Construct one explicit lowering record.
    pub const fn new(
        rich: StylePaintRichOutcome,
        cell: StylePaintCellOutcome,
        capability: StyleCapabilityRequirement,
        reason: StylePaintReasonCode,
    ) -> Self {
        Self { rich, cell, capability, reason }
    }

    /// Return the highest executable rich outcome.
    pub const fn rich(self) -> StylePaintRichOutcome {
        self.rich
    }

    /// Alias for [`Self::rich`] used by manifest consumers.
    pub const fn rich_outcome(self) -> StylePaintRichOutcome {
        self.rich()
    }

    /// Return the safe cell-tier result.
    pub const fn cell(self) -> StylePaintCellOutcome {
        self.cell
    }

    /// Alias for [`Self::cell`] used by manifest consumers.
    pub const fn cell_outcome(self) -> StylePaintCellOutcome {
        self.cell()
    }

    /// Return the capability predicate required by the rich outcome.
    pub const fn capability(self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Alias for [`Self::capability`] used by requirement consumers.
    pub const fn required_capability(self) -> StyleCapabilityRequirement {
        self.capability()
    }

    /// Return the stable reason enum.
    pub const fn reason(self) -> StylePaintReasonCode {
        self.reason
    }

    /// Return the stable reason code spelling.
    pub const fn reason_code(self) -> &'static str {
        self.reason.as_str()
    }

    /// Return the bounded explanation for the lowering decision.
    pub const fn reason_text(self) -> &'static str {
        self.reason.explanation()
    }
}

/// Compatibility spelling for rich style outcomes.
pub type StyleRichOutcome = StylePaintRichOutcome;
/// Compatibility spelling for cell style outcomes.
pub type StyleCellOutcome = StylePaintCellOutcome;
/// Compatibility spelling for style degradation records.
pub type StylePaintCoverage = StylePaintDegradation;

/// Complete catalog metadata for one `StyleIR` property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCatalogEntry {
    metadata: StyleRegistryEntry,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    support: StyleSupport,
    value_policy: StyleCatalogValuePolicy,
    capability: StyleCapabilityRequirement,
    degradation_reason: String,
    paint_degradation: StylePaintDegradation,
}

impl StyleCatalogEntry {
    /// Construct one catalog entry from validated registry metadata.
    pub fn new(
        metadata: StyleRegistryEntry,
        family: StylePropertyFamily,
        invalidation: StyleInvalidation,
        support: StyleSupport,
    ) -> Self {
        let value_policy = value_policy_for(metadata.name());
        let capability = if matches!(&support, StyleSupport::Unsupported(_)) {
            StyleCapabilityRequirement::None
        } else {
            capability_for(metadata.name())
        };
        let degradation_reason = match &support {
            StyleSupport::Accepted => degradation_reason_for(metadata.name(), metadata.fallback()),
            StyleSupport::Unsupported(reason) => reason.as_str(),
        }
        .to_owned();
        let paint_degradation =
            paint_degradation_for(metadata.name(), &support, metadata.fallback(), capability);
        let external = metadata.namespace() != STYLE_CORE_NAMESPACE;
        let access = if external { metadata.access() } else { access_for(metadata.name()) };
        let dependency =
            if external { metadata.dependency() } else { dependency_for(metadata.name()) };
        let unknown_policy = if external {
            metadata.unknown_policy()
        } else if access == StyleCatalogAccess::ContextOnly {
            StyleContextUnknownPolicy::Inactive
        } else {
            StyleContextUnknownPolicy::NotApplicable
        };
        let generation = if external { metadata.generation() } else { generation_for(dependency) };
        let metadata = if external {
            metadata
        } else {
            metadata.with_context_unchecked(access, dependency, unknown_policy, generation)
        };
        let invalidation = if access == StyleCatalogAccess::ContextOnly {
            StyleInvalidation::AllContext
        } else {
            invalidation
        };
        Self {
            metadata,
            family,
            invalidation,
            support,
            value_policy,
            capability,
            degradation_reason,
            paint_degradation,
        }
    }

    /// Return the underlying canonical registry metadata.
    pub const fn metadata(&self) -> &StyleRegistryEntry {
        &self.metadata
    }

    /// Alias for [`Self::metadata`].
    pub const fn entry(&self) -> &StyleRegistryEntry {
        self.metadata()
    }

    /// Return the stable property identity.
    pub const fn id(&self) -> StylePropertyId {
        self.metadata.id()
    }

    /// Return the owning namespace.
    pub fn namespace(&self) -> &str {
        self.metadata.namespace()
    }

    /// Return the canonical property name.
    pub fn name(&self) -> &str {
        self.metadata.name()
    }

    /// Return the typed value schema.
    pub fn value_type(&self) -> &StyleValueType {
        self.metadata.value_type()
    }

    /// Return the typed default value.
    pub fn initial_value(&self) -> &StyleValue {
        self.metadata.initial_value()
    }

    /// Alias for [`Self::initial_value`] used by style resolution callers.
    pub fn default_value(&self) -> &StyleValue {
        self.initial_value()
    }

    /// Return the inheritance rule.
    pub const fn inheritance(&self) -> StyleInheritance {
        self.metadata.inheritance()
    }

    /// Return the lower-tier fallback category.
    pub const fn fallback(&self) -> StyleFallbackCategory {
        self.metadata.fallback()
    }

    /// Return the strongest independently observed capability needed by the
    /// property before its lower-tier fallback is selected.
    pub const fn capability(&self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Alias for [`Self::capability`] used by requirement-oriented callers.
    pub const fn required_capability(&self) -> StyleCapabilityRequirement {
        self.capability()
    }

    /// Explicitly named alias for manifest and compiler consumers.
    pub const fn capability_requirement(&self) -> StyleCapabilityRequirement {
        self.capability()
    }

    /// Return whether this property can be set by a frontend.
    pub const fn access(&self) -> StyleCatalogAccess {
        self.metadata.access()
    }

    /// Return whether this property is an authorable style setter.
    pub const fn is_authorable(&self) -> bool {
        matches!(self.access(), StyleCatalogAccess::Authorable)
    }

    /// Compatibility spelling for setter-facing consumers.
    pub const fn is_settable(&self) -> bool {
        self.is_authorable()
    }

    /// Return whether this property is supplied by the runtime context.
    pub const fn is_context_only(&self) -> bool {
        matches!(self.access(), StyleCatalogAccess::ContextOnly)
    }

    /// Return the runtime dependency consulted by this property or predicate.
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.metadata.dependency()
    }

    /// Return the fail-closed policy for unknown runtime evidence.
    pub const fn unknown_policy(&self) -> StyleContextUnknownPolicy {
        self.metadata.unknown_policy()
    }

    /// Return the generation scope that invalidates runtime evidence.
    pub const fn generation(&self) -> StyleContextGeneration {
        self.metadata.generation()
    }

    /// Return semantic terminal-default/token metadata for a color property.
    pub fn semantic_color(&self) -> Option<StyleColor> {
        match self.initial_value() {
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault) => {
                Some(StyleColor::TerminalDefault)
            }
            StyleValue::SemanticColor(StyleSemanticColor::Token(token)) if token == "canvas" => {
                Some(StyleColor::Token("canvas"))
            }
            _ => None,
        }
    }

    /// Alias for [`Self::semantic_color`] used by default-resolution callers.
    pub fn semantic_default(&self) -> Option<StyleColor> {
        self.semantic_color()
    }

    /// Return the deterministic explanation for the lower-tier degradation.
    pub fn degradation_reason(&self) -> &str {
        &self.degradation_reason
    }

    /// Alias for [`Self::degradation_reason`] used by fallback callers.
    pub fn fallback_reason(&self) -> &str {
        self.degradation_reason()
    }

    /// Return the complete style-to-paint lowering coverage record.
    pub const fn paint_degradation(&self) -> StylePaintDegradation {
        self.paint_degradation
    }

    /// Alias for [`Self::paint_degradation`] used by coverage consumers.
    pub const fn paint_coverage(&self) -> StylePaintDegradation {
        self.paint_degradation()
    }

    /// Return the highest executable rich lowering tier.
    pub const fn rich_outcome(&self) -> StylePaintRichOutcome {
        self.paint_degradation.rich()
    }

    /// Return the safe cell-tier lowering outcome.
    pub const fn cell_outcome(&self) -> StylePaintCellOutcome {
        self.paint_degradation.cell()
    }

    /// Return the stable style-to-paint reason code.
    pub const fn degradation_code(&self) -> &'static str {
        self.paint_degradation.reason_code()
    }

    /// Return the typed style-to-paint reason code.
    pub const fn paint_reason_code(&self) -> StylePaintReasonCode {
        self.paint_degradation.reason()
    }

    /// Return the lower-tier degradation category.
    pub const fn degradation(&self) -> StyleFallbackCategory {
        self.fallback()
    }

    /// Explicitly named alias for manifest and compiler consumers.
    pub const fn degradation_category(&self) -> StyleFallbackCategory {
        self.degradation()
    }

    /// Return the property family.
    pub const fn family(&self) -> StylePropertyFamily {
        self.family
    }

    /// Alias for [`Self::family`] used by property inspection callers.
    pub const fn property_family(&self) -> StylePropertyFamily {
        self.family()
    }

    /// Return the invalidation class.
    pub const fn invalidation(&self) -> StyleInvalidation {
        self.invalidation
    }

    /// Alias for [`Self::invalidation`] used by invalidation callers.
    pub const fn invalidation_class(&self) -> StyleInvalidation {
        self.invalidation()
    }

    /// Return the retained invalidation flags.
    pub const fn dirty_flags(&self) -> DirtyFlags {
        self.invalidation.flags()
    }

    /// Return the closed invalidation dependency closure in stable order.
    pub fn invalidation_flags(&self) -> impl Iterator<Item = &'static str> {
        self.dirty_flags().iter().map(invalidation_flag)
    }

    /// Return support status and, for unsupported entries, the reason.
    pub fn support(&self) -> &StyleSupport {
        &self.support
    }

    /// Return whether this entry is accepted by SyTUI.
    pub const fn is_supported(&self) -> bool {
        self.support.is_supported()
    }

    /// Return whether this entry is an explicit unsupported boundary.
    pub const fn is_unsupported(&self) -> bool {
        !self.is_supported()
    }

    /// Return the unsupported reason, when this entry is not accepted.
    pub fn unsupported_reason(&self) -> Option<&str> {
        self.support.reason()
    }

    /// Return the explicit support reason for an unsupported entry.
    pub fn support_reason(&self) -> Option<&str> {
        self.unsupported_reason()
    }

    /// Return the catalog-specific value restriction.
    pub const fn value_policy(&self) -> StyleCatalogValuePolicy {
        self.value_policy
    }

    /// Validate a candidate value against the registry and catalog policy.
    ///
    /// # Errors
    ///
    /// Returns an error when the value does not satisfy the property's closed
    /// schema or its family-specific restriction.
    pub fn validate_value(&self, value: &StyleValue) -> Result<(), StyleRegistryError> {
        self.metadata.validate_value(value)?;
        match self.value_policy {
            StyleCatalogValuePolicy::Registry => Ok(()),
            StyleCatalogValuePolicy::FixedPercentLength => match value {
                StyleValue::Length(LayoutLength::Fixed(_) | LayoutLength::Percent(_)) => Ok(()),
                StyleValue::Length(_) => Err(StyleRegistryError::new_for_catalog(
                    "style spacing or offset requires fixed or percent length",
                )),
                _ => Err(StyleRegistryError::new_for_catalog(
                    "style spacing or offset requires a length value",
                )),
            },
            StyleCatalogValuePolicy::PositionLength => match value {
                StyleValue::Length(
                    LayoutLength::Fixed(_) | LayoutLength::Percent(_) | LayoutLength::Auto,
                ) => Ok(()),
                StyleValue::Length(_) => Err(StyleRegistryError::new_for_catalog(
                    "style positioning requires fixed, percent, or auto length",
                )),
                _ => Err(StyleRegistryError::new_for_catalog(
                    "style positioning requires a length value",
                )),
            },
            StyleCatalogValuePolicy::FixedLength => match value {
                StyleValue::Length(LayoutLength::Fixed(_)) => Ok(()),
                StyleValue::Length(_) => Err(StyleRegistryError::new_for_catalog(
                    "style border requires fixed cell length",
                )),
                _ => {
                    Err(StyleRegistryError::new_for_catalog("style border requires a length value"))
                }
            },
            StyleCatalogValuePolicy::GridTrackList => match value {
                StyleValue::Text(value) => validate_grid_track_list(value),
                _ => Err(StyleRegistryError::new_for_catalog(
                    "grid track properties require text syntax",
                )),
            },
            StyleCatalogValuePolicy::PositiveFraction => match value {
                StyleValue::Fraction { numerator, denominator }
                    if *numerator > 0 && *denominator > 0 =>
                {
                    Ok(())
                }
                _ => Err(StyleRegistryError::new_for_catalog(
                    "aspect ratio must be a positive fraction",
                )),
            },
            StyleCatalogValuePolicy::Gradient => validate_paint_text(value, "gradient"),
            StyleCatalogValuePolicy::Shadow => validate_paint_text(value, "shadow"),
            StyleCatalogValuePolicy::Transform => validate_paint_text(value, "transform"),
            StyleCatalogValuePolicy::TransitionProperty => validate_transition_property(value),
            StyleCatalogValuePolicy::AnimationName => validate_animation_name(value),
        }
    }

    /// Validate a value submitted through a frontend setter.
    ///
    /// Runtime context predicates are intentionally read-only and cannot be
    /// authored even when their stored observation has a matching schema.
    ///
    /// # Errors
    ///
    /// Returns an error when this entry is unsupported, context-only, or the
    /// value does not satisfy its typed schema.
    pub fn validate_authorable_value(&self, value: &StyleValue) -> Result<(), StyleRegistryError> {
        if !self.is_authorable() || !self.is_supported() {
            return Err(StyleRegistryError::new_for_catalog(
                "unsupported or context-only style property cannot be set by a frontend",
            ));
        }
        self.validate_value(value)
    }
}

/// Canonical collection of `StyleIR` properties.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCatalog {
    revision: Revision,
    registry_revision: Revision,
    content_digest: u64,
    registry: StyleRegistry,
    entries: Vec<StyleCatalogEntry>,
}

impl StyleCatalog {
    /// Construct and validate a catalog over one registry revision.
    ///
    /// # Errors
    ///
    /// Returns an error when registry identities, schemas, or catalog metadata
    /// do not agree.
    pub fn new<I>(revision: Revision, entries: I) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
    {
        Self::new_with_registry_revision(revision, revision, entries)
    }

    /// Construct a catalog with independent catalog and registry revisions.
    ///
    /// # Errors
    ///
    /// Returns an error when registry identities, schemas, or catalog metadata
    /// do not agree.
    pub fn new_with_registry_revision<I>(
        revision: Revision,
        registry_revision: Revision,
        entries: I,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
    {
        Self::new_with_registry_revision_and_ranges(
            revision,
            registry_revision,
            entries,
            std::iter::empty(),
        )
    }

    /// Construct a catalog with explicit extension-property ranges.
    ///
    /// Extension entries remain subject to the same typed schemas, access
    /// modes, and registry ownership checks as core entries.
    ///
    /// # Errors
    ///
    /// Returns an error when entries or extension ranges conflict or exceed
    /// registry/catalog bounds.
    pub fn new_with_registry_revision_and_ranges<I, R>(
        revision: Revision,
        registry_revision: Revision,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
        R: IntoIterator<Item = crate::StyleExtensionRange>,
    {
        let mut iterator = entries.into_iter();
        let mut entries = Vec::new();
        for _ in 0..MAX_STYLE_REGISTRY_ENTRIES {
            let Some(entry) = iterator.next() else { break };
            entries.push(entry);
        }
        if iterator.next().is_some() {
            return Err(StyleRegistryError::new_for_catalog("style catalog entry limit exceeded"));
        }
        for entry in &entries {
            validate_catalog_support(entry)?;
            validate_catalog_context(entry)?;
            validate_paint_degradation(entry)?;
            entry.validate_value(entry.initial_value())?;
        }
        let registry = StyleRegistry::new(
            registry_revision,
            entries.iter().map(|entry| entry.metadata.clone()),
            extension_ranges,
        )?;
        entries.sort_unstable_by_key(StyleCatalogEntry::id);
        if entries.len() != registry.entries().len()
            || entries
                .iter()
                .zip(registry.entries())
                .any(|(catalog, metadata)| catalog.metadata() != metadata)
        {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog metadata does not match its canonical registry",
            ));
        }
        let content_digest = catalog_content_digest(&registry, &entries)?;
        let catalog = Self { revision, registry_revision, content_digest, registry, entries };
        validate_utility_inventory(&catalog)?;
        validate_variant_inventory(&catalog)?;
        Ok(catalog)
    }

    /// Add extension-owned catalog entries while retaining this catalog's
    /// revisions and canonical core metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when entries or extension ranges conflict or exceed
    /// registry/catalog bounds.
    pub fn with_extensions<I, R>(
        &self,
        entries: I,
        extension_ranges: R,
    ) -> Result<Self, StyleRegistryError>
    where
        I: IntoIterator<Item = StyleCatalogEntry>,
        R: IntoIterator<Item = crate::StyleExtensionRange>,
    {
        let mut combined = self.entries.clone();
        combined.extend(entries);
        let ranges = self.registry.extension_ranges().iter().cloned().chain(extension_ranges);
        Self::new_with_registry_revision_and_ranges(
            self.revision,
            self.registry_revision,
            combined,
            ranges,
        )
    }

    /// Return the catalog revision.
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the registry wire revision emitted for this catalog.
    pub const fn registry_revision(&self) -> Revision {
        self.registry_revision
    }

    /// Return the canonical digest of registry bytes and catalog metadata.
    pub const fn content_digest(&self) -> u64 {
        self.content_digest
    }

    /// Alias for [`Self::content_digest`].
    pub const fn digest(&self) -> u64 {
        self.content_digest()
    }

    /// Return the underlying canonical registry.
    pub const fn registry(&self) -> &StyleRegistry {
        &self.registry
    }

    /// Return entries in ascending stable identifier order.
    pub fn entries(&self) -> &[StyleCatalogEntry] {
        &self.entries
    }

    /// Alias for [`Self::entries`] used by registry consumers.
    pub fn properties(&self) -> &[StyleCatalogEntry] {
        self.entries()
    }

    /// Return the number of catalog entries.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether the catalog has no entries.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Look up a property by stable identifier.
    pub fn get(&self, id: StylePropertyId) -> Option<&StyleCatalogEntry> {
        self.entries
            .binary_search_by_key(&id, StyleCatalogEntry::id)
            .ok()
            .map(|index| &self.entries[index])
    }

    /// Look up a property by namespace and name.
    pub fn get_by_name(&self, namespace: &str, name: &str) -> Option<&StyleCatalogEntry> {
        self.entries.iter().find(|entry| entry.namespace() == namespace && entry.name() == name)
    }

    /// Return entries in one property family.
    pub fn family(&self, family: StylePropertyFamily) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(move |entry| entry.family() == family)
    }

    /// Alias for [`Self::family`] used by catalog inspection callers.
    pub fn entries_in_family(
        &self,
        family: StylePropertyFamily,
    ) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.family(family)
    }

    /// Return only supported properties that may be set by a frontend.
    pub fn authorable_properties(&self) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(|entry| entry.is_supported() && entry.is_authorable())
    }

    /// Return read-only runtime context properties.
    pub fn context_properties(&self) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(|entry| entry.is_context_only())
    }

    /// Return the exact accepted utility inventory for this catalog revision.
    pub fn utility_contracts(&self) -> &'static [StyleUtilityContract] {
        STYLE_UTILITY_INVENTORY
    }

    /// Resolve a utility spelling to its canonical property entry.
    pub fn property_for_utility(&self, utility: &str) -> Option<&StyleCatalogEntry> {
        let contract = STYLE_UTILITY_INVENTORY.iter().find(|contract| {
            contract.utility == utility || utility_matches_pattern(contract.utility, utility)
        })?;
        self.get_by_name(STYLE_CORE_NAMESPACE, contract.property())
            .filter(|entry| entry.is_supported() && entry.is_authorable())
    }

    /// Return the exact variant-prefix inventory and dependency contracts.
    pub fn variant_contracts(&self) -> &'static [StyleVariantContract] {
        STYLE_VARIANT_INVENTORY
    }

    /// Return explicitly unsupported entries.
    pub fn unsupported(&self) -> impl Iterator<Item = &StyleCatalogEntry> {
        self.entries.iter().filter(|entry| entry.is_unsupported())
    }

    /// Validate the catalog and its registry without mutating it.
    ///
    /// # Errors
    ///
    /// Returns an error when a registry entry or its catalog metadata is
    /// malformed or inconsistent.
    pub fn validate(&self) -> Result<(), StyleRegistryError> {
        self.registry.validate()?;
        if self.registry.revision() != self.registry_revision {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog registry revision differs from its registry",
            ));
        }
        for entry in &self.entries {
            validate_catalog_support(entry)?;
            validate_catalog_context(entry)?;
            validate_paint_degradation(entry)?;
            entry.validate_value(entry.initial_value())?;
        }
        if self.entries.len() != self.registry.entries().len()
            || self
                .entries
                .iter()
                .zip(self.registry.entries())
                .any(|(catalog, metadata)| catalog.metadata() != metadata)
        {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog metadata does not match its canonical registry",
            ));
        }
        if self.content_digest != catalog_content_digest(&self.registry, &self.entries)? {
            return Err(StyleRegistryError::new_for_catalog(
                "catalog content digest does not match its canonical metadata",
            ));
        }
        validate_utility_inventory(self)?;
        validate_variant_inventory(self)?;
        Ok(())
    }

    /// Return the canonical registry binary payload.
    ///
    /// # Errors
    ///
    /// Returns an error when registry validation or its byte budget fails.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, StyleRegistryError> {
        self.registry.canonical_bytes()
    }

    /// Generate deterministic frontend declarations including catalog fields.
    ///
    /// # Errors
    ///
    /// Returns an error when registry validation or the generated metadata
    /// budget fails.
    #[expect(
        clippy::too_many_lines,
        reason = "The generated declaration keeps every closed metadata field in one deterministic block."
    )]
    pub fn frontend_metadata(&self) -> Result<String, StyleRegistryError> {
        self.validate()?;
        let mut output = self.registry.frontend_metadata()?;
        let _ = writeln!(
            output,
            "export const STYLE_CATALOG_REVISION = {:?} as const;",
            self.revision.to_string()
        );
        let _ = writeln!(
            output,
            "export const STYLE_CATALOG_MANIFEST_DIGEST = {STYLE_CATALOG_MANIFEST_DIGEST:?} as const;"
        );
        output.push_str("export type StyleCatalogFamily = \"sizing\" | \"flow\" | \"grid\" | \"spacing\" | \"overflow\" | \"typography\" | \"terminal-cell\" | \"border\" | \"cursor\" | \"paint\" | \"interaction\" | \"responsive\" | \"capability\" | \"route\" | \"motion\";\n");
        output.push_str("export type StyleCatalogInvalidation = \"none\" | \"layout\" | \"text\" | \"paint\" | \"layout-text\" | \"layout-paint\" | \"text-paint\" | \"semantics-hit-test\" | \"paint-semantics-hit-test\" | \"layout-text-paint\" | \"layout-text-paint-semantics-hit-test\";\n");
        output.push_str("export type StyleCatalogInvalidationFlag = \"structural\" | \"layout\" | \"text\" | \"paint\" | \"semantics\" | \"hit-test\";\n");
        output.push_str("export type StyleCatalogValuePolicy = \"registry\" | \"fixed-percent-length\" | \"position-length\" | \"fixed-length\" | \"grid-track-list\" | \"positive-fraction\" | \"gradient\" | \"shadow\" | \"transform\" | \"transition-property\" | \"animation-name\";\n");
        output.push_str("export type StyleCatalogCapability = \"none\" | \"truecolor\" | \"mouse\" | \"pixel-geometry\" | \"synchronized-output\" | \"media\" | \"composited-media\" | \"interactive-graphics\" | \"remote-session\";\n");
        output.push_str("export type StyleCatalogDegradation = \"cell\" | \"enhanced-cell\" | \"media\" | \"composited-media\" | \"unsupported\";\n");
        output.push_str("export type StyleCatalogRichOutcome = \"cell\" | \"enhanced-cell\" | \"media\" | \"composited-media\" | \"interactive-graphics\" | \"unsupported\";\n");
        output.push_str("export type StyleCatalogCellOutcome = \"direct\" | \"approximation\" | \"unsupported\";\n");
        output.push_str("export type StyleCatalogDegradationCode = \"direct-cell\" | \"rounded-cell-approximation\" | \"opacity-cell-approximation\" | \"text-cell-approximation\" | \"focus-ring-cell-approximation\" | \"gradient-unavailable\" | \"shadow-unavailable\" | \"transform-unavailable\" | \"animation-unavailable\" | \"unsupported-property\";\n");
        output.push_str("export type StyleCatalogAccess = \"authorable\" | \"context-only\";\n");
        output.push_str("export type StyleCatalogDependency = \"none\" | \"state\" | \"viewport\" | \"container\" | \"capability\" | \"route\" | \"reduced-motion\";\n");
        output.push_str(
            "export type StyleCatalogUnknownPolicy = \"inactive\" | \"not-applicable\";\n",
        );
        output.push_str("export type StyleCatalogGeneration = \"static\" | \"frame\" | \"viewport\" | \"container\" | \"capability-profile\" | \"route-session\";\n");
        output.push_str(
            "export type StyleCatalogSemanticColor = \"terminal-default\" | `token:${string}`;\n",
        );
        output.push_str("export type StyleCatalogSupport = { readonly support: \"accepted\"; readonly unsupportedReason?: never } | { readonly support: \"unsupported\"; readonly unsupportedReason: string };\n");
        output.push_str("export type StyleCatalogPropertyMetadata = { readonly id: number; readonly name: string; readonly family: StyleCatalogFamily; readonly invalidation: StyleCatalogInvalidation; readonly invalidationFlags: readonly StyleCatalogInvalidationFlag[]; readonly valuePolicy: StyleCatalogValuePolicy; readonly capability: StyleCatalogCapability; readonly degradation: StyleCatalogDegradation; readonly degradationReason: string; readonly richOutcome: StyleCatalogRichOutcome; readonly cellOutcome: StyleCatalogCellOutcome; readonly degradationCode: StyleCatalogDegradationCode; readonly access: StyleCatalogAccess; readonly dependency: StyleCatalogDependency; readonly unknownPolicy: StyleCatalogUnknownPolicy; readonly generation: StyleCatalogGeneration; readonly semanticColor?: StyleCatalogSemanticColor } & StyleCatalogSupport;\n");
        output.push_str("export interface StyleUtilityContract { readonly utility: string; readonly properties: readonly string[]; readonly values: readonly string[] }\n");
        output.push_str("export interface StyleVariantContract { readonly prefix: string; readonly property: string; readonly dependency: StyleCatalogDependency; readonly requiredCapability: StyleCatalogCapability; readonly exactTier: boolean; readonly unknownPolicy: StyleCatalogUnknownPolicy; readonly generation: StyleCatalogGeneration; readonly supported: boolean; readonly supportReason?: string; readonly dependencies: readonly string[] }\n");
        output.push_str("export const STYLE_CATALOG_PROPERTIES = [\n");
        for entry in &self.entries {
            output.push_str("  { id: ");
            output.push_str(&entry.id().get().to_string());
            output.push_str(", name: ");
            output.push_str(&json_string(entry.name()));
            output.push_str(", family: \"");
            output.push_str(entry.family().as_str());
            output.push_str("\", invalidation: \"");
            output.push_str(entry.invalidation().as_str());
            output.push_str("\", invalidationFlags: [");
            output.push_str(
                &entry.invalidation_flags().map(json_string).collect::<Vec<_>>().join(", "),
            );
            output.push_str("], valuePolicy: \"");
            output.push_str(entry.value_policy().as_str());
            output.push_str("\", capability: \"");
            output.push_str(entry.capability().as_str());
            output.push_str("\", degradation: \"");
            output.push_str(match entry.degradation() {
                StyleFallbackCategory::CompositedMedia => "composited-media",
                StyleFallbackCategory::Media => "media",
                StyleFallbackCategory::EnhancedCell => "enhanced-cell",
                StyleFallbackCategory::Cell => "cell",
                StyleFallbackCategory::Unsupported => "unsupported",
            });
            output.push_str("\", degradationReason: ");
            output.push_str(&json_string(entry.degradation_reason()));
            output.push_str(", richOutcome: \"");
            output.push_str(entry.rich_outcome().as_str());
            output.push_str("\", cellOutcome: \"");
            output.push_str(entry.cell_outcome().as_str());
            output.push_str("\", degradationCode: \"");
            output.push_str(entry.degradation_code());
            output.push_str("\", access: \"");
            output.push_str(entry.access().as_str());
            output.push_str("\", dependency: \"");
            output.push_str(entry.dependency().as_str());
            output.push_str("\", unknownPolicy: \"");
            output.push_str(entry.unknown_policy().as_str());
            output.push_str("\", generation: \"");
            output.push_str(entry.generation().as_str());
            if let Some(color) = entry.semantic_color() {
                output.push_str("\", semanticColor: \"");
                output.push_str(&color.manifest_value());
            }
            output.push_str("\", support: \"");
            output.push_str(entry.support().as_str());
            if let Some(reason) = entry.unsupported_reason() {
                output.push_str("\", unsupportedReason: ");
                output.push_str(&json_string(reason));
            } else {
                output.push('"');
            }
            output.push_str(" },\n");
        }
        output.push_str("] as const;\n");
        output.push_str("export type StyleCatalogPropertyId = typeof STYLE_CATALOG_PROPERTIES[number][\"id\"];\n");
        output.push_str("export type StyleCatalogPropertyName = typeof STYLE_CATALOG_PROPERTIES[number][\"name\"];\n");
        output.push_str("export const STYLE_UTILITY_INVENTORY = [\n");
        for contract in STYLE_UTILITY_INVENTORY {
            output.push_str("  { utility: ");
            output.push_str(&json_string(contract.utility()));
            output.push_str(", properties: [");
            output.push_str(
                &contract
                    .properties()
                    .iter()
                    .map(|property| json_string(property))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
            output.push_str(", values: [");
            output.push_str(
                &contract
                    .values()
                    .iter()
                    .map(|value| json_string(value))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
            output.push_str("] },\n");
        }
        output.push_str("] as const;\n");
        output.push_str("export type StyleCatalogUtilityName = typeof STYLE_UTILITY_INVENTORY[number][\"utility\"];\n");
        output.push_str("export type StyleCatalogUtilityProperty = typeof STYLE_UTILITY_INVENTORY[number][\"property\"];\n");
        output.push_str("export type StyleCatalogUtilityValue = typeof STYLE_UTILITY_INVENTORY[number][\"values\"][number];\n");
        output.push_str("export const STYLE_VARIANT_INVENTORY = [\n");
        for variant in STYLE_VARIANT_INVENTORY {
            output.push_str("  { prefix: ");
            output.push_str(&json_string(variant.prefix()));
            output.push_str(", property: ");
            output.push_str(&json_string(variant.property()));
            output.push_str(", dependency: \"");
            output.push_str(variant.dependency().as_str());
            output.push_str("\", requiredCapability: \"");
            output.push_str(variant.required_capability().as_str());
            output.push_str("\", exactTier: ");
            output.push_str(if variant.requires_exact_tier() { "true" } else { "false" });
            output.push_str(", unknownPolicy: \"");
            output.push_str(variant.unknown_policy().as_str());
            output.push_str("\", generation: \"");
            output.push_str(variant.generation().as_str());
            output.push_str("\", supported: ");
            output.push_str(if variant.is_supported() { "true" } else { "false" });
            if let Some(reason) = variant.support_reason() {
                output.push_str(", supportReason: ");
                output.push_str(&json_string(reason));
            }
            output.push_str(", dependencies: [");
            output.push_str(
                &variant
                    .dependencies()
                    .iter()
                    .map(|value| json_string(value))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
            output.push_str("] },\n");
        }
        output.push_str("] as const;\n");
        output.push_str("export type StyleVariantPrefix = typeof STYLE_VARIANT_INVENTORY[number][\"prefix\"];\n");
        if output.len() > MAX_STYLE_FRONTEND_METADATA_BYTES {
            return Err(StyleRegistryError::new_for_catalog(
                "generated style catalog metadata exceeds its byte budget",
            ));
        }
        Ok(output)
    }

    /// Build the checked-in canonical `StyleIR` catalog.
    ///
    /// # Errors
    ///
    /// Returns an error if any checked-in row fails the registry schema or
    /// canonical consistency checks.
    #[expect(
        clippy::too_many_lines,
        reason = "The closed catalog keeps every property contract in one stable audit."
    )]
    pub fn try_canonical() -> Result<Self, StyleRegistryError> {
        let mut builder = CatalogBuilder::new();

        // Sizing.
        push_length(
            &mut builder,
            "width",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "height",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-width",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-width",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-height",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-height",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "inline-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "block-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-inline-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-inline-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "min-block-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "max-block-size",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        unsupported_fraction(
            &mut builder,
            "aspect-ratio",
            StylePropertyFamily::Sizing,
            StyleValue::fraction(1, 1),
            "aspect-ratio is optional/auto until a canonical unset value is available",
        );
        push_enum(
            &mut builder,
            "box-sizing",
            StylePropertyFamily::Sizing,
            StyleInvalidation::Layout,
            &["border-box", "content-box"],
            "border-box",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        unsupported_enum(
            &mut builder,
            "display",
            StylePropertyFamily::Sizing,
            &["block", "flex", "grid"],
            "block",
            "display has no retained terminal-cell layout field",
        );

        // Flow and positioning.
        push_enum(
            &mut builder,
            "direction",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["column", "row"],
            "column",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "flex-direction",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["column", "column-reverse", "row", "row-reverse"],
            "column",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "flex-wrap",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["nowrap", "wrap", "wrap-reverse"],
            "nowrap",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "flex-grow",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            0,
            i64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "flex-shrink",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            0,
            i64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
            StyleValue::Integer(1),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "flex-basis",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "order",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            -1_000_000,
            1_000_000,
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "z-index",
            StylePropertyFamily::Flow,
            StyleInvalidation::LayoutPaint,
            -i64::from(crate::style_ir::MAX_STYLE_Z_INDEX),
            i64::from(crate::style_ir::MAX_STYLE_Z_INDEX),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "justify-content",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["center", "end", "space-around", "space-between", "space-evenly", "start"],
            "start",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "align-items",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["baseline", "center", "end", "start", "stretch"],
            "stretch",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "align-content",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &[
                "baseline",
                "center",
                "end",
                "space-around",
                "space-between",
                "space-evenly",
                "start",
                "stretch",
            ],
            "stretch",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "align-self",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["auto", "baseline", "center", "end", "start", "stretch"],
            "auto",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "place-content",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["center", "end", "space-around", "space-between", "space-evenly", "start", "stretch"],
            "start",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "place-items",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["center", "end", "start", "stretch"],
            "stretch",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "place-self",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["auto", "center", "end", "start", "stretch"],
            "auto",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "position",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            &["absolute", "relative", "static"],
            "static",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_position_length(
            &mut builder,
            "inset",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_position_length(
            &mut builder,
            "inset-inline",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_position_length(
            &mut builder,
            "inset-block",
            StylePropertyFamily::Flow,
            StyleInvalidation::Layout,
            StyleValue::Length(LayoutLength::Auto),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        for name in ["top", "right", "bottom", "left"] {
            push_position_length(
                &mut builder,
                name,
                StylePropertyFamily::Flow,
                StyleInvalidation::Layout,
                StyleValue::Length(LayoutLength::Auto),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }

        // Grid tracks retain source syntax after a small bounded grammar check;
        // line and area placement remain explicit unsupported boundaries.
        for (name, initial) in [
            ("grid-template-columns", "none"),
            ("grid-template-rows", "none"),
            ("grid-auto-columns", "auto"),
            ("grid-auto-rows", "auto"),
        ] {
            push_text(
                &mut builder,
                name,
                StylePropertyFamily::Grid,
                StyleInvalidation::Layout,
                4_096,
                initial,
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        for name in [
            "grid-column",
            "grid-column-start",
            "grid-column-end",
            "grid-row",
            "grid-row-start",
            "grid-row-end",
            "grid-template-areas",
        ] {
            unsupported_text(
                &mut builder,
                name,
                StylePropertyFamily::Grid,
                "auto",
                "grid line and area placement requires a bounded runtime grammar",
            );
        }
        push_enum(
            &mut builder,
            "grid-auto-flow",
            StylePropertyFamily::Grid,
            StyleInvalidation::Layout,
            &["column", "column-dense", "row", "row-dense"],
            "row",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Box spacing.
        for name in [
            "margin",
            "margin-top",
            "margin-right",
            "margin-bottom",
            "margin-left",
            "margin-inline",
            "margin-block",
            "padding",
            "padding-top",
            "padding-right",
            "padding-bottom",
            "padding-left",
            "padding-inline",
            "padding-block",
            "gap",
            "row-gap",
            "column-gap",
        ] {
            push_length(
                &mut builder,
                name,
                StylePropertyFamily::Spacing,
                StyleInvalidation::Layout,
                StyleValue::Length(LayoutLength::Fixed(0)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }

        // Overflow is layout-owned; scrolling is represented by the retained
        // layout model rather than by a browser document.
        for name in ["overflow", "overflow-x", "overflow-y"] {
            push_enum(
                &mut builder,
                name,
                StylePropertyFamily::Overflow,
                StyleInvalidation::LayoutPaint,
                &["clip", "hidden", "scroll", "visible"],
                "visible",
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }

        // Typography that has deterministic terminal-cell semantics.
        push_enum(
            &mut builder,
            "font-weight",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutTextPaint,
            &["bold", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "font-style",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutTextPaint,
            &["italic", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::EnhancedCell,
        );
        push_fixed_point(
            &mut builder,
            "line-height",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            2,
            1,
            100_000,
            StyleValue::fixed_point(100, 2),
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "letter-spacing",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            -i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
            StyleValue::Integer(0),
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-align",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["center", "end", "start"],
            "start",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-wrap",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["nowrap", "wrap"],
            "wrap",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "white-space",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["normal", "nowrap", "pre", "pre-wrap"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-overflow",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutTextPaint,
            &["clip", "ellipsis"],
            "clip",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-transform",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["lowercase", "none", "uppercase"],
            "none",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "text-decoration",
            StylePropertyFamily::Typography,
            StyleInvalidation::Paint,
            &["line-through", "none", "overline", "underline"],
            "none",
            StyleInheritance::Inherited,
            StyleFallbackCategory::EnhancedCell,
        );
        push_enum(
            &mut builder,
            "vertical-align",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["baseline", "bottom", "middle", "top"],
            "baseline",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "tab-size",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            4,
            4,
            StyleValue::Integer(4),
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "word-break",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["break-all", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "overflow-wrap",
            StylePropertyFamily::Typography,
            StyleInvalidation::LayoutText,
            &["anywhere", "normal"],
            "normal",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );

        // Native cell policy.
        for (name, initial) in [
            ("cell-width", 1),
            ("cell-height", 1),
            ("cell-min-width", 0),
            ("cell-max-width", crate::style_ir::MAX_STYLE_DIMENSION),
            ("cell-min-height", 0),
            ("cell-max-height", crate::style_ir::MAX_STYLE_DIMENSION),
        ] {
            push_integer(
                &mut builder,
                name,
                StylePropertyFamily::TerminalCell,
                StyleInvalidation::LayoutText,
                0,
                i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
                StyleValue::Integer(i64::from(initial)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_enum(
            &mut builder,
            "glyph-profile",
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::LayoutTextPaint,
            &["ascii", "unicode"],
            "unicode",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "selectable",
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::SemanticsHitTest,
            true,
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "unicode-width",
            StylePropertyFamily::TerminalCell,
            StyleInvalidation::LayoutText,
            &["ambiguous-wide", "narrow"],
            "narrow",
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );

        // Borders are kept separate from general paint so their widths remain
        // available to the layout and cell lowerers.
        for name in [
            "border-width",
            "border-top-width",
            "border-right-width",
            "border-bottom-width",
            "border-left-width",
        ] {
            push_length(
                &mut builder,
                name,
                StylePropertyFamily::Border,
                StyleInvalidation::LayoutPaint,
                StyleValue::Length(LayoutLength::Fixed(0)),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_enum(
            &mut builder,
            "border-style",
            StylePropertyFamily::Border,
            StyleInvalidation::Paint,
            &["double", "none", "rounded", "solid"],
            "none",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_color(
            &mut builder,
            "border-color",
            StylePropertyFamily::Border,
            StyleInvalidation::Paint,
            PaintColor::rgba(0, 0, 0, 0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_integer(
            &mut builder,
            "border-radius",
            StylePropertyFamily::Border,
            StyleInvalidation::Paint,
            0,
            i64::from(crate::style_ir::MAX_STYLE_RADIUS),
            StyleValue::Integer(0),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::EnhancedCell,
        );

        // Native cursor/caret controls are deliberately not the browser
        // `cursor` property: these values describe terminal cursor output.
        for name in ["caret-shape", "cursor-shape"] {
            push_enum(
                &mut builder,
                name,
                StylePropertyFamily::Cursor,
                StyleInvalidation::Paint,
                &["bar", "block", "underline"],
                "block",
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        for name in ["caret-visible", "caret-blink", "cursor-visible", "cursor-blink"] {
            push_bool(
                &mut builder,
                name,
                StylePropertyFamily::Cursor,
                StyleInvalidation::Paint,
                true,
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_color(
            &mut builder,
            "caret-color",
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            PaintColor::rgba(255, 255, 255, 255),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_color(
            &mut builder,
            "cursor-color",
            StylePropertyFamily::Cursor,
            StyleInvalidation::Paint,
            PaintColor::rgba(255, 255, 255, 255),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Browser/document semantics are represented, but never silently
        // approximated. They remain useful to diagnostics and compiler tools.
        unsupported_enum(
            &mut builder,
            "float",
            StylePropertyFamily::Flow,
            &["inline-end", "inline-start", "left", "none", "right"],
            "none",
            "HTML document float layout is not a terminal flow model",
        );
        unsupported_enum(
            &mut builder,
            "clear",
            StylePropertyFamily::Flow,
            &["both", "inline-end", "inline-start", "left", "none", "right"],
            "none",
            "HTML document clear rules are not a terminal flow model",
        );
        unsupported_text(
            &mut builder,
            "shape-outside",
            StylePropertyFamily::Flow,
            "none",
            "CSS shape-outside depends on browser float geometry",
        );
        unsupported_text(
            &mut builder,
            "columns",
            StylePropertyFamily::Flow,
            "auto",
            "CSS multi-column document layout is unsupported",
        );
        unsupported_integer(
            &mut builder,
            "column-count",
            StylePropertyFamily::Flow,
            1,
            "CSS multi-column document layout is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "column-fill",
            StylePropertyFamily::Flow,
            &["auto", "balance"],
            "balance",
            "CSS multi-column document layout is unsupported",
        );
        for name in [
            "break-before",
            "break-after",
            "break-inside",
            "page-break-before",
            "page-break-after",
            "page-break-inside",
        ] {
            unsupported_enum(
                &mut builder,
                name,
                StylePropertyFamily::Flow,
                &["auto", "avoid", "always"],
                "auto",
                "CSS pagination and fragmentation are unsupported",
            );
        }
        for name in ["font-family", "font-feature-settings", "font-variant"] {
            unsupported_text(
                &mut builder,
                name,
                StylePropertyFamily::Typography,
                "terminal",
                "arbitrary browser font selection is not portable terminal text",
            );
        }
        unsupported_integer(
            &mut builder,
            "font-size",
            StylePropertyFamily::Typography,
            1,
            "arbitrary browser point sizes are not portable terminal text",
        );
        unsupported_enum(
            &mut builder,
            "hyphens",
            StylePropertyFamily::Typography,
            &["auto", "manual", "none"],
            "none",
            "browser hyphenation requires a document language and shaping engine",
        );
        for name in ["content", "quotes", "counter-reset", "counter-increment"] {
            unsupported_text(
                &mut builder,
                name,
                StylePropertyFamily::Typography,
                "none",
                "browser generated content and counters are unsupported",
            );
        }
        unsupported_enum(
            &mut builder,
            "scroll-behavior",
            StylePropertyFamily::Overflow,
            &["auto", "smooth"],
            "auto",
            "browser document scroll animation is not a StyleIR primitive",
        );
        unsupported_text(
            &mut builder,
            "scroll-snap-type",
            StylePropertyFamily::Overflow,
            "none",
            "browser scroll snapping is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "overscroll-behavior",
            StylePropertyFamily::Overflow,
            &["auto", "contain", "none"],
            "auto",
            "browser overscroll chaining is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "appearance",
            StylePropertyFamily::TerminalCell,
            &["auto", "none"],
            "auto",
            "browser form-control appearance is unsupported",
        );
        unsupported_enum(
            &mut builder,
            "user-select",
            StylePropertyFamily::TerminalCell,
            &["auto", "none", "text"],
            "auto",
            "browser selection policy is replaced by terminal selectable metadata",
        );
        unsupported_enum(
            &mut builder,
            "cursor",
            StylePropertyFamily::Cursor,
            &["default", "move", "not-allowed", "pointer", "text"],
            "default",
            "browser pointer cursors have no portable terminal equivalent",
        );

        // Cross-backend visual paint intents.  Backend escape sequences are
        // deliberately not values here; rich paint lowering owns its typed
        // StyleIR/PaintIR representation in later phases.
        push_semantic_color(
            &mut builder,
            "color",
            StylePropertyFamily::Paint,
            StyleInvalidation::Paint,
            StyleSemanticColor::TerminalDefault,
            StyleInheritance::Inherited,
            StyleFallbackCategory::Cell,
        );
        push_semantic_color(
            &mut builder,
            "background-color",
            StylePropertyFamily::Paint,
            StyleInvalidation::Paint,
            StyleSemanticColor::Token(String::from("canvas")),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        unsupported_text(
            &mut builder,
            "background-gradient",
            StylePropertyFamily::Paint,
            "none",
            "linear-gradient syntax has no bounded typed PaintIR representation in the current StyleIR",
        );
        push_fixed_point(
            &mut builder,
            "opacity",
            StylePropertyFamily::Paint,
            StyleInvalidation::Paint,
            3,
            0,
            1_000,
            StyleValue::fixed_point(1_000, 3),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::EnhancedCell,
        );
        unsupported_text(
            &mut builder,
            "box-shadow",
            StylePropertyFamily::Paint,
            "none",
            "shadow values require a typed StyleIR shadow parser not present in the current runtime",
        );
        unsupported_text(
            &mut builder,
            "transform",
            StylePropertyFamily::Paint,
            "none",
            "transform values are PaintIR-only until a typed StyleIR transform field exists",
        );

        // Interaction state is data, not a backend selector.  State changes
        // close over every retained result that a matching style can change.
        push_bool(
            &mut builder,
            "disabled",
            StylePropertyFamily::Interaction,
            StyleInvalidation::AllContext,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "focusable",
            StylePropertyFamily::Interaction,
            StyleInvalidation::SemanticsHitTest,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "pointer-events",
            StylePropertyFamily::Interaction,
            StyleInvalidation::SemanticsHitTest,
            &["auto", "none"],
            "auto",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        for name in [
            "hover",
            "focus",
            "focus-visible",
            "focus-within",
            "active",
            "selected",
            "checked",
            "expanded",
        ] {
            push_bool(
                &mut builder,
                name,
                StylePropertyFamily::Interaction,
                StyleInvalidation::LayoutTextPaint,
                false,
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        // Viewport and container observations remain bounded integer inputs;
        // S09 owns parsing breakpoint syntax and query dependency indexes.
        for name in ["viewport-width", "viewport-height"] {
            push_integer(
                &mut builder,
                name,
                StylePropertyFamily::Responsive,
                StyleInvalidation::LayoutTextPaint,
                0,
                i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
                StyleValue::Integer(0),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        for name in [
            "viewport-min-width",
            "viewport-max-width",
            "viewport-min-height",
            "viewport-max-height",
            "container-width",
            "container-height",
            "container-min-width",
            "container-max-width",
            "container-min-height",
            "container-max-height",
        ] {
            push_integer(
                &mut builder,
                name,
                StylePropertyFamily::Responsive,
                StyleInvalidation::LayoutTextPaint,
                0,
                i64::from(crate::style_ir::MAX_STYLE_DIMENSION),
                StyleValue::Integer(0),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            );
        }
        push_text(
            &mut builder,
            "container-name",
            StylePropertyFamily::Responsive,
            StyleInvalidation::LayoutTextPaint,
            64,
            "nearest",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "container-type",
            StylePropertyFamily::Responsive,
            StyleInvalidation::LayoutTextPaint,
            &["inline-size", "normal", "size"],
            "normal",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Capability predicates are feature-level observations.  They never
        // mention a terminal brand and remain useful when a route changes.
        push_enum(
            &mut builder,
            "color-depth",
            StylePropertyFamily::Capability,
            StyleInvalidation::Paint,
            &["ansi16", "ansi256", "monochrome", "truecolor"],
            "truecolor",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "mouse",
            StylePropertyFamily::Capability,
            StyleInvalidation::SemanticsHitTest,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "graphics",
            StylePropertyFamily::Capability,
            StyleInvalidation::Paint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "pixel-geometry",
            StylePropertyFamily::Capability,
            StyleInvalidation::LayoutPaint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "synchronized-output",
            StylePropertyFamily::Capability,
            StyleInvalidation::Paint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "render-tier",
            StylePropertyFamily::Capability,
            StyleInvalidation::Paint,
            &["cell", "enhanced-cell", "media", "composited-media", "interactive-graphics"],
            "cell",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Route values describe observed transport/intermediary state.  They
        // are not terminal identity hints and never carry protocol strings.
        push_enum(
            &mut builder,
            "route",
            StylePropertyFamily::Route,
            StyleInvalidation::LayoutTextPaint,
            &["conpty", "local", "mosh", "nested", "ssh", "tmux", "zellij"],
            "local",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "remote",
            StylePropertyFamily::Route,
            StyleInvalidation::LayoutTextPaint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "multiplexer",
            StylePropertyFamily::Route,
            StyleInvalidation::LayoutTextPaint,
            &["none", "tmux", "zellij"],
            "none",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_enum(
            &mut builder,
            "bandwidth",
            StylePropertyFamily::Route,
            StyleInvalidation::Paint,
            &["constrained", "normal"],
            "normal",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_bool(
            &mut builder,
            "passthrough",
            StylePropertyFamily::Route,
            StyleInvalidation::Paint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );

        // Motion contracts are bounded declarations.  S09 owns interpolation
        // and clock policy; this catalog only admits their typed inputs.
        unsupported_text(
            &mut builder,
            "transition-property",
            StylePropertyFamily::Motion,
            "none",
            "transition declarations require a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_integer(
            &mut builder,
            "transition-duration",
            StylePropertyFamily::Motion,
            0,
            "transition declarations require a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_integer(
            &mut builder,
            "transition-delay",
            StylePropertyFamily::Motion,
            0,
            "transition declarations require a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_enum(
            &mut builder,
            "transition-timing-function",
            StylePropertyFamily::Motion,
            &["ease", "ease-in", "ease-in-out", "ease-out", "linear", "step-end", "step-start"],
            "ease",
            "transition declarations require a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_text(
            &mut builder,
            "animation-name",
            StylePropertyFamily::Motion,
            "none",
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_integer(
            &mut builder,
            "animation-duration",
            StylePropertyFamily::Motion,
            0,
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_integer(
            &mut builder,
            "animation-delay",
            StylePropertyFamily::Motion,
            0,
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_enum(
            &mut builder,
            "animation-timing-function",
            StylePropertyFamily::Motion,
            &["ease", "ease-in", "ease-in-out", "ease-out", "linear", "step-end", "step-start"],
            "ease",
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_integer(
            &mut builder,
            "animation-iteration-count",
            StylePropertyFamily::Motion,
            1,
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_enum(
            &mut builder,
            "animation-direction",
            StylePropertyFamily::Motion,
            &["alternate", "alternate-reverse", "normal", "reverse"],
            "normal",
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_enum(
            &mut builder,
            "animation-fill-mode",
            StylePropertyFamily::Motion,
            &["backwards", "both", "forwards", "none"],
            "none",
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        unsupported_enum(
            &mut builder,
            "animation-play-state",
            StylePropertyFamily::Motion,
            &["paused", "running"],
            "running",
            "keyframe playback requires a typed runtime timeline not present in the current StyleIR",
        );
        push_bool(
            &mut builder,
            "reduced-motion",
            StylePropertyFamily::Motion,
            StyleInvalidation::Paint,
            false,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_text(
            &mut builder,
            "data-state",
            StylePropertyFamily::Interaction,
            StyleInvalidation::LayoutTextPaint,
            128,
            "none",
            StyleInheritance::NotInherited,
            StyleFallbackCategory::Cell,
        );
        push_length(
            &mut builder,
            "outline-width",
            StylePropertyFamily::Paint,
            StyleInvalidation::Paint,
            StyleValue::Length(LayoutLength::Fixed(0)),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::EnhancedCell,
        );
        push_color(
            &mut builder,
            "outline-color",
            StylePropertyFamily::Paint,
            StyleInvalidation::Paint,
            PaintColor::rgba(255, 255, 0, 255),
            StyleInheritance::NotInherited,
            StyleFallbackCategory::EnhancedCell,
        );

        let entries = builder.finish()?;
        validate_id_name_lock(&entries)?;
        Self::new_with_registry_revision(
            CURRENT_STYLE_CATALOG_REVISION,
            CURRENT_STYLE_REGISTRY_REVISION,
            entries,
        )
    }

    /// Return the checked-in canonical catalog, validating it once.
    ///
    /// # Errors
    ///
    /// Returns the first invariant failure if the checked-in catalog is malformed.
    pub fn canonical() -> Result<&'static Self, StyleRegistryError> {
        static CATALOG: OnceLock<Result<StyleCatalog, StyleRegistryError>> = OnceLock::new();
        match CATALOG.get_or_init(Self::try_canonical) {
            Ok(catalog) => Ok(catalog),
            Err(error) => Err(error.clone()),
        }
    }
}

/// Return the checked-in canonical `StyleIR` catalog.
///
/// # Errors
///
/// Returns the first invariant failure if the checked-in catalog is malformed.
pub fn canonical_style_catalog() -> Result<&'static StyleCatalog, StyleRegistryError> {
    StyleCatalog::canonical()
}

/// Return the canonical registry containing every catalog entry.
///
/// # Errors
///
/// Returns the first invariant failure if the checked-in catalog is malformed.
pub fn canonical_style_registry() -> Result<&'static StyleRegistry, StyleRegistryError> {
    canonical_style_catalog().map(StyleCatalog::registry)
}

fn validate_catalog_support(entry: &StyleCatalogEntry) -> Result<(), StyleRegistryError> {
    match entry.support() {
        StyleSupport::Accepted if entry.fallback() == StyleFallbackCategory::Unsupported => {
            Err(StyleRegistryError::new_for_catalog(
                "accepted style catalog entry cannot use unsupported fallback",
            ))
        }
        StyleSupport::Unsupported(reason) if reason.is_empty() => {
            Err(StyleRegistryError::new_for_catalog(
                "unsupported style catalog entry must include a reason",
            ))
        }
        StyleSupport::Unsupported(_) if entry.fallback() != StyleFallbackCategory::Unsupported => {
            Err(StyleRegistryError::new_for_catalog(
                "unsupported style catalog entry must use unsupported fallback",
            ))
        }
        StyleSupport::Unsupported(_) if !entry.dirty_flags().is_empty() => {
            Err(StyleRegistryError::new_for_catalog(
                "unsupported style catalog entry cannot invalidate retained work",
            ))
        }
        _ => Ok(()),
    }
}

fn validate_paint_degradation(entry: &StyleCatalogEntry) -> Result<(), StyleRegistryError> {
    let expected =
        paint_degradation_for(entry.name(), entry.support(), entry.fallback(), entry.capability());
    if entry.paint_degradation() != expected {
        return Err(StyleRegistryError::new_for_catalog(
            "style-to-paint degradation metadata does not match the canonical property contract",
        ));
    }
    Ok(())
}

fn validate_catalog_context(entry: &StyleCatalogEntry) -> Result<(), StyleRegistryError> {
    match entry.access() {
        StyleCatalogAccess::Authorable
            if entry.dependency() != StyleCatalogDependency::None
                || entry.unknown_policy() != StyleContextUnknownPolicy::NotApplicable =>
        {
            Err(StyleRegistryError::new_for_catalog(
                "authorable catalog entry cannot depend on runtime context",
            ))
        }
        StyleCatalogAccess::ContextOnly
            if entry.dependency() == StyleCatalogDependency::None
                || entry.unknown_policy() != StyleContextUnknownPolicy::Inactive =>
        {
            Err(StyleRegistryError::new_for_catalog(
                "context-only catalog entry must preserve dependency and unknown policy",
            ))
        }
        _ => Ok(()),
    }
}

fn validate_variant_inventory(catalog: &StyleCatalog) -> Result<(), StyleRegistryError> {
    for variant in STYLE_VARIANT_INVENTORY {
        if variant.is_supported() {
            let Some(entry) = catalog.get_by_name(STYLE_CORE_NAMESPACE, variant.property()) else {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant must name a catalog property",
                ));
            };
            if !entry.is_context_only()
                && variant.prefix() != "disabled"
                && !variant.prefix().ends_with("-disabled")
            {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant must target a context-only property",
                ));
            }
            if variant.support_reason().is_some() {
                return Err(StyleRegistryError::new_for_catalog(
                    "supported style variant cannot carry an unsupported reason",
                ));
            }
        } else if variant.property() != "" || variant.support_reason().is_none_or(str::is_empty) {
            return Err(StyleRegistryError::new_for_catalog(
                "unsupported style variant must carry only an explicit reason",
            ));
        }
    }
    Ok(())
}

fn validate_utility_inventory(catalog: &StyleCatalog) -> Result<(), StyleRegistryError> {
    for (index, contract) in STYLE_UTILITY_INVENTORY.iter().enumerate() {
        if contract.utility().is_empty() || contract.properties().is_empty() {
            return Err(StyleRegistryError::new_for_catalog(
                "style utility contract must include a utility and emitted property set",
            ));
        }
        if STYLE_UTILITY_INVENTORY[..index]
            .iter()
            .any(|candidate| candidate.utility() == contract.utility())
        {
            return Err(StyleRegistryError::new_for_catalog(
                "style utility inventory contains a duplicate utility",
            ));
        }
        for (property_index, property) in contract.properties().iter().enumerate() {
            if property.is_empty()
                || contract.properties()[..property_index]
                    .iter()
                    .any(|candidate| candidate == property)
            {
                return Err(StyleRegistryError::new_for_catalog(
                    "style utility contract contains a duplicate or empty property",
                ));
            }
            let Some(entry) = catalog.get_by_name(STYLE_CORE_NAMESPACE, property) else {
                return Err(StyleRegistryError::new_for_catalog(
                    "style utility contract property is absent from the catalog",
                ));
            };
            if !entry.is_supported() || !entry.is_authorable() {
                return Err(StyleRegistryError::new_for_catalog(
                    "style utility contract property must be supported and authorable",
                ));
            }
        }
    }
    Ok(())
}

fn validate_id_name_lock(entries: &[StyleCatalogEntry]) -> Result<(), StyleRegistryError> {
    if entries.len() != STYLE_CATALOG_ENTRY_COUNT
        || entries.len() != STYLE_CATALOG_ID_NAME_LOCK.len()
    {
        return Err(StyleRegistryError::new_for_catalog(
            "canonical style catalog row count differs from its ID lock",
        ));
    }
    if entries
        .iter()
        .zip(STYLE_CATALOG_ID_NAME_LOCK)
        .any(|(entry, (id, name))| entry.id().get() != *id || entry.name() != *name)
    {
        return Err(StyleRegistryError::new_for_catalog(
            "canonical style catalog ID/name compatibility lock differs",
        ));
    }
    Ok(())
}

fn catalog_content_digest(
    registry: &StyleRegistry,
    entries: &[StyleCatalogEntry],
) -> Result<u64, StyleRegistryError> {
    let mut bytes = registry.canonical_bytes()?;
    for entry in entries {
        bytes.extend_from_slice(&entry.id().get().to_le_bytes());
        for value in [
            entry.family().as_str(),
            entry.invalidation().as_str(),
            entry.value_policy().as_str(),
            entry.capability().as_str(),
            entry.support().as_str(),
            entry.degradation().as_str(),
            entry.rich_outcome().as_str(),
            entry.cell_outcome().as_str(),
            entry.degradation_code(),
        ] {
            bytes.extend_from_slice(&u32::try_from(value.len()).unwrap_or(u32::MAX).to_le_bytes());
            bytes.extend_from_slice(value.as_bytes());
        }
        if let Some(reason) = entry.support_reason() {
            bytes.push(1);
            bytes.extend_from_slice(&u32::try_from(reason.len()).unwrap_or(u32::MAX).to_le_bytes());
            bytes.extend_from_slice(reason.as_bytes());
        } else {
            bytes.push(0);
        }
    }
    Ok(stable_digest(&bytes))
}

fn stable_digest(bytes: &[u8]) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in bytes {
        hash = (hash ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
    }
    hash
}

struct CatalogBuilder {
    entries: Vec<StyleCatalogEntry>,
    error: Option<StyleRegistryError>,
}

impl CatalogBuilder {
    fn new() -> Self {
        Self { entries: Vec::new(), error: None }
    }

    fn record(&mut self, error: StyleRegistryError) {
        if self.error.is_none() {
            self.error = Some(error);
        }
    }

    fn finish(self) -> Result<Vec<StyleCatalogEntry>, StyleRegistryError> {
        match self.error {
            Some(error) => Err(error),
            None => Ok(self.entries),
        }
    }
}

const STYLE_IR_LOWERED_PROPERTIES: &[&str] = &[
    "direction",
    "width",
    "height",
    "gap",
    "padding",
    "justify-content",
    "align-items",
    "text-align",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "padding-inline",
    "padding-block",
    "overflow",
    "color",
    "background-color",
    "border-color",
    "border-width",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-radius",
    "opacity",
    "z-index",
];

pub(crate) fn style_ir_lowers_property(name: &str) -> bool {
    STYLE_IR_LOWERED_PROPERTIES.contains(&name)
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_entry(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    value_type: StyleValueType,
    initial_value: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
    support: StyleSupport,
) {
    if builder.error.is_some() {
        return;
    }
    let Some((id, _)) =
        STYLE_CATALOG_ID_NAME_LOCK.iter().find(|(_, locked_name)| *locked_name == name)
    else {
        builder.record(StyleRegistryError::new_for_catalog(
            "canonical style catalog property is missing from its ID lock",
        ));
        return;
    };
    let property_id = match StylePropertyId::new(*id) {
        Ok(property_id) => property_id,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    let metadata = match StyleRegistryEntry::new(
        property_id,
        STYLE_CORE_NAMESPACE,
        name,
        value_type,
        initial_value,
        inheritance,
        fallback,
    ) {
        Ok(metadata) => metadata,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    builder.entries.push(StyleCatalogEntry::new(metadata, family, invalidation, support));
}

fn value_policy_for(name: &str) -> StyleCatalogValuePolicy {
    if name == "aspect-ratio" {
        return StyleCatalogValuePolicy::PositiveFraction;
    }
    if matches!(
        name,
        "grid-template-columns" | "grid-template-rows" | "grid-auto-columns" | "grid-auto-rows"
    ) {
        return StyleCatalogValuePolicy::GridTrackList;
    }
    if (name.starts_with("border-") || name == "outline-width") && name.ends_with("-width") {
        return StyleCatalogValuePolicy::FixedLength;
    }
    if matches!(
        name,
        "margin"
            | "margin-top"
            | "margin-right"
            | "margin-bottom"
            | "margin-left"
            | "margin-inline"
            | "margin-block"
            | "padding"
            | "padding-top"
            | "padding-right"
            | "padding-bottom"
            | "padding-left"
            | "padding-inline"
            | "padding-block"
            | "gap"
            | "row-gap"
            | "column-gap"
    ) {
        return StyleCatalogValuePolicy::FixedPercentLength;
    }
    if matches!(
        name,
        "inset" | "inset-inline" | "inset-block" | "top" | "right" | "bottom" | "left"
    ) {
        return StyleCatalogValuePolicy::PositionLength;
    }
    if name == "background-gradient" {
        return StyleCatalogValuePolicy::Gradient;
    }
    if name == "box-shadow" {
        return StyleCatalogValuePolicy::Shadow;
    }
    if name == "transform" {
        return StyleCatalogValuePolicy::Transform;
    }
    if name == "transition-property" {
        return StyleCatalogValuePolicy::TransitionProperty;
    }
    if name == "animation-name" {
        return StyleCatalogValuePolicy::AnimationName;
    }
    StyleCatalogValuePolicy::Registry
}

fn utility_matches_pattern(pattern: &str, utility: &str) -> bool {
    let Some(open) = pattern.find('<') else { return false };
    let Some(close) = pattern[open..].find('>').map(|offset| open + offset) else {
        return false;
    };
    let prefix = &pattern[..open];
    let suffix = &pattern[close + 1..];
    let Some(value) = utility.strip_prefix(prefix).and_then(|value| value.strip_suffix(suffix))
    else {
        return false;
    };
    if value.is_empty() {
        return false;
    }
    match &pattern[open + 1..close] {
        "length" | "cells" | "milliseconds" | "percent" => {
            value.bytes().all(|byte| byte.is_ascii_digit())
        }
        "color" => !value.bytes().all(|byte| byte.is_ascii_digit()),
        "name" | "key" | "condition" | "property" | "value" => {
            value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_[]()=#.%,".contains(&byte))
        }
        _ => false,
    }
}

fn access_for(name: &str) -> StyleCatalogAccess {
    if matches!(
        name,
        "hover"
            | "focus"
            | "focus-visible"
            | "focus-within"
            | "active"
            | "selected"
            | "checked"
            | "expanded"
            | "data-state"
            | "viewport-width"
            | "viewport-height"
            | "viewport-min-width"
            | "viewport-max-width"
            | "viewport-min-height"
            | "viewport-max-height"
            | "container-width"
            | "container-height"
            | "container-min-width"
            | "container-max-width"
            | "container-min-height"
            | "container-max-height"
            | "color-depth"
            | "mouse"
            | "graphics"
            | "pixel-geometry"
            | "synchronized-output"
            | "render-tier"
            | "route"
            | "remote"
            | "multiplexer"
            | "bandwidth"
            | "passthrough"
            | "reduced-motion"
    ) {
        StyleCatalogAccess::ContextOnly
    } else {
        StyleCatalogAccess::Authorable
    }
}

fn dependency_for(name: &str) -> StyleCatalogDependency {
    match name {
        "hover" | "focus" | "focus-visible" | "focus-within" | "active" | "selected"
        | "checked" | "expanded" | "data-state" => StyleCatalogDependency::State,
        "viewport-width"
        | "viewport-height"
        | "viewport-min-width"
        | "viewport-max-width"
        | "viewport-min-height"
        | "viewport-max-height" => StyleCatalogDependency::Viewport,
        "container-width"
        | "container-height"
        | "container-min-width"
        | "container-max-width"
        | "container-min-height"
        | "container-max-height" => StyleCatalogDependency::Container,
        "color-depth"
        | "mouse"
        | "graphics"
        | "pixel-geometry"
        | "synchronized-output"
        | "render-tier" => StyleCatalogDependency::Capability,
        "route" | "remote" | "multiplexer" | "bandwidth" | "passthrough" => {
            StyleCatalogDependency::Route
        }
        "reduced-motion" => StyleCatalogDependency::ReducedMotion,
        _ => StyleCatalogDependency::None,
    }
}

fn generation_for(dependency: StyleCatalogDependency) -> StyleContextGeneration {
    match dependency {
        StyleCatalogDependency::None => StyleContextGeneration::Static,
        StyleCatalogDependency::State => StyleContextGeneration::Frame,
        StyleCatalogDependency::Viewport => StyleContextGeneration::Viewport,
        StyleCatalogDependency::Container => StyleContextGeneration::Container,
        StyleCatalogDependency::Capability | StyleCatalogDependency::ReducedMotion => {
            StyleContextGeneration::CapabilityProfile
        }
        StyleCatalogDependency::Route => StyleContextGeneration::RouteSession,
    }
}

fn capability_for(name: &str) -> StyleCapabilityRequirement {
    match name {
        "color" | "background-color" | "border-color" | "outline-color" | "caret-color"
        | "cursor-color" => StyleCapabilityRequirement::TrueColor,
        "hover" => StyleCapabilityRequirement::Mouse,
        _ => StyleCapabilityRequirement::None,
    }
}

fn paint_degradation_for(
    name: &str,
    support: &StyleSupport,
    fallback: StyleFallbackCategory,
    capability: StyleCapabilityRequirement,
) -> StylePaintDegradation {
    if matches!(support, StyleSupport::Unsupported(_)) || !style_ir_lowers_property(name) {
        return StylePaintDegradation::new(
            StylePaintRichOutcome::Unsupported,
            StylePaintCellOutcome::Unsupported,
            StyleCapabilityRequirement::None,
            unsupported_reason_code(name),
        );
    }

    let rich = match fallback {
        StyleFallbackCategory::Cell => StylePaintRichOutcome::Cell,
        StyleFallbackCategory::EnhancedCell => StylePaintRichOutcome::EnhancedCell,
        StyleFallbackCategory::Media => StylePaintRichOutcome::Media,
        StyleFallbackCategory::CompositedMedia => StylePaintRichOutcome::CompositedMedia,
        StyleFallbackCategory::Unsupported => StylePaintRichOutcome::Unsupported,
    };
    let cell = match fallback {
        StyleFallbackCategory::Cell => StylePaintCellOutcome::Direct,
        StyleFallbackCategory::EnhancedCell => StylePaintCellOutcome::Approximation,
        StyleFallbackCategory::Media
        | StyleFallbackCategory::CompositedMedia
        | StyleFallbackCategory::Unsupported => StylePaintCellOutcome::Unsupported,
    };
    StylePaintDegradation::new(rich, cell, capability, supported_reason_code(name, fallback))
}

fn supported_reason_code(name: &str, fallback: StyleFallbackCategory) -> StylePaintReasonCode {
    match (name, fallback) {
        ("border-radius", StyleFallbackCategory::EnhancedCell) => {
            StylePaintReasonCode::RoundedCellApproximation
        }
        ("opacity", StyleFallbackCategory::EnhancedCell) => {
            StylePaintReasonCode::OpacityCellApproximation
        }
        ("font-style" | "text-decoration", StyleFallbackCategory::EnhancedCell) => {
            StylePaintReasonCode::TextCellApproximation
        }
        ("outline-width" | "outline-color", StyleFallbackCategory::EnhancedCell) => {
            StylePaintReasonCode::FocusRingCellApproximation
        }
        _ => StylePaintReasonCode::DirectCell,
    }
}

fn unsupported_reason_code(name: &str) -> StylePaintReasonCode {
    match name {
        "background-gradient" => StylePaintReasonCode::GradientUnavailable,
        "box-shadow" => StylePaintReasonCode::ShadowUnavailable,
        "transform" => StylePaintReasonCode::TransformUnavailable,
        name if name.starts_with("transition-") || name.starts_with("animation-") => {
            StylePaintReasonCode::AnimationUnavailable
        }
        _ => StylePaintReasonCode::UnsupportedProperty,
    }
}

fn degradation_reason_for(name: &str, fallback: StyleFallbackCategory) -> &'static str {
    let specific = match name {
        "background-gradient" => Some("samples or quantizes the gradient to cell colors"),
        "box-shadow" => Some("uses a hard or stepped shadow and omits unsupported blur"),
        "opacity" => Some("preblends or quantizes alpha against the owned cell backdrop"),
        "transform" => Some("preserves the layout box and omits non-cell geometric transforms"),
        name if name == "outline-width" || name == "outline-color" => {
            Some("uses the terminal border and focus-ring glyph approximation")
        }
        name if name.starts_with("transition-") || name.starts_with("animation-") => {
            Some("renders a bounded state-change frame when continuous motion is unavailable")
        }
        _ => None,
    };
    if let Some(reason) = specific {
        return reason;
    }
    match fallback {
        StyleFallbackCategory::Cell => "represented directly by terminal cells",
        StyleFallbackCategory::EnhancedCell => {
            "uses the enhanced-cell approximation when available"
        }
        StyleFallbackCategory::Media => "uses a static media fallback when available",
        StyleFallbackCategory::CompositedMedia => {
            "uses the composited-media lowering when its capability predicate passes"
        }
        StyleFallbackCategory::Unsupported => "no lower-tier representation is available",
    }
}

fn validate_paint_text(value: &StyleValue, property: &str) -> Result<(), StyleRegistryError> {
    let StyleValue::Text(value) = value else {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} requires bounded StyleIR text syntax"
        )));
    };
    if value == "none" {
        return Ok(());
    }
    if value.chars().any(char::is_control) {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} cannot contain control characters"
        )));
    }
    if value.starts_with("\\e") || value.contains("\\u001b") || value.contains('\x1b') {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} cannot contain backend escape strings"
        )));
    }
    let allowed_prefixes: &[&str] = match property {
        "gradient" => &["linear-gradient(", "var("],
        "shadow" => &["shadow(", "var("],
        "transform" => &["translate(", "translate-x(", "translate-y(", "scale(", "rotate(", "var("],
        _ => &[],
    };
    if !allowed_prefixes.iter().any(|prefix| value.starts_with(prefix))
        || !value.ends_with(')')
        || value.contains("url(")
        || value.contains("filter")
        || value.contains("backdrop")
        || value.contains("matrix3d")
        || value.contains("perspective")
    {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} is not in the closed StyleIR paint grammar"
        )));
    }
    Ok(())
}

fn validate_transition_property(value: &StyleValue) -> Result<(), StyleRegistryError> {
    let StyleValue::Text(value) = value else {
        return Err(StyleRegistryError::new_for_catalog(
            "transition-property requires a bounded property list",
        ));
    };
    if value == "none" || value == "all" {
        return Ok(());
    }
    for property in value.split(',').map(str::trim) {
        if !matches!(
            property,
            "background-color" | "border-color" | "color" | "opacity" | "transform"
        ) {
            return Err(StyleRegistryError::new_for_catalog(
                "transition-property contains a non-animatable StyleIR property",
            ));
        }
    }
    Ok(())
}

fn validate_animation_name(value: &StyleValue) -> Result<(), StyleRegistryError> {
    let StyleValue::Text(value) = value else {
        return Err(StyleRegistryError::new_for_catalog(
            "animation-name requires a bounded identifier",
        ));
    };
    if value == "none"
        || (value.bytes().next().is_some_and(|byte| byte.is_ascii_alphabetic())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'))
    {
        Ok(())
    } else {
        Err(StyleRegistryError::new_for_catalog(
            "animation-name must be none or an ASCII identifier",
        ))
    }
}

fn invalidation_flag(kind: crate::DirtyKind) -> &'static str {
    match kind {
        crate::DirtyKind::Layout => "layout",
        crate::DirtyKind::Text => "text",
        crate::DirtyKind::Paint => "paint",
        crate::DirtyKind::HitTest => "hit-test",
        crate::DirtyKind::Structural => "structural",
        crate::DirtyKind::Semantics => "semantics",
    }
}

const MAX_GRID_TRACKS: usize = 64;
const MAX_GRID_NESTING: usize = 4;

fn validate_grid_track_list(value: &str) -> Result<(), StyleRegistryError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(StyleRegistryError::new_for_catalog("grid track list must not be empty"));
    }
    if value == "none" {
        return Ok(());
    }
    let tracks = split_grid_tracks(value)?;
    if tracks.len() > MAX_GRID_TRACKS {
        return Err(StyleRegistryError::new_for_catalog("grid track list exceeds its track limit"));
    }
    let mut track_count = 0_usize;
    for track in tracks {
        track_count = track_count
            .checked_add(validate_grid_track(track, 0)?)
            .ok_or_else(|| StyleRegistryError::new_for_catalog("grid track count overflows"))?;
        if track_count > MAX_GRID_TRACKS {
            return Err(StyleRegistryError::new_for_catalog(
                "grid track list exceeds its expanded track limit",
            ));
        }
    }
    Ok(())
}

fn split_grid_tracks(value: &str) -> Result<Vec<&str>, StyleRegistryError> {
    let mut depth = 0_usize;
    let mut start = None;
    let mut tracks = Vec::new();
    for (index, character) in value.char_indices() {
        match character {
            '(' => {
                depth = depth.saturating_add(1);
                start.get_or_insert(index);
            }
            ')' => {
                if depth == 0 {
                    return Err(StyleRegistryError::new_for_catalog(
                        "grid track parentheses are unbalanced",
                    ));
                }
                depth -= 1;
            }
            character if character.is_whitespace() && depth == 0 => {
                if let Some(start) = start.take() {
                    tracks.push(value[start..index].trim());
                }
            }
            _ => {
                start.get_or_insert(index);
            }
        }
    }
    if depth != 0 {
        return Err(StyleRegistryError::new_for_catalog("grid track parentheses are unbalanced"));
    }
    if let Some(start) = start {
        tracks.push(value[start..].trim());
    }
    if tracks.iter().any(|track| track.is_empty()) {
        return Err(StyleRegistryError::new_for_catalog("grid track list contains an empty track"));
    }
    Ok(tracks)
}

fn validate_grid_track(value: &str, depth: usize) -> Result<usize, StyleRegistryError> {
    if depth > MAX_GRID_NESTING {
        return Err(StyleRegistryError::new_for_catalog(
            "grid track function nesting exceeds its limit",
        ));
    }
    if matches!(value, "auto" | "min-content" | "max-content") {
        return Ok(1);
    }
    if value.starts_with('[') && value.ends_with(']') {
        validate_grid_line_name(&value[1..value.len() - 1])?;
        return Ok(0);
    }
    for suffix in ["c", "fr", "%"] {
        if let Some(number) = value.strip_suffix(suffix) {
            validate_grid_number(number, suffix)?;
            return Ok(1);
        }
    }
    for function in ["fit-content", "minmax", "repeat"] {
        let Some(arguments) = value
            .strip_prefix(function)
            .and_then(|rest| rest.strip_prefix('('))
            .and_then(|rest| rest.strip_suffix(')'))
        else {
            continue;
        };
        let arguments = split_grid_arguments(arguments)?;
        match function {
            "fit-content" if arguments.len() == 1 => {
                validate_grid_track(arguments[0], depth + 1)?;
                return Ok(1);
            }
            "minmax" if arguments.len() == 2 => {
                validate_grid_track(arguments[0], depth + 1)?;
                validate_grid_track(arguments[1], depth + 1)?;
                return Ok(1);
            }
            "repeat" if arguments.len() == 2 => {
                let count = arguments[0].parse::<usize>().map_err(|_| {
                    StyleRegistryError::new_for_catalog(
                        "grid repeat count must be a positive decimal integer",
                    )
                })?;
                if count == 0 || count > MAX_GRID_TRACKS {
                    return Err(StyleRegistryError::new_for_catalog(
                        "grid repeat count exceeds its track limit",
                    ));
                }
                let nested = validate_grid_track(arguments[1], depth + 1)?;
                return count_grid_tracks(count, nested);
            }
            _ => {}
        }
        return Err(StyleRegistryError::new_for_catalog(
            "grid track function has the wrong arguments",
        ));
    }
    Err(StyleRegistryError::new_for_catalog("grid track is not in the closed terminal grammar"))
}

fn count_grid_tracks(repeats: usize, nested: usize) -> Result<usize, StyleRegistryError> {
    repeats.checked_mul(nested).filter(|count| *count <= MAX_GRID_TRACKS).ok_or_else(|| {
        StyleRegistryError::new_for_catalog("grid repeat expansion exceeds its track limit")
    })
}

fn validate_grid_number(value: &str, suffix: &str) -> Result<(), StyleRegistryError> {
    let value = if suffix == "%" {
        percent_to_basis_points(value)?
    } else {
        if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(StyleRegistryError::new_for_catalog(
                "grid track values must use unsigned decimal numbers",
            ));
        }
        value.parse::<u32>().map_err(|_| {
            StyleRegistryError::new_for_catalog("grid track number is outside its numeric limit")
        })?
    };
    let maximum = match suffix {
        "c" => crate::style_ir::MAX_STYLE_DIMENSION,
        "fr" => crate::style_ir::MAX_STYLE_FLEX_WEIGHT,
        "%" => crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS,
        _ => 0,
    };
    if value > maximum {
        return Err(StyleRegistryError::new_for_catalog(
            "grid track number is outside its numeric limit",
        ));
    }
    Ok(())
}

fn percent_to_basis_points(value: &str) -> Result<u32, StyleRegistryError> {
    let (whole, fraction) =
        value.split_once('.').map_or((value, None), |(whole, fraction)| (whole, Some(fraction)));
    if whole.is_empty() || !whole.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(StyleRegistryError::new_for_catalog(
            "grid percentage must use unsigned decimal numbers",
        ));
    }
    let whole = whole.parse::<u32>().map_err(|_| {
        StyleRegistryError::new_for_catalog("grid percentage is outside its numeric limit")
    })?;
    let whole = whole.checked_mul(100).ok_or_else(|| {
        StyleRegistryError::new_for_catalog("grid percentage basis-point conversion overflows")
    })?;
    let fractional = match fraction {
        None => 0,
        Some(value) if value.len() <= 2 && value.bytes().all(|byte| byte.is_ascii_digit()) => {
            let fractional_digits = value.len();
            let value = value.parse::<u32>().map_err(|_| {
                StyleRegistryError::new_for_catalog("grid percentage is outside its numeric limit")
            })?;
            value * if fractional_digits == 1 { 10 } else { 1 }
        }
        Some(_) => {
            return Err(StyleRegistryError::new_for_catalog(
                "grid percentage supports at most two fractional decimal places",
            ));
        }
    };
    whole
        .checked_add(fractional)
        .filter(|value| *value <= crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS)
        .ok_or_else(|| {
            StyleRegistryError::new_for_catalog("grid percentage exceeds its basis-point limit")
        })
}

fn validate_grid_line_name(value: &str) -> Result<(), StyleRegistryError> {
    if value.is_empty()
        || value.len() > crate::MAX_STYLE_PROPERTY_NAME_BYTES
        || value.chars().any(|character| character.is_whitespace() || character.is_control())
    {
        return Err(StyleRegistryError::new_for_catalog(
            "grid line name is empty or contains whitespace",
        ));
    }
    Ok(())
}

fn split_grid_arguments(value: &str) -> Result<Vec<&str>, StyleRegistryError> {
    let mut depth = 0_usize;
    let mut start = 0_usize;
    let mut arguments = Vec::new();
    for (index, character) in value.char_indices() {
        match character {
            '(' => depth = depth.saturating_add(1),
            ')' => {
                if depth == 0 {
                    return Err(StyleRegistryError::new_for_catalog(
                        "grid function parentheses are unbalanced",
                    ));
                }
                depth -= 1;
            }
            ',' if depth == 0 => {
                arguments.push(value[start..index].trim());
                start = index + character.len_utf8();
            }
            _ => {}
        }
    }
    if depth != 0 {
        return Err(StyleRegistryError::new_for_catalog(
            "grid function parentheses are unbalanced",
        ));
    }
    arguments.push(value[start..].trim());
    if arguments.iter().any(|argument| argument.is_empty()) {
        return Err(StyleRegistryError::new_for_catalog(
            "grid function arguments must not be empty",
        ));
    }
    Ok(arguments)
}

fn push_bool(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: bool,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::Boolean,
        StyleValue::Boolean(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_integer(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    min: i64,
    max: i64,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::integer(min, max) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_fixed_point(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    scale: u8,
    min_raw: i64,
    max_raw: i64,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::fixed_point(scale, min_raw, max_raw) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_length(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::length(),
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_position_length(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::position_length(),
        initial,
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_color(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: PaintColor,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::Color,
        StyleValue::Color(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn push_semantic_color(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    initial: StyleSemanticColor,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    push_entry(
        builder,
        name,
        family,
        invalidation,
        StyleValueType::SemanticColor,
        StyleValue::SemanticColor(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_enum(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    values: &[&str],
    initial: &str,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::enumeration(values.iter().copied()) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        StyleValue::enum_member(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
fn push_text(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    max_bytes: usize,
    initial: &str,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
) {
    let value_type = match StyleValueType::text(max_bytes) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    push_entry(
        builder,
        name,
        family,
        invalidation,
        value_type,
        StyleValue::text(initial),
        inheritance,
        fallback,
        StyleSupport::Accepted,
    );
}

fn unsupported_entry(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    value_type: StyleValueType,
    initial: StyleValue,
    reason: &str,
) {
    push_entry(
        builder,
        name,
        family,
        StyleInvalidation::None,
        value_type,
        initial,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Unsupported,
        StyleSupport::Unsupported(reason.to_owned()),
    );
}

fn unsupported_integer(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: i64,
    reason: &str,
) {
    let value_type =
        match StyleValueType::integer(0, i64::from(crate::style_ir::MAX_STYLE_DIMENSION)) {
            Ok(value_type) => value_type,
            Err(error) => {
                builder.record(error);
                return;
            }
        };
    unsupported_entry(builder, name, family, value_type, StyleValue::Integer(initial), reason);
}

fn unsupported_enum(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    values: &[&str],
    initial: &str,
    reason: &str,
) {
    let value_type = match StyleValueType::enumeration(values.iter().copied()) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, StyleValue::enum_member(initial), reason);
}

fn unsupported_text(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: &str,
    reason: &str,
) {
    let value_type = match StyleValueType::text(4_096) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, StyleValue::text(initial), reason);
}

fn unsupported_fraction(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    initial: StyleValue,
    reason: &str,
) {
    let value_type = match StyleValueType::fraction(
        u64::from(crate::style_ir::MAX_STYLE_FLEX_WEIGHT),
        1,
        1_000_000,
    ) {
        Ok(value_type) => value_type,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    unsupported_entry(builder, name, family, value_type, initial, reason);
}

fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                output.push_str(&format!("\\u{:04x}", u32::from(character)));
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}

impl StylePropertyFamily {
    /// Stable family order used by the manifest and completeness checks.
    pub const ALL: [Self; 15] = [
        Self::Sizing,
        Self::Flow,
        Self::Grid,
        Self::Spacing,
        Self::Overflow,
        Self::Typography,
        Self::TerminalCell,
        Self::Border,
        Self::Cursor,
        Self::Paint,
        Self::Interaction,
        Self::Responsive,
        Self::Capability,
        Self::Route,
        Self::Motion,
    ];
}

#[cfg(test)]
mod tests {
    use std::{collections::BTreeMap, str};

    use super::*;

    const MANIFEST: &str = include_str!("../../../spec/sytui/styleir-layout-catalog.json");

    #[derive(Clone, Debug, Eq, PartialEq)]
    enum JsonValue {
        Null,
        Bool(bool),
        Number(String),
        String(String),
        Array(Vec<Self>),
        Object(BTreeMap<String, Self>),
    }

    impl JsonValue {
        fn as_object_mut_for_test(&mut self) -> &mut BTreeMap<String, Self> {
            match self {
                Self::Object(value) => value,
                _ => panic!("manifest value is not an object"),
            }
        }

        fn as_array(&self) -> &[Self] {
            match self {
                Self::Array(value) => value,
                _ => panic!("manifest value is not an array"),
            }
        }

        fn as_str(&self) -> &str {
            match self {
                Self::String(value) => value,
                _ => panic!("manifest value is not a string"),
            }
        }

        fn as_u64(&self) -> u64 {
            match self {
                Self::Number(value) => value.parse().expect("manifest number is unsigned"),
                _ => panic!("manifest value is not a number"),
            }
        }
    }

    struct JsonParser<'a> {
        bytes: &'a [u8],
        cursor: usize,
    }

    impl<'a> JsonParser<'a> {
        fn new(input: &'a str) -> Self {
            Self { bytes: input.as_bytes(), cursor: 0 }
        }

        fn parse(mut self) -> JsonValue {
            let value = self.value().expect("manifest JSON is valid");
            self.whitespace();
            assert_eq!(self.cursor, self.bytes.len(), "manifest has trailing bytes");
            value
        }

        fn value(&mut self) -> Result<JsonValue, &'static str> {
            self.whitespace();
            match self.bytes.get(self.cursor).copied() {
                Some(b'n') => self.literal(b"null", JsonValue::Null),
                Some(b't') => self.literal(b"true", JsonValue::Bool(true)),
                Some(b'f') => self.literal(b"false", JsonValue::Bool(false)),
                Some(b'"') => self.string().map(JsonValue::String),
                Some(b'[') => self.array(),
                Some(b'{') => self.object_value(),
                Some(byte) if byte == b'-' || byte.is_ascii_digit() => {
                    self.number().map(JsonValue::Number)
                }
                _ => Err("invalid JSON value"),
            }
        }

        fn literal(&mut self, literal: &[u8], value: JsonValue) -> Result<JsonValue, &'static str> {
            if self.bytes.get(self.cursor..self.cursor + literal.len()) == Some(literal) {
                self.cursor += literal.len();
                Ok(value)
            } else {
                Err("invalid JSON literal")
            }
        }

        fn string(&mut self) -> Result<String, &'static str> {
            if self.bytes.get(self.cursor) != Some(&b'"') {
                return Err("JSON string is missing its opening quote");
            }
            self.cursor += 1;
            let mut output = String::new();
            while let Some(byte) = self.bytes.get(self.cursor).copied() {
                self.cursor += 1;
                match byte {
                    b'"' => return Ok(output),
                    b'\\' => {
                        let escaped =
                            *self.bytes.get(self.cursor).ok_or("truncated JSON escape")?;
                        self.cursor += 1;
                        match escaped {
                            b'"' => output.push('"'),
                            b'\\' => output.push('\\'),
                            b'/' => output.push('/'),
                            b'b' => output.push('\u{0008}'),
                            b'f' => output.push('\u{000c}'),
                            b'n' => output.push('\n'),
                            b'r' => output.push('\r'),
                            b't' => output.push('\t'),
                            b'u' => {
                                let digits = self
                                    .bytes
                                    .get(self.cursor..self.cursor + 4)
                                    .ok_or("truncated JSON unicode escape")?;
                                self.cursor += 4;
                                let text = str::from_utf8(digits)
                                    .map_err(|_| "invalid JSON unicode escape")?;
                                let code = u32::from_str_radix(text, 16)
                                    .map_err(|_| "invalid JSON unicode escape")?;
                                output.push(char::from_u32(code).ok_or("invalid JSON scalar")?);
                            }
                            _ => return Err("invalid JSON escape"),
                        }
                    }
                    byte if byte < 0x20 => return Err("JSON string contains a control byte"),
                    byte => {
                        let width = utf8_width(byte).ok_or("invalid UTF-8 in JSON string")?;
                        let start = self.cursor - 1;
                        let rest = self
                            .bytes
                            .get(start..start + width)
                            .ok_or("truncated UTF-8 in JSON string")?;
                        let text =
                            str::from_utf8(rest).map_err(|_| "invalid UTF-8 in JSON string")?;
                        if width > 1 {
                            self.cursor += width - 1;
                        }
                        output.push_str(text);
                    }
                }
            }
            Err("unterminated JSON string")
        }

        fn number(&mut self) -> Result<String, &'static str> {
            let start = self.cursor;
            if self.bytes.get(self.cursor) == Some(&b'-') {
                self.cursor += 1;
            }
            match self.bytes.get(self.cursor) {
                Some(b'0') => self.cursor += 1,
                Some(byte) if byte.is_ascii_digit() => {
                    while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                        self.cursor += 1;
                    }
                }
                _ => return Err("invalid JSON number"),
            }
            if self.bytes.get(self.cursor) == Some(&b'.') {
                self.cursor += 1;
                let fraction = self.cursor;
                while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                    self.cursor += 1;
                }
                if self.cursor == fraction {
                    return Err("invalid JSON fraction");
                }
            }
            if self.bytes.get(self.cursor).is_some_and(|byte| *byte == b'e' || *byte == b'E') {
                self.cursor += 1;
                if self.bytes.get(self.cursor).is_some_and(|byte| *byte == b'+' || *byte == b'-') {
                    self.cursor += 1;
                }
                let exponent = self.cursor;
                while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                    self.cursor += 1;
                }
                if self.cursor == exponent {
                    return Err("invalid JSON exponent");
                }
            }
            Ok(str::from_utf8(&self.bytes[start..self.cursor])
                .map_err(|_| "invalid JSON number")?
                .to_owned())
        }

        fn array(&mut self) -> Result<JsonValue, &'static str> {
            self.cursor += 1;
            let mut values = Vec::new();
            self.whitespace();
            if self.bytes.get(self.cursor) == Some(&b']') {
                self.cursor += 1;
                return Ok(JsonValue::Array(values));
            }
            loop {
                values.push(self.value()?);
                self.whitespace();
                match self.bytes.get(self.cursor).copied() {
                    Some(b',') => self.cursor += 1,
                    Some(b']') => {
                        self.cursor += 1;
                        return Ok(JsonValue::Array(values));
                    }
                    _ => return Err("JSON array is missing a separator"),
                }
            }
        }

        fn object_value(&mut self) -> Result<JsonValue, &'static str> {
            self.cursor += 1;
            let mut values = BTreeMap::new();
            self.whitespace();
            if self.bytes.get(self.cursor) == Some(&b'}') {
                self.cursor += 1;
                return Ok(JsonValue::Object(values));
            }
            loop {
                self.whitespace();
                let key = self.string()?;
                self.whitespace();
                if self.bytes.get(self.cursor) != Some(&b':') {
                    return Err("JSON object is missing a colon");
                }
                self.cursor += 1;
                if values.insert(key, self.value()?).is_some() {
                    return Err("duplicate JSON object key");
                }
                self.whitespace();
                match self.bytes.get(self.cursor).copied() {
                    Some(b',') => self.cursor += 1,
                    Some(b'}') => {
                        self.cursor += 1;
                        return Ok(JsonValue::Object(values));
                    }
                    _ => return Err("JSON object is missing a separator"),
                }
            }
        }

        fn whitespace(&mut self) {
            while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_whitespace) {
                self.cursor += 1;
            }
        }
    }

    fn utf8_width(byte: u8) -> Option<usize> {
        match byte {
            0x00..=0x7f => Some(1),
            0xc2..=0xdf => Some(2),
            0xe0..=0xef => Some(3),
            0xf0..=0xf4 => Some(4),
            _ => None,
        }
    }

    fn manifest_object<'a>(value: &'a JsonValue, label: &str) -> &'a BTreeMap<String, JsonValue> {
        match value {
            JsonValue::Object(value) => value,
            _ => panic!("{label} is not an object"),
        }
    }

    fn manifest_string<'a>(value: &'a BTreeMap<String, JsonValue>, key: &str) -> &'a str {
        value.get(key).unwrap_or_else(|| panic!("manifest field {key:?} is missing")).as_str()
    }

    fn manifest_field<'a>(value: &'a BTreeMap<String, JsonValue>, key: &str) -> &'a JsonValue {
        value.get(key).unwrap_or_else(|| panic!("manifest field {key:?} is missing"))
    }

    fn manifest_string_array<'a>(value: &'a JsonValue, label: &str) -> Vec<&'a str> {
        value
            .as_array()
            .iter()
            .map(|entry| match entry {
                JsonValue::String(value) => value.as_str(),
                _ => panic!("{label} contains a non-string value"),
            })
            .collect()
    }

    fn manifest_number(value: u64) -> JsonValue {
        JsonValue::Number(value.to_string())
    }

    fn manifest_signed_number(value: i64) -> JsonValue {
        JsonValue::Number(value.to_string())
    }

    fn manifest_string_value(value: impl Into<String>) -> JsonValue {
        JsonValue::String(value.into())
    }

    fn manifest_object_value(
        fields: impl IntoIterator<Item = (&'static str, JsonValue)>,
    ) -> JsonValue {
        JsonValue::Object(fields.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
    }

    fn manifest_array(values: impl IntoIterator<Item = JsonValue>) -> JsonValue {
        JsonValue::Array(values.into_iter().collect())
    }

    fn value_json(value: &StyleValue) -> JsonValue {
        match value {
            StyleValue::Boolean(value) => manifest_object_value([
                ("kind", manifest_string_value("boolean")),
                ("value", JsonValue::Bool(*value)),
            ]),
            StyleValue::Integer(value) => manifest_object_value([
                ("kind", manifest_string_value("integer")),
                ("value", manifest_signed_number(*value)),
            ]),
            StyleValue::FixedPoint { raw, scale } => manifest_object_value([
                ("kind", manifest_string_value("fixed-point")),
                ("raw", manifest_signed_number(*raw)),
                ("scale", manifest_number(u64::from(*scale))),
            ]),
            StyleValue::Fraction { numerator, denominator } => manifest_object_value([
                ("kind", manifest_string_value("fraction")),
                ("numerator", manifest_signed_number(*numerator)),
                ("denominator", manifest_number(*denominator)),
            ]),
            StyleValue::Length(value) => manifest_object_value([
                ("kind", manifest_string_value("length")),
                ("value", length_json(*value)),
            ]),
            StyleValue::Color(value) => manifest_object_value([
                ("kind", manifest_string_value("color")),
                (
                    "value",
                    manifest_object_value([
                        ("red", manifest_number(u64::from(value.red))),
                        ("green", manifest_number(u64::from(value.green))),
                        ("blue", manifest_number(u64::from(value.blue))),
                        ("alpha", manifest_number(u64::from(value.alpha))),
                    ]),
                ),
            ]),
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault) => {
                manifest_object_value([
                    ("kind", manifest_string_value("semantic-color")),
                    ("value", manifest_string_value("terminal-default")),
                ])
            }
            StyleValue::SemanticColor(StyleSemanticColor::Token(token)) => manifest_object_value([
                ("kind", manifest_string_value("semantic-color")),
                (
                    "value",
                    manifest_object_value([
                        ("kind", manifest_string_value("token")),
                        ("name", manifest_string_value(token.clone())),
                    ]),
                ),
            ]),
            StyleValue::Text(value) => manifest_object_value([
                ("kind", manifest_string_value("text")),
                ("value", manifest_string_value(value.clone())),
            ]),
            StyleValue::Bytes(value) => manifest_object_value([
                ("kind", manifest_string_value("bytes")),
                (
                    "value",
                    manifest_array(value.iter().map(|value| manifest_number(u64::from(*value)))),
                ),
            ]),
            StyleValue::Enum(value) => manifest_object_value([
                ("kind", manifest_string_value("enum")),
                ("value", manifest_string_value(value.clone())),
            ]),
        }
    }

    fn length_json(value: LayoutLength) -> JsonValue {
        match value {
            LayoutLength::Fixed(value) => manifest_object_value([
                ("kind", manifest_string_value("fixed")),
                ("value", manifest_number(u64::from(value))),
            ]),
            LayoutLength::Percent(value) => manifest_object_value([
                ("kind", manifest_string_value("percent")),
                ("value", manifest_number(u64::from(value))),
            ]),
            LayoutLength::Auto => manifest_object_value([("kind", manifest_string_value("auto"))]),
            LayoutLength::Flex { grow, shrink } => manifest_object_value([
                ("kind", manifest_string_value("flex")),
                ("grow", manifest_number(u64::from(grow))),
                ("shrink", manifest_number(u64::from(shrink))),
            ]),
        }
    }

    fn schema_json(value_type: &StyleValueType) -> JsonValue {
        match value_type {
            StyleValueType::Boolean | StyleValueType::Color | StyleValueType::SemanticColor => {
                manifest_object_value([])
            }
            StyleValueType::Integer { min, max } => manifest_object_value([
                ("min", manifest_signed_number(*min)),
                ("max", manifest_signed_number(*max)),
            ]),
            StyleValueType::FixedPoint { scale, min_raw, max_raw } => manifest_object_value([
                ("scale", manifest_number(u64::from(*scale))),
                ("minRaw", manifest_signed_number(*min_raw)),
                ("maxRaw", manifest_signed_number(*max_raw)),
            ]),
            StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
                manifest_object_value([
                    ("maxDenominator", manifest_number(*max_denominator)),
                    ("minNumerator", manifest_signed_number(*min_numerator)),
                    ("maxNumerator", manifest_signed_number(*max_numerator)),
                ])
            }
            StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
                manifest_object_value([
                    ("maxFixed", manifest_number(u64::from(*max_fixed))),
                    ("maxPercent", manifest_number(u64::from(*max_percent))),
                    ("maxFlexWeight", manifest_number(u64::from(*max_flex_weight))),
                ])
            }
            StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
                manifest_object_value([("maxBytes", manifest_number(u64::from(*max_bytes)))])
            }
            StyleValueType::Enum { values } => manifest_object_value([(
                "values",
                manifest_array(values.iter().cloned().map(JsonValue::String)),
            )]),
        }
    }

    fn catalog_entry_json(entry: &StyleCatalogEntry) -> JsonValue {
        let mut fields = BTreeMap::new();
        fields.insert("id".to_owned(), manifest_number(u64::from(entry.id().get())));
        fields.insert("namespace".to_owned(), manifest_string_value(entry.namespace()));
        fields.insert("name".to_owned(), manifest_string_value(entry.name()));
        fields.insert("family".to_owned(), manifest_string_value(entry.family().as_str()));
        fields.insert(
            "valueKind".to_owned(),
            manifest_string_value(entry.value_type().kind().as_str()),
        );
        fields.insert("default".to_owned(), value_json(entry.initial_value()));
        fields.insert(
            "inheritance".to_owned(),
            manifest_string_value(match entry.inheritance() {
                StyleInheritance::Inherited => "inherited",
                StyleInheritance::NotInherited => "not-inherited",
            }),
        );
        fields.insert(
            "invalidation".to_owned(),
            manifest_string_value(entry.invalidation().as_str()),
        );
        fields.insert(
            "invalidationFlags".to_owned(),
            manifest_array(entry.invalidation_flags().map(manifest_string_value)),
        );
        fields.insert(
            "fallback".to_owned(),
            manifest_string_value(match entry.fallback() {
                StyleFallbackCategory::CompositedMedia => "composited-media",
                StyleFallbackCategory::Media => "media",
                StyleFallbackCategory::EnhancedCell => "enhanced-cell",
                StyleFallbackCategory::Cell => "cell",
                StyleFallbackCategory::Unsupported => "unsupported",
            }),
        );
        fields.insert("support".to_owned(), manifest_string_value(entry.support().as_str()));
        if let Some(reason) = entry.unsupported_reason() {
            fields.insert("unsupportedReason".to_owned(), manifest_string_value(reason));
        }
        fields
            .insert("valuePolicy".to_owned(), manifest_string_value(entry.value_policy().as_str()));
        fields.insert("schema".to_owned(), schema_json(entry.value_type()));
        fields.insert("capability".to_owned(), manifest_string_value(entry.capability().as_str()));
        fields.insert(
            "degradation".to_owned(),
            manifest_string_value(match entry.degradation() {
                StyleFallbackCategory::CompositedMedia => "composited-media",
                StyleFallbackCategory::Media => "media",
                StyleFallbackCategory::EnhancedCell => "enhanced-cell",
                StyleFallbackCategory::Cell => "cell",
                StyleFallbackCategory::Unsupported => "unsupported",
            }),
        );
        fields.insert(
            "degradationReason".to_owned(),
            manifest_string_value(entry.degradation_reason()),
        );
        fields
            .insert("richOutcome".to_owned(), manifest_string_value(entry.rich_outcome().as_str()));
        fields
            .insert("cellOutcome".to_owned(), manifest_string_value(entry.cell_outcome().as_str()));
        fields
            .insert("degradationCode".to_owned(), manifest_string_value(entry.degradation_code()));
        fields.insert("access".to_owned(), manifest_string_value(entry.access().as_str()));
        fields.insert("dependency".to_owned(), manifest_string_value(entry.dependency().as_str()));
        fields.insert(
            "unknownPolicy".to_owned(),
            manifest_string_value(entry.unknown_policy().as_str()),
        );
        fields.insert("generation".to_owned(), manifest_string_value(entry.generation().as_str()));
        if let Some(color) = entry.semantic_color() {
            fields
                .insert("semanticColor".to_owned(), manifest_string_value(color.manifest_value()));
        }
        JsonValue::Object(fields)
    }

    fn variant_json(variant: StyleVariantContract) -> JsonValue {
        let mut fields = BTreeMap::new();
        fields.insert("prefix".to_owned(), manifest_string_value(variant.prefix()));
        fields.insert("property".to_owned(), manifest_string_value(variant.property()));
        fields
            .insert("dependency".to_owned(), manifest_string_value(variant.dependency().as_str()));
        fields.insert(
            "requiredCapability".to_owned(),
            manifest_string_value(variant.required_capability().as_str()),
        );
        fields.insert("exactTier".to_owned(), JsonValue::Bool(variant.requires_exact_tier()));
        fields.insert(
            "unknownPolicy".to_owned(),
            manifest_string_value(variant.unknown_policy().as_str()),
        );
        fields
            .insert("generation".to_owned(), manifest_string_value(variant.generation().as_str()));
        fields.insert("supported".to_owned(), JsonValue::Bool(variant.is_supported()));
        if let Some(reason) = variant.support_reason() {
            fields.insert("supportReason".to_owned(), manifest_string_value(reason));
        }
        fields.insert(
            "dependencies".to_owned(),
            manifest_array(
                variant.dependencies().iter().map(|value| manifest_string_value(*value)),
            ),
        );
        JsonValue::Object(fields)
    }

    fn exact_keys(value: &BTreeMap<String, JsonValue>, expected: &[&str], label: &str) {
        let mut actual = value.keys().map(String::as_str).collect::<Vec<_>>();
        let mut expected = expected.to_vec();
        actual.sort_unstable();
        expected.sort_unstable();
        assert_eq!(actual, expected, "{label} fields differ");
    }

    fn canonical_json(value: &JsonValue) -> String {
        match value {
            JsonValue::Null => String::from("null"),
            JsonValue::Bool(value) => value.to_string(),
            JsonValue::Number(value) => value.clone(),
            JsonValue::String(value) => super::json_string(value),
            JsonValue::Array(values) => {
                format!("[{}]", values.iter().map(canonical_json).collect::<Vec<_>>().join(","))
            }
            JsonValue::Object(values) => format!(
                "{{{}}}",
                values
                    .iter()
                    .map(|(key, value)| {
                        format!("{}:{}", super::json_string(key), canonical_json(value))
                    })
                    .collect::<Vec<_>>()
                    .join(",")
            ),
        }
    }

    fn without_manifest_digest(value: &JsonValue) -> JsonValue {
        let mut value = value.clone();
        let object = value.as_object_mut_for_test();
        object.remove("manifestDigest");
        value
    }

    fn manifest_digest_payload(value: &JsonValue) -> JsonValue {
        let mut value = without_manifest_digest(value);
        value.as_object_mut_for_test().remove("vectors");
        value
    }

    fn decode_hex(value: &str) -> Vec<u8> {
        assert_eq!(value.len() % 2, 0, "golden hex has an odd length");
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let high = char::from(pair[0]).to_digit(16).expect("hex high nibble");
                let low = char::from(pair[1]).to_digit(16).expect("hex low nibble");
                u8::try_from((high << 4) | low).expect("hex byte")
            })
            .collect()
    }

    #[expect(
        clippy::many_single_char_names,
        reason = "SHA-256 compression uses standard state lanes."
    )]
    #[expect(
        clippy::too_many_lines,
        reason = "The test-only digest keeps manifest verification hermetic."
    )]
    fn sha256_hex(value: &[u8]) -> String {
        const INITIAL: [u32; 8] = [
            0x6a09_e667,
            0xbb67_ae85,
            0x3c6e_f372,
            0xa54f_f53a,
            0x510e_527f,
            0x9b05_688c,
            0x1f83_d9ab,
            0x5be0_cd19,
        ];
        const ROUND: [u32; 64] = [
            0x428a_2f98,
            0x7137_4491,
            0xb5c0_fbcf,
            0xe9b5_dba5,
            0x3956_c25b,
            0x59f1_11f1,
            0x923f_82a4,
            0xab1c_5ed5,
            0xd807_aa98,
            0x1283_5b01,
            0x2431_85be,
            0x550c_7dc3,
            0x72be_5d74,
            0x80de_b1fe,
            0x9bdc_06a7,
            0xc19b_f174,
            0xe49b_69c1,
            0xefbe_4786,
            0x0fc1_9dc6,
            0x240c_a1cc,
            0x2de9_2c6f,
            0x4a74_84aa,
            0x5cb0_a9dc,
            0x76f9_88da,
            0x983e_5152,
            0xa831_c66d,
            0xb003_27c8,
            0xbf59_7fc7,
            0xc6e0_0bf3,
            0xd5a7_9147,
            0x06ca_6351,
            0x1429_2967,
            0x27b7_0a85,
            0x2e1b_2138,
            0x4d2c_6dfc,
            0x5338_0d13,
            0x650a_7354,
            0x766a_0abb,
            0x81c2_c92e,
            0x9272_2c85,
            0xa2bf_e8a1,
            0xa81a_664b,
            0xc24b_8b70,
            0xc76c_51a3,
            0xd192_e819,
            0xd699_0624,
            0xf40e_3585,
            0x106a_a070,
            0x19a4_c116,
            0x1e37_6c08,
            0x2748_774c,
            0x34b0_bcb5,
            0x391c_0cb3,
            0x4ed8_aa4a,
            0x5b9c_ca4f,
            0x682e_6ff3,
            0x748f_82ee,
            0x78a5_636f,
            0x84c8_7814,
            0x8cc7_0208,
            0x90be_fffa,
            0xa450_6ceb,
            0xbef9_a3f7,
            0xc671_78f2,
        ];
        let bit_length = u64::try_from(value.len()).unwrap_or(u64::MAX / 8).saturating_mul(8);
        let mut padded = value.to_vec();
        padded.push(0x80);
        while padded.len() % 64 != 56 {
            padded.push(0);
        }
        padded.extend_from_slice(&bit_length.to_be_bytes());
        let mut state = INITIAL;
        for chunk in padded.chunks_exact(64) {
            let mut words = [0_u32; 64];
            for (index, word) in words[..16].iter_mut().enumerate() {
                let offset = index * 4;
                *word = u32::from_be_bytes([
                    chunk[offset],
                    chunk[offset + 1],
                    chunk[offset + 2],
                    chunk[offset + 3],
                ]);
            }
            for index in 16..64 {
                let first = words[index - 15].rotate_right(7)
                    ^ words[index - 15].rotate_right(18)
                    ^ (words[index - 15] >> 3);
                let second = words[index - 2].rotate_right(17)
                    ^ words[index - 2].rotate_right(19)
                    ^ (words[index - 2] >> 10);
                words[index] = words[index - 16]
                    .wrapping_add(first)
                    .wrapping_add(words[index - 7])
                    .wrapping_add(second);
            }
            let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
            for index in 0..64 {
                let choice = (e & f) ^ ((!e) & g);
                let majority = (a & b) ^ (a & c) ^ (b & c);
                let first = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
                let second = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
                let temp1 = h
                    .wrapping_add(first)
                    .wrapping_add(choice)
                    .wrapping_add(ROUND[index])
                    .wrapping_add(words[index]);
                let temp2 = second.wrapping_add(majority);
                h = g;
                g = f;
                f = e;
                e = d.wrapping_add(temp1);
                d = c;
                c = b;
                b = a;
                a = temp1.wrapping_add(temp2);
            }
            state[0] = state[0].wrapping_add(a);
            state[1] = state[1].wrapping_add(b);
            state[2] = state[2].wrapping_add(c);
            state[3] = state[3].wrapping_add(d);
            state[4] = state[4].wrapping_add(e);
            state[5] = state[5].wrapping_add(f);
            state[6] = state[6].wrapping_add(g);
            state[7] = state[7].wrapping_add(h);
        }
        state.iter().fold(String::with_capacity(64), |mut output, word| {
            let _ = write!(output, "{word:08x}");
            output
        })
    }

    #[test]
    fn canonical_catalog_covers_every_family_and_is_self_consistent() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        catalog.validate().expect("catalog validation");
        assert_eq!(catalog.len(), STYLE_CATALOG_ENTRY_COUNT);
        assert!(
            StylePropertyFamily::ALL.iter().all(|family| catalog.family(*family).next().is_some())
        );
        assert!(catalog.unsupported().count() >= 10);
        assert_eq!(catalog.registry().entries().len(), catalog.entries().len());
        for (left, right) in catalog.entries().iter().zip(catalog.entries().iter().skip(1)) {
            assert!(left.id() < right.id());
        }
    }

    #[test]
    fn accepted_defaults_inheritance_and_invalidation_are_explicit() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let display = catalog.get_by_name(STYLE_CORE_NAMESPACE, "display").expect("display");
        assert!(display.is_unsupported());
        assert_eq!(display.invalidation(), StyleInvalidation::None);
        assert!(display.unsupported_reason().is_some());
        let position = catalog.get_by_name(STYLE_CORE_NAMESPACE, "position").expect("position");
        assert!(position.is_supported());

        let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width");
        assert_eq!(width.initial_value(), &StyleValue::Length(LayoutLength::Auto));
        assert_eq!(width.inheritance(), StyleInheritance::NotInherited);
        assert_eq!(width.invalidation(), StyleInvalidation::Layout);
        assert_eq!(
            width.dirty_flags(),
            DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST)
        );
        assert!(width.is_supported());

        let text_align =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "text-align").expect("text-align");
        assert_eq!(text_align.inheritance(), StyleInheritance::Inherited);
        assert_eq!(
            text_align.dirty_flags(),
            DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::HIT_TEST)
        );

        let cursor =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "cursor-shape").expect("cursor-shape");
        assert_eq!(cursor.fallback(), StyleFallbackCategory::Cell);
        assert_eq!(cursor.invalidation(), StyleInvalidation::Paint);

        let color = catalog.get_by_name(STYLE_CORE_NAMESPACE, "color").expect("color");
        assert_eq!(
            color.initial_value(),
            &StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)
        );
        assert_eq!(color.semantic_color(), Some(StyleColor::TerminalDefault));
        assert_eq!(color.inheritance(), StyleInheritance::Inherited);
        let background = catalog
            .get_by_name(STYLE_CORE_NAMESPACE, "background-color")
            .expect("background color");
        assert_eq!(background.semantic_color(), Some(StyleColor::Token("canvas")));

        let z_index = catalog.get_by_name(STYLE_CORE_NAMESPACE, "z-index").expect("z-index");
        assert!(z_index.dirty_flags().contains(DirtyFlags::HIT_TEST));
    }

    #[test]
    fn positioning_catalog_rows_are_accepted_with_bounded_length_values() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in
            ["position", "inset", "inset-inline", "inset-block", "top", "right", "bottom", "left"]
        {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_supported(), "{name}");
            assert!(entry.is_authorable(), "{name}");
            assert_eq!(entry.invalidation(), StyleInvalidation::Layout, "{name}");
        }
        let inset = catalog.get_by_name(STYLE_CORE_NAMESPACE, "inset").expect("inset");
        assert_eq!(inset.value_policy(), StyleCatalogValuePolicy::PositionLength);
        assert!(matches!(inset.value_type(), StyleValueType::Length { max_flex_weight: 0, .. }));
        assert!(inset.validate_authorable_value(&StyleValue::Length(LayoutLength::Auto)).is_ok());
        assert!(
            inset.validate_authorable_value(&StyleValue::Length(LayoutLength::Fixed(2))).is_ok()
        );
        assert!(
            inset
                .validate_authorable_value(&StyleValue::Length(LayoutLength::Percent(2_500)))
                .is_ok()
        );
        assert!(
            inset
                .validate_authorable_value(&StyleValue::Length(LayoutLength::Flex {
                    grow: 1,
                    shrink: 1
                }))
                .is_err()
        );
    }

    #[test]
    fn value_policies_reject_overbroad_lengths_and_grid_syntax() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let gap = catalog.get_by_name(STYLE_CORE_NAMESPACE, "gap").expect("gap");
        assert!(gap.validate_value(&StyleValue::Length(LayoutLength::Auto)).is_err());
        assert!(gap.validate_value(&StyleValue::Length(LayoutLength::Percent(5_000))).is_ok());

        let border =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "border-width").expect("border width");
        assert!(
            border
                .validate_value(&StyleValue::Length(LayoutLength::Flex { grow: 1, shrink: 0 }))
                .is_err()
        );
        assert!(border.validate_value(&StyleValue::Length(LayoutLength::Fixed(1))).is_ok());

        let grid = catalog
            .get_by_name(STYLE_CORE_NAMESPACE, "grid-template-columns")
            .expect("grid columns");
        assert!(grid.validate_value(&StyleValue::text("repeat(2, minmax(8c, 1fr)) 25%")).is_ok());
        assert!(grid.validate_value(&StyleValue::text("browser-css")).is_err());
        assert!(grid.validate_value(&StyleValue::text("repeat(64, repeat(2, 1fr))")).is_err());
        assert!(grid.validate_value(&StyleValue::text("12.5% 1fr")).is_ok());
        assert!(grid.validate_value(&StyleValue::text("12.345% 1fr")).is_err());

        let ratio = catalog.get_by_name(STYLE_CORE_NAMESPACE, "aspect-ratio").expect("ratio");
        assert!(ratio.is_unsupported());
        assert!(ratio.unsupported_reason().is_some());
        assert!(ratio.validate_value(&StyleValue::fraction(0, 1)).is_err());
        assert!(ratio.validate_value(&StyleValue::fraction(16, 9)).is_ok());

        let tab_size = catalog.get_by_name(STYLE_CORE_NAMESPACE, "tab-size").expect("tab size");
        assert_eq!(tab_size.initial_value(), &StyleValue::Integer(4));
        assert!(tab_size.validate_value(&StyleValue::Integer(4)).is_ok());
        assert!(tab_size.validate_value(&StyleValue::Integer(5)).is_err());
    }

    #[test]
    fn utility_inventory_resolves_only_closed_catalog_properties() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for contract in catalog.utility_contracts() {
            let entry = catalog
                .get_by_name(STYLE_CORE_NAMESPACE, contract.property())
                .expect("utility property");
            assert!(entry.is_supported() && entry.is_authorable());
        }
        assert_eq!(catalog.property_for_utility("row").expect("row").name(), "direction");
        assert_eq!(catalog.property_for_utility("gap-3").expect("gap").name(), "gap");
        assert!(catalog.property_for_utility("gap-").is_none());
        assert!(catalog.property_for_utility("hover").is_none());
        assert!(catalog.property_for_utility("@md").is_none());
        assert!(catalog.property_for_utility("ring-3").is_some());
        assert!(catalog.property_for_utility("ring-red").is_some());
        let justify =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "justify-content").expect("justify-content");
        assert_eq!(
            justify.value_type().enum_values().expect("justify values"),
            ["center", "end", "space-around", "space-between", "space-evenly", "start",]
        );
    }

    #[test]
    fn paint_state_responsive_capability_route_and_motion_contracts_are_explicit() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let paint =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "background-gradient").expect("gradient");
        assert_eq!(paint.capability(), StyleCapabilityRequirement::None);
        assert_eq!(paint.degradation(), StyleFallbackCategory::Unsupported);
        assert!(paint.is_unsupported());
        assert!(!paint.degradation_reason().is_empty());
        let ring = catalog.get_by_name(STYLE_CORE_NAMESPACE, "outline-width").expect("focus ring");
        assert_eq!(ring.value_policy(), StyleCatalogValuePolicy::FixedLength);
        assert_eq!(ring.fallback(), StyleFallbackCategory::EnhancedCell);

        let hover = catalog.get_by_name(STYLE_CORE_NAMESPACE, "hover").expect("hover");
        assert_eq!(hover.capability(), StyleCapabilityRequirement::Mouse);
        assert_eq!(
            hover.dirty_flags(),
            DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::SEMANTICS)
                .union(DirtyFlags::HIT_TEST)
        );

        let viewport =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "viewport-width").expect("viewport");
        assert_eq!(viewport.family(), StylePropertyFamily::Responsive);
        assert!(viewport.is_context_only());
        assert_eq!(viewport.dependency(), StyleCatalogDependency::Viewport);
        assert_eq!(viewport.unknown_policy(), StyleContextUnknownPolicy::Inactive);
        assert_eq!(viewport.generation(), StyleContextGeneration::Viewport);
        assert!(viewport.validate_authorable_value(&StyleValue::Integer(80)).is_err());
        assert_eq!(viewport.initial_value(), &StyleValue::Integer(0));
        assert!(viewport.validate_value(&StyleValue::Integer(80)).is_ok());
        assert!(viewport.validate_value(&StyleValue::Integer(-1)).is_err());

        let graphics = catalog.get_by_name(STYLE_CORE_NAMESPACE, "graphics").expect("graphics");
        assert_eq!(graphics.family(), StylePropertyFamily::Capability);
        assert_eq!(graphics.degradation(), StyleFallbackCategory::Cell);
        let route = catalog.get_by_name(STYLE_CORE_NAMESPACE, "route").expect("route");
        assert_eq!(route.family(), StylePropertyFamily::Route);
        assert!(route.validate_value(&StyleValue::enum_member("ssh")).is_ok());
        assert!(route.validate_value(&StyleValue::enum_member("kitty")).is_err());

        let motion = catalog
            .get_by_name(STYLE_CORE_NAMESPACE, "transition-property")
            .expect("transition property");
        assert!(motion.is_unsupported());
        assert!(motion.support_reason().is_some());
        let animation =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "animation-name").expect("animation name");
        assert!(animation.is_unsupported());
        assert!(animation.support_reason().is_some());
        let interactive = catalog
            .variant_contracts()
            .iter()
            .find(|variant| variant.prefix() == "interactive-graphics")
            .expect("interactive graphics variant");
        assert!(interactive.is_supported());
        assert!(interactive.requires_exact_tier());
        for prefix in ["group-hover", "peer-focus", "@<container-condition>"] {
            let variant = catalog
                .variant_contracts()
                .iter()
                .find(|variant| variant.prefix() == prefix)
                .expect("relationship or container variant contract");
            assert!(variant.is_supported());
            assert!(variant.support_reason().is_none());
        }
        for prefix in ["group-<selector>", "peer-<selector>"] {
            let variant = catalog
                .variant_contracts()
                .iter()
                .find(|variant| variant.prefix() == prefix)
                .expect("unsupported relationship selector contract");
            assert!(!variant.is_supported());
            assert!(variant.support_reason().is_some());
        }
        let keyframes = catalog
            .variant_contracts()
            .iter()
            .find(|variant| variant.prefix() == "keyframes")
            .expect("unsupported animation variant contract");
        assert!(!keyframes.is_supported());
        assert!(keyframes.support_reason().is_some());
    }

    #[test]
    fn paint_degradation_is_complete_and_conservative() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let mut ids = BTreeMap::new();
        for entry in catalog.entries() {
            assert!(ids.insert(entry.id(), entry.name()).is_none(), "duplicate {}", entry.id());
            let coverage = entry.paint_degradation();
            assert!(!coverage.reason_code().is_empty(), "missing reason code for {}", entry.name());
            if entry.is_supported() && style_ir_lowers_property(entry.name()) {
                assert_eq!(
                    coverage.capability(),
                    entry.capability(),
                    "capability drift for {}",
                    entry.name()
                );
            } else {
                assert_eq!(coverage.capability(), StyleCapabilityRequirement::None);
            }
            if entry.is_unsupported() || !style_ir_lowers_property(entry.name()) {
                assert_eq!(coverage.rich(), StylePaintRichOutcome::Unsupported, "{}", entry.name());
                assert_eq!(coverage.cell(), StylePaintCellOutcome::Unsupported, "{}", entry.name());
            } else {
                assert_ne!(coverage.rich(), StylePaintRichOutcome::Unsupported, "{}", entry.name());
                assert_ne!(coverage.cell(), StylePaintCellOutcome::Unsupported, "{}", entry.name());
            }
        }
        assert_eq!(ids.len(), STYLE_CATALOG_ENTRY_COUNT);
        assert!(
            catalog.entries().iter().all(|entry| !entry.paint_degradation().rich().is_graphics())
        );

        let radius = catalog.get_by_name(STYLE_CORE_NAMESPACE, "border-radius").expect("radius");
        assert_eq!(radius.rich_outcome(), StylePaintRichOutcome::EnhancedCell);
        assert_eq!(radius.cell_outcome(), StylePaintCellOutcome::Approximation);
        assert_eq!(radius.degradation_code(), "rounded-cell-approximation");

        let opacity = catalog.get_by_name(STYLE_CORE_NAMESPACE, "opacity").expect("opacity");
        assert_eq!(opacity.capability(), StyleCapabilityRequirement::None);
        assert_eq!(opacity.cell_outcome(), StylePaintCellOutcome::Approximation);
        assert_eq!(opacity.degradation_code(), "opacity-cell-approximation");

        for (name, code) in [
            ("background-gradient", "gradient-unavailable"),
            ("box-shadow", "shadow-unavailable"),
            ("transform", "transform-unavailable"),
            ("animation-name", "animation-unavailable"),
        ] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert_eq!(entry.rich_outcome(), StylePaintRichOutcome::Unsupported, "{name}");
            assert_eq!(entry.cell_outcome(), StylePaintCellOutcome::Unsupported, "{name}");
            assert_eq!(entry.degradation_code(), code, "{name}");
        }
    }

    #[test]
    fn non_default_catalog_values_have_an_observable_lowering_or_reject() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let default_style = crate::style_ir::StyleIR::default();
        for entry in catalog.entries() {
            let value = non_default_value(entry);
            let layer = if entry.is_context_only() {
                crate::StyleCascadeLayer::State
            } else {
                crate::StyleCascadeLayer::Inline
            };
            let input =
                crate::StyleCascadeInput::from_declarations([crate::StyleCascadeDeclaration::new(
                    layer,
                    entry.id(),
                    value,
                )])
                .expect("declaration input");
            let cascade = crate::StyleCascade::new(&catalog).resolve(&input);
            if !entry.is_supported() {
                assert!(cascade.is_err(), "{} must reject in cascade", entry.name());
                continue;
            }
            let cascade = cascade.expect("accepted declaration");
            let style = crate::style_ir::StyleIR::try_from_cascade(&catalog, &cascade);
            if style_ir_lowers_property(entry.name()) {
                let style = style.expect("implemented StyleIR lowering");
                assert_ne!(
                    style.canonical_bytes(),
                    default_style.canonical_bytes(),
                    "{} must affect StyleIR",
                    entry.name()
                );
                crate::cell_lowering::lower_style(&style).expect("cell lowering");
            } else {
                assert!(style.is_err(), "{} must reject without a StyleIR lowering", entry.name());
            }
        }
    }

    fn non_default_value(entry: &StyleCatalogEntry) -> StyleValue {
        match entry.initial_value() {
            StyleValue::Boolean(value) => StyleValue::Boolean(!value),
            StyleValue::Integer(_) if entry.name() == "tab-size" => StyleValue::Integer(4),
            StyleValue::Integer(_) => StyleValue::Integer(1),
            StyleValue::FixedPoint { scale, .. } => {
                StyleValue::fixed_point(if *scale == 3 { 500 } else { 200 }, *scale)
            }
            StyleValue::Fraction { .. } => StyleValue::fraction(2, 1),
            StyleValue::Length(_) => StyleValue::Length(LayoutLength::Fixed(1)),
            StyleValue::Color(_) | StyleValue::SemanticColor(_) => {
                StyleValue::Color(PaintColor::rgb(1, 2, 3))
            }
            StyleValue::Text(_) if entry.name().starts_with("grid-") => StyleValue::text("1c"),
            StyleValue::Text(_) => StyleValue::text("changed"),
            StyleValue::Bytes(_) => StyleValue::bytes([1]),
            StyleValue::Enum(value) => entry
                .value_type()
                .enum_values()
                .and_then(|values| values.iter().find(|candidate| *candidate != value))
                .map_or_else(
                    || StyleValue::enum_member(value.clone()),
                    |value| StyleValue::enum_member(value.clone()),
                ),
        }
    }

    #[test]
    fn paint_schemas_reject_backend_strings_and_keep_typed_bounds() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let gradient =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "background-gradient").expect("gradient");
        assert!(gradient.validate_value(&StyleValue::text("linear-gradient(red, blue)")).is_ok());
        assert!(
            gradient
                .validate_authorable_value(&StyleValue::text("linear-gradient(red, blue)"))
                .is_err()
        );
        assert!(gradient.validate_value(&StyleValue::text("radial-gradient(red, blue)")).is_err());
        assert!(gradient.validate_value(&StyleValue::text("\\e[31mred")).is_err());
        assert!(gradient.validate_value(&StyleValue::text("url(image.png)")).is_err());

        let opacity = catalog.get_by_name(STYLE_CORE_NAMESPACE, "opacity").expect("opacity");
        assert!(opacity.validate_value(&StyleValue::fixed_point(0, 3)).is_ok());
        assert!(opacity.validate_value(&StyleValue::fixed_point(1_000, 3)).is_ok());
        assert!(opacity.validate_value(&StyleValue::fixed_point(1_001, 3)).is_err());

        let transform = catalog.get_by_name(STYLE_CORE_NAMESPACE, "transform").expect("transform");
        assert!(transform.is_unsupported());
        assert!(transform.support_reason().is_some());
        assert!(transform.validate_value(&StyleValue::text("\\e[2J")).is_err());
        let shadow = catalog.get_by_name(STYLE_CORE_NAMESPACE, "box-shadow").expect("shadow");
        assert!(shadow.is_unsupported());
        assert!(shadow.support_reason().is_some());
    }

    #[test]
    fn context_predicates_preserve_unknown_policy_and_generation_without_setters() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in
            ["hover", "viewport-width", "container-width", "color-depth", "route", "reduced-motion"]
        {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_context_only(), "{name}");
            assert!(entry.metadata().is_context_only(), "{name}");
            assert_eq!(entry.unknown_policy(), StyleContextUnknownPolicy::Inactive, "{name}");
            assert_ne!(entry.dependency(), StyleCatalogDependency::None, "{name}");
            assert_ne!(entry.generation(), StyleContextGeneration::Static, "{name}");
            assert!(entry.validate_authorable_value(entry.initial_value()).is_err(), "{name}");
        }
        let disabled = catalog.get_by_name(STYLE_CORE_NAMESPACE, "disabled").expect("disabled");
        assert!(disabled.is_authorable());
        assert!(disabled.validate_authorable_value(&StyleValue::Boolean(true)).is_ok());
        let disabled_variant = catalog
            .variant_contracts()
            .iter()
            .find(|variant| variant.prefix() == "disabled")
            .expect("disabled variant");
        assert_eq!(disabled_variant.dependency(), StyleCatalogDependency::State);
        assert!(disabled_variant.is_supported());
        for name in ["width", "color", "container-type", "outline-width"] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_authorable(), "{name}");
            assert_eq!(entry.unknown_policy(), StyleContextUnknownPolicy::NotApplicable, "{name}");
            assert_eq!(entry.dependency(), StyleCatalogDependency::None, "{name}");
            assert_eq!(entry.generation(), StyleContextGeneration::Static, "{name}");
            assert!(entry.validate_authorable_value(entry.initial_value()).is_ok(), "{name}");
        }
        let context_flags = DirtyFlags::LAYOUT
            .union(DirtyFlags::TEXT)
            .union(DirtyFlags::PAINT)
            .union(DirtyFlags::SEMANTICS)
            .union(DirtyFlags::HIT_TEST);
        for name in
            ["hover", "viewport-width", "container-width", "color-depth", "route", "reduced-motion"]
        {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert_eq!(entry.invalidation(), StyleInvalidation::AllContext, "{name}");
            assert_eq!(entry.dirty_flags(), context_flags, "{name}");
        }
    }

    #[test]
    fn metric_text_properties_close_over_layout_text_paint_and_hit_test() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let required = DirtyFlags::LAYOUT
            .union(DirtyFlags::TEXT)
            .union(DirtyFlags::PAINT)
            .union(DirtyFlags::HIT_TEST);
        for name in [
            "font-weight",
            "font-style",
            "line-height",
            "letter-spacing",
            "text-align",
            "text-wrap",
            "white-space",
            "text-overflow",
            "text-transform",
            "vertical-align",
            "tab-size",
            "word-break",
            "overflow-wrap",
            "glyph-profile",
            "unicode-width",
        ] {
            assert_eq!(
                catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name).dirty_flags(),
                required,
                "{name}"
            );
        }
        let selectable =
            catalog.get_by_name(STYLE_CORE_NAMESPACE, "selectable").expect("selectable");
        assert_eq!(selectable.dirty_flags(), DirtyFlags::SEMANTICS.union(DirtyFlags::HIT_TEST));
    }

    #[test]
    fn unsupported_browser_semantics_are_not_silent_fallbacks() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        for name in ["float", "font-family", "font-size", "content", "cursor"] {
            let entry = catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name);
            assert!(entry.is_unsupported());
            assert_eq!(entry.fallback(), StyleFallbackCategory::Unsupported);
            assert_eq!(entry.invalidation(), StyleInvalidation::None);
            assert!(entry.unsupported_reason().is_some());
        }
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "The closed manifest test keeps every catalog compatibility field in one audit."
    )]
    fn generated_catalog_metadata_is_deterministic_and_manifest_mentions_every_entry() {
        let catalog = StyleCatalog::try_canonical().expect("canonical catalog");
        let metadata = catalog.frontend_metadata().expect("frontend metadata");
        assert_eq!(metadata, catalog.frontend_metadata().expect("repeat metadata"));
        assert!(metadata.contains("STYLE_CATALOG_PROPERTIES"));
        assert!(metadata.contains("STYLE_CATALOG_REVISION"));
        assert!(metadata.contains("STYLE_CATALOG_MANIFEST_DIGEST"));
        assert!(metadata.contains("STYLE_REGISTRY_REVISION"));
        assert!(metadata.contains("StyleCatalogFamily = \"sizing\""));
        assert!(metadata.contains("StyleCatalogInvalidation = \"none\""));
        assert!(metadata.contains("StyleCatalogCapability = \"none\""));
        assert!(metadata.contains("StyleCatalogDegradation = \"cell\""));
        assert!(metadata.contains("StyleCatalogAccess = \"authorable\""));
        assert!(metadata.contains("StyleCatalogDependency = \"none\""));
        assert!(metadata.contains("StyleCatalogUnknownPolicy = \"inactive\""));
        assert!(metadata.contains("StyleCatalogGeneration = \"static\""));
        assert!(metadata.contains("STYLE_VARIANT_INVENTORY"));
        assert!(metadata.contains("StyleCatalogPropertyId"));
        assert!(metadata.contains("StyleCatalogPropertyName"));
        assert!(metadata.contains("StyleCatalogUtilityValue"));
        assert!(metadata.contains("unsupportedReason: string"));
        assert!(metadata.contains("degradationReason: string"));

        let document = JsonParser::new(MANIFEST).parse();
        let root = manifest_object(&document, "catalog manifest");
        exact_keys(
            root,
            &[
                "contractId",
                "revision",
                "registryRevision",
                "hashAlgorithm",
                "digestScope",
                "namespace",
                "entryOrder",
                "families",
                "invalidationClasses",
                "capabilityRequirements",
                "degradationCategories",
                "accessModes",
                "dependencies",
                "unknownPolicies",
                "generationScopes",
                "unsupportedPolicy",
                "idNameLock",
                "utilityInventory",
                "acceptedPropertyInventory",
                "entries",
                "entryCount",
                "variantInventory",
                "vectors",
                "manifestDigest",
            ],
            "catalog manifest",
        );
        assert_eq!(manifest_string(root, "contractId"), "sytui.style-catalog");
        assert_eq!(manifest_string(root, "revision"), "0.10");
        assert_eq!(manifest_string(root, "registryRevision"), "0.3");
        assert_eq!(manifest_string(root, "hashAlgorithm"), "sha256");
        assert_eq!(
            manifest_string(root, "digestScope"),
            "canonical-json-with-manifestDigest-and-vectors-omitted"
        );
        assert_eq!(manifest_string(root, "namespace"), STYLE_CORE_NAMESPACE);
        assert_eq!(manifest_string(root, "entryOrder"), "ascending id");
        assert_eq!(
            manifest_string(root, "unsupportedPolicy"),
            "browser/document properties are retained as explicit unsupported entries with no invalidation"
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "families"), "families"),
            vec![
                "sizing",
                "flow",
                "grid",
                "spacing",
                "overflow",
                "typography",
                "terminal-cell",
                "border",
                "cursor",
                "paint",
                "interaction",
                "responsive",
                "capability",
                "route",
                "motion",
            ]
        );
        assert_eq!(
            manifest_string_array(
                manifest_field(root, "invalidationClasses"),
                "invalidation classes"
            ),
            vec![
                "none",
                "layout",
                "text",
                "paint",
                "layout-text",
                "layout-paint",
                "text-paint",
                "semantics-hit-test",
                "paint-semantics-hit-test",
                "layout-text-paint",
                "layout-text-paint-semantics-hit-test",
            ]
        );
        assert_eq!(
            manifest_string_array(
                manifest_field(root, "capabilityRequirements"),
                "capability requirements"
            ),
            vec![
                "none",
                "truecolor",
                "mouse",
                "pixel-geometry",
                "synchronized-output",
                "media",
                "composited-media",
                "interactive-graphics",
                "remote-session",
            ]
        );
        assert_eq!(
            manifest_string_array(
                manifest_field(root, "degradationCategories"),
                "degradation categories"
            ),
            vec!["cell", "enhanced-cell", "media", "composited-media", "unsupported"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "accessModes"), "access modes"),
            vec!["authorable", "context-only"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "dependencies"), "dependencies"),
            vec!["none", "state", "viewport", "container", "capability", "route", "reduced-motion"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "unknownPolicies"), "unknown policies"),
            vec!["inactive", "not-applicable"]
        );
        assert_eq!(
            manifest_string_array(manifest_field(root, "generationScopes"), "generation scopes"),
            vec!["static", "frame", "viewport", "container", "capability-profile", "route-session"]
        );
        assert_eq!(
            manifest_number(manifest_field(root, "entryCount").as_u64()),
            manifest_number(catalog.len() as u64)
        );

        let accepted_inventory = manifest_field(root, "acceptedPropertyInventory").as_array();
        let expected_accepted_inventory = catalog
            .entries()
            .iter()
            .filter(|entry| entry.is_supported())
            .map(|entry| {
                manifest_object_value([
                    ("id", manifest_number(u64::from(entry.id().get()))),
                    ("name", manifest_string_value(entry.name())),
                    ("family", manifest_string_value(entry.family().as_str())),
                    ("valueKind", manifest_string_value(entry.value_type().kind().as_str())),
                    ("valuePolicy", manifest_string_value(entry.value_policy().as_str())),
                    ("capability", manifest_string_value(entry.capability().as_str())),
                    (
                        "degradation",
                        manifest_string_value(match entry.degradation() {
                            StyleFallbackCategory::CompositedMedia => "composited-media",
                            StyleFallbackCategory::Media => "media",
                            StyleFallbackCategory::EnhancedCell => "enhanced-cell",
                            StyleFallbackCategory::Cell => "cell",
                            StyleFallbackCategory::Unsupported => "unsupported",
                        }),
                    ),
                    ("access", manifest_string_value(entry.access().as_str())),
                    ("dependency", manifest_string_value(entry.dependency().as_str())),
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(accepted_inventory, expected_accepted_inventory);

        let entries = manifest_field(root, "entries").as_array();
        let expected_entries = catalog.entries().iter().map(catalog_entry_json).collect::<Vec<_>>();
        for (index, (actual, expected)) in entries.iter().zip(expected_entries.iter()).enumerate() {
            assert_eq!(actual, expected, "manifest catalog entry {index} differs");
        }
        assert_eq!(entries.len(), expected_entries.len(), "manifest catalog entry count differs");

        let lock = manifest_field(root, "idNameLock")
            .as_array()
            .iter()
            .map(|entry| {
                let entry = manifest_object(entry, "ID/name lock row");
                exact_keys(entry, &["id", "name"], "ID/name lock row");
                manifest_object_value([
                    ("id", manifest_field(entry, "id").clone()),
                    ("name", manifest_field(entry, "name").clone()),
                ])
            })
            .collect::<Vec<_>>();
        let expected_lock = STYLE_CATALOG_ID_NAME_LOCK
            .iter()
            .map(|(id, name)| {
                manifest_object_value([
                    ("id", manifest_number(u64::from(*id))),
                    ("name", manifest_string_value(*name)),
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(lock, expected_lock, "manifest ID/name lock differs");

        let utilities = manifest_field(root, "utilityInventory")
            .as_array()
            .iter()
            .map(|entry| {
                let entry = manifest_object(entry, "utility inventory row");
                exact_keys(entry, &["utility", "properties", "values"], "utility inventory row");
                manifest_object_value([
                    ("utility", manifest_field(entry, "utility").clone()),
                    ("properties", manifest_field(entry, "properties").clone()),
                    ("values", manifest_field(entry, "values").clone()),
                ])
            })
            .collect::<Vec<_>>();
        let expected_utilities = STYLE_UTILITY_INVENTORY
            .iter()
            .map(|contract| {
                manifest_object_value([
                    ("utility", manifest_string_value(contract.utility())),
                    (
                        "properties",
                        manifest_array(
                            contract
                                .properties()
                                .iter()
                                .map(|property| manifest_string_value(*property)),
                        ),
                    ),
                    (
                        "values",
                        manifest_array(
                            contract.values().iter().map(|value| manifest_string_value(*value)),
                        ),
                    ),
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(utilities, expected_utilities, "manifest utility inventory differs");

        let variants = manifest_field(root, "variantInventory").as_array();
        let expected_variants =
            STYLE_VARIANT_INVENTORY.iter().copied().map(variant_json).collect::<Vec<_>>();
        for (index, (actual, expected)) in variants.iter().zip(expected_variants.iter()).enumerate()
        {
            assert_eq!(actual, expected, "manifest variant inventory row {index} differs");
        }
        assert_eq!(
            variants.len(),
            expected_variants.len(),
            "manifest variant inventory count differs"
        );

        let vector = manifest_field(root, "vectors").as_array();
        assert_eq!(vector.len(), 1);
        let vector = manifest_object(&vector[0], "catalog golden vector");
        exact_keys(
            vector,
            &[
                "id",
                "catalogRevision",
                "registryRevision",
                "entryCount",
                "canonicalBytesHex",
                "canonicalBytesSha256",
                "frontendMetadataUtf8Hex",
                "frontendMetadataSha256",
            ],
            "catalog golden vector",
        );
        assert_eq!(manifest_string(vector, "id"), "layout-text-cell-catalog");
        assert_eq!(manifest_string(vector, "catalogRevision"), "0.10");
        assert_eq!(manifest_string(vector, "registryRevision"), "0.3");
        assert_eq!(manifest_field(vector, "entryCount").as_u64(), catalog.len() as u64);
        let binary = decode_hex(manifest_string(vector, "canonicalBytesHex"));
        let frontend = decode_hex(manifest_string(vector, "frontendMetadataUtf8Hex"));
        let expected_binary = catalog.canonical_bytes().expect("catalog binary");
        assert_eq!(binary, expected_binary);
        assert_eq!(frontend, metadata.as_bytes());
        assert_eq!(sha256_hex(&binary), manifest_string(vector, "canonicalBytesSha256"));
        assert_eq!(sha256_hex(&frontend), manifest_string(vector, "frontendMetadataSha256"));
        let manifest_digest = manifest_string(root, "manifestDigest");
        assert_eq!(manifest_digest, STYLE_CATALOG_MANIFEST_DIGEST);
        assert_eq!(
            sha256_hex(canonical_json(&manifest_digest_payload(&document)).as_bytes()),
            manifest_digest
        );
    }

    #[test]
    fn canonical_registry_facade_contains_the_same_rows() {
        let catalog = canonical_style_catalog().expect("canonical catalog");
        let registry = canonical_style_registry().expect("canonical registry");
        let owned = StyleRegistry::canonical().expect("owned canonical registry");
        assert_eq!(registry.entries(), catalog.registry().entries());
        assert_eq!(owned, registry.clone());
        assert_eq!(registry.entries().len(), STYLE_CATALOG_ENTRY_COUNT);
    }
}

// The registry core deliberately keeps its constructor error helper private;
// this tiny crate-visible bridge avoids exposing construction internals just
// for catalog consistency checks.
