use std::convert::TryInto;
use std::fmt;

use super::model::{
    MAX_RGBA_SURFACE_BYTES, MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES,
    MAX_RGBA_SURFACE_PIXELS, RGBA_BYTES_PER_PIXEL, RgbaSurfaceArithmetic, RgbaSurfaceAxis,
    RgbaSurfaceError, RgbaSurfaceErrorKind, RgbaSurfaceLayout, RgbaSurfaceLimit, RgbaSurfaceLimits,
    RgbaSurfaceRect,
};

impl RgbaSurfaceError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> RgbaSurfaceErrorKind {
        match self {
            Self::InvalidLimit { .. } => RgbaSurfaceErrorKind::InvalidLimits,
            Self::InvalidDimensions { .. } => RgbaSurfaceErrorKind::InvalidDimensions,
            Self::DimensionLimitExceeded { .. } => RgbaSurfaceErrorKind::DimensionLimitExceeded,
            Self::PixelLimitExceeded { .. } => RgbaSurfaceErrorKind::PixelLimitExceeded,
            Self::ArithmeticOverflow { .. } => RgbaSurfaceErrorKind::ArithmeticOverflow,
            Self::ByteLimitExceeded { .. } => RgbaSurfaceErrorKind::ByteLimitExceeded,
            Self::MemoryLimitExceeded { .. } => RgbaSurfaceErrorKind::MemoryLimitExceeded,
            Self::AllocationFailed { .. } => RgbaSurfaceErrorKind::AllocationFailed,
            Self::CropOutOfBounds { .. } => RgbaSurfaceErrorKind::CropOutOfBounds,
            Self::PixelOutOfBounds { .. } => RgbaSurfaceErrorKind::PixelOutOfBounds,
        }
    }
}

impl fmt::Display for RgbaSurfaceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid RGBA surface {limit:?} limit")
            }
            Self::InvalidDimensions { width, height } => {
                write!(formatter, "RGBA surface dimensions {width}x{height} must be non-zero")
            }
            Self::DimensionLimitExceeded { axis, actual, maximum } => {
                write!(formatter, "RGBA surface {axis:?} {actual} exceeds maximum {maximum}")
            }
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "RGBA surface pixel count {actual} exceeds maximum {maximum}")
            }
            Self::ArithmeticOverflow { operation } => {
                write!(formatter, "RGBA surface {operation:?} arithmetic overflowed")
            }
            Self::ByteLimitExceeded { actual, maximum } => {
                write!(formatter, "RGBA surface bytes {actual} exceed maximum {maximum}")
            }
            Self::MemoryLimitExceeded { actual, maximum } => {
                write!(formatter, "RGBA surface memory {actual} exceeds maximum {maximum}")
            }
            Self::AllocationFailed { bytes } => {
                write!(formatter, "RGBA surface allocation of {bytes} bytes failed")
            }
            Self::CropOutOfBounds { rect, source_width, source_height } => write!(
                formatter,
                "RGBA surface crop at ({},{}) with size {}x{} is outside {}x{}",
                rect.x, rect.y, rect.width, rect.height, source_width, source_height
            ),
            Self::PixelOutOfBounds { x, y, width, height } => {
                write!(formatter, "RGBA surface pixel ({x},{y}) is outside {width}x{height}")
            }
        }
    }
}

impl std::error::Error for RgbaSurfaceError {}

impl RgbaSurfaceLimits {
    /// Construct and validate explicit surface limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds its hard bound.
    pub const fn new(
        max_width: u32,
        max_height: u32,
        max_pixels: usize,
        max_bytes: usize,
        max_memory_bytes: usize,
    ) -> Result<Self, RgbaSurfaceError> {
        let limits = Self { max_width, max_height, max_pixels, max_bytes, max_memory_bytes };
        match limits.validate() {
            Ok(()) => Ok(limits),
            Err(error) => Err(error),
        }
    }

