use crate::{CapabilityConfidence, CapabilityEvidenceRecord, CapabilityEvidenceSource};
use sytui_protocol::KeyPhase;

use super::{
    InputCapabilities, KeyPhaseCapabilities, KeyboardCapabilities, KeyboardProtocol,
    MouseCapabilities, MouseProtocol,
};

fn phase_evidence_enables(record: CapabilityEvidenceRecord) -> bool {
    record.enables()
        && matches!(
            record.source,
            CapabilityEvidenceSource::Probe
                | CapabilityEvidenceSource::ProbeReply
                | CapabilityEvidenceSource::LiveBehavior
                | CapabilityEvidenceSource::Observation
                | CapabilityEvidenceSource::RouteObservation
                | CapabilityEvidenceSource::User
                | CapabilityEvidenceSource::UserForce
        )
        && !matches!(record.confidence, CapabilityConfidence::Unknown | CapabilityConfidence::Hint)
}

impl KeyPhaseCapabilities {
    /// Returns the evidence associated with a phase.
    #[must_use]
    pub const fn evidence(self, phase: KeyPhase) -> CapabilityEvidenceRecord {
        match phase {
            KeyPhase::Press => self.press,
            KeyPhase::Repeat => self.repeat,
            KeyPhase::Release => self.release,
        }
    }

    /// Returns whether a phase is safe to enable.
    #[must_use]
    pub fn supports(self, phase: KeyPhase) -> bool {
        let evidence = self.evidence(phase);
        if matches!(phase, KeyPhase::Press) {
            return evidence.enables();
        }
        phase_evidence_enables(evidence)
    }
}

impl KeyboardCapabilities {
    /// Returns whether the selected protocol is available.
    #[must_use]
    pub fn supports_protocol(self, protocol: KeyboardProtocol) -> bool {
        if matches!(protocol, KeyboardProtocol::Classic) {
            return true;
        }
        let same_protocol = self.protocol == protocol
            || (matches!(protocol, KeyboardProtocol::CsiU)
                && matches!(self.protocol, KeyboardProtocol::Kitty));
        same_protocol && self.protocol_evidence.enables()
    }

    /// Returns whether classic key presses remain available as a fallback.
    #[must_use]
    pub const fn supports_classic(self) -> bool {
        true
    }

    /// Returns whether a key phase can be enabled without guessing.
    #[must_use]
    pub fn supports_phase(self, phase: KeyPhase) -> bool {
        if matches!(phase, KeyPhase::Press) {
            return true;
        }
        let evidence = self.phases.evidence(phase);
        evidence.session_generation == self.protocol_evidence.session_generation
            && self.phases.supports(phase)
    }

    /// Returns whether press reports are available.
    #[must_use]
    pub fn supports_press(self) -> bool {
        self.supports_phase(KeyPhase::Press)
    }

    /// Returns whether repeat reports have direct or trusted-route evidence.
    #[must_use]
    pub fn supports_repeat(self) -> bool {
        self.supports_phase(KeyPhase::Repeat)
    }

    /// Returns whether release reports have direct or trusted-route evidence.
    #[must_use]
    pub fn supports_release(self) -> bool {
        self.supports_phase(KeyPhase::Release)
    }

    /// Returns whether modifier fields are current and enabled.
    #[must_use]
    pub fn supports_modifiers(self) -> bool {
        self.modifiers.is_current(self.protocol_evidence.session_generation)
            && self.modifiers.enables()
    }

    /// Returns whether Kitty super-modifier evidence is current and enabled.
    #[must_use]
    pub fn supports_super(self) -> bool {
        self.super_modifier.is_current(self.protocol_evidence.session_generation)
            && self.super_modifier.enables()
    }

    /// Returns whether Kitty hyper-modifier evidence is current and enabled.
    #[must_use]
    pub fn supports_hyper(self) -> bool {
        self.hyper_modifier.is_current(self.protocol_evidence.session_generation)
            && self.hyper_modifier.enables()
    }

    /// Returns whether alternate physical keys are current and enabled.
    #[must_use]
    pub fn supports_alternate_keys(self) -> bool {
        self.alternate_keys.is_current(self.protocol_evidence.session_generation)
            && self.alternate_keys.enables()
    }

    /// Returns whether a Kitty base-layout key code is current and enabled.
    #[must_use]
    pub fn supports_base_layout_key(self) -> bool {
        self.base_layout_key.is_current(self.protocol_evidence.session_generation)
            && self.base_layout_key.enables()
    }

    /// Alias for [`Self::supports_base_layout_key`].
    #[must_use]
    pub fn supports_base_code(self) -> bool {
        self.supports_base_layout_key()
    }

    /// Returns whether associated committed text is current and enabled.
    #[must_use]
    pub fn supports_associated_text(self) -> bool {
        self.associated_text.is_current(self.protocol_evidence.session_generation)
            && self.associated_text.enables()
    }

    /// Alias for [`Self::supports_associated_text`].
    #[must_use]
    pub fn supports_text(self) -> bool {
        self.supports_associated_text()
    }
}

impl MouseCapabilities {
    /// Returns whether one mouse protocol is available.
    #[must_use]
    pub fn supports(self, protocol: MouseProtocol) -> bool {
        match protocol {
            MouseProtocol::Classic => self.supports_classic(),
            MouseProtocol::Cell => self.current(self.cell),
            MouseProtocol::Pixel => self.current(self.pixel),
        }
    }

