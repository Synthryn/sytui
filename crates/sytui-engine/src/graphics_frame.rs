//! Renderer-neutral graphics work retained beside one committed cell frame.
//!
//! The plan contains only bounded pixel data, geometry, and paint identities.
//! Terminal resource ids and protocol bytes are deliberately introduced by a
//! backend adapter after the frame is committed.

use std::fmt;

use crate::{
    MAX_CROSS_PLANE_DAMAGE_REGIONS, MAX_PAINT_RESOURCES, MAX_RGBA_SURFACE_MEMORY_BYTES,
    MAX_RGBA_SURFACE_PIXELS, PaintError, PaintIR, PaintRect, PaintResourceKind, PaintResourceRef,
    PixelGeometry, PixelGeometryIdentity, PixelPlacement, RgbaSurface,
};

/// Maximum resources admitted by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_RESOURCES: usize = MAX_PAINT_RESOURCES;
/// Maximum placements admitted by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_PLACEMENTS: usize = crate::MAX_PIXEL_GEOMETRY_PLACEMENTS;
/// Maximum damage regions retained by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_DAMAGE_REGIONS: usize = MAX_CROSS_PLANE_DAMAGE_REGIONS;
/// Maximum RGBA bytes retained by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_BYTES: usize = MAX_RGBA_SURFACE_MEMORY_BYTES;

/// A source rectangle in an immutable graphics resource.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct GraphicsFrameCrop {
    /// Source horizontal origin in pixels.
    pub x: u32,
    /// Source vertical origin in pixels.
    pub y: u32,
    /// Source width in pixels.
    pub width: u32,
    /// Source height in pixels.
    pub height: u32,
}

impl GraphicsFrameCrop {
    /// Construct a source crop without applying resource bounds.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn validate(self, resource: &GraphicsFrameResource) -> Result<(), GraphicsFramePlanError> {
        let right = self.x.checked_add(self.width).ok_or_else(|| {
            GraphicsFramePlanError::arithmetic("graphics frame crop right edge overflowed")
        })?;
        let bottom = self.y.checked_add(self.height).ok_or_else(|| {
            GraphicsFramePlanError::arithmetic("graphics frame crop bottom edge overflowed")
        })?;
        if self.width == 0 || self.height == 0 || right > resource.width || bottom > resource.height
        {
            return Err(GraphicsFramePlanError::invalid(
                "graphics frame crop is outside its resource",
            ));
        }
        Ok(())
    }
}

/// One immutable RGBA resource produced by the engine raster path.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsFrameResource {
    resource: PaintResourceRef,
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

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
        rgba: impl Into<Vec<u8>>,
    ) -> Result<Self, GraphicsFramePlanError> {
        if resource.kind() != PaintResourceKind::Image {
            return Err(GraphicsFramePlanError::invalid(
                "graphics frame resources require an image paint reference",
            ));
        }
        let rgba = rgba.into();
        let pixels = usize::try_from(width)
            .ok()
            .and_then(|width| {
                usize::try_from(height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or_else(|| {
                GraphicsFramePlanError::arithmetic("graphics frame pixel count overflowed")
            })?;
        if pixels == 0 || pixels > MAX_RGBA_SURFACE_PIXELS {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame pixels {pixels} exceed maximum {MAX_RGBA_SURFACE_PIXELS}"
            )));
        }
        let expected = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
            GraphicsFramePlanError::arithmetic("graphics frame byte count overflowed")
        })?;
        if expected != rgba.len() {
            return Err(GraphicsFramePlanError::invalid(format!(
                "graphics frame RGBA bytes {} do not match expected {expected}",
                rgba.len()
            )));
        }
        if rgba.len() > MAX_GRAPHICS_FRAME_BYTES {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame bytes {} exceed maximum {MAX_GRAPHICS_FRAME_BYTES}",
                rgba.len()
            )));
        }
        Ok(Self { resource, width, height, rgba })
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
        Self::new(resource, surface.width(), surface.height(), surface.data().to_vec())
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

/// One visible or retired placement intent in a graphics frame.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsFramePlacement {
    id: u64,
    resource: PaintResourceRef,
    destination: PaintRect,
    visible_destination: Option<PaintRect>,
    crop: Option<GraphicsFrameCrop>,
    z_index: i32,
    source_order: usize,
}