    /// Validate explicit limits against the engine-wide surface bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds its hard bound.
    pub const fn validate(self) -> Result<(), RgbaSurfaceError> {
        if self.max_width == 0 || self.max_width > MAX_RGBA_SURFACE_DIMENSION {
            return Err(RgbaSurfaceError::InvalidLimit { limit: RgbaSurfaceLimit::Width });
        }
        if self.max_height == 0 || self.max_height > MAX_RGBA_SURFACE_DIMENSION {
            return Err(RgbaSurfaceError::InvalidLimit { limit: RgbaSurfaceLimit::Height });
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_RGBA_SURFACE_PIXELS {
            return Err(RgbaSurfaceError::InvalidLimit { limit: RgbaSurfaceLimit::Pixels });
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_RGBA_SURFACE_BYTES {
            return Err(RgbaSurfaceError::InvalidLimit { limit: RgbaSurfaceLimit::Bytes });
        }
        if self.max_memory_bytes == 0 || self.max_memory_bytes > MAX_RGBA_SURFACE_MEMORY_BYTES {
            return Err(RgbaSurfaceError::InvalidLimit { limit: RgbaSurfaceLimit::MemoryBytes });
        }
        Ok(())
    }
}
impl Default for RgbaSurfaceLimits {
    fn default() -> Self {
        Self {
            max_width: MAX_RGBA_SURFACE_DIMENSION,
            max_height: MAX_RGBA_SURFACE_DIMENSION,
            max_pixels: MAX_RGBA_SURFACE_PIXELS,
            max_bytes: MAX_RGBA_SURFACE_BYTES,
            max_memory_bytes: MAX_RGBA_SURFACE_MEMORY_BYTES,
        }
    }
}
impl RgbaSurfaceLayout {
    /// Check dimensions against the default limits without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, arithmetic, or memory limits fail.
    pub fn new<W, H>(width: W, height: H) -> Result<Self, RgbaSurfaceError>
    where
        W: TryInto<u64>,
        H: TryInto<u64>,
    {
        Self::with_limits(width, height, RgbaSurfaceLimits::default())
    }

    /// Check dimensions against explicit limits without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, arithmetic, or memory limits fail.
    pub fn with_limits<W, H>(
        width: W,
        height: H,
        limits: RgbaSurfaceLimits,
    ) -> Result<Self, RgbaSurfaceError>
    where
        W: TryInto<u64>,
        H: TryInto<u64>,
    {
        let width = width.try_into().ok().unwrap_or(u64::MAX);
        let height = height.try_into().ok().unwrap_or(u64::MAX);
        checked_layout(width, height, limits)
    }
}

fn checked_layout(
    width: u64,
    height: u64,
    limits: RgbaSurfaceLimits,
) -> Result<RgbaSurfaceLayout, RgbaSurfaceError> {
    limits.validate()?;
    if width == 0 || height == 0 {
        return Err(RgbaSurfaceError::InvalidDimensions { width, height });
    }
    if width > u64::from(limits.max_width) {
        return Err(RgbaSurfaceError::DimensionLimitExceeded {
            axis: RgbaSurfaceAxis::Width,
            actual: width,
            maximum: limits.max_width,
        });
    }
    if height > u64::from(limits.max_height) {
        return Err(RgbaSurfaceError::DimensionLimitExceeded {
            axis: RgbaSurfaceAxis::Height,
            actual: height,
            maximum: limits.max_height,
        });
    }
    let width = usize::try_from(width).ok().ok_or_else(|| {
        RgbaSurfaceError::ArithmeticOverflow { operation: RgbaSurfaceArithmetic::Dimension }
    })?;
    let height = usize::try_from(height).ok().ok_or_else(|| {
        RgbaSurfaceError::ArithmeticOverflow { operation: RgbaSurfaceArithmetic::Dimension }
    })?;
    let pixels = width
        .checked_mul(height)
        .ok_or(RgbaSurfaceError::ArithmeticOverflow { operation: RgbaSurfaceArithmetic::Pixels })?;
    if pixels > limits.max_pixels {
        return Err(RgbaSurfaceError::PixelLimitExceeded {
            actual: pixels,
            maximum: limits.max_pixels,
        });
    }
    let stride = width
        .checked_mul(RGBA_BYTES_PER_PIXEL)
        .ok_or(RgbaSurfaceError::ArithmeticOverflow { operation: RgbaSurfaceArithmetic::Stride })?;
    let bytes = stride
        .checked_mul(height)
        .ok_or(RgbaSurfaceError::ArithmeticOverflow { operation: RgbaSurfaceArithmetic::Bytes })?;
    if bytes > limits.max_bytes {
        return Err(RgbaSurfaceError::ByteLimitExceeded {
            actual: bytes,
            maximum: limits.max_bytes,
        });
    }
    let total_memory_bytes = bytes;
    if total_memory_bytes > limits.max_memory_bytes {
        return Err(RgbaSurfaceError::MemoryLimitExceeded {
            actual: total_memory_bytes,
            maximum: limits.max_memory_bytes,
        });
    }
    Ok(RgbaSurfaceLayout {
        width: u32::try_from(width).ok().ok_or_else(|| RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Dimension,
        })?,
        height: u32::try_from(height).ok().ok_or_else(|| RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Dimension,
        })?,
        stride,
        bytes,
        total_memory_bytes,
    })
}
pub(super) fn validate_rect(
    rect: RgbaSurfaceRect,
    source_width: u32,
    source_height: u32,
) -> Result<(), RgbaSurfaceError> {
    if rect.width == 0
        || rect.height == 0
        || rect.x >= source_width
        || rect.y >= source_height
        || rect.width > source_width - rect.x
        || rect.height > source_height - rect.y
    {
        return Err(RgbaSurfaceError::CropOutOfBounds { rect, source_width, source_height });
    }
    Ok(())
}
pub(super) fn pixel_offset(stride: usize, x: u32, y: u32) -> Option<usize> {
    let row = usize::try_from(y).ok()?.checked_mul(stride)?;
    let column = usize::try_from(x).ok()?.checked_mul(RGBA_BYTES_PER_PIXEL)?;
    row.checked_add(column)
}
