use crate::PixelGeometryIdentity;

/// Session-owner proof that Kitty raster placement is authorized for exactly
/// one projected geometry.
///
/// The owner constructs it only after verifying per-feature terminal evidence
/// (RGBA, direct transfer and static placement features) for that geometry.
/// Its absence routes custom paint to the declared cell or semantic fallback.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyRasterAuthorization {
    geometry: PixelGeometryIdentity,
}

impl KittyRasterAuthorization {
    /// Authorize Kitty raster placement for `geometry` only.
    #[must_use]
    pub const fn for_geometry(geometry: PixelGeometryIdentity) -> Self {
        Self { geometry }
    }

    /// Return the full geometry identity this authorization covers.
    #[must_use]
    pub const fn geometry(&self) -> &PixelGeometryIdentity {
        &self.geometry
    }
}
