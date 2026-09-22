use super::model::{Iterm2MediaError, Iterm2PngErrorKind, Iterm2PngMetadata};
use crate::GraphicsDimensions;

use super::{
    DEFAULT_ITERM2_PLACEHOLDER, MAX_ITERM2_DECODED_BYTES, MAX_ITERM2_NAME_BYTES,
    MAX_ITERM2_PAYLOAD_BYTES, MAX_ITERM2_PLACEHOLDER_BYTES, MAX_ITERM2_PNG_CHUNKS,
    MAX_ITERM2_PNG_METADATA_BYTES,
};

pub(super) fn validate_name(name: &str) -> Result<(), Iterm2MediaError> {
    if name.len() > MAX_ITERM2_NAME_BYTES {
        return Err(Iterm2MediaError::NameTooLong {
            bytes: name.len(),
            maximum: MAX_ITERM2_NAME_BYTES,
        });
    }
    if name.bytes().any(|byte| byte < 0x20 || byte == 0x7f || matches!(byte, b';' | b':' | b'\x1b'))
    {
        return Err(Iterm2MediaError::InvalidName);
    }
    Ok(())
}

pub(super) fn bounded_label(label: &str) -> Result<String, Iterm2MediaError> {
    let label = if label.is_empty() { DEFAULT_ITERM2_PLACEHOLDER } else { label };
    if label.len() > MAX_ITERM2_PLACEHOLDER_BYTES {
        return Err(Iterm2MediaError::NameTooLong {
            bytes: label.len(),
            maximum: MAX_ITERM2_PLACEHOLDER_BYTES,
        });
    }
    if label.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return Err(Iterm2MediaError::InvalidName);
    }
    Ok(label.to_owned())
}

