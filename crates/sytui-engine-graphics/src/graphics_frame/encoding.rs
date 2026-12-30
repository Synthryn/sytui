//! Admission of RGBA resources into a graphics frame plan and the plan's encoding steps.

use crate::{GraphicsBudget, PaintResourceRef, RgbaSurface, SharedPixels};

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
        rgba: impl Into<SharedPixels>,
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
        rgba: impl Into<SharedPixels>,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        let rgba = rgba.into();
        validate_resource_bytes(resource, width, height, &rgba, budget)?;
        Ok(Self { resource, width, height, rgba })
    }

    /// Admit a copy of borrowed RGBA bytes under explicit graphics bounds.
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
        Ok(Self { resource, width, height, rgba: rgba.into() })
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

    /// Return the buffer behind [`Self::rgba`], to hold it without a copy.
    #[must_use]
    pub const fn pixels(&self) -> &SharedPixels {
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
    fn a_uniform_surface_keeps_its_size_and_buffer() {
        let mut surface = RgbaSurface::new(160_u32, 16_u32).expect("surface");
        surface.fill([52, 52, 58, 255]);
        let painted = surface.data().as_ptr();
        let resource = GraphicsFrameResource::from_surface_owned_with_budget(
            PaintResourceRef::image(1, 1).expect("image resource"),
            surface,
            GraphicsBudget::default_budget(),
        )
        .expect("resource");
        assert_eq!((resource.width(), resource.height()), (160, 16));
        assert_eq!(resource.byte_len(), 160 * 16 * 4);
        assert_eq!(
            resource.rgba().as_ptr(),
            painted,
            "the surface's buffer becomes the resource's"
        );
    }
}
