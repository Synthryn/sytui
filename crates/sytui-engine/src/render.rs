use std::{collections::BTreeMap, fmt, fmt::Write};

use sytui_protocol::PropertyValue;

use crate::{
    DiffOperation, EngineError, EngineErrorKind, EngineResult, EngineState, FrameDiff, NodeKind,
    SpanPatch, SpanReplacement, StyleSpanReplacement, TextStyle, UnicodeClusterKind,
    UnicodeProfile,
};

const CLEAR_AND_HOME: &str = "\x1b[2J\x1b[H";
const RESET_STYLE: &str = "\x1b[0m";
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
    TrueColor { red: u8, green: u8, blue: u8 },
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
    /// Whether underlined text is active.
    pub underline: bool,
    /// Whether reverse video is active.
    pub reverse: bool,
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
            underline: false,
            reverse: false,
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

    /// Return the number of mappings retained by the table.
    #[must_use]
    pub fn len(&self) -> usize {
        self.styles.len()
    }

    /// Return whether the table has no mappings.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.styles.is_empty()
    }
}

/// Marker used for compact styles lowered directly from retained host values.
///
/// Host style tables remain the preferred public engine API. The marker keeps
/// the retained native path self-contained when a host sends ordinary named
/// paint values without separately constructing an ANSI style table.
pub(crate) const COMPACT_STYLE_MARKER: u64 = 1_u64 << 63;
const COMPACT_LEGACY_COLOR_MASK: u64 = 0x1ff;
const COMPACT_COLOR_FIELD_MASK: u64 = 0x1ff_ffff;
const COMPACT_TRUECOLOR_TAG: u64 = 1_u64 << 24;
const COMPACT_FOREGROUND_SHIFT: u32 = 8;
const COMPACT_BACKGROUND_SHIFT: u32 = 33;
const COMPACT_BACKGROUND_MASK: u64 = COMPACT_COLOR_FIELD_MASK << COMPACT_BACKGROUND_SHIFT;
const COMPACT_LEGACY_BACKGROUND_SHIFT: u32 = 17;
const COMPACT_LEGACY_BACKGROUND_MASK: u64 =
    COMPACT_LEGACY_COLOR_MASK << COMPACT_LEGACY_BACKGROUND_SHIFT;

// Each compact color field is 25 bits: one tag bit distinguishes a full RGB
// payload from the legacy ANSI16/ANSI256 code in the low nine bits.

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CompactColor {
    Default,
    Ansi16(u8),
    Ansi256(u8),
    TrueColor { red: u8, green: u8, blue: u8 },
}

#[derive(Clone, Copy)]
struct CompactStyleParts {
    attributes: u64,
    foreground: CompactColor,
    background: CompactColor,
}

/// Encode the bounded paint/emphasis values retained on one host node.
pub(crate) fn compact_style_for_node(node: &crate::node::RetainedNode) -> TextStyle {
    let parts = CompactStyleParts {
        attributes: compact_attributes(node.styles.get("emphasis").and_then(property_text)),
        foreground: node
            .styles
            .get("foreground")
            .and_then(property_text)
            .and_then(compact_color)
            .unwrap_or(CompactColor::Default),
        background: compact_background_color_for_node(node).unwrap_or(CompactColor::Default),
    };
    let mut id = COMPACT_STYLE_MARKER | parts.attributes;
    id |= compact_color_field(parts.foreground) << COMPACT_FOREGROUND_SHIFT;
    id |= compact_color_field(parts.background) << COMPACT_BACKGROUND_SHIFT;
    if id == COMPACT_STYLE_MARKER { TextStyle::default() } else { TextStyle::new(id) }
}

pub(crate) fn compact_background_style_for_node(
    node: &crate::node::RetainedNode,
) -> Option<TextStyle> {
    let Some(authored) = node.styles.get("background").and_then(property_text) else {
        return gradient_fallback_style(node);
    };
    let normalized = authored.to_ascii_lowercase();
    let named = normalized
        .strip_prefix("ansi16:")
        .or_else(|| normalized.strip_prefix("ansi16-"))
        .or_else(|| normalized.strip_prefix("ansi256:"))
        .or_else(|| normalized.strip_prefix("ansi256-"))
        .unwrap_or(&normalized);
    if named == "inherit" {
        return None;
    }
    if matches!(compact_color(authored), Some(CompactColor::Default)) {
        if let Some(gradient) = gradient_fallback_style(node) {
            return Some(gradient);
        }
    }
    let background = compact_background_color_for_node(node)?;
    Some(TextStyle::new(
        COMPACT_STYLE_MARKER | (compact_color_field(background) << COMPACT_BACKGROUND_SHIFT),
    ))
}

