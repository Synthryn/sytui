//! Bounded CPU rasterization for renderer-neutral gradient intent.
//!
//! This proof-of-concept source-over composites straight (unpremultiplied)
//! RGBA values onto an existing [`RgbaSurface`]. Cell renderers do not call it:
//! [`StylePaint::cell_fallback`] retains the declared solid background for
//! gradient intent instead.
//!
//! The module is reserved for the later paint lowerer, so its crate-private
//! API is intentionally not wired into the engine entry point yet.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "the reserved POC API is wired by a later lowerer")
)]

use std::{fmt, iter::IntoIterator};

use super::{
    paint::{
        GradientStop, MAX_GRADIENT_POSITION, MAX_PAINT_DIMENSION, MAX_PAINT_GRADIENT_STOPS,
        PaintColor, PaintPoint, PaintRect,
    },
    rgba_surface::{RGBA_BYTES_PER_PIXEL, RgbaSurface, RgbaSurfaceError, RgbaSurfaceRect},
    style_ir::StyleGradient,
};

/// Maximum number of stops admitted by one gradient raster.
pub(crate) const MAX_GRADIENT_STOPS: usize = MAX_PAINT_GRADIENT_STOPS;

/// Geometry used to evaluate one gradient.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum GradientGeometry {
    /// Project pixels onto the line from `start` to `end`.
    Linear { start: PaintPoint, end: PaintPoint },
    /// Measure pixels from `center`, with `radius` as the final stop distance.
    Radial { center: PaintPoint, radius: f32 },
}

/// Errors returned while admitting or rasterizing a gradient.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum GradientRasterError {
    /// No color stops were supplied.
    EmptyStops,
    /// More than [`MAX_GRADIENT_STOPS`] stops were supplied.
    TooManyStops { actual: usize, maximum: usize },
    /// A stop position exceeded the normalized gradient domain.
    StopPositionOutOfRange { position: u16 },
    /// Stops were not supplied in nondecreasing position order.
    StopsNotOrdered,
    /// A linear gradient has no direction and therefore cannot be projected.
    ZeroLengthDirection,
    /// A point is outside the bounded paint coordinate domain.
    InvalidPoint { point: PaintPoint },
    /// A radial gradient radius is zero, negative, non-finite, or too large.
    InvalidRadius,
    /// The requested clip is empty or outside the target surface.
    ClipOutOfBounds { rect: RgbaSurfaceRect },
    /// The target surface rejected a pixel write.
    Surface(RgbaSurfaceError),
}

impl GradientRasterError {
    /// Return the stable classification for this failure.
    #[must_use]
    pub(crate) const fn kind(self) -> GradientRasterErrorKind {
        match self {
            Self::EmptyStops => GradientRasterErrorKind::EmptyStops,
            Self::TooManyStops { .. } => GradientRasterErrorKind::TooManyStops,
            Self::StopPositionOutOfRange { .. } => GradientRasterErrorKind::StopPositionOutOfRange,
            Self::StopsNotOrdered => GradientRasterErrorKind::StopsNotOrdered,
            Self::ZeroLengthDirection => GradientRasterErrorKind::ZeroLengthDirection,
            Self::InvalidPoint { .. } => GradientRasterErrorKind::InvalidPoint,
            Self::InvalidRadius => GradientRasterErrorKind::InvalidRadius,
            Self::ClipOutOfBounds { .. } => GradientRasterErrorKind::ClipOutOfBounds,
            Self::Surface(_) => GradientRasterErrorKind::Surface,
        }
    }
}

/// Stable classifications for [`GradientRasterError`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum GradientRasterErrorKind {
    /// No stops were supplied.
    EmptyStops,
    /// Stop admission exceeded the fixed bound.
    TooManyStops,
    /// A stop position was outside `0..=10_000`.
    StopPositionOutOfRange,
    /// Stop positions decreased.
    StopsNotOrdered,
    /// The linear direction has zero length.
    ZeroLengthDirection,
    /// A point is outside the bounded paint coordinate domain.
    InvalidPoint,
    /// The radial radius is not finite, positive, and within the paint bound.
    InvalidRadius,
    /// The clip rectangle is invalid for the surface.
    ClipOutOfBounds,
    /// The backing surface rejected an operation.
    Surface,
}

