use core::fmt;

use sytui_protocol::{KeyPhase, Modifiers};

use crate::{
    KeyboardProtocol, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent,
    TerminalSignal, TerminalSize,
};

/// Maximum raw bytes retained while an escape or UTF-8 record is split.
pub const MAX_INPUT_BUFFER_BYTES: usize = 64;

/// Default maximum number of bytes admitted by one parser feed.
pub const DEFAULT_MAX_INPUT_BYTES: usize = 65_536;

/// Default maximum number of events returned by one parser feed.
pub const DEFAULT_MAX_EVENTS_PER_FEED: usize = 512;

/// Default maximum lifetime of an incomplete terminal sequence.
pub const DEFAULT_SEQUENCE_TIMEOUT_MS: u64 = 5_000;

const PASTE_END_BYTES: &[u8] = b"\x1b[201~";
const MAX_EVENTS_PER_FEED: usize = 65_536;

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
        }
    }
}

impl InputParserLimits {
    fn validate(self) -> Result<Self, KeyParseError> {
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
pub enum KeyParseError {
    Empty,
    TooLong,
    InvalidUtf8,
    UnsupportedSequence,
    InvalidConfiguration,
}

impl fmt::Display for KeyParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Empty => "terminal key input is empty",
            Self::TooLong => "terminal key input exceeds the bounded record size",
            Self::InvalidUtf8 => "terminal key input is not valid UTF-8",
            Self::UnsupportedSequence => "terminal key escape sequence is unsupported",
            Self::InvalidConfiguration => "terminal input parser limits are invalid",
        })
    }
}

impl std::error::Error for KeyParseError {}

/// Parse one bounded key record from raw terminal bytes.
///
/// # Errors
///
/// Returns [`KeyParseError`] when the record is empty, exceeds the bounded
/// input size, is not valid UTF-8, or uses an unsupported escape sequence.
pub fn parse_key(bytes: &[u8]) -> Result<Key, KeyParseError> {
    if bytes.is_empty() {
        return Err(KeyParseError::Empty);
    }
    if bytes.len() > 8 {
        return Err(KeyParseError::TooLong);
    }
    if bytes == [0x1b] {
        return Ok(Key::Escape);
    }
    let mut parser = InputParser::new();
    let result = parser.feed(bytes, 0);
    if result.remainder.is_empty() && result.events.len() == 1 {
        match &result.events[0].event {
            InputEvent::Key(event) => return Ok(event.key.clone()),
            InputEvent::Text(text) => {
                let mut characters = text.chars();
                if let (Some(character), None) = (characters.next(), characters.next()) {
                    return Ok(Key::Character(character));
                }
            }
            _ => {}
        }
    }
    if bytes.iter().any(|byte| *byte >= 0x80) && core::str::from_utf8(bytes).is_err() {
        return Err(KeyParseError::InvalidUtf8);
    }
    Err(KeyParseError::UnsupportedSequence)
}

/// Incremental bounded parser for terminal input records.
#[derive(Clone, Debug)]
pub struct InputParser {
    limits: InputParserLimits,
    session_generation: u64,
    route_generation: String,
    state: InputParserState,
    sequence_started_at: Option<u64>,
    sequence_bytes: usize,
    sequence_kind: Option<InputStringKind>,
    string_bytes: Vec<u8>,
    csi_parameters: Vec<u8>,
    csi_intermediates: Vec<u8>,
    x10_bytes: Vec<u8>,
    mouse_encoding: MouseEncoding,
    paste_bytes: Vec<u8>,
    paste_candidate: Vec<u8>,
    utf8_bytes: Vec<u8>,
    utf8_expected: usize,
    text: String,
    text_bytes: usize,
    composition_active: bool,
    last_timestamp: u64,
    quarantined_bytes: usize,
    timeout_recovery: Option<TimeoutRecovery>,
    paste_recovery: Option<PasteRecovery>,
}

#[derive(Clone, Copy, Debug)]
struct TimeoutRecovery {
    remaining_bytes: usize,
    x10_candidate: bool,
    x10_remaining_bytes: usize,
}

#[derive(Clone, Debug)]
struct PasteRecovery {
    remaining_bytes: usize,
    candidate: Vec<u8>,
    expires_at: u64,
}

impl Default for InputParser {
    fn default() -> Self {
        Self::new()
    }
}

impl InputParser {
    /// Construct an empty parser using native input contract limits.
    #[must_use]
    pub fn new() -> Self {
        Self {
            limits: InputParserLimits::default(),
            session_generation: 0,
            route_generation: String::from("0"),
            state: InputParserState::Ground,
            sequence_started_at: None,
            sequence_bytes: 0,
            sequence_kind: None,
            string_bytes: Vec::new(),
            csi_parameters: Vec::new(),
            csi_intermediates: Vec::new(),
            x10_bytes: Vec::new(),
            mouse_encoding: MouseEncoding::Sgr,
            paste_bytes: Vec::new(),
            paste_candidate: Vec::new(),
            utf8_bytes: Vec::new(),
            utf8_expected: 0,
            text: String::new(),
            text_bytes: 0,
            composition_active: false,
            last_timestamp: 0,
            quarantined_bytes: 0,
            timeout_recovery: None,
            paste_recovery: None,
        }
    }

    /// Construct an empty parser already bound to a live route generation.
    ///
    /// Physical owners use this constructor to share their process-unique
    /// ownership epoch with the probe coordinator before either side accepts
    /// terminal bytes. The parser state is otherwise identical to [`Self::new`].
    ///
    /// # Errors
    ///
    /// Returns [`KeyParseError::InvalidConfiguration`] when the route is empty
    /// or exceeds the bounded route-generation size.
    pub fn with_generation(
        session_generation: u64,
        route_generation: impl Into<String>,
    ) -> Result<Self, KeyParseError> {
        let route_generation = route_generation.into();
        if route_generation.is_empty() || route_generation.len() > 64 {
            return Err(KeyParseError::InvalidConfiguration);
        }
        let mut parser = Self::new();
        parser.session_generation = session_generation;
        parser.route_generation = route_generation;
        Ok(parser)
    }

    /// Construct a parser with explicit bounded limits.
    ///
    /// # Errors
    ///
    /// Returns [`KeyParseError::InvalidConfiguration`] for zero or unsafe limits.
    pub fn with_limits(limits: InputParserLimits) -> Result<Self, KeyParseError> {
        let limits = limits.validate()?;
        Ok(Self {
            limits,
            session_generation: 0,
            route_generation: String::from("0"),
            state: InputParserState::Ground,
            sequence_started_at: None,
            sequence_bytes: 0,
            sequence_kind: None,
            string_bytes: Vec::new(),
            csi_parameters: Vec::new(),
            csi_intermediates: Vec::new(),
            x10_bytes: Vec::new(),
            mouse_encoding: MouseEncoding::Sgr,
            paste_bytes: Vec::new(),
            paste_candidate: Vec::new(),
            utf8_bytes: Vec::new(),
            utf8_expected: 0,
            text: String::new(),
            text_bytes: 0,
            composition_active: false,
            last_timestamp: 0,
            quarantined_bytes: 0,
            timeout_recovery: None,
            paste_recovery: None,
        })
    }

    /// Return the active limits.
    #[must_use]
    pub const fn limits(&self) -> InputParserLimits {
        self.limits
    }

    /// Return the encoding and coordinate unit assigned to parsed mouse
    /// reports.
    #[must_use]
    pub const fn mouse_encoding(&self) -> MouseEncoding {
        self.mouse_encoding
    }

    /// Assign the acknowledged terminal mouse encoding for subsequent SGR
    /// reports. Pixel units are never inferred from coordinates alone.
    pub fn set_mouse_encoding(&mut self, encoding: MouseEncoding) {
        self.mouse_encoding = encoding;
    }

    /// Return the parser's current mouse coordinate unit.
    #[must_use]
    pub const fn mouse_coordinate_unit(&self) -> crate::MouseCoordinateUnit {
        match self.mouse_encoding {
            MouseEncoding::X10 | MouseEncoding::Sgr => crate::MouseCoordinateUnit::Cell,
            MouseEncoding::SgrPixels => crate::MouseCoordinateUnit::Pixel,
            MouseEncoding::Unknown => crate::MouseCoordinateUnit::Unknown,
        }
    }

    /// Return the active route generation.
    #[must_use]
    pub fn route_generation(&self) -> &str {
        &self.route_generation
    }

    /// Return the session generation attached to emitted records.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the current parser state.
    #[must_use]
    pub const fn state(&self) -> InputParserState {
        self.state
    }

    /// Return bytes quarantined after malformed or timed-out input.
    #[must_use]
    pub const fn quarantined_bytes(&self) -> usize {
        self.quarantined_bytes
    }

    /// Return bytes retained for an incomplete record.
    #[must_use]
    pub fn pending_len(&self) -> usize {
        self.sequence_bytes.max(self.utf8_bytes.len())
    }

    /// Return the timeout deadline for the current split record, if any.
    #[must_use]
    pub fn pending_deadline_at_ms(&self) -> Option<u64> {
        self.sequence_started_at
            .map(|started| started.saturating_add(self.limits.sequence_timeout_ms))
    }

    /// Return the parser timestamp after the last admitted operation.
    #[must_use]
    pub const fn last_timestamp(&self) -> u64 {
        self.last_timestamp
    }

