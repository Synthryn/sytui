//! Compact 64-bit cell styles lowered from host values.

use super::{
    AnsiColor, AnsiColorDepth, AnsiStyle, PropertyValue, TextStyle, UnderlineStyle, nearest_ansi16,
    nearest_ansi256,
};

/// Marker used for compact styles lowered directly from retained host values.
///
/// Lets a host send named paint values without building an ANSI style table.
pub const COMPACT_STYLE_MARKER: u64 = 1_u64 << 63;
const COMPACT_INDEXED_COLOR_MASK: u64 = 0x1ff;
const COMPACT_COLOR_FIELD_MASK: u64 = 0x1ff_ffff;
const COMPACT_TRUECOLOR_TAG: u64 = 1_u64 << 24;
const COMPACT_FOREGROUND_SHIFT: u32 = 8;
const COMPACT_BOLD: u64 = 1;
const COMPACT_DIM: u64 = 1 << 1;
const COMPACT_ITALIC: u64 = 1 << 2;
const COMPACT_UNDERLINE: u64 = 1 << 3;
const COMPACT_INVERSE: u64 = 1 << 4;
const COMPACT_CONCEAL: u64 = 1 << 5;
const COMPACT_STRIKETHROUGH: u64 = 1 << 6;
/// The number of SGR `4:n` for an underline that is not straight, above the background colour.
const COMPACT_UNDERLINE_STYLE_SHIFT: u32 = 58;
const COMPACT_UNDERLINE_STYLE_MASK: u64 = 7 << COMPACT_UNDERLINE_STYLE_SHIFT;
/// Everything but the colours.
const COMPACT_ATTRIBUTES: u64 =
    ((1 << COMPACT_FOREGROUND_SHIFT) - 1) | COMPACT_UNDERLINE_STYLE_MASK;
const COMPACT_BACKGROUND_SHIFT: u32 = 33;
const COMPACT_BACKGROUND_MASK: u64 = COMPACT_COLOR_FIELD_MASK << COMPACT_BACKGROUND_SHIFT;
const COMPACT_INDEXED_BACKGROUND_SHIFT: u32 = 17;
const COMPACT_INDEXED_BACKGROUND_MASK: u64 =
    COMPACT_INDEXED_COLOR_MASK << COMPACT_INDEXED_BACKGROUND_SHIFT;

// Each compact color field is 25 bits: one tag bit distinguishes a full RGB
// payload from the indexed ANSI16/ANSI256 code in the low nine bits.

/// Terminal color packed into a compact cell representation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompactColor {
    /// The terminal default color.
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

/// Pack an emphasis list and two compact colors into one compact text style.
#[must_use]
pub fn compact_style_from_parts(
    emphasis: Option<&str>,
    foreground: CompactColor,
    background: CompactColor,
) -> TextStyle {
    let mut id = COMPACT_STYLE_MARKER | compact_attributes(emphasis);
    id |= compact_color_field(foreground) << COMPACT_FOREGROUND_SHIFT;
    id |= compact_color_field(background) << COMPACT_BACKGROUND_SHIFT;
    if id == COMPACT_STYLE_MARKER { TextStyle::default() } else { TextStyle::new(id) }
}

/// Text-sizing attribute bit: the grapheme is drawn as a 2x2 block (Kitty OSC 66, `s=2`). It is
/// not an SGR attribute, so no terminal style carries it.
const COMPACT_TEXT_SCALE2: u64 = 1 << 7;

/// The same compact style marked as drawn at twice the scale.
#[must_use]
pub const fn with_text_scale2(style: TextStyle) -> TextStyle {
    let id = if style.id() == 0 { COMPACT_STYLE_MARKER } else { style.id() };
    if id & COMPACT_STYLE_MARKER == 0 { style } else { style.with_id(id | COMPACT_TEXT_SCALE2) }
}

