//! Bounded, stateless DEC Sixel media lowering.
//!
//! Sixel is intentionally kept separate from retained Kitty placement state:
//! every draw carries its absolute cursor position and complete image data.
//! Callers own clearing the previous region before a redraw.  No output is
//! emitted unless the current graphics profile proves Sixel support.

use core::fmt;

use crate::{
    CapabilityEvidenceRecord, GraphicsCapabilityProfile, GraphicsEncoding, MAX_GRAPHICS_DIMENSION,
    MAX_GRAPHICS_PIXELS, MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES,
};

/// Maximum Sixel image width or height in pixels.
pub const MAX_SIXEL_DIMENSION: u32 = MAX_GRAPHICS_DIMENSION;
/// Maximum Sixel image pixel area.
pub const MAX_SIXEL_PIXELS: u64 = MAX_GRAPHICS_PIXELS;
/// Maximum complete Sixel output bytes.
pub const MAX_SIXEL_ENCODED_BYTES: usize = MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES;
/// Maximum cell fallback bytes retained by one render result.
pub const MAX_SIXEL_FALLBACK_BYTES: usize = MAX_SIXEL_ENCODED_BYTES;
/// Number of colors in the fixed 6x6x6 Sixel palette.
pub const MAX_SIXEL_PALETTE_ENTRIES: usize = 216;

/// A protocol-specific view of Sixel evidence from the shared graphics profile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelCapabilityProfile {
    evidence: CapabilityEvidenceRecord,
}

impl SixelCapabilityProfile {
    /// Adapt the shared graphics profile without inferring support from Kitty
    /// or route identity.
    #[must_use]
    pub const fn from_graphics_profile(profile: &GraphicsCapabilityProfile) -> Self {
        Self { evidence: profile.encoding(GraphicsEncoding::Sixel) }
    }

    /// Compatibility spelling for [`Self::from_graphics_profile`].
    #[must_use]
    pub const fn from_profile(profile: &GraphicsCapabilityProfile) -> Self {
        Self::from_graphics_profile(profile)
    }

    /// Construct an adapter from one already-correlated evidence record.
    #[must_use]
    pub const fn from_evidence(evidence: CapabilityEvidenceRecord) -> Self {
        Self { evidence }
    }

    /// Return the Sixel evidence record.
    #[must_use]
    pub const fn evidence(self) -> CapabilityEvidenceRecord {
        self.evidence
    }

    /// Return the evidence generation.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.evidence.session_generation
    }

    /// Return whether this evidence is positive for its own generation.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        self.evidence.is_current(self.evidence.session_generation) && self.evidence.enables()
    }

    /// Return whether this evidence is positive for `session_generation`.
    #[must_use]
    pub const fn supports_for(self, session_generation: u64) -> bool {
        self.evidence.is_current(session_generation) && self.evidence.enables()
    }
}

/// Compatibility spelling for a Sixel capability projection.
pub type SixelCapabilities = SixelCapabilityProfile;

/// Absolute one-based terminal-cell origin for one Sixel image.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelPlacement {
    /// One-based terminal column.
    pub column: u16,
    /// One-based terminal row.
    pub row: u16,
}

impl SixelPlacement {
    /// Construct an absolute one-based placement.
    #[must_use]
    pub const fn new(column: u16, row: u16) -> Self {
        Self { column, row }
    }
}

/// Borrowed RGBA image region for one stateless Sixel draw.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelImageRegion<'a> {
    /// Absolute one-based terminal-cell origin.
    pub placement: SixelPlacement,
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Row-major RGBA pixels.
    pub rgba: &'a [u8],
}

impl<'a> SixelImageRegion<'a> {
    /// Construct a borrowed RGBA region.  Dimensions and bytes are checked by
    /// [`SixelEncoder::encode`].
    #[must_use]
    pub const fn new(column: u16, row: u16, width: u32, height: u32, rgba: &'a [u8]) -> Self {
        Self { placement: SixelPlacement::new(column, row), width, height, rgba }
    }