/// Cells cannot blend a gradient, so a gradient surface without its own
/// background paints the stop nearest its middle as a solid fill.
fn gradient_fallback_style(node: &crate::node::RetainedNode) -> Option<TextStyle> {
    if matches!(node.styles.get("opacity"), Some(PropertyValue::Integer(value)) if *value != i64::from(u8::MAX))
    {
        return None;
    }
    let Some(PropertyValue::Gradient(Some(gradient))) = node.styles.get("gradient") else {
        return None;
    };
    let middle = gradient.stops().iter().min_by_key(|stop| stop.position().abs_diff(5_000))?;
    let color = match middle.color() {
        sytui_protocol::StylePaintColor::TerminalDefault => return None,
        sytui_protocol::StylePaintColor::Ansi16(index) => CompactColor::Ansi16(index),
        sytui_protocol::StylePaintColor::Ansi256(index) => CompactColor::Ansi256(index),
        sytui_protocol::StylePaintColor::Rgba { red, green, blue, .. } => {
            CompactColor::TrueColor { red, green, blue }
        }
    };
    Some(TextStyle::new(
        COMPACT_STYLE_MARKER | (compact_color_field(color) << COMPACT_BACKGROUND_SHIFT),
    ))
}

/// Use the authored border color as a solid cell background, without inheriting text emphasis.
pub(crate) fn compact_border_style_for_node(node: &crate::node::RetainedNode) -> Option<TextStyle> {
    let color = node.styles.get("border").and_then(property_text).and_then(compact_color)?;
    if matches!(color, CompactColor::Default) {
        return None;
    }
    Some(TextStyle::new(
        COMPACT_STYLE_MARKER | (compact_color_field(color) << COMPACT_BACKGROUND_SHIFT),
    ))
}

/// The border color as a glyph foreground, for one-cell line borders drawn over the underlay.
pub(crate) fn compact_border_line_style_for_node(
    node: &crate::node::RetainedNode,
) -> Option<TextStyle> {
    let color = node.styles.get("border").and_then(property_text).and_then(compact_color)?;
    if matches!(color, CompactColor::Default) {
        return None;
    }
    Some(TextStyle::new(
        COMPACT_STYLE_MARKER | (compact_color_field(color) << COMPACT_FOREGROUND_SHIFT),
    ))
}

pub(crate) fn inherit_compact_background(style: TextStyle, underlay: TextStyle) -> TextStyle {
    let Some((background, underlay_new_layout)) = compact_background(underlay.id()) else {
        return style;
    };
    if style.id() != 0 && style.id() & COMPACT_STYLE_MARKER == 0 {
        return style;
    }
    if compact_background(style.id()).is_some() {
        return style;
    }
    let mut id = if style.id() == 0 { COMPACT_STYLE_MARKER } else { style.id() };
    if compact_uses_new_layout(id) || underlay_new_layout {
        id &= !COMPACT_BACKGROUND_MASK;
        id |= compact_color_field(background) << COMPACT_BACKGROUND_SHIFT;
    } else {
        id &= !COMPACT_LEGACY_BACKGROUND_MASK;
        id |= compact_color_field(background) << COMPACT_LEGACY_BACKGROUND_SHIFT;
    }
    TextStyle::new(id)
}

fn compact_attributes(emphasis: Option<&str>) -> u64 {
    let mut attributes = 0;
    if let Some(emphasis) = emphasis {
        for value in emphasis.split_ascii_whitespace() {
            match value {
                "bold" => attributes |= 1,
                "dim" => attributes |= 1 << 1,
                "italic" => attributes |= 1 << 2,
                "underline" => attributes |= 1 << 3,
                "reverse" | "inverse" => attributes |= 1 << 4,
                _ => {}
            }
        }
    }
    attributes
}

fn compact_background_color_for_node(node: &crate::node::RetainedNode) -> Option<CompactColor> {
    if matches!(node.styles.get("opacity"), Some(PropertyValue::Integer(value)) if *value != i64::from(u8::MAX))
    {
        return None;
    }
    node.styles.get("background").and_then(property_text).and_then(compact_color)
}

fn property_text(value: &PropertyValue) -> Option<&str> {
    match value {
        PropertyValue::Text(value) => Some(value.as_str()),
        _ => None,
    }
}

fn compact_color(value: &str) -> Option<CompactColor> {
    let normalized = value.to_ascii_lowercase();
    let named = normalized
        .strip_prefix("ansi16:")
        .or_else(|| normalized.strip_prefix("ansi16-"))
        .unwrap_or(&normalized);
    let code = match named {
        "default" | "inherit" => CompactColor::Default,
        "black" => CompactColor::Ansi16(0),
        "red" => CompactColor::Ansi16(1),
        "green" => CompactColor::Ansi16(2),
        "yellow" => CompactColor::Ansi16(3),
        "blue" => CompactColor::Ansi16(4),
        "magenta" | "purple" => CompactColor::Ansi16(5),
        "cyan" => CompactColor::Ansi16(6),
        "white" => CompactColor::Ansi16(7),
        "bright-black" | "gray" | "grey" => CompactColor::Ansi16(8),
        "bright-red" => CompactColor::Ansi16(9),
        "bright-green" => CompactColor::Ansi16(10),
        "bright-yellow" => CompactColor::Ansi16(11),
        "bright-blue" => CompactColor::Ansi16(12),
        "bright-magenta" => CompactColor::Ansi16(13),
        "bright-cyan" => CompactColor::Ansi16(14),
        "bright-white" => CompactColor::Ansi16(15),
        _ => {
            if let Some(index) = named
                .strip_prefix("ansi256:")
                .or_else(|| named.strip_prefix("ansi256-"))
                .and_then(|index| index.parse::<u8>().ok())
            {
                return Some(CompactColor::Ansi256(index));
            }
            return normalized
                .strip_prefix("truecolor:")
                .or_else(|| normalized.strip_prefix("truecolor-"))
                .or_else(|| normalized.strip_prefix("rgb:"))
                .or_else(|| normalized.strip_prefix("rgb-"))
                .and_then(compact_rgb)
                .map(|(red, green, blue)| CompactColor::TrueColor { red, green, blue });
        }
    };
    Some(code)
}

