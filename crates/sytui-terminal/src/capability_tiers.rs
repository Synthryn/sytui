//! Capability-tier predicates and conservative fallback selection.
//!
//! A tier is a derived view of independent, generation-scoped evidence.  This
//! module does not probe a terminal and never interprets terminal identity;
//! callers pass the effective route and the observations collected elsewhere.

use core::fmt;

use crate::{
    CapabilityEvidenceRecord, CompositionCapabilities, CompositionFeature,
    GraphicsCapabilityProfile, GraphicsEncoding, InputCapabilities, KeyboardProtocol,
    MouseProtocol, TerminalRouteCapabilities, TerminalRouteStack, TerminalTextGeometryCapabilities,
    TransferCapabilities, TransferMedia, TransferRoute, TransferRouteEvidence,
};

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

impl CapabilityTier {
    /// Every tier in stable weakest-to-strongest order.
    pub const ALL: [Self; 5] = [
        Self::Cell,
        Self::EnhancedCell,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
    ];

    /// Return the stable wire/diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cell => "cell",
            Self::EnhancedCell => "enhanced-cell",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
        }
    }

    /// Return the tier's stable ordinal.
    #[must_use]
    pub const fn rank(self) -> u8 {
        match self {
            Self::Cell => 0,
            Self::EnhancedCell => 1,
            Self::Media => 2,
            Self::CompositedMedia => 3,
            Self::InteractiveGraphics => 4,
        }
    }

    /// Return the next lower tier, if one exists.
    #[must_use]
    pub const fn lower(self) -> Option<Self> {
        match self {
            Self::Cell => None,
            Self::EnhancedCell => Some(Self::Cell),
            Self::Media => Some(Self::EnhancedCell),
            Self::CompositedMedia => Some(Self::Media),
            Self::InteractiveGraphics => Some(Self::CompositedMedia),
        }
    }

    /// Return whether this tier's complete predicate passes.
    #[must_use]
    pub fn is_supported(self, evidence: &TierEvidence) -> bool {
        self.failure_reason(evidence).is_none()
    }

    /// Return the first failed predicate in stable evaluation order.
    #[must_use]
    pub fn failure_reason(self, evidence: &TierEvidence) -> Option<DowngradeReason> {
        match self {
            Self::Cell => cell_failure(evidence),
            Self::EnhancedCell => enhanced_cell_failure(evidence),
            Self::Media => media_failure(evidence),
            Self::CompositedMedia => composited_media_failure(evidence),
            Self::InteractiveGraphics => interactive_graphics_failure(evidence),
        }
    }

    /// Evaluate this tier and lower tiers, returning the strongest passing one.
    #[must_use]
    pub fn resolve(self, evidence: &TierEvidence) -> TierDecision {
        TierPolicy::resolve(self, evidence)
    }
}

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

/// Capability evidence consumed by the tier predicates.
///
/// The route is the already-intersected effective route.  The evaluator reads
/// no hop identity or metadata, so terminal names and mediator brands cannot
/// enable a tier.  Every component must belong to the route's generation when
/// that component participates in a predicate.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TierEvidence {
    /// Current keyboard, focus, paste, and mouse evidence.
    pub input: InputCapabilities,
    /// Current text, synchronization, and pixel geometry evidence.
    pub geometry: TerminalTextGeometryCapabilities,
    /// Current graphics encoding and compression evidence.
    pub encoding: GraphicsCapabilityProfile,
    /// Current route-qualified graphics transfer evidence.
    pub transfer: TransferCapabilities,
    /// Current graphics placement and composition evidence.
    pub composition: CompositionCapabilities,
    /// Effective capabilities surviving every route hop.
    pub route: TerminalRouteCapabilities,
}

impl TierEvidence {
    /// Construct evidence in the same order as the independent capability
    /// seams: input, geometry, encoding, transfer, composition, route.
    #[must_use]
    pub const fn new(
        input: InputCapabilities,
        geometry: TerminalTextGeometryCapabilities,
        encoding: GraphicsCapabilityProfile,
        transfer: TransferCapabilities,
        composition: CompositionCapabilities,
        route: TerminalRouteCapabilities,
    ) -> Self {
        Self { input, geometry, encoding, transfer, composition, route }
    }

