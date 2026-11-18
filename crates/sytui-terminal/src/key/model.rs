use sytui_protocol::{KeyPhase, Modifiers};

use crate::{KeyboardProtocol, MouseEvent, TerminalSignal, TerminalSize};

pub(super) const MAX_EVENTS_PER_FEED: usize = 65_536;

/// Maximum raw bytes retained while an escape or UTF-8 record is split.
pub const MAX_INPUT_BUFFER_BYTES: usize = 64;

/// Default maximum number of bytes admitted by one parser feed.
pub const DEFAULT_MAX_INPUT_BYTES: usize = 65_536;

/// Default maximum number of events returned by one parser feed.
pub const DEFAULT_MAX_EVENTS_PER_FEED: usize = 512;

/// Default maximum lifetime of an incomplete terminal sequence.
pub const DEFAULT_SEQUENCE_TIMEOUT_MS: u64 = 5_000;

/// Maximum lifetime of a control string (APC, DCS, OSC) from its introducer. A terminal writes
/// a reply in one piece; a stray introducer must not swallow typing for the sequence timeout.
pub(super) const CONTROL_STRING_TIMEOUT_MS: u64 = 1_000;

/// How long after a lone ESC was given up as an Escape key the next read may still begin the
/// control string that ESC introduced. `_`, `P` or `]` typed later than this is never held.
pub(super) const RELEASED_ESCAPE_STRING_GATE_MS: u64 = 20;

/// Default ambiguity window for a standalone Escape key (50 milliseconds).
pub const DEFAULT_STANDALONE_ESCAPE_TIMEOUT_MS: u64 = 50;

/// One bounded terminal key after escape-sequence interpretation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Key {
    Character(char),
    Enter,
    Escape,
    Backspace,
    Tab,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    Insert,
    Delete,
    PageUp,
    PageDown,
    Previous,
    Function(u8),
    Control(char),
    Named(String),
}

/// Bounded metadata for one key report.  Physical details stay separate from
/// text so a Kitty report cannot silently turn into an ordinary text key.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyEvent {
    /// Logical key name.
    pub key: Key,
    /// Modifier bits preserved from the report.
    pub modifiers: Modifiers,
    /// Encoding that produced this key report.
    ///
    /// Enhanced phase, modifier, alternate-key, and associated-text evidence
    /// is valid only for [`KeyboardProtocol::Kitty`] reports. Legacy CSI/SS3
    /// reports retain their parsed fields but cannot claim enhanced support.
    pub protocol: KeyboardProtocol,
    /// Kitty key phase.
    pub phase: KeyPhase,
    /// Shifted physical key, when reported by Kitty.
    pub shifted_key: Option<char>,
    /// Base-layout physical key, when reported by Kitty.
    pub base_layout_key: Option<char>,
    /// Associated text, including composed text, when reported by Kitty.
    pub text: Option<String>,
}

impl KeyEvent {
    pub(crate) fn plain(key: Key) -> Self {
        Self {
            key,
            modifiers: Modifiers::empty(),
            protocol: KeyboardProtocol::Classic,
            phase: KeyPhase::Press,
            shifted_key: None,
            base_layout_key: None,
            text: None,
        }
    }

    /// Return whether this event came from the enhanced Kitty encoding.
    #[must_use]
    pub const fn is_enhanced(&self) -> bool {
        matches!(self.protocol, KeyboardProtocol::Kitty)
    }

    /// Return the parser encoding provenance for this event.
    #[must_use]
    pub const fn encoding(&self) -> KeyboardProtocol {
        self.protocol
    }
}

/// Stable parser state exposed for diagnostics and deterministic timeout tests.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputParserState {
    Ground,
    Escape,
    Csi,
    X10Mouse,
    Ss3,
    Osc,
    Dcs,
    Apc,
    StringEscape,
    Discard,
    DiscardEscape,
    Paste,
    PasteDiscard,
}

/// Input error class used by native parser error records.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputErrorClass {
    InvalidInput,
    ResourceLimit,
    StaleGeneration,
}

/// Typed parser error codes. Errors are emitted as events rather than dropped.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputErrorCode {
    InvalidTimestamp,
    MalformedUtf8,
    MalformedControl,
    SequenceTimeout,
    LimitExceeded,
    RouteTailQuarantined,
    Truncated,
}

/// A bounded parser diagnostic record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InputParserError {
    pub code: InputErrorCode,
    pub class: InputErrorClass,
    pub expected: String,
    pub received: String,
    pub remedy: String,
}

