//! Child VT parser limits, states, controls and diagnostics.

use super::{
    DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES, DEFAULT_CHILD_VT_MAX_INPUT_BYTES,
    DEFAULT_CHILD_VT_MAX_OPERATIONS, DEFAULT_CHILD_VT_MAX_PARAM_VALUE, DEFAULT_CHILD_VT_MAX_PARAMS,
    DEFAULT_CHILD_VT_MAX_TEXT_BYTES, MAX_DIAGNOSTICS_PER_FEED, MAX_INTERMEDIATES,
};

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
}

impl Default for ChildVtLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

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
#[non_exhaustive]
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
    Position {
        /// One-based row.
        row: u32,
        /// One-based column.
        column: u32,
    },
    /// Save the child cursor.
    Save,
    /// Restore the child cursor.
    Restore,
    /// Move down one row, scrolling the child surface when necessary.
    Index,
    /// Move up one row, scrolling the child surface when necessary.
    ReverseIndex,
}

/// Tab movement or a change of the tab stops.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtTab {
    /// Move right by a bounded number of tab stops.
    Forward(u32),
    /// Move left by a bounded number of tab stops.
    Back(u32),
    /// Set a stop at the cursor column.
    Set,
    /// Clear the stop at the cursor column.
    Clear,
    /// Clear every stop.
    ClearAll,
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

/// A line or character edit, or a scroll of the scroll region.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtEdit {
    /// Insert blank lines at the cursor row, pushing the rows below it out of the region.
    InsertLines(u32),
    /// Delete lines at the cursor row, pulling the rows below it up.
    DeleteLines(u32),
    /// Insert blank cells at the cursor, pushing the rest of the row right.
    InsertCharacters(u32),
    /// Delete cells at the cursor, pulling the rest of the row left.
    DeleteCharacters(u32),
    /// Scroll the region up, blanking its bottom rows.
    ScrollUp(u32),
    /// Scroll the region down, blanking its top rows.
    ScrollDown(u32),
}

/// A question the child asked the terminal; the owner of the PTY answers it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtReport {
    /// Device status (`CSI 5 n`): is the terminal working.
    Status,
    /// Cursor position (`CSI 6 n`).
    CursorPosition,
    /// Primary device attributes (`CSI c`).
    DeviceAttributes,
    /// Preferred colour scheme (`CSI ? 996 n`).
    ColorScheme,
}

/// One accepted SGR operation. Parameters remain in wire order so the child
/// cell model can apply the style grammar without reparsing escape bytes.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ChildVtStyle {
    /// SGR parameters, with an empty list representing the default reset.
    pub params: Vec<u32>,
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
    /// A tab movement or a change of the tab stops.
    Tab(ChildVtTab),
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
    /// A line or character edit, or a scroll of the scroll region.
    Edit(ChildVtEdit),
    /// Set the scroll region to the one-based rows `top..=bottom` (`bottom` 0 is the last row) and
    /// home the cursor.
    ScrollRegion {
        /// First row of the region, one-based.
        top: u32,
        /// Last row of the region, one-based; 0 means the last screen row.
        bottom: u32,
    },
    /// A question the child asked; it changes no screen state.
    Report(ChildVtReport),
    /// Reset child cursor, modes, and style state.
    Reset,
    /// Reset modes, margins, style and the saved cursor, keeping the screen (`CSI ! p`).
    SoftReset,
    /// Fill the screen with `E`, reset the margins and home the cursor (`ESC # 8`).
    AlignmentTest,
}

/// What a child told its terminal without drawing. Only the newest title and clipboard text are
/// kept, so a child that repeats itself cannot make this grow.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ChildVtNotices {
    /// The newest window title (OSC 0 or 2), without control characters.
    pub title: Option<String>,
    /// The newest text the child asked to put on the clipboard (OSC 52).
    pub clipboard: Option<String>,
    /// A clipboard text was longer than the 1 MiB kept, so it was dropped.
    pub clipboard_refused: bool,
    /// How often the child rang the bell.
    pub bells: u32,
}

