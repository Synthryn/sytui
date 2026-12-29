use super::{AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle};

pub(super) fn style_sequence(style: AnsiStyle, depth: AnsiColorDepth) -> String {
    let style = readable_pair(style, depth);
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
    if style.strikethrough {
        codes.push(String::from("9"));
    }
    if style.conceal {
        codes.push(String::from("8"));
    }
    if depth != AnsiColorDepth::Monochrome {
        codes.push(color_code(style.foreground, false, depth));
        codes.push(color_code(style.background, true, depth));
    }
    format!("\x1b[{}m", codes.join(";"))
}

/// A selected cell takes the selection pair and keeps bold and italic; without colors it is shown
/// in reverse video.
pub(super) fn ansi_patch_style(
    mut style: AnsiStyle,
    selected: bool,
    options: &AnsiEncodeOptions,
) -> AnsiStyle {
    if !selected {
        return style;
    }
    let depth = options.capabilities.color_depth;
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
/// together. Such text takes the nearest color that reads on its background.
pub(super) fn readable_pair(mut style: AnsiStyle, depth: AnsiColorDepth) -> AnsiStyle {
    if depth != AnsiColorDepth::Ansi16 {
        return style;
    }
    let (Some(text), Some(behind)) = (ansi_rgb(style.foreground), ansi_rgb(style.background))
    else {
        return style;
    };
    let AnsiColor::Ansi16(background) = lower_color(style.background, depth) else { return style };
    let behind_drawn = ansi16_rgb(background % 16);
    let reads = |index: u8| contrast(ansi16_rgb(index), behind_drawn) >= MIN_PAIR_CONTRAST;
    let drawn = nearest_ansi16(text);
    // A pair authored faint stays faint.
    if reads(drawn) || contrast(text, behind) < MIN_PAIR_CONTRAST {
        return style;
    }
    if let Some(index) = (0..16)
        .filter(|&index| reads(index))
        .min_by_key(|&index| color_distance(text, ansi16_rgb(index)))
    {
        style.foreground = AnsiColor::Ansi16(index);
    }
    style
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

pub(super) fn nearest_ansi16(color: (u8, u8, u8)) -> u8 {
    (0..16).min_by_key(|&index| color_distance(color, ansi16_rgb(index))).unwrap_or(0)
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
