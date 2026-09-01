//! Bounded parsing for terminal output owned by an embedded child process.
//!
//! The parser intentionally stops at a small, typed VT grammar.  It never
//! returns raw escape bytes, so a child cannot accidentally write controls into
//! the parent terminal.  Unsupported strings (including image protocols) are
//! consumed to their terminator and reported as diagnostics. The accepted
//! grammar is text, safe C0 controls, cursor movement, erase, SGR, a small
//! mode allowlist, and alternate-screen transitions; all other controls are
//! ignored fail-closed.

use core::fmt;

/// Default maximum number of bytes admitted by one child-output feed.
pub const DEFAULT_CHILD_VT_MAX_INPUT_BYTES: usize = 64 * 1024;
/// Default maximum number of typed operations returned by one feed.
pub const DEFAULT_CHILD_VT_MAX_OPERATIONS: usize = 4_096;
/// Default maximum bytes retained for one escape sequence or string control.
pub const DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES: usize = 256;
/// Default maximum UTF-8 text bytes returned by one feed.
pub const DEFAULT_CHILD_VT_MAX_TEXT_BYTES: usize = 32 * 1024;
/// Default maximum numeric parameters in one CSI sequence.
pub const DEFAULT_CHILD_VT_MAX_PARAMS: usize = 16;
/// Default maximum value of one numeric parameter.
pub const DEFAULT_CHILD_VT_MAX_PARAM_VALUE: u32 = 1_000_000;

const HARD_MAX_INPUT_BYTES: usize = 4 * 1024 * 1024;
const HARD_MAX_OPERATIONS: usize = 65_536;
const HARD_MAX_ESCAPE_BYTES: usize = 4_096;
const HARD_MAX_TEXT_BYTES: usize = 1024 * 1024;
const HARD_MAX_PARAMS: usize = 64;
const HARD_MAX_PARAM_VALUE: u32 = 1_000_000_000;
const MAX_INTERMEDIATES: usize = 2;
const MAX_DIAGNOSTICS_PER_FEED: usize = 256;
const FLAG_CSI_CURRENT_STARTED: u8 = 1;
const FLAG_CSI_SAW_SEPARATOR: u8 = 1 << 1;
const FLAG_OPERATION_LIMIT_REPORTED: u8 = 1 << 2;
const FLAG_TEXT_LIMIT_REPORTED: u8 = 1 << 3;
const FLAG_DIAGNOSTIC_LIMIT_REPORTED: u8 = 1 << 4;

/// Resource named by a child VT limit diagnostic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtLimit {
    /// Bytes in one feed were not admitted.
    InputBytes,
    /// Typed operation output reached its per-feed bound.
    Operations,
    /// One escape, CSI, OSC, APC, or DCS sequence exceeded its bound.
    EscapeBytes,
    /// Decoded text reached its per-feed bound.
    TextBytes,
    /// A CSI parameter list exceeded its bound.
    Parameters,
    /// One CSI numeric parameter exceeded its bound.
    ParameterValue,
}

impl fmt::Display for ChildVtLimit {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InputBytes => "child VT input bytes",
            Self::Operations => "child VT operations",
            Self::EscapeBytes => "child VT escape bytes",
            Self::TextBytes => "child VT text bytes",
            Self::Parameters => "child VT parameters",
            Self::ParameterValue => "child VT parameter value",
        })
    }
}

/// Limits applied before child output can become retained parser state or
/// typed operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtLimits {
    /// Maximum raw bytes consumed by one [`ChildVtParser::feed`] call.
    pub max_input_bytes: usize,
    /// Maximum typed operations returned by one feed.
    pub max_operations: usize,
    /// Maximum bytes in one escape sequence, including its introducer.
    pub max_escape_bytes: usize,
    /// Maximum decoded UTF-8 bytes returned by one feed.
    pub max_text_bytes: usize,
    /// Maximum CSI parameters in one sequence.
    pub max_params: usize,
    /// Maximum value of one CSI numeric parameter.
    pub max_param_value: u32,
}

impl ChildVtLimits {
    /// Conservative defaults for child terminal output.
    pub const DEFAULT: Self = Self {
        max_input_bytes: DEFAULT_CHILD_VT_MAX_INPUT_BYTES,
        max_operations: DEFAULT_CHILD_VT_MAX_OPERATIONS,
        max_escape_bytes: DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES,
        max_text_bytes: DEFAULT_CHILD_VT_MAX_TEXT_BYTES,
        max_params: DEFAULT_CHILD_VT_MAX_PARAMS,
        max_param_value: DEFAULT_CHILD_VT_MAX_PARAM_VALUE,
    };

    /// Validate a limit set against non-zero values and implementation caps.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtError::InvalidConfiguration`] when a limit is zero,
    /// exceeds its hard cap, or cannot admit a complete escape introducer.
    pub fn validate(self) -> Result<(), ChildVtError> {
        let invalid = self.max_input_bytes == 0
            || self.max_input_bytes > HARD_MAX_INPUT_BYTES
            || self.max_operations == 0
            || self.max_operations > HARD_MAX_OPERATIONS
            || self.max_escape_bytes < 4
            || self.max_escape_bytes > HARD_MAX_ESCAPE_BYTES
            || self.max_text_bytes == 0
            || self.max_text_bytes > HARD_MAX_TEXT_BYTES
            || self.max_params == 0
            || self.max_params > HARD_MAX_PARAMS
            || self.max_param_value == 0
            || self.max_param_value > HARD_MAX_PARAM_VALUE;
        if invalid {
            return Err(ChildVtError::InvalidConfiguration);
        }
        Ok(())
    }
}

impl Default for ChildVtLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// Errors returned when constructing a child VT parser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtError {
    /// A supplied limit was zero, too large, or could not admit a sequence.
    InvalidConfiguration,
}

impl fmt::Display for ChildVtError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("child VT parser limits are invalid")
    }
}

impl std::error::Error for ChildVtError {}

/// Current incremental state of a child VT parser.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtParserState {
    /// Ordinary text and C0 controls are accepted here.
    Ground,
    /// An ESC introducer was received.
    Escape,
    /// A CSI sequence is being collected.
    Csi,
    /// An OSC string is being consumed and ignored.
    Osc,
    /// An APC string is being consumed and ignored.
    Apc,
    /// A DCS string is being consumed and ignored.
    Dcs,
    /// A bounded sequence or unsupported string is being discarded.
    Discard,
    /// A split UTF-8 scalar is waiting for continuation bytes.
    Utf8,
}