/// The same style drawn at the normal size.
#[must_use]
pub const fn without_text_scale(style: TextStyle) -> TextStyle {
    if style.id() & COMPACT_STYLE_MARKER == 0 {
        style
    } else {
        style.with_id(style.id() & !COMPACT_TEXT_SCALE2)
    }
}

/// Attribute bit of a word that a picture of its text covers. No terminal style carries it.
const COMPACT_HIDDEN_WORD: u64 = 1 << 61;

/// The style of a word hidden under its picture on cells that show `ink`: it keeps its link and
/// background, and its letters have the colour behind them.
pub(crate) fn hidden_word(style: TextStyle, [red, green, blue]: [u8; 3]) -> TextStyle {
    let background = style.id() & COMPACT_BACKGROUND_MASK;
    let ink = compact_color_field(CompactColor::TrueColor { red, green, blue });
    style.with_id(
        COMPACT_STYLE_MARKER | COMPACT_HIDDEN_WORD | background | (ink << COMPACT_FOREGROUND_SHIFT),
    )
}

pub(super) const fn is_hidden_word(style: TextStyle) -> bool {
    style.id() & (COMPACT_STYLE_MARKER | COMPACT_HIDDEN_WORD)
        == COMPACT_STYLE_MARKER | COMPACT_HIDDEN_WORD
}

/// Whether a picture draws the text of a cell in `style`.
pub(crate) const fn is_concealed(style: TextStyle) -> bool {
    style.id() & (COMPACT_STYLE_MARKER | COMPACT_CONCEAL) == COMPACT_STYLE_MARKER | COMPACT_CONCEAL
}

/// Cells per side one grapheme of `style` spans: 2 for [`with_text_scale2`], otherwise 1.
#[must_use]
pub const fn text_scale(style: TextStyle) -> usize {
    let id = style.id();
    if id & COMPACT_STYLE_MARKER != 0 && id & COMPACT_TEXT_SCALE2 != 0 { 2 } else { 1 }
}

// Conceal drops reverse video, which would still show a block of foreground, and the rules,
// which the glyph surface draws at the glyphs' width while a terminal rule fills the cell.
pub(crate) const fn concealed(style: TextStyle) -> TextStyle {
    if style.id() == 0 {
        style.with_id(COMPACT_STYLE_MARKER | COMPACT_CONCEAL)
    } else if style.id() & COMPACT_STYLE_MARKER == 0 {
        style
    } else {
        let rules = COMPACT_INVERSE
            | COMPACT_UNDERLINE
            | COMPACT_UNDERLINE_STYLE_MASK
            | COMPACT_STRIKETHROUGH;
        style.with_id(style.id() & !rules | COMPACT_CONCEAL)
    }
}

/// The same compact style without inverse video.
pub(crate) const fn without_inverse(style: TextStyle) -> TextStyle {
    if style.id() & COMPACT_STYLE_MARKER == 0 {
        style
    } else {
        style.with_id(style.id() & !COMPACT_INVERSE)
    }
}

/// The same compact style without its own background: the cell shows the color beneath it.
pub(crate) const fn without_background(style: TextStyle) -> TextStyle {
    let id = style.id();
    if id & COMPACT_STYLE_MARKER == 0 {
        style
    } else if compact_uses_new_layout(id) {
        style.with_id(id & !COMPACT_BACKGROUND_MASK)
    } else {
        style.with_id(id & !COMPACT_INDEXED_BACKGROUND_MASK)
    }
}

/// The compact style that paints `palette` as a background or foreground, when
/// it names a palette entry (`default` is the absence of a color, not an entry).
#[must_use]
pub fn compact_palette_style(palette: crate::PaletteColor, background: bool) -> Option<TextStyle> {
    let color = match palette {
        crate::PaletteColor::Default => return None,
        crate::PaletteColor::Ansi16(index) => CompactColor::Ansi16(index),
        crate::PaletteColor::Ansi256(index) => CompactColor::Ansi256(index),
    };
    let shift = if background { COMPACT_BACKGROUND_SHIFT } else { COMPACT_FOREGROUND_SHIFT };
    Some(TextStyle::new(COMPACT_STYLE_MARKER | (compact_color_field(color) << shift)))
}