    /// Construct a region from an explicit placement.
    #[must_use]
    pub const fn at(placement: SixelPlacement, width: u32, height: u32, rgba: &'a [u8]) -> Self {
        Self { placement, width, height, rgba }
    }
}

/// Compatibility spelling for an image region.
pub type SixelRegion<'a> = SixelImageRegion<'a>;

/// Cell region that can be erased before a redraw.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelClearRegion {
    /// Absolute one-based terminal-cell origin.
    pub placement: SixelPlacement,
    /// Number of columns to erase.
    pub columns: u16,
    /// Number of rows to erase.
    pub rows: u16,
}

impl SixelClearRegion {
    /// Construct a cell clear region.
    #[must_use]
    pub const fn new(column: u16, row: u16, columns: u16, rows: u16) -> Self {
        Self { placement: SixelPlacement::new(column, row), columns, rows }
    }

    /// Construct a clear region from an explicit placement.
    #[must_use]
    pub const fn at(placement: SixelPlacement, columns: u16, rows: u16) -> Self {
        Self { placement, columns, rows }
    }
}

/// Stable classification for Sixel validation and output failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SixelErrorKind {
    /// Sixel has no current positive capability evidence.
    EncodingUnavailable,
    /// The one-based terminal placement is invalid or overflows its region.
    InvalidPlacement,
    /// An image dimension is zero.
    ZeroDimension,
    /// An image dimension exceeds the hard bound.
    DimensionLimitExceeded,
    /// An image pixel area exceeds the hard bound.
    PixelLimitExceeded,
    /// RGBA bytes do not match the declared dimensions.
    PixelDataLengthMismatch,
    /// Cell fallback bytes exceed the hard output bound.
    FallbackLimitExceeded,
    /// Encoded bytes exceed the hard output bound.
    EncodedLimitExceeded,
    /// A bounded output allocation was rejected.
    AllocationFailed,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned when a Sixel draw or clear cannot be admitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SixelError {
    /// The profile did not prove Sixel support for its current generation.
    EncodingUnavailable,
    /// The one-based terminal placement is invalid or overflows its region.
    InvalidPlacement,
    /// An image dimension is zero.
    ZeroDimension,
    /// An image dimension exceeds the hard bound.
    DimensionLimitExceeded {
        /// Supplied dimension.
        actual: u32,
        /// Hard dimension bound.
        maximum: u32,
    },
    /// An image pixel area exceeds the hard bound.
    PixelLimitExceeded {
        /// Supplied pixel area.
        actual: u64,
        /// Hard pixel bound.
        maximum: u64,
    },
    /// RGBA bytes do not match the declared dimensions.
    PixelDataLengthMismatch {
        /// Required byte count.
        expected: usize,
        /// Supplied byte count.
        actual: usize,
    },
    /// Cell fallback bytes exceed the hard output bound.
    FallbackLimitExceeded {
        /// Supplied fallback bytes.
        actual: usize,
        /// Hard fallback bound.
        maximum: usize,
    },
    /// Encoded bytes exceed the hard output bound.
    EncodedLimitExceeded {
        /// Projected output bytes.
        actual: usize,
        /// Hard output bound.
        maximum: usize,
    },
    /// A bounded output allocation was rejected.
    AllocationFailed {
        /// Requested additional bytes.
        bytes: usize,
    },
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
}

