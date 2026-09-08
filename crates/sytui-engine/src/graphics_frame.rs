//! Renderer-neutral graphics work retained beside one committed cell frame.
//!
//! The plan contains only bounded pixel data, geometry, and paint identities.
//! Terminal resource ids and protocol bytes are deliberately introduced by a
//! backend adapter after the frame is committed.

use std::{fmt, sync::Arc};

use crate::{
    GraphicsBudget, GraphicsBudgetError, GraphicsBudgetLimit, MAX_CROSS_PLANE_DAMAGE_REGIONS,
    MAX_GRAPHICS_DECODED_BYTES, MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES,
    MAX_GRAPHICS_SURFACES, PaintError, PaintIR, PaintRect, PaintResourceKind, PaintResourceRef,
    PixelGeometry, PixelGeometryIdentity, PixelPlacement, RgbaSurface,
};

/// Maximum resources admitted by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_RESOURCES: usize = MAX_GRAPHICS_RESOURCES;
/// Maximum placements admitted by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_PLACEMENTS: usize = MAX_GRAPHICS_PLACEMENTS;
/// Maximum damage regions retained by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_DAMAGE_REGIONS: usize = MAX_CROSS_PLANE_DAMAGE_REGIONS;
/// Maximum RGBA bytes retained by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_BYTES: usize = MAX_GRAPHICS_DECODED_BYTES;
/// Maximum raster surfaces admitted by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_SURFACES: usize = MAX_GRAPHICS_SURFACES;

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
    rgba: Arc<[u8]>,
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

    /// Admit owned RGBA bytes after checking dimensions and byte bounds.
    ///
    /// The input vector is moved into immutable shared storage only after all
    /// borrowed validation passes, so a rejected declaration is not copied.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied budget.
    pub fn from_vec_with_budget(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        validate_resource_bytes(resource, width, height, &rgba, budget)?;
        Ok(Self { resource, width, height, rgba: Arc::from(rgba) })
    }

    /// Compatibility spelling for [`Self::from_vec_with_budget`].
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied limits.
    pub fn from_vec_with_limits(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        limits: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::from_vec_with_budget(resource, width, height, rgba, limits)
    }

    /// Compatibility spelling for [`Self::new_with_budget`].
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied limits.
    pub fn new_with_limits(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: impl AsRef<[u8]>,
        limits: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::new_with_budget(resource, width, height, rgba, limits)
    }

    /// Admit borrowed RGBA bytes, checking all bounds before copying them.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied budget.
    pub fn from_bytes(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::from_bytes_with_budget(resource, width, height, rgba, GraphicsBudget::default())
    }

    /// Admit borrowed RGBA bytes under explicit graphics bounds.
    ///
    /// The returned resource owns a copy only after the dimensions and byte
    /// budgets pass, keeping hostile declarations from triggering a copy.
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

    /// Compatibility spelling for [`Self::from_bytes_with_budget`].
    ///
    /// # Errors
    ///
    /// Returns an error when the reference, dimensions, or decoded bytes are
    /// outside the supplied limits.
    pub fn from_bytes_with_limits(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: &[u8],
        limits: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::from_bytes_with_budget(resource, width, height, rgba, limits)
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
        Self::from_bytes(resource, surface.width(), surface.height(), surface.data())
    }

    /// Copy an engine raster surface under explicit graphics bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the reference or surface exceeds the supplied
    /// budget.
    pub fn from_surface_with_budget(
        resource: PaintResourceRef,
        surface: &RgbaSurface,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::from_bytes_with_budget(
            resource,
            surface.width(),
            surface.height(),
            surface.data(),
            budget,
        )
    }

    /// Consume one bounded engine surface under explicit graphics bounds.
    pub(crate) fn from_surface_owned_with_budget(
        resource: PaintResourceRef,
        surface: RgbaSurface,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        budget.validate().map_err(GraphicsFramePlanError::budget)?;
        let width = surface.width();
        let height = surface.height();
        let byte_len = surface.data().len();
        let pixels =
            budget.check_dimensions(width, height).map_err(GraphicsFramePlanError::budget)?;
        budget.check_decoded_bytes(byte_len).map_err(GraphicsFramePlanError::budget)?;
        let expected = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
            GraphicsFramePlanError::arithmetic("graphics frame byte count overflowed")
        })?;
        if expected != byte_len {
            return Err(GraphicsFramePlanError::invalid(format!(
                "graphics frame RGBA bytes {byte_len} do not match expected {expected}"
            )));
        }
        if resource.kind() != PaintResourceKind::Image {
            return Err(GraphicsFramePlanError::invalid(
                "graphics frame resources require an image paint reference",
            ));
        }
        Ok(Self { resource, width, height, rgba: Arc::from(surface.into_data()) })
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
        let visible_destination = placement
            .visible()
            .then(|| {
                placement.clipped_rect().map(|bounds| {
                    let device = bounds.device();
                    PaintRect::new(device.x(), device.y(), device.width(), device.height())
                })
            })
            .flatten();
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
    budget: Option<GraphicsBudgetLimit>,
    budget_error: Option<GraphicsBudgetError>,
}