impl GraphicsFramePlacement {
    /// Construct a placement with a fully visible destination.
    #[must_use]
    pub const fn new(id: u64, resource: PaintResourceRef, destination: PaintRect) -> Self {
        Self {
            id,
            resource,
            destination,
            visible_destination: Some(destination),
            crop: None,
            z_index: 0,
            source_order: 0,
        }
    }

    /// Construct a placement from the engine's current pixel projection.
    ///
    /// Hidden placements are retained as intents with no visible destination,
    /// allowing the terminal adapter to retire an older placement.
    #[must_use]
    pub fn from_pixel_placement(resource: PaintResourceRef, placement: &PixelPlacement) -> Self {
        let destination = placement.rect().device();
        let destination = PaintRect::new(
            destination.x(),
            destination.y(),
            destination.width(),
            destination.height(),
        );
        let visible_destination = placement.clipped_rect().map(|bounds| {
            let device = bounds.device();
            PaintRect::new(device.x(), device.y(), device.width(), device.height())
        });
        Self {
            id: placement.id(),
            resource,
            destination,
            visible_destination,
            crop: None,
            z_index: placement.z_index(),
            source_order: placement.source_order(),
        }
    }

    /// Replace the visible clipped destination. `None` retires this intent.
    #[must_use]
    pub const fn with_visible_destination(mut self, visible: Option<PaintRect>) -> Self {
        self.visible_destination = visible;
        self
    }

    /// Replace the source crop.
    #[must_use]
    pub const fn with_crop(mut self, crop: GraphicsFrameCrop) -> Self {
        self.crop = Some(crop);
        self
    }

    /// Replace signed paint order.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Replace canonical source order.
    #[must_use]
    pub const fn with_source_order(mut self, source_order: usize) -> Self {
        self.source_order = source_order;
        self
    }

    /// Return stable placement identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id
    }

    /// Return referenced resource identity.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.resource
    }

    /// Return full destination pixels before clipping.
    #[must_use]
    pub const fn destination(self) -> PaintRect {
        self.destination
    }

    /// Return visible clipped destination pixels, if any.
    #[must_use]
    pub const fn visible_destination(self) -> Option<PaintRect> {
        self.visible_destination
    }

    /// Return optional source crop.
    #[must_use]
    pub const fn crop(self) -> Option<GraphicsFrameCrop> {
        self.crop
    }

    /// Return signed paint order.
    #[must_use]
    pub const fn z_index(self) -> i32 {
        self.z_index
    }

    /// Return canonical source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return whether this intent currently has visible output.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible_destination.is_some()
    }
}

/// Classification for graphics frame plan admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsFramePlanErrorKind {
    /// A plan value violates the renderer-neutral contract.
    InvalidInput,
    /// A plan exceeds an explicit bounded resource or collection limit.
    LimitExceeded,
    /// Checked geometry or byte arithmetic overflowed.
    ArithmeticOverflow,
    /// A resource or geometry identity is not current for this plan.
    StaleIdentity,
}

/// Error returned when a graphics frame plan cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsFramePlanError {
    kind: GraphicsFramePlanErrorKind,
    message: String,
}

