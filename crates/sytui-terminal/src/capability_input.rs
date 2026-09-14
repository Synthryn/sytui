//! Typed input capability projections.
//!
//! The parser can always keep the classic keyboard path available.  Enhanced
//! protocols and richer event phases are opt-in, and are enabled only by
//! evidence from a probe/observation or an explicitly trusted route.

use core::fmt;

use sytui_protocol::KeyPhase;

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger,
};

/// Ledger feature name for the classic keyboard path.
pub const INPUT_KEYBOARD_CLASSIC: &str = "keyboard.classic";
/// Ledger feature name for CSI-u keyboard reports.
pub const INPUT_KEYBOARD_CSI_U: &str = "keyboard.csi-u";
/// Ledger feature name for Kitty keyboard reports.
pub const INPUT_KEYBOARD_KITTY: &str = "keyboard.kitty";
/// Ledger feature name for keyboard press reports.
pub const INPUT_KEYBOARD_PRESS: &str = "keyboard.press";
/// Ledger feature name for keyboard repeat reports.
pub const INPUT_KEYBOARD_REPEAT: &str = "keyboard.repeat";
/// Ledger feature name for keyboard release reports.
pub const INPUT_KEYBOARD_RELEASE: &str = "keyboard.release";
/// Ledger feature name for keyboard modifier reports.
pub const INPUT_KEYBOARD_MODIFIERS: &str = "keyboard.modifiers";
/// Ledger feature name for observed Kitty super-modifier reports.
pub const INPUT_KEYBOARD_SUPER: &str = "keyboard.super";
/// Ledger feature name for observed Kitty hyper-modifier reports.
pub const INPUT_KEYBOARD_HYPER: &str = "keyboard.hyper";
/// Ledger feature name for alternate physical keyboard keys.
pub const INPUT_KEYBOARD_ALTERNATES: &str = "keyboard.alternates";
/// Ledger feature name for an observed Kitty base-layout key code.
pub const INPUT_KEYBOARD_BASE_LAYOUT: &str = "keyboard.base-layout";
/// Compatibility spelling for base-layout key-code evidence.
pub const INPUT_KEYBOARD_BASE_CODE: &str = INPUT_KEYBOARD_BASE_LAYOUT;
/// Ledger feature name for associated committed keyboard text.
pub const INPUT_KEYBOARD_ASSOCIATED_TEXT: &str = "keyboard.associated-text";
/// Compatibility spelling for associated keyboard text evidence.
pub const INPUT_KEYBOARD_TEXT: &str = INPUT_KEYBOARD_ASSOCIATED_TEXT;
/// Ledger feature name for focus reports.
pub const INPUT_FOCUS: &str = "focus";
/// Ledger feature name for bracketed paste reports.
pub const INPUT_BRACKETED_PASTE: &str = "bracketed-paste";
/// Ledger feature name for classic mouse reports.
pub const INPUT_MOUSE_CLASSIC: &str = "mouse.classic";
/// Ledger feature name for cell-coordinate mouse reports.
pub const INPUT_MOUSE_CELL: &str = "mouse.cell";
/// Ledger feature name for mouse motion reports.
pub const INPUT_MOUSE_MOTION: &str = "mouse.motion";
/// Ledger feature name for pixel-coordinate mouse reports.
pub const INPUT_MOUSE_PIXEL: &str = "mouse.pixel";

/// Error returned when evidence belongs to another input-capability session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputCapabilityError {
    /// A replacement record was captured in a different session generation.
    StaleGeneration {
        /// Generation owned by the capability projection.
        expected: u64,
        /// Generation carried by the replacement record.
        actual: u64,
    },
}

impl fmt::Display for InputCapabilityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleGeneration { expected, actual } => {
                write!(
                    formatter,
                    "input capability evidence generation {actual} is stale; expected {expected}"
                )
            }
        }
    }
}

impl std::error::Error for InputCapabilityError {}

