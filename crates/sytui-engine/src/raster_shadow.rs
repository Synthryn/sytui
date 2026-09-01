//! Bounded CPU drop-shadow rasterization for an existing RGBA surface.
//!
//! Shadows are deliberately rectangular here. A box-filtered rectangle is
//! enough for the first raster path and lets this module avoid a temporary
//! surface: coverage is calculated from the overlap of the blur kernel and
//! the expanded source rectangle.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "the isolated raster POC is consumed by later engine tickets")
)]

use std::fmt;

use crate::style_ir::StyleShadow;
use crate::{
    PaintColor, PaintPoint, PaintRect, RgbaSurface, RgbaSurfaceError, Shadow as PaintShadow,
};

/// Largest blur radius accepted by the CPU shadow path.
pub(crate) const MAX_RASTER_SHADOW_BLUR_RADIUS: u32 = 32;
/// Largest amount of surface work admitted by one shadow operation.
pub(crate) const MAX_RASTER_SHADOW_WORK_PIXELS: usize = 4 * 1024 * 1024;

/// Classification for a rejected or failed shadow operation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ShadowRasterErrorKind {
    /// Input geometry is invalid or outside the paint coordinate domain.
    InvalidGeometry,
    /// The blur radius exceeds the CPU path's bound.
    BlurLimitExceeded,
    /// The clipped output would require too much work.
    WorkLimitExceeded,
    /// Checked geometry arithmetic overflowed.
    ArithmeticOverflow,
    /// The destination surface reported an error.
    Surface,
}

/// Error returned by checked shadow bounds or rasterization.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum ShadowRasterError {
    /// A source or clip rectangle/point failed paint admission.
    InvalidGeometry(String),
    /// The blur radius is too expensive for this bounded CPU path.
    BlurLimitExceeded { radius: u32, maximum: u32 },
    /// The clipped output exceeds the per-operation work budget.
    WorkLimitExceeded { pixels: usize, maximum: usize },
    /// Effect geometry could not be represented safely.
    ArithmeticOverflow,
    /// The destination surface rejected a write.
    Surface(RgbaSurfaceError),
}

impl ShadowRasterError {
    /// Return the stable failure classification.
    pub(crate) const fn kind(&self) -> ShadowRasterErrorKind {
        match self {
            Self::InvalidGeometry(_) => ShadowRasterErrorKind::InvalidGeometry,
            Self::BlurLimitExceeded { .. } => ShadowRasterErrorKind::BlurLimitExceeded,
            Self::WorkLimitExceeded { .. } => ShadowRasterErrorKind::WorkLimitExceeded,
            Self::ArithmeticOverflow => ShadowRasterErrorKind::ArithmeticOverflow,
            Self::Surface(_) => ShadowRasterErrorKind::Surface,
        }
    }
}

impl fmt::Display for ShadowRasterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidGeometry(message) => formatter.write_str(message),
            Self::BlurLimitExceeded { radius, maximum } => {
                write!(formatter, "shadow blur radius {radius} exceeds maximum {maximum}")
            }
            Self::WorkLimitExceeded { pixels, maximum } => {
                write!(formatter, "shadow work {pixels} pixels exceeds maximum {maximum}")
            }
            Self::ArithmeticOverflow => {
                formatter.write_str("shadow geometry arithmetic overflowed")
            }
            Self::Surface(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for ShadowRasterError {}

impl From<RgbaSurfaceError> for ShadowRasterError {
    fn from(error: RgbaSurfaceError) -> Self {
        Self::Surface(error)
    }
}

/// Return checked, unclipped output bounds for one shadow.
///
/// The returned rectangle includes every pixel that can receive non-zero
/// coverage: offset and spread move/expand the source, and the box blur adds
/// `blur_radius` on every edge.
pub(crate) fn shadow_effect_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
) -> Result<PaintRect, ShadowRasterError> {
    validate_inputs(bounds, offset, blur_radius)?;
    let expansion = i64::from(spread)
        .checked_add(i64::from(blur_radius))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let left = i64::from(bounds.x)
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_sub(expansion))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let top = i64::from(bounds.y)
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_sub(expansion))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let right = i64::from(bounds.x)
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_add(i64::from(bounds.width)))
        .and_then(|value| value.checked_add(expansion))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let bottom = i64::from(bounds.y)
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_add(i64::from(bounds.height)))
        .and_then(|value| value.checked_add(expansion))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    checked_rect_from_edges(left, top, right, bottom)
}