impl GraphicsFramePlanError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: GraphicsFramePlanErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: GraphicsFramePlanErrorKind::LimitExceeded, message: message.into() }
    }

    fn arithmetic(message: impl Into<String>) -> Self {
        Self { kind: GraphicsFramePlanErrorKind::ArithmeticOverflow, message: message.into() }
    }

    fn stale(message: impl Into<String>) -> Self {
        Self { kind: GraphicsFramePlanErrorKind::StaleIdentity, message: message.into() }
    }

    fn promotion(error: &crate::RasterPromotionError) -> Self {
        match error.kind() {
            crate::RasterPromotionErrorKind::LimitExceeded => Self::limit(error.message()),
            crate::RasterPromotionErrorKind::InvalidInput
            | crate::RasterPromotionErrorKind::PaintOrder => Self::invalid(error.message()),
        }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> GraphicsFramePlanErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for GraphicsFramePlanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for GraphicsFramePlanError {}

impl From<PaintError> for GraphicsFramePlanError {
    fn from(error: PaintError) -> Self {
        match error.kind() {
            crate::PaintErrorKind::LimitExceeded => Self::limit(error.message()),
            crate::PaintErrorKind::ArithmeticOverflow => Self::arithmetic(error.message()),
            crate::PaintErrorKind::InvalidInput
            | crate::PaintErrorKind::InvalidGeometry
            | crate::PaintErrorKind::InvalidResource => Self::invalid(error.message()),
        }
    }
}

/// Bounded renderer-neutral graphics work for one committed frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsFramePlan {
    geometry: Option<PixelGeometryIdentity>,
    pixel_geometry: Option<PixelGeometry>,
    paint: Option<PaintIR>,
    promotion: Option<crate::RasterPromotionPlan>,
    promotion_profile: Option<crate::RasterPromotionProfile>,
    promotion_bytes: usize,
    resources: Vec<GraphicsFrameResource>,
    resource_bytes: usize,
    placements: Vec<GraphicsFramePlacement>,
    damage: Vec<PaintRect>,
}

