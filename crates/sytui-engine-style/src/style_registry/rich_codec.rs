//! Binary codec for gradient, shadow and color values in registry packets.

use super::catalog::{MAX_STYLE_PROPERTY_NAME_BYTES, StyleRegistryError, StyleSemanticColor};
use super::io::Reader;
use super::rich_values::{StyleGradient, StyleGradientStop, StylePaintColor, StyleShadow};
use super::validation::{invalid_encoding, limit_error, validate_token_name};
use crate::{PaintColor, PaintPoint};

pub(crate) fn write_gradient(mut write: impl FnMut(&[u8]), value: Option<&StyleGradient>) {
    let Some(value) = value else {
        write(&[0]);
        return;
    };
    write(&[1]);
    write(&u16::try_from(value.stops().len()).unwrap_or(u16::MAX).to_le_bytes());
    for stop in value.stops() {
        write(&stop.position().to_le_bytes());
        write_color(&mut write, stop.color());
    }
}

pub(crate) fn write_shadow(mut write: impl FnMut(&[u8]), value: Option<&StyleShadow>) {
    let Some(value) = value else {
        write(&[0]);
        return;
    };
    write(&[1]);
    write(&value.offset().x.to_le_bytes());
    write(&value.offset().y.to_le_bytes());
    write(&value.blur_radius().to_le_bytes());
    write(&value.spread().to_le_bytes());
    write_color(&mut write, value.color());
}

fn write_color(write: &mut impl FnMut(&[u8]), color: &StylePaintColor) {
    match color {
        StylePaintColor::Rgba(value) => {
            write(&[2, value.red, value.green, value.blue, value.alpha]);
        }
        StylePaintColor::Semantic(value) => match value {
            StyleSemanticColor::TerminalDefault => write(&[0]),
            StyleSemanticColor::Token(token) => {
                write(&[1]);
                write(&u32::try_from(token.len()).unwrap_or(u32::MAX).to_le_bytes());
                write(token.as_bytes());
            }
            StyleSemanticColor::Ansi16(index) => write(&[3, *index]),
            StyleSemanticColor::Ansi256(index) => write(&[4, *index]),
        },
    }
}

pub(crate) fn gradient_size(value: Option<&StyleGradient>) -> usize {
    value.map_or(1, |value| {
        3 + value.stops().iter().map(|stop| 2 + color_size(stop.color())).sum::<usize>()
    })
}

pub(crate) fn shadow_size(value: Option<&StyleShadow>) -> usize {
    value.map_or(1, |value| 17 + color_size(value.color()))
}

fn color_size(color: &StylePaintColor) -> usize {
    match color {
        StylePaintColor::Rgba(_) => 5,
        StylePaintColor::Semantic(StyleSemanticColor::TerminalDefault) => 1,
        StylePaintColor::Semantic(StyleSemanticColor::Token(token)) => 5 + token.len(),
        StylePaintColor::Semantic(
            StyleSemanticColor::Ansi16(_) | StyleSemanticColor::Ansi256(_),
        ) => 2,
    }
}

pub(crate) fn read_gradient(
    bytes: &[u8],
    maximum: usize,
) -> Result<(Option<StyleGradient>, usize), StyleRegistryError> {
    let mut reader = Reader::new(bytes);
    if !presence(&mut reader)? {
        return Ok((None, reader.position()));
    }
    let count = usize::from(reader.u16()?);
    if count == 0 || count > sytui_protocol::MAX_STYLE_PAINT_STOPS {
        return Err(limit_error("rich gradient stop count is outside 1..=256"));
    }
    let start = reader.position();
    let mut previous = 0;
    for index in 0..count {
        let position = read_position(&mut reader)?;
        if index != 0 && position < previous {
            return Err(invalid_encoding("rich gradient stops are descending"));
        }
        previous = position;
        read_color(&mut reader)?;
    }
    let end = reader.position();
    if end > maximum {
        return Err(limit_error("rich gradient exceeds its encoded byte limit"));
    }
    // The complete borrowed value is validated before allocating stops or tokens.
    let mut reader = Reader::new(&bytes[start..end]);
    let mut stops = Vec::with_capacity(count);
    for _ in 0..count {
        let position = read_position(&mut reader)?;
        stops.push(StyleGradientStop::try_new(position, read_color(&mut reader)?.into_owned())?);
    }
    Ok((Some(StyleGradient::try_new(stops)?), end))
}