impl SixelError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> SixelErrorKind {
        match self {
            Self::EncodingUnavailable => SixelErrorKind::EncodingUnavailable,
            Self::InvalidPlacement => SixelErrorKind::InvalidPlacement,
            Self::ZeroDimension => SixelErrorKind::ZeroDimension,
            Self::DimensionLimitExceeded { .. } => SixelErrorKind::DimensionLimitExceeded,
            Self::PixelLimitExceeded { .. } => SixelErrorKind::PixelLimitExceeded,
            Self::PixelDataLengthMismatch { .. } => SixelErrorKind::PixelDataLengthMismatch,
            Self::FallbackLimitExceeded { .. } => SixelErrorKind::FallbackLimitExceeded,
            Self::EncodedLimitExceeded { .. } => SixelErrorKind::EncodedLimitExceeded,
            Self::AllocationFailed { .. } => SixelErrorKind::AllocationFailed,
            Self::ArithmeticOverflow => SixelErrorKind::ArithmeticOverflow,
        }
    }
}

impl fmt::Display for SixelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EncodingUnavailable => {
                formatter.write_str("Sixel capability evidence is unavailable")
            }
            Self::InvalidPlacement => formatter.write_str("Sixel placement is invalid"),
            Self::ZeroDimension => formatter.write_str("Sixel image dimensions must be non-zero"),
            Self::DimensionLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel image dimension {actual} exceeds maximum {maximum}")
            }
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel image pixel area {actual} exceeds maximum {maximum}")
            }
            Self::PixelDataLengthMismatch { expected, actual } => write!(
                formatter,
                "Sixel RGBA data length {actual} does not match required {expected}"
            ),
            Self::FallbackLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel cell fallback {actual} exceeds maximum {maximum}")
            }
            Self::EncodedLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel output {actual} exceeds maximum {maximum}")
            }
            Self::AllocationFailed { bytes } => {
                write!(formatter, "Sixel output allocation of {bytes} bytes failed")
            }
            Self::ArithmeticOverflow => formatter.write_str("Sixel size arithmetic overflowed"),
        }
    }
}

impl std::error::Error for SixelError {}

/// Whether a render contains Sixel bytes or the complete cell fallback.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SixelRenderPath {
    /// A complete Sixel draw.
    Sixel,
    /// Cell bytes supplied by the caller after Sixel was rejected.
    CellFallback,
    /// Explicit cell erasure for a caller-owned previous image region.
    Clear,
}

/// Complete bytes ready for one terminal write.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SixelRender {
    bytes: Vec<u8>,
    path: SixelRenderPath,
}

impl SixelRender {
    fn new(bytes: Vec<u8>, path: SixelRenderPath) -> Self {
        Self { bytes, path }
    }

    /// Return bytes without exposing mutable internal state.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the complete write bytes.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Return which stateless path produced these bytes.
    #[must_use]
    pub const fn path(&self) -> SixelRenderPath {
        self.path
    }

    /// Return whether this result contains Sixel bytes.
    #[must_use]
    pub const fn uses_sixel(&self) -> bool {
        matches!(self.path, SixelRenderPath::Sixel)
    }

    /// Return whether this result is the complete cell fallback.
    #[must_use]
    pub const fn is_cell_fallback(&self) -> bool {
        matches!(self.path, SixelRenderPath::CellFallback)
    }

    /// Return the complete write length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether no bytes need to be written.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

/// Stateless Sixel encoder and explicit clear builder.
#[derive(Clone, Copy, Debug, Default)]
pub struct SixelEncoder;

impl SixelEncoder {
    /// Construct a stateless encoder.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Encode one complete Sixel draw after requiring positive Sixel evidence.
    ///
    /// No bytes escape this method on an error, so callers can safely choose a
    /// complete cell fallback without leaving a partial DCS on the stream.
    ///
    /// # Errors
    ///
    /// Returns an error when evidence is unavailable, dimensions or pixels
    /// are malformed, or the encoded output exceeds its bound.
    pub fn encode(
        &self,
        profile: &GraphicsCapabilityProfile,
        region: SixelImageRegion<'_>,
    ) -> Result<Vec<u8>, SixelError> {
        let capability = SixelCapabilityProfile::from_graphics_profile(profile);
        if !capability.supports_for(profile.session_generation()) {
            return Err(SixelError::EncodingUnavailable);
        }
        validate_region(region)?;
        encode_region(region)
    }

