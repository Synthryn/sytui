use core::fmt;

/// Terminal output tiers in increasing order of capability.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum CapabilityTier {
    /// Functional cell output with the classic input path.
    Cell,
    /// Cell output with observed modern input, color, and synchronized updates.
    EnhancedCell,
    /// A single static media surface.
    Media,
    /// Persistent, geometry-aware static media composition.
    CompositedMedia,
    /// Composited media with independently interactive placements.
    InteractiveGraphics,
}

/// Compatibility spelling for callers that name the output tier directly.
pub type RenderTier = CapabilityTier;
/// Compatibility spelling for callers that name terminal tiers directly.
pub type TerminalTier = CapabilityTier;

impl fmt::Display for CapabilityTier {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Stable reasons used when a tier predicate fails.
///
/// The variants are intentionally tied to predicates rather than terminal
/// brands.  Their `as_str` values are stable diagnostic codes; explanations
/// contain no unbounded terminal metadata.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum DowngradeReasonCode {
    /// A required evidence model belongs to another session generation.
    GenerationMismatch,
    /// The route does not preserve raw terminal mode.
    RouteRawMode,
    /// The route does not preserve the alternate screen.
    RouteAlternateScreen,
    /// The route does not preserve cursor control.
    RouteCursor,
    /// The route does not preserve Unicode text.
    RouteUnicode,
    /// The route does not preserve keyboard input.
    RouteKeyboard,
    /// Current input does not prove a current keyboard protocol.
    InputKeyboard,
    /// The route does not preserve color output.
    RouteColor,
    /// Current geometry evidence does not prove truecolor.
    GeometryTruecolor,
    /// The route does not preserve synchronized output.
    RouteSynchronizedOutput,
    /// Current geometry evidence does not prove synchronized output.
    GeometrySynchronizedOutput,
    /// Current input does not prove an enhanced keyboard protocol.
    InputEnhancedKeyboard,
    /// Current input does not prove repeat and release events.
    InputKeyPhases,
    /// Current input does not prove keyboard modifier fields.
    InputModifiers,
    /// Current input does not prove focus reports.
    InputFocus,
    /// Current input does not prove bracketed paste reports.
    InputPaste,
    /// The route does not preserve bracketed paste reports.
    RouteBracketedPaste,
    /// The route does not preserve mouse input.
    RouteMouse,
    /// Current input does not prove mouse motion.
    InputMouseMotion,
    /// Current input does not prove pixel mouse coordinates.
    InputPixelMouse,
    /// The route does not preserve graphics/media.
    RouteImages,
    /// No graphics encoding has usable evidence.
    GraphicsEncoding,
    /// No route-qualified transfer medium has usable evidence.
    GraphicsTransfer,
    /// Static media composition evidence is unavailable.
    GraphicsStaticMedia,
    /// Current geometry does not prove cell and window pixel dimensions.
    GeometryPixels,
    /// Measured native text and pixel backgrounds exceed the alignment
    /// tolerance or have not been observed.
    GeometryTextAlignment,
    /// No lossless alpha-capable encoding has usable evidence.
    GraphicsAlphaEncoding,
    /// No direct or chunked transfer has usable evidence.
    GraphicsDirectTransfer,
    /// Static composition evidence is unavailable.
    GraphicsStaticComposition,
    /// Interactive placement evidence is unavailable.
    GraphicsInteractivePlacement,
}

impl DowngradeReasonCode {
    /// Every reason code in stable declaration order.
    pub const ALL: [Self; 30] = [
        Self::GenerationMismatch,
        Self::RouteRawMode,
        Self::RouteAlternateScreen,
        Self::RouteCursor,
        Self::RouteUnicode,
        Self::RouteKeyboard,
        Self::InputKeyboard,
        Self::RouteColor,
        Self::GeometryTruecolor,
        Self::RouteSynchronizedOutput,
        Self::GeometrySynchronizedOutput,
        Self::InputEnhancedKeyboard,
        Self::InputKeyPhases,
        Self::InputModifiers,
        Self::InputFocus,
        Self::InputPaste,
        Self::RouteBracketedPaste,
        Self::RouteMouse,
        Self::InputMouseMotion,
        Self::InputPixelMouse,
        Self::RouteImages,
        Self::GraphicsEncoding,
        Self::GraphicsTransfer,
        Self::GraphicsStaticMedia,
        Self::GeometryPixels,
        Self::GeometryTextAlignment,
        Self::GraphicsAlphaEncoding,
        Self::GraphicsDirectTransfer,
        Self::GraphicsStaticComposition,
        Self::GraphicsInteractivePlacement,
    ];

