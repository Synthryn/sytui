//! ANSI encoding of frame diffs.

use std::{collections::BTreeMap, fmt};

use sytui_protocol::PropertyValue;

use crate::{
    DiffOperation, FrameDiff, SpanPatch, SpanReplacement, StyleSpanReplacement, TextStyle,
};

mod color;
mod compact;
mod cursor;
mod encode;
mod sizing;
pub(crate) use color::draws_shapes;
use color::{
    ansi_patch_style, color_code, nearest_ansi16, nearest_ansi256, push_clear,
    push_underline_style, readable_pair, sgr, style_sequence,
};
pub use color::{ansi_rgb, one_level_off};
pub use compact::*;
pub(crate) use compact::{hidden_word, is_concealed};
pub(crate) use sizing::{WORD_CELLS, WORD_CODEPOINTS};
mod readable;
pub use encode::*;

const CLEAR_AND_HOME: &str = "\x1b[2J\x1b[H";
const RESET_STYLE: &str = "\x1b[0m";
// OSC 8 with an empty target ends the open hyperlink.
const END_LINK: &str = "\x1b]8;;\x1b\\";
const SHOW_CURSOR: &str = "\x1b[?25h";
const HIDE_CURSOR: &str = "\x1b[?25l";
const BEGIN_SYNCHRONIZED_OUTPUT: &str = "\x1b[?2026h";
const END_SYNCHRONIZED_OUTPUT: &str = "\x1b[?2026l";

/// Color depth available to the ANSI encoder.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum AnsiColorDepth {
    /// Do not emit foreground or background colors.
    #[default]
    Monochrome,
    /// Emit the sixteen standard and bright ANSI colors.
    Ansi16,
    /// Emit the xterm 256-color palette.
    Ansi256,
    /// Emit 24-bit RGB colors.
    TrueColor,
}

/// One color in a retained style table.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AnsiColor {
    /// Use the terminal's default color.
    Default,
    /// An ANSI color index in the range 0..=15.
    Ansi16(u8),
    /// An xterm color index in the range 0..=255.
    Ansi256(u8),
    /// An RGB color.
    TrueColor {
        /// Red channel.
        red: u8,
        /// Green channel.
        green: u8,
        /// Blue channel.
        blue: u8,
    },
}

/// The line `text-decoration-style` asks for under the text.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnderlineStyle {
    /// One straight line.
    Solid,
    /// Two straight lines.
    Double,
    /// A wave.
    Wavy,
    /// Dots.
    Dotted,
    /// Dashes.
    Dashed,
}

impl UnderlineStyle {
    /// The number `n` of the SGR attribute `4:n`.
    #[must_use]
    pub const fn sgr(self) -> u8 {
        match self {
            Self::Solid => 1,
            Self::Double => 2,
            Self::Wavy => 3,
            Self::Dotted => 4,
            Self::Dashed => 5,
        }
    }

    const fn from_sgr(number: u64) -> Self {
        match number {
            2 => Self::Double,
            3 => Self::Wavy,
            4 => Self::Dotted,
            5 => Self::Dashed,
            _ => Self::Solid,
        }
    }
}

/// Style attributes emitted for one retained text style.
#[expect(
    clippy::struct_excessive_bools,
    reason = "ANSI style attributes are independent terminal capabilities."
)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnsiStyle {
    /// Whether bold text is active.
    pub bold: bool,
    /// Whether dim text is active.
    pub dim: bool,
    /// Whether italic text is active.
    pub italic: bool,
    /// The line under the text, if any.
    pub underline: Option<UnderlineStyle>,
    /// Whether reverse video is active.
    pub reverse: bool,
    /// Whether struck-through text is active (SGR 9).
    pub strikethrough: bool,
    /// Whether the glyph is concealed (SGR 8, and written as a blank because
    /// not every terminal honors it): the cell keeps its text for selection
    /// and copy while another layer draws the visible glyph.
    pub conceal: bool,
    /// Foreground color.
    pub foreground: AnsiColor,
    /// Background color.
    pub background: AnsiColor,
}

impl AnsiStyle {
    /// Return a style that only resets terminal state.
    #[must_use]
    pub const fn plain() -> Self {
        Self {
            bold: false,
            dim: false,
            italic: false,
            underline: None,
            reverse: false,
            strikethrough: false,
            conceal: false,
            foreground: AnsiColor::Default,
            background: AnsiColor::Default,
        }
    }
}

impl Default for AnsiStyle {
    fn default() -> Self {
        Self::plain()
    }
}