/// Family attached to a parser diagnostic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtControlFamily {
    /// A C0 control byte.
    C0,
    /// A 7-bit ESC sequence.
    Escape,
    /// A CSI sequence.
    Csi,
    /// An OSC string.
    Osc,
    /// An APC string.
    Apc,
    /// A DCS string.
    Dcs,
    /// An SOS string.
    Sos,
    /// A PM string.
    Pm,
    /// A UTF-8 scalar.
    Utf8,
}

/// Reason a child VT parser emitted a diagnostic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtDiagnosticKind {
    /// A byte or sequence was not valid in the current grammar state.
    Malformed,
    /// A valid control family is intentionally unsupported.
    Unsupported,
    /// A private marker or private mode is not in the accepted grammar.
    UnsupportedPrivate,
    /// An escape or string exceeded its byte bound.
    SequenceLimit,
    /// Decoded text exceeded its feed bound.
    TextLimit,
    /// Typed operation output exceeded its feed bound.
    OperationLimit,
    /// A CSI parameter list exceeded its bound.
    ParameterLimit,
    /// A CSI parameter value exceeded its bound.
    ParameterValueLimit,
    /// The input ended while a UTF-8 scalar or control was incomplete.
    Truncated,
    /// A malformed UTF-8 scalar was discarded.
    MalformedUtf8,
    /// The raw feed exceeded its input-byte bound.
    InputLimit,
}

/// A bounded, non-forwarding parser diagnostic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtDiagnostic {
    /// Why the bytes were not converted into an operation.
    pub kind: ChildVtDiagnosticKind,
    /// Control family that caused the diagnostic.
    pub family: ChildVtControlFamily,
    /// Final or offending byte, when one was available.
    pub byte: Option<u8>,
}

/// C0 controls that are safe to represent inside a child cell model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtControl {
    /// Ring the child bell without forwarding it to the parent terminal.
    Bell,
    /// Move the child cursor one cell backward.
    Backspace,
    /// Move to the next tab stop.
    HorizontalTab,
    /// Advance one child line.
    LineFeed,
    /// Advance one child vertical tab.
    VerticalTab,
    /// Advance one child form-feed.
    FormFeed,
    /// Return to the first child column.
    CarriageReturn,
}

/// Cursor operation produced by the accepted child CSI/ESC grammar.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtCursor {
    /// Move up by a bounded number of rows.
    Up(u32),
    /// Move down by a bounded number of rows.
    Down(u32),
    /// Move left by a bounded number of columns.
    Left(u32),
    /// Move right by a bounded number of columns.
    Right(u32),
    /// Move down and to column one.
    NextLine(u32),
    /// Move up and to column one.
    PreviousLine(u32),
    /// Move to a one-based column.
    Column(u32),
    /// Move to a one-based row.
    Row(u32),
    /// Move to a one-based row and column.
    Position { row: u32, column: u32 },
    /// Save the child cursor.
    Save,
    /// Restore the child cursor.
    Restore,
    /// Move down one row, scrolling the child surface when necessary.
    Index,
    /// Move up one row, scrolling the child surface when necessary.
    ReverseIndex,
}

/// Erase operation produced by the accepted child CSI grammar.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtErase {
    /// Erase display mode 0, 1, 2, or 3.
    Display(u8),
    /// Erase line mode 0, 1, or 2.
    Line(u8),
    /// Erase a bounded number of characters from the cursor.
    Characters(u32),
}

/// One accepted SGR operation. Parameters remain in wire order so the child
/// cell model can apply the style grammar without reparsing escape bytes.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ChildVtStyle {
    /// SGR parameters, with an empty list representing the default reset.
    pub params: Vec<u32>,
}

impl ChildVtStyle {
    /// Return whether this operation resets all style attributes.
    #[must_use]
    pub fn is_reset(&self) -> bool {
        self.params.is_empty() || self.params == [0]
    }
}

/// One accepted child mode transition.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtMode {
    /// Whether the mode used DEC's private marker (`?`).
    pub private: bool,
    /// Bounded numeric mode identifier.
    pub mode: u32,
    /// `true` for `h`, `false` for `l`.
    pub enabled: bool,
}

/// Typed operations emitted by [`ChildVtParser`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChildVtOperation {
    /// A bounded run of valid UTF-8 text.
    Text(String),
    /// A safe C0 control.
    Control(ChildVtControl),
    /// A cursor movement or save/restore operation.
    Cursor(ChildVtCursor),
    /// An erase operation.
    Erase(ChildVtErase),
    /// An SGR/style operation.
    Style(ChildVtStyle),
    /// A non-alternate child mode transition.
    Mode(ChildVtMode),
    /// Enter or leave one of the accepted alternate-screen modes.
    AlternateScreen {
        /// Whether the alternate screen should be active.
        enabled: bool,
    },
    /// Reset child cursor, modes, and style state.
    Reset,
}

/// Result of one bounded incremental parser feed.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ChildVtFeed {
    /// Typed operations in input order. Raw escape bytes are never included.
    pub operations: Vec<ChildVtOperation>,
    /// Bounded diagnostics in input order.
    pub diagnostics: Vec<ChildVtDiagnostic>,
    /// Number of raw bytes consumed from this feed.
    pub accepted_bytes: usize,
    /// Number of raw bytes rejected because the feed exceeded its byte bound.
    pub dropped_bytes: usize,
}

impl ChildVtFeed {
    /// Return typed operations without transferring ownership.
    #[must_use]
    pub fn operations(&self) -> &[ChildVtOperation] {
        &self.operations
    }

    /// Alias for callers that use the shorter operation terminology.
    #[must_use]
    pub fn ops(&self) -> &[ChildVtOperation] {
        self.operations()
    }

    /// Return diagnostics without transferring ownership.
    #[must_use]
    pub fn diagnostics(&self) -> &[ChildVtDiagnostic] {
        &self.diagnostics
    }

    /// Return whether no operation or diagnostic was produced.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.operations.is_empty() && self.diagnostics.is_empty()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StringKind {
    Osc,
    Apc,
    Dcs,
    Sos,
    Pm,
}

impl StringKind {
    const fn family(self) -> ChildVtControlFamily {
        match self {
            Self::Osc => ChildVtControlFamily::Osc,
            Self::Apc => ChildVtControlFamily::Apc,
            Self::Dcs => ChildVtControlFamily::Dcs,
            Self::Sos => ChildVtControlFamily::Sos,
            Self::Pm => ChildVtControlFamily::Pm,
        }
    }

