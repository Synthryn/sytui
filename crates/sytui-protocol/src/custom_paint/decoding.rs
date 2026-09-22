use alloc::vec::Vec;

use crate::{BoundedText, ClipRect, CodecError, LimitError, LimitKind, ProtocolError, Revision};

use super::{
    CUSTOM_PAINT_COLOR_BYTES, CUSTOM_PAINT_POINT_BYTES, CUSTOM_PAINT_RECT_BYTES,
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback,
    CustomPaintNodeValue, CustomPaintPathCommand, CustomPaintPayload, CustomPaintPoint,
    CustomPaintSemanticRole, CustomPaintSemantics, MAX_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_TEXT_BYTES, usize_from_u32,
};

pub(crate) fn decode_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<CustomPaintNodeValue, ProtocolError> {
    let value = CustomPaintNodeValue {
        id: read_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_ID_BYTES))?,
        revision: Revision::new(read_u16(bytes, cursor)?, read_u16(bytes, cursor)?),
        payload: decode_payload(bytes, cursor, maximum_text_bytes)?,
        bounds: read_rect(bytes, cursor)?,
        clip: read_option_rect(bytes, cursor)?,
        damage: read_rect(bytes, cursor)?,
        semantics: read_semantics(bytes, cursor, maximum_text_bytes)?,
        fallback: read_option_fallback(bytes, cursor, maximum_text_bytes)?,
    };
    value.validate()?;
    Ok(value)
}

pub(crate) fn scan_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    let text_limit = maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES);
    let mut text_bytes = scan_text(bytes, cursor, text_limit)?;
    read_u16(bytes, cursor)?;
    read_u16(bytes, cursor)?;
    text_bytes = text_bytes
        .checked_add(scan_payload(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    scan_rect(bytes, cursor)?;
    scan_option_rect(bytes, cursor)?;
    scan_rect(bytes, cursor)?;
    text_bytes = text_bytes
        .checked_add(scan_semantics(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    text_bytes = text_bytes
        .checked_add(scan_option_fallback(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    if text_bytes > usize_from_u32(maximum_text_bytes)? {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::try_from(text_bytes).unwrap_or(u64::MAX),
            maximum: u64::from(maximum_text_bytes),
        }
        .into());
    }
    Ok(text_bytes)
}

fn decode_payload(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<CustomPaintPayload, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(CustomPaintPayload::Solid { color: read_color(bytes, cursor)? }),
        1 => Ok(CustomPaintPayload::Text {
            text: read_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES))?,
        }),
        2 => {
            let count = read_u32(bytes, cursor)?;
            if count > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                return Err(LimitError::Exceeded {
                    kind: LimitKind::Records,
                    actual: u64::from(count),
                    maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
                }
                .into());
            }
            let mut commands = Vec::with_capacity(usize_from_u32(count)?);
            for _ in 0..count {
                commands.push(read_path_command(bytes, cursor)?);
            }
            Ok(CustomPaintPayload::Path { commands, fill: read_color(bytes, cursor)? })
        }
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_payload(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    match tag {
        0 => {
            take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
            Ok(0)
        }
        1 => scan_text(bytes, cursor, maximum_text_bytes),
        2 => {
            let count = read_u32(bytes, cursor)?;
            if count > MAX_CUSTOM_PAINT_PATH_COMMANDS {
                return Err(LimitError::Exceeded {
                    kind: LimitKind::Records,
                    actual: u64::from(count),
                    maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
                }
                .into());
            }
            for _ in 0..count {
                scan_path_command(bytes, cursor)?;
            }
            take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
            Ok(0)
        }
        _ => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn read_path_command(
    bytes: &[u8],
    cursor: &mut usize,
) -> Result<CustomPaintPathCommand, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(CustomPaintPathCommand::MoveTo(read_point(bytes, cursor)?)),
        1 => Ok(CustomPaintPathCommand::LineTo(read_point(bytes, cursor)?)),
        2 => Ok(CustomPaintPathCommand::QuadTo {
            control: read_point(bytes, cursor)?,
            to: read_point(bytes, cursor)?,
        }),
        3 => Ok(CustomPaintPathCommand::CubicTo {
            control_a: read_point(bytes, cursor)?,
            control_b: read_point(bytes, cursor)?,
            to: read_point(bytes, cursor)?,
        }),
        4 => Ok(CustomPaintPathCommand::Close),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_path_command(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 | 1 => {
            take(bytes, cursor, CUSTOM_PAINT_POINT_BYTES)?;
        }
        2 => {
            take(bytes, cursor, 2 * CUSTOM_PAINT_POINT_BYTES)?;
        }
        3 => {
            take(bytes, cursor, 3 * CUSTOM_PAINT_POINT_BYTES)?;
        }
        4 => {}
        tag => return Err(CodecError::InvalidOperation { tag }.into()),
    }
    Ok(())
}

fn read_semantics(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<CustomPaintSemantics, ProtocolError> {
    Ok(CustomPaintSemantics {
        role: CustomPaintSemanticRole::from_tag(take(bytes, cursor, 1)?[0])?,
        label: read_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES))?,
        value: read_option_text(
            bytes,
            cursor,
            maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES),
        )?,
        description: read_option_text(
            bytes,
            cursor,
            maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES),
        )?,
    })
}

