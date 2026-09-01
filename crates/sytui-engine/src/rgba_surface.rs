//! Bounded, renderer-neutral RGBA pixel storage.
//!
//! This module owns only a zeroed byte buffer and checked views into it. It
//! deliberately does not draw, encode, or depend on a graphics backend.

use std::{convert::TryInto, fmt};

use crate::{MAX_PAINT_DIMENSION, PaintRect};

/// Number of bytes in one unpremultiplied RGBA pixel.
pub const RGBA_BYTES_PER_PIXEL: usize = 4;
/// Maximum width or height accepted by the default surface limits.
pub const MAX_RGBA_SURFACE_DIMENSION: u32 = MAX_PAINT_DIMENSION;
/// Maximum number of pixels in one surface.
pub const MAX_RGBA_SURFACE_PIXELS: usize = 16 * 1024 * 1024;
/// Maximum pixel bytes in one surface.
pub const MAX_RGBA_SURFACE_BYTES: usize =
    MAX_RGBA_SURFACE_PIXELS.saturating_mul(RGBA_BYTES_PER_PIXEL);
/// Maximum resident pixel bytes in one surface allocation.
pub const MAX_RGBA_SURFACE_MEMORY_BYTES: usize = MAX_RGBA_SURFACE_BYTES;

/// The dimension axis that violated a surface bound.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RgbaSurfaceAxis {
    /// Horizontal extent.
    Width,
    /// Vertical extent.
    Height,
}

/// A limit that can reject a surface before allocation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RgbaSurfaceLimit {
    /// Maximum width.
    Width,
    /// Maximum height.
    Height,
    /// Maximum pixel count.
    Pixels,
    /// Maximum pixel byte count.
    Bytes,
    /// Maximum resident memory byte count.
    MemoryBytes,
}

/// Checked arithmetic performed while describing a surface allocation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RgbaSurfaceArithmetic {
    /// Width multiplied by height.
    Pixels,
    /// Width multiplied by bytes per pixel.
    Stride,
    /// Stride multiplied by height.
    Bytes,
    /// Total resident allocation bytes.
    Memory,
    /// A dimension could not be represented by the native index type.
    Dimension,
}

/// Classification for bounded RGBA surface failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RgbaSurfaceErrorKind {
    /// The configured limits are invalid.
    InvalidLimits,
    /// Width or height is zero.
    InvalidDimensions,
    /// Width or height exceeds its configured bound.
    DimensionLimitExceeded,
    /// Pixel count exceeds its configured bound.
    PixelLimitExceeded,
    /// Checked allocation arithmetic overflowed.
    ArithmeticOverflow,
    /// Pixel bytes exceed their configured bound.
    ByteLimitExceeded,
    /// Resident bytes exceed their configured bound.
    MemoryLimitExceeded,
    /// The backing buffer could not be reserved.
    AllocationFailed,
    /// A crop rectangle is empty or outside the surface.
    CropOutOfBounds,
    /// A pixel coordinate is outside the surface or view.
    PixelOutOfBounds,
}

/// Error returned by bounded RGBA surface operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RgbaSurfaceError {
    /// A configured limit is zero or exceeds the hard bound.
    InvalidLimit { limit: RgbaSurfaceLimit },
    /// A surface dimension is zero.
    InvalidDimensions { width: u64, height: u64 },
    /// A surface dimension exceeds its configured bound.
    DimensionLimitExceeded {
        /// Dimension axis that exceeded the bound.
        axis: RgbaSurfaceAxis,
        /// Requested dimension.
        actual: u64,
        /// Configured maximum dimension.
        maximum: u32,
    },
    /// A surface's pixel area exceeds its configured bound.
    PixelLimitExceeded {
        /// Requested pixel count.
        actual: usize,
        /// Configured maximum pixel count.
        maximum: usize,
    },
    /// A checked dimension, stride, byte, or memory operation overflowed.
    ArithmeticOverflow { operation: RgbaSurfaceArithmetic },
    /// A surface's pixel bytes exceed the configured byte bound.
    ByteLimitExceeded {
        /// Requested pixel bytes.
        actual: usize,
        /// Configured maximum pixel bytes.
        maximum: usize,
    },
    /// A surface's resident bytes exceed the configured memory bound.
    MemoryLimitExceeded {
        /// Requested resident bytes.
        actual: usize,
        /// Configured maximum resident bytes.
        maximum: usize,
    },
    /// The backing buffer could not be reserved.
    AllocationFailed {
        /// Requested allocation bytes.
        bytes: usize,
    },
    /// A crop rectangle is empty or outside the source dimensions.
    CropOutOfBounds {
        /// Requested crop rectangle.
        rect: RgbaSurfaceRect,
        /// Source width.
        source_width: u32,
        /// Source height.
        source_height: u32,
    },
    /// A pixel coordinate is outside the source dimensions.
    PixelOutOfBounds {
        /// Requested horizontal coordinate.
        x: u32,
        /// Requested vertical coordinate.
        y: u32,
        /// Source width.
        width: u32,
        /// Source height.
        height: u32,
    },
}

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

