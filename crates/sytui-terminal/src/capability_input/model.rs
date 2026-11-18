use core::fmt;

use crate::CapabilityEvidenceRecord;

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
#[non_exhaustive]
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleGeneration { expected, actual } => {
                write!(
                    f,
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

impl Default for MouseCapabilities {
    fn default() -> Self {
        Self::unknown(0)
    }
}

/// Complete keyboard, focus, paste, and mouse capability projection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InputCapabilities {
    /// Session generation that owns every evidence record in this projection.
    pub(super) session_generation: u64,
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

    /// Returns the session generation that owns this projection.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.session_generation
    }
}

impl Default for InputCapabilities {
    fn default() -> Self {
        Self::new(0)
    }
}

/// Alias with the terminal namespace made explicit.
pub type TerminalInputCapabilities = InputCapabilities;
