use super::{AnsiColor, AnsiColorDepth, AnsiStyle};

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

pub(super) fn ansi_patch_style(mut style: AnsiStyle, selected: bool) -> AnsiStyle {
    if selected {
        style.reverse = true;
    }
    style
}

pub(super) fn color_code(color: AnsiColor, background: bool, depth: AnsiColorDepth) -> String {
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

pub(super) fn nearest_ansi16(color: (u8, u8, u8)) -> u8 {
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

pub(super) fn nearest_ansi256(color: (u8, u8, u8)) -> u8 {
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
