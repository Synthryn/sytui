//! RGBA surface bounds shared by raster promotion and the surface type itself.

use crate::MAX_PAINT_DIMENSION;

/// Number of bytes in one unpremultiplied RGBA pixel.
pub const RGBA_BYTES_PER_PIXEL: usize = 4;
/// Maximum width or height accepted by the default surface limits.
pub const MAX_RGBA_SURFACE_DIMENSION: u32 = MAX_PAINT_DIMENSION;
/// Maximum number of pixels in one surface.
pub const MAX_RGBA_SURFACE_PIXELS: usize = 16 * 1024 * 1024;
/// Maximum resident pixel bytes in one surface allocation.
pub const MAX_RGBA_SURFACE_MEMORY_BYTES: usize =
    MAX_RGBA_SURFACE_PIXELS.saturating_mul(RGBA_BYTES_PER_PIXEL);