/// Bounds used to validate a surface before its backing buffer is allocated.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RgbaSurfaceLimits {
    /// Maximum width.
    pub max_width: u32,
    /// Maximum height.
    pub max_height: u32,
    /// Maximum number of pixels.
    pub max_pixels: usize,
    /// Maximum pixel bytes.
    pub max_bytes: usize,
    /// Maximum resident bytes.
    pub max_memory_bytes: usize,
}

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

/// A checked, allocation-free description of one RGBA surface.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RgbaSurfaceLayout {
    /// Surface width in pixels.
    pub width: u32,
    /// Surface height in pixels.
    pub height: u32,
    /// Bytes between the starts of adjacent rows.
    pub stride: usize,
    /// Pixel bytes required by the complete surface.
    pub bytes: usize,
    /// Resident bytes required by the backing allocation.
    pub total_memory_bytes: usize,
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

    /// Return the checked pixel count.
    #[must_use]
    pub const fn pixels(self) -> usize {
        self.bytes / RGBA_BYTES_PER_PIXEL
    }

    /// Return the checked pixel-byte count.
    #[must_use]
    pub const fn byte_len(self) -> usize {
        self.bytes
    }

    /// Return the checked resident-memory count.
    #[must_use]
    pub const fn memory_bytes(self) -> usize {
        self.total_memory_bytes
    }

    /// Alias for [`Self::byte_len`].
    #[must_use]
    pub const fn bytes(self) -> usize {
        self.byte_len()
    }

    /// Alias for [`Self::memory_bytes`].
    #[must_use]
    pub const fn total_memory(self) -> usize {
        self.memory_bytes()
    }
}

/// A non-empty pixel rectangle used to create a surface view.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RgbaSurfaceRect {
    /// Left coordinate relative to the source.
    pub x: u32,
    /// Top coordinate relative to the source.
    pub y: u32,
    /// Rectangle width.
    pub width: u32,
    /// Rectangle height.
    pub height: u32,
}

impl RgbaSurfaceRect {
    /// Construct a rectangle without applying source bounds.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }
}

impl From<(u32, u32, u32, u32)> for RgbaSurfaceRect {
    fn from((x, y, width, height): (u32, u32, u32, u32)) -> Self {
        Self::new(x, y, width, height)
    }
}

/// An owning, zero-initialized RGBA pixel surface.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RgbaSurface {
    layout: RgbaSurfaceLayout,
    data: Vec<u8>,
    origin_x: i32,
    origin_y: i32,
}

impl RgbaSurface {
    /// Allocate a transparent surface after all bounds and arithmetic checks.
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