/// A compact style that swaps the default foreground and background.
#[must_use]
pub const fn compact_reverse_style() -> TextStyle {
    TextStyle::new(COMPACT_STYLE_MARKER | COMPACT_INVERSE)
}

/// A compact style painting an opaque RGB color as the background or foreground,
/// quantized to the palette of the output's color depth so the screen holds
/// what the terminal shows.
#[must_use]
pub fn compact_rgb_style(
    red: u8,
    green: u8,
    blue: u8,
    background: bool,
    depth: AnsiColorDepth,
) -> TextStyle {
    let field = compact_color_field(quantized_color((red, green, blue), depth));
    let shift = if background { COMPACT_BACKGROUND_SHIFT } else { COMPACT_FOREGROUND_SHIFT };
    TextStyle::new(COMPACT_STYLE_MARKER | (field << shift))
}

/// Blend a compact style's colors toward an opaque backdrop, as a translucent
/// group composites its content. A default foreground fades from `foreground`, the
/// terminal's reported color, and stays as it is when that is unknown; palette colors
/// become the RGB they resolve to. Without `background` the style loses its
/// background: an image above the cell holds it.
pub(crate) fn fade_compact_style(
    style: TextStyle,
    backdrop: (u8, u8, u8),
    alpha: u8,
    depth: AnsiColorDepth,
    foreground: Option<(u8, u8, u8)>,
    background: bool,
) -> TextStyle {
    blend_compact_style(style, backdrop, alpha, depth, foreground, |color| {
        if background { blend_color(color, backdrop, alpha, depth) } else { CompactColor::Default }
    })
}

/// What still shows through a veil, of 255, when it reads as a dimmed page: with less the page is
/// meant to be black, with more white is at least a dark grey by itself.
const DIMMED: std::ops::Range<u8> = 32..64;

/// [`fade_compact_style`] under a veil that fills the cells. In sixteen colors a page dimmed by a
/// dark veil rounds to black, which hides its black text and looks like an empty screen: what was
/// not black is dark grey then.
pub(crate) fn veil_filled_style(
    style: TextStyle,
    backdrop: (u8, u8, u8),
    alpha: u8,
    depth: AnsiColorDepth,
    foreground: Option<(u8, u8, u8)>,
) -> TextStyle {
    blend_compact_style(style, backdrop, alpha, depth, foreground, |color| {
        let blended = blend_color(color, backdrop, alpha, depth);
        let was_black = super::ansi_rgb(color).is_none_or(|rgb| nearest_ansi16(rgb) == 0);
        if depth == AnsiColorDepth::Ansi16
            && DIMMED.contains(&alpha)
            && blended == CompactColor::Ansi16(0)
            && !was_black
        {
            CompactColor::Ansi16(8)
        } else {
            blended
        }
    })
}

/// Blend only a compact style's foreground toward `backdrop`, as a translucent veil drawn
/// over the glyph composites it. The background stays: the veil's image above the cell
/// already covers it.
pub(crate) fn veil_compact_style(
    style: TextStyle,
    backdrop: (u8, u8, u8),
    alpha: u8,
    depth: AnsiColorDepth,
    foreground: Option<(u8, u8, u8)>,
) -> TextStyle {
    blend_compact_style(style, backdrop, alpha, depth, foreground, |color| match color {
        AnsiColor::Default => CompactColor::Default,
        AnsiColor::Ansi16(index) => CompactColor::Ansi16(index),
        AnsiColor::Ansi256(index) => CompactColor::Ansi256(index),
        AnsiColor::TrueColor { red, green, blue } => CompactColor::TrueColor { red, green, blue },
    })
}

