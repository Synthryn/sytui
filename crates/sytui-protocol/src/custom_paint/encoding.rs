use alloc::vec::Vec;

use crate::{BoundedText, ClipRect, CodecError, ProtocolError};

use super::{
    CUSTOM_PAINT_COLOR_BYTES, CUSTOM_PAINT_POINT_BYTES, CUSTOM_PAINT_RECT_BYTES,
    CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintPoint, CustomPaintSemantics,
};

impl CustomPaintPayload {
    fn encoded_size(&self) -> Result<usize, ProtocolError> {
        let size = match self {
            Self::Solid { .. } => 1 + CUSTOM_PAINT_COLOR_BYTES,
            Self::Text { text } => 1 + text_size(text),
            Self::Path { commands, .. } => {
                let mut size = 1 + 4 + CUSTOM_PAINT_COLOR_BYTES;
                for command in commands {
                    size = size
                        .checked_add(path_command_size(*command))
                        .ok_or(CodecError::LengthOverflow)?;
                }
                size
            }
        };
        Ok(size)
    }
}

impl CustomPaintCellFallback {
    fn encoded_size(&self) -> usize {
        match self {
            Self::Solid { .. } => 1 + CUSTOM_PAINT_COLOR_BYTES,
            Self::Text { text, .. } => 1 + text_size(text) + 2 * CUSTOM_PAINT_COLOR_BYTES,
        }
    }
}

impl CustomPaintFallback {
    fn encoded_size(&self) -> usize {
        1 + match self {
            Self::Cell(value) => value.encoded_size(),
            Self::Unsupported { .. } => 1,
        }
    }
}

impl CustomPaintSemantics {
    fn encoded_size(&self) -> usize {
        1 + text_size(&self.label)
            + option_text_size(self.value.as_ref())
            + option_text_size(self.description.as_ref())
    }
}

impl CustomPaintNodeValue {
    /// Return the encoded value size excluding the operation tag and target handle.
    ///
    /// # Errors
    ///
    /// Returns an error when this value fails validation or size arithmetic overflows.
    pub fn encoded_size(&self) -> Result<usize, ProtocolError> {
        self.validate()?;
        let size = text_size(&self.id)
            .checked_add(4)
            .and_then(|size| size.checked_add(self.payload.encoded_size().ok()?))
            .and_then(|size| size.checked_add(CUSTOM_PAINT_RECT_BYTES))
            .and_then(|size| size.checked_add(option_rect_size(self.clip)))
            .and_then(|size| size.checked_add(CUSTOM_PAINT_RECT_BYTES))
            .and_then(|size| size.checked_add(self.semantics.encoded_size()))
            .and_then(|size| {
                size.checked_add(
                    self.fallback.as_ref().map_or(1, CustomPaintFallback::encoded_size),
                )
            })
            .ok_or(CodecError::LengthOverflow)?;
        Ok(size)
    }
}

fn text_size(value: &BoundedText) -> usize {
    4 + value.len()
}

fn option_text_size(value: Option<&BoundedText>) -> usize {
    1 + value.map_or(0, text_size)
}

fn option_rect_size(value: Option<ClipRect>) -> usize {
    1 + value.map_or(0, |_| CUSTOM_PAINT_RECT_BYTES)
}

fn path_command_size(command: CustomPaintPathCommand) -> usize {
    1 + match command {
        CustomPaintPathCommand::MoveTo(_) | CustomPaintPathCommand::LineTo(_) => {
            CUSTOM_PAINT_POINT_BYTES
        }
        CustomPaintPathCommand::QuadTo { .. } => 2 * CUSTOM_PAINT_POINT_BYTES,
        CustomPaintPathCommand::CubicTo { .. } => 3 * CUSTOM_PAINT_POINT_BYTES,
        CustomPaintPathCommand::Close => 0,
    }
}

// The wire helpers below stay private to the protocol crate. MutationBatch
// owns operation framing; this module owns the bounded value payload.