impl GraphicsFramePlanError {
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::InvalidInput,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(crate) fn limit(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::LimitExceeded,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(crate) fn arithmetic(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::ArithmeticOverflow,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(crate) fn stale(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::StaleIdentity,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(crate) fn budget(error: GraphicsBudgetError) -> Self {
        let kind = match error.kind() {
            crate::GraphicsBudgetErrorKind::InvalidLimit
            | crate::GraphicsBudgetErrorKind::InvalidDimensions => {
                GraphicsFramePlanErrorKind::InvalidInput
            }
            crate::GraphicsBudgetErrorKind::ArithmeticOverflow => {
                GraphicsFramePlanErrorKind::ArithmeticOverflow
            }
            crate::GraphicsBudgetErrorKind::DimensionLimitExceeded
            | crate::GraphicsBudgetErrorKind::PixelLimitExceeded
            | crate::GraphicsBudgetErrorKind::DecodedBytesLimitExceeded
            | crate::GraphicsBudgetErrorKind::EncodedBytesLimitExceeded
            | crate::GraphicsBudgetErrorKind::ResourceLimitExceeded
            | crate::GraphicsBudgetErrorKind::PlacementLimitExceeded
            | crate::GraphicsBudgetErrorKind::SurfaceLimitExceeded
            | crate::GraphicsBudgetErrorKind::InFlightUploadLimitExceeded
            | crate::GraphicsBudgetErrorKind::DamageRegionLimitExceeded => {
                GraphicsFramePlanErrorKind::LimitExceeded
            }
        };
        Self { kind, message: error.to_string(), budget: error.limit(), budget_error: Some(error) }
    }

    pub(crate) fn promotion(error: &crate::RasterPromotionError) -> Self {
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

    /// Return the exact graphics budget that rejected the value, if any.
    #[must_use]
    pub const fn budget_limit(&self) -> Option<GraphicsBudgetLimit> {
        self.budget
    }

    /// Return the original structured budget failure, if this error came from
    /// graphics budget admission.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        self.budget_error
    }

    pub(crate) const fn is_cell_safe_limit(&self) -> bool {
        matches!(self.kind, GraphicsFramePlanErrorKind::LimitExceeded)
    }
}

impl fmt::Display for GraphicsFramePlanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for GraphicsFramePlanError {}

impl From<GraphicsBudgetError> for GraphicsFramePlanError {
    fn from(error: GraphicsBudgetError) -> Self {
        Self::budget(error)
    }
}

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
    revision: u64,
    budget: GraphicsBudget,
    fallback: Option<GraphicsFramePlanError>,
    geometry: Option<PixelGeometryIdentity>,
    pixel_geometry: Option<PixelGeometry>,
    paint: Option<PaintIR>,
    promotion: Option<crate::RasterPromotionPlan>,
    promotion_profile: Option<crate::RasterPromotionProfile>,
    promotion_bytes: usize,
    resources: Vec<GraphicsFrameResource>,
    resource_bytes: usize,
    surface_count: usize,
    placements: Vec<GraphicsFramePlacement>,
    damage: Vec<PaintRect>,
    damage_plan: Option<crate::CrossPlaneDamagePlan>,
}

impl GraphicsFramePlan {
    /// Construct an empty plan with no capability or geometry witness.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            revision: 0,
            budget: GraphicsBudget::default_budget(),
            fallback: None,
            geometry: None,
            pixel_geometry: None,
            paint: None,
            promotion: None,
            promotion_profile: None,
            promotion_bytes: 0,
            resources: Vec::new(),
            resource_bytes: 0,
            surface_count: 0,
            placements: Vec::new(),
            damage: Vec::new(),
            damage_plan: None,
        }
    }

    /// Construct a plan bound to the supplied current pixel geometry.
    #[must_use]
    pub fn for_geometry(geometry: &PixelGeometry) -> Self {
        Self {
            revision: 0,
            geometry: Some(geometry.identity()),
            pixel_geometry: Some(geometry.clone()),
            ..Self::empty()
        }
    }

    pub(crate) fn cell_fallback_with_budget(
        revision: u64,
        geometry: Option<&PixelGeometry>,
        error: GraphicsFramePlanError,
        budget: GraphicsBudget,
    ) -> Self {
        Self {
            revision,
            budget,
            fallback: Some(error),
            geometry: geometry.map(PixelGeometry::identity),
            pixel_geometry: geometry.cloned(),
            ..Self::empty()
        }
    }

    /// Return the diagnostic that caused this frame to use cells only.
    #[must_use]
    pub const fn fallback_error(&self) -> Option<&GraphicsFramePlanError> {
        self.fallback.as_ref()
    }

    /// Return whether this plan intentionally carries a cell-only fallback.
    #[must_use]
    pub const fn is_cell_only_fallback(&self) -> bool {
        self.fallback.is_some()
    }

    /// Construct an empty plan under explicit graphics bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied budget is invalid.
    pub fn empty_with_budget(budget: GraphicsBudget) -> Result<Self, GraphicsFramePlanError> {
        budget.validate().map_err(GraphicsFramePlanError::budget)?;
        Ok(Self { budget, ..Self::empty() })
    }

    /// Construct a geometry-bound plan under explicit graphics bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied budget is invalid.
    pub fn for_geometry_with_budget(
        geometry: &PixelGeometry,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        let mut plan = Self::empty_with_budget(budget)?;
        plan.geometry = Some(geometry.identity());
        plan.pixel_geometry = Some(geometry.clone());
        Ok(plan)
    }

    /// Construct a geometry-bound plan under explicit graphics limits.
    ///
    /// This compatibility spelling mirrors other engine limit APIs.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied limits are invalid.
    pub fn for_geometry_with_limits(
        geometry: &PixelGeometry,
        limits: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::for_geometry_with_budget(geometry, limits)
    }

    /// Replace the plan budget after validating all already-admitted data.
    ///
    /// # Errors
    ///
    /// Returns an error when the new budget cannot admit this plan.
    pub fn with_budget(mut self, budget: GraphicsBudget) -> Result<Self, GraphicsFramePlanError> {
        budget.validate().map_err(GraphicsFramePlanError::budget)?;
        self.budget = budget;
        self.validate()?;
        Ok(self)
    }

    /// Compatibility spelling for [`Self::with_budget`].
    ///
    /// # Errors
    ///
    /// Returns an error when the new budget cannot admit this plan.
    pub fn with_budget_checked(
        self,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        self.with_budget(budget)
    }

    /// Compatibility spelling for [`Self::with_budget`].
    ///
    /// # Errors
    ///
    /// Returns an error when the new limits cannot admit this plan.
    pub fn with_limits(self, limits: GraphicsBudget) -> Result<Self, GraphicsFramePlanError> {
        self.with_budget(limits)
    }

    /// Return the configured graphics budget.
    #[must_use]
    pub const fn budget(&self) -> GraphicsBudget {
        self.budget
    }

    /// Compatibility spelling for [`Self::budget`].
    #[must_use]
    pub const fn limits(&self) -> GraphicsBudget {
        self.budget()
    }

