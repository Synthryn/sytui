//! Decoding and scanning of custom paint values from their wire form.

use alloc::vec::Vec;

use crate::{BoundedText, ClipRect, CodecError, LimitError, LimitKind, ProtocolError, Revision};

use super::{
    CUSTOM_PAINT_COLOR_BYTES, CustomPaintCapability, CustomPaintCellFallback, CustomPaintColor,
    CustomPaintFallback, CustomPaintNodeValue, CustomPaintPathCommand, CustomPaintPayload,
    CustomPaintPoint, CustomPaintSemanticRole, CustomPaintSemantics, MAX_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_TEXT_BYTES, usize_from_u32,
};

use super::validation::{
    PathValidation, validate_damage, validate_identity, validate_path_count, validate_rect,
    validate_text,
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
    let id = read_borrowed_text(bytes, cursor, maximum_text_bytes.min(MAX_CUSTOM_PAINT_ID_BYTES))?;
    validate_identity(id)?;
    let revision = Revision::new(read_u16(bytes, cursor)?, read_u16(bytes, cursor)?);
    crate::CURRENT_CUSTOM_PAINT_REVISION.require_compatible(revision)?;
    let (payload_bytes, path) = scan_payload(bytes, cursor, text_limit)?;
    let bounds = read_rect(bytes, cursor)?;
    let clip = read_option_rect(bytes, cursor)?;
    let damage = read_rect(bytes, cursor)?;
    validate_rect(bounds)?;
    if let Some(clip) = clip {
        validate_rect(clip)?;
    }
    validate_rect(damage)?;
    if let Some(path) = path {
        path.finish(bounds)?;
    }
    validate_damage(bounds, clip, damage)?;
    let text_bytes = id.len().checked_add(payload_bytes).ok_or(CodecError::LengthOverflow)?;
    let text_bytes = text_bytes
        .checked_add(scan_semantics(bytes, cursor, text_limit)?)
        .ok_or(CodecError::LengthOverflow)?;
    let text_bytes = text_bytes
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
) -> Result<(usize, Option<PathValidation>), ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => {
            read_color(bytes, cursor)?;
            Ok((0, None))
        }
        1 => Ok((scan_text(bytes, cursor, maximum_text_bytes)?, None)),
        2 => {
            let count = read_u32(bytes, cursor)?;
            validate_path_count(usize_from_u32(count)?)?;
            let mut path = PathValidation::default();
            for _ in 0..count {
                path.push(read_path_command(bytes, cursor)?)?;
            }
            read_color(bytes, cursor)?;
            Ok((0, Some(path)))
        }
        tag => Err(CodecError::InvalidOperation { tag }.into()),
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
    CustomPaintSemanticRole::from_tag(take(bytes, cursor, 1)?[0])?;
    let mut size = scan_text(bytes, cursor, maximum_text_bytes)?;
    size = size
        .checked_add(scan_option_text(bytes, cursor, maximum_text_bytes)?)
        .ok_or(CodecError::LengthOverflow)?;
    size = size
        .checked_add(scan_option_text(bytes, cursor, maximum_text_bytes)?)
        .ok_or(CodecError::LengthOverflow)?;
    super::validation::validate_semantic_bytes(size)?;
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
        0 => Err(CodecError::InvalidOperation { tag: crate::MUTATION_TAG_SET_CUSTOM_PAINT }.into()),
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

fn read_option_rect(bytes: &[u8], cursor: &mut usize) -> Result<Option<ClipRect>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => Ok(Some(read_rect(bytes, cursor)?)),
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
    let text = read_borrowed_text(bytes, cursor, maximum)?;
    validate_text(text, false)?;
    Ok(text.len())
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn read_borrowed_text<'a>(
    bytes: &'a [u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<&'a str, ProtocolError> {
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
    core::str::from_utf8(payload).map_err(|_| crate::ValueError::InvalidUtf8.into())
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
