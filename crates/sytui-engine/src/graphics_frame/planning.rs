use std::collections::BTreeMap;

use crate::{
    GraphicsBudget, GraphicsBudgetError, PaintIR, PaintRect, PaintResourceRef, PixelGeometry,
    PixelPlacement,
};

use super::validation::{
    contains_rect, promotion_memory_bytes, validate_placement_for_resource, validate_rect,
};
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
            raster_coverage: BTreeMap::new(),
            damage: Vec::new(),
            damage_plan: None,
            raster_inputs: Vec::new(),
        }
    }

    /// Remember the raster input that produced `resource`, so a later frame
    /// with the same input reuses it without rasterizing or hashing again.
    pub(crate) fn record_raster_input(&mut self, input: u64, resource: PaintResourceRef) {
        self.raster_inputs.push((input, resource));
    }

    /// The resource this frame rasterized from exactly `input`.
    pub(crate) fn resource_for_raster_input(&self, input: u64) -> Option<&GraphicsFrameResource> {
        let (_, reference) = self.raster_inputs.iter().find(|(key, _)| *key == input)?;
        self.resources.iter().find(|resource| resource.resource() == *reference)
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
        self.opacity_raster_coverage.clear();
        self.text_raster_coverage.clear();
        self.raster_coverage.clear();
        self.paint = Some(std::sync::Arc::new(paint));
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
        self,
        paint: PaintIR,
        profile: crate::RasterPromotionProfile,
    ) -> Result<Self, GraphicsFramePlanError> {
        self.with_shared_paint_profile(std::sync::Arc::new(paint), profile)
    }

    pub(crate) fn with_shared_paint_profile(
        mut self,
        paint: std::sync::Arc<PaintIR>,
        profile: crate::RasterPromotionProfile,
    ) -> Result<Self, GraphicsFramePlanError> {
        let promotion = paint
            .plan_raster_promotions_with_profile(profile)
            .map_err(|error| GraphicsFramePlanError::promotion(&error))?;
        let promotion_bytes = promotion_memory_bytes(&promotion, self.budget)?;
        self.check_aggregate_decoded_bytes(self.resource_bytes, promotion_bytes)?;
        self.opacity_raster_coverage.clear();
        self.text_raster_coverage.clear();
        self.raster_coverage.clear();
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
}