    /// Allocate a transparent surface under explicit limits.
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
        let layout = RgbaSurfaceLayout::with_limits(width, height, limits)?;
        let mut data = Vec::new();
        data.try_reserve_exact(layout.bytes)
            .map_err(|_| RgbaSurfaceError::AllocationFailed { bytes: layout.bytes })?;
        data.resize(layout.bytes, 0);
        Ok(Self { layout, data, origin_x: 0, origin_y: 0 })
    }

    /// Allocate a surface whose pixels represent an absolute paint origin.
    pub(crate) fn with_origin<W, H>(
        width: W,
        height: H,
        origin_x: i32,
        origin_y: i32,
    ) -> Result<Self, RgbaSurfaceError>
    where
        W: TryInto<u64>,
        H: TryInto<u64>,
    {
        let mut surface = Self::new(width, height)?;
        surface.origin_x = origin_x;
        surface.origin_y = origin_y;
        Ok(surface)
    }

    /// Allocate a surface only when cross-plane visibility is non-empty.
    ///
    /// The returned surface is local to the resolved visible bounds; callers
    /// retain the visibility result for placement and damage coordinates.
    ///
    /// # Errors
    ///
    /// Returns an error when the visible bounds exceed the supplied surface
    /// limits or allocation fails.
    pub fn from_cross_plane_visibility(
        visibility: crate::CrossPlaneClipResult,
        limits: RgbaSurfaceLimits,
    ) -> Result<Option<Self>, RgbaSurfaceError> {
        if visibility.requires_mask() {
            return Ok(None);
        }
        let Some(bounds) = visibility.raster_bounds() else { return Ok(None) };
        let mut surface = Self::with_limits(bounds.width, bounds.height, limits)?;
        surface.origin_x = bounds.x;
        surface.origin_y = bounds.y;
        Ok(Some(surface))
    }

    /// Allocate a surface from a rounded-aware cross-plane visibility.
    ///
    /// An exact rounded mask that contains no pixels returns `None` before any
    /// backing storage is allocated. For non-empty masks, callers apply the
    /// returned mask after rasterizing the isolated surface.
    ///
    /// # Errors
    ///
    /// Returns an error when the exact visible bounds exceed the supplied
    /// surface limits or allocation fails.
    pub fn from_cross_plane_clip_visibility(
        visibility: &crate::CrossPlaneClipVisibility,
        limits: RgbaSurfaceLimits,
    ) -> Result<Option<Self>, RgbaSurfaceError> {
        let Some(bounds) = visibility.raster_bounds() else { return Ok(None) };
        let mut surface = Self::with_limits(bounds.width, bounds.height, limits)?;
        surface.origin_x = bounds.x;
        surface.origin_y = bounds.y;
        Ok(Some(surface))
    }

    /// Allocate a device-pixel surface from a generation-checked projection.
    ///
    /// # Errors
    ///
    /// Returns an error when the projected bounds exceed the supplied limits
    /// or allocation fails.
    pub fn from_pixel_clip_visibility(
        visibility: &crate::PixelClipVisibility,
        limits: RgbaSurfaceLimits,
    ) -> Result<Option<Self>, RgbaSurfaceError> {
        let Some(bounds) = visibility.device_bounds() else { return Ok(None) };
        let mut surface = Self::with_limits(bounds.width(), bounds.height(), limits)?;
        surface.origin_x = bounds.x();
        surface.origin_y = bounds.y();
        Ok(Some(surface))
    }

    /// Alias for [`Self::with_limits`].
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, arithmetic, or memory limits fail.
    pub fn new_with_limits<W, H>(
        width: W,
        height: H,
        limits: RgbaSurfaceLimits,
    ) -> Result<Self, RgbaSurfaceError>
    where
        W: TryInto<u64>,
        H: TryInto<u64>,
    {
        Self::with_limits(width, height, limits)
    }

    /// Check dimensions without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, arithmetic, or memory limits fail.
    pub fn checked_layout<W, H>(width: W, height: H) -> Result<RgbaSurfaceLayout, RgbaSurfaceError>
    where
        W: TryInto<u64>,
        H: TryInto<u64>,
    {
        RgbaSurfaceLayout::new(width, height)
    }

    /// Check dimensions against explicit limits without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, arithmetic, or memory limits fail.
    pub fn checked_layout_with_limits<W, H>(
        width: W,
        height: H,
        limits: RgbaSurfaceLimits,
    ) -> Result<RgbaSurfaceLayout, RgbaSurfaceError>
    where
        W: TryInto<u64>,
        H: TryInto<u64>,
    {
        RgbaSurfaceLayout::with_limits(width, height, limits)
    }

    /// Return the checked surface layout.
    #[must_use]
    pub const fn layout(&self) -> RgbaSurfaceLayout {
        self.layout
    }

    /// Return the surface width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.layout.width
    }

    /// Return the surface height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.layout.height
    }

    /// Return the absolute origin represented by this surface.
    #[must_use]
    pub const fn origin(&self) -> (i32, i32) {
        (self.origin_x, self.origin_y)
    }

    /// Return the absolute bounds represented by this surface.
    #[must_use]
    pub const fn absolute_bounds(&self) -> PaintRect {
        PaintRect::new(self.origin_x, self.origin_y, self.width(), self.height())
    }

    /// Translate absolute paint coordinates into this surface's local space.
    #[must_use]
    pub fn to_local_rect(&self, rect: PaintRect) -> Option<PaintRect> {
        Some(PaintRect::new(
            rect.x.checked_sub(self.origin_x)?,
            rect.y.checked_sub(self.origin_y)?,
            rect.width,
            rect.height,
        ))
    }

    /// Return bytes between adjacent row starts.
    #[must_use]
    pub const fn stride(&self) -> usize {
        self.layout.stride
    }

    /// Return the number of pixels.
    #[must_use]
    pub const fn pixels(&self) -> usize {
        self.layout.pixels()
    }

    /// Return the number of pixel bytes.
    #[must_use]
    pub const fn byte_len(&self) -> usize {
        self.layout.byte_len()
    }

    /// Return the resident pixel-byte count.
    #[must_use]
    pub const fn memory_bytes(&self) -> usize {
        self.layout.memory_bytes()
    }

    /// Return the backing vector's capacity in bytes.
    #[must_use]
    pub fn capacity(&self) -> usize {
        self.data.capacity()
    }

    /// Alias for [`Self::byte_len`].
    #[must_use]
    pub const fn bytes(&self) -> usize {
        self.byte_len()
    }

    /// Return all pixels in row-major RGBA byte order.
    #[must_use]
    pub fn data(&self) -> &[u8] {
        &self.data
    }

    /// Consume the surface and return its bounded backing storage.
    pub(crate) fn into_data(self) -> Vec<u8> {
        self.data
    }

    /// Return all pixels mutably in row-major RGBA byte order.
    pub fn data_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }

    /// Return an immutable view over the complete surface.
    #[must_use]
    pub fn as_view(&self) -> RgbaSurfaceView<'_> {
        RgbaSurfaceView {
            data: &self.data,
            width: self.width(),
            height: self.height(),
            stride: self.stride(),
        }
    }

    /// Return a mutable view over the complete surface.
    pub fn as_view_mut(&mut self) -> RgbaSurfaceViewMut<'_> {
        let width = self.width();
        let height = self.height();
        let stride = self.stride();
        RgbaSurfaceViewMut { data: &mut self.data, width, height, stride }
    }

    /// Return an immutable crop view without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when the crop is empty or outside the surface.
    pub fn crop<R>(&self, rect: R) -> Result<RgbaSurfaceView<'_>, RgbaSurfaceError>
    where
        R: Into<RgbaSurfaceRect>,
    {
        let rect = rect.into();
        validate_rect(rect, self.width(), self.height())?;
        let start = pixel_offset(self.stride(), rect.x, rect.y).ok_or(
            RgbaSurfaceError::ArithmeticOverflow { operation: RgbaSurfaceArithmetic::Bytes },
        )?;
        let data = self.data.get(start..).ok_or(RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Bytes,
        })?;
        Ok(RgbaSurfaceView { data, width: rect.width, height: rect.height, stride: self.stride() })
    }

    /// Return a mutable crop view without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when the crop is empty or outside the surface.
    pub fn crop_mut<R>(&mut self, rect: R) -> Result<RgbaSurfaceViewMut<'_>, RgbaSurfaceError>
    where
        R: Into<RgbaSurfaceRect>,
    {
        let rect = rect.into();
        let source_width = self.width();
        let source_height = self.height();
        let stride = self.stride();
        validate_rect(rect, source_width, source_height)?;
        let start =
            pixel_offset(stride, rect.x, rect.y).ok_or(RgbaSurfaceError::ArithmeticOverflow {
                operation: RgbaSurfaceArithmetic::Bytes,
            })?;
        let data = self.data.get_mut(start..).ok_or(RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Bytes,
        })?;
        Ok(RgbaSurfaceViewMut { data, width: rect.width, height: rect.height, stride })
    }

    /// Return an immutable crop view using four coordinates.
    ///
    /// # Errors
    ///
    /// Returns an error when the crop is empty or outside the surface.
    pub fn crop_at(
        &self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<RgbaSurfaceView<'_>, RgbaSurfaceError> {
        self.crop(RgbaSurfaceRect::new(x, y, width, height))
    }

    /// Return a mutable crop view using four coordinates.
    ///
    /// # Errors
    ///
    /// Returns an error when the crop is empty or outside the surface.
    pub fn crop_at_mut(
        &mut self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<RgbaSurfaceViewMut<'_>, RgbaSurfaceError> {
        self.crop_mut(RgbaSurfaceRect::new(x, y, width, height))
    }

    /// Return one RGBA pixel, or `None` for an out-of-bounds coordinate.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> Option<[u8; RGBA_BYTES_PER_PIXEL]> {
        self.as_view().pixel(x, y)
    }

    /// Return one mutable RGBA pixel, or `None` for an out-of-bounds coordinate.
    pub fn pixel_mut(&mut self, x: u32, y: u32) -> Option<&mut [u8; RGBA_BYTES_PER_PIXEL]> {
        if x >= self.width() || y >= self.height() {
            return None;
        }
        let start = pixel_offset(self.stride(), x, y)?;
        let end = start.checked_add(RGBA_BYTES_PER_PIXEL)?;
        self.data.get_mut(start..end).and_then(|bytes| bytes.try_into().ok())
    }

    /// Set one RGBA pixel.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinate is outside the surface.
    pub fn set_pixel(
        &mut self,
        x: u32,
        y: u32,
        pixel: [u8; RGBA_BYTES_PER_PIXEL],
    ) -> Result<(), RgbaSurfaceError> {
        let width = self.width();
        let height = self.height();
        let destination = self.pixel_mut(x, y).ok_or(RgbaSurfaceError::PixelOutOfBounds {
            x,
            y,
            width,
            height,
        })?;
        *destination = pixel;
        Ok(())
    }

    /// Clear every pixel to transparent black while retaining the allocation.
    pub fn clear(&mut self) {
        self.data.fill(0);
    }

    /// Fill every pixel with one RGBA value.
    pub fn fill(&mut self, pixel: [u8; RGBA_BYTES_PER_PIXEL]) {
        for destination in self.data.chunks_exact_mut(RGBA_BYTES_PER_PIXEL) {
            destination.copy_from_slice(&pixel);
        }
    }
}