    /// Return whether no split record is waiting for more bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.state == InputParserState::Ground && self.utf8_bytes.is_empty() && self.text.is_empty()
    }

    /// Discard a partial record after cancellation.
    pub fn clear(&mut self) {
        self.abort_pending_with_recovery(self.last_timestamp);
        self.timeout_recovery = None;
        self.text.clear();
        self.text_bytes = 0;
    }

    /// Feed bytes at a monotonic timestamp and return semantic records.
    ///
    /// Timestamp failures are represented as typed error events. No malformed
    /// terminal bytes are silently discarded.
    pub fn feed(&mut self, bytes: &[u8], at_ms: u64) -> InputFeedResult {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return InputFeedResult { events, accepted_bytes: 0, remainder: bytes.to_vec() };
        }
        self.last_timestamp = at_ms;
        self.check_timeout(at_ms, &mut events);
        let admitted = bytes.len().min(self.limits.max_input_bytes);
        let mut offset = 0;
        while offset < admitted {
            if events.len() + 1 >= self.limits.max_events_per_feed {
                break;
            }
            let keep_going = self.process_byte(bytes[offset], at_ms, &mut events);
            offset += 1;
            if !keep_going {
                break;
            }
        }
        self.flush_text(&mut events);
        if bytes.len() > admitted || offset < admitted {
            self.emit_error(
                &mut events,
                InputErrorCode::LimitExceeded,
                InputErrorClass::ResourceLimit,
                "bounded input chunk",
                "input or event budget exhausted",
                "feed the returned remainder after this bounded chunk",
            );
        }
        InputFeedResult { events, accepted_bytes: offset, remainder: bytes[offset..].to_vec() }
    }

    /// Advance parser time without admitting bytes, emitting timeout records.
    pub fn advance(&mut self, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        self.check_timeout(at_ms, &mut events);
        events
    }

    /// Feed bytes while validating the producer's route generation. Stale
    /// tails are quarantined with bounded accounting and never reach the
    /// current parser state.
    pub fn feed_with_route(
        &mut self,
        bytes: &[u8],
        at_ms: u64,
        route_generation: &str,
    ) -> InputFeedResult {
        self.feed_with_generation(bytes, at_ms, self.session_generation, route_generation)
    }

    /// Feed bytes while validating the complete producer generation.
    pub fn feed_with_generation(
        &mut self,
        bytes: &[u8],
        at_ms: u64,
        session_generation: u64,
        route_generation: &str,
    ) -> InputFeedResult {
        if session_generation != self.session_generation
            || route_generation != self.route_generation
        {
            let mut events = Vec::new();
            self.consume_paste_recovery_bytes(bytes, at_ms, false);
            self.quarantined_bytes =
                self.quarantined_bytes.saturating_add(bytes.len().min(self.limits.max_input_bytes));
            self.emit_error(
                &mut events,
                InputErrorCode::RouteTailQuarantined,
                InputErrorClass::StaleGeneration,
                "current route generation",
                "stale route tail",
                "drop bytes from the previous route and feed them after relabeling",
            );
            return InputFeedResult { events, accepted_bytes: 0, remainder: Vec::new() };
        }
        self.feed(bytes, at_ms)
    }

    /// Compatibility wrapper returning only ordinary key records. Rich
    /// terminal records should use [`Self::feed`] instead.
    ///
    /// # Errors
    ///
    /// Returns an error when bytes exceed the compatibility buffer, are
    /// malformed UTF-8, or encode a rich record that cannot be represented as
    /// a plain key.
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Key>, KeyParseError> {
        if self.pending_len().saturating_add(bytes.len()) > MAX_INPUT_BUFFER_BYTES {
            self.clear();
            return Err(KeyParseError::TooLong);
        }
        let result = self.feed(bytes, self.last_timestamp);
        let mut keys = Vec::new();
        for record in result.events {
            match record.event {
                InputEvent::Key(event) => keys.push(event.key),
                InputEvent::Text(text) => keys.extend(text.chars().map(Key::Character)),
                InputEvent::Error(error) => {
                    self.clear();
                    return Err(match error.code {
                        InputErrorCode::MalformedUtf8 => KeyParseError::InvalidUtf8,
                        InputErrorCode::LimitExceeded => KeyParseError::TooLong,
                        _ => KeyParseError::UnsupportedSequence,
                    });
                }
                _ => {
                    self.clear();
                    return Err(KeyParseError::UnsupportedSequence);
                }
            }
        }
        if !result.remainder.is_empty() {
            return Err(KeyParseError::TooLong);
        }
        Ok(keys)
    }

    /// Change route generation, cancelling incomplete controls and active IME.
    pub fn begin_route(&mut self, route_generation: &str, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        if route_generation.is_empty() || route_generation.len() > 64 {
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "bounded non-empty route generation",
                "invalid route generation",
                "provide a bounded route generation",
            );
            return events;
        }
        self.flush_text(&mut events);
        self.abort_pending_with_recovery(at_ms);
        self.timeout_recovery = None;
        self.emit_composition_cancel(&mut events);
        self.session_generation = self.session_generation.saturating_add(1);
        route_generation.clone_into(&mut self.route_generation);
        self.mouse_encoding = MouseEncoding::Sgr;
        events
    }

    /// Admit a native viewport resize event.
    ///
    /// The resize record keeps the generation that observed the event; the
    /// parser advances before accepting any following terminal replies.
    pub fn resize(&mut self, columns: u16, rows: u16, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
        } else if columns == 0 || rows == 0 {
            self.last_timestamp = at_ms;
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "positive terminal dimensions",
                "invalid resize",
                "provide positive terminal dimensions",
            );
        } else {
            self.last_timestamp = at_ms;
            self.flush_text(&mut events);
            self.abort_pending_with_recovery(at_ms);
            self.emit(&mut events, InputEvent::Resize(TerminalSize::new(columns, rows)));
            // Keep the resize record's provenance, then fence replies emitted
            // after the viewport changes under the next generation.
            self.session_generation = self.session_generation.saturating_add(1);
            self.mouse_encoding = MouseEncoding::Sgr;
        }
        events
    }

    /// Admit one normalized process signal.
    pub fn signal(&mut self, signal: TerminalSignal, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        self.flush_text(&mut events);
        self.abort_pending_with_recovery(at_ms);
        if signal == TerminalSignal::Suspend {
            self.emit_composition_cancel(&mut events);
        }
        self.emit(&mut events, InputEvent::Signal(signal));
        events
    }

    /// Admit one native IME composition phase without fabricating keyboard bytes.
    pub fn composition(
        &mut self,
        phase: CompositionPhase,
        preedit: &str,
        cursor: usize,
        at_ms: u64,
    ) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        if !valid_utf16_offset(preedit, cursor) {
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "UTF-8 composition cursor boundary",
                "invalid composition cursor",
                "provide a bounded cursor on a character boundary",
            );
            return events;
        }
        if preedit.len() > self.limits.max_text_bytes {
            self.emit_error(
                &mut events,
                InputErrorCode::LimitExceeded,
                InputErrorClass::ResourceLimit,
                "bounded composition text",
                "composition text exceeds max_text_bytes",
                "split the composition commit into bounded input chunks",
            );
            return events;
        }
        if phase == CompositionPhase::Start && self.composition_active {
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "no active native composition",
                "active native composition",
                "end or cancel the active composition before starting another",
            );
            return events;
        }
        self.flush_text(&mut events);
        self.abort_pending_with_recovery(at_ms);
        self.timeout_recovery = None;
        self.emit(
            &mut events,
            InputEvent::Composition { phase, preedit: preedit.to_owned(), cursor },
        );
        self.composition_active =
            !matches!(phase, CompositionPhase::End | CompositionPhase::Cancel);
        events
    }

    /// Finish a stream, reporting and clearing any incomplete sequence.
    pub fn eof(&mut self, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        if self.has_pending() {
            self.emit_error(
                &mut events,
                InputErrorCode::Truncated,
                InputErrorClass::InvalidInput,
                "complete control sequence",
                "end of input",
                "discard the incomplete sequence and send a complete input frame",
            );
            self.abort_pending();
        }
        self.flush_text(&mut events);
        self.emit_composition_cancel(&mut events);
        self.emit(&mut events, InputEvent::Eof);
        events
    }

    /// Reset parser state and quarantine accounting.
    pub fn reset(&mut self) {
        self.abort_pending_with_recovery(self.last_timestamp);
        self.text.clear();
        self.text_bytes = 0;
        self.quarantined_bytes = 0;
        self.timeout_recovery = None;
        self.composition_active = false;
        self.mouse_encoding = MouseEncoding::Sgr;
    }

    fn process_byte(
        &mut self,
        byte: u8,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if self.consume_paste_recovery_byte(byte, timestamp, true) {
            return true;
        }
        if self.consume_timeout_recovery(byte) {
            return true;
        }
        if self.state == InputParserState::Paste {
            return self.process_paste_byte(byte, events);
        }
        if self.state == InputParserState::PasteDiscard {
            return self.process_paste_discard_byte(byte);
        }
        if self.state == InputParserState::X10Mouse {
            return self.process_x10_byte(byte, events);
        }
        if self.state == InputParserState::Discard || self.state == InputParserState::DiscardEscape
        {
            return self.process_discard_byte(byte);
        }
        if !self.utf8_bytes.is_empty() {
            if is_utf8_continuation(byte) {
                self.utf8_bytes.push(byte);
                if self.utf8_bytes.len() == self.utf8_expected {
                    self.finish_utf8(events);
                }
                return true;
            }
            self.emit_error(
                events,
                InputErrorCode::MalformedUtf8,
                InputErrorClass::InvalidInput,
                "UTF-8 continuation byte",
                "non-continuation byte",
                "replace or remove the malformed UTF-8 byte",
            );
            self.utf8_bytes.clear();
            self.utf8_expected = 0;
            self.sequence_started_at = None;
        }
        match self.state {
            InputParserState::Ground => self.process_ground(byte, timestamp, events),
            InputParserState::Escape => self.process_escape(byte, timestamp, events),
            InputParserState::Csi => self.process_csi(byte, events),
            InputParserState::Ss3 => self.process_ss3(byte, events),
            InputParserState::Osc | InputParserState::Dcs | InputParserState::Apc => {
                self.process_string(byte, events)
            }
            InputParserState::StringEscape => self.process_string_escape(byte, events),
            _ => true,
        }
    }

    fn process_ground(
        &mut self,
        byte: u8,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if byte == 0x1b {
            self.flush_text(events);
            self.start_sequence(InputParserState::Escape, timestamp);
            return true;
        }
        match byte {
            0x9b => {
                self.flush_text(events);
                self.start_sequence(InputParserState::Csi, timestamp);
                return true;
            }
            0x9d | 0x90 | 0x9f => {
                self.flush_text(events);
                let (state, kind) = match byte {
                    0x9d => (InputParserState::Osc, InputStringKind::Osc),
                    0x90 => (InputParserState::Dcs, InputStringKind::Dcs),
                    _ => (InputParserState::Apc, InputStringKind::Apc),
                };
                self.start_string(state, kind, timestamp);
                return true;
            }
            0x9c => {
                self.emit_error(
                    events,
                    InputErrorCode::MalformedControl,
                    InputErrorClass::InvalidInput,
                    "string terminator inside a string",
                    "unexpected string terminator",
                    "discard the unexpected terminator",
                );
                return true;
            }
            _ => {}
        }
        if (0xc2..=0xf4).contains(&byte) {
            self.utf8_bytes.push(byte);
            self.utf8_expected = utf8_expected_length(byte);
            self.sequence_started_at = Some(timestamp);
            return true;
        }
        if byte >= 0x80 {
            self.emit_error(
                events,
                InputErrorCode::MalformedUtf8,
                InputErrorClass::InvalidInput,
                "UTF-8 leading byte",
                "malformed UTF-8",
                "replace or remove the malformed UTF-8 byte",
            );
            return true;
        }
        if (0x20..=0x7e).contains(&byte) {
            self.append_text(char::from(byte), events);
            return true;
        }
        match byte {
            0x00 => self.emit_control(events, InputControlKind::C0, "nul", true),
            0x03 => self.emit_key(events, KeyEvent::plain(Key::Control('c'))),
            0x08 | 0x7f => self.emit_key(events, KeyEvent::plain(Key::Backspace)),
            0x09 => self.emit_key(events, KeyEvent::plain(Key::Tab)),
            0x0a | 0x0d => self.emit_key(events, KeyEvent::plain(Key::Enter)),
            0x01..=0x1a => self.emit_key(events, Self::control_key(byte)),
            _ => self.emit_control(
                events,
                InputControlKind::C0,
                format!("control-{byte:02x}"),
                false,
            ),
        }
        true
    }

    fn control_key(byte: u8) -> KeyEvent {
        let key = char::from_u32(u32::from(0x60_u8.saturating_add(byte))).unwrap_or('?');
        KeyEvent {
            key: Key::Control(key),
            modifiers: Modifiers::new(Modifiers::CONTROL).unwrap_or_else(|_| Modifiers::empty()),
            protocol: KeyboardProtocol::Classic,
            phase: KeyPhase::Press,
            shifted_key: None,
            base_layout_key: None,
            text: None,
        }
    }

    fn process_escape(
        &mut self,
        byte: u8,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        match byte {
            b'[' => {
                self.start_sequence(InputParserState::Csi, timestamp);
                true
            }
            b']' => {
                self.start_string(InputParserState::Osc, InputStringKind::Osc, timestamp);
                true
            }
            b'P' => {
                self.start_string(InputParserState::Dcs, InputStringKind::Dcs, timestamp);
                true
            }
            b'_' => {
                self.start_string(InputParserState::Apc, InputStringKind::Apc, timestamp);
                true
            }
            b'O' => {
                self.state = InputParserState::Ss3;
                true
            }
            0x1b => {
                self.emit_key(events, KeyEvent::plain(Key::Escape));
                self.start_sequence(InputParserState::Escape, timestamp);
                true
            }
            0x20..=0x7e => {
                self.abort_pending();
                let modifiers =
                    Modifiers::new(Modifiers::ALT).unwrap_or_else(|_| Modifiers::empty());
                self.emit_key(
                    events,
                    KeyEvent {
                        key: Key::Character(char::from(byte)),
                        modifiers,
                        protocol: KeyboardProtocol::Classic,
                        phase: KeyPhase::Press,
                        shifted_key: None,
                        base_layout_key: None,
                        text: None,
                    },
                );
                true
            }
            _ => {
                self.emit_control(
                    events,
                    InputControlKind::C0,
                    format!("escape-{byte:02x}"),
                    false,
                );
                self.abort_pending();
                true
            }
        }
    }

    fn process_csi(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if (0x40..=0x7e).contains(&byte) {
            return self.finish_csi(char::from(byte), events);
        }
        if (0x30..=0x3f).contains(&byte) {
            self.csi_parameters.push(byte);
            if self.csi_parameters.len() <= self.limits.max_csi_bytes {
                return true;
            }
        } else if (0x20..=0x2f).contains(&byte) {
            self.csi_intermediates.push(byte);
            if self.csi_intermediates.len() <= self.limits.max_csi_bytes {
                return true;
            }
        } else {
            self.emit_error(
                events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "CSI parameter, intermediate, or final byte",
                "invalid CSI byte",
                "discard the malformed CSI sequence",
            );
            self.abort_pending();
            return true;
        }
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded CSI parameters",
            "CSI sequence exceeds its configured limit",
            "discard the oversized CSI sequence and retry with bounded input",
        );
        self.abort_pending();
        false
    }

    fn process_ss3(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if !(0x40..=0x7e).contains(&byte) {
            self.emit_error(
                events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "SS3 final byte",
                "invalid SS3 byte",
                "discard the malformed SS3 sequence",
            );
            self.abort_pending();
            return true;
        }
        let key = match byte {
            b'A' => Some(Key::Up),
            b'B' => Some(Key::Down),
            b'C' => Some(Key::Right),
            b'D' => Some(Key::Left),
            b'F' => Some(Key::End),
            b'H' => Some(Key::Home),
            b'P' => Some(Key::Function(1)),
            b'Q' => Some(Key::Function(2)),
            b'R' => Some(Key::Function(3)),
            b'S' => Some(Key::Function(4)),
            _ => None,
        };
        self.abort_pending();
        if let Some(key) = key {
            self.emit_key(events, KeyEvent::plain(key));
        } else {
            self.emit_control(events, InputControlKind::Ss3, char::from(byte).to_string(), false);
        }
        true
    }

    fn process_string(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if byte == 0x1b {
            self.state = InputParserState::StringEscape;
            return true;
        }
        if byte == 0x9c || (self.sequence_kind == Some(InputStringKind::Osc) && byte == 0x07) {
            self.finish_string(events);
            return true;
        }
        if !self.append_string_byte(byte) {
            self.emit_error(
                events,
                InputErrorCode::LimitExceeded,
                InputErrorClass::ResourceLimit,
                "bounded string payload",
                "string payload exceeds its configured limit",
                "discard the oversized control and retry with bounded data",
            );
            self.state = InputParserState::Discard;
        }
        true
    }

    fn process_string_escape(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if byte == b'\\' {
            self.finish_string(events);
            return true;
        }
        let kind = self.sequence_kind;
        self.state = match kind {
            Some(InputStringKind::Osc) => InputParserState::Osc,
            Some(InputStringKind::Dcs) => InputParserState::Dcs,
            Some(InputStringKind::Apc) => InputParserState::Apc,
            None => InputParserState::Ground,
        };
        if !self.append_string_byte(0x1b) || !self.append_string_byte(byte) {
            self.emit_error(
                events,
                InputErrorCode::LimitExceeded,
                InputErrorClass::ResourceLimit,
                "bounded string payload",
                "string payload exceeds its configured limit",
                "discard the oversized control and retry with bounded data",
            );
            self.state = InputParserState::Discard;
        }
        true
    }

    fn process_x10_byte(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if byte < 0x20 {
            self.emit_error(
                events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "X10 mouse payload bytes",
                "control byte",
                "discard the malformed X10 mouse report",
            );
            self.abort_pending();
            return true;
        }
        self.x10_bytes.push(byte);
        if self.x10_bytes.len() < 3 {
            return true;
        }
        let bytes = self.x10_bytes.clone();
        self.abort_pending();
        let code = bytes[0].saturating_sub(0x20);
        let column = bytes[1].saturating_sub(0x20);
        let row = bytes[2].saturating_sub(0x20);
        if column == 0 || row == 0 {
            self.emit_control(events, InputControlKind::Csi, "M", false);
            return true;
        }
        let action = if code & 64 != 0 {
            MouseAction::Wheel { delta: if code & 1 == 0 { -1 } else { 1 } }
        } else if code & 3 == 3 {
            MouseAction::Release
        } else if code & 32 != 0 {
            MouseAction::Motion
        } else {
            MouseAction::Press
        };
        self.emit_mouse(
            events,
            MouseEvent {
                button: if code & 64 != 0 {
                    MouseButton::None
                } else {
                    mouse_button(u32::from(code))
                },
                action,
                column: u16::from(column - 1),
                row: u16::from(row - 1),
                motion: code & 32 != 0,
                modifiers: mouse_modifiers(u32::from(code)),
                encoding: MouseEncoding::X10,
                coordinate_unit: MouseCoordinateUnit::Cell,
            },
        );
        true
    }

    fn process_paste_byte(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        self.paste_candidate.push(byte);
        if self.paste_candidate == PASTE_END_BYTES {
            let bytes = self.paste_bytes.clone();
            self.abort_pending();
            match String::from_utf8(bytes) {
                Ok(text) => self.emit(events, InputEvent::Paste(text)),
                Err(_) => self.emit_error(
                    events,
                    InputErrorCode::MalformedUtf8,
                    InputErrorClass::InvalidInput,
                    "well-formed UTF-8 paste payload",
                    "malformed UTF-8",
                    "replace or remove malformed paste bytes",
                ),
            }
            return true;
        }
        if is_prefix(&self.paste_candidate, PASTE_END_BYTES) {
            return true;
        }
        while !self.paste_candidate.is_empty() && !is_prefix(&self.paste_candidate, PASTE_END_BYTES)
        {
            let byte = self.paste_candidate.remove(0);
            if self.paste_bytes.len() >= self.limits.max_paste_bytes {
                self.emit_error(
                    events,
                    InputErrorCode::LimitExceeded,
                    InputErrorClass::ResourceLimit,
                    "bounded paste payload",
                    "paste exceeds max_paste_bytes",
                    "discard the paste and retry with a smaller payload",
                );
                self.state = InputParserState::PasteDiscard;
                self.paste_candidate.clear();
                return true;
            }
            self.paste_bytes.push(byte);
        }
        true
    }

    fn process_paste_discard_byte(&mut self, byte: u8) -> bool {
        self.paste_candidate.push(byte);
        if self.paste_candidate == PASTE_END_BYTES {
            self.abort_pending();
            return true;
        }
        while !self.paste_candidate.is_empty() && !is_prefix(&self.paste_candidate, PASTE_END_BYTES)
        {
            self.paste_candidate.remove(0);
        }
        true
    }

    fn process_discard_byte(&mut self, byte: u8) -> bool {
        if self.state == InputParserState::DiscardEscape {
            if byte == b'\\' {
                self.abort_pending();
            } else if byte != 0x1b {
                self.state = InputParserState::Discard;
            }
            return true;
        }
        if byte == 0x9c || (self.sequence_kind == Some(InputStringKind::Osc) && byte == 0x07) {
            self.abort_pending();
        } else if byte == 0x1b {
            self.state = InputParserState::DiscardEscape;
        }
        true
    }

    #[expect(
        clippy::too_many_lines,
        reason = "CSI dispatch keeps the preserved terminal grammar in one bounded decision point"
    )]
    fn finish_csi(&mut self, final_byte: char, events: &mut Vec<TerminalInputEvent>) -> bool {
        let raw = String::from_utf8_lossy(&self.csi_parameters).to_string();
        let parsed = parse_csi(&raw);
        let intermediates = !self.csi_intermediates.is_empty();
        // DECRQM replies use `$` as an intermediate and `y` as the final
        // byte. Keep this one report family typed so capability probes can
        // correlate it without treating arbitrary CSI intermediates as input.
        let synchronized_output_reply = matches!(
            parsed.as_ref(),
            Some(parsed)
                if final_byte == 'y'
                    && self.csi_intermediates.as_slice() == [b'$']
                    && parsed.private_marker == Some('?')
                    && parsed
                        .parameters
                        .first()
                        .is_some_and(|parameter| *parameter == Some(2026))
                    && parsed.subparameters.iter().all(|field| field.len() == 1)
        );
        self.abort_pending();
        if final_byte == 't' && !intermediates && (raw.starts_with("4;") || raw.starts_with("6;")) {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: String::from("t"),
                    payload: raw,
                },
            );
            return true;
        }
        let Some(parsed) = parsed else {
            self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
            return true;
        };
        if synchronized_output_reply {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: final_byte.to_string(),
                    payload: raw.chars().skip(1).collect(),
                },
            );
            return true;
        }
        if intermediates {
            self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
            return true;
        }
        if final_byte == 'I' && parsed.parameters.is_empty() {
            self.emit(events, InputEvent::Focus(true));
            return true;
        }
        if final_byte == 'O' && parsed.parameters.is_empty() {
            self.emit(events, InputEvent::Focus(false));
            return true;
        }
        if final_byte == 't'
            && parsed.private_marker.is_none()
            && parsed.parameters.len() == 3
            && parsed.parameters[0] == Some(8)
        {
            if let (Some(rows), Some(columns)) = (parsed.parameters[1], parsed.parameters[2]) {
                if let (Ok(columns), Ok(rows)) = (u16::try_from(columns), u16::try_from(rows)) {
                    if columns > 0 && rows > 0 {
                        self.emit(events, InputEvent::Resize(TerminalSize::new(columns, rows)));
                        return true;
                    }
                }
            }
        }
        if final_byte == 'M' || final_byte == 'm' {
            if parsed.parameters.is_empty() && parsed.private_marker.is_none() && final_byte == 'M'
            {
                self.start_sequence(InputParserState::X10Mouse, self.last_timestamp);
                return true;
            }
            if parsed.private_marker == Some('<')
                && parsed.subparameters.iter().all(|field| field.len() == 1)
            {
                if let Some(mouse) =
                    parse_sgr_mouse(&parsed.parameters, final_byte == 'm', self.mouse_encoding)
                {
                    self.emit_mouse(events, mouse);
                    return true;
                }
            }
        }
        if final_byte == '~' {
            if parsed.private_marker.is_none()
                && parsed.parameters.len() == 1
                && parsed.subparameters.iter().all(|field| field.len() == 1)
            {
                if parsed.parameters[0] == Some(200) {
                    self.start_sequence(InputParserState::Paste, self.last_timestamp);
                    self.paste_bytes.clear();
                    self.paste_candidate.clear();
                    self.sequence_bytes = 6;
                    return true;
                }
                if parsed.parameters[0] == Some(201) {
                    self.emit_control(events, InputControlKind::Csi, "201~", false);
                    return true;
                }
            }
            if parsed.private_marker.is_none()
                && parsed.parameters == [Some(57427)]
                && parsed.subparameters == [vec![Some(57427)]]
            {
                self.emit_key(events, KeyEvent::plain(Key::Named(String::from("kp-begin"))));
                return true;
            }
            if let Some(key) = modify_other_keys(&parsed) {
                self.emit_key(events, key);
                return true;
            }
            if let Some(number) = parsed.parameters.first().copied().flatten() {
                if let Some(key) = tilde_key(number) {
                    if let Some((modifiers, phase)) = csi_modifiers(&parsed) {
                        self.emit_key(
                            events,
                            KeyEvent {
                                key,
                                modifiers,
                                protocol: KeyboardProtocol::Classic,
                                phase,
                                shifted_key: None,
                                base_layout_key: None,
                                text: None,
                            },
                        );
                        return true;
                    }
                }
            }
        }
        if final_byte == 'E'
            && parsed.private_marker.is_none()
            && parsed.parameters == [Some(1)]
            && parsed.subparameters == [vec![Some(1)]]
        {
            self.emit_key(events, KeyEvent::plain(Key::Named(String::from("kp-begin"))));
            return true;
        }
        if final_byte == 'u' && parsed.private_marker.is_none() {
            if let Some(text) = kitty_text_only(&parsed) {
                self.emit(events, InputEvent::Text(text));
                return true;
            }
            if let Some(key) = kitty_key(&parsed) {
                self.emit_key(events, key);
                return true;
            }
        }
        // Kitty keyboard capability replies use the private `?` marker and
        // carry the active enhancement flags as a decimal payload. Keep the
        // marker out of the payload so the shared probe matcher can correlate
        // the reply without mistaking it for a key report.
        if final_byte == 'u' && parsed.private_marker == Some('?') {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: String::from("u"),
                    payload: raw.chars().skip(1).collect(),
                },
            );
            return true;
        }
        if let Some(key) = csi_key(final_byte) {
            if parsed.subparameters.first().is_none_or(|field| field.len() == 1)
                && parsed.subparameters.len() <= 2
            {
                // CSI 1;9A and its combinations mean Super in Kitty's
                // functional reports but Meta in legacy CSI. Without a
                // proven Kitty mode, reject the overlap rather than silently
                // downgrading Super to Meta.
                if has_ambiguous_kitty_super_modifier(&parsed) {
                    self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
                    return true;
                }
                if let Some((modifiers, phase)) = csi_modifiers(&parsed) {
                    let previous = key == Key::Tab
                        && (parsed.parameters.is_empty() || modifiers.contains(Modifiers::SHIFT));
                    let key = if previous { Key::Previous } else { key };
                    let modifiers = if previous { without_shift(modifiers) } else { modifiers };
                    self.emit_key(
                        events,
                        KeyEvent {
                            key,
                            modifiers,
                            protocol: KeyboardProtocol::Classic,
                            phase,
                            shifted_key: None,
                            base_layout_key: None,
                            text: None,
                        },
                    );
                    return true;
                }
            }
        }
        if matches!(final_byte, 'c' | 'n' | 'R')
            && parsed.subparameters.iter().all(|field| field.len() == 1)
        {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: final_byte.to_string(),
                    payload: parsed
                        .private_marker
                        .map_or(raw.clone(), |_| raw.chars().skip(1).collect()),
                },
            );
            return true;
        }
        self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
        true
    }

    fn finish_string(&mut self, events: &mut Vec<TerminalInputEvent>) {
        let kind = self.sequence_kind;
        let payload = safe_payload(&self.string_bytes);
        let (command, body) = payload.split_once(';').map_or((payload.as_str(), ""), |parts| parts);
        self.abort_pending();
        if let Some(kind) = kind {
            let kind = match kind {
                InputStringKind::Osc => InputReplyKind::Osc,
                InputStringKind::Dcs => InputReplyKind::Dcs,
                InputStringKind::Apc => InputReplyKind::Apc,
            };
            self.emit(
                events,
                InputEvent::Reply {
                    kind,
                    command: if command.is_empty() {
                        String::from("data")
                    } else {
                        command.to_owned()
                    },
                    payload: body.to_owned(),
                },
            );
        }
    }

    fn emit_mouse(&mut self, events: &mut Vec<TerminalInputEvent>, mouse: MouseEvent) {
        self.flush_text(events);
        self.emit(events, InputEvent::Mouse(mouse));
    }
    fn emit_key(&mut self, events: &mut Vec<TerminalInputEvent>, key: KeyEvent) {
        self.flush_text(events);
        self.emit(events, InputEvent::Key(key));
    }
    fn emit_control(
        &mut self,
        events: &mut Vec<TerminalInputEvent>,
        kind: InputControlKind,
        command: impl Into<String>,
        recognized: bool,
    ) {
        self.flush_text(events);
        self.emit(events, InputEvent::Control { kind, command: command.into(), recognized });
    }

    fn append_text(&mut self, character: char, events: &mut Vec<TerminalInputEvent>) {
        let bytes = character.len_utf8();
        if self.text_bytes + bytes > self.limits.max_text_bytes {
            self.flush_text(events);
        }
        self.text.push(character);
        self.text_bytes += bytes;
    }

    fn flush_text(&mut self, events: &mut Vec<TerminalInputEvent>) {
        if self.text.is_empty() {
            return;
        }
        let text = core::mem::take(&mut self.text);
        self.text_bytes = 0;
        self.emit(events, InputEvent::Text(text));
    }

    fn emit(&self, events: &mut Vec<TerminalInputEvent>, event: InputEvent) {
        if events.len() < self.limits.max_events_per_feed {
            events.push(TerminalInputEvent {
                session_generation: self.session_generation,
                route_generation: self.route_generation.clone(),
                event,
            });
        }
    }

    fn emit_error(
        &mut self,
        events: &mut Vec<TerminalInputEvent>,
        code: InputErrorCode,
        class: InputErrorClass,
        expected: impl Into<String>,
        received: impl Into<String>,
        remedy: impl Into<String>,
    ) {
        self.flush_text(events);
        self.emit(
            events,
            InputEvent::Error(InputParserError {
                code,
                class,
                expected: expected.into(),
                received: received.into(),
                remedy: remedy.into(),
            }),
        );
    }
    fn emit_composition_cancel(&mut self, events: &mut Vec<TerminalInputEvent>) {
        if self.composition_active {
            self.emit(
                events,
                InputEvent::Composition {
                    phase: CompositionPhase::Cancel,
                    preedit: String::new(),
                    cursor: 0,
                },
            );
            self.composition_active = false;
        }
    }

    fn start_sequence(&mut self, state: InputParserState, timestamp: u64) {
        self.state = state;
        self.sequence_started_at = Some(timestamp);
        self.sequence_bytes = 1;
        self.sequence_kind = None;
        self.string_bytes.clear();
        self.csi_parameters.clear();
        self.csi_intermediates.clear();
        self.x10_bytes.clear();
    }
    fn start_string(&mut self, state: InputParserState, kind: InputStringKind, timestamp: u64) {
        self.start_sequence(state, timestamp);
        self.sequence_kind = Some(kind);
    }

    fn record_sequence_byte(&mut self, events: &mut Vec<TerminalInputEvent>) -> bool {
        self.sequence_bytes = self.sequence_bytes.saturating_add(1);
        let limit = match self.state {
            InputParserState::Csi => self.limits.max_csi_bytes.min(self.limits.max_sequence_bytes),
            InputParserState::Osc => self.limits.max_osc_bytes.min(self.limits.max_sequence_bytes),
            InputParserState::Dcs => self.limits.max_dcs_bytes.min(self.limits.max_sequence_bytes),
            InputParserState::Apc => self.limits.max_apc_bytes.min(self.limits.max_sequence_bytes),
            _ => self.limits.max_sequence_bytes,
        };
        if self.sequence_bytes <= limit {
            return true;
        }
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded terminal sequence",
            "sequence exceeds its configured limit",
            "discard the oversized sequence and retry with bounded input",
        );
        self.abort_pending();
        false
    }

    fn append_string_byte(&mut self, byte: u8) -> bool {
        let limit = match self.sequence_kind {
            Some(InputStringKind::Osc) => self.limits.max_osc_bytes,
            Some(InputStringKind::Dcs) => self.limits.max_dcs_bytes,
            Some(InputStringKind::Apc) => self.limits.max_apc_bytes,
            None => 0,
        };
        if self.string_bytes.len() >= limit {
            return false;
        }
        self.string_bytes.push(byte);
        true
    }

    fn finish_utf8(&mut self, events: &mut Vec<TerminalInputEvent>) {
        let bytes = core::mem::take(&mut self.utf8_bytes);
        self.utf8_expected = 0;
        self.sequence_started_at = None;
        match String::from_utf8(bytes) {
            Ok(text) => text.chars().for_each(|character| self.append_text(character, events)),
            Err(_) => self.emit_error(
                events,
                InputErrorCode::MalformedUtf8,
                InputErrorClass::InvalidInput,
                "well-formed UTF-8",
                "malformed UTF-8",
                "replace or remove the malformed UTF-8 sequence",
            ),
        }
    }

    fn has_pending(&self) -> bool {
        self.state != InputParserState::Ground || !self.utf8_bytes.is_empty()
    }
    fn abort_pending(&mut self) {
        self.state = InputParserState::Ground;
        self.sequence_started_at = None;
        self.sequence_bytes = 0;
        self.sequence_kind = None;
        self.string_bytes.clear();
        self.csi_parameters.clear();
        self.csi_intermediates.clear();
        self.x10_bytes.clear();
        self.paste_bytes.clear();
        self.paste_candidate.clear();
        self.utf8_bytes.clear();
        self.utf8_expected = 0;
    }
    fn check_timeout(&mut self, timestamp: u64, events: &mut Vec<TerminalInputEvent>) {
        self.expire_paste_recovery(timestamp);
        let Some(started) = self.sequence_started_at else { return };
        if timestamp.saturating_sub(started) < self.limits.sequence_timeout_ms {
            return;
        }
        if self.state == InputParserState::Escape && self.sequence_bytes == 1 {
            self.abort_pending();
            self.emit_key(events, KeyEvent::plain(Key::Escape));
            return;
        }
        let timed_out_state = self.state;
        let x10_candidate = timed_out_state == InputParserState::Csi
            && self.csi_parameters.is_empty()
            && self.csi_intermediates.is_empty();
        self.emit_error(
            events,
            InputErrorCode::SequenceTimeout,
            InputErrorClass::ResourceLimit,
            "complete terminal sequence before timeout",
            format!("{:?}", self.state),
            "discard the stale sequence and retry the input",
        );
        let paste = matches!(self.state, InputParserState::Paste | InputParserState::PasteDiscard);
        self.abort_pending();
        if paste {
            self.paste_recovery = Some(PasteRecovery {
                remaining_bytes: self.limits.max_paste_bytes.saturating_add(PASTE_END_BYTES.len()),
                candidate: Vec::new(),
                expires_at: timestamp.saturating_add(self.limits.sequence_timeout_ms),
            });
        }
        if timed_out_state == InputParserState::Csi {
            self.timeout_recovery = Some(TimeoutRecovery {
                remaining_bytes: self.limits.max_sequence_bytes.min(self.limits.max_csi_bytes),
                x10_candidate,
                x10_remaining_bytes: 0,
            });
        }
    }

    fn consume_timeout_recovery(&mut self, byte: u8) -> bool {
        let Some(mut recovery) = self.timeout_recovery else { return false };
        if recovery.x10_remaining_bytes > 0 {
            if byte < 0x20 {
                self.timeout_recovery = None;
                return false;
            }
            recovery.x10_remaining_bytes -= 1;
            recovery.remaining_bytes = recovery.remaining_bytes.saturating_sub(1);
            self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
            self.timeout_recovery = (recovery.x10_remaining_bytes > 0
                && recovery.remaining_bytes > 0)
                .then_some(recovery);
            return true;
        }
        if !(0x20..=0x7e).contains(&byte) {
            self.timeout_recovery = None;
            return false;
        }
        if recovery.x10_candidate {
            if byte != b'M' || recovery.remaining_bytes == 0 {
                self.timeout_recovery = None;
                return false;
            }
            recovery.remaining_bytes -= 1;
            self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
            recovery.x10_candidate = false;
            recovery.x10_remaining_bytes = recovery.remaining_bytes.min(3);
            self.timeout_recovery = (recovery.x10_remaining_bytes > 0).then_some(recovery);
            return true;
        }
        recovery.remaining_bytes = recovery.remaining_bytes.saturating_sub(1);
        self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
        self.timeout_recovery = (byte < 0x40 && recovery.remaining_bytes > 0).then_some(recovery);
        true
    }

    fn abort_pending_with_recovery(&mut self, at_ms: u64) {
        let paste = matches!(self.state, InputParserState::Paste | InputParserState::PasteDiscard);
        self.abort_pending();
        if paste {
            self.paste_recovery = Some(PasteRecovery {
                remaining_bytes: self.limits.max_paste_bytes.saturating_add(PASTE_END_BYTES.len()),
                candidate: Vec::new(),
                expires_at: at_ms.saturating_add(self.limits.sequence_timeout_ms),
            });
        }
    }

    fn expire_paste_recovery(&mut self, timestamp: u64) {
        if self.paste_recovery.as_ref().is_some_and(|recovery| timestamp >= recovery.expires_at) {
            self.paste_recovery = None;
        }
    }

    fn consume_paste_recovery_byte(&mut self, byte: u8, timestamp: u64, account: bool) -> bool {
        self.expire_paste_recovery(timestamp);
        if self.paste_recovery.is_none() {
            return false;
        }
        if account {
            self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
        }
        let Some(recovery) = self.paste_recovery.as_mut() else { return false };
        recovery.remaining_bytes = recovery.remaining_bytes.saturating_sub(1);
        recovery.candidate.push(byte);
        if recovery.candidate == PASTE_END_BYTES {
            self.paste_recovery = None;
            return true;
        }
        while !recovery.candidate.is_empty() && !is_prefix(&recovery.candidate, PASTE_END_BYTES) {
            recovery.candidate.remove(0);
        }
        if recovery.remaining_bytes == 0 {
            self.paste_recovery = None;
        }
        true
    }

    fn consume_paste_recovery_bytes(&mut self, bytes: &[u8], timestamp: u64, account: bool) {
        for byte in bytes.iter().take(self.limits.max_input_bytes) {
            if !self.consume_paste_recovery_byte(*byte, timestamp, account) {
                break;
            }
        }
    }
}