fn scan_semantics(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    take(bytes, cursor, 1)?;
    let mut size = scan_text(bytes, cursor, maximum_text_bytes)?;
    size = size
        .checked_add(scan_option_text(bytes, cursor, maximum_text_bytes)?)
        .ok_or(CodecError::LengthOverflow)?;
    size = size
        .checked_add(scan_option_text(bytes, cursor, maximum_text_bytes)?)
        .ok_or(CodecError::LengthOverflow)?;
    Ok(size)
}

fn read_option_fallback(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<Option<CustomPaintFallback>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => match take(bytes, cursor, 1)?[0] {
            0 => Ok(Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
                color: read_color(bytes, cursor)?,
            }))),
            1 => Ok(Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
                text: read_text(
                    bytes,
                    cursor,
                    maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES),
                )?,
                foreground: read_color(bytes, cursor)?,
                background: read_color(bytes, cursor)?,
            }))),
            tag => Err(CodecError::InvalidOperation { tag }.into()),
        },
        2 => Ok(Some(CustomPaintFallback::Unsupported {
            capability: CustomPaintCapability::from_tag(take(bytes, cursor, 1)?[0])?,
        })),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_option_fallback(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
) -> Result<usize, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(0),
        1 => match take(bytes, cursor, 1)?[0] {
            0 => {
                take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
                Ok(0)
            }
            1 => {
                let text =
                    scan_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_TEXT_BYTES))?;
                take(bytes, cursor, 2 * CUSTOM_PAINT_COLOR_BYTES)?;
                Ok(text)
            }
            tag => Err(CodecError::InvalidOperation { tag }.into()),
        },
        2 => {
            CustomPaintCapability::from_tag(take(bytes, cursor, 1)?[0])?;
            Ok(0)
        }
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn read_option_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<Option<BoundedText>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_text(bytes, cursor, maximum)?)),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_option_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<usize, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(0),
        1 => scan_text(bytes, cursor, maximum),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn read_color(bytes: &[u8], cursor: &mut usize) -> Result<CustomPaintColor, ProtocolError> {
    let color = take(bytes, cursor, CUSTOM_PAINT_COLOR_BYTES)?;
    Ok(CustomPaintColor { red: color[0], green: color[1], blue: color[2], alpha: color[3] })
}

fn read_point(bytes: &[u8], cursor: &mut usize) -> Result<CustomPaintPoint, ProtocolError> {
    Ok(CustomPaintPoint { x: read_i32(bytes, cursor)?, y: read_i32(bytes, cursor)? })
}

fn read_rect(bytes: &[u8], cursor: &mut usize) -> Result<ClipRect, ProtocolError> {
    Ok(ClipRect::new(
        read_i32(bytes, cursor)?,
        read_i32(bytes, cursor)?,
        read_u32(bytes, cursor)?,
        read_u32(bytes, cursor)?,
    ))
}

fn scan_rect(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    take(bytes, cursor, CUSTOM_PAINT_RECT_BYTES).map(|_| ())
}

fn read_option_rect(bytes: &[u8], cursor: &mut usize) -> Result<Option<ClipRect>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_rect(bytes, cursor)?)),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn scan_option_rect(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(()),
        1 => scan_rect(bytes, cursor),
        tag => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

fn read_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<BoundedText, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let payload = take(bytes, cursor, usize_from_u32(length)?)?;
    BoundedText::try_from_bytes(payload, maximum)
}

fn scan_text(bytes: &[u8], cursor: &mut usize, maximum: u32) -> Result<usize, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(LimitError::Exceeded {
            kind: LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let payload = take(bytes, cursor, usize_from_u32(length)?)?;
    core::str::from_utf8(payload).map_err(|_| crate::ValueError::InvalidUtf8)?;
    usize_from_u32(length)
}

fn read_i32(bytes: &[u8], cursor: &mut usize) -> Result<i32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(i32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_u16(bytes: &[u8], cursor: &mut usize) -> Result<u16, ProtocolError> {
    let value = take(bytes, cursor, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

fn read_u32(bytes: &[u8], cursor: &mut usize) -> Result<u32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn take<'a>(bytes: &'a [u8], cursor: &mut usize, count: usize) -> Result<&'a [u8], ProtocolError> {
    let remaining = bytes.len().saturating_sub(*cursor);
    if remaining < count {
        return Err(CodecError::Truncated { offset: *cursor, needed: count, remaining }.into());
    }
    let start = *cursor;
    *cursor += count;
    Ok(&bytes[start..*cursor])
}