/// An immutable, allocation-free view into a surface crop.
#[derive(Clone, Copy)]
pub struct RgbaSurfaceView<'a> {
    data: &'a [u8],
    width: u32,
    height: u32,
    stride: usize,
}

impl fmt::Debug for RgbaSurfaceView<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut debug = formatter.debug_struct("RgbaSurfaceView");
        debug.field("width", &self.width);
        debug.field("height", &self.height);
        debug.field("stride", &self.stride);
        debug.field("rows", &LogicalRows { view: self });
        debug.finish()
    }
}

impl PartialEq for RgbaSurfaceView<'_> {
    fn eq(&self, other: &Self) -> bool {
        logical_rows_equal(self, other)
    }
}

impl Eq for RgbaSurfaceView<'_> {}

struct LogicalRows<'view, 'data> {
    view: &'view RgbaSurfaceView<'data>,
}

impl fmt::Debug for LogicalRows<'_, '_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut rows = formatter.debug_list();
        for y in 0..self.view.height {
            if let Some(row) = self.view.row(y) {
                rows.entry(&row);
            }
        }
        rows.finish()
    }
}

impl RgbaSurfaceView<'_> {
    /// Return the view width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.width
    }

    /// Return the view height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.height
    }

    /// Return the source stride retained by this view.
    #[must_use]
    pub const fn stride(&self) -> usize {
        self.stride
    }

    /// Return the logical pixel count.
    #[must_use]
    pub fn pixels(&self) -> usize {
        usize::try_from(self.width)
            .ok()
            .and_then(|width| {
                usize::try_from(self.height).ok().and_then(|height| width.checked_mul(height))
            })
            .unwrap_or(0)
    }

    /// Return the logical pixel-byte count.
    #[must_use]
    pub fn byte_len(&self) -> usize {
        self.pixels().saturating_mul(RGBA_BYTES_PER_PIXEL)
    }

    /// Return the logical bytes covered by this view.
    #[must_use]
    pub fn memory_bytes(&self) -> usize {
        self.byte_len()
    }

    /// Return one row's visible RGBA bytes.
    #[must_use]
    pub fn row(&self, y: u32) -> Option<&[u8]> {
        let range = self.row_range(y)?;
        self.data.get(range)
    }

    /// Return one RGBA pixel, or `None` for an out-of-bounds coordinate.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> Option<[u8; RGBA_BYTES_PER_PIXEL]> {
        let range = self.pixel_range(x, y)?;
        self.data.get(range).and_then(|bytes| bytes.try_into().ok())
    }

    /// Return an immutable nested crop view without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when the crop is empty or outside the view.
    pub fn crop<R>(&self, rect: R) -> Result<RgbaSurfaceView<'_>, RgbaSurfaceError>
    where
        R: Into<RgbaSurfaceRect>,
    {
        let rect = rect.into();
        validate_rect(rect, self.width, self.height)?;
        let start =
            self.pixel_offset(rect.x, rect.y).ok_or(RgbaSurfaceError::ArithmeticOverflow {
                operation: RgbaSurfaceArithmetic::Bytes,
            })?;
        let data = self.data.get(start..).ok_or(RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Bytes,
        })?;
        Ok(Self { data, width: rect.width, height: rect.height, stride: self.stride })
    }

    fn row_range(&self, y: u32) -> Option<std::ops::Range<usize>> {
        if y >= self.height {
            return None;
        }
        let start = usize::try_from(y).ok()?.checked_mul(self.stride)?;
        let width = usize::try_from(self.width).ok()?;
        let row_bytes = width.checked_mul(RGBA_BYTES_PER_PIXEL)?;
        let end = start.checked_add(row_bytes)?;
        Some(start..end)
    }

    fn pixel_offset(&self, x: u32, y: u32) -> Option<usize> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let row = usize::try_from(y).ok()?.checked_mul(self.stride)?;
        let column = usize::try_from(x).ok()?.checked_mul(RGBA_BYTES_PER_PIXEL)?;
        row.checked_add(column)
    }

    fn pixel_range(&self, x: u32, y: u32) -> Option<std::ops::Range<usize>> {
        let start = self.pixel_offset(x, y)?;
        let end = start.checked_add(RGBA_BYTES_PER_PIXEL)?;
        Some(start..end)
    }
}