fn blend_compact_style(
    style: TextStyle,
    backdrop: (u8, u8, u8),
    alpha: u8,
    depth: AnsiColorDepth,
    default_foreground: Option<(u8, u8, u8)>,
    background: impl FnOnce(AnsiColor) -> CompactColor,
) -> TextStyle {
    // At full strength nothing blends, so a default color keeps following the terminal's.
    let default_foreground = default_foreground.filter(|_| alpha != u8::MAX);
    let id = match style.id() {
        0 if default_foreground.is_some() => COMPACT_STYLE_MARKER,
        id => id,
    };
    let Some(ansi) = compact_style(id) else { return style };
    let foreground = match (ansi.foreground, default_foreground) {
        (AnsiColor::Default, Some(color)) => faded_color(color, backdrop, alpha, depth),
        (color, _) => blend_color(color, backdrop, alpha, depth),
    };
    let background_field = background(ansi.background);
    if foreground.is_default() && ansi.background == AnsiColor::Default {
        return style;
    }
    let attributes = id & COMPACT_ATTRIBUTES;
    style.with_id(
        COMPACT_STYLE_MARKER
            | attributes
            | (compact_color_field(foreground) << COMPACT_FOREGROUND_SHIFT)
            | (compact_color_field(background_field) << COMPACT_BACKGROUND_SHIFT),
    )
}

fn blend_color(
    color: AnsiColor,
    backdrop: (u8, u8, u8),
    alpha: u8,
    depth: AnsiColorDepth,
) -> CompactColor {
    match color {
        AnsiColor::Default => CompactColor::Default,
        AnsiColor::Ansi16(index) | AnsiColor::Ansi256(index) => {
            let (red, green, blue) = crate::style_color::ansi256_rgb(index);
            faded_color((red, green, blue), backdrop, alpha, depth)
        }
        AnsiColor::TrueColor { red, green, blue } => {
            faded_color((red, green, blue), backdrop, alpha, depth)
        }
    }
}

fn faded_color(
    color: (u8, u8, u8),
    backdrop: (u8, u8, u8),
    alpha: u8,
    depth: AnsiColorDepth,
) -> CompactColor {
    let mix = |over: u8, under: u8| {
        let alpha = u16::from(alpha);
        let blended = (u16::from(over) * alpha + u16::from(under) * (255 - alpha) + 127) / 255;
        u8::try_from(blended).unwrap_or(u8::MAX)
    };
    quantized_color(
        (mix(color.0, backdrop.0), mix(color.1, backdrop.1), mix(color.2, backdrop.2)),
        depth,
    )
}

/// An RGB color as the output's color depth can show it. The ANSI encoder
/// lowers an RGB color the same way, so the screen and the bytes agree.
fn quantized_color(color: (u8, u8, u8), depth: AnsiColorDepth) -> CompactColor {
    match depth {
        AnsiColorDepth::Ansi16 => CompactColor::Ansi16(nearest_ansi16(color)),
        AnsiColorDepth::Ansi256 => CompactColor::Ansi256(nearest_ansi256(color)),
        AnsiColorDepth::TrueColor | AnsiColorDepth::Monochrome => {
            CompactColor::TrueColor { red: color.0, green: color.1, blue: color.2 }
        }
    }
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
        id &= !COMPACT_INDEXED_BACKGROUND_MASK;
        id |= compact_color_field(background) << COMPACT_INDEXED_BACKGROUND_SHIFT;
    }
    style.with_id(id)
}

fn compact_attributes(emphasis: Option<&str>) -> u64 {
    let mut attributes = 0;
    let underline = |style: UnderlineStyle| {
        COMPACT_UNDERLINE | u64::from(style.sgr()) << COMPACT_UNDERLINE_STYLE_SHIFT
    };
    if let Some(emphasis) = emphasis {
        for value in emphasis.split_ascii_whitespace() {
            match value {
                "bold" => attributes |= COMPACT_BOLD,
                "dim" => attributes |= COMPACT_DIM,
                "italic" => attributes |= COMPACT_ITALIC,
                "underline" => attributes |= COMPACT_UNDERLINE,
                "underline-double" => attributes |= underline(UnderlineStyle::Double),
                "underline-wavy" => attributes |= underline(UnderlineStyle::Wavy),
                "underline-dotted" => attributes |= underline(UnderlineStyle::Dotted),
                "underline-dashed" => attributes |= underline(UnderlineStyle::Dashed),
                "strikethrough" | "line-through" => attributes |= COMPACT_STRIKETHROUGH,
                "reverse" | "inverse" => attributes |= COMPACT_INVERSE,
                _ => {}
            }
        }
    }
    attributes
}