    /// Construct evidence from a route stack's safe intersection.
    #[must_use]
    pub fn from_route_stack(
        input: InputCapabilities,
        geometry: TerminalTextGeometryCapabilities,
        encoding: GraphicsCapabilityProfile,
        transfer: TransferCapabilities,
        composition: CompositionCapabilities,
        route: &TerminalRouteStack,
    ) -> Self {
        Self::new(input, geometry, encoding, transfer, composition, route.safe_intersection())
    }

    /// Construct an all-unknown profile for one generation.
    #[must_use]
    pub fn unknown(session_generation: u64) -> Self {
        let route_evidence = TransferRouteEvidence::new(
            TransferRoute::Unknown,
            CapabilityEvidenceRecord::unknown(session_generation),
        );
        Self::new(
            InputCapabilities::new(session_generation),
            TerminalTextGeometryCapabilities::new(session_generation),
            GraphicsCapabilityProfile::unknown(session_generation),
            TransferCapabilities::from_observations(route_evidence, &[]),
            CompositionCapabilities::unknown(session_generation),
            TerminalRouteCapabilities::unavailable_for(session_generation),
        )
    }

    /// Return the route generation used as the policy authority.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.route.session_generation()
    }

    /// Return whether all component generations currently agree.
    #[must_use]
    pub const fn generations_match(&self) -> bool {
        let generation = self.session_generation();
        self.input.session_generation() == generation
            && self.geometry.session_generation() == generation
            && self.encoding.session_generation() == generation
            && self.transfer.session_generation == generation
            && self.composition.session_generation() == generation
    }
}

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

/// Stateless tier evaluator with one fixed, deterministic policy.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TierPolicy;

impl TierPolicy {
    /// Construct the fixed capability policy.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Select the strongest tier in the complete tier ladder.
    #[must_use]
    pub fn evaluate(evidence: &TierEvidence) -> TierDecision {
        Self::resolve(CapabilityTier::InteractiveGraphics, evidence)
    }

    /// Resolve a requested tier by trying only that tier and lower tiers.
    #[must_use]
    pub fn resolve(requested: CapabilityTier, evidence: &TierEvidence) -> TierDecision {
        let reason = requested.failure_reason(evidence);
        let mut candidate = Some(requested);
        while let Some(tier) = candidate {
            if tier.is_supported(evidence) {
                return TierDecision { requested, tier: Some(tier), reason };
            }
            candidate = tier.lower();
        }
        TierDecision { requested, tier: None, reason }
    }

    /// Return one result per tier in stable weakest-to-strongest order.
    #[must_use]
    pub fn evaluate_all(evidence: &TierEvidence) -> [TierEvaluation; 5] {
        CapabilityTier::ALL
            .map(|tier| TierEvaluation { tier, reason: tier.failure_reason(evidence) })
    }
}

/// Result for one tier predicate in [`TierPolicy::evaluate_all`].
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

/// Select the strongest tier from evidence.
#[must_use]
pub fn select_tier(evidence: &TierEvidence) -> TierDecision {
    TierPolicy::evaluate(evidence)
}

/// Resolve one requested tier using deterministic lower-tier fallback.
#[must_use]
pub fn resolve_tier(requested: CapabilityTier, evidence: &TierEvidence) -> TierDecision {
    TierPolicy::resolve(requested, evidence)
}

fn cell_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
    let generation = evidence.session_generation();
    check_generation(generation, evidence.input.session_generation())
        .or_else(|| require_route(&evidence.route, "raw-mode", DowngradeReasonCode::RouteRawMode))
        .or_else(|| {
            require_route(
                &evidence.route,
                "alternate-screen",
                DowngradeReasonCode::RouteAlternateScreen,
            )
        })
        .or_else(|| require_route(&evidence.route, "cursor", DowngradeReasonCode::RouteCursor))
        .or_else(|| require_route(&evidence.route, "unicode", DowngradeReasonCode::RouteUnicode))
        .or_else(|| require_route(&evidence.route, "keyboard", DowngradeReasonCode::RouteKeyboard))
        .or_else(|| {
            require(
                supports_current_keyboard_protocol(&evidence.input),
                DowngradeReasonCode::InputKeyboard,
            )
        })
}