    /// Returns whether classic mouse reports are available as fallback.
    #[must_use]
    pub fn supports_classic(self) -> bool {
        self.current(self.classic)
    }

    /// Returns whether cell-coordinate mouse reports are available.
    #[must_use]
    pub fn supports_cell(self) -> bool {
        self.current(self.cell)
    }

    /// Returns whether motion reports are available.
    #[must_use]
    pub fn supports_motion(self) -> bool {
        self.current(self.motion)
    }

    /// Returns whether pixel-coordinate mouse reports are available.
    #[must_use]
    pub fn supports_pixel(self) -> bool {
        self.current(self.pixel)
    }

    /// Selects the richest available protocol, falling back to classic.
    #[must_use]
    pub fn protocol(self) -> Option<MouseProtocol> {
        if self.supports_pixel() {
            Some(MouseProtocol::Pixel)
        } else if self.supports_cell() {
            Some(MouseProtocol::Cell)
        } else if self.supports_classic() {
            Some(MouseProtocol::Classic)
        } else {
            None
        }
    }

    fn current(self, record: CapabilityEvidenceRecord) -> bool {
        record.session_generation == self.classic.session_generation && record.enables()
    }
}

impl InputCapabilities {
    pub(super) fn accepts(&self, record: CapabilityEvidenceRecord) -> bool {
        record.session_generation == self.session_generation
    }

    pub(super) fn accepts_keyboard(&self, keyboard: KeyboardCapabilities) -> bool {
        self.accepts(keyboard.protocol_evidence)
            && self.accepts(keyboard.phases.press)
            && self.accepts(keyboard.phases.repeat)
            && self.accepts(keyboard.phases.release)
            && self.accepts(keyboard.modifiers)
            && self.accepts(keyboard.super_modifier)
            && self.accepts(keyboard.hyper_modifier)
            && self.accepts(keyboard.alternate_keys)
            && self.accepts(keyboard.base_layout_key)
            && self.accepts(keyboard.associated_text)
    }

    pub(super) fn accepts_mouse(&self, mouse: MouseCapabilities) -> bool {
        self.accepts(mouse.classic)
            && self.accepts(mouse.cell)
            && self.accepts(mouse.motion)
            && self.accepts(mouse.pixel)
    }

    /// Returns whether keyboard input remains available through classic input.
    #[must_use]
    pub fn supports_keyboard(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_classic()
    }

    /// Returns whether an enhanced keyboard protocol is current and enabled.
    #[must_use]
    pub fn supports_keyboard_protocol(self, protocol: KeyboardProtocol) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_protocol(protocol)
    }

    /// Returns whether a key phase is current and enabled.
    #[must_use]
    pub fn supports_key_phase(self, phase: KeyPhase) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_phase(phase)
    }

    /// Returns whether current keyboard modifier evidence is enabled.
    #[must_use]
    pub fn supports_keyboard_modifiers(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_modifiers()
    }

    /// Returns whether current Kitty super-modifier evidence is enabled.
    #[must_use]
    pub fn supports_keyboard_super(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_super()
    }

    /// Returns whether current Kitty hyper-modifier evidence is enabled.
    #[must_use]
    pub fn supports_keyboard_hyper(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_hyper()
    }

    /// Returns whether current alternate-key evidence is enabled.
    #[must_use]
    pub fn supports_keyboard_alternates(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_alternate_keys()
    }

    /// Returns whether current Kitty base-layout key-code evidence is enabled.
    #[must_use]
    pub fn supports_keyboard_base_layout(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_base_layout_key()
    }

    /// Alias for [`Self::supports_keyboard_base_layout`].
    #[must_use]
    pub fn supports_keyboard_base_code(self) -> bool {
        self.supports_keyboard_base_layout()
    }

    /// Returns whether current associated-text evidence is enabled.
    #[must_use]
    pub fn supports_keyboard_associated_text(self) -> bool {
        self.accepts_keyboard(self.keyboard) && self.keyboard.supports_associated_text()
    }

    /// Alias for [`Self::supports_keyboard_associated_text`].
    #[must_use]
    pub fn supports_keyboard_text(self) -> bool {
        self.supports_keyboard_associated_text()
    }

    /// Returns whether focus reports are available.
    #[must_use]
    pub fn supports_focus(self) -> bool {
        self.accepts(self.focus) && self.focus.enables()
    }

    /// Returns whether bracketed paste reports are available.
    #[must_use]
    pub fn supports_bracketed_paste(self) -> bool {
        self.accepts(self.bracketed_paste) && self.bracketed_paste.enables()
    }

    /// Alias for [`Self::supports_bracketed_paste`].
    #[must_use]
    pub fn supports_paste(self) -> bool {
        self.supports_bracketed_paste()
    }

    /// Returns whether a mouse protocol is current and enabled.
    #[must_use]
    pub fn supports_mouse(self, protocol: MouseProtocol) -> bool {
        self.accepts_mouse(self.mouse) && self.mouse.supports(protocol)
    }

    /// Returns whether current mouse motion evidence is enabled.
    #[must_use]
    pub fn supports_mouse_motion(self) -> bool {
        self.accepts_mouse(self.mouse) && self.mouse.supports_motion()
    }
}
