//! Terminal capability tiers, color depth and the evidence that selects them.

use super::StyleCapabilityRequirement;

/// Rendering tiers ordered from the portable cell floor to interactive media.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCapabilityTier {
    /// No current tier evidence is available.
    #[default]
    Unknown,
    /// Ordinary terminal cell output.
    Cell,
    /// Cell output with enhanced colour/input/update support.
    EnhancedCell,
    /// Static media output.
    Media,
    /// Geometry-aware composed media output.
    CompositedMedia,
    /// Placement-aware interactive graphics output.
    InteractiveGraphics,
}

impl StyleCapabilityTier {
    /// Every known tier in weakest-to-strongest order.
    pub const ALL: [Self; 5] = [
        Self::Cell,
        Self::EnhancedCell,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
    ];

    /// Return the stable tier spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Cell => "cell",
            Self::EnhancedCell => "enhanced-cell",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
        }
    }

    /// Return whether the tier is known.
    #[must_use]
    pub const fn is_known(self) -> bool {
        !matches!(self, Self::Unknown)
    }

    /// Return a stable ordinal, or `None` for unknown evidence.
    #[must_use]
    pub const fn rank(self) -> Option<u8> {
        match self {
            Self::Unknown => None,
            Self::Cell => Some(0),
            Self::EnhancedCell => Some(1),
            Self::Media => Some(2),
            Self::CompositedMedia => Some(3),
            Self::InteractiveGraphics => Some(4),
        }
    }

    /// Return whether this tier can provide the requested tier's appearance.
    #[must_use]
    pub const fn satisfies(self, requested: Self) -> bool {
        match (self.rank(), requested.rank()) {
            (Some(actual), Some(required)) => actual >= required,
            _ => false,
        }
    }

    /// Return the strongest tier at or below both arguments.
    #[must_use]
    pub const fn min(self, requested: Self) -> Self {
        match (self.rank(), requested.rank()) {
            (Some(actual), Some(required)) if actual <= required => self,
            (Some(_), Some(_)) => requested,
            _ => Self::Unknown,
        }
    }
}

/// Terminal colour-depth evidence used by colour capability variants.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleColorDepth {
    /// No current colour-depth evidence is available.
    #[default]
    Unknown,
    /// Monochrome output.
    Monochrome,
    /// ANSI 16-colour output.
    Ansi16,
    /// ANSI 256-colour output.
    Ansi256,
    /// Direct RGB output.
    TrueColor,
}

impl StyleColorDepth {
    /// Return the stable spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Monochrome => "monochrome",
            Self::Ansi16 => "ansi16",
            Self::Ansi256 => "ansi256",
            Self::TrueColor => "truecolor",
        }
    }

    fn matches_prefix(self, prefix: &str) -> bool {
        match prefix {
            "mono" => matches!(self, Self::Monochrome),
            "ansi16" => matches!(self, Self::Ansi16),
            "ansi256" => matches!(self, Self::Ansi256),
            "truecolor" => matches!(self, Self::TrueColor),
            _ => false,
        }
    }
}

/// Stable reason codes for capability decisions and downgrades.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCapabilityReasonCode {
    /// No trustworthy capability evidence is available.
    Unknown,
    /// Evidence belongs to a different profile or route generation.
    StaleGeneration,
    /// A lower visual tier was selected for the requested appearance.
    TierUnavailable,
    /// The requested colour depth was not proven.
    ColorDepthUnavailable,
    /// Mouse support was not proven.
    MouseUnavailable,
    /// Pixel geometry support was not proven.
    PixelGeometryUnavailable,
    /// Synchronized output support was not proven.
    SynchronizedOutputUnavailable,
    /// A remote route is required by the predicate.
    RouteUnavailable,
}

impl StyleCapabilityReasonCode {
    /// Return the stable machine-readable code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "capability-unknown",
            Self::StaleGeneration => "capability-stale-generation",
            Self::TierUnavailable => "capability-tier-unavailable",
            Self::ColorDepthUnavailable => "capability-color-depth-unavailable",
            Self::MouseUnavailable => "capability-mouse-unavailable",
            Self::PixelGeometryUnavailable => "capability-pixel-geometry-unavailable",
            Self::SynchronizedOutputUnavailable => "capability-synchronized-output-unavailable",
            Self::RouteUnavailable => "capability-route-unavailable",
        }
    }
}

/// One generation-scoped capability profile.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCapabilityEvidence {
    tier: StyleCapabilityTier,
    color_depth: StyleColorDepth,
    mouse: Option<bool>,
    pixel_geometry: Option<bool>,
    synchronized_output: Option<bool>,
    generation: u64,
}

impl StyleCapabilityEvidence {
    /// Construct a profile with a known tier and unknown optional features.
    #[must_use]
    pub const fn new(tier: StyleCapabilityTier, generation: u64) -> Self {
        Self {
            tier,
            color_depth: StyleColorDepth::Unknown,
            mouse: None,
            pixel_geometry: None,
            synchronized_output: None,
            generation,
        }
    }

    /// Construct an all-unknown profile for one generation.
    #[must_use]
    pub const fn unknown(generation: u64) -> Self {
        Self::new(StyleCapabilityTier::Unknown, generation)
    }

    /// Set colour-depth evidence without changing its generation.
    #[must_use]
    pub const fn with_color_depth(mut self, color_depth: StyleColorDepth) -> Self {
        self.color_depth = color_depth;
        self
    }

    /// Set mouse evidence without changing its generation.
    #[must_use]
    pub const fn with_mouse(mut self, supported: bool) -> Self {
        self.mouse = Some(supported);
        self
    }