    /// Return the retained engine revision that produced this plan.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Bind this plan to the revision that produced it.
    #[must_use]
    pub const fn with_revision(mut self, revision: u64) -> Self {
        self.revision = revision;
        self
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

    /// Construct a geometry-bound plan with paint and an explicit budget.
    ///
    /// # Errors
    ///
    /// Returns an error when the budget, paint, or promotion analysis cannot
    /// be admitted.
    pub fn for_geometry_with_paint_profile_and_budget(
        geometry: &PixelGeometry,
        paint: PaintIR,
        profile: crate::RasterPromotionProfile,
        budget: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::for_geometry_with_budget(geometry, budget)?.with_paint_profile(paint, profile)
    }

    /// Compatibility spelling for [`Self::for_geometry_with_paint_profile_and_budget`].
    ///
    /// # Errors
    ///
    /// Returns an error when the limits, paint, or promotion analysis cannot
    /// be admitted.
    pub fn for_geometry_with_paint_profile_and_limits(
        geometry: &PixelGeometry,
        paint: PaintIR,
        profile: crate::RasterPromotionProfile,
        limits: GraphicsBudget,
    ) -> Result<Self, GraphicsFramePlanError> {
        Self::for_geometry_with_paint_profile_and_budget(geometry, paint, profile, limits)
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
        let promotion_bytes = promotion_memory_bytes(&promotion, self.budget)?;
        self.check_aggregate_decoded_bytes(self.resource_bytes, promotion_bytes)?;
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
        let promotion_bytes = promotion_memory_bytes(&promotion, self.budget)?;
        self.check_aggregate_decoded_bytes(self.resource_bytes, promotion_bytes)?;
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
        let resource_count = self.resources.len().checked_add(1).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            })
        })?;
        self.budget.check_resources(resource_count).map_err(GraphicsFramePlanError::budget)?;
        let surface_count = self.surface_count.checked_add(1).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            })
        })?;
        self.budget.check_surfaces(surface_count).map_err(GraphicsFramePlanError::budget)?;
        self.budget
            .check_resource(resource.width(), resource.height(), resource.byte_len())
            .map_err(GraphicsFramePlanError::budget)?;
        let resource_bytes =
            self.resource_bytes.checked_add(resource.byte_len()).ok_or_else(|| {
                GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                })
            })?;
        self.budget.check_decoded_bytes(resource_bytes).map_err(GraphicsFramePlanError::budget)?;
        self.check_aggregate_decoded_bytes(resource_bytes, self.promotion_bytes)?;
        self.resources.push(resource);
        self.resource_bytes = resource_bytes;
        self.surface_count = surface_count;
        Ok(self.resources.len().saturating_sub(1))
    }

    fn check_aggregate_decoded_bytes(
        &self,
        resource_bytes: usize,
        promotion_bytes: usize,
    ) -> Result<(), GraphicsFramePlanError> {
        let total = resource_bytes.checked_add(promotion_bytes).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
            })
        })?;
        self.budget.check_decoded_bytes(total).map_err(GraphicsFramePlanError::budget)?;
        Ok(())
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
        let placement_count = self.placements.len().checked_add(1).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            })
        })?;
        self.budget.check_placements(placement_count).map_err(GraphicsFramePlanError::budget)?;
        self.placements.push(placement);
        Ok(self.placements.len().saturating_sub(1))
    }

    /// Atomically append one resource, placement, and damage set.
    ///
    /// Unlike composing `push_resource`, `push_placement`, and `set_damage`,
    /// this operation validates every input before mutating the plan and
    /// preserves an existing categorized damage explanation. Immutable RGBA
    /// bytes are moved or shared; no candidate plan is cloned.
    ///
    /// # Errors
    ///
    /// Returns an error when any resource, placement, damage, or budget check
    /// fails. The plan remains unchanged.
    pub fn push_raster_surface<I>(
        &mut self,
        resource: GraphicsFrameResource,
        placement: GraphicsFramePlacement,
        damage: I,
    ) -> Result<usize, GraphicsFramePlanError>
    where
        I: IntoIterator<Item = PaintRect>,
    {
        self.budget.validate().map_err(GraphicsFramePlanError::budget)?;
        let existing = self
            .resources
            .iter()
            .enumerate()
            .find(|(_, current)| current.resource() == resource.resource());
        let resource_index = existing.map(|(index, _)| index);
        if let Some((_, current)) = existing {
            if current != &resource {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame resource identity has different content",
                ));
            }
        } else {
            let resource_count = self.resources.len().checked_add(1).ok_or_else(|| {
                GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::Count,
                })
            })?;
            self.budget.check_resources(resource_count).map_err(GraphicsFramePlanError::budget)?;
            let surface_count = self.surface_count.checked_add(1).ok_or_else(|| {
                GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::Count,
                })
            })?;
            self.budget.check_surfaces(surface_count).map_err(GraphicsFramePlanError::budget)?;
            self.budget
                .check_resource(resource.width(), resource.height(), resource.byte_len())
                .map_err(GraphicsFramePlanError::budget)?;
            let resource_bytes =
                self.resource_bytes.checked_add(resource.byte_len()).ok_or_else(|| {
                    GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                    })
                })?;
            self.budget
                .check_decoded_bytes(resource_bytes)
                .map_err(GraphicsFramePlanError::budget)?;
            self.check_aggregate_decoded_bytes(resource_bytes, self.promotion_bytes)?;
        }
        let resource_for_placement = existing.map_or(&resource, |(_, current)| current);
        validate_placement_for_resource(&placement, resource_for_placement, &self.placements)?;
        let placement_count = self.placements.len().checked_add(1).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            })
        })?;
        self.budget.check_placements(placement_count).map_err(GraphicsFramePlanError::budget)?;

        let mut regions = Vec::new();
        for rect in damage {
            validate_rect(rect, "graphics frame damage")?;
            if self.damage.contains(&rect) || regions.contains(&rect) {
                continue;
            }
            let region_count = self
                .damage
                .len()
                .checked_add(regions.len())
                .and_then(|count| count.checked_add(1))
                .ok_or_else(|| {
                    GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::Count,
                    })
                })?;
            self.budget
                .check_damage_regions(region_count)
                .map_err(GraphicsFramePlanError::budget)?;
            regions.push(rect);
        }

        let index = if let Some(index) = resource_index {
            index
        } else {
            self.resource_bytes =
                self.resource_bytes.checked_add(resource.byte_len()).ok_or_else(|| {
                    GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                    })
                })?;
            self.surface_count = self.surface_count.checked_add(1).ok_or_else(|| {
                GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::Count,
                })
            })?;
            self.resources.push(resource);
            self.resources.len().saturating_sub(1)
        };
        self.placements.push(placement);
        self.damage.extend(regions);
        Ok(index)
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
            let region_count = regions.len().checked_add(1).ok_or_else(|| {
                GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::Count,
                })
            })?;
            self.budget
                .check_damage_regions(region_count)
                .map_err(GraphicsFramePlanError::budget)?;
            regions.push(rect);
        }
        self.damage = regions;
        self.damage_plan = None;
        Ok(())
    }

    /// Check whether a categorized damage plan can be merged into this frame.
    ///
    /// The check includes the existing aggregate regions, so callers can
    /// perform it before an otherwise atomic resource append.
    ///
    /// # Errors
    ///
    /// Returns an error when category union arithmetic or the aggregate damage
    /// budget would reject the merge.
    pub fn preflight_damage_plan(
        &self,
        damage_plan: &crate::CrossPlaneDamagePlan,
    ) -> Result<(), GraphicsFramePlanError> {
        if let Some(existing) = self.damage_plan {
            existing
                .merge(*damage_plan)
                .map_err(|error| GraphicsFramePlanError::invalid(error.to_string()))?;
        }
        let mut additional = 0_usize;
        for region in damage_plan.regions() {
            validate_rect(*region, "graphics frame damage")?;
            if !self.damage.contains(region) {
                additional = additional.checked_add(1).ok_or_else(|| {
                    GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::Count,
                    })
                })?;
            }
        }
        let count = self.damage.len().checked_add(additional).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            })
        })?;
        self.budget.check_damage_regions(count).map_err(GraphicsFramePlanError::budget)
    }

    /// Merge a categorized damage explanation into this frame.
    ///
    /// Existing aggregate and category evidence is retained. New aggregate
    /// regions are appended only when they are not already present.
    ///
    /// # Errors
    ///
    /// Returns an error without changing the frame when the merge is invalid
    /// or exceeds its bounded damage budget.
    pub fn merge_damage_plan(
        &mut self,
        damage_plan: crate::CrossPlaneDamagePlan,
    ) -> Result<(), GraphicsFramePlanError> {
        self.preflight_damage_plan(&damage_plan)?;
        let merged = match self.damage_plan {
            Some(existing) => existing
                .merge(damage_plan)
                .map_err(|error| GraphicsFramePlanError::invalid(error.to_string()))?,
            None => damage_plan,
        };
        for region in damage_plan.regions() {
            if !self.damage.contains(region) {
                self.damage.push(*region);
            }
        }
        self.damage_plan = Some(merged);
        Ok(())
    }

    /// Attach the localized cross-plane damage explanation for this frame.
    ///
    /// The aggregate regions in [`Self::damage`] remain the renderer-facing
    /// bound; this optional plan preserves the cell, raster, effect, placement,
    /// and cleanup categories for adapters and diagnostics.
    #[must_use]
    pub fn with_damage_plan(mut self, damage_plan: crate::CrossPlaneDamagePlan) -> Self {
        self.damage_plan = Some(damage_plan);
        self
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

    /// Return the number of raster surfaces retained by this plan.
    #[must_use]
    pub const fn surface_count(&self) -> usize {
        self.surface_count
    }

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

    /// Return the localized cross-plane damage explanation, if one was kept.
    #[must_use]
    pub const fn damage_plan(&self) -> Option<&crate::CrossPlaneDamagePlan> {
        self.damage_plan.as_ref()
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
    #[expect(
        clippy::too_many_lines,
        reason = "Complete graphics-plan validation keeps all ownership and budget checks atomic."
    )]
    pub fn validate(&self) -> Result<(), GraphicsFramePlanError> {
        self.budget.validate().map_err(GraphicsFramePlanError::budget)?;
        match (&self.geometry, &self.pixel_geometry) {
            (None, None) => {}
            (Some(identity), Some(pixel_geometry)) if identity == &pixel_geometry.identity() => {}
            _ => {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame geometry identity is stale",
                ));
            }
        }
        if let Some(error) = &self.fallback {
            if error.kind() != GraphicsFramePlanErrorKind::LimitExceeded
                || self.paint.is_some()
                || !self.resources.is_empty()
                || !self.placements.is_empty()
                || !self.damage.is_empty()
            {
                return Err(GraphicsFramePlanError::invalid(
                    "graphics frame cell fallback contains graphical plan data",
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
            let promotion_bytes = promotion_memory_bytes(&expected, self.budget)?;
            if self.promotion_bytes != promotion_bytes {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame promotion byte accounting is stale",
                ));
            }
        }
        let mut resources = Vec::new();
        let mut resource_bytes = 0_usize;
        self.budget
            .check_resources(self.resources.len())
            .map_err(GraphicsFramePlanError::budget)?;
        self.budget.check_surfaces(self.surface_count).map_err(GraphicsFramePlanError::budget)?;
        if self.surface_count != self.resources.len() {
            return Err(GraphicsFramePlanError::stale(
                "graphics frame surface byte accounting is stale",
            ));
        }
        self.budget
            .check_placements(self.placements.len())
            .map_err(GraphicsFramePlanError::budget)?;
        for resource in &self.resources {
            let duplicate =
                resources.iter().any(|current: &PaintResourceRef| *current == resource.resource());
            if duplicate {
                return Err(GraphicsFramePlanError::invalid(
                    "graphics frame resource identities must be unique",
                ));
            }
            resources.push(resource.resource());
            self.budget
                .check_resource(resource.width(), resource.height(), resource.byte_len())
                .map_err(GraphicsFramePlanError::budget)?;
            resource_bytes = resource_bytes.checked_add(resource.byte_len()).ok_or_else(|| {
                GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                })
            })?;
        }
        if resource_bytes != self.resource_bytes {
            return Err(GraphicsFramePlanError::stale(
                "graphics frame resource byte accounting is stale",
            ));
        }
        let total_bytes = resource_bytes.checked_add(self.promotion_bytes).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
            })
        })?;
        self.budget.check_decoded_bytes(total_bytes).map_err(GraphicsFramePlanError::budget)?;
        self.budget
            .check_damage_regions(self.damage.len())
            .map_err(GraphicsFramePlanError::budget)?;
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

