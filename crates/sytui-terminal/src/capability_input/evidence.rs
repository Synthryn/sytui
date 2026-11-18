//! Construction of input capability evidence from probe replies and declarations.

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

impl KeyPhaseCapabilities {
    /// Creates an all-unknown phase set for a session.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self { press: unknown, repeat: unknown, release: unknown }
    }

    /// Creates the classic phase set. Classic input has presses only.
    #[must_use]
    pub fn classic(session_generation: u64) -> Self {
        Self {
            press: evidence(
                session_generation,
                CapabilityEvidenceSource::Platform,
                CapabilityConfidence::Confirmed,
            ),
            repeat: CapabilityEvidenceRecord::unknown(session_generation),
            release: CapabilityEvidenceRecord::unknown(session_generation),
        }
    }

    /// Creates a phase set from live observations.
    #[must_use]
    pub fn observed(session_generation: u64) -> Self {
        Self {
            press: evidence(
                session_generation,
                CapabilityEvidenceSource::LiveBehavior,
                CapabilityConfidence::Observed,
            ),
            repeat: evidence(
                session_generation,
                CapabilityEvidenceSource::LiveBehavior,
                CapabilityConfidence::Observed,
            ),
            release: evidence(
                session_generation,
                CapabilityEvidenceSource::LiveBehavior,
                CapabilityConfidence::Observed,
            ),
        }
    }

    /// Creates a phase set declared by a trusted route.
    #[must_use]
    pub fn trusted_route(session_generation: u64) -> Self {
        Self {
            press: evidence(
                session_generation,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
            ),
            repeat: evidence(
                session_generation,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
            ),
            release: evidence(
                session_generation,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
            ),
        }
    }
}

impl KeyboardCapabilities {
    /// Creates a conservative keyboard projection for a session.
    #[must_use]
    pub fn unknown(session_generation: u64) -> Self {
        Self {
            protocol: KeyboardProtocol::Classic,
            version: KeyboardProtocolVersion::CLASSIC,
            flags: KeyboardFlags::empty(),
            protocol_evidence: CapabilityEvidenceRecord::unknown(session_generation),
            phases: KeyPhaseCapabilities::unknown(session_generation),
            modifiers: CapabilityEvidenceRecord::unknown(session_generation),
            super_modifier: CapabilityEvidenceRecord::unknown(session_generation),
            hyper_modifier: CapabilityEvidenceRecord::unknown(session_generation),
            alternate_keys: CapabilityEvidenceRecord::unknown(session_generation),
            base_layout_key: CapabilityEvidenceRecord::unknown(session_generation),
            associated_text: CapabilityEvidenceRecord::unknown(session_generation),
        }
    }

    /// Creates the classic keyboard fixture.
    #[must_use]
    pub fn classic() -> Self {
        Self::classic_for_session(0)
    }

    /// Creates a classic keyboard fixture for `session_generation`.
    #[must_use]
    pub fn classic_for_session(session_generation: u64) -> Self {
        Self {
            protocol: KeyboardProtocol::Classic,
            version: KeyboardProtocolVersion::CLASSIC,
            flags: KeyboardFlags::empty(),
            protocol_evidence: evidence(
                session_generation,
                CapabilityEvidenceSource::Platform,
                CapabilityConfidence::Confirmed,
            ),
            phases: KeyPhaseCapabilities::classic(session_generation),
            modifiers: evidence(
                session_generation,
                CapabilityEvidenceSource::Platform,
                CapabilityConfidence::Confirmed,
            ),
            super_modifier: CapabilityEvidenceRecord::unknown(session_generation),
            hyper_modifier: CapabilityEvidenceRecord::unknown(session_generation),
            alternate_keys: CapabilityEvidenceRecord::unknown(session_generation),
            base_layout_key: CapabilityEvidenceRecord::unknown(session_generation),
            associated_text: CapabilityEvidenceRecord::unknown(session_generation),
        }
    }

    /// Creates a CSI-u keyboard fixture with press support only.
    #[must_use]
    pub fn csi_u() -> Self {
        Self::csi_u_for_session(0)
    }

    /// Creates a CSI-u keyboard fixture for `session_generation`.
    #[must_use]
    pub fn csi_u_for_session(session_generation: u64) -> Self {
        Self::enhanced(
            KeyboardProtocol::CsiU,
            KeyboardProtocolVersion::CSI_U,
            KeyboardFlags::new(KeyboardFlags::DISAMBIGUATE_ESCAPE_CODES),
            session_generation,
        )
    }