/// Keyboard protocol family.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KeyboardProtocol {
    /// Legacy bytes and classic CSI/SS3 key reports.
    Classic,
    /// CSI-u enhanced keyboard reports.
    CsiU,
    /// Kitty keyboard protocol reports.
    Kitty,
}

impl KeyboardProtocol {
    /// Uppercase spelling retained for callers that name the protocol after
    /// its wire notation.
    pub const CSI_U: Self = Self::CsiU;
    /// Returns the conservative default protocol version.
    #[must_use]
    pub const fn version(self) -> KeyboardProtocolVersion {
        match self {
            Self::Classic => KeyboardProtocolVersion::CLASSIC,
            Self::CsiU => KeyboardProtocolVersion::CSI_U,
            Self::Kitty => KeyboardProtocolVersion::KITTY,
        }
    }
}

/// Version carried with an enhanced keyboard protocol declaration.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct KeyboardProtocolVersion {
    /// Protocol major version.
    pub major: u8,
    /// Protocol minor version.
    pub minor: u8,
}

impl KeyboardProtocolVersion {
    /// Version used by the classic keyboard path.
    pub const CLASSIC: Self = Self { major: 1, minor: 0 };
    /// Version used by CSI-u fixtures.
    pub const CSI_U: Self = Self { major: 1, minor: 0 };
    /// Version used by Kitty fixtures.
    pub const KITTY: Self = Self { major: 1, minor: 0 };

    /// Creates a protocol version.
    #[must_use]
    pub const fn new(major: u8, minor: u8) -> Self {
        Self { major, minor }
    }
}

/// Alias for callers that use the shorter protocol-version name.
pub type KeyboardVersion = KeyboardProtocolVersion;

/// Kitty keyboard protocol feature flags.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct KeyboardFlags(u16);

impl KeyboardFlags {
    /// Disambiguate escape codes.
    pub const DISAMBIGUATE_ESCAPE_CODES: u16 = 1;
    /// Report press, repeat, and release event types.
    pub const REPORT_EVENT_TYPES: u16 = 1 << 1;
    /// Report alternate keys.
    pub const REPORT_ALTERNATE_KEYS: u16 = 1 << 2;
    /// Report all keys as escape codes.
    pub const REPORT_ALL_KEYS_AS_ESCAPE_CODES: u16 = 1 << 3;
    /// Report associated text.
    pub const REPORT_ASSOCIATED_TEXT: u16 = 1 << 4;

    /// Every Kitty keyboard enhancement understood by the parser.
    pub const SUPPORTED: u16 = Self::DISAMBIGUATE_ESCAPE_CODES
        | Self::REPORT_EVENT_TYPES
        | Self::REPORT_ALTERNATE_KEYS
        | Self::REPORT_ALL_KEYS_AS_ESCAPE_CODES
        | Self::REPORT_ASSOCIATED_TEXT;
    /// Alias for all flags supported by this boundary.
    pub const ALL: u16 = Self::SUPPORTED;
    /// Explicit spelling for the accepted wire flag mask.
    pub const SUPPORTED_FLAGS: u16 = Self::SUPPORTED;
    /// Alias for the known Kitty keyboard flag mask.
    pub const KNOWN: u16 = Self::SUPPORTED;

    /// Short alias for the first Kitty flag.
    pub const DISAMBIGUATE: u16 = Self::DISAMBIGUATE_ESCAPE_CODES;
    /// Short alias for event-type reporting.
    pub const REPORT_EVENTS: u16 = Self::REPORT_EVENT_TYPES;
    /// Short alias for reporting all keys as escape codes.
    pub const REPORT_ALL_KEYS: u16 = Self::REPORT_ALL_KEYS_AS_ESCAPE_CODES;

    /// Constructs flags from their wire bitset.
    #[must_use]
    pub const fn new(bits: u16) -> Self {
        Self(bits)
    }

    /// Constructs an empty flag set.
    #[must_use]
    pub const fn empty() -> Self {
        Self(0)
    }

