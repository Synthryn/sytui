use super::*;
use crate::{MAX_RGBA_SURFACE_DIMENSION, PaintRect, RGBA_BYTES_PER_PIXEL};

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
    let chain = crate::CrossPlaneClipChain::from_rect(PaintRect::new(1, 1, 2, 2)).expect("clip");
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
    assert_eq!(
        format!("{left:?}"),
        "RgbaSurfaceView { width: 1, height: 1, stride: 16, rows: [[1, 2, 3, 4]] }"
    );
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
