use crate::PaintColor;

use super::parsing::{function_parts, parse_decimal, parse_integer, parse_scaled};

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn parse_color(value: &str) -> Result<PaintColor, String> {
    for prefix in
        ["ansi16:", "ansi16-", "ansi256:", "ansi256-", "truecolor:", "truecolor-", "rgb:", "rgb-"]
    {
        if let Some(payload) = value.strip_prefix(prefix) {
            if prefix.starts_with("ansi16") {
                return parse_color(payload);
            }
            if prefix.starts_with("ansi256") {
                if payload.is_empty()
                    || (payload.len() > 1 && payload.starts_with('0'))
                    || !payload.bytes().all(|byte| byte.is_ascii_digit())
                {
                    return Err("ansi256 color index is not canonical".to_owned());
                }
                let index = payload
                    .parse::<u16>()
                    .map_err(|_| "ansi256 color index is invalid".to_owned())?;
                if index > 255 {
                    return Err("ansi256 color index is outside 0..=255".to_owned());
                }
                let index = u8::try_from(index)
                    .map_err(|_| "ansi256 color index is outside 0..=255".to_owned())?;
                return Ok(xterm_color(index));
            }
            if payload.len() != 6 {
                return Err("truecolor literals require six hexadecimal digits".to_owned());
            }
            let red = hex_pair(payload.as_bytes()[0], payload.as_bytes()[1])
                .ok_or_else(|| "truecolor red channel is invalid".to_owned())?;
            let green = hex_pair(payload.as_bytes()[2], payload.as_bytes()[3])
                .ok_or_else(|| "truecolor green channel is invalid".to_owned())?;
            let blue = hex_pair(payload.as_bytes()[4], payload.as_bytes()[5])
                .ok_or_else(|| "truecolor blue channel is invalid".to_owned())?;
            return Ok(PaintColor::rgb(red, green, blue));
        }
    }
    if let Some(hex) = value.strip_prefix('#') {
        let bytes = match hex.len() {
            3 | 4 => hex
                .bytes()
                .map(|byte| hex_digit(byte).map(|value| value * 17))
                .collect::<Option<Vec<_>>>(),
            6 | 8 => hex
                .as_bytes()
                .chunks_exact(2)
                .map(|pair| Some(hex_digit(pair[0])? * 16 + hex_digit(pair[1])?))
                .collect::<Option<Vec<_>>>(),
            _ => None,
        }
        .ok_or_else(|| "color hex must use #rgb, #rgba, #rrggbb, or #rrggbbaa".to_owned())?;
        return Ok(match bytes.as_slice() {
            [red, green, blue] => PaintColor::rgb(*red, *green, *blue),
            [red, green, blue, alpha] => PaintColor::rgba(*red, *green, *blue, *alpha),
            _ => return Err("color hex has an invalid channel count".to_owned()),
        });
    }
    if let Some((name, arguments)) = function_parts(value) {
        if name != "rgb" && name != "rgba" {
            return Err("only rgb() and rgba() are admitted color functions".to_owned());
        }
        let (channels, alpha) = color_arguments(arguments)?;
        return Ok(PaintColor::rgba(channels[0], channels[1], channels[2], alpha));
    }
    let normalized = value.to_ascii_lowercase();
    let (red, green, blue) = match normalized.as_str() {
        "black" => (0, 0, 0),
        "red" => (128, 0, 0),
        "green" => (0, 128, 0),
        "yellow" => (128, 128, 0),
        "blue" => (0, 0, 128),
        "magenta" | "purple" => (128, 0, 128),
        "cyan" => (0, 128, 128),
        "white" => (192, 192, 192),
        "bright-black" | "gray" | "grey" => (128, 128, 128),
        "bright-red" => (255, 0, 0),
        "bright-green" => (0, 255, 0),
        "bright-yellow" => (255, 255, 0),
        "bright-blue" => (0, 0, 255),
        "bright-magenta" => (255, 0, 255),
        "bright-cyan" => (0, 255, 255),
        "bright-white" => (255, 255, 255),
        "transparent" => return Ok(PaintColor::rgba(0, 0, 0, 0)),
        _ => return Err("color is not a supported terminal name or literal".to_owned()),
    };
    Ok(PaintColor::rgb(red, green, blue))
}