pub(super) fn validate_image_dimensions(
    dimensions: GraphicsDimensions,
    intrinsic: GraphicsDimensions,
) -> Result<(), Iterm2MediaError> {
    GraphicsDimensions::new(dimensions.width, dimensions.height)
        .map_err(Iterm2MediaError::Dimensions)?;
    GraphicsDimensions::new(intrinsic.width, intrinsic.height)
        .map_err(|_| Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Dimensions })?;
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "The bounded PNG parser keeps chunk ordering, checksum, and resource accounting in one pass."
)]
pub(super) fn validate_png(payload: &[u8]) -> Result<Iterm2PngMetadata, Iterm2MediaError> {
    const SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if payload.is_empty() {
        return Err(Iterm2MediaError::EmptyPayload);
    }
    if payload.len() > MAX_ITERM2_PAYLOAD_BYTES {
        return Err(Iterm2MediaError::PayloadTooLarge {
            bytes: payload.len(),
            maximum: MAX_ITERM2_PAYLOAD_BYTES,
        });
    }
    if payload.len() < SIGNATURE.len() || &payload[..SIGNATURE.len()] != SIGNATURE {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Signature });
    }

    let mut offset = SIGNATURE.len();
    let mut chunks = 0_usize;
    let mut saw_ihdr = false;
    let mut saw_idat = false;
    let mut saw_iend = false;
    let mut metadata_bytes = 0_usize;
    let mut idat_bytes = 0_usize;
    let mut requires_palette = false;
    let mut saw_palette = false;
    let mut palette_limit = 0_usize;
    let mut palette_forbidden = false;
    let mut color_type = 0_u8;
    let mut saw_transparency = false;
    let mut idat_closed = false;
    let mut idat = Vec::new();
    let mut intrinsic = None;
    let mut decoded_bytes = 0_usize;
    let mut row_bytes = 0_usize;
    while offset < payload.len() {
        if chunks >= MAX_ITERM2_PNG_CHUNKS {
            return Err(Iterm2MediaError::InvalidPng {
                kind: Iterm2PngErrorKind::MetadataTooLarge,
            });
        }
        let length = read_u32(payload, offset)
            .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk })?
            as usize;
        let data_start = offset.checked_add(8).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        let data_end =
            data_start.checked_add(length).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        let crc_end = data_end.checked_add(4).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        if crc_end > payload.len() {
            return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
        }
        let chunk_type = &payload[offset + 4..data_start];
        let data = &payload[data_start..data_end];
        if !chunk_type.iter().all(u8::is_ascii_alphabetic) {
            return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
        }
        let expected_crc = read_u32(payload, data_end)
            .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk })?;
        if crc32(chunk_type, data) != expected_crc {
            return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Checksum });
        }
        chunks += 1;
        offset = crc_end;

        if !saw_ihdr {
            if chunk_type != b"IHDR" || length != 13 {
                return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header });
            }
            let width = read_u32(data, 0)
                .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?;
            let height = read_u32(data, 4)
                .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?;
            let dimensions = GraphicsDimensions::new(width, height).map_err(|_| {
                Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Dimensions }
            })?;
            let bit_depth = data[8];
            color_type = data[9];
            let compression = data[10];
            let filter = data[11];
            let interlace = data[12];
            let channels = match (color_type, bit_depth) {
                (0, 1 | 2 | 4 | 8 | 16) | (3, 1 | 2 | 4 | 8) => 1_u64,
                (2 | 6, 8 | 16) => u64::from(if color_type == 2 { 3_u8 } else { 4_u8 }),
                (4, 8 | 16) => 2,
                _ => {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
            };
            requires_palette = color_type == 3;
            palette_limit =
                if requires_palette { 3_usize.saturating_mul(1_usize << bit_depth) } else { 768 };
            palette_forbidden = matches!(color_type, 0 | 4);
            if compression != 0 || filter != 0 || interlace != 0 {
                return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
            }
            let bits = u64::from(bit_depth);
            let row_bits = u64::from(width)
                .checked_mul(channels)
                .and_then(|value| value.checked_mul(bits))
                .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
            let current_row_bytes =
                row_bits.checked_add(7).ok_or(Iterm2MediaError::ArithmeticOverflow)? / 8;
            row_bytes = usize::try_from(current_row_bytes).map_err(|_| {
                Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::DecodedTooLarge }
            })?;
            let scanline_bytes = current_row_bytes
                .checked_add(1)
                .and_then(|value| value.checked_mul(u64::from(height)))
                .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
            if scanline_bytes > MAX_ITERM2_DECODED_BYTES as u64 {
                return Err(Iterm2MediaError::InvalidPng {
                    kind: Iterm2PngErrorKind::DecodedTooLarge,
                });
            }
            decoded_bytes = usize::try_from(scanline_bytes).map_err(|_| {
                Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::DecodedTooLarge }
            })?;
            intrinsic = Some(dimensions);
            saw_ihdr = true;
            continue;
        }

        match chunk_type {
            b"IHDR" => {
                return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header });
            }
            b"IDAT" => {
                if idat_closed {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
                }
                if requires_palette && !saw_palette {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                idat.try_reserve_exact(length)
                    .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: length })?;
                idat.extend_from_slice(data);
                idat_bytes =
                    idat_bytes.checked_add(length).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
                saw_idat = saw_idat || length > 0;
            }
            b"IEND" => {
                if length != 0 {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
                }
                saw_iend = true;
                if offset != payload.len() {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
                }
            }
            b"PLTE" => {
                if saw_palette
                    || saw_idat
                    || palette_forbidden
                    || data.is_empty()
                    || data.len() % 3 != 0
                    || data.len() > palette_limit
                {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                saw_palette = true;
            }
            b"tRNS" => {
                let legal_length = match color_type {
                    0 => data.len() == 2,
                    2 => data.len() == 6,
                    3 => saw_palette && data.len() <= palette_limit / 3,
                    _ => false,
                };
                if saw_transparency
                    || saw_idat
                    || !legal_length
                    || (requires_palette && !saw_palette)
                {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                saw_transparency = true;
                metadata_bytes = metadata_bytes
                    .checked_add(length)
                    .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
                if metadata_bytes > MAX_ITERM2_PNG_METADATA_BYTES {
                    return Err(Iterm2MediaError::InvalidPng {
                        kind: Iterm2PngErrorKind::MetadataTooLarge,
                    });
                }
            }
            _ => {
                if saw_idat {
                    idat_closed = true;
                }
                if chunk_type.first().is_some_and(u8::is_ascii_uppercase) {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                metadata_bytes = metadata_bytes
                    .checked_add(length)
                    .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
                if metadata_bytes > MAX_ITERM2_PNG_METADATA_BYTES {
                    return Err(Iterm2MediaError::InvalidPng {
                        kind: Iterm2PngErrorKind::MetadataTooLarge,
                    });
                }
            }
        }
        if saw_iend {
            break;
        }
    }
    if !saw_ihdr || !saw_idat || idat_bytes == 0 || !saw_iend {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::MissingData });
    }
    let decoded = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&idat, decoded_bytes)
        .map_err(|_| Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Data })?;
    if decoded.len() != decoded_bytes {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Data });
    }
    validate_scanline_filters(
        &decoded,
        row_bytes,
        intrinsic.ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?.height,
    )?;
    Ok(Iterm2PngMetadata {
        intrinsic: intrinsic
            .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?,
        decoded_bytes,
        metadata_bytes,
        chunks,
    })
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let value = bytes.get(offset..end)?;
    Some(u32::from_be_bytes([value[0], value[1], value[2], value[3]]))
}

pub(super) fn validate_scanline_filters(
    decoded: &[u8],
    row_bytes: usize,
    height: u32,
) -> Result<(), Iterm2MediaError> {
    let stride = row_bytes.checked_add(1).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
    let rows = usize::try_from(height)
        .map_err(|_| Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::DecodedTooLarge })?;
    let expected = stride.checked_mul(rows).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
    if expected != decoded.len() {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Data });
    }
    for row in decoded.chunks_exact(stride) {
        if row[0] > 4 {
            return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Filter });
        }
    }
    Ok(())
}

pub(super) fn crc32(chunk_type: &[u8], data: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for byte in chunk_type.iter().chain(data) {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}
