//! Bounded PNG/JPEG decoding to straight-alpha RGBA8.
//!
//! PNG samples are expanded (including tRNS) and 16-bit samples use their high
//! byte. Gamma and ICC profiles are ignored: pixels stay in their sample space. A
//! JPEG's EXIF orientation is applied, so pixels come out as the picture is to be seen. APNG uses
//! its default image only. Baseline and progressive JPEG support grayscale, RGB and YCbCr;
//! CMYK/YCCK are rejected rather than applying an ambiguous print-color conversion.
//!
//! Limits may tighten, but never exceed, the engine's hard admission bounds.
//! PNG decoder scratch/metadata allocations have a separate 32 MiB ceiling;
//! JPEG dimensions and progressive scan counts are bounded in the decoder too.

use std::{fmt, io::Cursor};

use zune_jpeg::{
    JpegDecoder,
    zune_core::{colorspace::ColorSpace, options::DecoderOptions},
};

use crate::GraphicsResourceContentHash;

#[cfg(test)]
#[path = "image_decode/tests.rs"]
mod tests;

/// Admission limits, checked before allocating the pixel buffer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ImageDecodeLimits {
    /// Largest accepted encoded source, in bytes.
    pub max_encoded_bytes: usize,
    /// Widest accepted image, in pixels.
    pub max_width: u32,
    /// Tallest accepted image, in pixels.
    pub max_height: u32,
    /// Largest accepted pixel count.
    pub max_pixels: u64,
    /// Largest accepted decoded RGBA buffer, in bytes.
    pub max_decoded_bytes: usize,
}

impl ImageDecodeLimits {
    const HARD: Self = Self {
        max_encoded_bytes: 1024 * 1024,
        max_width: 4096,
        max_height: 4096,
        max_pixels: 4 * 1024 * 1024,
        max_decoded_bytes: 16 * 1024 * 1024,
    };
}

impl Default for ImageDecodeLimits {
    fn default() -> Self {
        Self::HARD
    }
}

/// Decoded pixels and the engine's stable digest of the exact encoded source.
/// The digest is a cache identity, not an authentication primitive.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DecodedImage {
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Row-major RGBA bytes, four per pixel.
    pub rgba: Vec<u8>,
    /// Digest of the encoded source bytes.
    pub content_hash: GraphicsResourceContentHash,
}

/// Typed failures at the encoded-image trust boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ImageDecodeError {
    /// Convert the source to PNG or baseline/progressive JPEG.
    UnsupportedFormat,
    /// Convert unsupported JPEG coding to baseline/progressive Huffman JPEG.
    UnsupportedEncoding,
    /// Convert CMYK/YCCK JPEG to RGB before submitting it.
    UnsupportedColorSpace,
    /// The encoded data ended before the image was complete.
    TruncatedData,
    /// The encoded data was malformed.
    CorruptData,
    /// A decoded dimension or size exceeded its limit.
    LimitExceeded {
        /// Name of the limited resource.
        resource: &'static str,
        /// Value the image required.
        actual: u64,
        /// Limit that was exceeded.
        maximum: u64,
    },
    /// The pixel buffer could not be allocated.
    AllocationFailed,
    /// The PNG decoder exhausted its separate scratch/metadata allocation budget.
    DecoderLimitsExceeded,
}

impl fmt::Display for ImageDecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedFormat => {
                f.write_str("unsupported image format; convert to PNG or JPEG")
            }
            Self::UnsupportedEncoding => f.write_str(
                "unsupported JPEG coding; convert to baseline or progressive Huffman JPEG",
            ),
            Self::UnsupportedColorSpace => {
                f.write_str("unsupported JPEG color space; convert CMYK/YCCK to RGB")
            }
            Self::TruncatedData => f.write_str("truncated image; supply the complete PNG or JPEG"),
            Self::CorruptData => f.write_str("corrupt image; re-encode as PNG or JPEG"),
            Self::LimitExceeded { resource, actual, maximum } => write!(
                f,
                "image {resource} exceeds limit: {actual} > {maximum}; resize or recompress the source"
            ),
            Self::AllocationFailed => f.write_str("image pixel allocation failed"),
            Self::DecoderLimitsExceeded => f.write_str(
                "PNG decoder exceeded its 32 MiB scratch budget; simplify or resize the image",
            ),
        }
    }
}

