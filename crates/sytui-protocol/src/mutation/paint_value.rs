use alloc::vec::Vec;

use super::model::MUTATION_TAG_SET_STYLE;
use super::wire_read::{read_u16, read_u32, take};
use crate::{
    CodecError, MAX_STYLE_PAINT_STOPS, ProtocolError, StyleGradientStop, StyleGradientValue,
    StylePaintColor, StyleShadowValue,
};

fn color_size(color: StylePaintColor) -> usize {
    match color {
        StylePaintColor::TerminalDefault => 1,
        StylePaintColor::Ansi16(_) | StylePaintColor::Ansi256(_) => 2,
        StylePaintColor::Rgba { .. } => 5,
    }
}

fn put_color(bytes: &mut Vec<u8>, color: StylePaintColor) {
    match color {
        StylePaintColor::TerminalDefault => bytes.push(0),
        StylePaintColor::Ansi16(index) => bytes.extend_from_slice(&[1, index]),
        StylePaintColor::Ansi256(index) => bytes.extend_from_slice(&[2, index]),
        StylePaintColor::Rgba { red, green, blue, alpha } => {
            bytes.extend_from_slice(&[3, red, green, blue, alpha]);
        }
    }
}

fn read_color(bytes: &[u8], cursor: &mut usize) -> Result<StylePaintColor, ProtocolError> {
    let color = match take(bytes, cursor, 1)?[0] {
        0 => StylePaintColor::TerminalDefault,
        1 => StylePaintColor::Ansi16(take(bytes, cursor, 1)?[0]),
        2 => StylePaintColor::Ansi256(take(bytes, cursor, 1)?[0]),
        3 => {
            let channels = take(bytes, cursor, 4)?;
            StylePaintColor::Rgba {
                red: channels[0],
                green: channels[1],
                blue: channels[2],
                alpha: channels[3],
            }
        }
        tag => return Err(CodecError::InvalidOperation { tag }.into()),
    };
    color.validate()?;
    Ok(color)
}

fn read_present(bytes: &[u8], cursor: &mut usize) -> Result<bool, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(false),
        1 => Ok(true),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn read_count(bytes: &[u8], cursor: &mut usize) -> Result<usize, ProtocolError> {
    let count = read_u16(bytes, cursor)?;
    if count == 0 {
        return Err(crate::ValueError::Empty { kind: crate::ValueKind::StyleGradient }.into());
    }
    if usize::from(count) > MAX_STYLE_PAINT_STOPS {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::StylePaint,
            actual: u64::from(count),
            maximum: u64::try_from(MAX_STYLE_PAINT_STOPS).unwrap_or(u64::MAX),
        }
        .into());
    }
    Ok(usize::from(count))
}

fn read_stop(bytes: &[u8], cursor: &mut usize) -> Result<StyleGradientStop, ProtocolError> {
    StyleGradientStop::new(read_u16(bytes, cursor)?, read_color(bytes, cursor)?)
}

/// Validate the gradient or shadow of value kind `kind`, which only `SetStyle` may carry.
///
/// Returns the bytes the queue and the wire charge for it, as `scan_property_value` reports them.
pub(super) fn scan(
    bytes: &[u8],
    cursor: &mut usize,
    tag: u8,
    kind: u8,
) -> Result<(usize, usize, usize, usize), ProtocolError> {
    if tag != MUTATION_TAG_SET_STYLE {
        return Err(CodecError::InvalidOperation { tag }.into());
    }
    // The kind byte, read already, is part of the value's wire size.
    let start = *cursor - 1;
    let rich_bytes = if kind == 4 {
        scan_gradient(bytes, cursor)?
    } else {
        read_shadow(bytes, cursor)?;
        0
    };
    Ok((0, 0, rich_bytes, *cursor - start))
}

pub(super) fn gradient_size(value: Option<&StyleGradientValue>) -> usize {
    1 + value.map_or(0, |gradient| {
        2 + gradient.stops().iter().map(|stop| 2 + color_size(stop.color())).sum::<usize>()
    })
}

pub(super) fn put_gradient(
    bytes: &mut Vec<u8>,
    value: Option<&StyleGradientValue>,
) -> Result<(), ProtocolError> {
    let Some(gradient) = value else {
        bytes.push(0);
        return Ok(());
    };
    bytes.push(1);
    let count = u16::try_from(gradient.stops().len()).map_err(|_| CodecError::LengthOverflow)?;
    bytes.extend_from_slice(&count.to_le_bytes());
    for stop in gradient.stops() {
        bytes.extend_from_slice(&stop.position().to_le_bytes());
        put_color(bytes, stop.color());
    }
    Ok(())
}

/// Validate all stops before the batch decoder may allocate their storage.
fn scan_gradient(bytes: &[u8], cursor: &mut usize) -> Result<usize, ProtocolError> {
    if !read_present(bytes, cursor)? {
        return Ok(0);
    }
    let count = read_count(bytes, cursor)?;
    let mut previous = None;
    for _ in 0..count {
        let stop = read_stop(bytes, cursor)?;
        if previous.is_some_and(|position| position > stop.position()) {
            return Err(
                crate::ValueError::InvalidOrder { kind: crate::ValueKind::StyleGradient }.into()
            );
        }
        previous = Some(stop.position());
    }
    Ok(count * core::mem::size_of::<StyleGradientStop>())
}

pub(super) fn read_gradient(
    bytes: &[u8],
    cursor: &mut usize,
) -> Result<Option<StyleGradientValue>, ProtocolError> {
    if !read_present(bytes, cursor)? {
        return Ok(None);
    }
    let count = read_count(bytes, cursor)?;
    let mut stops = Vec::with_capacity(count);
    for _ in 0..count {
        stops.push(read_stop(bytes, cursor)?);
    }
    Ok(Some(StyleGradientValue::new(stops)?))
}

pub(super) fn shadow_size(value: Option<StyleShadowValue>) -> usize {
    1 + value.map_or(0, |shadow| 16 + color_size(shadow.color()))
}

pub(super) fn put_shadow(bytes: &mut Vec<u8>, value: Option<StyleShadowValue>) {
    let Some(shadow) = value else {
        bytes.push(0);
        return;
    };
    bytes.push(1);
    bytes.extend_from_slice(&shadow.offset_x().to_le_bytes());
    bytes.extend_from_slice(&shadow.offset_y().to_le_bytes());
    bytes.extend_from_slice(&shadow.blur_radius().to_le_bytes());
    bytes.extend_from_slice(&shadow.spread().to_le_bytes());
    put_color(bytes, shadow.color());
}

pub(super) fn read_shadow(
    bytes: &[u8],
    cursor: &mut usize,
) -> Result<Option<StyleShadowValue>, ProtocolError> {
    if !read_present(bytes, cursor)? {
        return Ok(None);
    }
    Ok(Some(StyleShadowValue::new(
        read_u32(bytes, cursor)?.cast_signed(),
        read_u32(bytes, cursor)?.cast_signed(),
        read_u32(bytes, cursor)?,
        read_u32(bytes, cursor)?.cast_signed(),
        read_color(bytes, cursor)?,
    )?))
}