fn utf8_expected_length(byte: u8) -> usize {
    if (0xc2..=0xdf).contains(&byte) {
        2
    } else if (0xe0..=0xef).contains(&byte) {
        3
    } else if (0xf0..=0xf4).contains(&byte) {
        4
    } else {
        0
    }
}
fn is_utf8_continuation(byte: u8) -> bool {
    (0x80..=0xbf).contains(&byte)
}
fn is_prefix(candidate: &[u8], pattern: &[u8]) -> bool {
    candidate.len() <= pattern.len()
        && candidate.iter().zip(pattern).all(|(left, right)| left == right)
}

fn valid_utf16_offset(text: &str, offset: usize) -> bool {
    if offset == 0 {
        return true;
    }
    let mut utf16 = 0;
    for character in text.chars() {
        utf16 += character.len_utf16();
        if utf16 == offset {
            return true;
        }
        if utf16 > offset {
            return false;
        }
    }
    utf16 == offset
}

fn safe_payload(bytes: &[u8]) -> String {
    let mut output = String::new();
    for byte in bytes {
        if (0x20..=0x7e).contains(byte) && *byte != 0x1b {
            output.push(char::from(*byte));
        } else if *byte == 0x09 {
            output.push_str("\\t");
        } else {
            output.push_str(&format!("\\x{byte:02x}"));
        }
    }
    output
}