impl std::error::Error for ImageDecodeError {}

/// Decode a PNG or JPEG without changing its geometry or premultiplying alpha.
///
/// # Errors
/// Returns a typed error for unsupported, incomplete, corrupt or over-limit input.
pub fn decode_image(
    bytes: &[u8],
    limits: ImageDecodeLimits,
) -> Result<DecodedImage, ImageDecodeError> {
    check_limit(
        "encoded bytes",
        bytes.len() as u64,
        limits.max_encoded_bytes.min(ImageDecodeLimits::HARD.max_encoded_bytes) as u64,
    )?;
    let (width, height, rgba) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        decode_png(bytes, limits)?
    } else if bytes.starts_with(b"\xff\xd8") {
        decode_jpeg(bytes, limits)?
    } else if !bytes.is_empty() && b"\x89PNG\r\n\x1a\n".starts_with(bytes) {
        return Err(ImageDecodeError::TruncatedData);
    } else {
        return Err(ImageDecodeError::UnsupportedFormat);
    };
    Ok(DecodedImage {
        width,
        height,
        rgba,
        content_hash: GraphicsResourceContentHash::from_bytes(bytes),
    })
}

fn check_limit(resource: &'static str, actual: u64, maximum: u64) -> Result<(), ImageDecodeError> {
    if actual > maximum {
        return Err(ImageDecodeError::LimitExceeded { resource, actual, maximum });
    }
    Ok(())
}

fn pixel_bytes(
    width: u32,
    height: u32,
    limits: ImageDecodeLimits,
) -> Result<usize, ImageDecodeError> {
    if width == 0 || height == 0 {
        return Err(ImageDecodeError::CorruptData);
    }
    let hard = ImageDecodeLimits::HARD;
    check_limit("width", u64::from(width), u64::from(limits.max_width.min(hard.max_width)))?;
    check_limit("height", u64::from(height), u64::from(limits.max_height.min(hard.max_height)))?;
    let pixels = u64::from(width) * u64::from(height);
    check_limit("pixels", pixels, limits.max_pixels.min(hard.max_pixels))?;
    let bytes = pixels * 4;
    check_limit(
        "decoded bytes",
        bytes,
        limits.max_decoded_bytes.min(hard.max_decoded_bytes) as u64,
    )?;
    usize::try_from(bytes).map_err(|_| ImageDecodeError::AllocationFailed)
}

fn buffer(size: usize) -> Result<Vec<u8>, ImageDecodeError> {
    let mut bytes = Vec::new();
    bytes.try_reserve_exact(size).map_err(|_| ImageDecodeError::AllocationFailed)?;
    bytes.resize(size, 0);
    Ok(bytes)
}

fn png_error(error: png::DecodingError) -> ImageDecodeError {
    match error {
        png::DecodingError::IoError(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
            ImageDecodeError::TruncatedData
        }
        png::DecodingError::LimitsExceeded => ImageDecodeError::DecoderLimitsExceeded,
        _ => ImageDecodeError::CorruptData,
    }
}

fn decode_png(
    bytes: &[u8],
    limits: ImageDecodeLimits,
) -> Result<(u32, u32, Vec<u8>), ImageDecodeError> {
    let mut decoder =
        png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: 32 * 1024 * 1024 });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let header = decoder.read_header_info().map_err(png_error)?;
    let (width, height) = (header.width, header.height);
    let size = pixel_bytes(width, height, limits)?;
    let mut reader = decoder.read_info().map_err(png_error)?;
    let mut rgba = buffer(size)?;
    let output = reader.next_frame(&mut rgba).map_err(png_error)?;
    let channels = match output.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return Err(ImageDecodeError::CorruptData),
    };
    if channels != 4 {
        for i in (0..size / 4).rev() {
            let p = i * channels;
            let pixel = match channels {
                1 => [rgba[p], rgba[p], rgba[p], 255],
                2 => [rgba[p], rgba[p], rgba[p], rgba[p + 1]],
                _ => [rgba[p], rgba[p + 1], rgba[p + 2], 255],
            };
            rgba[i * 4..i * 4 + 4].copy_from_slice(&pixel);
        }
    }
    reader.finish().map_err(png_error)?;
    Ok((width, height, rgba))
}