    const fn state(self) -> ChildVtParserState {
        match self {
            Self::Osc => ChildVtParserState::Osc,
            Self::Apc => ChildVtParserState::Apc,
            Self::Dcs => ChildVtParserState::Dcs,
            Self::Sos | Self::Pm => ChildVtParserState::Discard,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DiscardKind {
    Sequence(ChildVtControlFamily),
    String(StringKind),
}

/// Incremental, bounded parser for the child terminal's output stream.
#[derive(Clone, Debug)]
pub struct ChildVtParser {
    limits: ChildVtLimits,
    state: ChildVtParserState,
    sequence_len: usize,
    discard_kind: Option<DiscardKind>,
    string_kind: Option<StringKind>,
    string_escape: bool,
    string_len: usize,
    escape_intermediates: [u8; MAX_INTERMEDIATES],
    escape_intermediate_len: usize,
    csi_private: Option<u8>,
    csi_intermediates: [u8; MAX_INTERMEDIATES],
    csi_intermediate_len: usize,
    csi_params: Vec<u32>,
    csi_current: u32,
    flags: u8,
    csi_invalid: Option<ChildVtDiagnosticKind>,
    utf8: [u8; 4],
    utf8_len: usize,
    utf8_expected: usize,
    text: String,
    feed_text_bytes: usize,
}

impl Default for ChildVtParser {
    fn default() -> Self {
        Self::new()
    }
}

impl ChildVtParser {
    /// Construct a parser with conservative child-output limits.
    #[must_use]
    pub fn new() -> Self {
        Self::from_limits(ChildVtLimits::DEFAULT)
    }

    /// Construct a parser with explicit bounded limits.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtError::InvalidConfiguration`] when `limits` contains
    /// a zero value or exceeds one of the hard parser caps.
    pub fn with_limits(limits: ChildVtLimits) -> Result<Self, ChildVtError> {
        limits.validate()?;
        Ok(Self::from_limits(limits))
    }

    fn from_limits(limits: ChildVtLimits) -> Self {
        Self {
            limits,
            state: ChildVtParserState::Ground,
            sequence_len: 0,
            discard_kind: None,
            string_kind: None,
            string_escape: false,
            string_len: 0,
            escape_intermediates: [0; MAX_INTERMEDIATES],
            escape_intermediate_len: 0,
            csi_private: None,
            csi_intermediates: [0; MAX_INTERMEDIATES],
            csi_intermediate_len: 0,
            csi_params: Vec::new(),
            csi_current: 0,
            flags: 0,
            csi_invalid: None,
            utf8: [0; 4],
            utf8_len: 0,
            utf8_expected: 0,
            text: String::new(),
            feed_text_bytes: 0,
        }
    }

    /// Return the parser's active limits.
    #[must_use]
    pub const fn limits(&self) -> ChildVtLimits {
        self.limits
    }

    /// Return the current incremental parser state.
    #[must_use]
    pub const fn state(&self) -> ChildVtParserState {
        self.state
    }

    /// Return the number of bytes retained for the incomplete record.
    #[must_use]
    pub const fn pending_len(&self) -> usize {
        if self.utf8_len != 0 { self.utf8_len } else { self.sequence_len }
    }

    /// Return whether no split text or control is waiting for more bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.state == ChildVtParserState::Ground && self.utf8_len == 0 && self.text.is_empty()
    }

    /// Discard a partial record without emitting a diagnostic.
    pub fn reset(&mut self) {
        self.reset_state();
        self.text.clear();
        self.feed_text_bytes = 0;
    }

    /// Alias for [`Self::reset`].
    pub fn clear(&mut self) {
        self.reset();
    }

    /// Feed child output and return typed operations plus bounded diagnostics.
    ///
    /// At most `max_input_bytes` are consumed. Excess bytes are deliberately
    /// dropped rather than returned as an unbounded tail. Unsupported strings
    /// are consumed and never become parent-terminal output.
    pub fn feed(&mut self, bytes: &[u8]) -> ChildVtFeed {
        let mut result = ChildVtFeed::default();
        self.feed_text_bytes = 0;
        self.flags &= !(FLAG_OPERATION_LIMIT_REPORTED
            | FLAG_TEXT_LIMIT_REPORTED
            | FLAG_DIAGNOSTIC_LIMIT_REPORTED);

        let admitted = bytes.len().min(self.limits.max_input_bytes);
        for &byte in &bytes[..admitted] {
            self.process_byte(byte, &mut result);
        }
        result.accepted_bytes = admitted;
        result.dropped_bytes = bytes.len() - admitted;
        if result.dropped_bytes != 0 {
            self.diagnostic(
                &mut result,
                ChildVtDiagnosticKind::InputLimit,
                ChildVtControlFamily::Utf8,
                None,
            );
            self.reset_state();
        }
        self.flush_text(&mut result);
        result
    }

    /// End the child stream, reporting and discarding an incomplete sequence.
    pub fn end_of_stream(&mut self) -> ChildVtFeed {
        let mut result = ChildVtFeed::default();
        self.feed_text_bytes = 0;
        self.flags &= !(FLAG_OPERATION_LIMIT_REPORTED
            | FLAG_TEXT_LIMIT_REPORTED
            | FLAG_DIAGNOSTIC_LIMIT_REPORTED);
        if self.state != ChildVtParserState::Ground || self.utf8_len != 0 {
            let family = self.pending_family();
            let kind = if self.state == ChildVtParserState::Csi {
                self.csi_invalid.unwrap_or(ChildVtDiagnosticKind::Truncated)
            } else {
                ChildVtDiagnosticKind::Truncated
            };
            self.diagnostic(&mut result, kind, family, None);
            self.reset_state();
        }
        self.flush_text(&mut result);
        result
    }

    /// Alias for [`Self::end_of_stream`].
    pub fn finish(&mut self) -> ChildVtFeed {
        self.end_of_stream()
    }

    fn process_byte(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if self.utf8_len != 0 {
            if (0x80..=0xBF).contains(&byte) {
                self.utf8[self.utf8_len] = byte;
                self.utf8_len += 1;
                if self.utf8_len == self.utf8_expected {
                    let scalar = core::str::from_utf8(&self.utf8[..self.utf8_len])
                        .ok()
                        .and_then(|value| value.chars().next());
                    self.utf8_len = 0;
                    self.utf8_expected = 0;
                    self.state = ChildVtParserState::Ground;
                    if let Some(character) = scalar {
                        let codepoint = u32::from(character);
                        if (0x80..=0x9F).contains(&codepoint) {
                            self.diagnostic(
                                result,
                                ChildVtDiagnosticKind::Unsupported,
                                ChildVtControlFamily::Utf8,
                                u8::try_from(codepoint).ok(),
                            );
                        } else {
                            self.text(character, result);
                        }
                    } else {
                        self.diagnostic(
                            result,
                            ChildVtDiagnosticKind::MalformedUtf8,
                            ChildVtControlFamily::Utf8,
                            Some(byte),
                        );
                    }
                }
                return;
            }
            self.utf8_len = 0;
            self.utf8_expected = 0;
            self.state = ChildVtParserState::Ground;
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::MalformedUtf8,
                ChildVtControlFamily::Utf8,
                Some(byte),
            );
            self.process_byte(byte, result);
            return;
        }

        match self.state {
            ChildVtParserState::Ground => self.process_ground(byte, result),
            ChildVtParserState::Escape => self.process_escape(byte, result),
            ChildVtParserState::Csi => self.process_csi(byte, result),
            ChildVtParserState::Osc | ChildVtParserState::Apc | ChildVtParserState::Dcs => {
                self.process_string(byte, result);
            }
            ChildVtParserState::Discard => self.process_discard(byte, result),
            ChildVtParserState::Utf8 => {}
        }
    }

    fn process_ground(&mut self, byte: u8, result: &mut ChildVtFeed) {
        match byte {
            0x1B => self.begin_escape(result),
            0x90 => self.begin_string_with_len(StringKind::Dcs, 1, result),
            0x98 => self.begin_string_with_len(StringKind::Sos, 1, result),
            0x9B => {
                self.flush_text(result);
                self.begin_csi_with_len(1);
            }
            0x9C => self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::Escape,
                Some(byte),
            ),
            0x9D => self.begin_string_with_len(StringKind::Osc, 1, result),
            0x9E => self.begin_string_with_len(StringKind::Pm, 1, result),
            0x9F => self.begin_string_with_len(StringKind::Apc, 1, result),
            0x00..=0x1F => self.process_c0(byte, result),
            0x20..=0x7E => self.text(char::from(byte), result),
            0x7F => self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::C0,
                Some(byte),
            ),
            0x80..=0x8F | 0x91..=0x9A | 0x9C..=0xC1 | 0xF5..=0xFF => self.diagnostic(
                result,
                ChildVtDiagnosticKind::MalformedUtf8,
                ChildVtControlFamily::Utf8,
                Some(byte),
            ),
            0xC2..=0xDF => self.begin_utf8(byte, 2),
            0xE0..=0xEF => self.begin_utf8(byte, 3),
            0xF0..=0xF4 => self.begin_utf8(byte, 4),
        }
    }

    fn process_c0(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let control = match byte {
            0x07 => Some(ChildVtControl::Bell),
            0x08 => Some(ChildVtControl::Backspace),
            0x09 => Some(ChildVtControl::HorizontalTab),
            0x0A => Some(ChildVtControl::LineFeed),
            0x0B => Some(ChildVtControl::VerticalTab),
            0x0C => Some(ChildVtControl::FormFeed),
            0x0D => Some(ChildVtControl::CarriageReturn),
            _ => None,
        };
        if let Some(control) = control {
            self.flush_text(result);
            self.operation(ChildVtOperation::Control(control), result);
        } else {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::C0,
                Some(byte),
            );
        }
    }

    fn begin_utf8(&mut self, byte: u8, expected: usize) {
        self.utf8[0] = byte;
        self.utf8_len = 1;
        self.utf8_expected = expected;
        self.state = ChildVtParserState::Utf8;
    }

    fn begin_escape(&mut self, result: &mut ChildVtFeed) {
        self.flush_text(result);
        self.reset_sequence_fields();
        self.state = ChildVtParserState::Escape;
        self.sequence_len = 1;
    }

    fn process_escape(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if byte == 0x1B {
            self.begin_escape(result);
            return;
        }
        if self.sequence_len == self.limits.max_escape_bytes && (0x30..=0x7E).contains(&byte) {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::SequenceLimit,
                ChildVtControlFamily::Escape,
                Some(byte),
            );
            self.reset_state();
            return;
        }
        if !self.sequence_byte(byte, ChildVtControlFamily::Escape, result) {
            return;
        }
        match byte {
            b'[' => self.begin_csi(),
            b']' => self.begin_string(StringKind::Osc, result),
            b'_' => self.begin_string(StringKind::Apc, result),
            b'P' => self.begin_string(StringKind::Dcs, result),
            b'X' => self.begin_string(StringKind::Sos, result),
            b'^' => self.begin_string(StringKind::Pm, result),
            b'7' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Save), result);
                self.reset_state();
            }
            b'8' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Restore), result);
                self.reset_state();
            }
            b'c' => {
                self.operation(ChildVtOperation::Reset, result);
                self.reset_state();
            }
            b'D' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Index), result);
                self.reset_state();
            }
            b'E' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::NextLine(1)), result);
                self.reset_state();
            }
            b'M' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::ReverseIndex), result);
                self.reset_state();
            }
            0x18 | 0x1A => self.reset_state(),
            0x20..=0x2F => {
                if self.escape_intermediate_len == MAX_INTERMEDIATES {
                    self.invalid_sequence(
                        ChildVtControlFamily::Escape,
                        ChildVtDiagnosticKind::SequenceLimit,
                        result,
                    );
                } else {
                    self.escape_intermediates[self.escape_intermediate_len] = byte;
                    self.escape_intermediate_len += 1;
                }
            }
            0x30..=0x7E => {
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::Unsupported,
                    ChildVtControlFamily::Escape,
                    Some(byte),
                );
                self.reset_state();
            }
            0x7F => {}
            _ => {
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::Malformed,
                    ChildVtControlFamily::Escape,
                    Some(byte),
                );
                self.reset_state();
            }
        }
    }

    fn begin_csi(&mut self) {
        self.begin_csi_with_len(2);
    }

    fn begin_csi_with_len(&mut self, sequence_len: usize) {
        self.reset_sequence_fields();
        self.state = ChildVtParserState::Csi;
        self.sequence_len = sequence_len;
    }

    fn process_csi(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if byte == 0x1B {
            self.begin_escape(result);
            return;
        }
        if self.sequence_len == self.limits.max_escape_bytes && (0x40..=0x7E).contains(&byte) {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::SequenceLimit,
                ChildVtControlFamily::Csi,
                Some(byte),
            );
            self.reset_state();
            return;
        }
        if !self.sequence_byte(byte, ChildVtControlFamily::Csi, result) {
            return;
        }
        match byte {
            0x18 | 0x1A => self.reset_state(),
            b'0'..=b'9' => self.csi_digit(byte - b'0'),
            b';' => self.csi_separator(),
            0x3C..=0x3F => {
                if self.csi_private.is_some()
                    || self.flags & FLAG_CSI_CURRENT_STARTED != 0
                    || !self.csi_params.is_empty()
                    || self.flags & FLAG_CSI_SAW_SEPARATOR != 0
                {
                    self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed);
                } else {
                    self.csi_private = Some(byte);
                }
            }
            0x20..=0x2F => {
                if self.csi_intermediate_len == MAX_INTERMEDIATES {
                    self.csi_invalid = Some(ChildVtDiagnosticKind::SequenceLimit);
                } else {
                    self.csi_intermediates[self.csi_intermediate_len] = byte;
                    self.csi_intermediate_len += 1;
                }
            }
            0x40..=0x7E => self.finish_csi(byte, result),
            0x7F => {}
            _ => self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed),
        }
    }

    fn csi_digit(&mut self, digit: u8) {
        self.flags |= FLAG_CSI_CURRENT_STARTED;
        let value =
            self.csi_current.checked_mul(10).and_then(|value| value.checked_add(u32::from(digit)));
        match value {
            Some(value) if value <= self.limits.max_param_value => self.csi_current = value,
            _ => {
                self.csi_current = self.limits.max_param_value;
                self.csi_invalid = Some(ChildVtDiagnosticKind::ParameterValueLimit);
            }
        }
    }

    fn csi_separator(&mut self) {
        if self.csi_intermediate_len != 0 {
            self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed);
        }
        self.push_csi_param();
        self.flags |= FLAG_CSI_SAW_SEPARATOR;
    }

    fn push_csi_param(&mut self) {
        if self.csi_params.len() >= self.limits.max_params {
            self.csi_invalid = Some(ChildVtDiagnosticKind::ParameterLimit);
        } else {
            self.csi_params.push(if self.flags & FLAG_CSI_CURRENT_STARTED != 0 {
                self.csi_current
            } else {
                0
            });
        }
        self.csi_current = 0;
        self.flags &= !FLAG_CSI_CURRENT_STARTED;
    }

    fn finish_csi(&mut self, final_byte: u8, result: &mut ChildVtFeed) {
        if self.flags & FLAG_CSI_CURRENT_STARTED != 0 || self.flags & FLAG_CSI_SAW_SEPARATOR != 0 {
            self.push_csi_param();
        }
        let private = self.csi_private;
        let intermediates = self.csi_intermediates[..self.csi_intermediate_len].to_vec();
        let params = core::mem::take(&mut self.csi_params);
        let invalid = self.csi_invalid.take();
        self.reset_state();
        if let Some(kind) = invalid {
            self.diagnostic(result, kind, ChildVtControlFamily::Csi, Some(final_byte));
            return;
        }
        self.dispatch_csi(private, &intermediates, &params, final_byte, result);
    }

    fn dispatch_csi(
        &mut self,
        private: Option<u8>,
        intermediates: &[u8],
        params: &[u32],
        final_byte: u8,
        result: &mut ChildVtFeed,
    ) {
        if private.is_some_and(|marker| marker != b'?') {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::UnsupportedPrivate,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        if !intermediates.is_empty() {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        let is_private = private.is_some();
        if is_private && !matches!(final_byte, b'h' | b'l') {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::UnsupportedPrivate,
                ChildVtControlFamily::Csi,
                Some(final_byte),
            );
            return;
        }
        match final_byte {
            b'A' => self.cursor_one(params, ChildVtCursor::Up, result),
            b'B' => self.cursor_one(params, ChildVtCursor::Down, result),
            b'C' => self.cursor_one(params, ChildVtCursor::Right, result),
            b'D' => self.cursor_one(params, ChildVtCursor::Left, result),
            b'E' => self.cursor_one(params, ChildVtCursor::NextLine, result),
            b'F' => self.cursor_one(params, ChildVtCursor::PreviousLine, result),
            b'G' | b'`' => self.cursor_position_one(params, true, result),
            b'd' => self.cursor_position_one(params, false, result),
            b'H' | b'f' => self.cursor_position(params, result),
            b'J' => self.erase_display(params, result),
            b'K' => self.erase_line(params, result),
            b'X' => self.erase_characters(params, result),
            b'm' if !is_private => self.style(params, result),
            b'h' | b'l' => self.mode(is_private, params, final_byte == b'h', result),
            b's' if !is_private && params.is_empty() => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Save), result);
            }
            b'u' if !is_private && params.is_empty() => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Restore), result);
            }
            _ => self.diagnostic(
                result,
                if is_private {
                    ChildVtDiagnosticKind::UnsupportedPrivate
                } else {
                    ChildVtDiagnosticKind::Unsupported
                },
                ChildVtControlFamily::Csi,
                Some(final_byte),
            ),
        }
    }

    fn cursor_one(
        &mut self,
        params: &[u32],
        constructor: fn(u32) -> ChildVtCursor,
        result: &mut ChildVtFeed,
    ) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Cursor(constructor(value)), result);
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn cursor_position_one(&mut self, params: &[u32], column: bool, result: &mut ChildVtFeed) {
        if let Some(value) = one_param(params, 1) {
            let cursor =
                if column { ChildVtCursor::Column(value) } else { ChildVtCursor::Row(value) };
            self.operation(ChildVtOperation::Cursor(cursor), result);
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn cursor_position(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if params.len() <= 2 {
            let row = params.first().copied().map_or(1, |value| value.max(1));
            let column = params.get(1).copied().map_or(1, |value| value.max(1));
            self.operation(
                ChildVtOperation::Cursor(ChildVtCursor::Position { row, column }),
                result,
            );
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn erase_display(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if params.len() == 1 && params[0] <= 3 {
            self.operation(
                ChildVtOperation::Erase(ChildVtErase::Display(
                    u8::try_from(params[0]).unwrap_or(0),
                )),
                result,
            );
        } else if params.is_empty() {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Display(0)), result);
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn erase_line(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if params.len() == 1 && params[0] <= 2 {
            self.operation(
                ChildVtOperation::Erase(ChildVtErase::Line(u8::try_from(params[0]).unwrap_or(0))),
                result,
            );
        } else if params.is_empty() {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Line(0)), result);
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn erase_characters(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if let Some(value) = one_param(params, 1) {
            self.operation(ChildVtOperation::Erase(ChildVtErase::Characters(value)), result);
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn style(&mut self, params: &[u32], result: &mut ChildVtFeed) {
        if sgr_supported(params) {
            self.operation(
                ChildVtOperation::Style(ChildVtStyle { params: params.to_vec() }),
                result,
            );
        } else {
            self.unsupported_csi(result, None);
        }
    }

    fn mode(&mut self, private: bool, params: &[u32], enabled: bool, result: &mut ChildVtFeed) {
        if params.len() != 1 {
            self.unsupported_csi(result, None);
            return;
        }
        let mode = params[0];
        if private && matches!(mode, 47 | 1047 | 1049) {
            self.operation(ChildVtOperation::AlternateScreen { enabled }, result);
        } else if (private
            && matches!(mode, 1 | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004))
            || (!private && matches!(mode, 4 | 20))
        {
            self.operation(ChildVtOperation::Mode(ChildVtMode { private, mode, enabled }), result);
        } else {
            self.diagnostic(
                result,
                if private {
                    ChildVtDiagnosticKind::UnsupportedPrivate
                } else {
                    ChildVtDiagnosticKind::Unsupported
                },
                ChildVtControlFamily::Csi,
                None,
            );
        }
    }

    fn unsupported_csi(&mut self, result: &mut ChildVtFeed, byte: Option<u8>) {
        self.diagnostic(
            result,
            ChildVtDiagnosticKind::Unsupported,
            ChildVtControlFamily::Csi,
            byte,
        );
    }

    fn begin_string(&mut self, kind: StringKind, result: &mut ChildVtFeed) {
        self.begin_string_with_len(kind, 2, result);
    }

    fn begin_string_with_len(
        &mut self,
        kind: StringKind,
        sequence_len: usize,
        result: &mut ChildVtFeed,
    ) {
        self.flush_text(result);
        self.reset_sequence_fields();
        self.state = kind.state();
        self.string_kind = Some(kind);
        self.discard_kind = match kind.state() {
            ChildVtParserState::Discard => Some(DiscardKind::String(kind)),
            _ => None,
        };
        self.sequence_len = sequence_len;
        self.diagnostic(result, ChildVtDiagnosticKind::Unsupported, kind.family(), None);
    }

    fn process_string(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let Some(kind) = self.string_kind else {
            self.reset_state();
            return;
        };
        if self.string_escape {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if self.sequence_len > self.limits.max_escape_bytes {
                self.sequence_len = self.limits.max_escape_bytes;
                self.mark_discard(
                    DiscardKind::String(kind),
                    ChildVtDiagnosticKind::SequenceLimit,
                    kind.family(),
                    result,
                );
                return;
            }
            self.string_escape = false;
            if byte == b'\\' {
                self.reset_state();
                return;
            }
            if byte == 0x9C {
                self.reset_state();
                return;
            }
            if byte == 0x1B {
                self.string_escape = true;
                return;
            }
        } else if byte == 0x1B {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if self.sequence_len > self.limits.max_escape_bytes {
                self.sequence_len = self.limits.max_escape_bytes;
                self.mark_discard(
                    DiscardKind::String(kind),
                    ChildVtDiagnosticKind::SequenceLimit,
                    kind.family(),
                    result,
                );
                self.string_escape = true;
                return;
            }
            self.string_escape = true;
            return;
        }
        if kind == StringKind::Osc && byte == 0x07 {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if self.sequence_len > self.limits.max_escape_bytes {
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::SequenceLimit,
                    kind.family(),
                    Some(byte),
                );
            }
            self.reset_state();
            return;
        }
        if byte == 0x9C {
            self.reset_state();
            return;
        }
        if matches!(byte, 0x18 | 0x1A) {
            self.reset_state();
            return;
        }
        self.sequence_len = self.sequence_len.saturating_add(1);
        self.string_len = self.string_len.saturating_add(1);
        if self.sequence_len > self.limits.max_escape_bytes
            || self.string_len > self.limits.max_escape_bytes
        {
            self.sequence_len = self.limits.max_escape_bytes;
            self.string_len = self.limits.max_escape_bytes;
            self.mark_discard(
                DiscardKind::String(kind),
                ChildVtDiagnosticKind::SequenceLimit,
                kind.family(),
                result,
            );
        }
    }

    fn process_discard(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let Some(kind) = self.discard_kind else {
            self.reset_state();
            return;
        };
        match kind {
            DiscardKind::Sequence(family) => {
                if matches!(byte, 0x18 | 0x1A) {
                    self.reset_state();
                } else if byte == 0x1B {
                    self.begin_escape(result);
                } else if (0x40..=0x7E).contains(&byte) {
                    self.reset_state();
                } else {
                    let _ = family;
                }
            }
            DiscardKind::String(string_kind) => {
                if self.string_escape {
                    self.string_escape = false;
                    if byte == b'\\' {
                        self.reset_state();
                    } else if byte == 0x1B {
                        self.string_escape = true;
                    }
                } else if byte == 0x1B {
                    self.string_escape = true;
                } else if (string_kind == StringKind::Osc && byte == 0x07)
                    || byte == 0x9C
                    || matches!(byte, 0x18 | 0x1A)
                {
                    self.reset_state();
                }
            }
        }
    }

    fn sequence_byte(
        &mut self,
        byte: u8,
        family: ChildVtControlFamily,
        result: &mut ChildVtFeed,
    ) -> bool {
        self.sequence_len = self.sequence_len.saturating_add(1);
        if self.sequence_len > self.limits.max_escape_bytes {
            self.sequence_len = self.limits.max_escape_bytes;
            self.mark_discard(
                DiscardKind::Sequence(family),
                ChildVtDiagnosticKind::SequenceLimit,
                family,
                result,
            );
            false
        } else {
            let _ = byte;
            true
        }
    }

    fn invalid_sequence(
        &mut self,
        family: ChildVtControlFamily,
        kind: ChildVtDiagnosticKind,
        result: &mut ChildVtFeed,
    ) {
        self.mark_discard(DiscardKind::Sequence(family), kind, family, result);
    }

    fn mark_discard(
        &mut self,
        kind: DiscardKind,
        diagnostic_kind: ChildVtDiagnosticKind,
        family: ChildVtControlFamily,
        result: &mut ChildVtFeed,
    ) {
        self.state = ChildVtParserState::Discard;
        self.discard_kind = Some(kind);
        self.string_kind = match kind {
            DiscardKind::String(string_kind) => Some(string_kind),
            DiscardKind::Sequence(_) => None,
        };
        self.diagnostic(result, diagnostic_kind, family, None);
    }

    fn operation(&mut self, operation: ChildVtOperation, result: &mut ChildVtFeed) {
        if result.operations.len() >= self.limits.max_operations {
            if self.flags & FLAG_OPERATION_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_OPERATION_LIMIT_REPORTED;
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::OperationLimit,
                    ChildVtControlFamily::Csi,
                    None,
                );
            }
            return;
        }
        result.operations.push(operation);
    }

    fn text(&mut self, character: char, result: &mut ChildVtFeed) {
        let bytes = character.len_utf8();
        if self.feed_text_bytes.saturating_add(bytes) > self.limits.max_text_bytes {
            self.flush_text(result);
            if self.flags & FLAG_TEXT_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_TEXT_LIMIT_REPORTED;
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::TextLimit,
                    ChildVtControlFamily::Utf8,
                    None,
                );
            }
            return;
        }
        self.feed_text_bytes += bytes;
        self.text.push(character);
    }

    fn flush_text(&mut self, result: &mut ChildVtFeed) {
        if !self.text.is_empty() {
            let text = core::mem::take(&mut self.text);
            self.operation(ChildVtOperation::Text(text), result);
        }
    }

    fn diagnostic(
        &mut self,
        result: &mut ChildVtFeed,
        kind: ChildVtDiagnosticKind,
        family: ChildVtControlFamily,
        byte: Option<u8>,
    ) {
        if result.diagnostics.len() >= MAX_DIAGNOSTICS_PER_FEED {
            if self.flags & FLAG_DIAGNOSTIC_LIMIT_REPORTED == 0 {
                self.flags |= FLAG_DIAGNOSTIC_LIMIT_REPORTED;
            }
            return;
        }
        result.diagnostics.push(ChildVtDiagnostic { kind, family, byte });
    }

    fn reset_state(&mut self) {
        self.state = ChildVtParserState::Ground;
        self.sequence_len = 0;
        self.discard_kind = None;
        self.reset_sequence_fields();
        self.utf8_len = 0;
        self.utf8_expected = 0;
    }

    fn reset_sequence_fields(&mut self) {
        self.string_kind = None;
        self.string_escape = false;
        self.string_len = 0;
        self.escape_intermediates = [0; MAX_INTERMEDIATES];
        self.escape_intermediate_len = 0;
        self.csi_private = None;
        self.csi_intermediates = [0; MAX_INTERMEDIATES];
        self.csi_intermediate_len = 0;
        self.csi_params.clear();
        self.csi_current = 0;
        self.flags &= !(FLAG_CSI_CURRENT_STARTED | FLAG_CSI_SAW_SEPARATOR);
        self.csi_invalid = None;
    }

    fn pending_family(&self) -> ChildVtControlFamily {
        if self.utf8_len != 0 {
            return ChildVtControlFamily::Utf8;
        }
        match self.string_kind {
            Some(kind) => kind.family(),
            None => match self.state {
                ChildVtParserState::Escape => ChildVtControlFamily::Escape,
                ChildVtParserState::Csi => ChildVtControlFamily::Csi,
                ChildVtParserState::Discard => match self.discard_kind {
                    Some(DiscardKind::Sequence(family)) => family,
                    Some(DiscardKind::String(kind)) => kind.family(),
                    None => ChildVtControlFamily::Escape,
                },
                _ => ChildVtControlFamily::Utf8,
            },
        }
    }
}