#[derive(Clone, Debug)]
struct ParsedCsi {
    private_marker: Option<char>,
    parameters: Vec<Option<u32>>,
    subparameters: Vec<Vec<Option<u32>>>,
}

fn parse_csi(value: &str) -> Option<ParsedCsi> {
    let mut chars = value.chars();
    let first = chars.next();
    let private_marker = first.filter(|character| matches!(character, '?' | '>' | '<' | '='));
    let parameters =
        if private_marker.is_some() { chars.collect::<String>() } else { value.to_owned() };
    if parameters.is_empty() {
        return Some(ParsedCsi {
            private_marker,
            parameters: Vec::new(),
            subparameters: Vec::new(),
        });
    }
    let mut subparameters = Vec::new();
    for parameter in parameters.split(';') {
        let mut fields = Vec::new();
        for field in parameter.split(':') {
            if field.is_empty() {
                fields.push(None);
            } else {
                fields.push(Some(field.parse::<u32>().ok()?));
            }
        }
        subparameters.push(fields);
    }
    let parameters = subparameters.iter().map(|field| field.first().copied().flatten()).collect();
    Some(ParsedCsi { private_marker, parameters, subparameters })
}

fn csi_key(final_byte: char) -> Option<Key> {
    match final_byte {
        'A' => Some(Key::Up),
        'B' => Some(Key::Down),
        'C' => Some(Key::Right),
        'D' => Some(Key::Left),
        'H' => Some(Key::Home),
        'F' => Some(Key::End),
        'Z' => Some(Key::Tab),
        _ => None,
    }
}