    /// Returns the wire bitset.
    #[must_use]
    pub const fn bits(self) -> u16 {
        self.0
    }

    /// Returns whether all `flags` are present.
    #[must_use]
    pub const fn contains(self, flags: u16) -> bool {
        self.0 & flags == flags
    }

    /// Returns whether no flags are set.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// Keeps only flags understood by this input boundary.
    #[must_use]
    pub const fn supported(self) -> Self {
        Self::new(self.0 & Self::SUPPORTED)
    }

    /// Alias for [`Self::supported`] used by negotiation callers.
    #[must_use]
    pub const fn accepted(self) -> Self {
        self.supported()
    }
}

/// Evidence for press, repeat, and release key reports.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KeyPhaseCapabilities {
    /// Press reports are available on the classic path.
    pub press: CapabilityEvidenceRecord,
    /// Repeat reports require direct evidence or a trusted route.
    pub repeat: CapabilityEvidenceRecord,
    /// Release reports require direct evidence or a trusted route.
    pub release: CapabilityEvidenceRecord,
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

/// Alias used by callers that name the phase group after keyboard events.
pub type KeyboardPhaseCapabilities = KeyPhaseCapabilities;

/// Keyboard input capabilities, including enhanced protocol metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KeyboardCapabilities {
    /// Selected protocol family. Classic is always the safe fallback.
    pub protocol: KeyboardProtocol,
    /// Version of the selected protocol.
    pub version: KeyboardProtocolVersion,
    /// Kitty/CSI-u flags observed for the selected protocol.
    pub flags: KeyboardFlags,
    /// Evidence for the selected protocol.
    pub protocol_evidence: CapabilityEvidenceRecord,
    /// Supported key event phases.
    pub phases: KeyPhaseCapabilities,
    /// Evidence that modifier fields were observed and decoded.
    pub modifiers: CapabilityEvidenceRecord,
    /// Evidence that Kitty super-modifier state was observed and decoded.
    pub super_modifier: CapabilityEvidenceRecord,
    /// Evidence that Kitty hyper-modifier state was observed and decoded.
    pub hyper_modifier: CapabilityEvidenceRecord,
    /// Evidence that alternate physical keys were observed and decoded.
    pub alternate_keys: CapabilityEvidenceRecord,
    /// Evidence that a Kitty base-layout key code was observed and decoded.
    pub base_layout_key: CapabilityEvidenceRecord,
    /// Evidence that associated committed text was observed and decoded.
    pub associated_text: CapabilityEvidenceRecord,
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

    /// Returns a copy with one phase's evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is not
    /// from this keyboard capability's session.
    pub const fn with_phase_evidence(
        mut self,
        phase: KeyPhase,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        match phase {
            KeyPhase::Press => self.phases.press = record,
            KeyPhase::Repeat => self.phases.repeat = record,
            KeyPhase::Release => self.phases.release = record,
        }
        Ok(self)
    }

    /// Returns a copy with modifier evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is
    /// from another keyboard capability session.
    pub const fn with_modifier_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.modifiers = record;
        Ok(self)
    }

    /// Returns a copy with super-modifier evidence replaced.
    pub const fn with_super_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.super_modifier = record;
        Ok(self)
    }

    /// Returns a copy with hyper-modifier evidence replaced.
    pub const fn with_hyper_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.hyper_modifier = record;
        Ok(self)
    }

    /// Returns a copy with alternate-key evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is
    /// from another keyboard capability session.
    pub const fn with_alternate_key_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.alternate_keys = record;
        Ok(self)
    }

    /// Returns a copy with base-layout key-code evidence replaced.
    pub const fn with_base_layout_key_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.base_layout_key = record;
        Ok(self)
    }

    /// Returns a copy with associated-text evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is
    /// from another keyboard capability session.
    pub const fn with_associated_text_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.associated_text = record;
        Ok(self)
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