impl GraphicsFramePlan {
    /// Construct an empty plan with no capability or geometry witness.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            geometry: None,
            pixel_geometry: None,
            paint: None,
            promotion: None,
            promotion_profile: None,
            promotion_bytes: 0,
            resources: Vec::new(),
            resource_bytes: 0,
            placements: Vec::new(),
            damage: Vec::new(),
        }
    }

    /// Construct a plan bound to the supplied current pixel geometry.
    #[must_use]
    pub fn for_geometry(geometry: &PixelGeometry) -> Self {
        Self {
            geometry: Some(geometry.identity()),
            pixel_geometry: Some(geometry.clone()),
            ..Self::empty()
        }
    }

    /// Construct a geometry-bound plan and retain the current [`PaintIR`]
    /// promotion analysis in the same immutable artifact.
    ///
    /// # Errors
    ///
    /// Returns an error when promotion analysis cannot represent the paint.
    pub fn for_geometry_with_paint(
        geometry: &PixelGeometry,
        paint: PaintIR,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::for_geometry(geometry).with_paint(paint)
    }

    /// Construct a geometry-bound plan with an explicit promotion profile.
    ///
    /// # Errors
    ///
    /// Returns an error when promotion analysis cannot represent the paint.
    pub fn for_geometry_with_paint_profile(
        geometry: &PixelGeometry,
        paint: PaintIR,
        profile: crate::RasterPromotionProfile,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::for_geometry(geometry).with_paint_profile(paint, profile)
    }

    /// Attach an admitted [`PaintIR`] snapshot.
    ///
    /// # Errors
    ///
    /// Returns an error when the paint list violates its bounds.
    pub fn with_paint(mut self, paint: PaintIR) -> Result<Self, GraphicsFramePlanError> {
        let promotion = paint
            .plan_raster_promotions()
            .map_err(|error| GraphicsFramePlanError::promotion(&error))?;
        let promotion_bytes = promotion_memory_bytes(&promotion)?;
        self.paint = Some(paint);
        self.promotion = Some(promotion);
        self.promotion_profile = Some(crate::RasterPromotionProfile::conservative());
        self.promotion_bytes = promotion_bytes;
        Ok(self)
    }

    /// Attach an admitted paint snapshot using an explicit promotion profile.
    ///
    /// Terminal capability evidence is intentionally not accepted here. The
    /// terminal adapter supplies that evidence only after the frame is
    /// committed against a current session.
    ///
    /// # Errors
    ///
    /// Returns an error when paint admission or promotion analysis fails.
    pub fn with_paint_profile(
        mut self,
        paint: PaintIR,
        profile: crate::RasterPromotionProfile,
    ) -> Result<Self, GraphicsFramePlanError> {
        let promotion = paint
            .plan_raster_promotions_with_profile(profile)
            .map_err(|error| GraphicsFramePlanError::promotion(&error))?;
        let promotion_bytes = promotion_memory_bytes(&promotion)?;
        self.paint = Some(paint);
        self.promotion = Some(promotion);
        self.promotion_profile = Some(profile);
        self.promotion_bytes = promotion_bytes;
        Ok(self)
    }

    /// Add one immutable resource. Equal references are shared idempotently.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is invalid, duplicated with other
    /// content, or the plan bound is exceeded.
    pub fn push_resource(
        &mut self,
        resource: GraphicsFrameResource,
    ) -> Result<usize, GraphicsFramePlanError> {
        if let Some((index, existing)) = self
            .resources
            .iter()
            .enumerate()
            .find(|(_, existing)| existing.resource() == resource.resource())
        {
            if existing != &resource {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame resource identity has different content",
                ));
            }
            return Ok(index);
        }
        if self.resources.len() >= MAX_GRAPHICS_FRAME_RESOURCES {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame resources exceed maximum {MAX_GRAPHICS_FRAME_RESOURCES}"
            )));
        }
        let resource_bytes = self
            .resource_bytes
            .checked_add(resource.byte_len())
            .ok_or_else(|| GraphicsFramePlanError::arithmetic("graphics frame bytes overflowed"))?;
        if resource_bytes > MAX_GRAPHICS_FRAME_BYTES {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame bytes {resource_bytes} exceed maximum {MAX_GRAPHICS_FRAME_BYTES}"
            )));
        }
        self.resources.push(resource);
        self.resource_bytes = resource_bytes;
        Ok(self.resources.len().saturating_sub(1))
    }

    /// Add one placement intent.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is absent, geometry is invalid, or
    /// a stable placement id is duplicated.
    pub fn push_placement(
        &mut self,
        placement: GraphicsFramePlacement,
    ) -> Result<usize, GraphicsFramePlanError> {
        let Some(resource) =
            self.resources.iter().find(|resource| resource.resource() == placement.resource())
        else {
            return Err(GraphicsFramePlanError::stale(
                "graphics frame placement references an unknown resource",
            ));
        };
        if placement.id() == 0 {
            return Err(GraphicsFramePlanError::invalid(
                "graphics frame placement id must be non-zero",
            ));
        }
        validate_rect(placement.destination(), "graphics frame destination")?;
        if let Some(visible) = placement.visible_destination() {
            validate_rect(visible, "graphics frame visible destination")?;
            if !contains_rect(placement.destination(), visible) {
                return Err(GraphicsFramePlanError::invalid(
                    "graphics frame visible destination is outside its destination",
                ));
            }
        }
        if let Some(crop) = placement.crop() {
            crop.validate(resource)?;
        }
        if self.placements.iter().any(|current| current.id() == placement.id()) {
            return Err(GraphicsFramePlanError::invalid(
                "graphics frame placement ids must be unique",
            ));
        }
        if self.placements.len() >= MAX_GRAPHICS_FRAME_PLACEMENTS {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame placements exceed maximum {MAX_GRAPHICS_FRAME_PLACEMENTS}"
            )));
        }
        self.placements.push(placement);
        Ok(self.placements.len().saturating_sub(1))
    }

    /// Add a placement directly from the current engine pixel projection.
    ///
    /// # Errors
    ///
    /// Returns the same admission errors as [`Self::push_placement`].
    pub fn push_pixel_placement(
        &mut self,
        resource: PaintResourceRef,
        placement: &PixelPlacement,
    ) -> Result<usize, GraphicsFramePlanError> {
        self.push_placement(GraphicsFramePlacement::from_pixel_placement(resource, placement))
    }

    /// Replace bounded pixel damage regions for this frame.
    ///
    /// Empty damage is meaningful: it represents an unchanged graphics plane
    /// and must not cause a transfer or placement write.
    ///
    /// # Errors
    ///
    /// Returns an error when a region is invalid or the bounded damage count
    /// is exceeded.
    pub fn set_damage<I>(&mut self, damage: I) -> Result<(), GraphicsFramePlanError>
    where
        I: IntoIterator<Item = PaintRect>,
    {
        let mut regions = Vec::new();
        for rect in damage {
            validate_rect(rect, "graphics frame damage")?;
            if regions.len() >= MAX_GRAPHICS_FRAME_DAMAGE_REGIONS {
                return Err(GraphicsFramePlanError::limit(format!(
                    "graphics frame damage regions exceed maximum {MAX_GRAPHICS_FRAME_DAMAGE_REGIONS}"
                )));
            }
            regions.push(rect);
        }
        self.damage = regions;
        Ok(())
    }

    /// Return the optional geometry identity bound to this plan.
    #[must_use]
    pub const fn geometry(&self) -> Option<&PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    /// Return the authoritative projected geometry retained by this frame.
    #[must_use]
    pub const fn pixel_geometry(&self) -> Option<&PixelGeometry> {
        self.pixel_geometry.as_ref()
    }

    /// Return the retained [`PaintIR`], if one was supplied.
    ///
    /// This is absent for cell-only frames.
    #[must_use]
    pub const fn paint(&self) -> Option<&PaintIR> {
        self.paint.as_ref()
    }

    /// Return the deterministic promotion analysis retained with this plan.
    #[must_use]
    pub const fn promotion(&self) -> Option<&crate::RasterPromotionPlan> {
        self.promotion.as_ref()
    }

    /// Compatibility spelling for the retained promotion analysis.
    #[must_use]
    pub const fn promotion_plan(&self) -> Option<&crate::RasterPromotionPlan> {
        self.promotion()
    }

    /// Return aggregate bounded bytes reserved by promotion allocations.
    #[must_use]
    pub const fn promotion_bytes(&self) -> usize {
        self.promotion_bytes
    }

    /// Return admitted resources in stable source order.
    #[must_use]
    pub fn resources(&self) -> &[GraphicsFrameResource] {
        &self.resources
    }

    /// Return total RGBA bytes retained by this plan.
    #[must_use]
    pub const fn resource_bytes(&self) -> usize {
        self.resource_bytes
    }

    /// Return placement intents in source order.
    #[must_use]
    pub fn placements(&self) -> &[GraphicsFramePlacement] {
        &self.placements
    }

    /// Return bounded pixel damage regions.
    #[must_use]
    pub fn damage(&self) -> &[PaintRect] {
        &self.damage
    }

    /// Return whether a placement source order has a planner fallback.
    ///
    /// A fallback keeps the exact native cell/raster path and therefore must
    /// not leave a stale terminal placement visible for that source order.
    #[must_use]
    pub fn has_promotion_fallback(&self, source_order: usize) -> bool {
        self.promotion.as_ref().is_some_and(|plan| {
            plan.fallbacks().iter().any(|fallback| fallback.source_order() == source_order)
        })
    }

    /// Return whether a placement may be emitted by a graphics adapter.
    ///
    /// Plans without paint analysis retain the image-only behavior. Once
    /// analysis exists, blocked native-text candidates suppress their
    /// graphical placement so the exact cell fallback owns that output.
    #[must_use]
    pub fn admits_placement_source_order(&self, source_order: usize) -> bool {
        !self.has_promotion_fallback(source_order)
    }

    /// Return whether no graphical output is required.
    #[must_use]
    pub fn is_noop(&self) -> bool {
        self.damage.is_empty() && self.placements.iter().all(|placement| !placement.is_visible())
    }

    /// Return whether no frame plan data was admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.paint.is_none()
            && self.resources.is_empty()
            && self.placements.is_empty()
            && self.damage.is_empty()
    }

    /// Validate the complete plan without changing it.
    ///
    /// # Errors
    ///
    /// Returns an error when any nested plan item is invalid or inconsistent.
    pub fn validate(&self) -> Result<(), GraphicsFramePlanError> {
        match (&self.geometry, &self.pixel_geometry) {
            (None, None) => {}
            (Some(identity), Some(pixel_geometry)) if identity == &pixel_geometry.identity() => {}
            _ => {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame geometry identity is stale",
                ));
            }
        }
        if let Some(paint) = &self.paint {
            paint.validate()?;
            let promotion = self.promotion.as_ref().ok_or_else(|| {
                GraphicsFramePlanError::stale(
                    "graphics frame paint is missing its promotion analysis",
                )
            })?;
            let profile = self.promotion_profile.ok_or_else(|| {
                GraphicsFramePlanError::stale(
                    "graphics frame paint is missing its promotion profile",
                )
            })?;
            let expected = paint
                .plan_raster_promotions_with_profile(profile)
                .map_err(|error| GraphicsFramePlanError::promotion(&error))?;
            if promotion != &expected {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame promotion analysis is stale",
                ));
            }
            let promotion_bytes = promotion_memory_bytes(&expected)?;
            if self.promotion_bytes != promotion_bytes {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame promotion byte accounting is stale",
                ));
            }
        }
        let mut resources = Vec::new();
        let mut resource_bytes = 0_usize;
        for resource in &self.resources {
            let duplicate =
                resources.iter().any(|current: &PaintResourceRef| *current == resource.resource());
            if duplicate {
                return Err(GraphicsFramePlanError::invalid(
                    "graphics frame resource identities must be unique",
                ));
            }
            resources.push(resource.resource());
            resource_bytes = resource_bytes.checked_add(resource.byte_len()).ok_or_else(|| {
                GraphicsFramePlanError::arithmetic("graphics frame bytes overflowed")
            })?;
        }
        if resource_bytes != self.resource_bytes {
            return Err(GraphicsFramePlanError::stale(
                "graphics frame resource byte accounting is stale",
            ));
        }
        if resource_bytes > MAX_GRAPHICS_FRAME_BYTES {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame bytes {resource_bytes} exceed maximum {MAX_GRAPHICS_FRAME_BYTES}"
            )));
        }
        let total_bytes = resource_bytes
            .checked_add(self.promotion_bytes)
            .ok_or_else(|| GraphicsFramePlanError::arithmetic("graphics frame bytes overflowed"))?;
        if total_bytes > MAX_GRAPHICS_FRAME_BYTES {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame aggregate bytes {total_bytes} exceed maximum {MAX_GRAPHICS_FRAME_BYTES}"
            )));
        }
        for placement in &self.placements {
            self.validate_placement(placement)?;
        }
        for damage in &self.damage {
            validate_rect(*damage, "graphics frame damage")?;
        }
        Ok(())
    }

    fn validate_placement(
        &self,
        placement: &GraphicsFramePlacement,
    ) -> Result<(), GraphicsFramePlanError> {
        let resource = self
            .resources
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .ok_or_else(|| {
                GraphicsFramePlanError::stale(
                    "graphics frame placement references an unknown resource",
                )
            })?;
        validate_rect(placement.destination(), "graphics frame destination")?;
        if let Some(visible) = placement.visible_destination() {
            validate_rect(visible, "graphics frame visible destination")?;
            if !contains_rect(placement.destination(), visible) {
                return Err(GraphicsFramePlanError::invalid(
                    "graphics frame visible destination is outside its destination",
                ));
            }
        }
        if let Some(crop) = placement.crop() {
            crop.validate(resource)?;
        }
        Ok(())
    }
}