impl fmt::Display for GradientRasterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyStops => formatter.write_str("gradient must contain at least one stop"),
            Self::TooManyStops { actual, maximum } => {
                write!(formatter, "gradient has {actual} stops; maximum is {maximum}")
            }
            Self::StopPositionOutOfRange { position } => write!(
                formatter,
                "gradient stop position {position} is outside 0..={MAX_GRADIENT_POSITION}"
            ),
            Self::StopsNotOrdered => formatter.write_str("gradient stops must be ordered"),
            Self::ZeroLengthDirection => {
                formatter.write_str("linear gradient direction must not have zero length")
            }
            Self::InvalidPoint { point } => write!(
                formatter,
                "gradient point ({},{}) is outside ±{MAX_PAINT_DIMENSION} paint bounds",
                point.x, point.y
            ),
            Self::InvalidRadius => {
                write!(
                    formatter,
                    "radial gradient radius must be finite, positive, and at most {MAX_PAINT_DIMENSION}"
                )
            }
            Self::ClipOutOfBounds { rect } => write!(
                formatter,
                "gradient clip at ({},{}) with size {}x{} is outside the target surface",
                rect.x, rect.y, rect.width, rect.height
            ),
            Self::Surface(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for GradientRasterError {}

impl From<RgbaSurfaceError> for GradientRasterError {
    fn from(error: RgbaSurfaceError) -> Self {
        Self::Surface(error)
    }
}

/// A validated, bounded gradient that can be rasterized repeatedly.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct GradientRaster {
    geometry: GradientGeometry,
    stops: Vec<GradientStop>,
}

impl GradientRaster {
    /// Admit a gradient after validating geometry and all color stops.
    ///
    /// The iterator size hint is checked before the retained vector is
    /// allocated. An iterator that understates its size can still consume at
    /// most `MAX_GRADIENT_STOPS + 1` elements and never causes unbounded work.
    /// Equal positions are accepted; the last stop at a duplicate position
    /// wins when that position is sampled. Samples outside the stop domain are
    /// clamped to the first or last stop.
    pub(crate) fn new<I>(geometry: GradientGeometry, stops: I) -> Result<Self, GradientRasterError>
    where
        I: IntoIterator<Item = GradientStop>,
    {
        validate_geometry(geometry)?;

        let mut iterator = stops.into_iter();
        let (lower, upper) = iterator.size_hint();
        if lower > MAX_GRADIENT_STOPS || upper.is_some_and(|count| count > MAX_GRADIENT_STOPS) {
            return Err(GradientRasterError::TooManyStops {
                actual: upper.unwrap_or(lower),
                maximum: MAX_GRADIENT_STOPS,
            });
        }

        let mut retained = Vec::with_capacity(lower.min(MAX_GRADIENT_STOPS));
        let mut previous = None;
        for _ in 0..MAX_GRADIENT_STOPS {
            let Some(stop) = iterator.next() else { break };
            if stop.position > MAX_GRADIENT_POSITION {
                return Err(GradientRasterError::StopPositionOutOfRange {
                    position: stop.position,
                });
            }
            if previous.is_some_and(|position| stop.position < position) {
                return Err(GradientRasterError::StopsNotOrdered);
            }
            previous = Some(stop.position);
            retained.push(stop);
        }
        if iterator.next().is_some() {
            return Err(GradientRasterError::TooManyStops {
                actual: MAX_GRADIENT_STOPS + 1,
                maximum: MAX_GRADIENT_STOPS,
            });
        }
        if retained.is_empty() {
            return Err(GradientRasterError::EmptyStops);
        }
        Ok(Self { geometry, stops: retained })
    }

    /// Construct a validated linear gradient.
    pub(crate) fn linear<I>(
        start: PaintPoint,
        end: PaintPoint,
        stops: I,
    ) -> Result<Self, GradientRasterError>
    where
        I: IntoIterator<Item = GradientStop>,
    {
        Self::new(GradientGeometry::Linear { start, end }, stops)
    }