fn one_param(params: &[u32], default: u32) -> Option<u32> {
    match params {
        [] => Some(default),
        [value] => Some((*value).max(default)),
        _ => None,
    }
}

fn sgr_supported(params: &[u32]) -> bool {
    let mut index = 0;
    while index < params.len() {
        match params[index] {
            0..=20 | 21..=37 | 39..=47 | 53 | 54 | 55 | 58 | 59 | 90..=97 | 100..=107 => {
                if matches!(params[index], 58) {
                    if index + 1 >= params.len() {
                        return false;
                    }
                    match params[index + 1] {
                        5 if index + 2 < params.len() && params[index + 2] <= 255 => index += 3,
                        2 if index + 4 < params.len()
                            && params[index + 2..=index + 4].iter().all(|value| *value <= 255) =>
                        {
                            index += 5;
                        }
                        _ => return false,
                    }
                } else {
                    index += 1;
                }
            }
            38 | 48 => {
                if index + 1 >= params.len() {
                    return false;
                }
                match params[index + 1] {
                    5 if index + 2 < params.len() && params[index + 2] <= 255 => index += 3,
                    2 if index + 4 < params.len()
                        && params[index + 2..=index + 4].iter().all(|value| *value <= 255) =>
                    {
                        index += 5;
                    }
                    _ => return false,
                }
            }
            _ => return false,
        }
    }
    true
}

