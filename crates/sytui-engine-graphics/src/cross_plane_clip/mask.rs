use super::geometry::fingerprint_rect;
use super::mask_build::mask_pixel_count;
use super::{
    CellSpan, CrossPlaneClipError, CrossPlaneClipErrorKind, MAX_CROSS_PLANE_MASK_BYTES, PaintRect,
};

/// A bounded binary coverage mask for a rounded cross-plane clip.
///
/// The mask is allocated only for the smallest outer intersection that can
/// contain output. Coordinates exposed by [`Self::pixel`] are local to
/// [`Self::bounds`]; [`Self::pixel_at`] is the absolute-coordinate spelling.
/// A value of `u8::MAX` means that the pixel is retained and zero means that
/// it is clipped. Rounded clips currently have binary coverage by design.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipMask {
    pub(super) bounds: PaintRect,
    pub(super) pixels: Box<[u8]>,
    pub(super) depth: usize,
    pub(super) shape_generation: u64,
}

impl CrossPlaneClipMask {
    /// Admit a bounded binary mask supplied by a generation-bound wire
    /// boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when the data length, coverage values, or geometry
    /// exceeds the same bounds used by native mask construction.
    pub fn from_binary_data(
        bounds: PaintRect,
        depth: usize,
        shape_generation: u64,
        data: &[u8],
    ) -> Result<Self, CrossPlaneClipError> {
        let mut mask = Self::new(bounds, depth, shape_generation)?;
        if data.len() != mask.pixels.len() {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane rounded clip mask data length does not match its bounds",
            ));
        }
        if data.iter().any(|coverage| *coverage != 0 && *coverage != u8::MAX) {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane rounded clip mask coverage must be binary",
            ));
        }
        mask.pixels.copy_from_slice(data);
        Ok(mask)
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn new(
        bounds: PaintRect,
        depth: usize,
        shape_generation: u64,
    ) -> Result<Self, CrossPlaneClipError> {
        let pixels = mask_pixel_count(bounds)?;
        let mut data = Vec::new();
        data.try_reserve_exact(pixels).map_err(|_| {
            CrossPlaneClipError::new(
                CrossPlaneClipErrorKind::LimitExceeded,
                format!("cross-plane rounded clip mask allocation exceeds {MAX_CROSS_PLANE_MASK_BYTES} bytes"),
            )
        })?;
        data.resize(pixels, u8::MAX);
        Ok(Self { bounds, pixels: data.into_boxed_slice(), depth, shape_generation })
    }

    /// Return the absolute bounds covered by this mask.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the mask width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.bounds.width
    }

    /// Return the mask height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.bounds.height
    }

    /// Return the number of clip entries used by this mask.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return the admitted rounded-shape generation used to build this mask.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.shape_generation
    }

    /// Return the number of mask pixels.
    #[must_use]
    pub fn pixels(&self) -> usize {
        self.pixels.len()
    }

    /// Return the resident mask bytes.
    #[must_use]
    pub fn byte_len(&self) -> usize {
        self.pixels.len()
    }

    /// Return whether every pixel is clipped by the rounded shape.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pixels.iter().all(|coverage| *coverage == 0)
    }

    /// Return the binary mask bytes in row-major order.
    #[must_use]
    pub fn data(&self) -> &[u8] {
        &self.pixels
    }

    /// Return one local mask pixel, or `None` outside the mask.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> Option<u8> {
        if x >= self.width() || y >= self.height() {
            return None;
        }
        let width = usize::try_from(self.width()).ok()?;
        let index =
            usize::try_from(y).ok()?.checked_mul(width)?.checked_add(usize::try_from(x).ok()?)?;
        self.pixels.get(index).copied()
    }

    /// Return one absolute-coordinate mask pixel, or `None` outside the mask.
    #[must_use]
    pub fn pixel_at(&self, x: i32, y: i32) -> Option<u8> {
        let x = u32::try_from(i64::from(x).checked_sub(i64::from(self.bounds.x))?).ok()?;
        let y = u32::try_from(i64::from(y).checked_sub(i64::from(self.bounds.y))?).ok()?;
        self.pixel(x, y)
    }

    /// Return whether one local pixel is retained by the mask.
    #[must_use]
    pub fn contains(&self, x: u32, y: u32) -> bool {
        self.pixel(x, y).is_some_and(|coverage| coverage != 0)
    }

    /// Return whether one absolute pixel is retained by the mask.
    #[must_use]
    pub fn contains_at(&self, x: i32, y: i32) -> bool {
        self.pixel_at(x, y).is_some_and(|coverage| coverage != 0)
    }

    /// Return whether a complete grapheme span remains inside this mask.
    #[must_use]
    pub fn contains_cell_span_at(&self, span: &CellSpan, origin: (i32, i32)) -> bool {
        let Some(column) =
            i32::try_from(span.column()).ok().and_then(|column| column.checked_add(origin.0))
        else {
            return false;
        };
        let Some(row) = i32::try_from(span.row()).ok().and_then(|row| row.checked_add(origin.1))
        else {
            return false;
        };
        (0..span.width()).all(|offset| {
            i32::try_from(offset)
                .ok()
                .and_then(|offset| column.checked_add(offset))
                .is_some_and(|x| self.contains_at(x, row))
        })
    }

    /// Return a stable fingerprint for mask-aware damage and caches.
    #[must_use]
    pub fn geometry_hash(&self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_rect(&mut hash, self.bounds);
        hash ^= u64::try_from(self.depth).unwrap_or(u64::MAX);
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= self.shape_generation;
        hash = hash.wrapping_mul(1_099_511_628_211);
        for coverage in self.pixels.iter().copied() {
            hash ^= u64::from(coverage);
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash
    }

    /// Apply this mask to an isolated raster surface in absolute coordinates.
    ///
    /// Pixels outside the mask's retained coverage become transparent black;
    /// retained pixels keep their RGB channels while their alpha is scaled by
    /// binary coverage. The target may be larger than the mask, but no pixels
    /// outside the mask bounds are touched.
    ///
    /// # Errors
    ///
    /// Returns an error when target geometry cannot be intersected safely.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn apply_to(&self, surface: &mut crate::RgbaSurface) -> Result<(), CrossPlaneClipError> {
        let target =
            crate::cross_plane_clip::intersect_paint_rects(self.bounds, surface.absolute_bounds())?;
        let Some(target) = target else { return Ok(()) };
        if self.bounds == surface.absolute_bounds()
            && self.pixels.len().checked_mul(crate::RGBA_BYTES_PER_PIXEL)
                == Some(surface.data().len())
        {
            for (coverage, pixel) in self
                .pixels
                .iter()
                .zip(surface.data_mut().chunks_exact_mut(crate::RGBA_BYTES_PER_PIXEL))
            {
                if *coverage == 0 {
                    pixel.fill(0);
                }
            }
            return Ok(());
        }
        let width = usize::try_from(self.width()).map_err(|_| {
            CrossPlaneClipError::overflow("cross-plane mask width cannot be indexed")
        })?;
        let left =
            usize::try_from(i64::from(target.x).checked_sub(i64::from(self.bounds.x)).ok_or_else(
                || CrossPlaneClipError::overflow("cross-plane mask horizontal offset overflowed"),
            )?)
            .map_err(|_| {
                CrossPlaneClipError::overflow("cross-plane mask horizontal offset overflowed")
            })?;
        let top =
            usize::try_from(i64::from(target.y).checked_sub(i64::from(self.bounds.y)).ok_or_else(
                || CrossPlaneClipError::overflow("cross-plane mask vertical offset overflowed"),
            )?)
            .map_err(|_| {
                CrossPlaneClipError::overflow("cross-plane mask vertical offset overflowed")
            })?;
        let surface_origin = surface.origin();
        for y in 0..target.height {
            let mask_y = top
                .checked_add(usize::try_from(y).map_err(|_| {
                    CrossPlaneClipError::overflow("cross-plane mask vertical index overflowed")
                })?)
                .ok_or_else(|| {
                    CrossPlaneClipError::overflow("cross-plane mask vertical index overflowed")
                })?;
            let surface_y = u32::try_from(
                i64::from(target.y)
                    .checked_add(i64::from(y))
                    .and_then(|value| value.checked_sub(i64::from(surface_origin.1)))
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow(
                            "cross-plane surface vertical index overflowed",
                        )
                    })?,
            )
            .map_err(|_| {
                CrossPlaneClipError::overflow("cross-plane surface vertical index overflowed")
            })?;
            for x in 0..target.width {
                let mask_x = left
                    .checked_add(usize::try_from(x).map_err(|_| {
                        CrossPlaneClipError::overflow(
                            "cross-plane mask horizontal index overflowed",
                        )
                    })?)
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow(
                            "cross-plane mask horizontal index overflowed",
                        )
                    })?;
                let mask_index = mask_y
                    .checked_mul(width)
                    .and_then(|value| value.checked_add(mask_x))
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow("cross-plane mask index overflowed")
                    })?;
                let coverage = self.pixels.get(mask_index).copied().ok_or_else(|| {
                    CrossPlaneClipError::invalid("cross-plane mask data is inconsistent")
                })?;
                let surface_x = u32::try_from(
                    i64::from(target.x)
                        .checked_add(i64::from(x))
                        .and_then(|value| value.checked_sub(i64::from(surface_origin.0)))
                        .ok_or_else(|| {
                            CrossPlaneClipError::overflow(
                                "cross-plane surface horizontal index overflowed",
                            )
                        })?,
                )
                .map_err(|_| {
                    CrossPlaneClipError::overflow("cross-plane surface horizontal index overflowed")
                })?;
                let destination = surface.pixel_mut(surface_x, surface_y).ok_or_else(|| {
                    CrossPlaneClipError::invalid("cross-plane mask target is outside its surface")
                })?;
                if coverage == 0 {
                    destination.fill(0);
                }
            }
        }
        Ok(())
    }

    /// Alias for [`Self::apply_to`].
    ///
    /// # Errors
    ///
    /// Returns an error when target geometry or mask indexing is inconsistent.
    pub fn apply(&self, surface: &mut crate::RgbaSurface) -> Result<(), CrossPlaneClipError> {
        self.apply_to(surface)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CrossPlaneClipChain, PaintClip, PaintClipChain, PaintTransform};

    fn rect(x: i32, y: i32, width: u32, height: u32) -> PaintRect {
        PaintRect::new(x, y, width, height)
    }

    fn scaled_nested_negative_mask() -> CrossPlaneClipMask {
        let clips = PaintClipChain::from_clips([
            PaintClip::rect(rect(-20, -20, 40, 40)),
            PaintClip::rounded_rect(rect(-5, -4, 8, 8), 3)
                .with_transform(PaintTransform::scale(2, 2))
                .with_parent(0),
            PaintClip::rounded_rect(rect(-4, -3, 6, 6), 2)
                .with_transform(PaintTransform::scale(2, 2))
                .with_parent(1),
        ])
        .expect("nested clips are valid");
        CrossPlaneClipChain::from_paint_chain(clips)
            .expect("scaled rounded clips are admitted")
            .mask_for(rect(-20, -20, 40, 40))
            .expect("mask geometry is valid")
            .expect("rounded clips create a mask")
    }

    fn patterned_surface(bounds: PaintRect) -> crate::RgbaSurface {
        let mut surface =
            crate::RgbaSurface::with_origin(bounds.width, bounds.height, bounds.x, bounds.y)
                .expect("bounded test surface");
        for (index, byte) in surface.data_mut().iter_mut().enumerate() {
            *byte = u8::try_from(index % 251 + 1).expect("test byte is in range");
        }
        surface
    }

    fn scalar_result(
        mask_bounds: PaintRect,
        mask: &[u8],
        surface_bounds: PaintRect,
        original: &[u8],
    ) -> Vec<u8> {
        let mut expected = original.to_vec();
        let mask_width = usize::try_from(mask_bounds.width).expect("test mask width fits");
        let surface_width = usize::try_from(surface_bounds.width).expect("test surface width fits");
        for y in 0..surface_bounds.height {
            let relative_y = i64::from(surface_bounds.y) + i64::from(y) - i64::from(mask_bounds.y);
            if relative_y < 0 || relative_y >= i64::from(mask_bounds.height) {
                continue;
            }
            for x in 0..surface_bounds.width {
                let relative_x =
                    i64::from(surface_bounds.x) + i64::from(x) - i64::from(mask_bounds.x);
                if relative_x < 0 || relative_x >= i64::from(mask_bounds.width) {
                    continue;
                }
                let mask_index = usize::try_from(relative_y).expect("in-range mask row")
                    * mask_width
                    + usize::try_from(relative_x).expect("in-range mask column");
                if mask.get(mask_index) != Some(&0) {
                    continue;
                }
                let pixel_index = usize::try_from(y).expect("test row fits") * surface_width
                    + usize::try_from(x).expect("test column fits");
                let byte_index = pixel_index * crate::RGBA_BYTES_PER_PIXEL;
                expected[byte_index..byte_index + crate::RGBA_BYTES_PER_PIXEL].fill(0);
            }
        }
        expected
    }

    fn assert_matches_scalar(mask: &CrossPlaneClipMask, mut surface: crate::RgbaSurface) {
        let expected =
            scalar_result(mask.bounds(), mask.data(), surface.absolute_bounds(), surface.data());
        mask.apply_to(&mut surface).expect("mask application succeeds");
        assert_eq!(surface.data(), expected);
    }

    #[test]
    fn packed_application_matches_scalar_for_negative_scaled_nested_clip() {
        let mask = scaled_nested_negative_mask();
        assert!(mask.bounds().x < 0 && mask.bounds().y < 0);
        assert!(mask.data().contains(&0));
        assert!(mask.data().contains(&u8::MAX));

        let surface = patterned_surface(mask.bounds());
        assert_eq!(surface.absolute_bounds(), mask.bounds());
        assert_eq!(
            surface.data().len(),
            mask.data().len().checked_mul(crate::RGBA_BYTES_PER_PIXEL).expect("bounded mask bytes")
        );
        assert_matches_scalar(&mask, surface);
    }

    #[test]
    fn packed_application_falls_back_for_mismatched_bounds_and_lengths() {
        let mask = scaled_nested_negative_mask();
        let bounds = mask.bounds();
        let shifted = rect(
            bounds.x.checked_sub(1).expect("test origin is in range"),
            bounds.y,
            bounds.width,
            bounds.height,
        );
        let same_length_surface = patterned_surface(shifted);
        let expected_length =
            mask.data().len().checked_mul(crate::RGBA_BYTES_PER_PIXEL).expect("bounded mask bytes");
        assert_eq!(same_length_surface.data().len(), expected_length);
        assert_matches_scalar(&mask, same_length_surface);

        let larger = rect(
            bounds.x.checked_sub(1).expect("test origin is in range"),
            bounds.y.checked_sub(1).expect("test origin is in range"),
            bounds.width.checked_add(2).expect("test width is in range"),
            bounds.height.checked_add(2).expect("test height is in range"),
        );
        let different_length_surface = patterned_surface(larger);
        assert_ne!(different_length_surface.data().len(), expected_length);
        assert_matches_scalar(&mask, different_length_surface);
    }

    #[test]
    fn packed_application_preserves_inconsistent_mask_length_error() {
        let bounds = rect(-2, -1, 3, 2);
        let mut mask = CrossPlaneClipMask::new(bounds, 1, 1).expect("bounded test mask");
        mask.pixels = mask.pixels[..mask.pixels.len() - 1].to_vec().into_boxed_slice();
        let mut surface = patterned_surface(bounds);

        let error = mask.apply_to(&mut surface).expect_err("short mask data is rejected");
        assert_eq!(error.kind(), CrossPlaneClipErrorKind::InvalidInput);
        assert_eq!(error.message(), "cross-plane mask data is inconsistent");
    }
}