fn enhanced_cell_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
    cell_failure(evidence)
        .or_else(|| {
            let generation = evidence.session_generation();
            check_generation(generation, evidence.geometry.session_generation())
        })
        .or_else(|| require_route(&evidence.route, "color", DowngradeReasonCode::RouteColor))
        .or_else(|| {
            require(evidence.geometry.supports_truecolor(), DowngradeReasonCode::GeometryTruecolor)
        })
        .or_else(|| {
            require_route(
                &evidence.route,
                "synchronized-output",
                DowngradeReasonCode::RouteSynchronizedOutput,
            )
        })
        .or_else(|| {
            require(
                evidence.geometry.synchronized_output() == Some(true),
                DowngradeReasonCode::GeometrySynchronizedOutput,
            )
        })
        .or_else(|| {
            require(
                supports_enhanced_keyboard(&evidence.input),
                DowngradeReasonCode::InputEnhancedKeyboard,
            )
        })
        .or_else(|| {
            require(
                evidence.input.supports_key_phase(crate::KeyPhase::Repeat)
                    && evidence.input.supports_key_phase(crate::KeyPhase::Release),
                DowngradeReasonCode::InputKeyPhases,
            )
        })
        .or_else(|| {
            require(
                evidence.input.supports_keyboard_modifiers(),
                DowngradeReasonCode::InputModifiers,
            )
        })
        .or_else(|| require(evidence.input.supports_focus(), DowngradeReasonCode::InputFocus))
        .or_else(|| {
            require_route(
                &evidence.route,
                "bracketed-paste",
                DowngradeReasonCode::RouteBracketedPaste,
            )
        })
        .or_else(|| require(evidence.input.supports_paste(), DowngradeReasonCode::InputPaste))
        .or_else(|| require_route(&evidence.route, "mouse", DowngradeReasonCode::RouteMouse))
        .or_else(|| {
            require(evidence.input.supports_mouse_motion(), DowngradeReasonCode::InputMouseMotion)
        })
        .or_else(|| {
            require(
                evidence.input.supports_mouse(MouseProtocol::Pixel),
                DowngradeReasonCode::InputPixelMouse,
            )
        })
}

fn media_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
    cell_failure(evidence)
        .or_else(|| {
            let generation = evidence.session_generation();
            check_generation(generation, evidence.encoding.session_generation())
        })
        .or_else(|| {
            let generation = evidence.session_generation();
            check_generation(generation, evidence.transfer.session_generation)
        })
        .or_else(|| {
            let generation = evidence.session_generation();
            check_generation(generation, evidence.composition.session_generation())
        })
        .or_else(|| {
            require_route(
                &evidence.route,
                crate::CAPABILITY_IMAGES,
                DowngradeReasonCode::RouteImages,
            )
        })
        .or_else(|| {
            require(
                supports_any_encoding(&evidence.encoding),
                DowngradeReasonCode::GraphicsEncoding,
            )
        })
        .or_else(|| {
            require(
                supports_any_transfer(&evidence.transfer),
                DowngradeReasonCode::GraphicsTransfer,
            )
        })
        .or_else(|| {
            require(
                evidence.composition.supports(CompositionFeature::StaticMedia),
                DowngradeReasonCode::GraphicsStaticMedia,
            )
        })
}

