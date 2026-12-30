//! SGR sequences for a style, with colours lowered to the terminal's depth and kept readable.

use super::{
    AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, CLEAR_AND_HOME, RESET_STYLE,
    UnderlineStyle, UnderlineSupport,
};

pub(super) fn style_sequence(style: AnsiStyle, depth: AnsiColorDepth) -> String {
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
    if style.underline.is_some() {
        codes.push(String::from("4"));
    }
    if style.reverse {
        codes.push(String::from("7"));
    }
    if style.strikethrough {
        codes.push(String::from("9"));
    }
    if style.conceal {
        codes.push(String::from("8"));
    }
    let mut sequence = String::new();
    push_underline_style(&mut sequence, &mut codes, style.underline);
    if depth != AnsiColorDepth::Monochrome {
        codes.push(color_code(style.foreground, false, depth));
        codes.push(color_code(style.background, true, depth));
    }
    sequence.push_str(&sgr(&codes));
    sequence
}

/// Writes `codes` and then the style of an underline that is not straight. The colours must follow:
/// a terminal that was trusted wrongly can paint the text black on this attribute, and a colour
/// after it puts that right.
pub(super) fn push_underline_style(
    sequence: &mut String,
    codes: &mut Vec<String>,
    underline: Option<UnderlineStyle>,
) {
    if let Some(style) = underline.filter(|style| *style != UnderlineStyle::Solid) {
        sequence.push_str(&sgr(codes));
        codes.clear();
        sequence.push_str("\x1b[4:");
        sequence.push(char::from(b'0' + style.sgr()));
        sequence.push('m');
    }
}

/// Clear the screen, name the page's background and take it back at once: no cell is written in it.
pub(super) fn push_clear(output: &mut String, options: &AnsiEncodeOptions) {
    output.push_str(CLEAR_AND_HOME);
    let depth = options.capabilities.color_depth;
    if let Some(canvas) = options.canvas.filter(|_| depth != AnsiColorDepth::Monochrome) {
        output.push_str(&sgr(&[color_code(beside_own(canvas, options), true, depth)]));
        output.push_str(RESET_STYLE);
    }
}

/// Some terminals drop a style sequence with more parameters than this.
const MAX_SGR_PARAMETERS: usize = 10;

/// The SGR sequences setting `codes`, each with at most [`MAX_SGR_PARAMETERS`] parameters. A
/// code is never split: a colour's parameters belong together.
pub(super) fn sgr(codes: &[String]) -> String {
    let mut sequences = String::new();
    let mut used = 0;
    for code in codes {
        let parameters = 1 + code.matches(';').count();
        if used > 0 && used + parameters <= MAX_SGR_PARAMETERS {
            sequences.push(';');
        } else {
            sequences.push_str(if used > 0 { "m\x1b[" } else { "\x1b[" });
            used = 0;
        }
        sequences.push_str(code);
        used += parameters;
    }
    sequences.push('m');
    sequences
}

pub(crate) fn draws_shapes(text: &str) -> bool {
    text.chars().next().is_some_and(|first| {
        matches!(first, '\u{2500}'..='\u{259f}' | '\u{2800}'..='\u{28ff}' | '\u{1fb00}'..='\u{1fbff}')
    })
}

/// `color` with one channel moved by one level, which nobody can see.
#[must_use]
pub const fn one_level_off([red, green, blue]: [u8; 3]) -> [u8; 3] {
    [red, green, if blue == u8::MAX { blue - 1 } else { blue + 1 }]
}

/// The style the terminal is sent for a cell. A terminal with a translucent window shows the
/// desktop through every cell in its own background colour, also where the app chose that colour
/// or a palette entry that is sent as it, so such a cell is sent one level off.
pub(super) fn ansi_patch_style(
    style: AnsiStyle,
    selected: bool,
    options: &AnsiEncodeOptions,
) -> AnsiStyle {
    let mut style = shown_style(style, selected, options);
    let shown = if style.reverse { &mut style.foreground } else { &mut style.background };
    *shown = beside_own(*shown, options);
    style
}

/// `background`, or the colour beside it where it is the terminal's own.
fn beside_own(background: AnsiColor, options: &AnsiEncodeOptions) -> AnsiColor {
    if let Some(own) = options.own_background
        && options.capabilities.color_depth == AnsiColorDepth::TrueColor
        && ansi_rgb(background) == Some(own.into())
    {
        let [red, green, blue] = one_level_off(own);
        return AnsiColor::TrueColor { red, green, blue };
    }
    background
}