impl Default for GraphicsFramePlan {
    fn default() -> Self {
        Self::empty()
    }
}

fn validate_rect(rect: PaintRect, label: &str) -> Result<(), GraphicsFramePlanError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(GraphicsFramePlanError::invalid(format!("{label} must be non-empty")));
    }
    rect.validate().map_err(GraphicsFramePlanError::from)
}

fn promotion_memory_bytes(
    promotion: &crate::RasterPromotionPlan,
) -> Result<usize, GraphicsFramePlanError> {
    promotion.promotions().iter().try_fold(0_usize, |bytes, context| {
        let bounds = context.bounds();
        let pixels = usize::try_from(bounds.width)
            .ok()
            .and_then(|width| {
                usize::try_from(bounds.height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or_else(|| {
                GraphicsFramePlanError::arithmetic("promotion pixel count overflowed")
            })?;
        let context_bytes = pixels
            .checked_mul(crate::RGBA_BYTES_PER_PIXEL)
            .ok_or_else(|| GraphicsFramePlanError::arithmetic("promotion byte count overflowed"))?;
        let total = bytes
            .checked_add(context_bytes)
            .ok_or_else(|| GraphicsFramePlanError::arithmetic("graphics frame bytes overflowed"))?;
        if total > MAX_GRAPHICS_FRAME_BYTES {
            return Err(GraphicsFramePlanError::limit(format!(
                "graphics frame promotion bytes {total} exceed maximum {MAX_GRAPHICS_FRAME_BYTES}"
            )));
        }
        Ok(total)
    })
}

fn contains_rect(destination: PaintRect, visible: PaintRect) -> bool {
    let destination_right = i64::from(destination.x).saturating_add(i64::from(destination.width));
    let destination_bottom = i64::from(destination.y).saturating_add(i64::from(destination.height));
    let visible_right = i64::from(visible.x).saturating_add(i64::from(visible.width));
    let visible_bottom = i64::from(visible.y).saturating_add(i64::from(visible.height));
    visible.x >= destination.x
        && visible.y >= destination.y
        && visible_right <= destination_right
        && visible_bottom <= destination_bottom
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        NativeTextSource, PaintNode, PaintResourceRef, PaintTransform, PixelGeometryGeneration,
        RasterPromotionProfile,
    };

    fn resource() -> GraphicsFrameResource {
        GraphicsFrameResource::new(
            PaintResourceRef::image(1, 1).expect("resource"),
            2,
            2,
            [255; 16],
        )
        .expect("resource")
    }

    #[test]
    fn shared_resource_and_empty_damage_are_retained_without_output() {
        let mut plan = GraphicsFramePlan::empty();
        let image = resource();
        let reference = image.resource();
        assert_eq!(plan.push_resource(image.clone()), Ok(0));
        assert_eq!(plan.push_resource(image), Ok(0));
        plan.push_placement(GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2)))
            .expect("placement");
        assert!(!plan.is_noop());
        plan.set_damage([]).expect("empty damage");
        assert_eq!(plan.resources().len(), 1);
        assert_eq!(plan.placements().len(), 1);
    }

    #[test]
    fn invalid_crop_and_unknown_resource_fail_before_mutation() {
        let mut plan = GraphicsFramePlan::empty();
        let result = plan.push_placement(GraphicsFramePlacement::new(
            1,
            PaintResourceRef::image(99, 1).expect("resource"),
            PaintRect::new(0, 0, 2, 2),
        ));
        assert!(result.is_err());
        assert!(plan.placements().is_empty());
        let reference = resource().resource();
        plan.push_resource(resource()).expect("resource");
        let result = plan.push_placement(
            GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2))
                .with_crop(GraphicsFrameCrop::new(1, 1, 2, 2)),
        );
        assert!(result.is_err());
        assert!(plan.placements().is_empty());
    }

    #[test]
    fn geometry_binding_is_copied_without_terminal_protocol_values() {
        let generation = PixelGeometryGeneration::new(1, "pty", 0).expect("generation");
        assert_eq!(generation.session(), 1);
        let plan = GraphicsFramePlan::empty();
        assert!(plan.geometry().is_none());
    }

    #[test]
    fn paint_analysis_retains_fallback_source_orders() {
        let text = PaintNode::native_text_with_source(
            PaintResourceRef::native_text(7, 1).expect("text resource"),
            PaintRect::new(0, 0, 4, 2),
            NativeTextSource::new("text").expect("source"),
        );
        let paint = PaintIR::from_nodes(vec![PaintNode::transform(
            PaintRect::new(0, 0, 4, 2),
            PaintTransform::translation(1, 0),
            vec![text],
        )])
        .expect("paint");
        let plan = GraphicsFramePlan::empty()
            .with_paint_profile(paint, RasterPromotionProfile::unsupported())
            .expect("analysis");
        assert!(plan.promotion().is_some_and(|promotion| !promotion.fallbacks().is_empty()));
        assert!(plan.has_promotion_fallback(1));
        assert!(!plan.admits_placement_source_order(1));
    }

    #[test]
    fn aggregate_resource_bytes_are_accounted_before_admission() {
        let mut plan = GraphicsFramePlan::empty();
        plan.push_resource(resource()).expect("resource");
        let second = GraphicsFrameResource::new(
            PaintResourceRef::image(2, 1).expect("resource"),
            2,
            2,
            [1; 16],
        )
        .expect("resource");
        plan.push_resource(second).expect("resource");
        assert_eq!(plan.resource_bytes(), 32);
        plan.validate().expect("byte accounting");
    }
}
