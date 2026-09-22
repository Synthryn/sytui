//! Bounded, renderer-neutral RGBA pixel storage.
//!
//! This module owns only a zeroed byte buffer and checked views into it. It
//! deliberately does not draw, encode, or depend on a graphics backend.

mod clipping;
mod model;
mod pixel_operations;
mod validation;

#[cfg(test)]
mod tests;

pub use model::{
    MAX_RGBA_SURFACE_BYTES, MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES,
    MAX_RGBA_SURFACE_PIXELS, OffscreenRgbaSurface, OffscreenSurface, OffscreenSurfaceError,
    OffscreenSurfaceView, OffscreenSurfaceViewMut, RGBA_BYTES_PER_PIXEL, RgbaSurface,
    RgbaSurfaceArithmetic, RgbaSurfaceAxis, RgbaSurfaceError, RgbaSurfaceErrorKind,
    RgbaSurfaceLayout, RgbaSurfaceLimit, RgbaSurfaceLimits, RgbaSurfaceRect, RgbaSurfaceView,
    RgbaSurfaceViewMut,
};