    /// Return the stable bounded reason code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::GenerationMismatch => "generation-mismatch",
            Self::RouteRawMode => "route-raw-mode",
            Self::RouteAlternateScreen => "route-alternate-screen",
            Self::RouteCursor => "route-cursor",
            Self::RouteUnicode => "route-unicode",
            Self::RouteKeyboard => "route-keyboard",
            Self::InputKeyboard => "input-keyboard",
            Self::RouteColor => "route-color",
            Self::GeometryTruecolor => "geometry-truecolor",
            Self::RouteSynchronizedOutput => "route-synchronized-output",
            Self::GeometrySynchronizedOutput => "geometry-synchronized-output",
            Self::InputEnhancedKeyboard => "input-enhanced-keyboard",
            Self::InputKeyPhases => "input-key-phases",
            Self::InputModifiers => "input-modifiers",
            Self::InputFocus => "input-focus",
            Self::InputPaste => "input-paste",
            Self::RouteBracketedPaste => "route-bracketed-paste",
            Self::RouteMouse => "route-mouse",
            Self::InputMouseMotion => "input-mouse-motion",
            Self::InputPixelMouse => "input-pixel-mouse",
            Self::RouteImages => "route-images",
            Self::GraphicsEncoding => "graphics-encoding",
            Self::GraphicsTransfer => "graphics-transfer",
            Self::GraphicsStaticMedia => "graphics-static-media",
            Self::GeometryPixels => "geometry-pixels",
            Self::GeometryTextAlignment => "geometry-text-alignment",
            Self::GraphicsAlphaEncoding => "graphics-alpha-encoding",
            Self::GraphicsDirectTransfer => "graphics-direct-transfer",
            Self::GraphicsStaticComposition => "graphics-static-composition",
            Self::GraphicsInteractivePlacement => "graphics-interactive-placement",
        }
    }

    /// Return the stable bounded explanation for this reason.
    #[must_use]
    pub const fn explanation(self) -> &'static str {
        match self {
            Self::GenerationMismatch => "required evidence belongs to another session generation",
            Self::RouteRawMode => "the route does not preserve raw terminal mode",
            Self::RouteAlternateScreen => "the route does not preserve the alternate screen",
            Self::RouteCursor => "the route does not preserve cursor control",
            Self::RouteUnicode => "the route does not preserve Unicode text",
            Self::RouteKeyboard => "the route does not preserve keyboard input",
            Self::InputKeyboard => "classic keyboard input is not currently proven",
            Self::RouteColor => "the route does not preserve color output",
            Self::GeometryTruecolor => "truecolor output is not currently proven",
            Self::RouteSynchronizedOutput => "the route does not preserve synchronized output",
            Self::GeometrySynchronizedOutput => {
                "synchronized output is not currently proven by geometry evidence"
            }
            Self::InputEnhancedKeyboard => "an enhanced keyboard protocol is not currently proven",
            Self::InputKeyPhases => "keyboard repeat and release events are not currently proven",
            Self::InputModifiers => "keyboard modifier fields are not currently proven",
            Self::InputFocus => "focus reports are not currently proven",
            Self::InputPaste => "bracketed paste reports are not currently proven",
            Self::RouteBracketedPaste => "the route does not preserve bracketed paste reports",
            Self::RouteMouse => "the route does not preserve mouse input",
            Self::InputMouseMotion => "mouse motion reports are not currently proven",
            Self::InputPixelMouse => "pixel mouse coordinates are not currently proven",
            Self::RouteImages => "the route does not preserve graphics media",
            Self::GraphicsEncoding => "no graphics encoding has usable evidence",
            Self::GraphicsTransfer => "no route-qualified graphics transfer is usable",
            Self::GraphicsStaticMedia => "static media display is not currently proven",
            Self::GeometryPixels => "cell and window pixel geometry are not currently proven",
            Self::GeometryTextAlignment => {
                "native text and pixel backgrounds are not aligned within one device pixel"
            }
            Self::GraphicsAlphaEncoding => "no lossless alpha-capable encoding is usable",
            Self::GraphicsDirectTransfer => "no direct or chunked graphics transfer is usable",
            Self::GraphicsStaticComposition => {
                "static graphics composition is not currently proven"
            }
            Self::GraphicsInteractivePlacement => {
                "interactive graphics placement is not currently proven"
            }
        }
    }
}

/// One stable, bounded reason for lowering a requested tier.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DowngradeReason {
    code: DowngradeReasonCode,
}

impl DowngradeReason {
    /// Construct the canonical reason for a code.
    #[must_use]
    pub const fn new(code: DowngradeReasonCode) -> Self {
        Self { code }
    }

    /// Return the stable code spelling.
    #[must_use]
    pub const fn code(self) -> DowngradeReasonCode {
        self.code
    }

    /// Return the stable explanation.
    #[must_use]
    pub const fn explanation_text(self) -> &'static str {
        self.code.explanation()
    }

    /// Return the canonical bounded explanation.
    #[must_use]
    pub const fn explanation(self) -> &'static str {
        self.code.explanation()
    }
}

impl fmt::Display for DowngradeReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code.as_str(), self.code.explanation())
    }
}

/// Compatibility spelling for tier failure codes.
pub type TierFailureCode = DowngradeReasonCode;
/// Compatibility spelling for tier reasons.
pub type TierReason = DowngradeReason;

/// Result of evaluating a requested tier and deterministic lower-tier fallbacks.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TierDecision {
    /// Tier requested by the caller.
    pub requested: CapabilityTier,
    /// Strongest available tier at or below `requested`.
    pub tier: Option<CapabilityTier>,
    /// First failed predicate for the requested tier, when it was lowered.
    pub reason: Option<DowngradeReason>,
}

/// Compatibility spelling for selected tier results.
pub type TierSelection = TierDecision;
/// Compatibility spelling for resolved capability tiers.
pub type TierResolution = TierDecision;

impl TierDecision {
    /// Return the selected tier, if even the cell floor is unavailable.
    #[must_use]
    pub const fn selected(self) -> Option<CapabilityTier> {
        self.tier
    }

    /// Return whether selection lowered the requested tier.
    #[must_use]
    pub const fn is_downgraded(self) -> bool {
        match self.tier {
            Some(tier) => tier.rank() != self.requested.rank(),
            None => true,
        }
    }

    /// Return whether any usable tier was selected.
    #[must_use]
    pub const fn is_available(self) -> bool {
        self.tier.is_some()
    }
}

/// Result for one tier predicate in [`TierPolicy::evaluate_all`](crate::TierPolicy::evaluate_all).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TierEvaluation {
    /// Tier that was evaluated.
    pub tier: CapabilityTier,
    /// First failed predicate, or `None` when supported.
    pub reason: Option<DowngradeReason>,
}

impl TierEvaluation {
    /// Return whether the tier predicate passed.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        self.reason.is_none()
    }
}