/// A mutable, allocation-free view into a surface crop.
pub struct RgbaSurfaceViewMut<'a> {
    data: &'a mut [u8],
    width: u32,
    height: u32,
    stride: usize,
}

impl fmt::Debug for RgbaSurfaceViewMut<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let view = self.as_view();
        let mut debug = formatter.debug_struct("RgbaSurfaceViewMut");
        debug.field("width", &self.width);
        debug.field("height", &self.height);
        debug.field("stride", &self.stride);
        debug.field("rows", &LogicalRows { view: &view });
        debug.finish()
    }
}

impl PartialEq for RgbaSurfaceViewMut<'_> {
    fn eq(&self, other: &Self) -> bool {
        let left = self.as_view();
        let right = other.as_view();
        logical_rows_equal(&left, &right)
    }
}

impl Eq for RgbaSurfaceViewMut<'_> {}

impl RgbaSurfaceViewMut<'_> {
    /// Return the view width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.width
    }

    /// Return the view height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.height
    }

    /// Return the source stride retained by this view.
    #[must_use]
    pub const fn stride(&self) -> usize {
        self.stride
    }

    /// Return the logical pixel count.
    #[must_use]
    pub fn pixels(&self) -> usize {
        usize::try_from(self.width)
            .ok()
            .and_then(|width| {
                usize::try_from(self.height).ok().and_then(|height| width.checked_mul(height))
            })
            .unwrap_or(0)
    }

    /// Return the logical pixel-byte count.
    #[must_use]
    pub fn byte_len(&self) -> usize {
        self.pixels().saturating_mul(RGBA_BYTES_PER_PIXEL)
    }

    /// Return the logical bytes covered by this view.
    #[must_use]
    pub fn memory_bytes(&self) -> usize {
        self.byte_len()
    }

    /// Return one row's visible RGBA bytes.
    pub fn row_mut(&mut self, y: u32) -> Option<&mut [u8]> {
        let range = self.row_range(y)?;
        self.data.get_mut(range)
    }

    /// Return one pixel mutably, or `None` for an out-of-bounds coordinate.
    pub fn pixel_mut(&mut self, x: u32, y: u32) -> Option<&mut [u8; RGBA_BYTES_PER_PIXEL]> {
        let range = self.pixel_range(x, y)?;
        self.data.get_mut(range).and_then(|bytes| bytes.try_into().ok())
    }

    /// Return one pixel, or `None` for an out-of-bounds coordinate.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> Option<[u8; RGBA_BYTES_PER_PIXEL]> {
        let range = self.pixel_range(x, y)?;
        self.data.get(range).and_then(|bytes| bytes.try_into().ok())
    }

    /// Set one pixel in this view.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinate is outside the view.
    pub fn set_pixel(
        &mut self,
        x: u32,
        y: u32,
        pixel: [u8; RGBA_BYTES_PER_PIXEL],
    ) -> Result<(), RgbaSurfaceError> {
        let width = self.width();
        let height = self.height();
        let destination = self.pixel_mut(x, y).ok_or(RgbaSurfaceError::PixelOutOfBounds {
            x,
            y,
            width,
            height,
        })?;
        *destination = pixel;
        Ok(())
    }

    /// Clear visible pixels in this view without touching neighboring rows.
    pub fn clear(&mut self) {
        for y in 0..self.height {
            if let Some(row) = self.row_mut(y) {
                row.fill(0);
            }
        }
    }

    /// Reborrow this mutable view as an immutable view.
    #[must_use]
    pub fn as_view(&self) -> RgbaSurfaceView<'_> {
        RgbaSurfaceView {
            data: self.data,
            width: self.width,
            height: self.height,
            stride: self.stride,
        }
    }

    /// Return a mutable nested crop view without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when the crop is empty or outside the view.
    pub fn crop<R>(&mut self, rect: R) -> Result<RgbaSurfaceViewMut<'_>, RgbaSurfaceError>
    where
        R: Into<RgbaSurfaceRect>,
    {
        let rect = rect.into();
        validate_rect(rect, self.width, self.height)?;
        let start =
            self.pixel_offset(rect.x, rect.y).ok_or(RgbaSurfaceError::ArithmeticOverflow {
                operation: RgbaSurfaceArithmetic::Bytes,
            })?;
        let data = self.data.get_mut(start..).ok_or(RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Bytes,
        })?;
        Ok(RgbaSurfaceViewMut { data, width: rect.width, height: rect.height, stride: self.stride })
    }

    fn row_range(&self, y: u32) -> Option<std::ops::Range<usize>> {
        if y >= self.height {
            return None;
        }
        let start = usize::try_from(y).ok()?.checked_mul(self.stride)?;
        let width = usize::try_from(self.width).ok()?;
        let row_bytes = width.checked_mul(RGBA_BYTES_PER_PIXEL)?;
        let end = start.checked_add(row_bytes)?;
        Some(start..end)
    }

    fn pixel_offset(&self, x: u32, y: u32) -> Option<usize> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let row = usize::try_from(y).ok()?.checked_mul(self.stride)?;
        let column = usize::try_from(x).ok()?.checked_mul(RGBA_BYTES_PER_PIXEL)?;
        row.checked_add(column)
    }

    fn pixel_range(&self, x: u32, y: u32) -> Option<std::ops::Range<usize>> {
        let start = self.pixel_offset(x, y)?;
        let end = start.checked_add(RGBA_BYTES_PER_PIXEL)?;
        Some(start..end)
    }
}