fn compact_color_field(color: CompactColor) -> u64 {
    match color {
        CompactColor::Default => 0,
        CompactColor::Ansi16(index) => u64::from(index) + 1,
        CompactColor::Ansi256(index) => u64::from(index) + 17,
        CompactColor::TrueColor { red, green, blue } => {
            COMPACT_TRUECOLOR_TAG
                | (u64::from(red) << 16)
                | (u64::from(green) << 8)
                | u64::from(blue)
        }
    }
}

fn legacy_color(code: u16) -> CompactColor {
    match code {
        1..=16 => CompactColor::Ansi16(u8::try_from(code - 1).unwrap_or(0)),
        17..=272 => CompactColor::Ansi256(u8::try_from(code - 17).unwrap_or(u8::MAX)),
        _ => CompactColor::Default,
    }
}

impl CompactColor {
    const fn is_default(self) -> bool {
        matches!(self, Self::Default)
    }
}

fn compact_uses_new_layout(id: u64) -> bool {
    id & COMPACT_BACKGROUND_MASK != 0
        || id & (COMPACT_TRUECOLOR_TAG << COMPACT_FOREGROUND_SHIFT) != 0
}

fn compact_color_from_field(field: u64) -> CompactColor {
    if field & COMPACT_TRUECOLOR_TAG != 0 {
        return CompactColor::TrueColor {
            red: u8::try_from((field >> 16) & 0xff).unwrap_or(0),
            green: u8::try_from((field >> 8) & 0xff).unwrap_or(0),
            blue: u8::try_from(field & 0xff).unwrap_or(0),
        };
    }
    legacy_color(u16::try_from(field & COMPACT_LEGACY_COLOR_MASK).unwrap_or(0))
}

fn compact_background(id: u64) -> Option<(CompactColor, bool)> {
    if id & COMPACT_STYLE_MARKER == 0 {
        return None;
    }
    let new_layout = compact_uses_new_layout(id);
    let field = if new_layout {
        (id >> COMPACT_BACKGROUND_SHIFT) & COMPACT_COLOR_FIELD_MASK
    } else {
        (id >> COMPACT_LEGACY_BACKGROUND_SHIFT) & COMPACT_LEGACY_COLOR_MASK
    };
    let background = compact_color_from_field(field);
    (!background.is_default()).then_some((background, new_layout))
}

fn compact_rgb(value: &str) -> Option<(u8, u8, u8)> {
    if value.len() != 6 || !value.is_ascii() {
        return None;
    }
    Some((
        u8::from_str_radix(&value[..2], 16).ok()?,
        u8::from_str_radix(&value[2..4], 16).ok()?,
        u8::from_str_radix(&value[4..], 16).ok()?,
    ))
}

fn compact_style(id: u64) -> Option<AnsiStyle> {
    if id & COMPACT_STYLE_MARKER == 0 {
        return None;
    }
    let foreground =
        compact_color_from_field((id >> COMPACT_FOREGROUND_SHIFT) & COMPACT_COLOR_FIELD_MASK);
    let background = if compact_uses_new_layout(id) {
        compact_color_from_field((id >> COMPACT_BACKGROUND_SHIFT) & COMPACT_COLOR_FIELD_MASK)
    } else {
        compact_color_from_field(
            (id >> COMPACT_LEGACY_BACKGROUND_SHIFT) & COMPACT_LEGACY_COLOR_MASK,
        )
    };
    Some(AnsiStyle {
        bold: id & 1 != 0,
        dim: id & (1 << 1) != 0,
        italic: id & (1 << 2) != 0,
        underline: id & (1 << 3) != 0,
        reverse: id & (1 << 4) != 0,
        foreground: ansi_color(foreground),
        background: ansi_color(background),
    })
}

const fn ansi_color(color: CompactColor) -> AnsiColor {
    match color {
        CompactColor::Default => AnsiColor::Default,
        CompactColor::Ansi16(index) => AnsiColor::Ansi16(index),
        CompactColor::Ansi256(index) => AnsiColor::Ansi256(index),
        CompactColor::TrueColor { red, green, blue } => AnsiColor::TrueColor { red, green, blue },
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
    /// Resolve retained style identities through this table.
    pub styles: AnsiStyleTable,
    /// Force a clear/home prefix even when the diff has no resize operation.
    pub full_frame: bool,
    /// Maximum encoded bytes admitted for this operation.
    pub maximum_bytes: usize,
}

impl Default for AnsiEncodeOptions {
    fn default() -> Self {
        Self {
            capabilities: AnsiCapabilities::default(),
            plain_output: false,
            styles: AnsiStyleTable::default(),
            full_frame: false,
            maximum_bytes: crate::MAX_TEXT_BUFFER_BYTES,
        }
    }
}

/// Errors returned while encoding a retained frame diff.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AnsiEncodeError {
    /// The frame dimensions cannot be represented by [`AnsiFrame`].
    InvalidDimensions { columns: usize, rows: usize },
    /// The encoded output exceeded the configured bound.
    OutputLimitExceeded { actual: usize, maximum: usize },
    /// A diff operation points outside its target frame.
    InvalidOperation { row: usize, column: usize },
}

