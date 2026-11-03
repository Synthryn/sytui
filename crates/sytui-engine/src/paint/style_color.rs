use crate::{PaintColor, PaletteColor};

pub(crate) fn resolved_paint_color(value: sytui_protocol::StylePaintColor) -> PaintColor {
    match value {
        sytui_protocol::StylePaintColor::TerminalDefault => PaintColor::terminal_default(),
        sytui_protocol::StylePaintColor::Ansi16(index) => {
            let (red, green, blue) = ansi256_rgb(index);
            PaintColor::rgb(red, green, blue).with_palette(PaletteColor::Ansi16(index))
        }
        sytui_protocol::StylePaintColor::Ansi256(index) => {
            let (red, green, blue) = ansi256_rgb(index);
            PaintColor::rgb(red, green, blue).with_palette(PaletteColor::Ansi256(index))
        }
        sytui_protocol::StylePaintColor::Rgba { red, green, blue, alpha } => {
            PaintColor::rgba(red, green, blue, alpha)
        }
    }
}

pub(crate) fn ansi256_rgb(index: u8) -> (u8, u8, u8) {
    const ANSI16: [(u8, u8, u8); 16] = [
        (0, 0, 0),
        (205, 49, 49),
        (13, 188, 121),
        (229, 229, 16),
        (36, 114, 200),
        (188, 63, 188),
        (17, 168, 205),
        (229, 229, 229),
        (102, 102, 102),
        (241, 76, 76),
        (35, 209, 139),
        (255, 255, 85),
        (59, 142, 234),
        (214, 112, 214),
        (41, 184, 219),
        (255, 255, 255),
    ];
    if let Some(color) = ANSI16.get(usize::from(index)) {
        return *color;
    }
    if index >= 232 {
        let value = 8_u16.saturating_add(u16::from(index - 232).saturating_mul(10));
        let value = u8::try_from(value).unwrap_or(u8::MAX);
        return (value, value, value);
    }
    let value = index - 16;
    let red = value / 36;
    let green = (value % 36) / 6;
    let blue = value % 6;
    let channel = |channel: u8| if channel == 0 { 0 } else { 55 + channel * 40 };
    (channel(red), channel(green), channel(blue))
}

impl From<PaintColor> for sytui_protocol::StylePaintColor {
    fn from(value: PaintColor) -> Self {
        Self::Rgba { red: value.red, green: value.green, blue: value.blue, alpha: value.alpha }
    }
}