    /// Encode a draw or return the supplied complete cell bytes on any Sixel
    /// rejection.  The fallback is never combined with a partial Sixel draw.
    ///
    /// # Errors
    ///
    /// Returns an error when the fallback exceeds its bound or cannot be
    /// allocated.
    pub fn render(
        &self,
        profile: &GraphicsCapabilityProfile,
        region: SixelImageRegion<'_>,
        cell_fallback: &[u8],
    ) -> Result<SixelRender, SixelError> {
        validate_fallback(cell_fallback)?;
        match self.encode(profile, region) {
            Ok(bytes) => Ok(SixelRender::new(bytes, SixelRenderPath::Sixel)),
            Err(_) => fallback_render(cell_fallback),
        }
    }

    /// Emit explicit cell erasure for a previously drawn region.
    ///
    /// This method retains no placement state.  The caller must provide the
    /// old region and decide when it is safe to clear it.
    ///
    /// # Errors
    ///
    /// Returns an error when the clear region is invalid or its output
    /// exceeds the bound.
    pub fn clear(&self, region: SixelClearRegion) -> Result<SixelRender, SixelError> {
        validate_clear_region(region)?;
        let mut output = BoundedOutput::new();
        for offset in 0..u32::from(region.rows) {
            let row = u32::from(region.placement.row)
                .checked_add(offset)
                .ok_or(SixelError::ArithmeticOverflow)?;
            output.push(b"\x1b[")?;
            output.push_decimal(u64::from(row))?;
            output.push_byte(b';')?;
            output.push_decimal(u64::from(region.placement.column))?;
            output.push(b"H\x1b[")?;
            output.push_decimal(u64::from(region.columns))?;
            output.push_byte(b'X')?;
        }
        Ok(SixelRender::new(output.into_bytes(), SixelRenderPath::Clear))
    }

