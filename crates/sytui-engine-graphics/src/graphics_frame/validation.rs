//! Validation of graphics frame plans, placements and resource bytes.

use crate::{GraphicsBudget, GraphicsBudgetError, PaintRect, PaintResourceKind, PaintResourceRef};

use super::{
    GraphicsFrameCrop, GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError,
    GraphicsFramePlanErrorKind, GraphicsFrameResource,
};

impl GraphicsFrameCrop {
    pub(super) fn validate(
        self,
        resource: &GraphicsFrameResource,
    ) -> Result<(), GraphicsFramePlanError> {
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

impl GraphicsFramePlan {
    /// Validate the complete plan without changing it.
    ///
    /// # Errors
    ///
    /// Returns an error when any nested plan item is invalid or inconsistent.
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
        if let Some(error) = &self.fallback
            && (error.kind() != GraphicsFramePlanErrorKind::LimitExceeded
                || self.paint.is_some()
                || !self.resources.is_empty()
                || !self.placements.is_empty()
                || !self.damage.is_empty())
        {
            return Err(GraphicsFramePlanError::invalid(
                "graphics frame cell fallback contains graphical plan data",
            ));
        }
        self.validate_paint()?;
        self.validate_resource_accounting()?;
        for placement in &self.placements {
            self.validate_placement(placement)?;
        }
        self.validate_coverage()
    }

    /// The attached paint, and the byte accounting of its promotion analysis.
    fn validate_paint(&self) -> Result<(), GraphicsFramePlanError> {
        if let Some(paint) = &self.paint {
            paint.validate()?;
            let promotion = self.promotion.as_ref().ok_or_else(|| {
                GraphicsFramePlanError::stale(
                    "graphics frame paint is missing its promotion analysis",
                )
            })?;
            self.promotion_profile.ok_or_else(|| {
                GraphicsFramePlanError::stale(
                    "graphics frame paint is missing its promotion profile",
                )
            })?;
            // The analysis is derived once, when the paint is attached, and the
            // plan is immutable afterwards; validation re-checks accounting only.
            let promotion_bytes = promotion_memory_bytes(promotion, self.budget)?;
            if self.promotion_bytes != promotion_bytes {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame promotion byte accounting is stale",
                ));
            }
        }
        Ok(())
    }

    /// Resource identities, counts and bytes against the budget and the recorded totals.
    fn validate_resource_accounting(&self) -> Result<(), GraphicsFramePlanError> {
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
        self.budget.check_damage_regions(self.damage.len()).map_err(GraphicsFramePlanError::budget)
    }

    /// Opacity and text coverage must name a visible raster placement; damage must be valid.
    fn validate_coverage(&self) -> Result<(), GraphicsFramePlanError> {
        if self
            .opacity_raster_coverage
            .keys()
            .any(|order| !self.has_opacity_raster_coverage(*order))
        {
            return Err(GraphicsFramePlanError::stale(
                "graphics frame opacity coverage has no visible raster placement",
            ));
        }
        if self.text_raster_coverage.keys().any(|order| !self.has_text_raster_coverage(*order)) {
            return Err(GraphicsFramePlanError::stale(
                "graphics frame text coverage has no visible raster placement",
            ));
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

pub(super) fn validate_rect(rect: PaintRect, label: &str) -> Result<(), GraphicsFramePlanError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(GraphicsFramePlanError::invalid(format!("{label} must be non-empty")));
    }
    rect.validate().map_err(GraphicsFramePlanError::from)
}

pub(super) fn validate_placement_for_resource(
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

pub(super) fn promotion_memory_bytes(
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

pub(super) fn contains_rect(destination: PaintRect, visible: PaintRect) -> bool {
    let destination_right = i64::from(destination.x).saturating_add(i64::from(destination.width));
    let destination_bottom = i64::from(destination.y).saturating_add(i64::from(destination.height));
    let visible_right = i64::from(visible.x).saturating_add(i64::from(visible.width));
    let visible_bottom = i64::from(visible.y).saturating_add(i64::from(visible.height));
    visible.x >= destination.x
        && visible.y >= destination.y
        && visible_right <= destination_right
        && visible_bottom <= destination_bottom
}

pub(super) fn validate_resource_bytes(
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
