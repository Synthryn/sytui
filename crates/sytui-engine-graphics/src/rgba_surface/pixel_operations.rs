//! Pixel-level reads, writes and comparisons on RGBA surfaces and their views.

use std::fmt;

use super::{
    model::{
        RGBA_BYTES_PER_PIXEL, RgbaSurface, RgbaSurfaceError, RgbaSurfaceView, RgbaSurfaceViewMut,
    },
    validation::pixel_offset,
};

impl RgbaSurface {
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
        for destination in self.data.as_chunks_mut::<RGBA_BYTES_PER_PIXEL>().0 {
            destination.copy_from_slice(&pixel);
        }
    }
}

impl RgbaSurfaceView<'_> {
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

    pub(super) fn pixel_offset(&self, x: u32, y: u32) -> Option<usize> {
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

impl RgbaSurfaceViewMut<'_> {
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

    pub(super) fn pixel_offset(&self, x: u32, y: u32) -> Option<usize> {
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

impl fmt::Debug for RgbaSurfaceView<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut debug = f.debug_struct("RgbaSurfaceView");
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut rows = f.debug_list();
        for y in 0..self.view.height {
            if let Some(row) = self.view.row(y) {
                rows.entry(&row);
            }
        }
        rows.finish()
    }
}
impl fmt::Debug for RgbaSurfaceViewMut<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let view = self.as_view();
        let mut debug = f.debug_struct("RgbaSurfaceViewMut");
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
fn logical_rows_equal(left: &RgbaSurfaceView<'_>, right: &RgbaSurfaceView<'_>) -> bool {
    left.width == right.width
        && left.height == right.height
        && (0..left.height).all(|y| left.row(y) == right.row(y))
}
