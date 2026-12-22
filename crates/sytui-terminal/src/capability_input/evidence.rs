use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
};

use super::{
    KeyPhaseCapabilities, KeyboardCapabilities, KeyboardFlags, KeyboardProtocol,
    KeyboardProtocolVersion, MouseCapabilities,
};

pub(super) fn evidence(
    session_generation: u64,
    source: CapabilityEvidenceSource,
    confidence: CapabilityConfidence,
) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        source,
        confidence,
        session_generation,
        0,
    )
}

fn platform_evidence(session_generation: u64) -> CapabilityEvidenceRecord {
    evidence(
        session_generation,
        CapabilityEvidenceSource::Platform,
        CapabilityConfidence::Confirmed,
    )
}

impl KeyPhaseCapabilities {
    /// Creates an all-unknown phase set for a session.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self { press: unknown, repeat: unknown, release: unknown }
    }
}

impl KeyboardCapabilities {
    /// Creates a conservative keyboard projection for a session.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            protocol: KeyboardProtocol::Classic,
            version: KeyboardProtocolVersion::CLASSIC,
            flags: KeyboardFlags::empty(),
            protocol_evidence: unknown,
            phases: KeyPhaseCapabilities::unknown(session_generation),
            modifiers: unknown,
            super_modifier: unknown,
            hyper_modifier: unknown,
            alternate_keys: unknown,
            base_layout_key: unknown,
            associated_text: unknown,
        }
    }

    /// The classic keyboard path: key presses and modifiers, no repeat or release.
    #[must_use]
    pub fn classic_for_session(session_generation: u64) -> Self {
        let platform = platform_evidence(session_generation);
        let mut keyboard = Self::unknown(session_generation);
        keyboard.protocol_evidence = platform;
        keyboard.phases.press = platform;
        keyboard.modifiers = platform;
        keyboard
    }
}

impl MouseCapabilities {
    /// Creates a conservative mouse projection for a session.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self { classic: unknown, cell: unknown, motion: unknown, pixel: unknown }
    }

    /// Classic mouse reports only.
    #[must_use]
    pub fn classic_for_session(session_generation: u64) -> Self {
        Self { classic: platform_evidence(session_generation), ..Self::unknown(session_generation) }
    }
}