/// Rasterize one raw shadow into `surface` using source-over compositing.
///
/// The optional clip is intersected with both the effect bounds and the
/// destination surface. No temporary allocation is performed. A returned
/// rectangle is the clipped effect bounds, not the source layout rectangle;
/// `None` means the effect is fully clipped away.
pub(crate) fn raster_shadow(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
    color: PaintColor,
    clip: Option<PaintRect>,
) -> Result<Option<PaintRect>, ShadowRasterError> {
    let effect = shadow_effect_bounds(bounds, offset, blur_radius, spread)?;
    let clip = clip.map(validate_clip).transpose()?;
    let destination = surface.absolute_bounds();
    let Some(surface_output) = intersect(effect, Some(destination))? else { return Ok(None) };
    let output = intersect(surface_output, clip)?;
    let Some(output) = output else { return Ok(None) };
    let pixels = usize::try_from(output.width)
        .ok()
        .and_then(|width| {
            usize::try_from(output.height).ok().and_then(|height| width.checked_mul(height))
        })
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    if pixels > MAX_RASTER_SHADOW_WORK_PIXELS {
        return Err(ShadowRasterError::WorkLimitExceeded {
            pixels,
            maximum: MAX_RASTER_SHADOW_WORK_PIXELS,
        });
    }

    let base = shadow_base_bounds(bounds, offset, spread)?;
    let radius = i64::from(blur_radius);
    let kernel_width = radius
        .checked_mul(2)
        .and_then(|value| value.checked_add(1))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let kernel_area =
        kernel_width.checked_mul(kernel_width).ok_or(ShadowRasterError::ArithmeticOverflow)?;

    let local_output =
        surface.to_local_rect(output).ok_or(ShadowRasterError::ArithmeticOverflow)?;
    for y_offset in 0..output.height {
        let y = i64::from(output.y)
            .checked_add(i64::from(y_offset))
            .ok_or(ShadowRasterError::ArithmeticOverflow)?;
        let local_y = local_output
            .y
            .checked_add(
                i32::try_from(y_offset).map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
            )
            .ok_or(ShadowRasterError::ArithmeticOverflow)?;
        let local_y = u32::try_from(local_y).map_err(|_| ShadowRasterError::ArithmeticOverflow)?;
        for x_offset in 0..output.width {
            let x = i64::from(output.x)
                .checked_add(i64::from(x_offset))
                .ok_or(ShadowRasterError::ArithmeticOverflow)?;
            let local_x = local_output
                .x
                .checked_add(
                    i32::try_from(x_offset).map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
                )
                .ok_or(ShadowRasterError::ArithmeticOverflow)?;
            let local_x =
                u32::try_from(local_x).map_err(|_| ShadowRasterError::ArithmeticOverflow)?;
            let coverage = box_coverage(x, y, base, radius)?;
            if coverage == 0 || color.alpha == 0 {
                continue;
            }
            let alpha = u8::try_from(
                (u64::from(color.alpha) * coverage
                    + u64::try_from(kernel_area / 2)
                        .map_err(|_| ShadowRasterError::ArithmeticOverflow)?)
                    / u64::try_from(kernel_area)
                        .map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
            )
            .map_err(|_| ShadowRasterError::ArithmeticOverflow)?;
            if alpha == 0 {
                continue;
            }
            let width = surface.width();
            let height = surface.height();
            let destination =
                surface.pixel_mut(local_x, local_y).ok_or(ShadowRasterError::Surface(
                    RgbaSurfaceError::PixelOutOfBounds { x: local_x, y: local_y, width, height },
                ))?;
            blend_source_over(destination, color, alpha);
        }
    }
    Ok(Some(output))
}