impl Default for KeyboardCapabilities {
    fn default() -> Self {
        Self::unknown(0)
    }
}

/// Mouse report encoding.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum MouseProtocol {
    /// Legacy X10/normal mouse reports.
    Classic,
    /// Cell-coordinate SGR or equivalent reports.
    Cell,
    /// Pixel-coordinate reports.
    Pixel,
}

/// Mouse input capabilities with an explicit classic fallback.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MouseCapabilities {
    /// Classic mouse-report evidence retained as a fallback.
    pub classic: CapabilityEvidenceRecord,
    /// Cell-coordinate mouse-report evidence.
    pub cell: CapabilityEvidenceRecord,
    /// Motion-report evidence.
    pub motion: CapabilityEvidenceRecord,
    /// Pixel-coordinate mouse-report evidence.
    pub pixel: CapabilityEvidenceRecord,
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

    /// Returns a copy with one capability record replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is not
    /// from this mouse capability's session.
    pub const fn with_evidence(
        mut self,
        protocol: MouseProtocol,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.classic.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        match protocol {
            MouseProtocol::Classic => self.classic = record,
            MouseProtocol::Cell => self.cell = record,
            MouseProtocol::Pixel => self.pixel = record,
        }
        Ok(self)
    }

    /// Returns a copy with motion evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is not
    /// from this mouse capability's session.
    pub const fn with_motion_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.classic.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.motion = record;
        Ok(self)
    }

    fn current(self, record: CapabilityEvidenceRecord) -> bool {
        record.session_generation == self.classic.session_generation && record.enables()
    }
}

impl Default for MouseCapabilities {
    fn default() -> Self {
        Self::unknown(0)
    }
}

/// Complete keyboard, focus, paste, and mouse capability projection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InputCapabilities {
    /// Session generation that owns every evidence record in this projection.
    session_generation: u64,
    /// Keyboard protocol and event-phase capabilities.
    pub keyboard: KeyboardCapabilities,
    /// Focus-in/focus-out report evidence.
    pub focus: CapabilityEvidenceRecord,
    /// Bracketed-paste report evidence.
    pub bracketed_paste: CapabilityEvidenceRecord,
    /// Mouse encoding, motion, and fallback capabilities.
    pub mouse: MouseCapabilities,
}