/// A bounded style lookup keyed by the host-owned [`TextStyle`] identity.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AnsiStyleTable {
    styles: BTreeMap<u64, AnsiStyle>,
}

impl AnsiStyleTable {
    /// Create an empty style table. Unknown styles render with a reset only.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Insert or replace one style mapping.
    pub fn insert(&mut self, style: TextStyle, value: AnsiStyle) {
        self.styles.insert(style.id(), value);
    }

    /// Return a style mapping, falling back to [`AnsiStyle::plain`].
    #[must_use]
    pub fn get(&self, style: TextStyle) -> AnsiStyle {
        self.styles
            .get(&style.id())
            .copied()
            .or_else(|| compact_style(style.id()))
            .unwrap_or_default()
    }
}

/// Capabilities used while encoding a retained frame diff.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnsiCapabilities {
    /// Color depth supported by the terminal.
    pub color_depth: AnsiColorDepth,
    /// Whether synchronized output mode is supported.
    pub synchronized_output: bool,
    /// Whether cursor visibility and positioning are supported.
    pub cursor: bool,
    /// Whether OSC 8 hyperlinks are supported.
    pub osc8: bool,
    /// Which underlines the terminal draws.
    pub underlines: UnderlineSupport,
}

/// The underlines a terminal draws.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnderlineSupport {
    /// Only a straight line; some paint the text black, or slanted, when asked for another.
    Straight,
    /// Double, wavy, dotted and dashed ones too (SGR `4:n`).
    Styled,
}

/// Who says how many cells letters joined into one cluster take; terminals do not agree on it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ClusterWidths {
    /// The terminal counts them its own way.
    Counted,
    /// The frame states them, for a terminal that fits text into cells (OSC 66 with `w=`).
    Stated,
}

impl AnsiCapabilities {
    /// Return a fully featured ANSI capability set.
    #[must_use]
    pub const fn supported() -> Self {
        Self {
            color_depth: AnsiColorDepth::TrueColor,
            synchronized_output: true,
            cursor: true,
            osc8: true,
            underlines: UnderlineSupport::Styled,
        }
    }

    /// Return a capability set that emits plain text and no optional controls.
    #[must_use]
    pub const fn monochrome() -> Self {
        Self {
            color_depth: AnsiColorDepth::Monochrome,
            synchronized_output: false,
            cursor: false,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        }
    }
}

impl Default for AnsiCapabilities {
    fn default() -> Self {
        Self::supported()
    }
}

/// Options controlling one bounded ANSI encoding operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnsiEncodeOptions {
    /// Terminal capabilities to honor.
    pub capabilities: AnsiCapabilities,
    /// Emit display text without any terminal control or style bytes.
    pub plain_output: bool,
    /// Colors selected cells are drawn in.
    pub selection_colors: SelectionColors,
    /// Resolve retained style identities through this table.
    pub styles: AnsiStyleTable,
    /// Force a clear/home prefix even when the diff has no resize operation.
    pub full_frame: bool,
    /// Set the terminal cursor colour (OSC 12) from a styled `caret-color`; only routes that draw
    /// the caret in the terminal's own colour honour it.
    pub caret_color: bool,
    /// The size of the terminal's screen when the frame owns all of it, on the alternate screen
    /// and with no picture on it: a frame of exactly this size lets the terminal move rows that
    /// only changed place instead of writing them again. `None` never scrolls.
    pub scroll_grid: Option<ScrollGrid>,
    /// The background the terminal draws unstyled cells in, where cells the app fills with that
    /// very colour must not be taken for unstyled ones.
    pub own_background: Option<[u8; 3]>,
    /// The page's own background. A complete frame names it right after it clears the screen, for
    /// whoever writes rows beside the frame.
    pub canvas: Option<AnsiColor>,
    /// How the terminal learns the width of joined letters.
    pub cluster_widths: ClusterWidths,
    /// Maximum encoded bytes admitted for this operation.
    pub maximum_bytes: usize,
}

/// A screen whose rows the terminal can move itself.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollGrid {
    /// Columns of the terminal's screen.
    pub columns: u16,
    /// Rows of the terminal's screen.
    pub rows: u16,
    /// Whether the terminal has left and right margins (DEC private mode 69), so that a pane moves
    /// without what stands beside it.
    pub side_margins: bool,
}

/// The background and text colors selected cells take.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SelectionColors {
    /// Fill behind the selected text.
    pub background: AnsiColor,
    /// The selected text itself.
    pub foreground: AnsiColor,
}