pub(crate) fn read_shadow(
    bytes: &[u8],
    maximum: usize,
) -> Result<(Option<StyleShadow>, usize), StyleRegistryError> {
    let mut reader = Reader::new(bytes);
    if !presence(&mut reader)? {
        return Ok((None, reader.position()));
    }
    let x = read_i32(&mut reader)?;
    let y = read_i32(&mut reader)?;
    let blur = reader.u32()?;
    let spread = reader.u32()?;
    // Validate geometry before materializing a possible token string.
    sytui_protocol::StyleShadowValue::new(
        x,
        y,
        blur,
        spread,
        sytui_protocol::StylePaintColor::TerminalDefault,
    )
    .map_err(|error| invalid_encoding(error.to_string()))?;
    let color = read_color(&mut reader)?;
    if reader.position() > maximum {
        return Err(limit_error("rich shadow exceeds its encoded byte limit"));
    }
    let color = color.into_owned();
    Ok((Some(StyleShadow::try_new(PaintPoint::new(x, y), blur, spread, color)?), reader.position()))
}

fn presence(reader: &mut Reader<'_>) -> Result<bool, StyleRegistryError> {
    match reader.u8()? {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(invalid_encoding("rich presence tag is invalid")),
    }
}

fn read_position(reader: &mut Reader<'_>) -> Result<u16, StyleRegistryError> {
    let position = reader.u16()?;
    if position > sytui_protocol::MAX_STYLE_PAINT_POSITION {
        return Err(invalid_encoding("rich gradient position is outside 0..=10000"));
    }
    Ok(position)
}

fn read_i32(reader: &mut Reader<'_>) -> Result<i32, StyleRegistryError> {
    let bytes = reader.take(4)?;
    Ok(i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

enum BorrowedColor<'a> {
    Value(StylePaintColor),
    Token(&'a str),
}

impl BorrowedColor<'_> {
    fn into_owned(self) -> StylePaintColor {
        match self {
            Self::Value(value) => value,
            Self::Token(token) => {
                StylePaintColor::Semantic(StyleSemanticColor::Token(token.to_owned()))
            }
        }
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn read_color<'a>(reader: &mut Reader<'a>) -> Result<BorrowedColor<'a>, StyleRegistryError> {
    let color = match reader.u8()? {
        0 => StylePaintColor::Semantic(StyleSemanticColor::TerminalDefault),
        1 => {
            let length = usize::try_from(reader.u32()?)
                .map_err(|_| limit_error("rich token length overflowed"))?;
            if length > MAX_STYLE_PROPERTY_NAME_BYTES {
                return Err(limit_error("rich token exceeds its byte bound"));
            }
            let token = std::str::from_utf8(reader.take(length)?)
                .map_err(|_| invalid_encoding("rich token is not UTF-8"))?;
            validate_token_name(token)?;
            return Ok(BorrowedColor::Token(token));
        }
        2 => StylePaintColor::Rgba(PaintColor::rgba(
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
            reader.u8()?,
        )),
        3 => StylePaintColor::Semantic(StyleSemanticColor::Ansi16(reader.u8()?)),
        4 => StylePaintColor::Semantic(StyleSemanticColor::Ansi256(reader.u8()?)),
        _ => return Err(invalid_encoding("rich color tag is invalid")),
    };
    color.validate()?;
    Ok(BorrowedColor::Value(color))
}
