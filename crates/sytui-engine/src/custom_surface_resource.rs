//! Checked custom cell and raster surface resources.
//!
//! Custom `PaintIR` nodes own the semantic contract. This module only admits
//! their bounded cell or RGBA payloads and provides the existing graphics
//! plan/eviction adapters; it never emits terminal bytes.

mod admission;
mod authorization;
mod lifecycle;
mod model;
mod rendering;
mod validation;

pub use admission::{CustomSurfaceAdmission, RasterSurface, RawCellSurface, admit_custom_raster};
pub use authorization::KittyRasterAuthorization;
pub use lifecycle::CustomSurfaceUpdateRate;
pub use model::{
    CustomCellSurface, CustomCellSurfaceInput, CustomRasterSurface, CustomRasterSurfaceInput,
    CustomSurfaceInstanceId, CustomSurfaceLedger, CustomSurfaceResourceError,
    CustomSurfaceResourceErrorKind, DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND,
    MAX_CUSTOM_SURFACE_REGISTRATIONS, MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES,
    MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND,
};