fn jpeg_error(error: &zune_jpeg::errors::DecodeErrors) -> ImageDecodeError {
    match error {
        zune_jpeg::errors::DecodeErrors::ExhaustedData => ImageDecodeError::TruncatedData,
        zune_jpeg::errors::DecodeErrors::Unsupported(_) => ImageDecodeError::UnsupportedEncoding,
        _ => ImageDecodeError::CorruptData,
    }
}

fn decode_jpeg(
    bytes: &[u8],
    limits: ImageDecodeLimits,
) -> Result<(u32, u32, Vec<u8>), ImageDecodeError> {
    let options = DecoderOptions::default()
        // A JPEG's largest size: `pixel_bytes` below applies the limits and names them, where the
        // decoder's own refusal would read as corrupt data.
        .set_max_width(usize::from(u16::MAX))
        .set_max_height(usize::from(u16::MAX))
        .set_strict_mode(true)
        .jpeg_set_max_scans(100)
        .jpeg_set_out_colorspace(ColorSpace::RGBA);
    let mut decoder = JpegDecoder::new_with_options(Cursor::new(bytes), options);
    decoder.decode_headers().map_err(|error| jpeg_error(&error))?;
    let info = decoder.info().ok_or(ImageDecodeError::CorruptData)?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let size = pixel_bytes(width, height, limits)?;
    if matches!(decoder.input_colorspace(), Some(ColorSpace::CMYK | ColorSpace::YCCK)) {
        return Err(ImageDecodeError::UnsupportedColorSpace);
    }
    if !bytes.windows(2).any(|pair| pair == b"\xff\xd9") {
        return Err(ImageDecodeError::TruncatedData);
    }
    let orientation = decoder.exif().map_or(1, |exif| exif_orientation(exif));
    if decoder.output_buffer_size() != Some(size) {
        return Err(ImageDecodeError::CorruptData);
    }
    let mut rgba = buffer(size)?;
    decoder.decode_into(&mut rgba).map_err(|error| jpeg_error(&error))?;
    orient(width, height, rgba, orientation)
}

/// The EXIF `Orientation` tag (1 to 8) of a TIFF block; 1, upright, when it has none.
fn exif_orientation(exif: &[u8]) -> u16 {
    let little = exif.starts_with(b"II");
    let number = |at: usize, length: usize| -> Option<usize> {
        let bytes = exif.get(at..at.checked_add(length)?)?;
        let digit = |value: usize, byte: &u8| value << 8 | usize::from(*byte);
        Some(if little { bytes.iter().rev().fold(0, digit) } else { bytes.iter().fold(0, digit) })
    };
    let tag = || {
        let directory = number(4, 4)?;
        let entry = (0..number(directory, 2)?)
            .map(|index| directory + 2 + index * 12)
            .find(|entry| number(*entry, 2) == Some(0x0112))?;
        u16::try_from(number(entry + 8, 2)?).ok()
    };
    tag().filter(|value| (1..=8).contains(value)).unwrap_or(1)
}

/// Turn and mirror the stored pixels the way `orientation` says the picture is to be seen.
fn orient(
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    orientation: u16,
) -> Result<(u32, u32, Vec<u8>), ImageDecodeError> {
    if orientation == 1 {
        return Ok((width, height, rgba));
    }
    // 5 to 8 turn the picture by a quarter, so its sides swap.
    let (out_width, out_height) = if orientation >= 5 { (height, width) } else { (width, height) };
    let (columns, rows) = (width as usize, height as usize);
    let mut turned = buffer(rgba.len())?;
    for (index, pixel) in turned.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (index % out_width as usize, index / out_width as usize);
        let (column, row) = match orientation {
            2 => (columns - 1 - x, y),
            3 => (columns - 1 - x, rows - 1 - y),
            4 => (x, rows - 1 - y),
            5 => (y, x),
            6 => (y, rows - 1 - x),
            7 => (columns - 1 - y, rows - 1 - x),
            _ => (columns - 1 - y, x),
        };
        let at = (row * columns + column) * 4;
        pixel.copy_from_slice(&rgba[at..at + 4]);
    }
    Ok((out_width, out_height, turned))
}
