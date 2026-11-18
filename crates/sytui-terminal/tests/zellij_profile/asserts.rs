use super::*;

pub(super) fn assert_evidence_is_bounded(outer: &CaptureEvidence, mediated: &CaptureEvidence) {
    assert_eq!(outer.route.session_generation(), mediated.route.session_generation());
    assert_route_is_bounded(outer, mediated);
    assert_graphics_is_bounded(outer, mediated);
    assert_input_is_bounded(outer, mediated);
    assert_geometry_is_bounded(outer, mediated);
}

pub(super) fn assert_route_is_bounded(outer: &CaptureEvidence, mediated: &CaptureEvidence) {
    for capability in [
        "raw-mode",
        "alternate-screen",
        "cursor",
        "unicode",
        "keyboard",
        "color",
        "synchronized-output",
        "bracketed-paste",
        "mouse",
        "images",
    ] {
        assert!(!mediated.route.supports(capability) || outer.route.supports(capability));
    }
}

pub(super) fn assert_graphics_is_bounded(outer: &CaptureEvidence, mediated: &CaptureEvidence) {
    for encoding in [GraphicsEncoding::RawRgb, GraphicsEncoding::RawRgba] {
        assert!(
            !mediated.encoding.supports_encoding(encoding)
                || outer.encoding.supports_encoding(encoding)
        );
    }
    for media in TransferMedia::ALL {
        assert!(!mediated.transfer.supports(media) || outer.transfer.supports(media));
    }
    for feature in CompositionFeature::ALL {
        assert!(!mediated.composition.supports(feature) || outer.composition.supports(feature));
    }
}

pub(super) fn assert_input_is_bounded(outer: &CaptureEvidence, mediated: &CaptureEvidence) {
    let input = [
        ("classic keyboard", mediated.input.supports_keyboard(), outer.input.supports_keyboard()),
        (
            "CSI-u keyboard",
            mediated.input.supports_keyboard_protocol(KeyboardProtocol::CsiU),
            outer.input.supports_keyboard_protocol(KeyboardProtocol::CsiU),
        ),
        (
            "Kitty keyboard",
            mediated.input.supports_keyboard_protocol(KeyboardProtocol::Kitty),
            outer.input.supports_keyboard_protocol(KeyboardProtocol::Kitty),
        ),
        (
            "key repeat",
            mediated.input.supports_key_phase(KeyPhase::Repeat),
            outer.input.supports_key_phase(KeyPhase::Repeat),
        ),
        (
            "key release",
            mediated.input.supports_key_phase(KeyPhase::Release),
            outer.input.supports_key_phase(KeyPhase::Release),
        ),
        (
            "key modifiers",
            mediated.input.supports_keyboard_modifiers(),
            outer.input.supports_keyboard_modifiers(),
        ),
        ("focus", mediated.input.supports_focus(), outer.input.supports_focus()),
        (
            "paste",
            mediated.input.supports_bracketed_paste(),
            outer.input.supports_bracketed_paste(),
        ),
        (
            "classic mouse",
            mediated.input.supports_mouse(MouseProtocol::Classic),
            outer.input.supports_mouse(MouseProtocol::Classic),
        ),
        (
            "mouse motion",
            mediated.input.supports_mouse_motion(),
            outer.input.supports_mouse_motion(),
        ),
        (
            "pixel mouse",
            mediated.input.supports_mouse(MouseProtocol::Pixel),
            outer.input.supports_mouse(MouseProtocol::Pixel),
        ),
    ];
    for (family, mediated, outer) in input {
        assert!(!mediated || outer, "{family}");
    }
}

pub(super) fn assert_geometry_is_bounded(outer: &CaptureEvidence, mediated: &CaptureEvidence) {
    for (family, mediated, outer) in [
        ("truecolor", mediated.geometry.supports_truecolor(), outer.geometry.supports_truecolor()),
        (
            "synchronized output",
            mediated.geometry.synchronized_output() == Some(true),
            outer.geometry.synchronized_output() == Some(true),
        ),
        (
            "pixel geometry",
            mediated.geometry.supports_compositing(),
            outer.geometry.supports_compositing(),
        ),
        (
            "native text alignment",
            mediated.geometry.supports_native_text_alignment(),
            outer.geometry.supports_native_text_alignment(),
        ),
    ] {
        assert!(!mediated || outer, "{family}");
    }
}