    /// Creates a Kitty keyboard fixture with event-type reporting enabled.
    ///
    /// Event-type reporting describes the protocol, but does not by itself
    /// enable repeat/release. Those phases still need observation evidence.
    #[must_use]
    pub fn kitty() -> Self {
        Self::kitty_for_session(0)
    }

    /// Creates a Kitty keyboard fixture for `session_generation`.
    #[must_use]
    pub fn kitty_for_session(session_generation: u64) -> Self {
        Self::enhanced(
            KeyboardProtocol::Kitty,
            KeyboardProtocolVersion::KITTY,
            KeyboardFlags::new(
                KeyboardFlags::DISAMBIGUATE_ESCAPE_CODES | KeyboardFlags::REPORT_EVENT_TYPES,
            ),
            session_generation,
        )
    }

    fn enhanced(
        protocol: KeyboardProtocol,
        version: KeyboardProtocolVersion,
        flags: KeyboardFlags,
        session_generation: u64,
    ) -> Self {
        Self {
            protocol,
            version,
            flags,
            protocol_evidence: evidence(
                session_generation,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Observed,
            ),
            phases: KeyPhaseCapabilities::classic(session_generation),
            modifiers: CapabilityEvidenceRecord::unknown(session_generation),
            super_modifier: CapabilityEvidenceRecord::unknown(session_generation),
            hyper_modifier: CapabilityEvidenceRecord::unknown(session_generation),
            alternate_keys: CapabilityEvidenceRecord::unknown(session_generation),
            base_layout_key: CapabilityEvidenceRecord::unknown(session_generation),
            associated_text: CapabilityEvidenceRecord::unknown(session_generation),
        }
    }

    /// Declares all key phases observed by a trusted route.
    #[must_use]
    pub fn with_trusted_route(self) -> Self {
        let generation = self.protocol_evidence.session_generation;
        Self { phases: KeyPhaseCapabilities::trusted_route(generation), ..self }
    }

    /// Declares all key phases observed in live behavior.
    #[must_use]
    pub fn with_observed_phases(self) -> Self {
        let generation = self.protocol_evidence.session_generation;
        Self { phases: KeyPhaseCapabilities::observed(generation), ..self }
    }
}

impl MouseCapabilities {
    /// Creates a conservative mouse projection for a session.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self { classic: unknown, cell: unknown, motion: unknown, pixel: unknown }
    }

    /// Creates a classic mouse fixture.
    #[must_use]
    pub fn classic() -> Self {
        Self::classic_for_session(0)
    }

    /// Creates a classic mouse fixture for `session_generation`.
    #[must_use]
    pub fn classic_for_session(session_generation: u64) -> Self {
        Self {
            classic: evidence(
                session_generation,
                CapabilityEvidenceSource::Platform,
                CapabilityConfidence::Confirmed,
            ),
            cell: CapabilityEvidenceRecord::unknown(session_generation),
            motion: CapabilityEvidenceRecord::unknown(session_generation),
            pixel: CapabilityEvidenceRecord::unknown(session_generation),
        }
    }

    /// Creates a cell mouse fixture while retaining classic fallback.
    #[must_use]
    pub fn cell() -> Self {
        Self::cell_for_session(0)
    }

    /// Creates a cell mouse fixture for `session_generation`.
    #[must_use]
    pub fn cell_for_session(session_generation: u64) -> Self {
        Self {
            classic: evidence(
                session_generation,
                CapabilityEvidenceSource::Platform,
                CapabilityConfidence::Confirmed,
            ),
            cell: evidence(
                session_generation,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Observed,
            ),
            motion: CapabilityEvidenceRecord::unknown(session_generation),
            pixel: CapabilityEvidenceRecord::unknown(session_generation),
        }
    }

    /// Creates a pixel mouse fixture without implying cell support.
    #[must_use]
    pub fn pixel() -> Self {
        Self::pixel_for_session(0)
    }

    /// Creates a pixel mouse fixture for `session_generation`.
    #[must_use]
    pub fn pixel_for_session(session_generation: u64) -> Self {
        Self {
            classic: evidence(
                session_generation,
                CapabilityEvidenceSource::Platform,
                CapabilityConfidence::Confirmed,
            ),
            cell: CapabilityEvidenceRecord::unknown(session_generation),
            motion: CapabilityEvidenceRecord::unknown(session_generation),
            pixel: evidence(
                session_generation,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Observed,
            ),
        }
    }
}