impl Default for SelectionColors {
    fn default() -> Self {
        Self {
            background: AnsiColor::TrueColor { red: 0x3b, green: 0x4f, blue: 0x9c },
            foreground: AnsiColor::TrueColor { red: 0xff, green: 0xff, blue: 0xff },
        }
    }
}

impl Default for AnsiEncodeOptions {
    fn default() -> Self {
        Self {
            capabilities: AnsiCapabilities::default(),
            plain_output: false,
            selection_colors: SelectionColors::default(),
            styles: AnsiStyleTable::default(),
            full_frame: false,
            caret_color: false,
            scroll_grid: None,
            own_background: None,
            canvas: None,
            cluster_widths: ClusterWidths::Counted,
            maximum_bytes: crate::MAX_TEXT_BUFFER_BYTES,
        }
    }
}

/// Errors returned while encoding a retained frame diff.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum AnsiEncodeError {
    /// The frame dimensions cannot be represented by [`AnsiFrame`].
    InvalidDimensions {
        /// Frame columns.
        columns: usize,
        /// Frame rows.
        rows: usize,
    },
    /// The encoded output exceeded the configured bound.
    OutputLimitExceeded {
        /// Encoded bytes required.
        actual: usize,
        /// Configured output bound.
        maximum: usize,
    },
    /// A diff operation points outside its target frame.
    InvalidOperation {
        /// Row the operation addressed.
        row: usize,
        /// Column the operation addressed.
        column: usize,
    },
}

impl fmt::Display for AnsiEncodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDimensions { columns, rows } => {
                write!(f, "ANSI frame dimensions {columns}x{rows} are invalid")
            }
            Self::OutputLimitExceeded { actual, maximum } => {
                write!(f, "ANSI output exceeds {maximum} bytes (got {actual})")
            }
            Self::InvalidOperation { row, column } => {
                write!(f, "ANSI diff operation points outside ({row},{column})")
            }
        }
    }
}

impl std::error::Error for AnsiEncodeError {}

/// Deterministic ANSI output from one retained-tree snapshot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnsiFrame {
    ansi: String,
    columns: u16,
    rows: u16,
    spans: Vec<AnsiFrameSpan>,
    clears_screen: bool,
}

impl AnsiFrame {
    /// Whether the frame clears the screen and then draws every cell.
    #[must_use]
    pub const fn clears_screen(&self) -> bool {
        self.clears_screen
    }

    /// Return the encoded output as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.ansi
    }

    /// Return the encoded output as bytes.
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        self.ansi.as_bytes()
    }

    /// Return the frame width in columns.
    #[must_use]
    pub const fn columns(&self) -> u16 {
        self.columns
    }

    /// Return the frame height in rows.
    #[must_use]
    pub const fn rows(&self) -> u16 {
        self.rows
    }

    /// Return the display-text byte ranges emitted for changed screen spans.
    ///
    /// Ranges index [`Self::bytes`] and exclude control sequences, so diagnostics
    /// can redact text without parsing the output.
    #[must_use]
    pub fn spans(&self) -> &[AnsiFrameSpan] {
        &self.spans
    }
}

/// One display-text range in an encoded ANSI frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnsiFrameSpan {
    row: usize,
    column: usize,
    width: usize,
    byte_start: usize,
    byte_end: usize,
}

impl AnsiFrameSpan {
    /// Return the target screen row.
    #[must_use]
    pub const fn row(&self) -> usize {
        self.row
    }

    /// Return the target screen column.
    #[must_use]
    pub const fn column(&self) -> usize {
        self.column
    }

    /// Return the number of occupied terminal cells.
    #[must_use]
    pub const fn width(&self) -> usize {
        self.width
    }

    /// Return the inclusive start byte offset in the ANSI frame.
    #[must_use]
    pub const fn byte_start(&self) -> usize {
        self.byte_start
    }

    /// Return the exclusive end byte offset in the ANSI frame.
    #[must_use]
    pub const fn byte_end(&self) -> usize {
        self.byte_end
    }
}

/// Stateless encoder for bounded retained frame diffs.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AnsiEncoder {
    options: AnsiEncodeOptions,
}

impl AnsiEncoder {
    /// Construct an encoder with explicit capability and output limits.
    #[must_use]
    pub const fn new(options: AnsiEncodeOptions) -> Self {
        Self { options }
    }

    /// Encode a deterministic diff into terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns an error when the diff dimensions or output exceed encoder limits.
    pub fn encode(&self, diff: &FrameDiff) -> Result<AnsiFrame, AnsiEncodeError> {
        encode_frame_diff_with_options(diff, &self.options)
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod wire_tests;