fn csi_modifiers(parsed: &ParsedCsi) -> Option<(Modifiers, KeyPhase)> {
    let Some(field) = parsed.subparameters.get(1) else {
        return Some((Modifiers::empty(), KeyPhase::Press));
    };
    if field.len() > 2 {
        return None;
    }
    if field.first().is_some_and(Option::is_none) {
        return (field.len() == 1).then_some((Modifiers::empty(), KeyPhase::Press));
    }
    let code = field.first().copied().flatten().unwrap_or(1);
    let event_code = field.get(1).copied().flatten().unwrap_or(1);
    if !(1..=256).contains(&code) || !(1..=3).contains(&event_code) {
        return None;
    }
    let modifier_bits = code.saturating_sub(1);
    // Legacy CSI/SS3 modifiers use the xterm four-bit shape. Kitty's
    // CSI-u reports use a different mask and are decoded separately below.
    if modifier_bits & !0x0f != 0 {
        return None;
    }
    let modifiers = Modifiers::new(u16::try_from(modifier_bits).ok()?).ok()?;
    let phase = match event_code {
        2 => KeyPhase::Repeat,
        3 => KeyPhase::Release,
        _ => KeyPhase::Press,
    };
    Some((modifiers, phase))
}

fn has_ambiguous_kitty_super_modifier(parsed: &ParsedCsi) -> bool {
    let Some(field) = parsed.subparameters.get(1) else { return false };
    let Some(Some(code)) = field.first().copied() else { return false };
    (1..=256).contains(&code) && code.saturating_sub(1) & 0b1000 != 0
}