/// The channels of a `truecolor:rrggbb` or `truecolor:rrggbbaa` color.
#[must_use]
pub fn truecolor_rgba(value: &str) -> Option<(u8, u8, u8, u8)> {
    let normalized = value.to_ascii_lowercase();
    let hex =
        normalized.strip_prefix("truecolor:").or_else(|| normalized.strip_prefix("truecolor-"))?;
    let (red, green, blue) = compact_rgb(hex.get(..6)?)?;
    let alpha = match hex.get(6..)? {
        "" => u8::MAX,
        alpha if alpha.len() == 2 => u8::from_str_radix(alpha, 16).ok()?,
        _ => return None,
    };
    Some((red, green, blue, alpha))
}

/// Return the text of a text property value, or `None` for other kinds.
#[must_use]
pub fn property_text(value: &PropertyValue) -> Option<&str> {
    match value {
        PropertyValue::Text(value) => Some(value.as_str()),
        _ => None,
    }
}

/// The terminal color a CSS color string names; `None` when unrecognised or the default.
#[must_use]
pub fn ansi_text_color(value: &str) -> Option<AnsiColor> {
    compact_color(value).map(ansi_color).filter(|color| *color != AnsiColor::Default)
}

/// Parse a CSS color string into a compact color, or `None` when unrecognised.
pub fn compact_color(value: &str) -> Option<CompactColor> {
    let normalized = value.to_ascii_lowercase();
    let sixteen = normalized.strip_prefix("ansi16:").or_else(|| normalized.strip_prefix("ansi16-"));
    if let Some(index) = sixteen.and_then(|index| index.parse::<u8>().ok()) {
        return (index < 16).then_some(CompactColor::Ansi16(index));
    }
    let named = sixteen.unwrap_or(&normalized);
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
            if let Some((red, green, blue, _)) = truecolor_rgba(&normalized) {
                return Some(CompactColor::TrueColor { red, green, blue });
            }
            return normalized
                .strip_prefix("rgb:")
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

fn indexed_color(code: u16) -> CompactColor {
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

const fn compact_uses_new_layout(id: u64) -> bool {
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
    indexed_color(u16::try_from(field & COMPACT_INDEXED_COLOR_MASK).unwrap_or(0))
}

/// The background a cell style paints, for output that must repeat it outside the cell stream.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CellBackground {
    /// The terminal's own background, or a style this lookup cannot resolve.
    Default,
    /// One of the 256 palette colours.
    Indexed(u8),
    /// A 24-bit colour.
    Rgb(u8, u8, u8),
}

/// Return the background colour `style` paints.
#[must_use]
pub fn cell_background(style: TextStyle) -> CellBackground {
    match compact_background(style.id()) {
        Some((CompactColor::Ansi16(index) | CompactColor::Ansi256(index), _)) => {
            CellBackground::Indexed(index)
        }
        Some((CompactColor::TrueColor { red, green, blue }, _)) => {
            CellBackground::Rgb(red, green, blue)
        }
        Some((CompactColor::Default, _)) | None => CellBackground::Default,
    }
}

impl CellBackground {
    /// The colour in 24 bits; `None` for the terminal's own.
    #[must_use]
    pub fn rgb(self) -> Option<[u8; 3]> {
        match self {
            Self::Default => None,
            Self::Indexed(index) => super::ansi_rgb(AnsiColor::Ansi256(index)).map(Into::into),
            Self::Rgb(red, green, blue) => Some([red, green, blue]),
        }
    }
}

impl crate::ScreenBuffer {
    /// Whether a cell of the screen is filled with `color`, by itself or as a palette entry.
    #[must_use]
    pub fn shows_background(&self, color: [u8; 3]) -> bool {
        self.cells().iter().any(|cell| cell_background(cell.style()).rgb() == Some(color))
    }
}

fn compact_background(id: u64) -> Option<(CompactColor, bool)> {
    if id & COMPACT_STYLE_MARKER == 0 {
        return None;
    }
    let new_layout = compact_uses_new_layout(id);
    let field = if new_layout {
        (id >> COMPACT_BACKGROUND_SHIFT) & COMPACT_COLOR_FIELD_MASK
    } else {
        (id >> COMPACT_INDEXED_BACKGROUND_SHIFT) & COMPACT_INDEXED_COLOR_MASK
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

/// How one screen cell's style id is encoded, for opt-in frame inspection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CompactStyleClass {
    /// No style.
    Default,
    /// A host style table entry rather than a compact marker style.
    Table,
    /// A compact marker style and which colors it sets.
    Compact { foreground: bool, background: bool },
}

pub(crate) fn compact_style_class(style: TextStyle) -> CompactStyleClass {
    if style.id() == 0 {
        return CompactStyleClass::Default;
    }
    match compact_style(style.id()) {
        None => CompactStyleClass::Table,
        Some(ansi) => CompactStyleClass::Compact {
            foreground: ansi.foreground != AnsiColor::Default,
            background: ansi.background != AnsiColor::Default,
        },
    }
}

/// The compact style with the palette entry `index` as its foreground.
pub(super) fn with_foreground(style: TextStyle, index: u8) -> TextStyle {
    let id = style.id();
    let Some((background, _)) = compact_background(id) else { return style };
    let attributes = id & COMPACT_ATTRIBUTES;
    style.with_id(
        COMPACT_STYLE_MARKER
            | attributes
            | (compact_color_field(CompactColor::Ansi16(index)) << COMPACT_FOREGROUND_SHIFT)
            | (compact_color_field(background) << COMPACT_BACKGROUND_SHIFT),
    )
}

/// What a cell of `style` shows when it prints a blank: its background and whether its glyph is
/// concealed. `None` when a blank shows more than that, or the style is defined by a host table.
pub(crate) fn blank_look(style: TextStyle) -> Option<(AnsiColor, bool)> {
    if style.id() == 0 {
        return Some((AnsiColor::Default, false));
    }
    let decoded = compact_style(style.id())?;
    (!decoded.reverse && decoded.underline.is_none() && !decoded.strikethrough)
        .then_some((decoded.background, decoded.conceal))
}

pub(super) fn compact_style(id: u64) -> Option<AnsiStyle> {
    if id & COMPACT_STYLE_MARKER == 0 {
        return None;
    }
    let foreground =
        compact_color_from_field((id >> COMPACT_FOREGROUND_SHIFT) & COMPACT_COLOR_FIELD_MASK);
    let background = if compact_uses_new_layout(id) {
        compact_color_from_field((id >> COMPACT_BACKGROUND_SHIFT) & COMPACT_COLOR_FIELD_MASK)
    } else {
        compact_color_from_field(
            (id >> COMPACT_INDEXED_BACKGROUND_SHIFT) & COMPACT_INDEXED_COLOR_MASK,
        )
    };
    Some(AnsiStyle {
        bold: id & COMPACT_BOLD != 0,
        dim: id & COMPACT_DIM != 0,
        italic: id & COMPACT_ITALIC != 0,
        underline: (id & COMPACT_UNDERLINE != 0).then(|| {
            UnderlineStyle::from_sgr(
                (id & COMPACT_UNDERLINE_STYLE_MASK) >> COMPACT_UNDERLINE_STYLE_SHIFT,
            )
        }),
        reverse: id & COMPACT_INVERSE != 0,
        strikethrough: id & COMPACT_STRIKETHROUGH != 0,
        conceal: id & COMPACT_CONCEAL != 0,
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