impl fmt::Display for AnsiEncodeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDimensions { columns, rows } => {
                write!(formatter, "ANSI frame dimensions {columns}x{rows} are invalid")
            }
            Self::OutputLimitExceeded { actual, maximum } => {
                write!(formatter, "ANSI output exceeds {maximum} bytes (got {actual})")
            }
            Self::InvalidOperation { row, column } => {
                write!(formatter, "ANSI diff operation points outside ({row},{column})")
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
}

impl AnsiFrame {
    pub fn as_str(&self) -> &str {
        &self.ansi
    }

    pub fn bytes(&self) -> &[u8] {
        self.ansi.as_bytes()
    }

    pub const fn columns(&self) -> u16 {
        self.columns
    }

    pub const fn rows(&self) -> u16 {
        self.rows
    }

    /// Return the display-text byte ranges emitted for changed screen spans.
    ///
    /// Ranges are relative to [`Self::bytes`] and exclude cursor and style
    /// controls.  They let diagnostic consumers redact native output without
    /// searching across terminal control sequences.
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
    pub const fn row(&self) -> usize {
        self.row
    }

    /// Return the target screen column.
    pub const fn column(&self) -> usize {
        self.column
    }

    /// Return the number of occupied terminal cells.
    pub const fn width(&self) -> usize {
        self.width
    }

    /// Return the inclusive start byte offset in the ANSI frame.
    pub const fn byte_start(&self) -> usize {
        self.byte_start
    }

    /// Return the exclusive end byte offset in the ANSI frame.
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

    /// Construct an encoder using the default bounded options.
    #[must_use]
    pub fn with_capabilities(capabilities: AnsiCapabilities) -> Self {
        Self::new(AnsiEncodeOptions { capabilities, ..AnsiEncodeOptions::default() })
    }

    /// Return the options used by this encoder.
    #[must_use]
    pub const fn options(&self) -> &AnsiEncodeOptions {
        &self.options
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

/// Encode a frame diff with default ANSI capabilities.
///
/// # Errors
///
/// Returns an error when the diff dimensions or output exceed encoder limits.
pub fn encode_frame_diff(diff: &FrameDiff) -> Result<AnsiFrame, AnsiEncodeError> {
    AnsiEncoder::default().encode(diff)
}

/// Encode a frame diff with explicit options.
///
/// # Errors
///
/// Returns an error when the diff dimensions or output exceed `options` limits.
pub fn encode_frame_diff_with_options(
    diff: &FrameDiff,
    options: &AnsiEncodeOptions,
) -> Result<AnsiFrame, AnsiEncodeError> {
    let (columns, rows) = diff.dimensions();
    let columns_u16 =
        u16::try_from(columns).map_err(|_| AnsiEncodeError::InvalidDimensions { columns, rows })?;
    let rows_u16 =
        u16::try_from(rows).map_err(|_| AnsiEncodeError::InvalidDimensions { columns, rows })?;
    if options.maximum_bytes == 0 && !diff.is_noop() {
        return Err(AnsiEncodeError::OutputLimitExceeded { actual: 1, maximum: 0 });
    }

    let mut output = String::new();
    let mut spans = Vec::new();
    let mut plain_cursor = PlainCursor::default();
    let mut replacement_context = ReplacementContext {
        output: ReplacementOutput {
            output: &mut output,
            spans: &mut spans,
            plain_cursor: &mut plain_cursor,
        },
        options,
        columns,
        rows,
    };
    let resized = diff
        .operations()
        .first()
        .is_some_and(|operation| matches!(operation, DiffOperation::Resize { .. }));
    let full_frame = options.full_frame || resized;
    if !diff.is_noop() || options.full_frame {
        if full_frame && !options.plain_output && options.capabilities.cursor {
            replacement_context.output.output.push_str(CLEAR_AND_HOME);
        }
        if options.capabilities.synchronized_output && !options.plain_output {
            replacement_context.output.output.push_str(BEGIN_SYNCHRONIZED_OUTPUT);
        }
        for operation in diff.operations() {
            match operation {
                DiffOperation::Resize { .. } => {}
                DiffOperation::ReplaceSpan(replacement) => {
                    encode_replacement(&mut replacement_context, replacement)?;
                }
                DiffOperation::ReplaceStyle(replacement) => {
                    encode_style_replacement(&mut replacement_context, replacement)?;
                }
            }
            check_output_limit(replacement_context.output.output.len(), options.maximum_bytes)?;
        }
        if !options.plain_output {
            replacement_context.output.output.push_str(RESET_STYLE);
        }
        if options.capabilities.synchronized_output && !options.plain_output {
            replacement_context.output.output.push_str(END_SYNCHRONIZED_OUTPUT);
        }
        check_output_limit(replacement_context.output.output.len(), options.maximum_bytes)?;
    }
    Ok(AnsiFrame { ansi: output, columns: columns_u16, rows: rows_u16, spans })
}

fn encode_style_replacement(
    context: &mut ReplacementContext<'_>,
    replacement: &StyleSpanReplacement,
) -> Result<(), AnsiEncodeError> {
    if replacement.width == 0
        || replacement.row >= context.rows
        || replacement.column >= context.columns
        || replacement.width > context.columns.saturating_sub(replacement.column)
    {
        return Err(AnsiEncodeError::InvalidOperation {
            row: replacement.row,
            column: replacement.column,
        });
    }
    if context.options.plain_output {
        plain_position(
            context.output.output,
            context.output.plain_cursor,
            replacement.row,
            replacement.column,
        );
    } else if context.options.capabilities.cursor {
        context.output.output.push_str(&cursor_position(replacement.row, replacement.column));
        context.output.output.push_str(&style_sequence(
            context.options.styles.get(replacement.style),
            context.options.capabilities.color_depth,
        ));
    } else {
        plain_position(
            context.output.output,
            context.output.plain_cursor,
            replacement.row,
            replacement.column,
        );
        context.output.output.push_str(&style_sequence(
            context.options.styles.get(replacement.style),
            context.options.capabilities.color_depth,
        ));
    }
    for _ in 0..replacement.width {
        context.output.output.push(' ');
    }
    context.output.plain_cursor.column = replacement.column.saturating_add(replacement.width);
    if !context.options.plain_output {
        context.output.output.push_str(RESET_STYLE);
    }
    Ok(())
}

struct ReplacementOutput<'a> {
    output: &'a mut String,
    spans: &'a mut Vec<AnsiFrameSpan>,
    plain_cursor: &'a mut PlainCursor,
}

struct ReplacementContext<'a> {
    output: ReplacementOutput<'a>,
    options: &'a AnsiEncodeOptions,
    columns: usize,
    rows: usize,
}