    /// Construct a validated radial gradient.
    pub(crate) fn radial<I>(
        center: PaintPoint,
        radius: f32,
        stops: I,
    ) -> Result<Self, GradientRasterError>
    where
        I: IntoIterator<Item = GradientStop>,
    {
        Self::new(GradientGeometry::Radial { center, radius }, stops)
    }

    /// Construct a raster from the existing style-level linear intent.
    pub(crate) fn from_style_gradient(
        gradient: &StyleGradient,
    ) -> Result<Self, GradientRasterError> {
        Self::linear(
            gradient.start(),
            gradient.end(),
            gradient.stops().iter().map(|stop| GradientStop::new(stop.position(), stop.color())),
        )
    }

    /// Rasterize into `surface`, optionally restricting writes to `clip`.
    pub(crate) fn rasterize(
        &self,
        surface: &mut RgbaSurface,
        clip: Option<RgbaSurfaceRect>,
    ) -> Result<(), GradientRasterError> {
        let clip = clip.unwrap_or(RgbaSurfaceRect::new(0, 0, surface.width(), surface.height()));
        validate_clip(surface, clip)?;
        let (surface_width, surface_height) = (surface.width(), surface.height());
        let (origin_x, origin_y) = surface.origin();
        for y in clip.y..clip.y + clip.height {
            for x in clip.x..clip.x + clip.width {
                let absolute_x =
                    i32::try_from(i64::from(x) + i64::from(origin_x)).map_err(|_| {
                        GradientRasterError::InvalidPoint {
                            point: PaintPoint::new(i32::MAX, i32::MAX),
                        }
                    })?;
                let absolute_y =
                    i32::try_from(i64::from(y) + i64::from(origin_y)).map_err(|_| {
                        GradientRasterError::InvalidPoint {
                            point: PaintPoint::new(i32::MAX, i32::MAX),
                        }
                    })?;
                let normalized = self.normalized_position(absolute_x, absolute_y);
                let color = self.color_at(normalized);
                let destination =
                    surface.pixel_mut(x, y).ok_or(RgbaSurfaceError::PixelOutOfBounds {
                        x,
                        y,
                        width: surface_width,
                        height: surface_height,
                    })?;
                blend_pixel(destination, color);
            }
        }
        Ok(())
    }

    /// Rasterize only the already resolved cross-plane visibility.
    pub(crate) fn rasterize_with_visibility(
        &self,
        surface: &mut RgbaSurface,
        visibility: crate::CrossPlaneClipResult,
    ) -> Result<(), GradientRasterError> {
        let Some(bounds) = visibility.raster_bounds() else { return Ok(()) };
        let surface_bounds = surface.absolute_bounds();
        let Some(bounds) = crate::cross_plane_clip::intersect_paint_rects(bounds, surface_bounds)
            .map_err(|_| GradientRasterError::ClipOutOfBounds {
            rect: RgbaSurfaceRect::new(0, 0, 0, 0),
        })?
        else {
            return Ok(());
        };
        let Some(local) = surface.to_local_rect(bounds) else { return Ok(()) };
        let Some(x) = u32::try_from(local.x).ok() else { return Ok(()) };
        let Some(y) = u32::try_from(local.y).ok() else { return Ok(()) };
        self.rasterize(surface, Some(RgbaSurfaceRect::new(x, y, local.width, local.height)))
    }

    fn normalized_position(&self, x: i32, y: i32) -> f64 {
        let (x, y) = (f64::from(x), f64::from(y));
        match self.geometry {
            GradientGeometry::Linear { start, end } => {
                let dx = f64::from(end.x) - f64::from(start.x);
                let dy = f64::from(end.y) - f64::from(start.y);
                let px = x - f64::from(start.x);
                let py = y - f64::from(start.y);
                (px.mul_add(dx, py * dy) / dx.mul_add(dx, dy * dy)).clamp(0.0, 1.0)
            }
            GradientGeometry::Radial { center, radius } => {
                let dx = x - f64::from(center.x);
                let dy = y - f64::from(center.y);
                (dx.hypot(dy) / f64::from(radius)).clamp(0.0, 1.0)
            }
        }
    }