impl InputCapabilities {
    /// Creates a conservative projection for a session.
    #[must_use]
    pub const fn new(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            session_generation,
            keyboard: KeyboardCapabilities {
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
            },
            focus: unknown,
            bracketed_paste: unknown,
            mouse: MouseCapabilities::unknown(session_generation),
        }
    }

    /// Creates the classic input fixture.
    #[must_use]
    pub fn classic() -> Self {
        Self::classic_for_session(0)
    }

    /// Creates a classic input fixture for `session_generation`.
    #[must_use]
    pub fn classic_for_session(session_generation: u64) -> Self {
        Self {
            session_generation,
            keyboard: KeyboardCapabilities::classic_for_session(session_generation),
            focus: CapabilityEvidenceRecord::unknown(session_generation),
            bracketed_paste: CapabilityEvidenceRecord::unknown(session_generation),
            mouse: MouseCapabilities::classic_for_session(session_generation),
        }
    }

    /// Creates a CSI-u keyboard input fixture with classic mouse fallback.
    #[must_use]
    pub fn csi_u() -> Self {
        Self { keyboard: KeyboardCapabilities::csi_u(), ..Self::classic() }
    }

    /// Creates a Kitty keyboard input fixture with classic mouse fallback.
    #[must_use]
    pub fn kitty() -> Self {
        Self { keyboard: KeyboardCapabilities::kitty(), ..Self::classic() }
    }

    /// Builds a projection from the shared evidence ledger.
    #[must_use]
    pub fn from_ledger(ledger: &CapabilityLedger) -> Self {
        let generation = ledger.session_generation();
        let kitty = ledger.get(INPUT_KEYBOARD_KITTY);
        let csi_u = ledger.get(INPUT_KEYBOARD_CSI_U);
        let (protocol, version, protocol_evidence) = if kitty.enables() {
            (KeyboardProtocol::Kitty, KeyboardProtocolVersion::KITTY, kitty)
        } else if csi_u.enables() {
            (KeyboardProtocol::CsiU, KeyboardProtocolVersion::CSI_U, csi_u)
        } else {
            (
                KeyboardProtocol::Classic,
                KeyboardProtocolVersion::CLASSIC,
                ledger.get(INPUT_KEYBOARD_CLASSIC),
            )
        };
        let keyboard = KeyboardCapabilities {
            protocol,
            version,
            flags: KeyboardFlags::empty(),
            protocol_evidence,
            phases: KeyPhaseCapabilities {
                press: ledger.get(INPUT_KEYBOARD_PRESS),
                repeat: ledger.get(INPUT_KEYBOARD_REPEAT),
                release: ledger.get(INPUT_KEYBOARD_RELEASE),
            },
            modifiers: ledger.get(INPUT_KEYBOARD_MODIFIERS),
            super_modifier: ledger.get(INPUT_KEYBOARD_SUPER),
            hyper_modifier: ledger.get(INPUT_KEYBOARD_HYPER),
            alternate_keys: ledger.get(INPUT_KEYBOARD_ALTERNATES),
            base_layout_key: ledger.get(INPUT_KEYBOARD_BASE_LAYOUT),
            associated_text: ledger.get(INPUT_KEYBOARD_ASSOCIATED_TEXT),
        };
        let mouse = MouseCapabilities {
            classic: ledger.get(INPUT_MOUSE_CLASSIC),
            cell: ledger.get(INPUT_MOUSE_CELL),
            motion: ledger.get(INPUT_MOUSE_MOTION),
            pixel: ledger.get(INPUT_MOUSE_PIXEL),
        };
        Self {
            session_generation: generation,
            keyboard,
            focus: ledger.get(INPUT_FOCUS),
            bracketed_paste: ledger.get(INPUT_BRACKETED_PASTE),
            mouse,
        }
    }

    /// Returns the session generation that owns this projection.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.session_generation
    }

    fn accepts(&self, record: CapabilityEvidenceRecord) -> bool {
        record.session_generation == self.session_generation
    }

    fn accepts_keyboard(&self, keyboard: KeyboardCapabilities) -> bool {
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

    fn accepts_mouse(&self, mouse: MouseCapabilities) -> bool {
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

    /// Returns a copy with keyboard capabilities replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any keyboard
    /// record belongs to another session generation.
    pub fn with_keyboard(
        mut self,
        keyboard: KeyboardCapabilities,
    ) -> Result<Self, InputCapabilityError> {
        self.validate_keyboard(keyboard)?;
        self.keyboard = keyboard;
        Ok(self)
    }

    /// Replaces keyboard capabilities after checking their session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any keyboard
    /// record belongs to another session generation.
    pub fn set_keyboard(
        &mut self,
        keyboard: KeyboardCapabilities,
    ) -> Result<(), InputCapabilityError> {
        self.validate_keyboard(keyboard)?;
        self.keyboard = keyboard;
        Ok(())
    }

    /// Returns a copy with focus evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `focus` belongs
    /// to another session generation.
    pub fn with_focus(
        mut self,
        focus: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        self.validate(focus)?;
        self.focus = focus;
        Ok(self)
    }

    /// Replaces focus evidence after checking its session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `focus` belongs
    /// to another session generation.
    pub fn set_focus(
        &mut self,
        focus: CapabilityEvidenceRecord,
    ) -> Result<(), InputCapabilityError> {
        self.validate(focus)?;
        self.focus = focus;
        Ok(())
    }

    /// Returns a copy with bracketed-paste evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `paste` belongs
    /// to another session generation.
    pub fn with_bracketed_paste(
        mut self,
        paste: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        self.validate(paste)?;
        self.bracketed_paste = paste;
        Ok(self)
    }

    /// Replaces bracketed-paste evidence after checking its session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `paste` belongs
    /// to another session generation.
    pub fn set_bracketed_paste(
        &mut self,
        paste: CapabilityEvidenceRecord,
    ) -> Result<(), InputCapabilityError> {
        self.validate(paste)?;
        self.bracketed_paste = paste;
        Ok(())
    }

    /// Returns a copy with mouse capabilities replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any mouse record
    /// belongs to another session generation.
    pub fn with_mouse(mut self, mouse: MouseCapabilities) -> Result<Self, InputCapabilityError> {
        self.validate_mouse(mouse)?;
        self.mouse = mouse;
        Ok(self)
    }

    /// Replaces mouse capabilities after checking their session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any mouse record
    /// belongs to another session generation.
    pub fn set_mouse(&mut self, mouse: MouseCapabilities) -> Result<(), InputCapabilityError> {
        self.validate_mouse(mouse)?;
        self.mouse = mouse;
        Ok(())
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

    fn validate(&self, record: CapabilityEvidenceRecord) -> Result<(), InputCapabilityError> {
        if self.accepts(record) {
            Ok(())
        } else {
            Err(InputCapabilityError::StaleGeneration {
                expected: self.session_generation,
                actual: record.session_generation,
            })
        }
    }

    fn validate_keyboard(
        &self,
        keyboard: KeyboardCapabilities,
    ) -> Result<(), InputCapabilityError> {
        if self.accepts_keyboard(keyboard) {
            Ok(())
        } else {
            let record = [
                keyboard.protocol_evidence,
                keyboard.phases.press,
                keyboard.phases.repeat,
                keyboard.phases.release,
                keyboard.modifiers,
                keyboard.super_modifier,
                keyboard.hyper_modifier,
                keyboard.alternate_keys,
                keyboard.base_layout_key,
                keyboard.associated_text,
            ]
            .into_iter()
            .find(|record| !self.accepts(*record))
            .unwrap_or(keyboard.protocol_evidence);
            self.validate(record)
        }
    }

    fn validate_mouse(&self, mouse: MouseCapabilities) -> Result<(), InputCapabilityError> {
        if self.accepts_mouse(mouse) {
            Ok(())
        } else {
            let record = [mouse.classic, mouse.cell, mouse.motion, mouse.pixel]
                .into_iter()
                .find(|record| !self.accepts(*record))
                .unwrap_or(mouse.classic);
            self.validate(record)
        }
    }
}

impl Default for InputCapabilities {
    fn default() -> Self {
        Self::new(0)
    }
}

/// Alias with the terminal namespace made explicit.
pub type TerminalInputCapabilities = InputCapabilities;

fn evidence(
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
        assert!(keyboard.supports_base_code());
        assert!(!KeyboardCapabilities::kitty().supports_super());
    }

    #[test]
    fn focus_and_bracketed_paste_are_independent_records() {
        let input = InputCapabilities::classic()
            .with_focus(observed(0))
            .and_then(|input| input.with_bracketed_paste(observed(0)))
            .unwrap_or_default();

        assert!(input.supports_focus());
        assert!(input.supports_paste());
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
        assert!(!input.supports_paste());
        assert!(!input.supports_mouse(MouseProtocol::Pixel));
    }

    #[test]
    fn nested_replacements_reject_stale_records() {
        let keyboard = KeyboardCapabilities::kitty_for_session(2);
        let mouse = MouseCapabilities::pixel_for_session(2);

        assert!(keyboard.with_phase_evidence(KeyPhase::Repeat, observed(1)).is_err());
        assert!(mouse.with_motion_evidence(observed(1)).is_err());
    }

    #[test]
    fn ledger_projection_keeps_features_independent() {
        let mut ledger = CapabilityLedger::new(3);
        let _ = ledger.observe(
            INPUT_KEYBOARD_KITTY,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
        );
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