/// Rasterize a shadow through one already resolved cross-plane visibility.
pub(crate) fn raster_shadow_with_visibility(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
    color: PaintColor,
    visibility: crate::CrossPlaneClipResult,
) -> Result<Option<PaintRect>, ShadowRasterError> {
    raster_shadow(surface, bounds, offset, blur_radius, spread, color, visibility.raster_bounds())
}

/// Rasterize a validated `StyleIR` shadow without changing its layout intent.
#[cfg_attr(
    test,
    expect(dead_code, reason = "the StyleIR adapter is exercised by the later lowerer")
)]
pub(crate) fn raster_style_shadow(
    surface: &mut RgbaSurface,
    bounds: PaintRect,
    shadow: StyleShadow,
    clip: Option<PaintRect>,
) -> Result<Option<PaintRect>, ShadowRasterError> {
    raster_shadow(
        surface,
        bounds,
        shadow.offset(),
        shadow.blur_radius(),
        shadow.spread(),
        shadow.color(),
        clip,
    )
}

/// Rasterize a public `PaintIR` shadow node without retaining a second surface.
#[cfg_attr(
    test,
    expect(dead_code, reason = "the PaintIR adapter is exercised by the later lowerer")
)]
pub(crate) fn raster_paint_shadow(
    surface: &mut RgbaSurface,
    shadow: &PaintShadow,
    clip: Option<PaintRect>,
) -> Result<Option<PaintRect>, ShadowRasterError> {
    raster_shadow(
        surface,
        shadow.bounds,
        shadow.offset,
        shadow.blur_radius,
        shadow.spread,
        shadow.color,
        clip,
    )
}

fn validate_inputs(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
) -> Result<(), ShadowRasterError> {
    bounds.validate().map_err(|error| ShadowRasterError::InvalidGeometry(error.to_string()))?;
    offset.validate().map_err(|error| ShadowRasterError::InvalidGeometry(error.to_string()))?;
    if blur_radius > MAX_RASTER_SHADOW_BLUR_RADIUS {
        return Err(ShadowRasterError::BlurLimitExceeded {
            radius: blur_radius,
            maximum: MAX_RASTER_SHADOW_BLUR_RADIUS,
        });
    }
    Ok(())
}

fn validate_clip(clip: PaintRect) -> Result<PaintRect, ShadowRasterError> {
    clip.validate().map_err(|error| ShadowRasterError::InvalidGeometry(error.to_string()))?;
    Ok(clip)
}

fn shadow_base_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    spread: u32,
) -> Result<(i64, i64, i64, i64), ShadowRasterError> {
    let left = i64::from(bounds.x)
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_sub(i64::from(spread)))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let top = i64::from(bounds.y)
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_sub(i64::from(spread)))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let right = i64::from(bounds.x)
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_add(i64::from(bounds.width)))
        .and_then(|value| value.checked_add(i64::from(spread)))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let bottom = i64::from(bounds.y)
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_add(i64::from(bounds.height)))
        .and_then(|value| value.checked_add(i64::from(spread)))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    if right <= left || bottom <= top {
        return Err(ShadowRasterError::InvalidGeometry("shadow base bounds are empty".into()));
    }
    Ok((left, top, right, bottom))
}

fn checked_rect_from_edges(
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
) -> Result<PaintRect, ShadowRasterError> {
    if right <= left || bottom <= top {
        return Err(ShadowRasterError::InvalidGeometry("shadow effect bounds are empty".into()));
    }
    let rect = PaintRect::new(
        i32::try_from(left).map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
        i32::try_from(top).map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
        u32::try_from(right - left).map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
        u32::try_from(bottom - top).map_err(|_| ShadowRasterError::ArithmeticOverflow)?,
    );
    rect.validate().map_err(|error| ShadowRasterError::InvalidGeometry(error.to_string()))?;
    Ok(rect)
}

fn intersect(
    left: PaintRect,
    right: Option<PaintRect>,
) -> Result<Option<PaintRect>, ShadowRasterError> {
    let Some(right) = right else { return Ok(Some(left)) };
    crate::cross_plane_clip::intersect_paint_rects(left, right)
        .map_err(|error| ShadowRasterError::InvalidGeometry(error.to_string()))
}