fn composited_media_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
    enhanced_cell_failure(evidence)
        .or_else(|| media_failure_without_cell(evidence))
        .or_else(|| {
            require(
                supports_alpha_encoding(&evidence.encoding),
                DowngradeReasonCode::GraphicsAlphaEncoding,
            )
        })
        .or_else(|| {
            require(
                supports_direct_transfer(&evidence.transfer),
                DowngradeReasonCode::GraphicsDirectTransfer,
            )
        })
        .or_else(|| {
            let generation = evidence.session_generation();
            check_generation(generation, evidence.geometry.session_generation())
        })
        .or_else(|| {
            require(evidence.geometry.supports_compositing(), DowngradeReasonCode::GeometryPixels)
        })
        .or_else(|| {
            require(
                evidence.geometry.supports_native_text_alignment(),
                DowngradeReasonCode::GeometryTextAlignment,
            )
        })
        .or_else(|| {
            require(
                evidence.composition.supports(CompositionFeature::StaticComposition),
                DowngradeReasonCode::GraphicsStaticComposition,
            )
        })
}

fn interactive_graphics_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
    composited_media_failure(evidence).or_else(|| {
        require(
            evidence.composition.supports(CompositionFeature::InteractivePlacement),
            DowngradeReasonCode::GraphicsInteractivePlacement,
        )
    })
}

fn media_failure_without_cell(evidence: &TierEvidence) -> Option<DowngradeReason> {
    let generation = evidence.session_generation();
    check_generation(generation, evidence.encoding.session_generation())
        .or_else(|| check_generation(generation, evidence.transfer.session_generation))
        .or_else(|| check_generation(generation, evidence.composition.session_generation()))
        .or_else(|| {
            require_route(
                &evidence.route,
                crate::CAPABILITY_IMAGES,
                DowngradeReasonCode::RouteImages,
            )
        })
        .or_else(|| {
            require(
                supports_any_encoding(&evidence.encoding),
                DowngradeReasonCode::GraphicsEncoding,
            )
        })
        .or_else(|| {
            require(
                supports_any_transfer(&evidence.transfer),
                DowngradeReasonCode::GraphicsTransfer,
            )
        })
        .or_else(|| {
            require(
                evidence.composition.supports(CompositionFeature::StaticMedia),
                DowngradeReasonCode::GraphicsStaticMedia,
            )
        })
}

fn check_generation(expected: u64, actual: u64) -> Option<DowngradeReason> {
    require(expected == actual, DowngradeReasonCode::GenerationMismatch)
}

fn require(condition: bool, code: DowngradeReasonCode) -> Option<DowngradeReason> {
    (!condition).then(|| DowngradeReason::new(code))
}

fn require_route(
    route: &TerminalRouteCapabilities,
    capability: &str,
    code: DowngradeReasonCode,
) -> Option<DowngradeReason> {
    require(route.supports(capability), code)
}

fn supports_current_keyboard_protocol(input: &InputCapabilities) -> bool {
    let evidence = input.keyboard.protocol_evidence;
    evidence.is_current(input.session_generation()) && evidence.enables()
}

fn supports_enhanced_keyboard(input: &InputCapabilities) -> bool {
    input.supports_keyboard_protocol(KeyboardProtocol::Kitty)
        || input.supports_keyboard_protocol(KeyboardProtocol::CsiU)
}

fn supports_any_encoding(profile: &GraphicsCapabilityProfile) -> bool {
    [
        GraphicsEncoding::RawRgb,
        GraphicsEncoding::RawRgba,
        GraphicsEncoding::Png,
        GraphicsEncoding::Sixel,
        GraphicsEncoding::Iterm2Image,
    ]
    .into_iter()
    .any(|encoding| profile.supports_encoding(encoding))
}

fn supports_alpha_encoding(profile: &GraphicsCapabilityProfile) -> bool {
    profile.supports_encoding(GraphicsEncoding::RawRgba)
        || profile.supports_encoding(GraphicsEncoding::Png)
}

fn supports_any_transfer(transfer: &TransferCapabilities) -> bool {
    TransferMedia::ALL.into_iter().any(|media| transfer.supports(media))
}