fn kitty_modifiers(parsed: &ParsedCsi) -> Option<(Modifiers, KeyPhase)> {
    let Some(field) = parsed.subparameters.get(1) else {
        return Some((Modifiers::empty(), KeyPhase::Press));
    };
    if field.len() > 2 {
        return None;
    }
    if field.len() == 2 && field.iter().any(Option::is_none) {
        return None;
    }
    let code = field.first().copied().flatten().unwrap_or(1);
    let event_code = field.get(1).copied().flatten().unwrap_or(1);
    if !(1..=256).contains(&code) || !(1..=3).contains(&event_code) {
        return None;
    }
    let kitty_bits = code.saturating_sub(1);
    // Bits 6 and 7 are caps-lock and num-lock, which are not represented by
    // the public modifier set yet. Reject them instead of silently dropping
    // lock-state information. Super, hyper, and meta are bits 3, 4, and 5.
    if kitty_bits & (64 | 128) != 0 {
        return None;
    }
    let mut bits = u16::try_from(kitty_bits & 0b111).ok()?;
    if kitty_bits & 0b1000 != 0 {
        bits |= Modifiers::SUPER;
    }
    if kitty_bits & 0b1_0000 != 0 {
        bits |= Modifiers::HYPER;
    }
    if kitty_bits & 0b10_0000 != 0 {
        bits |= Modifiers::META;
    }
    let modifiers = Modifiers::new(bits).ok()?;
    let phase = match event_code {
        2 => KeyPhase::Repeat,
        3 => KeyPhase::Release,
        _ => KeyPhase::Press,
    };
    Some((modifiers, phase))
}

fn without_shift(modifiers: Modifiers) -> Modifiers {
    Modifiers::new(modifiers.bits() & !Modifiers::SHIFT).unwrap_or_else(|_| Modifiers::empty())
}

fn modify_other_keys(parsed: &ParsedCsi) -> Option<KeyEvent> {
    if parsed.parameters.len() != 3 || parsed.parameters.first().copied().flatten() != Some(27) {
        return None;
    }
    let key = key_from_codepoint(parsed.parameters[2]?)?;
    let (modifiers, phase) = csi_modifiers(parsed)?;
    Some(KeyEvent {
        key,
        modifiers,
        protocol: KeyboardProtocol::Classic,
        phase,
        shifted_key: None,
        base_layout_key: None,
        text: None,
    })
}

fn kitty_key(parsed: &ParsedCsi) -> Option<KeyEvent> {
    if parsed.subparameters.is_empty() || parsed.subparameters.len() > 3 {
        return None;
    }
    let key_fields = parsed.subparameters.first()?;
    if key_fields.is_empty() || key_fields.len() > 3 {
        return None;
    }
    if key_fields.len() > 1 && key_fields.last().copied().flatten().is_none() {
        return None;
    }
    let key = key_from_codepoint(key_fields.first().copied().flatten()?)?;
    let (modifiers, phase) = if parsed.subparameters.len() > 1 {
        kitty_modifiers(parsed)?
    } else {
        (Modifiers::empty(), KeyPhase::Press)
    };
    for alternate in key_fields.iter().skip(1).flatten() {
        char_from_codepoint(*alternate)?;
    }
    let shifted_key = match key_fields.get(1).copied().flatten() {
        Some(value) => Some(char_from_codepoint(value)?),
        None => None,
    };
    if shifted_key.is_some() && !modifiers.contains(Modifiers::SHIFT) {
        return None;
    }
    let base_layout_key = match key_fields.get(2).copied().flatten() {
        Some(value) => Some(char_from_codepoint(value)?),
        None => None,
    };
    let text = match parsed.subparameters.get(2) {
        None => None,
        Some(field) if field.len() == 1 && field[0].is_none() => Some(String::new()),
        Some(field) if field.is_empty() || field.iter().any(Option::is_none) => return None,
        Some(field) => {
            field.iter().copied().flatten().map(kitty_text_char).collect::<Option<String>>()
        }
    };
    Some(KeyEvent {
        key,
        modifiers,
        protocol: KeyboardProtocol::Kitty,
        phase,
        shifted_key,
        base_layout_key,
        text,
    })
}

fn kitty_text_only(parsed: &ParsedCsi) -> Option<String> {
    if parsed.subparameters.len() != 3
        || parsed.subparameters[0] != [Some(0)]
        || parsed.subparameters[1] != [None]
    {
        return None;
    }
    let text = parsed.subparameters[2]
        .iter()
        .copied()
        .map(|code| kitty_text_char(code?))
        .collect::<Option<String>>()?;
    (!text.is_empty()).then_some(text)
}

fn key_from_codepoint(code: u32) -> Option<Key> {
    match code {
        8 | 127 => Some(Key::Backspace),
        9 => Some(Key::Tab),
        13 => Some(Key::Enter),
        27 => Some(Key::Escape),
        57358 => Some(Key::Named(String::from("caps-lock"))),
        57359 => Some(Key::Named(String::from("scroll-lock"))),
        57360 => Some(Key::Named(String::from("num-lock"))),
        57361 => Some(Key::Named(String::from("print-screen"))),
        57362 => Some(Key::Named(String::from("pause"))),
        57363 => Some(Key::Named(String::from("menu"))),
        57376..=57398 => Some(Key::Function(u8::try_from(code - 57376 + 13).ok()?)),
        57399..=57427 => {
            const KEYPAD_KEYS: [&str; 29] = [
                "kp-0",
                "kp-1",
                "kp-2",
                "kp-3",
                "kp-4",
                "kp-5",
                "kp-6",
                "kp-7",
                "kp-8",
                "kp-9",
                "kp-decimal",
                "kp-divide",
                "kp-multiply",
                "kp-subtract",
                "kp-add",
                "kp-enter",
                "kp-equal",
                "kp-separator",
                "kp-left",
                "kp-right",
                "kp-up",
                "kp-down",
                "kp-pageup",
                "kp-pagedown",
                "kp-home",
                "kp-end",
                "kp-insert",
                "kp-delete",
                "kp-begin",
            ];
            let index = usize::try_from(code - 57399).ok()?;
            Some(Key::Named(String::from(KEYPAD_KEYS[index])))
        }
        57428..=57440 => {
            const MEDIA_KEYS: [&str; 13] = [
                "media-play",
                "media-pause",
                "media-play-pause",
                "media-reverse",
                "media-stop",
                "media-fast-forward",
                "media-rewind",
                "media-next",
                "media-previous",
                "media-record",
                "volume-down",
                "volume-up",
                "mute",
            ];
            let index = usize::try_from(code - 57428).ok()?;
            Some(Key::Named(String::from(MEDIA_KEYS[index])))
        }
        _ if (0x20..=0x10_ffff).contains(&code)
            && !(0xd800..=0xdfff).contains(&code)
            && !is_private_use_scalar(code) =>
        {
            char::from_u32(code).map(Key::Character)
        }
        _ => None,
    }
}

fn char_from_codepoint(code: u32) -> Option<char> {
    if !(0x20..=0x10_ffff).contains(&code)
        || (0xd800..=0xdfff).contains(&code)
        || code == 0x7f
        || (0x80..=0x9f).contains(&code)
        || is_private_use_scalar(code)
    {
        None
    } else {
        char::from_u32(code)
    }
}

fn is_private_use_scalar(code: u32) -> bool {
    (0xe000..=0xf8ff).contains(&code)
        || (0xf0000..=0xffffd).contains(&code)
        || (0x100000..=0x10fffd).contains(&code)
}

fn text_char_from_codepoint(code: u32) -> Option<char> {
    if !(0x20..=0x10_ffff).contains(&code)
        || (0xd800..=0xdfff).contains(&code)
        || code == 0x7f
        || (0x80..=0x9f).contains(&code)
    {
        None
    } else {
        char::from_u32(code)
    }
}

fn kitty_text_char(code: u32) -> Option<char> {
    if code == 0x09 { Some('\t') } else { text_char_from_codepoint(code) }
}
fn tilde_key(value: u32) -> Option<Key> {
    match value {
        1 | 7 => Some(Key::Home),
        2 => Some(Key::Insert),
        3 => Some(Key::Delete),
        4 | 8 => Some(Key::End),
        5 => Some(Key::PageUp),
        6 => Some(Key::PageDown),
        11..=15 => Some(Key::Function(u8::try_from(value - 10).ok()?)),
        17..=21 => Some(Key::Function(u8::try_from(value - 11).ok()?)),
        23 | 24 => Some(Key::Function(u8::try_from(value - 12).ok()?)),
        _ => None,
    }
}