pub(crate) fn encode_value(
    bytes: &mut Vec<u8>,
    value: &CustomPaintNodeValue,
) -> Result<(), ProtocolError> {
    value.validate()?;
    put_text(bytes, &value.id)?;
    put_u16(bytes, value.revision.major());
    put_u16(bytes, value.revision.minor());
    encode_payload(bytes, &value.payload)?;
    put_rect(bytes, value.bounds);
    put_option_rect(bytes, value.clip);
    put_rect(bytes, value.damage);
    put_semantics(bytes, &value.semantics)?;
    put_option_fallback(bytes, value.fallback.as_ref())?;
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn encode_payload(bytes: &mut Vec<u8>, payload: &CustomPaintPayload) -> Result<(), ProtocolError> {
    bytes.push(payload.tag());
    match payload {
        CustomPaintPayload::Solid { color } => put_color(bytes, *color),
        CustomPaintPayload::Text { text } => put_text(bytes, text)?,
        CustomPaintPayload::Path { commands, fill } => {
            put_u32(bytes, u32::try_from(commands.len()).map_err(|_| CodecError::LengthOverflow)?);
            for command in commands {
                put_path_command(bytes, *command);
            }
            put_color(bytes, *fill);
        }
    }
    Ok(())
}

fn put_path_command(bytes: &mut Vec<u8>, command: CustomPaintPathCommand) {
    match command {
        CustomPaintPathCommand::MoveTo(point) => {
            bytes.push(0);
            put_point(bytes, point);
        }
        CustomPaintPathCommand::LineTo(point) => {
            bytes.push(1);
            put_point(bytes, point);
        }
        CustomPaintPathCommand::QuadTo { control, to } => {
            bytes.push(2);
            put_point(bytes, control);
            put_point(bytes, to);
        }
        CustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
            bytes.push(3);
            put_point(bytes, control_a);
            put_point(bytes, control_b);
            put_point(bytes, to);
        }
        CustomPaintPathCommand::Close => bytes.push(4),
    }
}

fn put_semantics(
    bytes: &mut Vec<u8>,
    semantics: &CustomPaintSemantics,
) -> Result<(), ProtocolError> {
    semantics.validate()?;
    bytes.push(semantics.role.tag());
    put_text(bytes, &semantics.label)?;
    put_option_text(bytes, semantics.value.as_ref())?;
    put_option_text(bytes, semantics.description.as_ref())?;
    Ok(())
}

fn put_option_fallback(
    bytes: &mut Vec<u8>,
    fallback: Option<&CustomPaintFallback>,
) -> Result<(), ProtocolError> {
    match fallback {
        None => bytes.push(0),
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color })) => {
            bytes.extend_from_slice(&[1, 0]);
            put_color(bytes, *color);
        }
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
            text,
            foreground,
            background,
        })) => {
            bytes.extend_from_slice(&[1, 1]);
            put_text(bytes, text)?;
            put_color(bytes, *foreground);
            put_color(bytes, *background);
        }
        Some(CustomPaintFallback::Unsupported { capability }) => {
            bytes.extend_from_slice(&[2, capability.tag()]);
        }
    }
    Ok(())
}

fn put_option_text(bytes: &mut Vec<u8>, value: Option<&BoundedText>) -> Result<(), ProtocolError> {
    match value {
        Some(value) => {
            bytes.push(1);
            put_text(bytes, value)?;
        }
        None => bytes.push(0),
    }
    Ok(())
}

fn put_color(bytes: &mut Vec<u8>, color: CustomPaintColor) {
    bytes.extend_from_slice(&[color.red, color.green, color.blue, color.alpha]);
}

fn put_point(bytes: &mut Vec<u8>, point: CustomPaintPoint) {
    put_i32(bytes, point.x);
    put_i32(bytes, point.y);
}

fn put_rect(bytes: &mut Vec<u8>, rect: ClipRect) {
    put_i32(bytes, rect.x);
    put_i32(bytes, rect.y);
    put_u32(bytes, rect.width);
    put_u32(bytes, rect.height);
}

fn put_option_rect(bytes: &mut Vec<u8>, rect: Option<ClipRect>) {
    match rect {
        Some(rect) => {
            bytes.push(1);
            put_rect(bytes, rect);
        }
        None => bytes.push(0),
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    put_u32(bytes, u32::try_from(text.len()).map_err(|_| CodecError::LengthOverflow)?);
    bytes.extend_from_slice(text.as_bytes());
    Ok(())
}

fn put_i32(bytes: &mut Vec<u8>, value: i32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}