fn supports_direct_transfer(transfer: &TransferCapabilities) -> bool {
    transfer.supports(TransferMedia::Direct) || transfer.supports(TransferMedia::Chunked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, CellDimensions,
        KeyboardCapabilities, TerminalCapabilities, TerminalColorDepth, WindowPixels,
    };

    fn record(generation: u64) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            generation,
            1,
        )
    }

    fn route(generation: u64, images: bool) -> TerminalRouteCapabilities {
        let mut route = TerminalRouteCapabilities::from_terminal_for(
            generation,
            TerminalCapabilities::supported(),
        );
        route.graphics.images = if images {
            crate::TerminalGraphicsCapabilities::supported_for(generation).images
        } else {
            CapabilityEvidenceRecord::unknown(generation)
        };
        route
    }

    fn evidence(generation: u64, images: bool) -> TierEvidence {
        let input = full_input(generation);
        let geometry = full_geometry(generation);
        let encoding = GraphicsCapabilityProfile::supported(generation);
        let transfer = full_transfer(generation);
        TierEvidence::new(
            input,
            geometry,
            encoding,
            transfer,
            CompositionCapabilities::supported(generation),
            route(generation, images),
        )
    }

    fn full_input(generation: u64) -> InputCapabilities {
        let keyboard = KeyboardCapabilities::kitty_for_session(generation)
            .with_trusted_route()
            .with_modifier_evidence(record(generation))
            .unwrap_or_else(|_| KeyboardCapabilities::unknown(generation));
        let mouse = crate::MouseCapabilities::pixel_for_session(generation)
            .with_motion_evidence(record(generation))
            .unwrap_or_else(|_| crate::MouseCapabilities::unknown(generation));
        InputCapabilities::classic_for_session(generation)
            .with_keyboard(keyboard)
            .and_then(|input| input.with_focus(record(generation)))
            .and_then(|input| input.with_bracketed_paste(record(generation)))
            .and_then(|input| input.with_mouse(mouse))
            .unwrap_or_else(|_| InputCapabilities::new(generation))
    }

    fn full_geometry(generation: u64) -> TerminalTextGeometryCapabilities {
        let mut geometry = TerminalTextGeometryCapabilities::new(generation);
        geometry.declare_color_depth(TerminalColorDepth::TrueColor);
        geometry.declare_synchronized_output(true);
        geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
        geometry.observe_window_pixels(WindowPixels::new(640, 384));
        geometry
    }

    fn alignment_record(generation: u64, state: CapabilityEvidence) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            state,
            CapabilityEvidenceSource::Capture,
            CapabilityConfidence::Observed,
            generation,
            0,
        )
    }

    fn full_transfer(generation: u64) -> TransferCapabilities {
        let evidence = record(generation);
        let route = TransferRouteEvidence::new(TransferRoute::Local, evidence);
        let observations = TransferMedia::ALL.map(|media| {
            crate::TransferCapabilityObservation::new(
                media,
                evidence,
                match media {
                    TransferMedia::Direct => crate::TransferReplyExpectation::None,
                    TransferMedia::Chunked => crate::TransferReplyExpectation::Ack,
                    TransferMedia::File | TransferMedia::TemporaryFile => {
                        crate::TransferReplyExpectation::Completion
                    }
                    TransferMedia::SharedMemory => crate::TransferReplyExpectation::Release,
                },
                crate::TransferLimits::default_for(media),
            )
        });
        TransferCapabilities::from_observations(route, &observations)
    }

    #[test]
    fn complete_evidence_selects_the_strongest_tier() {
        let decision = TierPolicy::evaluate(&evidence(7, true));
        assert_eq!(decision.tier, Some(CapabilityTier::Media));
        assert_eq!(
            decision.reason.map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryTextAlignment)
        );
    }

    #[test]
    fn capture_correlated_alignment_allows_composition_after_geometry() {
        let mut profile = evidence(7, true);
        assert!(
            profile.geometry.observe_native_text_alignment(
                1,
                alignment_record(7, CapabilityEvidence::Supported,)
            )
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, Some(CapabilityTier::InteractiveGraphics));
    }

    #[test]
    fn unknown_evidence_has_no_tier_and_has_stable_reason() {
        let evidence = TierEvidence::unknown(7);
        let decision = TierPolicy::evaluate(&evidence);
        assert_eq!(decision.tier, None);
        assert_eq!(
            decision.reason.map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteRawMode)
        );
        for code in DowngradeReasonCode::ALL {
            assert!(!code.as_str().is_empty());
            assert!(!code.explanation().is_empty());
            assert!(code.explanation().len() <= 128);
        }
    }

    #[test]
    fn classic_fallback_without_protocol_evidence_does_not_enable_cell() {
        let mut profile = evidence(7, true);
        profile.input = InputCapabilities::new(7);

        assert_eq!(
            CapabilityTier::Cell.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, None);
    }

    #[test]
    fn keyboard_protocol_unknown_unsupported_and_conflicting_evidence_fail_closed() {
        let mut unknown = evidence(7, true);
        unknown.input = InputCapabilities::new(7);
        assert_eq!(
            CapabilityTier::Cell.failure_reason(&unknown).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );

        let mut unsupported = evidence(7, true);
        unsupported.input.keyboard.protocol_evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        assert_eq!(
            CapabilityTier::Cell.failure_reason(&unsupported).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );

        let mut ledger = crate::CapabilityLedger::new(7);
        let _ = ledger.observe(
            crate::INPUT_KEYBOARD_CLASSIC,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let _ = ledger.observe(
            crate::INPUT_KEYBOARD_CLASSIC,
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let mut conflicting = evidence(7, true);
        conflicting.input = InputCapabilities::from_ledger(&ledger);
        assert_eq!(conflicting.input.keyboard.protocol_evidence.state, CapabilityEvidence::Unknown);
        assert_eq!(
            CapabilityTier::Cell.failure_reason(&conflicting).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );
    }

    #[test]
    fn enhanced_cell_requires_route_bracketed_paste_preservation() {
        let mut profile = evidence(7, true);
        let _ = profile.route.terminal.observe(
            "bracketed-paste",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
        );

        assert_eq!(
            CapabilityTier::EnhancedCell.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteBracketedPaste)
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, Some(CapabilityTier::Media));
    }

    #[test]
    fn route_qualified_predicates_have_stable_failure_codes() {
        let cases = [
            (CapabilityTier::Cell, "raw-mode", DowngradeReasonCode::RouteRawMode),
            (CapabilityTier::Cell, "alternate-screen", DowngradeReasonCode::RouteAlternateScreen),
            (CapabilityTier::Cell, "cursor", DowngradeReasonCode::RouteCursor),
            (CapabilityTier::Cell, "unicode", DowngradeReasonCode::RouteUnicode),
            (CapabilityTier::Cell, "keyboard", DowngradeReasonCode::RouteKeyboard),
            (CapabilityTier::EnhancedCell, "color", DowngradeReasonCode::RouteColor),
            (
                CapabilityTier::EnhancedCell,
                "synchronized-output",
                DowngradeReasonCode::RouteSynchronizedOutput,
            ),
            (
                CapabilityTier::EnhancedCell,
                "bracketed-paste",
                DowngradeReasonCode::RouteBracketedPaste,
            ),
            (CapabilityTier::EnhancedCell, "mouse", DowngradeReasonCode::RouteMouse),
            (CapabilityTier::Media, crate::CAPABILITY_IMAGES, DowngradeReasonCode::RouteImages),
        ];

        let states = [
            ("unknown", CapabilityEvidence::Unknown, CapabilityEvidenceSource::RouteObservation),
            (
                "unsupported",
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
            ),
            ("conflict", CapabilityEvidence::Unsupported, CapabilityEvidenceSource::Platform),
        ];
        for (tier, capability, expected) in cases {
            for (state_name, state, source) in states {
                let mut profile = evidence(7, true);
                if capability == crate::CAPABILITY_IMAGES {
                    profile.route.graphics.images = if state_name == "unsupported" {
                        CapabilityEvidenceRecord::new(
                            state,
                            source,
                            CapabilityConfidence::Confirmed,
                            7,
                            1,
                        )
                    } else {
                        CapabilityEvidenceRecord::unknown(7)
                    };
                } else if state_name == "unknown" {
                    let _ = profile.route.terminal.clear(capability);
                } else {
                    let _ = profile.route.terminal.observe(
                        capability,
                        state,
                        source,
                        CapabilityConfidence::Confirmed,
                    );
                }
                assert_eq!(
                    tier.failure_reason(&profile).map(DowngradeReason::code),
                    Some(expected),
                    "{capability} {state_name} should have a stable route reason"
                );
            }
        }
    }

    #[test]
    fn conflicting_route_bracketed_paste_evidence_stays_disabled() {
        let mut profile = evidence(7, true);
        let _ = profile.route.terminal.observe(
            "bracketed-paste",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Platform,
            CapabilityConfidence::Confirmed,
        );
        assert_eq!(profile.route.record("bracketed-paste").state, CapabilityEvidence::Unknown);
        assert_eq!(
            CapabilityTier::EnhancedCell.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteBracketedPaste)
        );
    }

    #[test]
    fn every_reason_is_canonical_and_cannot_carry_custom_text() {
        for code in DowngradeReasonCode::ALL {
            let reason = DowngradeReason::new(code);
            assert_eq!(reason.code(), code);
            assert_eq!(reason.explanation(), code.explanation());
            assert_eq!(reason.explanation_text(), code.explanation());
            assert_eq!(reason.to_string(), format!("{}: {}", code.as_str(), code.explanation()));
        }
    }

    #[test]
    fn representative_partial_profiles_lower_at_the_first_missing_feature() {
        let cases = [
            (CapabilityTier::Cell, DowngradeReasonCode::RouteRawMode),
            (CapabilityTier::EnhancedCell, DowngradeReasonCode::InputEnhancedKeyboard),
            (CapabilityTier::Media, DowngradeReasonCode::RouteImages),
            (CapabilityTier::CompositedMedia, DowngradeReasonCode::GeometryPixels),
            (
                CapabilityTier::InteractiveGraphics,
                DowngradeReasonCode::GraphicsInteractivePlacement,
            ),
        ];
        for (tier, expected) in cases {
            let mut profile = evidence(7, true);
            match tier {
                CapabilityTier::Cell => {
                    profile.route = TerminalRouteCapabilities::unavailable_for(7);
                }
                CapabilityTier::EnhancedCell => {
                    profile.input = InputCapabilities::classic_for_session(7);
                }
                CapabilityTier::Media => {
                    profile.route.graphics.images = CapabilityEvidenceRecord::unknown(7);
                }
                CapabilityTier::CompositedMedia => {
                    profile.geometry.resize();
                }
                CapabilityTier::InteractiveGraphics => {
                    profile.geometry.observe_native_text_alignment(
                        1,
                        alignment_record(7, CapabilityEvidence::Supported),
                    );
                    profile.composition.interactive_placement =
                        CapabilityEvidenceRecord::unknown(7);
                }
            }
            assert_eq!(tier.failure_reason(&profile).map(DowngradeReason::code), Some(expected));
            assert!(tier.resolve(&profile).tier.is_none_or(|selected| selected < tier));
        }
    }

    #[test]
    fn route_intersection_can_only_lower_graphics() {
        let left = route(7, true);
        let mut right = route(7, true);
        right.graphics.images = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        let intersection = left.intersect(&right, 7);
        let mut profile = evidence(7, true);
        profile.route = intersection;
        assert_eq!(TierPolicy::evaluate(&profile).tier, Some(CapabilityTier::EnhancedCell));
        assert_eq!(
            CapabilityTier::Media.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteImages)
        );
    }

    #[test]
    fn identity_only_route_metadata_never_enables_a_tier() {
        let hinted =
            crate::TerminalRouteHop::hinted(crate::TerminalRouteHopKind::Terminal, "kitty")
                .with_metadata(crate::TerminalRouteMetadata {
                    terminal_name: Some(String::from("kitty")),
                    process_name: None,
                    environment: None,
                });
        let stack = TerminalRouteStack::new(7, vec![hinted]).unwrap_or_else(|_| {
            TerminalRouteStack::new(
                7,
                vec![crate::TerminalRouteHop::local_pty(
                    TerminalRouteCapabilities::unavailable_for(7),
                )],
            )
            .unwrap_or_else(|_| unreachable!())
        });
        let profile = TierEvidence::from_route_stack(
            InputCapabilities::classic_for_session(7),
            TerminalTextGeometryCapabilities::new(7),
            GraphicsCapabilityProfile::unknown(7),
            TransferCapabilities::unknown(),
            CompositionCapabilities::unknown(7),
            &stack,
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, None);
    }

    #[test]
    fn all_component_generations_are_checked_before_rich_predicates() {
        let mut profile = evidence(7, true);
        profile.encoding = GraphicsCapabilityProfile::unknown(8);
        let reason = CapabilityTier::Media.failure_reason(&profile);
        assert_eq!(
            reason.map(DowngradeReason::code),
            Some(DowngradeReasonCode::GenerationMismatch)
        );
    }

    #[test]
    fn requested_tier_does_not_upgrade_above_the_request() {
        let profile = evidence(7, true);
        assert_eq!(
            TierPolicy::resolve(CapabilityTier::Media, &profile).tier,
            Some(CapabilityTier::Media)
        );
    }

    #[test]
    fn stable_property_route_restrictions_never_increase_a_tier() {
        let base = evidence(7, true);
        let route_caps = [
            "raw-mode",
            "alternate-screen",
            "cursor",
            "unicode",
            "keyboard",
            "color",
            "synchronized-output",
            "mouse",
            crate::CAPABILITY_IMAGES,
        ];
        for (index, capability) in route_caps.into_iter().enumerate() {
            let mut reduced = base.route.clone();
            let _ = reduced.terminal.observe(
                capability,
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
            );
            if capability == crate::CAPABILITY_IMAGES {
                reduced.graphics.images = CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Unsupported,
                    CapabilityEvidenceSource::RouteObservation,
                    CapabilityConfidence::Confirmed,
                    7,
                    index as u64,
                );
            }
            let mut profile = base.clone();
            profile.route = reduced;
            let original = TierPolicy::evaluate(&base).tier;
            let lowered = TierPolicy::evaluate(&profile).tier;
            assert!(lowered <= original);
        }
    }

    #[test]
    fn pixel_geometry_requires_both_observed_dimensions() {
        let mut profile = evidence(7, true);
        profile.geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
        profile.geometry.observe_window_pixels(WindowPixels::new(640, 384));
        profile
            .geometry
            .observe_native_text_alignment(1, alignment_record(7, CapabilityEvidence::Supported));
        assert!(profile.geometry.supports_compositing());
        assert!(CapabilityTier::CompositedMedia.is_supported(&profile));

        profile.geometry.resize();
        assert_eq!(
            CapabilityTier::CompositedMedia.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryPixels)
        );
    }

    #[test]
    fn composited_media_requires_measured_native_text_alignment() {
        let mut profile = evidence(7, true);
        profile
            .geometry
            .observe_native_text_alignment(1, alignment_record(7, CapabilityEvidence::Unsupported));

        assert_eq!(
            CapabilityTier::CompositedMedia.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryTextAlignment)
        );
        assert_eq!(
            TierPolicy::evaluate(&profile).tier,
            Some(CapabilityTier::Media),
            "alignment failure lowers only the composited tier"
        );
    }

    #[test]
    fn stale_alignment_evidence_lowers_composition_but_not_cell_or_media() {
        let mut profile = evidence(7, true);
        profile.geometry.resize();
        profile.geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
        profile.geometry.observe_window_pixels(WindowPixels::new(640, 384));
        assert!(
            !profile.geometry.observe_native_text_alignment(
                1,
                alignment_record(8, CapabilityEvidence::Supported,)
            )
        );

        assert!(CapabilityTier::EnhancedCell.is_supported(&profile));
        assert!(CapabilityTier::Media.is_supported(&profile));
        assert_eq!(
            CapabilityTier::CompositedMedia.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryTextAlignment)
        );
    }
}