    /// Clear a region when Sixel is proven, or return complete cell bytes when
    /// it is not.  This keeps redraw/clear ownership explicit at call sites.
    ///
    /// # Errors
    ///
    /// Returns an error when the fallback exceeds its bound or cannot be
    /// allocated.
    pub fn clear_or_fallback(
        &self,
        profile: &GraphicsCapabilityProfile,
        region: SixelClearRegion,
        cell_fallback: &[u8],
    ) -> Result<SixelRender, SixelError> {
        validate_fallback(cell_fallback)?;
        let capability = SixelCapabilityProfile::from_graphics_profile(profile);
        if !capability.supports_for(profile.session_generation()) {
            return fallback_render(cell_fallback);
        }
        match self.clear(region) {
            Ok(render) => Ok(render),
            Err(_) => fallback_render(cell_fallback),
        }
    }
}

fn validate_region(region: SixelImageRegion<'_>) -> Result<(), SixelError> {
    validate_placement(region.placement)?;
    if region.width == 0 || region.height == 0 {
        return Err(SixelError::ZeroDimension);
    }
    if region.width > MAX_SIXEL_DIMENSION {
        return Err(SixelError::DimensionLimitExceeded {
            actual: region.width,
            maximum: MAX_SIXEL_DIMENSION,
        });
    }
    if region.height > MAX_SIXEL_DIMENSION {
        return Err(SixelError::DimensionLimitExceeded {
            actual: region.height,
            maximum: MAX_SIXEL_DIMENSION,
        });
    }
    let pixels = u64::from(region.width)
        .checked_mul(u64::from(region.height))
        .ok_or(SixelError::ArithmeticOverflow)?;
    if pixels > MAX_SIXEL_PIXELS {
        return Err(SixelError::PixelLimitExceeded { actual: pixels, maximum: MAX_SIXEL_PIXELS });
    }
    let expected = pixels
        .checked_mul(4)
        .and_then(|bytes| usize::try_from(bytes).ok())
        .ok_or(SixelError::ArithmeticOverflow)?;
    if region.rgba.len() != expected {
        return Err(SixelError::PixelDataLengthMismatch { expected, actual: region.rgba.len() });
    }
    Ok(())
}

fn validate_placement(placement: SixelPlacement) -> Result<(), SixelError> {
    if placement.column == 0 || placement.row == 0 {
        return Err(SixelError::InvalidPlacement);
    }
    Ok(())
}

fn validate_clear_region(region: SixelClearRegion) -> Result<(), SixelError> {
    validate_placement(region.placement)?;
    if region.columns == 0 || region.rows == 0 {
        return Err(SixelError::ZeroDimension);
    }
    let cells = u64::from(region.columns)
        .checked_mul(u64::from(region.rows))
        .ok_or(SixelError::ArithmeticOverflow)?;
    if cells > MAX_SIXEL_PIXELS {
        return Err(SixelError::PixelLimitExceeded { actual: cells, maximum: MAX_SIXEL_PIXELS });
    }
    let last_row = u32::from(region.placement.row)
        .checked_add(u32::from(region.rows).saturating_sub(1))
        .ok_or(SixelError::ArithmeticOverflow)?;
    if last_row > u32::from(u16::MAX) {
        return Err(SixelError::InvalidPlacement);
    }
    Ok(())
}

fn validate_fallback(bytes: &[u8]) -> Result<(), SixelError> {
    if bytes.len() > MAX_SIXEL_FALLBACK_BYTES {
        return Err(SixelError::FallbackLimitExceeded {
            actual: bytes.len(),
            maximum: MAX_SIXEL_FALLBACK_BYTES,
        });
    }
    Ok(())
}

fn fallback_render(bytes: &[u8]) -> Result<SixelRender, SixelError> {
    let mut fallback = Vec::new();
    fallback
        .try_reserve_exact(bytes.len())
        .map_err(|_| SixelError::AllocationFailed { bytes: bytes.len() })?;
    fallback.extend_from_slice(bytes);
    Ok(SixelRender::new(fallback, SixelRenderPath::CellFallback))
}

fn encode_region(region: SixelImageRegion<'_>) -> Result<Vec<u8>, SixelError> {
    let palette = used_palette(region);
    let mut output = BoundedOutput::new();
    output.push(b"\x1b[")?;
    output.push_decimal(u64::from(region.placement.row))?;
    output.push_byte(b';')?;
    output.push_decimal(u64::from(region.placement.column))?;
    output.push_byte(b'H')?;
    output.push(b"\x1bPq\"1;1;")?;
    output.push_decimal(u64::from(region.width))?;
    output.push_byte(b';')?;
    output.push_decimal(u64::from(region.height))?;

    for (index, used) in palette.iter().copied().enumerate() {
        if !used {
            continue;
        }
        let index = u8::try_from(index).map_err(|_| SixelError::ArithmeticOverflow)?;
        output.push_byte(b'#')?;
        output.push_decimal(u64::from(index))?;
        output.push(b";2;")?;
        output.push_decimal(u64::from(index / 36 * 20))?;
        output.push_byte(b';')?;
        output.push_decimal(u64::from((index / 6) % 6 * 20))?;
        output.push_byte(b';')?;
        output.push_decimal(u64::from(index % 6 * 20))?;
    }

    let bands = region.height.div_ceil(6);
    for band in 0..bands {
        let mut band_palette = [0_u8; MAX_SIXEL_PALETTE_ENTRIES];
        let mut band_len = 0_usize;
        for (index, used) in palette.iter().copied().enumerate() {
            let index = u8::try_from(index).map_err(|_| SixelError::ArithmeticOverflow)?;
            if used && band_has_color(region, band, index) {
                band_palette[band_len] = index;
                band_len += 1;
            }
        }
        for (color_index, index) in band_palette[..band_len].iter().copied().enumerate() {
            output.push_byte(b'#')?;
            output.push_decimal(u64::from(index))?;
            let mut x = 0_u32;
            while x < region.width {
                let value = sixel_value(region, band, x, index);
                let mut run = 1_u32;
                while x.saturating_add(run) < region.width
                    && sixel_value(region, band, x + run, index) == value
                {
                    run += 1;
                }
                push_sixel_run(&mut output, value, run)?;
                x += run;
            }
            if color_index + 1 < band_len {
                output.push_byte(b'$')?;
            }
        }
        if band + 1 < bands {
            output.push_byte(b'-')?;
        }
    }
    output.push(b"\x1b\\")?;
    output.into_result()
}

fn used_palette(region: SixelImageRegion<'_>) -> [bool; MAX_SIXEL_PALETTE_ENTRIES] {
    let mut palette = [false; MAX_SIXEL_PALETTE_ENTRIES];
    for pixel in region.rgba.chunks_exact(4) {
        palette[palette_index(pixel[0], pixel[1], pixel[2], pixel[3]) as usize] = true;
    }
    palette
}

fn band_has_color(region: SixelImageRegion<'_>, band: u32, index: u8) -> bool {
    let first_row = band.saturating_mul(6);
    let last_row = (first_row + 6).min(region.height);
    for row in first_row..last_row {
        let row_start = row as usize * region.width as usize * 4;
        for pixel in region.rgba[row_start..row_start + region.width as usize * 4].chunks_exact(4) {
            if palette_index(pixel[0], pixel[1], pixel[2], pixel[3]) == index {
                return true;
            }
        }
    }
    false
}

fn sixel_value(region: SixelImageRegion<'_>, band: u32, x: u32, index: u8) -> u8 {
    let first_row = band.saturating_mul(6);
    let mut value = 0_u8;
    for offset in 0..6_u32 {
        let row = first_row + offset;
        if row >= region.height {
            break;
        }
        let pixel = (row as usize * region.width as usize + x as usize) * 4;
        if palette_index(
            region.rgba[pixel],
            region.rgba[pixel + 1],
            region.rgba[pixel + 2],
            region.rgba[pixel + 3],
        ) == index
        {
            value |= 1 << offset;
        }
    }
    b'?' + value
}

fn palette_index(red: u8, green: u8, blue: u8, alpha: u8) -> u8 {
    let red = u16::from(red) * u16::from(alpha) / 255;
    let green = u16::from(green) * u16::from(alpha) / 255;
    let blue = u16::from(blue) * u16::from(alpha) / 255;
    let red = u8::try_from((red * 5 + 127) / 255).unwrap_or(5);
    let green = u8::try_from((green * 5 + 127) / 255).unwrap_or(5);
    let blue = u8::try_from((blue * 5 + 127) / 255).unwrap_or(5);
    red * 36 + green * 6 + blue
}

fn push_sixel_run(output: &mut BoundedOutput, value: u8, run: u32) -> Result<(), SixelError> {
    if run >= 3 {
        output.push_byte(b'!')?;
        output.push_decimal(u64::from(run))?;
        output.push_byte(value)
    } else {
        for _ in 0..run {
            output.push_byte(value)?;
        }
        Ok(())
    }
}

struct BoundedOutput {
    bytes: Vec<u8>,
}

impl BoundedOutput {
    fn new() -> Self {
        Self { bytes: Vec::new() }
    }