/// A selected cell takes the selection pair and keeps bold and italic; without colors it is shown
/// in reverse video. An underline the terminal cannot style is straight.
fn shown_style(mut style: AnsiStyle, selected: bool, options: &AnsiEncodeOptions) -> AnsiStyle {
    let depth = options.capabilities.color_depth;
    if options.capabilities.underlines == UnderlineSupport::Straight
        || depth == AnsiColorDepth::Monochrome
    {
        style.underline = style.underline.map(|_| UnderlineStyle::Solid);
    }
    if !selected {
        return style;
    }
    if depth == AnsiColorDepth::Monochrome {
        style.reverse = true;
        return style;
    }
    let background = lower_color(options.selection_colors.background, depth);
    let mut foreground = lower_color(options.selection_colors.foreground, depth);
    // Sixteen colors can round both halves of the pair to one.
    if foreground == background {
        let light = matches!(background, AnsiColor::Ansi16(7 | 10 | 11 | 14 | 15));
        foreground = AnsiColor::Ansi16(if light { 0 } else { 15 });
    }
    style.reverse = false;
    style.dim = false;
    style.background = background;
    style.foreground = foreground;
    style
}

/// The least contrast a text and background pair keeps in sixteen colors.
const MIN_PAIR_CONTRAST: f32 = 3.0;

/// Sixteen colors round text and background each on its own, which can bring a readable pair
/// together. Such text takes the bright or normal form of its color if that reads, otherwise black
/// or white. Borders, blocks and braille draw with their two colors as picture cells and keep them.
pub(super) fn readable_pair(mut style: AnsiStyle, text: &str, depth: AnsiColorDepth) -> AnsiStyle {
    if depth != AnsiColorDepth::Ansi16 || style.conceal || draws_shapes(text) {
        return style;
    }
    let (Some(authored), Some(behind)) = (ansi_rgb(style.foreground), ansi_rgb(style.background))
    else {
        return style;
    };
    if let Some(entry) = readable_entry(authored, behind) {
        style.foreground = AnsiColor::Ansi16(entry);
    }
    style
}

/// The palette entry `text` needs to stay readable on `behind` in sixteen colors; `None` when its
/// nearest entry reads, or the pair was authored faint.
pub(super) fn readable_entry(text: (u8, u8, u8), behind: (u8, u8, u8)) -> Option<u8> {
    let behind_drawn = ansi16_rgb(nearest_ansi16(behind));
    let contrast_drawn = |index| contrast(ansi16_rgb(index), behind_drawn);
    let drawn = nearest_ansi16(text);
    // A pair authored faint stays faint.
    if contrast_drawn(drawn) >= MIN_PAIR_CONTRAST || contrast(text, behind) < MIN_PAIR_CONTRAST {
        return None;
    }
    let sibling = drawn ^ 8;
    Some(if contrast_drawn(sibling) >= MIN_PAIR_CONTRAST {
        sibling
    } else if contrast_drawn(0) > contrast_drawn(15) {
        0
    } else {
        15
    })
}

/// The WCAG contrast ratio of two colors.
fn contrast(left: (u8, u8, u8), right: (u8, u8, u8)) -> f32 {
    let luminance = |(red, green, blue): (u8, u8, u8)| {
        let linear = |channel: u8| {
            let value = f32::from(channel) / 255.0;
            if value <= 0.040_45 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
        };
        0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    };
    let (left, right) = (luminance(left), luminance(right));
    (left.max(right) + 0.05) / (left.min(right) + 0.05)
}

/// The RGB a color is drawn in by pixels; `None` for the terminal's default.
#[must_use]
pub fn ansi_rgb(color: AnsiColor) -> Option<(u8, u8, u8)> {
    match color {
        AnsiColor::Default => None,
        AnsiColor::Ansi16(index) => Some(ansi16_rgb(index % 16)),
        AnsiColor::Ansi256(index) => Some(xterm_rgb(index)),
        AnsiColor::TrueColor { red, green, blue } => Some((red, green, blue)),
    }
}

