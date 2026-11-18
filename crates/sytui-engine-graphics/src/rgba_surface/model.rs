use crate::PaintRect;
pub(super) use crate::{
    MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES, MAX_RGBA_SURFACE_PIXELS,
    RGBA_BYTES_PER_PIXEL,
};

/// Maximum pixel bytes in one surface.
pub const MAX_RGBA_SURFACE_BYTES: usize = MAX_RGBA_SURFACE_MEMORY_BYTES;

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
#[non_exhaustive]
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
#[non_exhaustive]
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

/// A checked, allocation-free description of one RGBA surface.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RgbaSurfaceLayout {
    /// Surface width in pixels.
    pub(super) width: u32,
    /// Surface height in pixels.
    pub(super) height: u32,
    /// Bytes between the starts of adjacent rows.
    pub(super) stride: usize,
    /// Pixel bytes required by the complete surface.
    pub(super) bytes: usize,
    /// Resident bytes required by the backing allocation.
    pub(super) total_memory_bytes: usize,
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
    pub(super) layout: RgbaSurfaceLayout,
    pub(super) data: Vec<u8>,
    pub(super) origin_x: i32,
    pub(super) origin_y: i32,
}

/// An immutable, allocation-free view into a surface crop.
#[derive(Clone, Copy)]
pub struct RgbaSurfaceView<'a> {
    pub(super) data: &'a [u8],
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) stride: usize,
}

/// A mutable, allocation-free view into a surface crop.
pub struct RgbaSurfaceViewMut<'a> {
    pub(super) data: &'a mut [u8],
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) stride: usize,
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
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
    ///
    /// # Errors
    ///
    /// Returns [`RgbaSurfaceError`] when the input or the current state is rejected.
    pub fn with_origin<W, H>(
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
}

impl RgbaSurfaceLayout {
    /// Return the surface width in pixels.
    #[must_use]
    pub const fn width(self) -> u32 {
        self.width
    }

    /// Return the surface height in pixels.
    #[must_use]
    pub const fn height(self) -> u32 {
        self.height
    }

    /// Return the bytes between the starts of adjacent rows.
    #[must_use]
    pub const fn stride(self) -> usize {
        self.stride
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
}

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
}