/// Semantic input record produced by the native terminal parser.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InputEvent {
    Text(String),
    Key(KeyEvent),
    Paste(String),
    Mouse(MouseEvent),
    Focus(bool),
    Reply { kind: InputReplyKind, command: String, payload: String },
    Control { kind: InputControlKind, command: String, recognized: bool },
    Resize(TerminalSize),
    Signal(TerminalSignal),
    Composition { phase: CompositionPhase, preedit: String, cursor: usize },
    Eof,
    Error(InputParserError),
}

/// String-control family preserved by the parser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputStringKind {
    Osc,
    Dcs,
    Apc,
}

/// Reply family, including CSI and SS3 reports that carry no string payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputReplyKind {
    Csi,
    Ss3,
    Osc,
    Dcs,
    Apc,
}

/// Control record family.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputControlKind {
    C0,
    Csi,
    Ss3,
    Osc,
    Dcs,
    Apc,
}

/// Host-native IME phase.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionPhase {
    Start,
    Update,
    End,
    Cancel,
}

/// One input record with route provenance attached to every event.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalInputEvent {
    /// Session generation that produced this record.
    pub session_generation: u64,
    /// Route/transport generation that produced this record.
    pub route_generation: String,
    pub event: InputEvent,
}

/// Explicit parser limits. Each sequence family has an independent payload
/// limit in addition to total feed and event limits.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InputParserLimits {
    pub max_input_bytes: usize,
    pub max_events_per_feed: usize,
    pub max_sequence_bytes: usize,
    pub max_csi_bytes: usize,
    pub max_osc_bytes: usize,
    pub max_dcs_bytes: usize,
    pub max_apc_bytes: usize,
    pub max_paste_bytes: usize,
    pub max_text_bytes: usize,
    pub sequence_timeout_ms: u64,
    /// Ambiguity window for a lone ESC; independent of incomplete sequences.
    pub standalone_escape_timeout_ms: u64,
}

impl Default for InputParserLimits {
    fn default() -> Self {
        Self {
            max_input_bytes: DEFAULT_MAX_INPUT_BYTES,
            max_events_per_feed: DEFAULT_MAX_EVENTS_PER_FEED,
            max_sequence_bytes: 8_192,
            max_csi_bytes: 512,
            max_osc_bytes: 4_096,
            max_dcs_bytes: 4_096,
            max_apc_bytes: 4_096,
            max_paste_bytes: 1_048_576,
            max_text_bytes: 65_536,
            sequence_timeout_ms: DEFAULT_SEQUENCE_TIMEOUT_MS,
            standalone_escape_timeout_ms: DEFAULT_STANDALONE_ESCAPE_TIMEOUT_MS,
        }
    }
}

impl InputParserLimits {
    pub(super) fn validate(self) -> Result<Self, KeyParseError> {
        if self.max_input_bytes == 0
            || self.max_events_per_feed < 2
            || self.max_sequence_bytes == 0
            || self.max_csi_bytes == 0
            || self.max_osc_bytes == 0
            || self.max_dcs_bytes == 0
            || self.max_apc_bytes == 0
            || self.max_paste_bytes == 0
            || self.max_text_bytes == 0
            || self.sequence_timeout_ms == 0
            || self.standalone_escape_timeout_ms == 0
            || self.max_events_per_feed > MAX_EVENTS_PER_FEED
            || self.max_input_bytes > 4_194_304
            || self.max_sequence_bytes > 4_194_304
            || self.max_csi_bytes > 4_194_304
            || self.max_osc_bytes > 4_194_304
            || self.max_dcs_bytes > 4_194_304
            || self.max_apc_bytes > 4_194_304
            || self.max_paste_bytes > 4_194_304
            || self.max_text_bytes > 4_194_304
        {
            return Err(KeyParseError::InvalidConfiguration);
        }
        Ok(self)
    }
}

/// A bounded parser feed result. `remainder` is the unconsumed tail after a
/// byte or event budget, preserving lossless replay without unbounded memory.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InputFeedResult {
    pub events: Vec<TerminalInputEvent>,
    pub accepted_bytes: usize,
    pub remainder: Vec<u8>,
}

/// Errors returned when one input record is not exactly one supported key.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum KeyParseError {
    Empty,
    TooLong,
    InvalidUtf8,
    UnsupportedSequence,
    InvalidConfiguration,
}
