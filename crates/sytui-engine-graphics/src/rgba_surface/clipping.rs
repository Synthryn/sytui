use super::{
    model::{
        RgbaSurface, RgbaSurfaceArithmetic, RgbaSurfaceError, RgbaSurfaceLimits, RgbaSurfaceRect,
        RgbaSurfaceView, RgbaSurfaceViewMut,
    },
    validation::{pixel_offset, validate_rect},
};

impl RgbaSurface {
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
}

impl RgbaSurfaceView<'_> {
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
}

impl RgbaSurfaceViewMut<'_> {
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
}