    fn push(&mut self, bytes: &[u8]) -> Result<(), SixelError> {
        self.reserve(bytes.len())?;
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }

    fn push_byte(&mut self, byte: u8) -> Result<(), SixelError> {
        self.reserve(1)?;
        self.bytes.push(byte);
        Ok(())
    }

    fn push_decimal(&mut self, value: u64) -> Result<(), SixelError> {
        let mut digits = [0_u8; 20];
        let mut length = 0_usize;
        let mut value = value;
        loop {
            digits[digits.len() - length - 1] = b'0' + (value % 10) as u8;
            length += 1;
            value /= 10;
            if value == 0 {
                break;
            }
        }
        self.push(&digits[digits.len() - length..])
    }

    fn reserve(&mut self, additional: usize) -> Result<(), SixelError> {
        let projected =
            self.bytes.len().checked_add(additional).ok_or(SixelError::ArithmeticOverflow)?;
        if projected > MAX_SIXEL_ENCODED_BYTES {
            return Err(SixelError::EncodedLimitExceeded {
                actual: projected,
                maximum: MAX_SIXEL_ENCODED_BYTES,
            });
        }
        self.bytes
            .try_reserve(additional)
            .map_err(|_| SixelError::AllocationFailed { bytes: additional })
    }

    fn into_result(self) -> Result<Vec<u8>, SixelError> {
        if self.bytes.is_empty() {
            return Err(SixelError::ArithmeticOverflow);
        }
        Ok(self.bytes)
    }

    fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource};

    fn profile(generation: u64) -> GraphicsCapabilityProfile {
        let mut profile = GraphicsCapabilityProfile::unknown(generation);
        let result = profile.observe_encoding(
            GraphicsEncoding::Sixel,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        assert!(result.is_ok());
        profile
    }

    #[test]
    fn one_pixel_vector_is_deterministic_and_positioned() {
        let rgba = [255, 0, 0, 255];
        let region = SixelImageRegion::new(3, 2, 1, 1, &rgba);
        let bytes = SixelEncoder::new().encode(&profile(7), region);
        assert_eq!(bytes, Ok(b"\x1b[2;3H\x1bPq\"1;1;1;1#180;2;100;0;0#180@\x1b\\".to_vec()));
    }

    #[test]
    fn unknown_or_malformed_draw_returns_only_complete_cells() {
        let fallback = b"cells\r\n";
        let rgba = [255, 0, 0, 255];
        let region = SixelImageRegion::new(1, 1, 0, 1, &rgba);
        let render =
            SixelEncoder::new().render(&GraphicsCapabilityProfile::unknown(7), region, fallback);
        assert_eq!(render.as_ref().map(SixelRender::as_bytes), Ok(fallback.as_slice()));
        assert!(render.as_ref().is_ok_and(SixelRender::is_cell_fallback));
        assert!(!render.as_ref().is_ok_and(|render| render.as_bytes().contains(&0x1b)));
    }

    #[test]
    fn stale_evidence_cannot_enable_a_draw() {
        let rgba = [0, 255, 0, 255];
        let region = SixelImageRegion::new(1, 1, 1, 1, &rgba);
        let profile = GraphicsCapabilityProfile::unknown(8);
        assert_eq!(
            SixelEncoder::new().encode(&profile, region),
            Err(SixelError::EncodingUnavailable)
        );
    }

    #[test]
    fn clear_is_explicit_and_stateless() {
        let clear = SixelClearRegion::new(4, 3, 2, 2);
        let render = SixelEncoder::new().clear(clear);
        assert_eq!(
            render.map(SixelRender::into_bytes),
            Ok(b"\x1b[3;4H\x1b[2X\x1b[4;4H\x1b[2X".to_vec())
        );
    }

    #[test]
    fn invalid_clear_falls_back_without_partial_erase() {
        let clear = SixelClearRegion::new(1, 0, 2, 1);
        let fallback = b"full cells";
        let render = SixelEncoder::new().clear_or_fallback(&profile(7), clear, fallback);
        assert_eq!(render.as_ref().map(SixelRender::as_bytes), Ok(fallback.as_slice()));
        assert!(render.is_ok_and(|render| render.is_cell_fallback()));
    }

    #[test]
    fn capability_adapter_preserves_only_sixel_evidence() {
        let adapter = SixelCapabilityProfile::from_profile(&profile(9));
        assert!(adapter.is_supported());
        assert!(adapter.supports_for(9));
        assert!(!adapter.supports_for(10));
    }
}