pub(super) fn color_code(color: AnsiColor, background: bool, depth: AnsiColorDepth) -> String {
    let prefix = if background { 48 } else { 38 };
    match lower_color(color, depth) {
        AnsiColor::Default => String::from(if background { "49" } else { "39" }),
        AnsiColor::Ansi16(index) => {
            let index = index % 16;
            let base = if background { 40 } else { 30 };
            if index < 8 { (base + index).to_string() } else { (base + 52 + index).to_string() }
        }
        AnsiColor::Ansi256(index) => format!("{prefix};5;{index}"),
        AnsiColor::TrueColor { red, green, blue } => {
            format!("{prefix};2;{red};{green};{blue}")
        }
    }
}

fn lower_color(color: AnsiColor, depth: AnsiColorDepth) -> AnsiColor {
    match (color, depth) {
        (AnsiColor::Default, _) | (_, AnsiColorDepth::Monochrome) => AnsiColor::Default,
        (AnsiColor::Ansi256(index), AnsiColorDepth::Ansi16) => {
            AnsiColor::Ansi16(nearest_ansi16(xterm_rgb(index)))
        }
        (AnsiColor::Ansi16(index), AnsiColorDepth::Ansi256) => AnsiColor::Ansi256(index.min(15)),
        (AnsiColor::Ansi16(index), AnsiColorDepth::TrueColor) => {
            let (red, green, blue) = ansi16_rgb(index);
            AnsiColor::TrueColor { red, green, blue }
        }
        (AnsiColor::Ansi256(index), AnsiColorDepth::TrueColor) => {
            let (red, green, blue) = xterm_rgb(index);
            AnsiColor::TrueColor { red, green, blue }
        }
        (AnsiColor::TrueColor { red, green, blue }, AnsiColorDepth::Ansi16) => {
            AnsiColor::Ansi16(nearest_ansi16((red, green, blue)))
        }
        (AnsiColor::TrueColor { red, green, blue }, AnsiColorDepth::Ansi256) => {
            AnsiColor::Ansi256(nearest_ansi256((red, green, blue)))
        }
        (AnsiColor::Ansi16(_), AnsiColorDepth::Ansi16)
        | (AnsiColor::Ansi256(_), AnsiColorDepth::Ansi256)
        | (AnsiColor::TrueColor { .. }, AnsiColorDepth::TrueColor) => color,
    }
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

/// The least difference between the strongest and the weakest channel that makes a colour a hue
/// rather than a tinted grey.
const MIN_HUE_SPAN: u8 = 72;

/// The palette entry for `color`: of its hue when it has one, else the nearest of all.
pub(super) fn nearest_ansi16(color: (u8, u8, u8)) -> u8 {
    let nearest = |entries: &[u8]| {
        entries
            .iter()
            .copied()
            .min_by_key(|&index| color_distance(color, ansi16_rgb(index)))
            .unwrap_or(0)
    };
    hue_entry(color).map_or_else(
        || nearest(&[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]),
        |hue| nearest(&[hue, hue | 8]),
    )
}

/// The normal entry (1 to 6) of the hue of `color`; its bits are red, green and blue. The distance
/// to an entry says little about hue: a soft red is nearer to grey than to pure red.
fn hue_entry((red, green, blue): (u8, u8, u8)) -> Option<u8> {
    let least = red.min(green).min(blue);
    let span = red.max(green).max(blue) - least;
    if span < MIN_HUE_SPAN {
        return None;
    }
    // Orange and brown are shades of yellow here: a red one would say error.
    let brown = red > green && green > blue;
    let share = |channel: u8, part: u16| u16::from(channel - least) * part >= u16::from(span);
    Some(
        u8::from(share(red, 2))
            | u8::from(share(green, if brown { 3 } else { 2 })) << 1
            | u8::from(share(blue, 2)) << 2,
    )
}

/// Entries 0 to 15 belong to the user's terminal theme, so their real colours are unknown.
pub(super) fn nearest_ansi256(color: (u8, u8, u8)) -> u8 {
    (16..=255).min_by_key(|&index| color_distance(color, xterm_rgb(index))).unwrap_or(16)
}

fn color_distance(left: (u8, u8, u8), right: (u8, u8, u8)) -> u32 {
    let red = i32::from(left.0) - i32::from(right.0);
    let green = i32::from(left.1) - i32::from(right.1);
    let blue = i32::from(left.2) - i32::from(right.2);
    u32::try_from(red * red + green * green + blue * blue).unwrap_or(u32::MAX)
}
