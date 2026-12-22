mod clipping;
mod model;
mod pixel_operations;
mod validation;

#[cfg(test)]
mod tests;

pub use model::{
    MAX_RGBA_SURFACE_BYTES, RgbaSurface, RgbaSurfaceArithmetic, RgbaSurfaceAxis, RgbaSurfaceError,
    RgbaSurfaceErrorKind, RgbaSurfaceLayout, RgbaSurfaceLimit, RgbaSurfaceLimits, RgbaSurfaceRect,
    RgbaSurfaceView, RgbaSurfaceViewMut,
};
