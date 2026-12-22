//! Terminal capability tiers, color depth and the evidence that selects them.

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

    /// Return whether this profile belongs to `generation`.
    #[must_use]
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    pub(super) fn variant_reason(self, prefix: &str) -> Option<StyleCapabilityReasonCode> {
        match prefix {
            "cell" => self.tier_reason(StyleCapabilityTier::Cell),
            "enhanced-cell" => self.tier_reason(StyleCapabilityTier::EnhancedCell),
            "media" | "gfx" => self.tier_reason(StyleCapabilityTier::Media),
            "composited-media" => self.tier_reason(StyleCapabilityTier::CompositedMedia),
            "interactive-graphics" => self.tier_reason(StyleCapabilityTier::InteractiveGraphics),
            "mono" | "ansi16" | "ansi256" | "truecolor" => {
                (!self.color_depth.matches_prefix(prefix))
                    .then_some(StyleCapabilityReasonCode::ColorDepthUnavailable)
            }
            "mouse" => feature_reason(self.mouse, StyleCapabilityReasonCode::MouseUnavailable),
            "pixel-geometry" => feature_reason(
                self.pixel_geometry,
                StyleCapabilityReasonCode::PixelGeometryUnavailable,
            ),
            "sync-output" => feature_reason(
                self.synchronized_output,
                StyleCapabilityReasonCode::SynchronizedOutputUnavailable,
            ),
            _ => None,
        }
    }

    fn tier_reason(self, required: StyleCapabilityTier) -> Option<StyleCapabilityReasonCode> {
        (!self.tier.satisfies(required)).then_some(if self.tier.is_known() {
            StyleCapabilityReasonCode::TierUnavailable
        } else {
            StyleCapabilityReasonCode::Unknown
        })
    }
}

const fn feature_reason(
    observed: Option<bool>,
    unavailable: StyleCapabilityReasonCode,
) -> Option<StyleCapabilityReasonCode> {
    match observed {
        Some(true) => None,
        Some(false) => Some(unavailable),
        None => Some(StyleCapabilityReasonCode::Unknown),
    }
}