    fn color_at(&self, normalized: f64) -> PaintColor {
        if self.stops.len() == 1 {
            return self.stops[0].color;
        }
        let position = normalized * f64::from(MAX_GRADIENT_POSITION);
        let mut upper = 0;
        while upper < self.stops.len() && f64::from(self.stops[upper].position) < position {
            upper += 1;
        }
        if upper == self.stops.len() {
            return self.stops[upper - 1].color;
        }
        let upper_position = f64::from(self.stops[upper].position);
        if (upper_position - position).abs() <= f64::EPSILON {
            let mut last = upper;
            while last + 1 < self.stops.len()
                && self.stops[last + 1].position == self.stops[upper].position
            {
                last += 1;
            }
            return self.stops[last].color;
        }
        if upper == 0 {
            return self.stops[0].color;
        }
        let lower = self.stops[upper - 1];
        let upper = self.stops[upper];
        let span = f64::from(upper.position - lower.position);
        let amount = (position - f64::from(lower.position)) / span;
        interpolate_color(lower.color, upper.color, amount)
    }
}

/// Rasterize one style-level linear gradient into an existing surface.
pub(crate) fn rasterize_style_gradient(
    surface: &mut RgbaSurface,
    gradient: &StyleGradient,
    clip: Option<RgbaSurfaceRect>,
) -> Result<(), GradientRasterError> {
    GradientRaster::from_style_gradient(gradient)?.rasterize(surface, clip)
}

fn validate_geometry(geometry: GradientGeometry) -> Result<(), GradientRasterError> {
    match geometry {
        GradientGeometry::Linear { start, end } => {
            validate_point(start)?;
            validate_point(end)?;
            if start == end {
                return Err(GradientRasterError::ZeroLengthDirection);
            }
            Ok(())
        }
        GradientGeometry::Radial { center, radius } => {
            validate_point(center)?;
            if radius.is_finite()
                && radius > 0.0
                && f64::from(radius) <= f64::from(MAX_PAINT_DIMENSION)
            {
                Ok(())
            } else {
                Err(GradientRasterError::InvalidRadius)
            }
        }
    }
}

fn validate_point(point: PaintPoint) -> Result<(), GradientRasterError> {
    point.validate().map_err(|_| GradientRasterError::InvalidPoint { point })
}

fn validate_clip(surface: &RgbaSurface, clip: RgbaSurfaceRect) -> Result<(), GradientRasterError> {
    let x =
        i32::try_from(clip.x).map_err(|_| GradientRasterError::ClipOutOfBounds { rect: clip })?;
    let y =
        i32::try_from(clip.y).map_err(|_| GradientRasterError::ClipOutOfBounds { rect: clip })?;
    let requested = PaintRect::new(x, y, clip.width, clip.height);
    let bounds = PaintRect::new(0, 0, surface.width(), surface.height());
    let visible = crate::cross_plane_clip::intersect_paint_rects(requested, bounds)
        .map_err(|_| GradientRasterError::ClipOutOfBounds { rect: clip })?;
    if visible != Some(requested) {
        return Err(GradientRasterError::ClipOutOfBounds { rect: clip });
    }
    Ok(())
}

fn interpolate_color(lower: PaintColor, upper: PaintColor, amount: f64) -> PaintColor {
    PaintColor::rgba(
        interpolate_channel(lower.red, upper.red, amount),
        interpolate_channel(lower.green, upper.green, amount),
        interpolate_channel(lower.blue, upper.blue, amount),
        interpolate_channel(lower.alpha, upper.alpha, amount),
    )
}

fn interpolate_channel(lower: u8, upper: u8, amount: f64) -> u8 {
    let value = (f64::from(lower) + (f64::from(upper) - f64::from(lower)) * amount)
        .round()
        .clamp(0.0, f64::from(u8::MAX));
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the value is clamped to the u8 channel domain"
    )]
    {
        value as u8
    }
}

