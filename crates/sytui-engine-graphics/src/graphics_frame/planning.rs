//! Construction and bookkeeping of graphics frame plans, including cell-only fallbacks.

use std::collections::BTreeMap;

use crate::{GraphicsBudget, GraphicsBudgetError, PaintIR, PaintRect, PixelGeometry};

use super::validation::{promotion_memory_bytes, validate_placement_for_resource, validate_rect};
use super::{
    GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError, GraphicsFrameResource,
};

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
            opacity_raster_coverage: BTreeMap::new(),
            text_raster_coverage: BTreeMap::new(),
            unseen_text: std::collections::BTreeSet::new(),
            raster_coverage: BTreeMap::new(),
            cell_interiors: BTreeMap::new(),
            damage: Vec::new(),
            damage_plan: None,
            above_text: std::collections::BTreeSet::new(),
            caret: None,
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

    /// Create a cell-only plan recording why graphics were abandoned.
    pub fn cell_fallback_with_budget(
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

    /// Construct a geometry-bound plan with `paint` and its promotion analysis.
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
    pub fn with_paint(self, paint: PaintIR) -> Result<Self, GraphicsFramePlanError> {
        self.with_paint_profile(paint, crate::RasterPromotionProfile::conservative())
    }

    /// Attach an admitted paint snapshot using an explicit promotion profile.
    ///
    /// # Errors
    ///
    /// Returns an error when paint admission or promotion analysis fails.
    pub fn with_paint_profile(
        self,
        paint: PaintIR,
        profile: crate::RasterPromotionProfile,
    ) -> Result<Self, GraphicsFramePlanError> {
        let paint = std::sync::Arc::new(paint);
        let promotion = paint
            .plan_raster_promotions_with_profile(profile)
            .map_err(|error| GraphicsFramePlanError::promotion(&error))?;
        self.with_shared_paint_promotion(paint, profile, promotion)
    }

    /// Attach a paint snapshot together with the promotion analysis the caller
    /// already derived from it, so the analysis runs once per frame.
    ///
    /// # Errors
    ///
    /// Returns an error when the promotion bytes exceed the budget.
    pub fn with_shared_paint_promotion(
        mut self,
        paint: std::sync::Arc<PaintIR>,
        profile: crate::RasterPromotionProfile,
        promotion: crate::RasterPromotionPlan,
    ) -> Result<Self, GraphicsFramePlanError> {
        let promotion_bytes = promotion_memory_bytes(&promotion, self.budget)?;
        self.check_aggregate_decoded_bytes(self.resource_bytes, promotion_bytes)?;
        self.opacity_raster_coverage.clear();
        self.text_raster_coverage.clear();
        self.unseen_text.clear();
        self.raster_coverage.clear();
        self.cell_interiors.clear();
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
        let resource_bytes = self.admit_new_resource(&resource)?;
        self.resources.push(resource);
        self.resource_bytes = resource_bytes;
        self.surface_count += 1;
        Ok(self.resources.len().saturating_sub(1))
    }

    /// Check the budget for one more resource and return the new resource byte total.
    fn admit_new_resource(
        &self,
        resource: &GraphicsFrameResource,
    ) -> Result<usize, GraphicsFramePlanError> {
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
        Ok(resource_bytes)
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
        validate_placement_for_resource(&placement, resource, &self.placements)?;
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
    /// Unlike `push_resource`, `push_placement` and `set_damage` in turn, every
    /// input is validated before the plan changes, and the damage plan is kept.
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
        let new_resource_bytes = match existing {
            Some((_, current)) if current != &resource => {
                return Err(GraphicsFramePlanError::stale(
                    "graphics frame resource identity has different content",
                ));
            }
            Some(_) => None,
            None => Some(self.admit_new_resource(&resource)?),
        };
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

        if let Some(resource_bytes) = new_resource_bytes {
            self.resources.push(resource);
            self.resource_bytes = resource_bytes;
            self.surface_count += 1;
        }
        let index = resource_index.unwrap_or_else(|| self.resources.len().saturating_sub(1));
        self.placements.push(placement);
        self.damage.extend(regions);
        Ok(index)
    }

    /// Replace bounded pixel damage regions for this frame.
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

    /// Attach the localized cross-plane damage explanation for this frame.
    ///
    /// [`Self::damage`] stays the renderer-facing bound.
    #[must_use]
    pub fn with_damage_plan(mut self, damage_plan: crate::CrossPlaneDamagePlan) -> Self {
        self.damage_plan = Some(damage_plan);
        self
    }
}
