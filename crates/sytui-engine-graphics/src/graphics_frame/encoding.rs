//! Admission of RGBA resources into a graphics frame plan and the plan's encoding steps.

use std::sync::Arc;

use crate::{GraphicsBudget, PaintResourceRef, RgbaSurface};

use super::validation::validate_resource_bytes;
use super::{GraphicsFramePlan, GraphicsFramePlanError, GraphicsFrameResource};

impl GraphicsFrameResource {
    /// Admit an RGBA resource after checking dimensions and byte bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference is not an image or the pixel data
    /// does not exactly match the supplied dimensions.
    pub fn new(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: impl AsRef<[u8]>,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::new_with_budget(resource, width, height, rgba, GraphicsBudget::default())
    }

    /// Admit an RGBA resource under explicit graphics bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied budget.
    pub fn new_with_budget(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: impl AsRef<[u8]>,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        let rgba = rgba.as_ref();
        validate_resource_bytes(resource, width, height, rgba, budget)?;
        Ok(Self { resource, width, height, rgba: Arc::from(rgba.to_vec()) })
    }

    /// Admit borrowed RGBA bytes under explicit graphics bounds.
    ///
    /// Nothing is copied until the bounds pass.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied budget.
    pub fn from_bytes_with_budget(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: &[u8],
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::new_with_budget(resource, width, height, rgba, budget)
    }

    /// Copy an engine raster surface into one frame resource.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference or surface exceeds frame bounds.
    pub fn from_surface(
        resource: PaintResourceRef,
        surface: &RgbaSurface,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::new(resource, surface.width(), surface.height(), surface.data())
    }

    /// Consume one bounded engine surface under explicit graphics bounds.
    ///
    /// A uniform surface keeps its size: a terminal that scales a small image up
    /// blurs it toward transparent edges, so flat fills are not shrunk to 1x1.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference or surface exceeds the budget.
    pub fn from_surface_owned_with_budget(
        resource: PaintResourceRef,
        surface: RgbaSurface,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        let (width, height) = (surface.width(), surface.height());
        validate_resource_bytes(resource, width, height, surface.data(), budget)?;
        let rgba = surface.into_data();
        Ok(Self { resource, width, height, rgba: Arc::from(rgba) })
    }

    /// Return the renderer-neutral paint resource identity.
    #[must_use]
    pub const fn resource(&self) -> PaintResourceRef {
        self.resource
    }

    /// Return the resource width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.width
    }

    /// Return the resource height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.height
    }

    /// Return immutable row-major RGBA bytes.
    #[must_use]
    pub fn rgba(&self) -> &[u8] {
        &self.rgba
    }

    /// Return the number of RGBA bytes retained by this resource.
    #[must_use]
    pub fn byte_len(&self) -> usize {
        self.rgba.len()
    }
}

impl GraphicsFramePlan {
    /// Check an encoded upload before a backend allocates or frames it.
    ///
    /// # Errors
    ///
    /// Returns a structured error naming the encoded-byte budget when it is
    /// exceeded.
    pub fn preflight_encoded_bytes(&self, bytes: usize) -> Result<(), GraphicsFramePlanError> {
        self.budget.check_encoded_bytes(bytes).map_err(GraphicsFramePlanError::budget)
    }

    /// Check simultaneous uploads before a backend starts another transfer.
    ///
    /// # Errors
    ///
    /// Returns a structured error naming the in-flight-upload budget when it
    /// is exceeded.
    pub fn preflight_in_flight_uploads(&self, count: usize) -> Result<(), GraphicsFramePlanError> {
        self.budget.check_in_flight_uploads(count).map_err(GraphicsFramePlanError::budget)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_uniform_surface_keeps_its_size() {
        let mut surface = RgbaSurface::new(160_u32, 16_u32).expect("surface");
        surface.fill([52, 52, 58, 255]);
        let resource = GraphicsFrameResource::from_surface_owned_with_budget(
            PaintResourceRef::image(1, 1).expect("image resource"),
            surface,
            GraphicsBudget::default_budget(),
        )
        .expect("resource");
        assert_eq!((resource.width(), resource.height()), (160, 16));
        assert_eq!(resource.byte_len(), 160 * 16 * 4);
    }
}
