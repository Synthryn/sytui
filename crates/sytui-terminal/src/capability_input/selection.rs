//! Which keyboard phases and mouse reports the recorded evidence enables.

use crate::{CapabilityConfidence, CapabilityEvidenceRecord, CapabilityEvidenceSource};
use sytui_protocol::KeyPhase;

use super::{
    InputCapabilities, KeyPhaseCapabilities, KeyboardCapabilities, KeyboardProtocol,
    MouseCapabilities, MouseProtocol,
};

/// Repeat and release need proof of behavior; configuration alone is not enough.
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

    /// Returns whether modifier fields are current and enabled.
    #[must_use]
    pub fn supports_modifiers(self) -> bool {
        self.modifiers.is_current(self.protocol_evidence.session_generation)
            && self.modifiers.enables()
    }

    pub(super) const fn records(self) -> [CapabilityEvidenceRecord; 10] {
        [
            self.protocol_evidence,
            self.phases.press,
            self.phases.repeat,
            self.phases.release,
            self.modifiers,
            self.super_modifier,
            self.hyper_modifier,
            self.alternate_keys,
            self.base_layout_key,
            self.associated_text,
        ]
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

    fn current(self, record: CapabilityEvidenceRecord) -> bool {
        record.session_generation == self.classic.session_generation && record.enables()
    }

    pub(super) const fn records(self) -> [CapabilityEvidenceRecord; 4] {
        [self.classic, self.cell, self.motion, self.pixel]
    }
}

impl InputCapabilities {
    fn accepts(&self, record: CapabilityEvidenceRecord) -> bool {
        record.session_generation == self.session_generation
    }

    fn accepts_keyboard(&self, keyboard: KeyboardCapabilities) -> bool {
        keyboard.records().into_iter().all(|record| self.accepts(record))
    }

    fn accepts_mouse(&self, mouse: MouseCapabilities) -> bool {
        mouse.records().into_iter().all(|record| self.accepts(record))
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
