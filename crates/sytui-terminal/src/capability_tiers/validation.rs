use crate::{
    CompositionFeature, GraphicsCapabilityProfile, GraphicsEncoding, InputCapabilities,
    KeyboardProtocol, MouseProtocol, TerminalRouteCapabilities, TransferCapabilities,
    TransferMedia,
};

use super::{DowngradeReason, DowngradeReasonCode, TierEvidence};

pub(super) fn cell_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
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

pub(super) fn enhanced_cell_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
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

pub(super) fn media_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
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

pub(super) fn composited_media_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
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

pub(super) fn interactive_graphics_failure(evidence: &TierEvidence) -> Option<DowngradeReason> {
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