fn encode_replacement(
    context: &mut ReplacementContext<'_>,
    replacement: &SpanReplacement,
) -> Result<(), AnsiEncodeError> {
    let row = replacement.row;
    let column = replacement.column;
    let old_width = replacement.old_width;
    let new = replacement.new.as_ref();
    let options = context.options;
    let columns = context.columns;
    let rows = context.rows;
    if row >= rows || column >= columns {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    if options.plain_output {
        return encode_plain_replacement(&mut context.output, row, column, old_width, new, columns);
    }
    if options.capabilities.cursor {
        context.output.output.push_str(&cursor_position(row, column));
    } else {
        return encode_non_positioned_replacement(
            &mut context.output,
            row,
            column,
            old_width,
            new,
            options,
            columns,
        );
    }
    if let Some(patch) = new {
        if patch.width == 0 || column.saturating_add(patch.width) > columns {
            return Err(AnsiEncodeError::InvalidOperation { row, column });
        }
        if old_width > columns.saturating_sub(column) {
            return Err(AnsiEncodeError::InvalidOperation { row, column });
        }
        context.output.output.push_str(&style_sequence(
            ansi_patch_style(options.styles.get(patch.style), patch.selected),
            options.capabilities.color_depth,
        ));
        let byte_start = context.output.output.len();
        context.output.output.push_str(&patch.text);
        let byte_end = context.output.output.len();
        if byte_start < byte_end {
            context.output.spans.push(AnsiFrameSpan {
                row,
                column,
                width: patch.width,
                byte_start,
                byte_end,
            });
        }
        let clears_tail = old_width > patch.width;
        if clears_tail {
            context.output.output.push_str(RESET_STYLE);
            for _ in 0..old_width.saturating_sub(patch.width) {
                context.output.output.push(' ');
            }
        }
        if options.capabilities.cursor && patch.cursor {
            context.output.output.push_str(&cursor_position(row, column));
            context.output.output.push_str(SHOW_CURSOR);
        }
        if !clears_tail || patch.cursor {
            context.output.output.push_str(RESET_STYLE);
        }
    } else {
        if old_width > columns.saturating_sub(column) {
            return Err(AnsiEncodeError::InvalidOperation { row, column });
        }
        context.output.output.push_str(RESET_STYLE);
        for _ in 0..old_width {
            context.output.output.push(' ');
        }
        if options.capabilities.cursor {
            context.output.output.push_str(HIDE_CURSOR);
        }
    }
    Ok(())
}

#[derive(Default)]
struct PlainCursor {
    row: usize,
    column: usize,
    initialized: bool,
}

fn encode_plain_replacement(
    context: &mut ReplacementOutput<'_>,
    row: usize,
    column: usize,
    old_width: usize,
    new: Option<&SpanPatch>,
    columns: usize,
) -> Result<(), AnsiEncodeError> {
    let width = new.map_or(old_width, |patch| patch.width);
    if width == 0 || column.saturating_add(width) > columns {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    if new.is_some() && old_width > columns.saturating_sub(column) {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    plain_position(context.output, context.plain_cursor, row, column);
    if let Some(patch) = new {
        let byte_start = context.output.len();
        context.output.push_str(&patch.text);
        let byte_end = context.output.len();
        if byte_start < byte_end {
            context.spans.push(AnsiFrameSpan {
                row,
                column,
                width: patch.width,
                byte_start,
                byte_end,
            });
        }
        if old_width > patch.width {
            for _ in 0..old_width.saturating_sub(patch.width) {
                context.output.push(' ');
            }
        }
        context.plain_cursor.column = column.saturating_add(old_width.max(patch.width));
    } else {
        for _ in 0..old_width {
            context.output.push(' ');
        }
        context.plain_cursor.column = column.saturating_add(old_width);
    }
    Ok(())
}

fn encode_non_positioned_replacement(
    context: &mut ReplacementOutput<'_>,
    row: usize,
    column: usize,
    old_width: usize,
    new: Option<&SpanPatch>,
    options: &AnsiEncodeOptions,
    columns: usize,
) -> Result<(), AnsiEncodeError> {
    let width = new.map_or(old_width, |patch| patch.width);
    if width == 0 || column.saturating_add(width) > columns {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    if new.is_some() && old_width > columns.saturating_sub(column) {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    plain_position(context.output, context.plain_cursor, row, column);
    if let Some(patch) = new {
        context.output.push_str(&style_sequence(
            ansi_patch_style(options.styles.get(patch.style), patch.selected),
            options.capabilities.color_depth,
        ));
        let byte_start = context.output.len();
        context.output.push_str(&patch.text);
        let byte_end = context.output.len();
        if byte_start < byte_end {
            context.spans.push(AnsiFrameSpan {
                row,
                column,
                width: patch.width,
                byte_start,
                byte_end,
            });
        }
        let clears_tail = old_width > patch.width;
        if clears_tail {
            context.output.push_str(RESET_STYLE);
            for _ in 0..old_width.saturating_sub(patch.width) {
                context.output.push(' ');
            }
        }
        context.plain_cursor.column = column.saturating_add(old_width.max(patch.width));
        if !clears_tail {
            context.output.push_str(RESET_STYLE);
        }
    } else {
        context.output.push_str(RESET_STYLE);
        for _ in 0..old_width {
            context.output.push(' ');
        }
        context.plain_cursor.column = column.saturating_add(old_width);
    }
    Ok(())
}

fn plain_position(output: &mut String, cursor: &mut PlainCursor, row: usize, column: usize) {
    if !cursor.initialized {
        for _ in 0..row {
            output.push('\n');
        }
        for _ in 0..column {
            output.push(' ');
        }
        cursor.initialized = true;
        cursor.row = row;
        cursor.column = column;
        return;
    }
    if row > cursor.row {
        for _ in 0..row.saturating_sub(cursor.row) {
            output.push('\n');
        }
        cursor.row = row;
        cursor.column = 0;
    }
    if row == cursor.row && column > cursor.column {
        for _ in 0..column.saturating_sub(cursor.column) {
            output.push(' ');
        }
    }
}

fn check_output_limit(actual: usize, maximum: usize) -> Result<(), AnsiEncodeError> {
    if actual > maximum {
        return Err(AnsiEncodeError::OutputLimitExceeded { actual, maximum });
    }
    Ok(())
}

fn cursor_position(row: usize, column: usize) -> String {
    format!("\x1b[{};{}H", row.saturating_add(1), column.saturating_add(1))
}

fn style_sequence(style: AnsiStyle, depth: AnsiColorDepth) -> String {
    let mut codes = vec![String::from("0")];
    if style.bold {
        codes.push(String::from("1"));
    }
    if style.dim {
        codes.push(String::from("2"));
    }
    if style.italic {
        codes.push(String::from("3"));
    }
    if style.underline {
        codes.push(String::from("4"));
    }
    if style.reverse {
        codes.push(String::from("7"));
    }
    if depth != AnsiColorDepth::Monochrome {
        codes.push(color_code(style.foreground, false, depth));
        codes.push(color_code(style.background, true, depth));
    }
    format!("\x1b[{}m", codes.join(";"))
}

fn ansi_patch_style(mut style: AnsiStyle, selected: bool) -> AnsiStyle {
    if selected {
        style.reverse = true;
    }
    style
}

fn color_code(color: AnsiColor, background: bool, depth: AnsiColorDepth) -> String {
    let prefix = if background { 48 } else { 38 };
    match lower_color(color, depth) {
        None => String::from(if background { "49" } else { "39" }),
        Some(LoweredColor::Ansi16(index)) => {
            let index = index % 16;
            let base = if background { 40 } else { 30 };
            if index < 8 { (base + index).to_string() } else { (base + 52 + index).to_string() }
        }
        Some(LoweredColor::Ansi256(index)) => format!("{prefix};5;{index}"),
        Some(LoweredColor::TrueColor { red, green, blue }) => {
            format!("{prefix};2;{red};{green};{blue}")
        }
    }
}

#[derive(Clone, Copy)]
enum LoweredColor {
    Ansi16(u8),
    Ansi256(u8),
    TrueColor { red: u8, green: u8, blue: u8 },
}

fn lower_color(color: AnsiColor, depth: AnsiColorDepth) -> Option<LoweredColor> {
    match (color, depth) {
        (AnsiColor::Default, _) | (_, AnsiColorDepth::Monochrome) => None,
        (AnsiColor::Ansi16(index), AnsiColorDepth::Ansi16) => Some(LoweredColor::Ansi16(index)),
        (AnsiColor::Ansi16(index), AnsiColorDepth::Ansi256) => {
            Some(LoweredColor::Ansi256(ansi16_to_ansi256(index)))
        }
        (AnsiColor::Ansi16(index), AnsiColorDepth::TrueColor) => {
            let (red, green, blue) = ansi16_rgb(index);
            Some(LoweredColor::TrueColor { red, green, blue })
        }
        (AnsiColor::Ansi256(index), AnsiColorDepth::Ansi16) => {
            Some(LoweredColor::Ansi16(nearest_ansi16(xterm_rgb(index))))
        }
        (AnsiColor::Ansi256(index), AnsiColorDepth::Ansi256) => Some(LoweredColor::Ansi256(index)),
        (AnsiColor::Ansi256(index), AnsiColorDepth::TrueColor) => {
            let (red, green, blue) = xterm_rgb(index);
            Some(LoweredColor::TrueColor { red, green, blue })
        }
        (AnsiColor::TrueColor { red, green, blue }, AnsiColorDepth::Ansi16) => {
            Some(LoweredColor::Ansi16(nearest_ansi16((red, green, blue))))
        }
        (AnsiColor::TrueColor { red, green, blue }, AnsiColorDepth::Ansi256) => {
            Some(LoweredColor::Ansi256(nearest_ansi256((red, green, blue))))
        }
        (AnsiColor::TrueColor { red, green, blue }, AnsiColorDepth::TrueColor) => {
            Some(LoweredColor::TrueColor { red, green, blue })
        }
    }
}

fn ansi16_to_ansi256(index: u8) -> u8 {
    if index < 16 { index } else { 15 }
}

fn ansi16_rgb(index: u8) -> (u8, u8, u8) {
    const COLORS: [(u8, u8, u8); 16] = [
        (0, 0, 0),
        (128, 0, 0),
        (0, 128, 0),
        (128, 128, 0),
        (0, 0, 128),
        (128, 0, 128),
        (0, 128, 128),
        (192, 192, 192),
        (128, 128, 128),
        (255, 0, 0),
        (0, 255, 0),
        (255, 255, 0),
        (92, 92, 255),
        (255, 0, 255),
        (0, 255, 255),
        (255, 255, 255),
    ];
    COLORS[usize::from(index % 16)]
}

fn xterm_rgb(index: u8) -> (u8, u8, u8) {
    if index < 16 {
        return ansi16_rgb(index);
    }
    if index < 232 {
        const LEVELS: [u8; 6] = [0, 95, 135, 175, 215, 255];
        let cube = usize::from(index - 16);
        return (LEVELS[cube / 36], LEVELS[(cube % 36) / 6], LEVELS[cube % 6]);
    }
    let level = 8_u16 + u16::from(index.saturating_sub(232)) * 10;
    let level = u8::try_from(level).unwrap_or(u8::MAX);
    (level, level, level)
}

fn nearest_ansi16(color: (u8, u8, u8)) -> u8 {
    let mut best = 0;
    let mut distance = u32::MAX;
    for index in 0..16 {
        let candidate = ansi16_rgb(index);
        let current = color_distance(color, candidate);
        if current < distance {
            distance = current;
            best = index;
        }
    }
    best
}

fn nearest_ansi256(color: (u8, u8, u8)) -> u8 {
    let mut best = 0;
    let mut distance = u32::MAX;
    for index in 0..=255 {
        let candidate = xterm_rgb(index);
        let current = color_distance(color, candidate);
        if current < distance {
            distance = current;
            best = index;
        }
    }
    best
}

fn color_distance(left: (u8, u8, u8), right: (u8, u8, u8)) -> u32 {
    let red = i32::from(left.0) - i32::from(right.0);
    let green = i32::from(left.1) - i32::from(right.1);
    let blue = i32::from(left.2) - i32::from(right.2);
    u32::try_from(red * red + green * green + blue * blue).unwrap_or(u32::MAX)
}

pub(crate) fn render(
    state: &EngineState,
    columns: u16,
    profile: UnicodeProfile,
) -> EngineResult<AnsiFrame> {
    if columns == 0 {
        return Err(EngineError::new(
            EngineErrorKind::InvalidInput,
            "render columns must be greater than zero",
        ));
    }
    let mut lines = Vec::new();
    for root in &state.roots {
        let node = state
            .nodes
            .get(root)
            .ok_or_else(|| EngineError::internal("retained root disappeared during rendering"))?;
        collect_text_lines(state, node, &mut lines, columns, profile)?;
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    if lines.len() > usize::from(u16::MAX) {
        return Err(EngineError::invalid_state("render output has too many rows"));
    }
    let mut ansi = String::with_capacity(
        CLEAR_AND_HOME.len() + lines.len() * usize::from(columns).saturating_add(2),
    );
    ansi.push_str(CLEAR_AND_HOME);
    for line in &lines {
        let clipped = clip_to_columns(line, columns, profile);
        ansi.push_str(&clipped);
        ansi.push_str("\r\n");
    }
    let rows = u16::try_from(lines.len())
        .map_err(|_| EngineError::invalid_state("render output has too many rows"))?;
    Ok(AnsiFrame { ansi, columns, rows, spans: Vec::new() })
}

pub(crate) fn collect_text_lines(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    lines: &mut Vec<String>,
    columns: u16,
    profile: UnicodeProfile,
) -> EngineResult<()> {
    if node.kind == NodeKind::Text || (node.kind == NodeKind::Root && node.text.is_some()) {
        let text = node.text.as_deref().unwrap_or_default();
        let wrapped = crate::line_layout::wrap_text(text, usize::from(columns), profile)
            .map_err(|error| EngineError::invalid_input(error.to_string()))?;
        if wrapped.is_empty() {
            lines.push(String::new());
        } else {
            let wrapped_len = wrapped.len();
            let trailing_empty_line = wrapped_len > 1
                && wrapped.last().is_some_and(|line| line.text.is_empty())
                && wrapped.get(wrapped_len.saturating_sub(2)).is_some_and(|line| line.hard_break);
            lines.extend(wrapped.into_iter().enumerate().filter_map(|(index, line)| {
                if trailing_empty_line && index + 1 == wrapped_len { None } else { Some(line.text) }
            }));
        }
    }
    for child in &node.children {
        let child = state
            .nodes
            .get(child)
            .ok_or_else(|| EngineError::internal("retained child disappeared during rendering"))?;
        collect_text_lines(state, child, lines, columns, profile)?;
    }
    Ok(())
}

fn clip_to_columns(text: &str, columns: u16, profile: UnicodeProfile) -> String {
    let columns = usize::from(columns);
    let mut width: usize = 0;
    let mut line = String::new();
    let segmented = crate::unicode::segment_utf8(text.as_bytes(), profile);
    for cluster in segmented.clusters() {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            break;
        }
        if width.saturating_add(cluster.width) > columns {
            if width == 0 {
                line.push('\u{fffd}');
                width = 1;
            }
            break;
        }
        line.push_str(&cluster.text);
        width = width.saturating_add(cluster.width);
    }
    if width < columns {
        let _ = write!(line, "{}", " ".repeat(columns - width));
    }
    line
}

#[cfg(test)]
mod tests {
    use super::compact_background_style_for_node;
    use crate::node::{NodeKind, RetainedNode};
    use crate::{
        CompositeClip, LayoutRect, PaintSurface, TextLayoutOptions, TextRun, TextRunBuffer,
        TextStyle, VisualLayer, compose, default_unicode_profile,
    };
    use sytui_protocol::{
        BoundedText, HostHandle, NodeGeneration, NodeId, PropertyValue, SessionId,
    };

    fn retained_node(background: Option<&str>, opacity: Option<i64>) -> RetainedNode {
        let mut node = RetainedNode::new(
            HostHandle::new(
                SessionId::new(1).expect("session"),
                NodeId::new(1).expect("node"),
                NodeGeneration::new(1).expect("generation"),
            ),
            NodeKind::View,
            None,
        );
        if let Some(background) = background {
            node.styles.insert(
                String::from("background"),
                PropertyValue::Text(
                    BoundedText::try_from_str(background, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("background"),
                ),
            );
        }
        if let Some(opacity) = opacity {
            node.styles.insert(String::from("opacity"), PropertyValue::Integer(opacity));
        }
        node
    }

    fn frame(text: &str, columns: usize) -> crate::TextFrame {
        let run = TextRun::new(text, TextStyle::new(1)).expect("text run");
        TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(columns, TextLayoutOptions::default())
            .expect("text frame")
    }

    fn underlay_and_overlay(
        background: Option<TextStyle>,
        background_clip: Option<CompositeClip>,
        overlay_text: &str,
    ) -> crate::CompositeFrame {
        let underlay = PaintSurface::new(frame("XY", 2), VisualLayer::Content, 0);
        let mut overlay = PaintSurface::new(frame(overlay_text, 2), VisualLayer::Popover, 1);
        if let Some(background) = background {
            overlay =
                overlay.with_background(LayoutRect { x: 0, y: 0, width: 2, height: 1 }, background);
        }
        if let Some(clip) = background_clip {
            overlay = overlay.with_background_clip(clip);
        }
        compose(2, 1, &[underlay, overlay]).expect("composite")
    }

    #[test]
    fn default_background_clears_monochrome_underlay_and_keeps_overlay_text() {
        let background = compact_background_style_for_node(&retained_node(Some("default"), None))
            .expect("explicit default background");
        let composite = underlay_and_overlay(Some(background), None, "O");
        let screen = composite.screen();

        assert_eq!(screen.text_at(0, 0), Some("O"));
        assert_eq!(screen.text_at(0, 1), None);
    }

    #[test]
    fn absent_transparent_and_inherit_backgrounds_preserve_underlay() {
        for background_value in [None, Some("transparent"), Some("inherit")] {
            let background =
                compact_background_style_for_node(&retained_node(background_value, None));
            let composite = underlay_and_overlay(background, None, "O");
            let screen = composite.screen();

            assert_eq!(screen.text_at(0, 0), Some("O"));
            assert_eq!(screen.text_at(0, 1), Some("Y"));
        }
    }

    #[test]
    fn default_background_respects_clipped_bounds() {
        let background = compact_background_style_for_node(&retained_node(Some("default"), None))
            .expect("explicit default background");
        let clip = CompositeClip::new(1, 0, 1, 1);
        let composite = underlay_and_overlay(Some(background), Some(clip), "");
        let screen = composite.screen();

        assert_eq!(screen.text_at(0, 0), Some("X"));
        assert_eq!(screen.text_at(0, 1), None);
    }

    #[test]
    fn partially_transparent_default_background_does_not_fill_cells() {
        assert!(
            compact_background_style_for_node(&retained_node(Some("default"), Some(127))).is_none()
        );
    }
}