fn validate_placement_for_resource(
    placement: &GraphicsFramePlacement,
    resource: &GraphicsFrameResource,
    placements: &[GraphicsFramePlacement],
) -> Result<(), GraphicsFramePlanError> {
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
    if placements.iter().any(|current| current.id() == placement.id()) {
        return Err(GraphicsFramePlanError::invalid("graphics frame placement ids must be unique"));
    }
    Ok(())
}

fn promotion_memory_bytes(
    promotion: &crate::RasterPromotionPlan,
    budget: GraphicsBudget,
) -> Result<usize, GraphicsFramePlanError> {
    promotion.promotions().iter().try_fold(0_usize, |bytes, context| {
        let bounds = context.bounds();
        let pixels = budget
            .check_dimensions(bounds.width, bounds.height)
            .map_err(GraphicsFramePlanError::budget)?;
        let context_bytes = pixels
            .checked_mul(crate::RGBA_BYTES_PER_PIXEL)
            .ok_or_else(|| GraphicsFramePlanError::arithmetic("promotion byte count overflowed"))?;
        budget.check_decoded_bytes(context_bytes).map_err(GraphicsFramePlanError::budget)?;
        let total = bytes.checked_add(context_bytes).ok_or_else(|| {
            GraphicsFramePlanError::budget(GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
            })
        })?;
        budget.check_decoded_bytes(total).map_err(GraphicsFramePlanError::budget)?;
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

fn validate_resource_bytes(
    resource: PaintResourceRef,
    width: u32,
    height: u32,
    rgba: &[u8],
    budget: GraphicsBudget,
) -> Result<(), GraphicsFramePlanError> {
    budget.validate().map_err(GraphicsFramePlanError::budget)?;
    if resource.kind() != PaintResourceKind::Image {
        return Err(GraphicsFramePlanError::invalid(
            "graphics frame resources require an image paint reference",
        ));
    }
    let pixels = budget.check_dimensions(width, height).map_err(GraphicsFramePlanError::budget)?;
    budget.check_decoded_bytes(rgba.len()).map_err(GraphicsFramePlanError::budget)?;
    let expected = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
        GraphicsFramePlanError::arithmetic("graphics frame byte count overflowed")
    })?;
    if expected != rgba.len() {
        return Err(GraphicsFramePlanError::invalid(format!(
            "graphics frame RGBA bytes {} do not match expected {expected}",
            rgba.len()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #![expect(
        clippy::too_many_lines,
        reason = "The reference scene keeps graphics-plan and cell assertions together."
    )]

    use std::collections::BTreeMap;

    use super::*;
    use crate::style_ir::{
        OpacityIntent, StyleBorder, StyleIR, StyleLayout, StylePaint, StyleShadow,
    };
    use crate::{
        CellSurface, Engine, FramePipelineOptions, LayoutResult, LayoutViewport, NativeTextSource,
        PaintClip, PaintClipChain, PaintColor, PaintNode, PaintNodeKind, PaintRect,
        PaintResourceRef, PaintTransform, PaintTraversalEvent, PixelDimensions,
        PixelGeometryConfidence, PixelGeometryEvidence, PixelGeometryEvidenceSource,
        PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile, TextLayoutOptions,
        TextRun, TextRunBuffer, TextStyle, compose, default_unicode_profile,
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

    fn reference_geometry() -> PixelGeometry {
        let layout = LayoutResult {
            viewport: LayoutViewport { columns: 10, rows: 5 },
            placements: Vec::new(),
            active_conditions: Vec::new(),
        };
        let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
        let cell = PixelDimensions::try_new(8, 16).expect("cell dimensions");
        let window = PixelDimensions::try_new(80, 80).expect("window dimensions");
        let witness = PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            PixelGeometryEvidence::new(
                cell,
                PixelGeometryConfidence::Observed,
                PixelGeometryEvidenceSource::ProbeReply,
                generation.clone(),
            ),
            PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .expect("geometry witness");
        PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("pixel geometry")
            .expect("observed geometry")
    }

    fn reference_style() -> StyleIR {
        let layout = StyleLayout::try_new(
            crate::LayoutAxis::Column,
            crate::LayoutLength::Fixed(10),
            crate::LayoutLength::Fixed(6),
            1,
            crate::LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
        )
        .expect("style layout");
        let shadow = StyleShadow::try_new(
            crate::PaintPoint::new(1, 1),
            0,
            0,
            PaintColor::rgba(0, 0, 0, 128),
        )
        .expect("style shadow");
        let paint = StylePaint::try_new(
            PaintColor::rgb(220, 230, 240),
            PaintColor::rgb(20, 48, 90),
            StyleBorder::none(),
            2,
            None,
            Some(shadow),
            OpacityIntent::group(192),
        )
        .expect("style paint");
        StyleIR::try_new(
            layout,
            paint,
            crate::LayoutOverflow::Scroll,
            crate::StackingMetadata::isolated(2, 3),
            crate::NativeTextPolicy::Preferred,
        )
        .expect("style ir")
    }

    fn reference_paint() -> PaintIR {
        let panel = PaintRect::new(1, 1, 10, 6);
        let image = PaintResourceRef::image(7, 1).expect("image resource");
        let text = PaintResourceRef::native_text(8, 1).expect("text resource");
        let cells = PaintResourceRef::cell_surface(9, 1).expect("cell resource");
        let clip =
            PaintClipChain::from_clip(PaintClip::rounded_rect(panel, 2)).expect("rounded clip");
        let text = PaintNode::NativeTextAnchor(
            crate::NativeTextAnchor::new(text, PaintRect::new(2, 3, 8, 2))
                .with_baseline(1)
                .with_source(NativeTextSource::new("Kitty POC").expect("text source"))
                .with_policy(crate::NativeTextPolicy::Preferred)
                .with_stacking(crate::StackingMetadata::new(1, 5, false)),
        );
        PaintIR::from_nodes(vec![
            PaintNode::shadow(
                panel,
                crate::PaintPoint::new(1, 1),
                1,
                1,
                PaintColor::rgba(0, 0, 0, 160),
            )
            .with_stacking(crate::StackingMetadata::new(-2, 0, false)),
            PaintNode::rounded_rect(panel, 2, PaintColor::rgb(20, 48, 90))
                .with_stacking(crate::StackingMetadata::new(-1, 1, false)),
            PaintNode::gradient(
                panel,
                crate::PaintPoint::new(1, 1),
                crate::PaintPoint::new(11, 7),
                vec![
                    crate::GradientStop::new(0, PaintColor::rgb(20, 48, 90)),
                    crate::GradientStop::new(10_000, PaintColor::rgb(72, 144, 220)),
                ],
            )
            .with_stacking(crate::StackingMetadata::new(0, 2, false)),
            PaintNode::clip_chain(
                clip,
                vec![PaintNode::image(image, PaintRect::new(2, 2, 8, 4)), text],
            ),
            PaintNode::image(image, PaintRect::new(3, 2, 6, 3))
                .with_stacking(crate::StackingMetadata::new(2, 6, false)),
            PaintNode::CellSurface(
                CellSurface::new(cells, PaintRect::new(0, 0, 12, 1))
                    .with_stacking(crate::StackingMetadata::new(-3, 7, false)),
            ),
        ])
        .expect("reference paint")
    }

    fn text_frame(value: &str, columns: usize, style: u64) -> crate::TextFrame {
        let run = TextRun::new(value, TextStyle::new(style)).expect("text run");
        TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(columns, TextLayoutOptions::default())
            .expect("text frame")
    }

    fn reference_raster(paint: &PaintIR) -> RgbaSurface {
        let mut surface = RgbaSurface::new(16, 8).expect("raster surface");
        let PaintNode::Shadow(shadow) = &paint.nodes()[0] else { panic!("shadow node") };
        crate::raster_shadow::raster_paint_shadow(
            &mut surface,
            shadow,
            Some(PaintRect::new(0, 0, 16, 8)),
        )
        .expect("shadow raster");
        let PaintNode::RoundedRect(panel) = &paint.nodes()[1] else { panic!("rounded panel node") };
        crate::raster_solid::fill_rounded_rect(
            &mut surface,
            panel.bounds,
            panel.radius,
            panel.fill,
        );
        let PaintNode::Gradient(gradient) = &paint.nodes()[2] else { panic!("gradient node") };
        let raster = crate::raster_gradient::GradientRaster::linear(
            gradient.start,
            gradient.end,
            gradient.stops.iter().copied(),
        )
        .expect("gradient raster");
        raster
            .rasterize(&mut surface, Some(crate::RgbaSurfaceRect::new(2, 2, 8, 4)))
            .expect("gradient output");
        surface
    }

    fn assert_reference_paint(paint: &PaintIR) {
        paint.validate().expect("paint validation");
        assert_eq!(paint.node_count(), 8);
        assert_eq!(paint.resource_count(), 3);
        assert_eq!(
            paint.iter().map(PaintNode::kind).collect::<Vec<_>>(),
            vec![
                PaintNodeKind::Shadow,
                PaintNodeKind::RoundedRect,
                PaintNodeKind::Gradient,
                PaintNodeKind::ClipChain,
                PaintNodeKind::Image,
                PaintNodeKind::NativeTextAnchor,
                PaintNodeKind::Image,
                PaintNodeKind::CellSurface,
            ]
        );
        assert_eq!(
            paint
                .events()
                .filter(|event| event.is_enter())
                .map(PaintTraversalEvent::source_order)
                .collect::<Vec<_>>(),
            vec![0, 1, 2, 3, 4, 5, 6, 7]
        );
        assert_eq!(paint.iter().filter(|node| node.kind() == PaintNodeKind::Image).count(), 2);
        assert_eq!(
            paint
                .native_text_sources()
                .map(|(order, source)| (order, source.source_text()))
                .collect::<Vec<_>>(),
            vec![(5, "Kitty POC")]
        );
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
    fn duplicate_damage_is_admitted_when_the_plan_is_at_capacity() {
        let mut plan = GraphicsFramePlan::empty();
        let existing = PaintRect::new(0, 0, 1, 1);
        let other = PaintRect::new(1, 1, 1, 1);
        plan.set_damage([existing, other]).expect("full damage budget");

        let image = resource();
        let reference = image.resource();
        let index = plan
            .push_raster_surface(
                image,
                GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2)),
                [existing],
            )
            .expect("duplicate damage is already admitted");

        assert_eq!(index, 0);
        assert_eq!(plan.damage(), &[existing, other]);
        plan.validate().expect("complete graphics plan");
    }

    #[test]
    fn duplicate_pending_damage_fills_capacity_once() {
        let mut plan = GraphicsFramePlan::empty();
        let existing = PaintRect::new(0, 0, 1, 1);
        let new = PaintRect::new(1, 1, 1, 1);
        plan.set_damage([existing]).expect("existing damage");

        let image = resource();
        let reference = image.resource();
        plan.push_raster_surface(
            image,
            GraphicsFramePlacement::new(1, reference, PaintRect::new(0, 0, 2, 2)),
            [new, new],
        )
        .expect("duplicate pending damage uses one budget slot");

        assert_eq!(plan.damage(), &[existing, new]);
        plan.validate().expect("complete graphics plan");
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
    fn pixel_scroll_projection_preserves_negative_destination_and_current_clip() {
        let viewport = crate::LayoutViewport { columns: 4, rows: 1 };
        let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
        let cell = crate::PixelDimensions::try_new(8, 16).expect("cell dimensions");
        let window = crate::PixelDimensions::try_new(32, 16).expect("window dimensions");
        let witness = crate::PixelGeometryWitness::try_new(
            viewport,
            generation.clone(),
            crate::PixelGeometryEvidence::observed(cell, generation.clone()),
            crate::PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .expect("geometry witness");
        let layout = crate::LayoutResult {
            viewport,
            placements: vec![crate::LayoutPlacement {
                id: 1,
                generation: 1,
                owner_id: None,
                rect: crate::LayoutRect { x: -3, y: 0, width: 8, height: 1 },
                content_rect: crate::LayoutRect { x: -3, y: 0, width: 8, height: 1 },
                clipped_rect: Some(crate::LayoutRect { x: 0, y: 0, width: 4, height: 1 }),
                scroll_extent: crate::LayoutSize { width: 8, height: 1 },
                scroll_offset: crate::LayoutScroll::default(),
                scroll_axes: crate::LayoutScrollAxes::default(),
                visible: true,
                is_overlay: false,
                z_index: 0,
                source_order: 0,
            }],
            active_conditions: Vec::new(),
        };
        let geometry = crate::PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("pixel projection")
            .expect("observed geometry");
        let resource = resource();
        let placement = GraphicsFramePlacement::from_pixel_placement(
            resource.resource(),
            &geometry.placements()[0],
        );

        assert_eq!(placement.destination(), PaintRect::new(-24, 0, 64, 16));
        assert_eq!(placement.visible_destination(), Some(PaintRect::new(0, 0, 32, 16)));

        let mut hidden_layout = layout;
        hidden_layout.placements[0].visible = false;
        let hidden_geometry =
            crate::PixelGeometry::from_observed(&hidden_layout, Some(&witness), &generation)
                .expect("hidden pixel projection")
                .expect("observed hidden geometry");
        let hidden = GraphicsFramePlacement::from_pixel_placement(
            resource.resource(),
            &hidden_geometry.placements()[0],
        );
        assert_eq!(hidden.visible_destination(), None);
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

    #[test]
    fn resource_admission_names_dimension_and_decoded_byte_budgets() {
        let image = PaintResourceRef::image(1, 1).expect("image resource");
        let dimension_budget =
            GraphicsBudget::with_bounds(16, 8, 1, 2, 2, 2, 2, 2, 1).expect("dimension budget");
        let error =
            GraphicsFrameResource::from_bytes_with_budget(image, 2, 1, &[0; 8], dimension_budget)
                .expect_err("width budget");
        assert_eq!(error.kind(), GraphicsFramePlanErrorKind::LimitExceeded);
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Width));
        assert!(error.message().contains("width"));

        let bytes_budget =
            GraphicsBudget::with_bounds(4, 8, 2, 2, 4, 2, 2, 2, 1).expect("decoded-byte budget");
        let error =
            GraphicsFrameResource::from_bytes_with_budget(image, 2, 1, &[0; 8], bytes_budget)
                .expect_err("decoded-byte budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
        assert!(error.message().contains("decoded bytes"));
    }

    #[test]
    fn plan_rejects_resource_surface_and_placement_counts_without_mutation() {
        let image = PaintResourceRef::image(1, 1).expect("image resource");
        let second_image = PaintResourceRef::image(2, 1).expect("image resource");
        let resource_budget =
            GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 1, 2, 2, 1).expect("resource budget");
        let mut resource_plan =
            GraphicsFramePlan::empty_with_budget(resource_budget).expect("plan");
        resource_plan
            .push_resource(
                GraphicsFrameResource::from_bytes_with_budget(
                    image,
                    1,
                    1,
                    &[0; 4],
                    resource_budget,
                )
                .expect("resource"),
            )
            .expect("first resource");
        let error = resource_plan
            .push_resource(
                GraphicsFrameResource::from_bytes_with_budget(
                    second_image,
                    1,
                    1,
                    &[0; 4],
                    resource_budget,
                )
                .expect("resource"),
            )
            .expect_err("resource budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Resources));
        assert_eq!(resource_plan.resources().len(), 1);

        let budget =
            GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 2, 2, 1, 1).expect("surface budget");
        let first = GraphicsFrameResource::from_bytes_with_budget(image, 1, 1, &[0; 4], budget)
            .expect("first resource");
        let second =
            GraphicsFrameResource::from_bytes_with_budget(second_image, 1, 1, &[0; 4], budget)
                .expect("second resource");
        let mut plan = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
        plan.push_resource(first).expect("first resource");
        let error = plan.push_resource(second).expect_err("surface budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Surfaces));
        assert_eq!(plan.resources().len(), 1);

        let placement_budget =
            GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 2, 1, 2, 1).expect("placement budget");
        let mut plan = GraphicsFramePlan::empty_with_budget(placement_budget).expect("plan");
        let resource =
            GraphicsFrameResource::from_bytes_with_budget(image, 1, 1, &[0; 4], placement_budget)
                .expect("resource");
        plan.push_resource(resource).expect("resource");
        plan.push_placement(GraphicsFramePlacement::new(1, image, PaintRect::new(0, 0, 1, 1)))
            .expect("placement");
        let error = plan
            .push_placement(GraphicsFramePlacement::new(2, image, PaintRect::new(1, 0, 1, 1)))
            .expect_err("placement budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::Placements));
        assert_eq!(plan.placements().len(), 1);
    }

    #[test]
    fn plan_preflights_encoded_bytes_and_in_flight_uploads() {
        let budget =
            GraphicsBudget::with_bounds(16, 8, 2, 2, 4, 1, 1, 1, 1).expect("upload budget");
        let plan = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
        let error = plan.preflight_encoded_bytes(9).expect_err("encoded budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::EncodedBytes));
        assert!(error.message().contains("encoded bytes"));
        let error = plan.preflight_in_flight_uploads(2).expect_err("in-flight upload budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::InFlightUploads));
        assert!(error.message().contains("in-flight upload"));
    }

    #[test]
    fn paint_and_resources_reserve_the_same_aggregate_decoded_budget() {
        let bounds = PaintRect::new(0, 0, 2, 2);
        let text = PaintNode::native_text_with_source(
            PaintResourceRef::native_text(7, 1).expect("text resource"),
            bounds,
            NativeTextSource::new("text").expect("text source"),
        );
        let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, 1)).expect("clip");
        let paint =
            PaintIR::from_nodes(vec![PaintNode::clip_chain(clip, vec![text])]).expect("paint");
        let budget = GraphicsBudget::with_bounds(19, 8, 2, 2, 4, 2, 2, 2, 1).expect("budget");
        let resource = resource();
        let reference = resource.resource();

        let mut paint_first = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
        paint_first = paint_first.with_paint(paint.clone()).expect("paint admission");
        assert!(paint_first.promotion_bytes() > 0);
        let error = paint_first.push_resource(resource.clone()).expect_err("aggregate budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
        assert!(paint_first.resources().is_empty());

        let mut resource_first = GraphicsFramePlan::empty_with_budget(budget).expect("plan");
        resource_first.push_resource(resource).expect("resource admission");
        let error = resource_first.clone().with_paint(paint).expect_err("aggregate budget");
        assert_eq!(error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
        assert_eq!(resource_first.resources().len(), 1);
        assert_eq!(resource_first.resources()[0].resource(), reference);

        let profile_error = resource_first
            .with_paint_profile(
                paint_first.paint().cloned().expect("paint"),
                RasterPromotionProfile::conservative(),
            )
            .expect_err("aggregate budget");
        assert_eq!(profile_error.budget_limit(), Some(GraphicsBudgetLimit::DecodedBytes));
    }

    #[test]
    fn reference_scene_builds_one_plan_and_forced_cell_artifacts() {
        let paint = reference_paint();
        let geometry = reference_geometry();
        let image = PaintResourceRef::image(7, 1).expect("image resource");
        let cells = PaintResourceRef::cell_surface(9, 1).expect("cell resource");
        let text = PaintResourceRef::native_text(8, 1).expect("text resource");
        let style = reference_style();
        let fallback = crate::cell_lowering::lower(Some(&style), &paint).expect("style fallback");
        let fallback = fallback.style().expect("style fallback artifact");
        assert_eq!(fallback.layout(), style.layout());
        assert_eq!(fallback.overflow(), crate::LayoutOverflow::Scroll);
        assert_eq!(fallback.paint().background(), PaintColor::rgb(20, 48, 90));
        assert_eq!(fallback.paint().radius(), 2);
        assert_eq!(fallback.stacking(), crate::StackingMetadata::isolated(2, 3));

        assert_reference_paint(&paint);

        let raster = reference_raster(&paint);
        let resource =
            GraphicsFrameResource::from_surface(image, &raster).expect("raster resource");
        assert_eq!(resource.byte_len(), 16 * 8 * crate::RGBA_BYTES_PER_PIXEL);
        assert_eq!(resource.rgba(), raster.data());
        assert!(raster.data().chunks_exact(4).any(|pixel| pixel[3] != 0));
        let samples = [
            raster.pixel(0, 0),
            raster.pixel(1, 1),
            raster.pixel(5, 4),
            raster.pixel(10, 6),
            raster.pixel(15, 7),
        ];
        assert_eq!(
            samples,
            [
                Some([0, 0, 0, 18]),
                Some([0, 0, 0, 71]),
                Some([42, 89, 145, 255]),
                Some([0, 0, 0, 160]),
                Some([0, 0, 0, 0]),
            ]
        );

        let mut plan = GraphicsFramePlan::for_geometry_with_paint_profile(
            &geometry,
            paint.clone(),
            RasterPromotionProfile::supported(),
        )
        .expect("graphics plan paint");
        plan.push_resource(resource).expect("graphics plan resource");
        plan.push_placement(
            GraphicsFramePlacement::new(1, image, PaintRect::new(0, 0, 13, 9))
                .with_visible_destination(Some(PaintRect::new(3, 2, 6, 5)))
                .with_crop(GraphicsFrameCrop::new(2, 1, 12, 6))
                .with_z_index(-1)
                .with_source_order(0),
        )
        .expect("first placement");
        plan.push_placement(
            GraphicsFramePlacement::new(2, image, PaintRect::new(16, 16, 13, 9))
                .with_visible_destination(Some(PaintRect::new(19, 18, 6, 5)))
                .with_crop(GraphicsFrameCrop::new(2, 1, 12, 6))
                .with_z_index(1)
                .with_source_order(1),
        )
        .expect("second placement");
        plan.set_damage([PaintRect::new(1, 1, 10, 6)]).expect("graphics damage");
        plan.validate().expect("complete graphics plan");
        let mut engine = Engine::new();
        let committed = engine
            .commit_frame_with_graphics_plan(FramePipelineOptions::new(10), plan.clone())
            .expect("committed graphics frame");
        assert_eq!(committed.graphics(), &plan);
        assert_eq!(plan.resources().len(), 1);
        assert_eq!(plan.placements().len(), 2);
        assert_eq!(
            plan.placements().iter().map(|placement| placement.resource()).collect::<Vec<_>>(),
            vec![image, image]
        );
        assert_eq!(plan.resource_bytes(), raster.data().len());
        assert_eq!(plan.promotion().expect("promotion plan").promotions().len(), 0);
        assert_eq!(plan.promotion().expect("promotion plan").fallbacks().len(), 0);

        let lowered = crate::cell_lowering::lower(None, &paint).expect("forced-cell lowering");
        assert_eq!(lowered.nodes().len(), paint.node_count());
        assert_eq!(
            lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
            vec![
                crate::cell_lowering::CellOmissionReason::BlurredShadow,
                crate::cell_lowering::CellOmissionReason::Image,
                crate::cell_lowering::CellOmissionReason::Image,
            ]
        );
        assert!(lowered.nodes().iter().any(|node| matches!(
            node.operation(),
            crate::cell_lowering::CellLoweredOperation::NativeText { .. }
        )));
        assert!(lowered.nodes().iter().any(|node| matches!(
            node.operation(),
            crate::cell_lowering::CellLoweredOperation::NativeCell { .. }
        )));
        let mut frames = BTreeMap::new();
        frames.insert(text, text_frame("Kitty", 8, 3));
        frames.insert(cells, text_frame("CELL", 12, 2));
        let surfaces = lowered.native_surfaces(&frames).expect("native cell surfaces");
        let composed = compose(12, 8, &surfaces).expect("forced-cell composition");
        assert_eq!(composed.screen().text_at(0, 0), Some("C"));
        assert_eq!(composed.screen().text_at(3, 2), Some("K"));
    }
}