fn logical_rows_equal(left: &RgbaSurfaceView<'_>, right: &RgbaSurfaceView<'_>) -> bool {
    left.width == right.width
        && left.height == right.height
        && (0..left.height).all(|y| left.row(y) == right.row(y))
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
    let width = usize::try_from(width).map_err(|_| RgbaSurfaceError::ArithmeticOverflow {
        operation: RgbaSurfaceArithmetic::Dimension,
    })?;
    let height = usize::try_from(height).map_err(|_| RgbaSurfaceError::ArithmeticOverflow {
        operation: RgbaSurfaceArithmetic::Dimension,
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
        width: u32::try_from(width).map_err(|_| RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Dimension,
        })?,
        height: u32::try_from(height).map_err(|_| RgbaSurfaceError::ArithmeticOverflow {
            operation: RgbaSurfaceArithmetic::Dimension,
        })?,
        stride,
        bytes,
        total_memory_bytes,
    })
}

fn validate_rect(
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

fn pixel_offset(stride: usize, x: u32, y: u32) -> Option<usize> {
    let row = usize::try_from(y).ok()?.checked_mul(stride)?;
    let column = usize::try_from(x).ok()?.checked_mul(RGBA_BYTES_PER_PIXEL)?;
    row.checked_add(column)
}

/// Compatibility spelling for callers that name the allocation by its role.
pub type OffscreenSurface = RgbaSurface;
/// Compatibility spelling for callers that include the pixel format in the name.
pub type OffscreenRgbaSurface = RgbaSurface;
/// Compatibility spelling for immutable crop views.
pub type OffscreenSurfaceView<'a> = RgbaSurfaceView<'a>;
/// Compatibility spelling for mutable crop views.
pub type OffscreenSurfaceViewMut<'a> = RgbaSurfaceViewMut<'a>;
/// Compatibility spelling for the surface error.
pub type OffscreenSurfaceError = RgbaSurfaceError;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PaintRect;

    #[test]
    fn layout_and_new_are_transparent_and_exactly_sized() {
        let layout = RgbaSurface::checked_layout(3_u32, 2_u32).expect("layout");
        assert_eq!(layout.width, 3);
        assert_eq!(layout.height, 2);
        assert_eq!(layout.stride, 12);
        assert_eq!(layout.bytes, 24);
        assert_eq!(layout.total_memory_bytes, 24);

        let surface = RgbaSurface::new(3_u32, 2_u32).expect("surface");
        assert_eq!(surface.data().len(), 24);
        assert_eq!(surface.capacity(), 24);
        assert!(surface.data().iter().all(|byte| *byte == 0));
    }

    #[test]
    fn cross_plane_visibility_is_resolved_before_surface_allocation() {
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(1, 1, 2, 2)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(0, 0, 4, 4)).expect("visibility");
        let surface =
            RgbaSurface::from_cross_plane_visibility(visibility, RgbaSurfaceLimits::default())
                .expect("visible allocation")
                .expect("non-empty visibility");
        assert_eq!((surface.width(), surface.height()), (2, 2));

        let empty =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(8, 8, 2, 2)).expect("empty clip");
        let visibility = empty.resolve(PaintRect::new(0, 0, 4, 4)).expect("empty visibility");
        assert!(
            RgbaSurface::from_cross_plane_visibility(visibility, RgbaSurfaceLimits::default())
                .expect("empty allocation")
                .is_none()
        );
    }

    #[test]
    fn limits_reject_area_bytes_and_memory_before_allocation() {
        let limits = RgbaSurfaceLimits::new(4, 4, 3, 64, 64).expect("limits");
        assert_eq!(
            RgbaSurface::with_limits(2_u32, 2_u32, limits).expect_err("area limit"),
            RgbaSurfaceError::PixelLimitExceeded { actual: 4, maximum: 3 }
        );

        let limits = RgbaSurfaceLimits::new(4, 4, 16, 15, 64).expect("limits");
        assert_eq!(
            RgbaSurface::with_limits(2_u32, 2_u32, limits).expect_err("byte limit"),
            RgbaSurfaceError::ByteLimitExceeded { actual: 16, maximum: 15 }
        );

        let limits = RgbaSurfaceLimits::new(4, 4, 16, 64, 15).expect("limits");
        assert_eq!(
            RgbaSurface::with_limits(2_u32, 2_u32, limits).expect_err("memory limit"),
            RgbaSurfaceError::MemoryLimitExceeded { actual: 16, maximum: 15 }
        );

        assert!(matches!(
            RgbaSurface::checked_layout(0_u32, 2_u32),
            Err(RgbaSurfaceError::InvalidDimensions { .. })
        ));
        assert!(matches!(
            RgbaSurface::checked_layout(u64::from(MAX_RGBA_SURFACE_DIMENSION) + 1, 1_u32),
            Err(RgbaSurfaceError::DimensionLimitExceeded { axis: RgbaSurfaceAxis::Width, .. })
        ));
    }

    #[test]
    fn crop_views_keep_parent_stride_and_only_clear_their_pixels() {
        let mut surface = RgbaSurface::new(4_u32, 3_u32).expect("surface");
        surface.set_pixel(0, 0, [1, 2, 3, 4]).expect("pixel");
        surface.set_pixel(2, 1, [5, 6, 7, 8]).expect("pixel");

        {
            let mut crop = surface.crop_mut((1, 1, 2, 2)).expect("crop");
            assert_eq!((crop.width(), crop.height(), crop.stride()), (2, 2, 16));
            assert_eq!(crop.pixel(1, 0), Some([5, 6, 7, 8]));
            crop.set_pixel(0, 0, [9, 10, 11, 12]).expect("crop pixel");
            crop.clear();
            assert_eq!(crop.pixel(0, 0), Some([0, 0, 0, 0]));
        }

        assert_eq!(surface.pixel(0, 0), Some([1, 2, 3, 4]));
        assert_eq!(surface.pixel(2, 1), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(3, 2), Some([0, 0, 0, 0]));
        assert!(surface.crop_at(3, 2, 2, 1).is_err());
        assert!(surface.pixel(4, 0).is_none());
    }

    #[test]
    fn pixel_mut_and_set_pixel_reject_the_width_boundary() {
        let mut surface = RgbaSurface::new(2_u32, 1_u32).expect("surface");
        assert!(surface.pixel_mut(2, 0).is_none());
        assert_eq!(
            surface.set_pixel(2, 0, [1, 2, 3, 4]),
            Err(RgbaSurfaceError::PixelOutOfBounds { x: 2, y: 0, width: 2, height: 1 })
        );
        assert_eq!(surface.data(), &[0; 8]);
    }

    #[test]
    fn crop_debug_and_equality_ignore_neighboring_and_trailing_bytes() {
        let mut left = RgbaSurface::new(4_u32, 2_u32).expect("surface");
        let mut right = RgbaSurface::new(4_u32, 2_u32).expect("surface");
        left.set_pixel(1, 0, [1, 2, 3, 4]).expect("pixel");
        right.set_pixel(1, 0, [1, 2, 3, 4]).expect("pixel");
        left.set_pixel(3, 1, [9, 9, 9, 9]).expect("neighbor");
        right.set_pixel(3, 1, [8, 8, 8, 8]).expect("neighbor");

        let left = left.crop_at(1, 0, 1, 1).expect("crop");
        let right = right.crop_at(1, 0, 1, 1).expect("crop");
        assert_eq!(left, right);
        assert_eq!(format!("{left:?}"), format!("{right:?}"));
        assert!(!format!("{left:?}").contains('9'));
    }

    #[test]
    fn layout_accounting_holds_across_small_dimension_boundary() {
        for width in 1_u32..=32 {
            for height in 1_u32..=32 {
                let layout = RgbaSurface::checked_layout(width, height).expect("layout");
                assert_eq!(layout.stride, usize::try_from(width).expect("width") * 4);
                assert_eq!(
                    layout.bytes,
                    usize::try_from(width).expect("width")
                        * usize::try_from(height).expect("height")
                        * RGBA_BYTES_PER_PIXEL
                );
                assert_eq!(layout.total_memory_bytes, layout.bytes);
            }
        }
    }

    #[test]
    fn repeated_surfaces_release_their_owned_buffer() {
        for _ in 0..64 {
            let surface = RgbaSurface::new(32_u32, 32_u32).expect("surface");
            assert_eq!(surface.memory_bytes(), 32 * 32 * RGBA_BYTES_PER_PIXEL);
            assert_eq!(surface.capacity(), surface.memory_bytes());
        }
    }
}
