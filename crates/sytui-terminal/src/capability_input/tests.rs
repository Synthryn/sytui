#[cfg(test)]
mod tests {
    use super::*;

    fn observed(generation: u64) -> CapabilityEvidenceRecord {
        evidence(generation, CapabilityEvidenceSource::LiveBehavior, CapabilityConfidence::Observed)
    }

    #[test]
    fn classic_fixture_keeps_press_and_fallbacks_without_optional_features() {
        let input = InputCapabilities::classic();

        assert!(input.supports_keyboard());
        assert!(input.keyboard.supports_press());
        assert!(input.keyboard.supports_modifiers());
        assert!(!input.keyboard.supports_repeat());
        assert!(!input.keyboard.supports_release());
        assert_eq!(input.mouse.protocol(), Some(MouseProtocol::Classic));
        assert!(!input.supports_focus());
        assert!(!input.supports_bracketed_paste());
    }

    #[test]
    fn csi_u_and_kitty_protocols_are_independent_of_mouse_pixel_support() {
        let csi_u = InputCapabilities::csi_u();
        let kitty = InputCapabilities::kitty();

        assert!(csi_u.keyboard.supports_protocol(KeyboardProtocol::CsiU));
        assert!(kitty.keyboard.supports_protocol(KeyboardProtocol::Kitty));
        assert!(!kitty.mouse.supports_pixel());
        assert!(kitty.mouse.supports_classic());
    }

    #[test]
    fn repeat_and_release_require_observation_or_trusted_route() {
        let kitty = InputCapabilities::kitty();
        assert!(!kitty.keyboard.supports_repeat());
        assert!(!kitty.keyboard.supports_release());

        let observed = kitty
            .keyboard
            .with_phase_evidence(KeyPhase::Repeat, observed(0))
            .unwrap_or(kitty.keyboard);
        assert!(observed.supports_repeat());

        let configured = kitty
            .keyboard
            .with_phase_evidence(
                KeyPhase::Release,
                CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Supported,
                    CapabilityEvidenceSource::Configuration,
                    CapabilityConfidence::Confirmed,
                    0,
                    0,
                ),
            )
            .unwrap_or(kitty.keyboard);
        assert!(!configured.supports_release());
        assert!(kitty.keyboard.with_trusted_route().supports_release());
    }

    #[test]
    fn super_hyper_and_base_layout_evidence_stay_independent() {
        let observed = observed(0);
        let keyboard = KeyboardCapabilities::kitty()
            .with_super_evidence(observed)
            .and_then(|keyboard| keyboard.with_hyper_evidence(observed))
            .and_then(|keyboard| keyboard.with_base_layout_key_evidence(observed))
            .expect("same-generation evidence");

        assert!(keyboard.supports_super());
        assert!(keyboard.supports_hyper());
        assert!(keyboard.supports_base_layout_key());
        assert!(!KeyboardCapabilities::kitty().supports_super());
    }

    #[test]
    fn focus_and_bracketed_paste_are_independent_records() {
        let input = InputCapabilities::classic()
            .with_focus(observed(0))
            .and_then(|input| input.with_bracketed_paste(observed(0)))
            .unwrap_or_default();

        assert!(input.supports_focus());
        assert!(input.supports_bracketed_paste());
    }

    #[test]
    fn pixel_mouse_does_not_imply_cell_mouse_and_keeps_classic_fallback() {
        let mouse = MouseCapabilities::pixel();

        assert!(mouse.supports_pixel());
        assert!(!mouse.supports_cell());
        assert_eq!(mouse.protocol(), Some(MouseProtocol::Pixel));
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
            input.with_bracketed_paste(stale),
            Err(InputCapabilityError::StaleGeneration { expected: 2, actual: 1 })
        );
        assert!(!input.supports_focus());
        assert!(!input.supports_bracketed_paste());
    }

    #[test]
    fn stale_keyboard_and_mouse_replacements_cannot_enable_features() {
        let mut input = InputCapabilities::new(2);
        let stale_keyboard = KeyboardCapabilities::kitty_for_session(1);
        let stale_mouse = MouseCapabilities::pixel_for_session(1);

        assert!(input.set_keyboard(stale_keyboard).is_err());
        assert!(input.set_mouse(stale_mouse).is_err());
        assert!(!input.supports_keyboard_protocol(KeyboardProtocol::Kitty));
        assert!(!input.supports_mouse(MouseProtocol::Pixel));
    }

    #[test]
    fn stale_public_records_fail_closed_when_a_caller_bypasses_setters() {
        let mut input = InputCapabilities::new(2);
        input.keyboard = KeyboardCapabilities::kitty_for_session(1);
        input.focus = observed(1);
        input.bracketed_paste = observed(1);
        input.mouse = MouseCapabilities::pixel_for_session(1);

        assert!(!input.supports_keyboard());
        assert!(!input.supports_keyboard_protocol(KeyboardProtocol::Kitty));
        assert!(!input.supports_focus());
        assert!(!input.supports_bracketed_paste());
        assert!(!input.supports_mouse(MouseProtocol::Pixel));
    }

    #[test]
    fn nested_replacements_reject_stale_records() {
        let keyboard = KeyboardCapabilities::kitty_for_session(2);
        let mouse = MouseCapabilities::pixel_for_session(2);

        keyboard.with_phase_evidence(KeyPhase::Repeat, observed(1)).unwrap_err();
        mouse.with_motion_evidence(observed(1)).unwrap_err();
    }

    #[test]
    fn ledger_projection_keeps_features_independent() {
        let mut ledger = CapabilityLedger::new(3);
        #[expect(clippy::let_underscore_must_use, reason = "the test asserts the resulting state, not the call result")]
        let _ = ledger.observe(
            INPUT_KEYBOARD_KITTY,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
        );
        #[expect(clippy::let_underscore_must_use, reason = "the test asserts the resulting state, not the call result")]
        let _ = ledger.observe(
            INPUT_MOUSE_PIXEL,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
        );
        let input = InputCapabilities::from_ledger(&ledger);

        assert_eq!(input.keyboard.protocol, KeyboardProtocol::Kitty);
        assert!(input.keyboard.supports_classic());
        assert!(input.mouse.supports_pixel());
        assert!(!input.mouse.supports_cell());
    }
}