impl ChildVtNotices {
    /// Adds what a later feed reported.
    pub fn merge(&mut self, later: Self) {
        self.title = later.title.or_else(|| self.title.take());
        self.clipboard = later.clipboard.or_else(|| self.clipboard.take());
        self.clipboard_refused |= later.clipboard_refused;
        self.bells = self.bells.saturating_add(later.bells);
    }
}

/// Result of one bounded incremental parser feed.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ChildVtFeed {
    /// Typed operations in input order. Raw escape bytes are never included.
    pub operations: Vec<ChildVtOperation>,
    /// Bounded diagnostics in input order.
    pub diagnostics: Vec<ChildVtDiagnostic>,
    /// What the child told its terminal, beside anything it drew.
    pub notices: ChildVtNotices,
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

    /// Return diagnostics without transferring ownership.
    #[must_use]
    pub fn diagnostics(&self) -> &[ChildVtDiagnostic] {
        &self.diagnostics
    }

    /// Records a diagnostic, dropping it once the per-feed bound is reached.
    pub(super) fn diagnose(
        &mut self,
        kind: ChildVtDiagnosticKind,
        family: ChildVtControlFamily,
        byte: Option<u8>,
    ) {
        if self.diagnostics.len() < MAX_DIAGNOSTICS_PER_FEED {
            self.diagnostics.push(ChildVtDiagnostic { kind, family, byte });
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum StringKind {
    Osc,
    Apc,
    Dcs,
    Sos,
    Pm,
}

impl StringKind {
    pub(super) const fn family(self) -> ChildVtControlFamily {
        match self {
            Self::Osc => ChildVtControlFamily::Osc,
            Self::Apc => ChildVtControlFamily::Apc,
            Self::Dcs => ChildVtControlFamily::Dcs,
            Self::Sos => ChildVtControlFamily::Sos,
            Self::Pm => ChildVtControlFamily::Pm,
        }
    }

    pub(super) const fn state(self) -> ChildVtParserState {
        match self {
            Self::Osc => ChildVtParserState::Osc,
            Self::Apc => ChildVtParserState::Apc,
            Self::Dcs => ChildVtParserState::Dcs,
            Self::Sos | Self::Pm => ChildVtParserState::Discard,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum DiscardKind {
    Sequence(ChildVtControlFamily),
    String(StringKind),
}

/// Incremental, bounded parser for the child terminal's output stream.
#[derive(Clone, Debug)]
pub struct ChildVtParser {
    pub(super) limits: ChildVtLimits,
    pub(super) state: ChildVtParserState,
    pub(super) sequence_len: usize,
    pub(super) discard_kind: Option<DiscardKind>,
    pub(super) string_kind: Option<StringKind>,
    pub(super) string_escape: bool,
    pub(super) string_len: usize,
    /// Text of the OSC being read. Other strings are never kept.
    pub(super) string: Vec<u8>,
    pub(super) escape_intermediates: [u8; MAX_INTERMEDIATES],
    pub(super) escape_intermediate_len: usize,
    pub(super) csi_private: Option<u8>,
    pub(super) csi_intermediates: [u8; MAX_INTERMEDIATES],
    pub(super) csi_intermediate_len: usize,
    pub(super) csi_params: Vec<u32>,
    /// For each parameter, whether a colon joins it to the one before.
    pub(super) csi_joined: Vec<bool>,
    pub(super) csi_next_joined: bool,
    pub(super) csi_current: u32,
    pub(super) flags: u8,
    pub(super) csi_invalid: Option<ChildVtDiagnosticKind>,
    pub(super) utf8: [u8; 4],
    pub(super) utf8_len: usize,
    pub(super) utf8_expected: usize,
    pub(super) text: String,
    pub(super) feed_text_bytes: usize,
    pub(super) last_character: Option<char>,
    /// G0 and G1 hold DEC Special Graphics.
    pub(super) line_drawing: [bool; 2],
    /// SO selected G1.
    pub(super) shifted: bool,
    /// The character sets the last cursor save kept.
    pub(super) saved_charset: ([bool; 2], bool),
}