fn color_arguments(arguments: Vec<String>) -> Result<([u8; 3], u8), String> {
    let values = if arguments.len() == 1 {
        arguments[0]
            .split_ascii_whitespace()
            .flat_map(|value| value.split('/'))
            .map(str::to_owned)
            .collect::<Vec<_>>()
    } else {
        arguments
    };
    if values.len() != 3 && values.len() != 4 {
        return Err("rgb() requires three channels and optional alpha".to_owned());
    }
    let channels = [
        parse_color_channel(&values[0])?,
        parse_color_channel(&values[1])?,
        parse_color_channel(&values[2])?,
    ];
    let alpha = if let Some(value) = values.get(3) { parse_alpha(value)? } else { 255 };
    Ok((channels, alpha))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_color_channel(value: &str) -> Result<u8, String> {
    if let Some(value) = value.strip_suffix('%') {
        let percent = parse_decimal(value, 0)?;
        let scaled = percent
            .checked_mul(255)
            .and_then(|value| value.checked_add(50))
            .ok_or_else(|| "color percentage overflows".to_owned())?
            / 100;
        return u8::try_from(scaled).map_err(|_| "color percentage is outside 0..=100".to_owned());
    }
    let value = parse_integer(value)?;
    u8::try_from(value).map_err(|_| "color channel is outside 0..=255".to_owned())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_alpha(value: &str) -> Result<u8, String> {
    if let Some(value) = value.strip_suffix('%') {
        let percent = parse_decimal(value, 0)?;
        let percent =
            u8::try_from(percent).map_err(|_| "alpha percentage is outside 0..=100".to_owned())?;
        let scaled = (u16::from(percent) * 255 + 50) / 100;
        return u8::try_from(scaled).map_err(|_| "alpha percentage overflows".to_owned());
    }
    if value.contains('.') {
        let scaled = parse_scaled(value, 3)
            .map_err(|_| "alpha decimal must be between 0 and 1".to_owned())?;
        if !(0..=1_000).contains(&scaled) {
            return Err("alpha decimal must be between 0 and 1".to_owned());
        }
        return u8::try_from(
            scaled
                .checked_mul(255)
                .and_then(|value| value.checked_add(500))
                .ok_or_else(|| "alpha decimal overflows".to_owned())?
                / 1_000,
        )
        .map_err(|_| "alpha decimal must be between 0 and 1".to_owned());
    }
    let value = parse_integer(value)?;
    u8::try_from(value).map_err(|_| "alpha is outside 0..=255".to_owned())
}

fn hex_digit(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn hex_pair(high: u8, low: u8) -> Option<u8> {
    Some(hex_digit(high)? * 16 + hex_digit(low)?)
}

pub(crate) fn xterm_color(index: u8) -> PaintColor {
    match index {
        0 => PaintColor::rgb(0, 0, 0),
        1 => PaintColor::rgb(128, 0, 0),
        2 => PaintColor::rgb(0, 128, 0),
        3 => PaintColor::rgb(128, 128, 0),
        4 => PaintColor::rgb(0, 0, 128),
        5 => PaintColor::rgb(128, 0, 128),
        6 => PaintColor::rgb(0, 128, 128),
        7 => PaintColor::rgb(192, 192, 192),
        8 => PaintColor::rgb(128, 128, 128),
        9 => PaintColor::rgb(255, 0, 0),
        10 => PaintColor::rgb(0, 255, 0),
        11 => PaintColor::rgb(255, 255, 0),
        12 => PaintColor::rgb(0, 0, 255),
        13 => PaintColor::rgb(255, 0, 255),
        14 => PaintColor::rgb(0, 255, 255),
        15 => PaintColor::rgb(255, 255, 255),
        16..=231 => {
            let index = index - 16;
            let red = color_cube_component(index / 36);
            let green = color_cube_component((index / 6) % 6);
            let blue = color_cube_component(index % 6);
            PaintColor::rgb(red, green, blue)
        }
        232..=255 => {
            let gray = 8 + (index - 232) * 10;
            PaintColor::rgb(gray, gray, gray)
        }
    }
}

fn color_cube_component(value: u8) -> u8 {
    if value == 0 { 0 } else { 55 + value * 40 }
}