fn box_coverage(
    x: i64,
    y: i64,
    base: (i64, i64, i64, i64),
    radius: i64,
) -> Result<u64, ShadowRasterError> {
    let kernel_left = x.checked_sub(radius).ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let kernel_top = y.checked_sub(radius).ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let kernel_right = x
        .checked_add(radius)
        .and_then(|value| value.checked_add(1))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let kernel_bottom = y
        .checked_add(radius)
        .and_then(|value| value.checked_add(1))
        .ok_or(ShadowRasterError::ArithmeticOverflow)?;
    let width = base.2.min(kernel_right).saturating_sub(base.0.max(kernel_left));
    let height = base.3.min(kernel_bottom).saturating_sub(base.1.max(kernel_top));
    let area = width.checked_mul(height).ok_or(ShadowRasterError::ArithmeticOverflow)?;
    u64::try_from(area).map_err(|_| ShadowRasterError::ArithmeticOverflow)
}

fn blend_source_over(destination: &mut [u8; 4], color: PaintColor, alpha: u8) {
    let source_alpha = u32::from(alpha);
    if source_alpha == u32::from(u8::MAX) {
        *destination = [color.red, color.green, color.blue, alpha];
        return;
    }
    let destination_alpha = u32::from(destination[3]);
    let inverse_source = u32::from(u8::MAX) - source_alpha;
    let output_alpha_numerator =
        source_alpha * u32::from(u8::MAX) + destination_alpha * inverse_source;
    let output_alpha = (output_alpha_numerator + 127) / 255;
    if output_alpha == 0 {
        return;
    }
    for (channel, source) in destination[..3].iter_mut().zip([color.red, color.green, color.blue]) {
        let numerator = u32::from(source) * source_alpha * u32::from(u8::MAX)
            + u32::from(*channel) * destination_alpha * inverse_source;
        *channel = u8::try_from((numerator + output_alpha_numerator / 2) / output_alpha_numerator)
            .unwrap_or(u8::MAX);
    }
    destination[3] = u8::try_from(output_alpha).unwrap_or(u8::MAX);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source() -> PaintRect {
        PaintRect::new(2, 2, 2, 2)
    }

    #[test]
    fn effect_bounds_include_offset_spread_and_blur() {
        assert_eq!(
            shadow_effect_bounds(source(), PaintPoint::new(1, -2), 2, 1).expect("bounds are valid"),
            PaintRect::new(0, -3, 8, 8)
        );
    }

    #[test]
    fn hard_shadow_is_offset_and_clipped() {
        let mut surface = RgbaSurface::new(6_u32, 6_u32).expect("surface");
        let output = raster_shadow(
            &mut surface,
            source(),
            PaintPoint::new(1, 1),
            0,
            0,
            PaintColor::rgba(10, 20, 30, 255),
            Some(PaintRect::new(3, 3, 1, 1)),
        )
        .expect("shadow fits")
        .expect("clip retains one pixel");
        assert_eq!(output, PaintRect::new(3, 3, 1, 1));
        assert_eq!(surface.pixel(3, 3), Some([10, 20, 30, 255]));
        assert_eq!(surface.pixel(2, 2), Some([0, 0, 0, 0]));
    }

    #[test]
    fn resolved_visibility_bounds_shadow_work() {
        let mut surface = RgbaSurface::new(4_u32, 1_u32).expect("surface");
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(1, 0, 2, 1)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(0, 0, 4, 1)).expect("visibility");
        let output = raster_shadow_with_visibility(
            &mut surface,
            PaintRect::new(0, 0, 4, 1),
            PaintPoint::default(),
            0,
            0,
            PaintColor::rgba(10, 20, 30, 255),
            visibility,
        )
        .expect("shadow");
        assert_eq!(output, Some(PaintRect::new(1, 0, 2, 1)));
        assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(1, 0), Some([10, 20, 30, 255]));
        assert_eq!(surface.pixel(2, 0), Some([10, 20, 30, 255]));
        assert_eq!(surface.pixel(3, 0), Some([0, 0, 0, 0]));
    }

    #[test]
    fn nonzero_visibility_origin_maps_shadow_pixels_to_local_surface() {
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(2, 1, 2, 1)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(0, 0, 6, 3)).expect("visibility");
        let mut surface = crate::RgbaSurface::from_cross_plane_visibility(
            visibility,
            crate::RgbaSurfaceLimits::default(),
        )
        .expect("allocation")
        .expect("visible surface");
        let output = raster_shadow_with_visibility(
            &mut surface,
            PaintRect::new(0, 0, 6, 3),
            PaintPoint::default(),
            0,
            0,
            PaintColor::rgba(10, 20, 30, 255),
            visibility,
        )
        .expect("shadow");
        assert_eq!(output, Some(PaintRect::new(2, 1, 2, 1)));
        assert_eq!(surface.origin(), (2, 1));
        assert_eq!(surface.pixel(0, 0), Some([10, 20, 30, 255]));
        assert_eq!(surface.pixel(1, 0), Some([10, 20, 30, 255]));
    }

    #[test]
    fn blur_is_bounded_and_produces_partial_edge_alpha() {
        let mut surface = RgbaSurface::new(8_u32, 8_u32).expect("surface");
        raster_shadow(
            &mut surface,
            PaintRect::new(3, 3, 1, 1),
            PaintPoint::new(0, 0),
            1,
            0,
            PaintColor::rgba(0, 0, 0, 255),
            None,
        )
        .expect("blur fits");
        assert_eq!(surface.pixel(3, 3), Some([0, 0, 0, 28]));
        assert_eq!(surface.pixel(2, 3), Some([0, 0, 0, 28]));
        assert!(surface.pixel(4, 4).is_some_and(|pixel| pixel[3] == 28));
    }

    #[test]
    fn oversized_blur_is_rejected_before_raster_work() {
        let mut surface = RgbaSurface::new(2_u32, 2_u32).expect("surface");
        let error = raster_shadow(
            &mut surface,
            PaintRect::new(0, 0, 1, 1),
            PaintPoint::default(),
            MAX_RASTER_SHADOW_BLUR_RADIUS + 1,
            0,
            PaintColor::default(),
            None,
        )
        .expect_err("blur exceeds the CPU bound");
        assert_eq!(error.kind(), ShadowRasterErrorKind::BlurLimitExceeded);
    }

    #[test]
    fn large_output_is_rejected_after_clip_preflight() {
        let mut surface = RgbaSurface::new(4_096_u32, 4_096_u32).expect("surface");
        let error = raster_shadow(
            &mut surface,
            PaintRect::new(0, 0, 4_096, 4_096),
            PaintPoint::default(),
            0,
            0,
            PaintColor::default(),
            None,
        )
        .expect_err("work exceeds the per-effect bound");
        assert_eq!(error.kind(), ShadowRasterErrorKind::WorkLimitExceeded);
    }

    #[test]
    fn transparent_shadow_keeps_surface_unchanged() {
        let mut surface = RgbaSurface::new(2_u32, 2_u32).expect("surface");
        surface.fill([1, 2, 3, 255]);
        let before = surface.clone();
        raster_shadow(
            &mut surface,
            PaintRect::new(0, 0, 1, 1),
            PaintPoint::default(),
            0,
            0,
            PaintColor::rgba(9, 8, 7, 0),
            None,
        )
        .expect("transparent shadow is valid");
        assert_eq!(surface, before);
    }

    #[test]
    fn low_alpha_compositing_retains_the_full_channel_numerator() {
        let mut surface = RgbaSurface::new(1_u32, 1_u32).expect("surface");
        surface.fill([1, 0, 0, 1]);
        raster_shadow(
            &mut surface,
            PaintRect::new(0, 0, 1, 1),
            PaintPoint::default(),
            0,
            0,
            PaintColor::rgba(2, 0, 0, 1),
            None,
        )
        .expect("low-alpha shadow is valid");
        assert_eq!(surface.pixel(0, 0), Some([2, 0, 0, 2]));
    }
}
