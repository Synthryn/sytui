use sytui_protocol::KeyPhase;

use super::evidence::evidence;
use super::*;
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
};

fn observed(generation: u64) -> CapabilityEvidenceRecord {
    evidence(generation, CapabilityEvidenceSource::LiveBehavior, CapabilityConfidence::Observed)
}

fn kitty(generation: u64) -> KeyboardCapabilities {
    KeyboardCapabilities {
        protocol: KeyboardProtocol::Kitty,
        protocol_evidence: observed(generation),
        ..KeyboardCapabilities::classic_for_session(generation)
    }
}

fn pixel_mouse(generation: u64) -> MouseCapabilities {
    MouseCapabilities {
        pixel: observed(generation),
        ..MouseCapabilities::classic_for_session(generation)
    }
}

#[test]
fn classic_input_has_presses_and_classic_mouse_without_optional_features() {
    let input = InputCapabilities::classic_for_session(0);

    assert!(input.supports_keyboard());
    assert!(input.supports_keyboard_modifiers());
    assert!(!input.supports_key_phase(KeyPhase::Repeat));
    assert!(!input.supports_key_phase(KeyPhase::Release));
    assert!(input.supports_mouse(MouseProtocol::Classic));
    assert!(!input.supports_mouse(MouseProtocol::Cell));
    assert!(!input.supports_focus());
    assert!(!input.supports_bracketed_paste());
}

#[test]
fn kitty_keyboard_also_speaks_csi_u() {
    assert!(kitty(0).supports_protocol(KeyboardProtocol::CsiU));
    assert!(kitty(0).supports_protocol(KeyboardProtocol::Kitty));
    assert!(
        !KeyboardCapabilities::classic_for_session(0).supports_protocol(KeyboardProtocol::CsiU)
    );
}

#[test]
fn repeat_and_release_require_observation_or_trusted_route() {
    let mut keyboard = kitty(0);
    assert!(!keyboard.supports_phase(KeyPhase::Repeat));
    assert!(!keyboard.supports_phase(KeyPhase::Release));

    keyboard.phases.repeat = observed(0);
    assert!(keyboard.supports_phase(KeyPhase::Repeat));

    keyboard.phases.release =
        evidence(0, CapabilityEvidenceSource::Configuration, CapabilityConfidence::Confirmed);
    assert!(!keyboard.supports_phase(KeyPhase::Release));

    keyboard.phases.release =
        evidence(0, CapabilityEvidenceSource::RouteObservation, CapabilityConfidence::Confirmed);
    assert!(keyboard.supports_phase(KeyPhase::Release));
}

#[test]
fn focus_and_bracketed_paste_are_independent_records() {
    let mut input = InputCapabilities::classic_for_session(0);

    input.set_focus(observed(0)).unwrap();
    assert!(input.supports_focus());
    assert!(!input.supports_bracketed_paste());

    input.set_bracketed_paste(observed(0)).unwrap();
    assert!(input.supports_bracketed_paste());
}

#[test]
fn pixel_mouse_does_not_imply_cell_mouse_and_keeps_classic_fallback() {
    let mouse = pixel_mouse(0);

    assert!(mouse.supports_pixel());
    assert!(!mouse.supports_cell());
    assert!(mouse.supports_classic());
}

#[test]
fn stale_focus_and_paste_records_are_rejected() {
    let mut input = InputCapabilities::new(2);
    let stale = observed(1);

    assert_eq!(
        input.set_focus(stale),
        Err(InputCapabilityError::StaleGeneration { expected: 2, actual: 1 })
    );
    assert_eq!(
        input.set_bracketed_paste(stale),
        Err(InputCapabilityError::StaleGeneration { expected: 2, actual: 1 })
    );
    assert!(!input.supports_focus());
    assert!(!input.supports_bracketed_paste());
}

#[test]
fn stale_keyboard_and_mouse_replacements_cannot_enable_features() {
    let mut input = InputCapabilities::new(2);

    input.with_keyboard(kitty(1)).unwrap_err();
    input.set_mouse(pixel_mouse(1)).unwrap_err();
    assert!(!input.supports_keyboard_protocol(KeyboardProtocol::Kitty));
    assert!(!input.supports_mouse(MouseProtocol::Pixel));
}

#[test]
fn stale_public_records_fail_closed_when_a_caller_bypasses_setters() {
    let mut input = InputCapabilities::new(2);
    input.keyboard = kitty(1);
    input.focus = observed(1);
    input.bracketed_paste = observed(1);
    input.mouse = pixel_mouse(1);

    assert!(!input.supports_keyboard());
    assert!(!input.supports_keyboard_protocol(KeyboardProtocol::Kitty));
    assert!(!input.supports_focus());
    assert!(!input.supports_bracketed_paste());
    assert!(!input.supports_mouse(MouseProtocol::Pixel));
}

#[test]
fn nested_mouse_replacements_reject_stale_records() {
    let mouse = pixel_mouse(2);

    mouse.with_evidence(MouseProtocol::Cell, observed(1)).unwrap_err();
    mouse.with_motion_evidence(observed(1)).unwrap_err();
    assert_eq!(
        mouse.with_evidence(MouseProtocol::Cell, CapabilityEvidenceRecord::unknown(2)),
        Ok(MouseCapabilities { cell: CapabilityEvidenceRecord::unknown(2), ..mouse })
    );
    assert_eq!(mouse.pixel.state, CapabilityEvidence::Supported);
}