fn parse_sgr_mouse(
    parameters: &[Option<u32>],
    release: bool,
    encoding: MouseEncoding,
) -> Option<MouseEvent> {
    if parameters.len() != 3 {
        return None;
    }
    let code = parameters[0]?;
    let column = u16::try_from(parameters[1]?.checked_sub(1)?).ok()?;
    let row = u16::try_from(parameters[2]?.checked_sub(1)?).ok()?;
    let action = if code & 64 != 0 {
        MouseAction::Wheel { delta: if code & 1 == 0 { -1 } else { 1 } }
    } else if release || code & 3 == 3 {
        MouseAction::Release
    } else if code & 32 != 0 {
        MouseAction::Motion
    } else {
        MouseAction::Press
    };
    Some(MouseEvent {
        button: if code & 64 != 0 { MouseButton::None } else { mouse_button(code) },
        action,
        column,
        row,
        motion: code & 32 != 0,
        modifiers: mouse_modifiers(code),
        encoding,
        coordinate_unit: if encoding.is_pixel() {
            MouseCoordinateUnit::Pixel
        } else if encoding.is_cell() {
            MouseCoordinateUnit::Cell
        } else {
            MouseCoordinateUnit::Unknown
        },
    })
}
fn mouse_button(code: u32) -> MouseButton {
    match code & 3 {
        0 => MouseButton::Primary,
        1 => MouseButton::Middle,
        2 => MouseButton::Secondary,
        _ => MouseButton::None,
    }
}
fn mouse_modifiers(code: u32) -> Modifiers {
    let mut bits = 0;
    if code & 4 != 0 {
        bits |= Modifiers::SHIFT;
    }
    if code & 8 != 0 {
        bits |= Modifiers::ALT;
    }
    if code & 16 != 0 {
        bits |= Modifiers::CONTROL;
    }
    Modifiers::new(bits).unwrap_or_else(|_| Modifiers::empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_control_and_arrow_keys() {
        assert_eq!(parse_key(b"\x1b[A"), Ok(Key::Up));
        assert_eq!(parse_key(b"\x1bOB"), Ok(Key::Down));
        assert_eq!(parse_key(b"\r"), Ok(Key::Enter));
        assert_eq!(parse_key(b"\x03"), Ok(Key::Control('c')));
    }

    #[test]
    fn maps_kitty_keypad_codepoints_exactly() {
        let expected = [
            "kp-0",
            "kp-1",
            "kp-2",
            "kp-3",
            "kp-4",
            "kp-5",
            "kp-6",
            "kp-7",
            "kp-8",
            "kp-9",
            "kp-decimal",
            "kp-divide",
            "kp-multiply",
            "kp-subtract",
            "kp-add",
            "kp-enter",
            "kp-equal",
            "kp-separator",
            "kp-left",
            "kp-right",
            "kp-up",
            "kp-down",
            "kp-pageup",
            "kp-pagedown",
            "kp-home",
            "kp-end",
            "kp-insert",
            "kp-delete",
            "kp-begin",
        ];

        for (code, name) in (57399..=57427).zip(expected) {
            assert_eq!(key_from_codepoint(code), Some(Key::Named(String::from(name))));
        }
    }

    #[test]
    fn parses_kitty_keypad_begin_classic_routes() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[1E\x1b[57427~", 1);

        assert!(matches!(
            result.events.as_slice(),
            [
                TerminalInputEvent {
                    event: InputEvent::Key(KeyEvent {
                        key: Key::Named(name),
                        protocol: KeyboardProtocol::Classic,
                        modifiers,
                        phase: KeyPhase::Press,
                        ..
                    }),
                    ..
                },
                TerminalInputEvent {
                    event: InputEvent::Key(KeyEvent {
                        key: Key::Named(second_name),
                        protocol: KeyboardProtocol::Classic,
                        modifiers: second_modifiers,
                        phase: KeyPhase::Press,
                        ..
                    }),
                    ..
                }
            ] if name == "kp-begin"
                && second_name == "kp-begin"
                && modifiers.bits() == 0
                && second_modifiers.bits() == 0
        ));
    }

    #[test]
    fn keypad_begin_classic_routes_require_exact_parameters() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[1;2E\x1b[57427;2~\x1b[?57427~", 1);

        assert!(result.events.iter().all(|event| matches!(
            event.event,
            InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
        )));
    }

    #[test]
    fn parses_one_unicode_character() {
        assert_eq!(parse_key("界".as_bytes()), Ok(Key::Character('界')));
        assert_eq!(parse_key("界a".as_bytes()), Err(KeyParseError::UnsupportedSequence));
    }

    #[test]
    fn rejects_unbounded_or_malformed_input() {
        assert_eq!(parse_key(&[]), Err(KeyParseError::Empty));
        assert_eq!(parse_key(&[0xff]), Err(KeyParseError::InvalidUtf8));
        assert_eq!(parse_key(&[b'x'; MAX_INPUT_BUFFER_BYTES + 1]), Err(KeyParseError::TooLong));
    }

    #[test]
    fn parser_can_start_at_a_shared_ownership_generation() {
        let parser = InputParser::with_generation(17, "direct").expect("generation");
        assert_eq!(parser.session_generation(), 17);
        assert_eq!(parser.route_generation(), "direct");
        assert_eq!(
            InputParser::with_generation(17, "").expect_err("empty route"),
            KeyParseError::InvalidConfiguration
        );
    }

    #[test]
    fn parser_preserves_modifier_kitty_paste_focus_and_control_records() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[1;5A\x1b[97:65:99;6:2u\x1b[I\x1b[200~draft\x1b[201~", 1);
        assert!(matches!(result.events[0].event, InputEvent::Key(KeyEvent { key: Key::Up, .. })));
        assert!(matches!(
            result.events[1].event,
            InputEvent::Key(KeyEvent { phase: KeyPhase::Repeat, .. })
        ));
        assert!(matches!(result.events[2].event, InputEvent::Focus(true)));
        assert!(matches!(result.events[3].event, InputEvent::Paste(ref text) if text == "draft"));
    }

    #[test]
    fn parser_keeps_mouse_encoding_and_coordinate_provenance() {
        let mut parser = InputParser::new();
        let cell = parser.feed(b"\x1b[<0;2;3M", 1);
        assert!(matches!(
            cell.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Mouse(MouseEvent {
                    encoding: MouseEncoding::Sgr,
                    coordinate_unit: MouseCoordinateUnit::Cell,
                    ..
                }),
                ..
            }]
        ));

        parser.set_mouse_encoding(MouseEncoding::SgrPixels);
        let pixels = parser.feed(b"\x1b[<0;240;120M", 2);
        assert!(matches!(
            pixels.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Mouse(MouseEvent {
                    encoding: MouseEncoding::SgrPixels,
                    coordinate_unit: MouseCoordinateUnit::Pixel,
                    column: 239,
                    row: 119,
                    ..
                }),
                ..
            }]
        ));
        parser.begin_route("route-2", 3);
        assert_eq!(parser.mouse_encoding(), MouseEncoding::Sgr);
    }

    #[test]
    fn parser_uses_one_wheel_direction_for_sgr_and_x10_reports() {
        let mut parser = InputParser::new();
        let sgr = parser.feed(b"\x1b[<64;2;3M\x1b[<65;2;3M", 1);
        assert!(matches!(
            sgr.events.as_slice(),
            [
                TerminalInputEvent {
                    event: InputEvent::Mouse(MouseEvent {
                        action: MouseAction::Wheel { delta: -1 },
                        button: MouseButton::None,
                        ..
                    }),
                    ..
                },
                TerminalInputEvent {
                    event: InputEvent::Mouse(MouseEvent {
                        action: MouseAction::Wheel { delta: 1 },
                        button: MouseButton::None,
                        ..
                    }),
                    ..
                }
            ]
        ));

        let x10 = parser.feed(&[0x1b, b'[', b'M', 96, 33, 34, 0x1b, b'[', b'M', 97, 33, 34], 2);
        assert!(matches!(
            x10.events.as_slice(),
            [
                TerminalInputEvent {
                    event: InputEvent::Mouse(MouseEvent {
                        action: MouseAction::Wheel { delta: -1 },
                        button: MouseButton::None,
                        ..
                    }),
                    ..
                },
                TerminalInputEvent {
                    event: InputEvent::Mouse(MouseEvent {
                        action: MouseAction::Wheel { delta: 1 },
                        button: MouseButton::None,
                        ..
                    }),
                    ..
                }
            ]
        ));
    }

    #[test]
    fn kitty_named_keys_and_associated_text_are_preserved() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[57358;1u\x1b[97;1;9u", 1);
        assert!(matches!(
            result.events[0].event,
            InputEvent::Key(KeyEvent { key: Key::Named(ref name), .. }) if name == "caps-lock"
        ));
        assert!(matches!(
            result.events[1].event,
            InputEvent::Key(KeyEvent { text: Some(ref text), .. }) if text == "\t"
        ));
        assert!(matches!(
            result.events[1].event,
            InputEvent::Key(KeyEvent { protocol: KeyboardProtocol::Kitty, .. })
        ));
    }

    #[test]
    fn kitty_decodes_super_hyper_release_and_base_layout_fields() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[97:65:99;10:2u\x1b[97;17:3u\x1b[97;33u", 1);

        assert!(matches!(
            result.events[0].event,
            InputEvent::Key(KeyEvent {
                key: Key::Character('a'),
                modifiers,
                phase: KeyPhase::Repeat,
                shifted_key: Some('A'),
                base_layout_key: Some('c'),
                protocol: KeyboardProtocol::Kitty,
                ..
            }) if modifiers.bits() == Modifiers::SHIFT | Modifiers::SUPER
        ));
        assert!(matches!(
            result.events[1].event,
            InputEvent::Key(KeyEvent {
                modifiers,
                phase: KeyPhase::Release,
                protocol: KeyboardProtocol::Kitty,
                ..
            }) if modifiers.bits() == Modifiers::HYPER
        ));
        assert!(matches!(
            result.events[2].event,
            InputEvent::Key(KeyEvent { modifiers, phase: KeyPhase::Press, .. })
                if modifiers.bits() == Modifiers::META
        ));
    }

    #[test]
    fn ambiguous_kitty_super_functional_reports_are_rejected() {
        let input = b"\x1b[1;9A";
        let mut parser = InputParser::new();
        let complete = parser.feed(input, 1).events;
        assert!(matches!(
            complete.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. },
                ..
            }]
        ));

        let mut split = InputParser::new();
        let mut split_events = Vec::new();
        for (index, byte) in input.iter().enumerate() {
            split_events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
        }
        assert_eq!(split_events, complete);
    }

    #[test]
    fn kitty_shifted_alternate_without_shift_is_not_guessed() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[97:65;1u", 1);

        assert!(matches!(
            result.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. },
                ..
            }]
        ));
    }

    #[test]
    fn kitty_text_only_events_emit_text_once_and_split_stably() {
        let input = b"\x1b[0;;65:33u";
        let mut parser = InputParser::new();
        let complete = parser.feed(input, 1).events;
        assert!(matches!(
            complete.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "A!"
        ));

        let mut split = InputParser::new();
        let mut split_events = Vec::new();
        for (index, byte) in input.iter().enumerate() {
            split_events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
        }
        assert_eq!(split_events, complete);
    }

    #[test]
    fn kitty_text_only_requires_nonempty_valid_associated_text() {
        for input in [b"\x1b[0;;u".as_slice(), b"\x1b[0;;:65u", b"\x1b[0;;65::33u", b"\x1b[0;;65:u"]
        {
            let mut parser = InputParser::new();
            let result = parser.feed(input, 1);
            assert!(result.events.iter().all(|record| matches!(
                record.event,
                InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
            )));

            let mut split = InputParser::new();
            let mut split_events = Vec::new();
            for (index, byte) in input.iter().enumerate() {
                split_events
                    .extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
            }
            assert_eq!(split_events, result.events);
        }
    }

    #[test]
    fn kitty_associated_text_allows_pua_but_key_codes_do_not() {
        let mut parser = InputParser::new();
        let text = parser.feed(b"\x1b[0;;57344u", 1).events;
        assert!(matches!(
            text.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(value), .. }] if value == "\u{e000}"
        ));

        let mut parser = InputParser::new();
        let key_with_text = parser.feed(b"\x1b[97;1;57344u", 1).events;
        assert!(matches!(
            key_with_text.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Key(KeyEvent { text: Some(value), .. }),
                ..
            }] if value == "\u{e000}"
        ));

        let mut parser = InputParser::new();
        let pua_key = parser.feed(b"\x1b[57344;1u", 1).events;
        assert!(matches!(
            pua_key.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. },
                ..
            }]
        ));
    }

    #[test]
    fn kitty_modifier_event_subfields_must_be_complete() {
        for input in [b"\x1b[97;:2u".as_slice(), b"\x1b[97;1:u"] {
            let mut parser = InputParser::new();
            let complete = parser.feed(input, 1).events;
            assert!(complete.iter().all(|record| matches!(
                record.event,
                InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
            )));

            let mut split = InputParser::new();
            let mut split_events = Vec::new();
            for (index, byte) in input.iter().enumerate() {
                split_events
                    .extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
            }
            assert_eq!(split_events, complete);
        }
    }

    #[test]
    fn classic_csi_key_reports_retain_classic_provenance() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[1;5A", 1);
        assert!(matches!(
            result.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Key(KeyEvent { protocol: KeyboardProtocol::Classic, .. }),
                ..
            }]
        ));
    }

    #[test]
    fn kitty_keyboard_query_reply_keeps_flags_typed_and_strips_private_marker() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[?31u", 1);
        assert!(matches!(
            result.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command,
                    payload,
                },
                ..
            }] if command == "u" && payload == "31"
        ));
    }

    #[test]
    fn unsupported_modifier_bits_become_typed_controls() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[1;17A", 1);
        assert!(matches!(
            result.events[0].event,
            InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
        ));
    }

    #[test]
    fn parser_is_split_stable_and_reports_timeout_and_eof() {
        let mut parser = InputParser::with_limits(InputParserLimits {
            sequence_timeout_ms: 10,
            ..InputParserLimits::default()
        })
        .expect("limits");
        assert!(parser.feed(b"\x1b[1;5", 1).events.is_empty());
        assert!(matches!(
            parser.feed(b"A", 2).events[0].event,
            InputEvent::Key(KeyEvent { key: Key::Up, .. })
        ));
        assert!(parser.feed(b"\x1b[", 3).events.is_empty());
        assert!(matches!(
            parser.feed(b"", 14).events[0].event,
            InputEvent::Error(InputParserError { code: InputErrorCode::SequenceTimeout, .. })
        ));
        assert!(matches!(parser.eof(15).last().map(|event| &event.event), Some(InputEvent::Eof)));
    }

    #[test]
    fn parser_keeps_text_before_malformed_input_diagnostic() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"ok\xff", 1);

        assert!(matches!(result.events[0].event, InputEvent::Text(ref text) if text == "ok"));
        assert!(matches!(
            result.events[1].event,
            InputEvent::Error(InputParserError { code: InputErrorCode::MalformedUtf8, .. })
        ));
    }

    #[test]
    fn parser_preserves_route_and_external_semantics() {
        let mut parser = InputParser::new();
        assert!(parser.begin_route("next", 1).is_empty());
        assert_eq!(parser.session_generation(), 1);
        let resize = parser.resize(80, 24, 2);
        assert!(matches!(
            resize[0].event,
            InputEvent::Resize(TerminalSize { columns: 80, rows: 24 })
        ));
        let signal = parser.signal(TerminalSignal::Suspend, 3);
        assert!(matches!(signal[0].event, InputEvent::Signal(TerminalSignal::Suspend)));
        assert_eq!(resize[0].route_generation, "next");
    }

    #[test]
    fn bracketed_paste_is_opaque_split_stable_and_exactly_once() {
        let input = "\x1b[200~A\n\x1b[I👩‍💻e\u{301}\x1b[201~";
        let mut parser = InputParser::new();
        let result = parser.feed(input.as_bytes(), 1);
        assert!(matches!(
            result.events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Paste(text), .. }]
                if text == "A\n\x1b[I👩‍💻e\u{301}"
        ));
        assert_eq!(parser.state(), InputParserState::Ground);

        let mut split = InputParser::new();
        let mut events = Vec::new();
        for (index, byte) in input.as_bytes().iter().enumerate() {
            events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
        }
        assert_eq!(events, result.events);
    }

    #[test]
    fn malformed_and_oversized_paste_are_bounded_and_recover() {
        let mut malformed = InputParser::new();
        let malformed_bytes =
            [b'\x1b', b'[', b'2', b'0', b'0', b'~', 0xff, b'\x1b', b'[', b'2', b'0', b'1', b'~'];
        let malformed_result = malformed.feed(&malformed_bytes, 1);
        assert!(matches!(
            malformed_result.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::MalformedUtf8,
                    ..
                }),
                ..
            }]
        ));
        assert_eq!(malformed.state(), InputParserState::Ground);
        assert!(matches!(
            malformed.feed(b"next", 2).events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
        ));

        let mut oversized = InputParser::with_limits(InputParserLimits {
            max_paste_bytes: 3,
            ..InputParserLimits::default()
        })
        .expect("limits");
        let oversized_result = oversized.feed(b"\x1b[200~abcd\x1b[201~", 1);
        assert!(matches!(
            oversized_result.events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::LimitExceeded,
                    ..
                }),
                ..
            }]
        ));
        assert_eq!(oversized.state(), InputParserState::Ground);
        assert!(matches!(
            oversized.feed(b"next", 2).events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
        ));
    }

    #[test]
    fn interrupted_paste_clears_on_timeout_and_route_change() {
        let mut timed_out = InputParser::with_limits(InputParserLimits {
            sequence_timeout_ms: 10,
            ..InputParserLimits::default()
        })
        .expect("limits");
        assert!(timed_out.feed(b"\x1b[200~partial", 1).events.is_empty());
        assert!(matches!(
            timed_out.advance(11).as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::SequenceTimeout,
                    ..
                }),
                ..
            }]
        ));
        assert_eq!(timed_out.state(), InputParserState::Ground);
        assert!(matches!(
            timed_out.feed_with_route(b"stale\x1b[201~", 12, "0").events.as_slice(),
            []
        ));
        assert!(matches!(
            timed_out.feed(b"next", 13).events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
        ));

        let mut routed = InputParser::new();
        assert!(routed.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(routed.begin_route("next", 2).is_empty());
        assert!(routed.feed_with_route(b"\x1b[201~", 3, "next").events.is_empty());
        assert!(matches!(
            routed
                .feed_with_route(b"\x1b[200~new\x1b[201~", 4, "next")
                .events
                .as_slice(),
            [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == "new"
        ));

        let mut stale_route = InputParser::new();
        assert!(stale_route.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(stale_route.begin_route("new", 2).is_empty());
        assert!(matches!(
            stale_route.feed_with_route(b"\x1b[201~", 3, "old").events.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::RouteTailQuarantined,
                    ..
                }),
                ..
            }]
        ));
        assert!(matches!(
            stale_route.feed_with_route(b"fresh", 4, "new").events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
        ));

        let mut current_route = InputParser::new();
        assert!(current_route.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(current_route.begin_route("new", 2).is_empty());
        assert!(current_route.feed_with_route(b"stale", 3, "new").events.is_empty());
        assert!(current_route.feed_with_route(b"\x1b[201~", 4, "new").events.is_empty());
        assert!(matches!(
            current_route.feed_with_route(b"fresh", 5, "new").events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
        ));
    }

    #[test]
    fn interrupted_paste_quarantine_covers_lifecycle_fences_reset_and_expiry() {
        for operation in 0..5 {
            let mut parser = InputParser::new();
            assert!(parser.feed(b"\x1b[200~old", 1).events.is_empty());
            match operation {
                0 => {
                    let _ = parser.composition(CompositionPhase::Cancel, "", 0, 2);
                }
                1 => assert!(matches!(
                    parser.signal(TerminalSignal::Suspend, 2).as_slice(),
                    [TerminalInputEvent { event: InputEvent::Signal(TerminalSignal::Suspend), .. }]
                )),
                2 => {
                    assert!(matches!(
                        parser.signal(TerminalSignal::Interrupt, 2).as_slice(),
                        [TerminalInputEvent {
                            event: InputEvent::Signal(TerminalSignal::Interrupt),
                            ..
                        }]
                    ));
                }
                3 => parser.reset(),
                _ => assert!(matches!(
                    parser.resize(80, 24, 2).as_slice(),
                    [TerminalInputEvent { event: InputEvent::Resize(_), .. }]
                )),
            }
            let route = parser.route_generation().to_owned();
            assert!(parser.feed_with_route(b"stale\x1b[201~", 3, &route).events.is_empty());
            assert!(matches!(
                parser.feed(b"fresh", 4).events.as_slice(),
                [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
            ));
        }

        let mut expiring = InputParser::with_limits(InputParserLimits {
            sequence_timeout_ms: 10,
            ..InputParserLimits::default()
        })
        .expect("limits");
        assert!(expiring.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(matches!(
            expiring.advance(11).as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::SequenceTimeout,
                    ..
                }),
                ..
            }]
        ));
        assert!(expiring.advance(22).is_empty());
        assert!(matches!(
            expiring.feed_with_route(b"fresh", 23, "0").events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
        ));
    }
}