    /// Set pixel-geometry evidence without changing its generation.
    #[must_use]
    pub const fn with_pixel_geometry(mut self, supported: bool) -> Self {
        self.pixel_geometry = Some(supported);
        self
    }

    /// Set synchronized-output evidence without changing its generation.
    #[must_use]
    pub const fn with_synchronized_output(mut self, supported: bool) -> Self {
        self.synchronized_output = Some(supported);
        self
    }

    /// Return the selected capability tier.
    #[must_use]
    pub const fn tier(self) -> StyleCapabilityTier {
        self.tier
    }

    /// Return the observed colour depth.
    #[must_use]
    pub const fn color_depth(self) -> StyleColorDepth {
        self.color_depth
    }

    /// Return the optional mouse observation.
    #[must_use]
    pub const fn mouse(self) -> Option<bool> {
        self.mouse
    }

    /// Return the optional pixel-geometry observation.
    #[must_use]
    pub const fn pixel_geometry(self) -> Option<bool> {
        self.pixel_geometry
    }

    /// Return the optional synchronized-output observation.
    #[must_use]
    pub const fn synchronized_output(self) -> Option<bool> {
        self.synchronized_output
    }

    /// Return the profile generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return whether this profile belongs to `generation`.
    #[must_use]
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    fn reason_for(
        self,
        required: StyleCapabilityRequirement,
        exact_tier: bool,
        expected_generation: u64,
    ) -> Option<StyleCapabilityReasonCode> {
        if !self.is_current(expected_generation) {
            return Some(StyleCapabilityReasonCode::StaleGeneration);
        }
        match required {
            StyleCapabilityRequirement::None => {
                if self.tier.is_known() {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::Unknown)
                }
            }
            StyleCapabilityRequirement::TrueColor => {
                if self.color_depth.matches_prefix("truecolor") {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::ColorDepthUnavailable)
                }
            }
            StyleCapabilityRequirement::Mouse => match self.mouse {
                Some(true) => None,
                Some(false) => Some(StyleCapabilityReasonCode::MouseUnavailable),
                None => Some(StyleCapabilityReasonCode::Unknown),
            },
            StyleCapabilityRequirement::PixelGeometry => match self.pixel_geometry {
                Some(true) => None,
                Some(false) => Some(StyleCapabilityReasonCode::PixelGeometryUnavailable),
                None => Some(StyleCapabilityReasonCode::Unknown),
            },
            StyleCapabilityRequirement::SynchronizedOutput => match self.synchronized_output {
                Some(true) => None,
                Some(false) => Some(StyleCapabilityReasonCode::SynchronizedOutputUnavailable),
                None => Some(StyleCapabilityReasonCode::Unknown),
            },
            StyleCapabilityRequirement::Media => {
                if self.tier.satisfies(StyleCapabilityTier::Media) {
                    None
                } else {
                    Some(if self.tier.is_known() {
                        StyleCapabilityReasonCode::TierUnavailable
                    } else {
                        StyleCapabilityReasonCode::Unknown
                    })
                }
            }
            StyleCapabilityRequirement::CompositedMedia => {
                if self.tier.satisfies(StyleCapabilityTier::CompositedMedia) {
                    None
                } else {
                    Some(if self.tier.is_known() {
                        StyleCapabilityReasonCode::TierUnavailable
                    } else {
                        StyleCapabilityReasonCode::Unknown
                    })
                }
            }
            StyleCapabilityRequirement::InteractiveGraphics => {
                if exact_tier {
                    if self.tier == StyleCapabilityTier::InteractiveGraphics {
                        None
                    } else {
                        Some(if self.tier.is_known() {
                            StyleCapabilityReasonCode::TierUnavailable
                        } else {
                            StyleCapabilityReasonCode::Unknown
                        })
                    }
                } else if self.tier.satisfies(StyleCapabilityTier::InteractiveGraphics) {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::TierUnavailable)
                }
            }
            StyleCapabilityRequirement::RemoteSession => {
                Some(StyleCapabilityReasonCode::RouteUnavailable)
            }
        }
    }

    pub(super) fn variant_reason(
        &self,
        prefix: &str,
        expected_generation: u64,
    ) -> Option<StyleCapabilityReasonCode> {
        let required = match prefix {
            "cell" => {
                return self.reason_for(
                    StyleCapabilityRequirement::None,
                    false,
                    expected_generation,
                );
            }
            "enhanced-cell" => {
                return if !self.is_current(expected_generation) {
                    Some(StyleCapabilityReasonCode::StaleGeneration)
                } else if self.tier.satisfies(StyleCapabilityTier::EnhancedCell) {
                    None
                } else if self.tier.is_known() {
                    Some(StyleCapabilityReasonCode::TierUnavailable)
                } else {
                    Some(StyleCapabilityReasonCode::Unknown)
                };
            }
            "media" | "gfx" => StyleCapabilityRequirement::Media,
            "composited-media" => StyleCapabilityRequirement::CompositedMedia,
            "interactive-graphics" => StyleCapabilityRequirement::InteractiveGraphics,
            "mono" | "ansi16" | "ansi256" | "truecolor" => {
                if !self.is_current(expected_generation) {
                    return Some(StyleCapabilityReasonCode::StaleGeneration);
                }
                return if self.color_depth.matches_prefix(prefix) {
                    None
                } else {
                    Some(StyleCapabilityReasonCode::ColorDepthUnavailable)
                };
            }
            "mouse" => StyleCapabilityRequirement::Mouse,
            "pixel-geometry" => StyleCapabilityRequirement::PixelGeometry,
            "sync-output" => StyleCapabilityRequirement::SynchronizedOutput,
            _ => return None,
        };
        self.reason_for(required, prefix == "interactive-graphics", expected_generation)
    }
}