fn blend_pixel(destination: &mut [u8], source: PaintColor) {
    let source_alpha = u32::from(source.alpha);
    if source_alpha == u32::from(u8::MAX) {
        destination[..RGBA_BYTES_PER_PIXEL].copy_from_slice(&[
            source.red,
            source.green,
            source.blue,
            source.alpha,
        ]);
        return;
    }

    let destination_alpha = u32::from(destination[3]);
    let output_alpha_numerator =
        source_alpha * 255 + destination_alpha * (u32::from(u8::MAX) - source_alpha);
    let output_alpha = (output_alpha_numerator + 127) / 255;
    if output_alpha == 0 {
        return;
    }
    for (index, channel) in [source.red, source.green, source.blue].into_iter().enumerate() {
        let numerator = u32::from(channel) * source_alpha * 255
            + u32::from(destination[index])
                * destination_alpha
                * (u32::from(u8::MAX) - source_alpha);
        destination[index] =
            u8::try_from((numerator + output_alpha_numerator / 2) / output_alpha_numerator)
                .unwrap_or(u8::MAX);
    }
    destination[3] = u8::try_from(output_alpha).unwrap_or(u8::MAX);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stop(position: u16, color: PaintColor) -> GradientStop {
        GradientStop::new(position, color)
    }

    #[test]
    fn linear_gradient_interpolates_all_channels_deterministically() {
        let gradient = GradientRaster::linear(
            PaintPoint::new(0, 0),
            PaintPoint::new(2, 0),
            [
                stop(0, PaintColor::rgba(0, 10, 20, 30)),
                stop(10_000, PaintColor::rgba(100, 110, 120, 130)),
            ],
        )
        .expect("gradient");
        let mut surface = RgbaSurface::new(3, 1).expect("surface");
        gradient.rasterize(&mut surface, None).expect("raster");
        assert_eq!(surface.data(), &[0, 10, 20, 30, 50, 60, 70, 80, 100, 110, 120, 130]);
    }

    #[test]
    fn translucent_gradient_composites_source_over_existing_pixels() {
        let gradient = GradientRaster::linear(
            PaintPoint::new(0, 0),
            PaintPoint::new(2, 0),
            [
                stop(0, PaintColor::rgba(255, 0, 0, 128)),
                stop(10_000, PaintColor::rgba(0, 0, 255, 128)),
            ],
        )
        .expect("gradient");
        let mut surface = RgbaSurface::new(3, 1).expect("surface");
        surface.fill([255, 255, 255, 255]);
        gradient.rasterize(&mut surface, None).expect("raster");
        assert_eq!(surface.pixel(0, 0), Some([255, 127, 127, 255]));
        assert_eq!(surface.pixel(1, 0), Some([191, 127, 191, 255]));
        assert_eq!(surface.pixel(2, 0), Some([127, 127, 255, 255]));
    }

    #[test]
    fn radial_gradient_uses_center_and_radius() {
        let gradient = GradientRaster::radial(
            PaintPoint::new(1, 0),
            1.0,
            [stop(0, PaintColor::rgb(1, 2, 3)), stop(10_000, PaintColor::rgb(9, 8, 7))],
        )
        .expect("gradient");
        let mut surface = RgbaSurface::new(3, 1).expect("surface");
        gradient.rasterize(&mut surface, None).expect("raster");
        assert_eq!(surface.pixel(1, 0), Some([1, 2, 3, 255]));
        assert_eq!(surface.pixel(0, 0), Some([9, 8, 7, 255]));
        assert_eq!(surface.pixel(2, 0), Some([9, 8, 7, 255]));
    }

    #[test]
    fn clipping_preserves_pixels_outside_requested_rectangle() {
        let gradient = GradientRaster::linear(
            PaintPoint::new(0, 0),
            PaintPoint::new(3, 0),
            [stop(0, PaintColor::rgb(255, 0, 0)), stop(10_000, PaintColor::rgb(0, 0, 255))],
        )
        .expect("gradient");
        let mut surface = RgbaSurface::new(4, 1).expect("surface");
        surface.fill([7, 7, 7, 7]);
        gradient.rasterize(&mut surface, Some(RgbaSurfaceRect::new(1, 0, 2, 1))).expect("raster");
        assert_eq!(surface.pixel(0, 0), Some([7, 7, 7, 7]));
        assert_eq!(surface.pixel(3, 0), Some([7, 7, 7, 7]));
        assert_ne!(surface.pixel(1, 0), Some([7, 7, 7, 7]));
    }

    #[test]
    fn resolved_visibility_bounds_gradient_work() {
        let gradient = GradientRaster::linear(
            PaintPoint::new(0, 0),
            PaintPoint::new(3, 0),
            [stop(0, PaintColor::rgb(255, 0, 0)), stop(10_000, PaintColor::rgb(0, 0, 255))],
        )
        .expect("gradient");
        let mut surface = RgbaSurface::new(4, 1).expect("surface");
        surface.fill([7, 7, 7, 7]);
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(1, 0, 2, 1)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(0, 0, 4, 1)).expect("visibility");
        gradient.rasterize_with_visibility(&mut surface, visibility).expect("raster");
        assert_eq!(surface.pixel(0, 0), Some([7, 7, 7, 7]));
        assert_ne!(surface.pixel(1, 0), Some([7, 7, 7, 7]));
        assert_ne!(surface.pixel(2, 0), Some([7, 7, 7, 7]));
        assert_eq!(surface.pixel(3, 0), Some([7, 7, 7, 7]));
    }

    #[test]
    fn nonzero_visibility_origin_maps_gradient_pixels_to_local_surface() {
        let gradient = GradientRaster::linear(
            PaintPoint::new(2, 0),
            PaintPoint::new(3, 0),
            [stop(0, PaintColor::rgb(255, 0, 0)), stop(10_000, PaintColor::rgb(0, 0, 255))],
        )
        .expect("gradient");
        let chain =
            crate::CrossPlaneClipChain::from_rect(PaintRect::new(2, 0, 1, 1)).expect("clip");
        let visibility = chain.resolve(PaintRect::new(0, 0, 4, 1)).expect("visibility");
        let mut surface = RgbaSurface::from_cross_plane_visibility(
            visibility,
            crate::RgbaSurfaceLimits::default(),
        )
        .expect("allocation")
        .expect("visible surface");
        gradient.rasterize_with_visibility(&mut surface, visibility).expect("raster");
        assert_eq!(surface.origin(), (2, 0));
        assert_eq!(surface.pixel(0, 0), Some([255, 0, 0, 255]));
    }

    #[test]
    fn duplicate_positions_use_the_last_stop_and_outside_samples_clamp() {
        let gradient = GradientRaster::linear(
            PaintPoint::new(0, 0),
            PaintPoint::new(1, 0),
            [
                stop(2_000, PaintColor::rgb(1, 1, 1)),
                stop(2_000, PaintColor::rgb(2, 2, 2)),
                stop(8_000, PaintColor::rgb(8, 8, 8)),
            ],
        )
        .expect("gradient");
        assert_eq!(gradient.color_at(0.2), PaintColor::rgb(2, 2, 2));
        assert_eq!(gradient.color_at(0.0), PaintColor::rgb(1, 1, 1));
        assert_eq!(gradient.color_at(1.0), PaintColor::rgb(8, 8, 8));
    }

    #[test]
    fn invalid_geometry_and_stop_input_is_rejected_before_rasterization() {
        assert_eq!(
            GradientRaster::linear(
                PaintPoint::new(0, 0),
                PaintPoint::new(0, 0),
                [stop(0, PaintColor::default())],
            )
            .expect_err("zero direction")
            .kind(),
            GradientRasterErrorKind::ZeroLengthDirection
        );
        assert_eq!(
            GradientRaster::radial(
                PaintPoint::new(0, 0),
                f32::NAN,
                [stop(0, PaintColor::default())]
            )
            .expect_err("NaN radius")
            .kind(),
            GradientRasterErrorKind::InvalidRadius
        );
        assert_eq!(
            GradientRaster::linear(
                PaintPoint::new(0, 0),
                PaintPoint::new(1, 0),
                [stop(MAX_GRADIENT_POSITION + 1, PaintColor::default())],
            )
            .expect_err("out of range stop")
            .kind(),
            GradientRasterErrorKind::StopPositionOutOfRange
        );
        assert_eq!(
            GradientRaster::linear(
                PaintPoint::new(0, 0),
                PaintPoint::new(1, 0),
                [stop(1, PaintColor::default()), stop(0, PaintColor::default())],
            )
            .expect_err("unordered stops")
            .kind(),
            GradientRasterErrorKind::StopsNotOrdered
        );
    }

    #[test]
    fn points_and_radius_use_the_bounded_paint_domain() {
        let max = i32::try_from(MAX_PAINT_DIMENSION).expect("paint dimension fits i32");
        let max_radius = f32::from(u16::try_from(MAX_PAINT_DIMENSION).expect("bound fits u16"));
        assert!(
            GradientRaster::linear(
                PaintPoint::new(max, -max),
                PaintPoint::new(-max, max),
                [stop(0, PaintColor::default())],
            )
            .is_ok()
        );
        assert!(
            GradientRaster::radial(
                PaintPoint::new(max, -max),
                max_radius,
                [stop(0, PaintColor::default())],
            )
            .is_ok()
        );

        assert_eq!(
            GradientRaster::linear(
                PaintPoint::new(max.saturating_add(1), 0),
                PaintPoint::new(0, 1),
                [stop(0, PaintColor::default())],
            )
            .expect_err("endpoint outside paint domain")
            .kind(),
            GradientRasterErrorKind::InvalidPoint
        );
        assert_eq!(
            GradientRaster::radial(
                PaintPoint::new(0, 0),
                max_radius + 1.0,
                [stop(0, PaintColor::default())],
            )
            .expect_err("radius exceeds paint domain")
            .kind(),
            GradientRasterErrorKind::InvalidRadius
        );
    }

    #[test]
    fn excessive_stops_are_rejected_before_retention() {
        let stops = vec![stop(0, PaintColor::default()); MAX_GRADIENT_STOPS + 1];
        let error = GradientRaster::linear(PaintPoint::new(0, 0), PaintPoint::new(1, 0), stops)
            .expect_err("stop limit");
        assert_eq!(error.kind(), GradientRasterErrorKind::TooManyStops);

        let mut consumed = 0;
        let iterator = (0..=MAX_GRADIENT_STOPS)
            .inspect(|_| consumed += 1)
            .map(|_| stop(0, PaintColor::default()));
        let error = GradientRaster::linear(PaintPoint::new(0, 0), PaintPoint::new(1, 0), iterator)
            .expect_err("size hint stop limit");
        assert_eq!(error.kind(), GradientRasterErrorKind::TooManyStops);
        assert_eq!(consumed, 0);
    }

    #[test]
    fn style_gradient_intent_keeps_the_declared_cell_fallback() {
        let style = super::super::style_ir::StylePaint::try_new(
            PaintColor::default(),
            PaintColor::rgb(20, 21, 22),
            super::super::style_ir::StyleBorder::default(),
            0,
            Some(
                super::super::style_ir::StyleGradient::try_new(
                    PaintPoint::new(0, 0),
                    PaintPoint::new(1, 0),
                    [super::super::style_ir::StyleGradientStop::try_new(0, PaintColor::default())
                        .expect("stop")],
                )
                .expect("gradient"),
            ),
            None,
            super::super::style_ir::OpacityIntent::default(),
        )
        .expect("style");
        assert_eq!(
            style.cell_fallback().gradient(),
            super::super::style_ir::CellGradientFallback::Solid(PaintColor::rgb(20, 21, 22))
        );
        let mut surface = RgbaSurface::new(1, 1).expect("surface");
        rasterize_style_gradient(&mut surface, style.gradient().expect("gradient intent"), None)
            .expect("raster");
        assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
    }
}
