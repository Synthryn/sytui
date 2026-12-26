//! Key, key event, parser state, error and limit types of the input parser.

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
/// The window in place of the default while the terminal reports Escape itself as a sequence, so a
/// bare `ESC` byte only ever starts one.
pub(super) const DISAMBIGUATED_ESCAPE_TIMEOUT_MS: u64 = 1000;

/// One bounded terminal key after escape-sequence interpretation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Key {
    /// A printable character.
    Character(char),
    /// The Enter key.
    Enter,
    /// The Escape key.
    Escape,
    /// The Backspace key.
    Backspace,
    /// The Tab key.
    Tab,
    /// The up arrow.
    Up,
    /// The down arrow.
    Down,
    /// The left arrow.
    Left,
    /// The right arrow.
    Right,
    /// The Home key.
    Home,
    /// The End key.
    End,
    /// The Insert key.
    Insert,
    /// The Delete key.
    Delete,
    /// The Page Up key.
    PageUp,
    /// The Page Down key.
    PageDown,
    /// A function key, numbered from one.
    Function(u8),
    /// A control-modified character.
    Control(char),
    /// A key reported by name rather than by a dedicated variant.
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
    /// is valid only for [`KeyboardProtocol::Kitty`] reports. Classic CSI/SS3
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
    /// The key was pressed on the numeric keypad; [`Self::key`] carries its main name.
    pub keypad: bool,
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
            keypad: false,
        }
    }
}

/// Stable parser state exposed for diagnostics and deterministic timeout tests.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputParserState {
    /// Reading ordinary input.
    Ground,
    /// After a bare ESC.
    Escape,
    /// Inside a CSI sequence.
    Csi,
    /// Reading the three-byte X10 mouse payload.
    X10Mouse,
    /// After SS3.
    Ss3,
    /// Inside an OSC string.
    Osc,
    /// Inside a DCS string.
    Dcs,
    /// Inside an APC string.
    Apc,
    /// After ESC inside a control string, awaiting the terminator.
    StringEscape,
    /// Discarding an over-limit sequence.
    Discard,
    /// After ESC while discarding.
    DiscardEscape,
    /// Inside a bracketed paste.
    Paste,
    /// Discarding an over-limit bracketed paste.
    PasteDiscard,
}

/// Input error class used by native parser error records.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputErrorClass {
    /// The input was malformed.
    InvalidInput,
    /// A configured resource limit was exceeded.
    ResourceLimit,
    /// The record belongs to a superseded generation.
    StaleGeneration,
}

/// Typed parser error codes. Errors are emitted as events rather than dropped.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputErrorCode {
    /// The input timestamp was not valid.
    InvalidTimestamp,
    /// The bytes were not valid UTF-8.
    MalformedUtf8,
    /// A control sequence was malformed.
    MalformedControl,
    /// An incomplete sequence timed out.
    SequenceTimeout,
    /// A parser limit was exceeded.
    LimitExceeded,
    /// The tail of a route was quarantined.
    RouteTailQuarantined,
    /// A record was cut short.
    Truncated,
}

/// A bounded parser diagnostic record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InputParserError {
    /// Machine-readable error code.
    pub code: InputErrorCode,
    /// Error class.
    pub class: InputErrorClass,
    /// What the parser expected.
    pub expected: String,
    /// What the parser received.
    pub received: String,
    /// Suggested remedy.
    pub remedy: String,
}

/// Semantic input record produced by the native terminal parser.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InputEvent {
    /// Plain text.
    Text(String),
    /// A key report.
    Key(KeyEvent),
    /// Bracketed paste content.
    Paste(String),
    /// A mouse report.
    Mouse(MouseEvent),
    /// Terminal focus gained or lost.
    Focus(bool),
    /// A terminal reply to a query.
    Reply {
        /// Reply family.
        kind: InputReplyKind,
        /// Command identifier of the reply.
        command: String,
        /// Reply payload.
        payload: String,
    },
    /// A control record that is not a key, mouse or reply.
    Control {
        /// Control family.
        kind: InputControlKind,
        /// Command identifier of the control record.
        command: String,
        /// Whether the command is one the parser recognizes.
        recognized: bool,
    },
    /// The terminal was resized.
    Resize(TerminalSize),
    /// A process signal delivered through the terminal.
    Signal(TerminalSignal),
    /// An input-method composition update.
    Composition {
        /// Composition phase.
        phase: CompositionPhase,
        /// Text being composed.
        preedit: String,
        /// Cursor offset within the preedit text.
        cursor: usize,
    },
    /// End of input.
    Eof,
    /// A parser diagnostic.
    Error(InputParserError),
}

/// String-control family preserved by the parser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputStringKind {
    /// Operating system command.
    Osc,
    /// Device control string.
    Dcs,
    /// Application program command.
    Apc,
}

/// Reply family, including CSI and SS3 reports that carry no string payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputReplyKind {
    /// Control sequence introducer.
    Csi,
    /// Single shift three.
    Ss3,
    /// Operating system command.
    Osc,
    /// Device control string.
    Dcs,
    /// Application program command.
    Apc,
}

/// Control record family.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputControlKind {
    /// A C0 control byte.
    C0,
    /// Control sequence introducer.
    Csi,
    /// Single shift three.
    Ss3,
    /// Operating system command.
    Osc,
    /// Device control string.
    Dcs,
    /// Application program command.
    Apc,
}

/// Host-native IME phase.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionPhase {
    /// Composition began.
    Start,
    /// The preedit text changed.
    Update,
    /// The composition was committed.
    End,
    /// The composition was cancelled.
    Cancel,
}

/// One input record with route provenance attached to every event.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalInputEvent {
    /// Session generation that produced this record.
    pub session_generation: u64,
    /// Route/transport generation that produced this record.
    pub route_generation: String,
    /// Parsed input event.
    pub event: InputEvent,
}

/// Explicit parser limits. Each sequence family has an independent payload
/// limit in addition to total feed and event limits.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InputParserLimits {
    /// Most bytes accepted in one feed.
    pub max_input_bytes: usize,
    /// Most events produced by one feed.
    pub max_events_per_feed: usize,
    /// Most bytes in any one escape sequence.
    pub max_sequence_bytes: usize,
    /// Most bytes in one CSI sequence.
    pub max_csi_bytes: usize,
    /// Most bytes in one OSC string.
    pub max_osc_bytes: usize,
    /// Most bytes in one DCS string.
    pub max_dcs_bytes: usize,
    /// Most bytes in one APC string.
    pub max_apc_bytes: usize,
    /// Most bytes in one bracketed paste. A longer one is dropped whole and reported. A held
    /// paste is this many bytes, three times it once malformed bytes became U+FFFD.
    pub max_paste_bytes: usize,
    /// Most bytes in one text event.
    pub max_text_bytes: usize,
    /// Milliseconds an incomplete sequence may wait before timing out.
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
            max_osc_bytes: 8_192,
            max_dcs_bytes: 4_096,
            max_apc_bytes: 4_096,
            max_paste_bytes: 4_194_304,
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
    /// Events produced by the feed.
    pub events: Vec<TerminalInputEvent>,
    /// Input bytes consumed.
    pub accepted_bytes: usize,
    /// Input bytes not consumed.
    pub remainder: Vec<u8>,
}

/// Errors returned when one input record is not exactly one supported key.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum KeyParseError {
    /// The record was empty.
    Empty,
    /// The record held more than one key.
    TooLong,
    /// The record was not valid UTF-8.
    InvalidUtf8,
    /// The record held an unsupported escape sequence.
    UnsupportedSequence,
    /// The parser configuration was invalid.
    InvalidConfiguration,
}