/// Parse one bounded child VT byte slice with default limits.
pub fn parse_child_vt(bytes: &[u8]) -> ChildVtFeed {
    let mut parser = ChildVtParser::new();
    let mut result = parser.feed(bytes);
    let end = parser.end_of_stream();
    result.operations.extend(end.operations);
    let remaining = MAX_DIAGNOSTICS_PER_FEED.saturating_sub(result.diagnostics.len());
    result.diagnostics.extend(end.diagnostics.into_iter().take(remaining));
    result
}

/// Short alias for [`ChildVtParser`].
pub type ChildVt = ChildVtParser;
/// Short alias for [`ChildVtOperation`].
pub type ChildVtOp = ChildVtOperation;
/// Alias for the feed result used by integrations that call it a parse result.
pub type ChildVtParseResult = ChildVtFeed;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChildVtModel;

    fn operations(bytes: &[u8]) -> Vec<ChildVtOperation> {
        ChildVtParser::new().feed(bytes).operations
    }

    #[test]
    fn text_and_utf8_are_emitted_without_escape_bytes() {
        assert_eq!(
            operations("hello é".as_bytes()),
            vec![ChildVtOperation::Text(String::from("hello é"))]
        );
        assert_eq!(
            operations(b"red\x1b[31m text"),
            vec![
                ChildVtOperation::Text(String::from("red")),
                ChildVtOperation::Style(ChildVtStyle { params: vec![31] }),
                ChildVtOperation::Text(String::from(" text")),
            ]
        );
    }

    #[test]
    fn split_utf8_and_controls_recover_across_feeds() {
        let mut parser = ChildVtParser::new();
        assert!(parser.feed(&[0xC3]).operations.is_empty());
        assert_eq!(
            parser.feed(&[0xA9, b'\n']).operations,
            vec![
                ChildVtOperation::Text(String::from("é")),
                ChildVtOperation::Control(ChildVtControl::LineFeed),
            ]
        );
        assert_eq!(parser.state(), ChildVtParserState::Ground);
    }

    #[test]
    fn cursor_erase_style_mode_and_alternate_screen_are_typed() {
        let feed = ChildVtParser::new()
            .feed(b"\x1b[2A\x1b[4;8H\x1b[2J\x1b[K\x1b[3X\x1b[1;38;5;196m\x1b[?25l\x1b[?1049h");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Cursor(ChildVtCursor::Up(2)),
                ChildVtOperation::Cursor(ChildVtCursor::Position { row: 4, column: 8 }),
                ChildVtOperation::Erase(ChildVtErase::Display(2)),
                ChildVtOperation::Erase(ChildVtErase::Line(0)),
                ChildVtOperation::Erase(ChildVtErase::Characters(3)),
                ChildVtOperation::Style(ChildVtStyle { params: vec![1, 38, 5, 196] }),
                ChildVtOperation::Mode(ChildVtMode { private: true, mode: 25, enabled: false }),
                ChildVtOperation::AlternateScreen { enabled: true },
            ]
        );
        assert!(feed.diagnostics.is_empty());
    }

    #[test]
    fn cell_and_pixel_mouse_modes_are_retained_as_child_state() {
        let feed = ChildVtParser::new().feed(b"\x1b[?1000h\x1b[?1016h");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1000, enabled: true }),
                ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1016, enabled: true }),
            ]
        );
        let mut model = ChildVtModel::new(20, 4).expect("child model");
        model.apply_feed(&feed).expect("mouse modes");
        assert!(model.mode(true, 1000));
        assert!(model.mode(true, 1016));
    }

    #[test]
    fn unsupported_strings_and_private_controls_are_consumed() {
        let feed =
            ChildVtParser::new().feed(b"a\x1b]0;title\x07b\x1b_GiVBORw==\x1b\\c\x1b[?9999h d");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Text(String::from("a")),
                ChildVtOperation::Text(String::from("b")),
                ChildVtOperation::Text(String::from("c")),
                ChildVtOperation::Text(String::from(" d")),
            ]
        );
        assert_eq!(
            feed.diagnostics.iter().map(|diagnostic| diagnostic.kind).collect::<Vec<_>>(),
            vec![
                ChildVtDiagnosticKind::Unsupported,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtDiagnosticKind::UnsupportedPrivate,
            ]
        );
    }

    #[test]
    fn eight_bit_string_controls_are_consumed_to_st_and_recover() {
        let feed = ChildVtParser::new().feed(b"a\x9d0;title\x9cb\x90qpayload\x9cc\x9f_Gimage\x9cd");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Text(String::from("a")),
                ChildVtOperation::Text(String::from("b")),
                ChildVtOperation::Text(String::from("c")),
                ChildVtOperation::Text(String::from("d")),
            ]
        );
        assert_eq!(feed.diagnostics.len(), 3);
        assert_eq!(
            feed.diagnostics.iter().map(|diagnostic| diagnostic.family).collect::<Vec<_>>(),
            vec![ChildVtControlFamily::Osc, ChildVtControlFamily::Dcs, ChildVtControlFamily::Apc,]
        );
    }

    #[test]
    fn eight_bit_csi_is_supported_without_becoming_text() {
        let feed = ChildVtParser::new().feed(b"left\x9b2Aright");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Text(String::from("left")),
                ChildVtOperation::Cursor(ChildVtCursor::Up(2)),
                ChildVtOperation::Text(String::from("right")),
            ]
        );
        assert!(feed.diagnostics.is_empty());
    }

    #[test]
    fn sequence_limits_recover_at_final_and_string_terminators() {
        let limits = ChildVtLimits { max_escape_bytes: 6, ..ChildVtLimits::DEFAULT };
        let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
        let feed = parser.feed(b"\x1b[123456789mA\x1b]0;123456789\x07B");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Text(String::from("A")),
                ChildVtOperation::Text(String::from("B")),
            ]
        );
        assert!(
            feed.diagnostics
                .iter()
                .any(|diagnostic| diagnostic.kind == ChildVtDiagnosticKind::SequenceLimit)
        );
        assert_eq!(parser.state(), ChildVtParserState::Ground);
    }

    #[test]
    fn malformed_and_eof_input_do_not_poison_the_next_feed() {
        let mut parser = ChildVtParser::new();
        let malformed = parser.feed(b"\x1b[31:");
        assert!(malformed.diagnostics.is_empty());
        let eof = parser.end_of_stream();
        assert_eq!(eof.diagnostics[0].kind, ChildVtDiagnosticKind::Malformed);
        assert_eq!(parser.feed(b"ok").operations, vec![ChildVtOperation::Text(String::from("ok"))]);

        let mut parser = ChildVtParser::new();
        parser.feed(b"\x1b[");
        let eof = parser.finish();
        assert_eq!(eof.diagnostics[0].kind, ChildVtDiagnosticKind::Truncated);
        assert_eq!(
            parser.feed(b"after").operations,
            vec![ChildVtOperation::Text(String::from("after"))]
        );

        let feed = ChildVtParser::new().feed(b"x\x1b\xffok");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Text(String::from("x")),
                ChildVtOperation::Text(String::from("ok")),
            ]
        );
    }

    #[test]
    fn input_text_parameter_and_operation_bounds_are_visible() {
        let limits = ChildVtLimits {
            max_input_bytes: 3,
            max_operations: 1,
            max_escape_bytes: 8,
            max_text_bytes: 2,
            max_params: 2,
            max_param_value: 9,
        };
        let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
        let feed = parser.feed(b"abcd\x1b[10;1;2m");
        assert_eq!(feed.accepted_bytes, 3);
        assert_eq!(feed.dropped_bytes, 10);
        assert!(
            feed.diagnostics
                .iter()
                .any(|diagnostic| diagnostic.kind == ChildVtDiagnosticKind::InputLimit)
        );

        let limits = ChildVtLimits { max_text_bytes: 2, ..ChildVtLimits::DEFAULT };
        let feed = ChildVtParser::with_limits(limits).expect("valid limits").feed(b"abcd");
        assert_eq!(feed.operations, vec![ChildVtOperation::Text(String::from("ab"))]);
        assert!(
            feed.diagnostics
                .iter()
                .any(|diagnostic| diagnostic.kind == ChildVtDiagnosticKind::TextLimit)
        );
    }

    #[test]
    fn reset_discards_partial_state_and_never_emits_raw_bytes() {
        let mut parser = ChildVtParser::new();
        parser.feed(b"\x1b[31");
        parser.reset();
        let feed = parser.feed(b"ok\x1b_Gimage\x1b\\done");
        assert_eq!(
            feed.operations,
            vec![
                ChildVtOperation::Text(String::from("ok")),
                ChildVtOperation::Text(String::from("done")),
            ]
        );
        assert!(feed.operations.iter().all(
            |operation| !matches!(operation, ChildVtOperation::Text(text) if text.contains('\x1b'))
        ));
    }

    #[test]
    fn one_shot_parse_reports_truncated_controls() {
        let result = parse_child_vt(b"ok\x1b[");
        assert_eq!(result.operations, vec![ChildVtOperation::Text(String::from("ok"))]);
        assert_eq!(
            result.diagnostics,
            vec![ChildVtDiagnostic {
                kind: ChildVtDiagnosticKind::Truncated,
                family: ChildVtControlFamily::Csi,
                byte: None,
            }]
        );
    }

    #[test]
    fn parser_is_deterministic_for_bounded_arbitrary_bytes() {
        let input: Vec<u8> = (0..=255).cycle().take(8_192).collect();
        let mut left = ChildVtParser::new();
        let mut right = ChildVtParser::new();
        assert_eq!(left.feed(&input), right.feed(&input));
        assert_eq!(left.end_of_stream(), right.end_of_stream());
    }
}
